"""Re-evaluation engine: load -> weather -> news -> classify -> re-plan -> notify.

Every step is logged as a JSON line (CloudWatch) and kept in one CHECK# item (shown in the UI).
"""
import hashlib
import json
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal

import boto3
from boto3.dynamodb.conditions import Key

import emailer
import news
import plandiff
import weather
from core import LAST_USED, TABLE, call_model, extract_json, geocode_place, log, now_ts, plain

CLASSIFY_SYSTEM = (
    "You screen news headlines for a traveller. Judge only the numbered items you are given; "
    "never add events of your own. Reply with one JSON object only: no markdown, no commentary."
)

REPLAN_SYSTEM = (
    "You revise travel plans with the smallest possible change. Use only real, well-known places that exist. "
    "Reply with one JSON object only: no markdown, no commentary."
)

SIMULATIONS = {
    "storm": ("blizzard warning", "Heavy snow and high winds expected; outdoor sites may close"),
    "strike": ("public transport strike", "Metro and buses not running; outdoor sites far from the centre are hard to reach"),
    "closure": ("closure of outdoor attractions", "Authorities closed parks and outdoor sites for the day"),
}


def alert_hash(*parts):
    return hashlib.sha256("|".join(str(p) for p in parts).encode()).hexdigest()[:16]


# ---------------------------------------------------------------- weather

def weather_alerts(plan, meta, wx):
    alerts = []
    city = meta.get("city", "")
    for day in plan["days"]:
        w = wx["days"].get(day.get("date"))
        if not w or not w["reasons"]:
            continue
        outdoor = [p for p in day["places"] if not p.get("indoor")]
        rules = sorted(r for r, _ in w["reasons"])
        text = ", ".join(t for _, t in w["reasons"])
        alerts.append({
            "hash": alert_hash("weather", day["date"], *rules),
            "type": "weather",
            "severity": w["severity"],
            "date": day["date"],
            "title": f"Open-Meteo forecast for {city} on {day['date']}",
            "sourceUrl": wx["url"],
            "sourceName": "Open-Meteo",
            "impact": f"{text} on {day['date']}" + (f"; {len(outdoor)} outdoor stop(s) exposed" if outdoor else ""),
            "area": city,
            "affectedPlaceIds": [p["id"] for p in outdoor],
            "affectedPlaces": [p["name"] for p in outdoor],
        })
    return alerts


# ---------------------------------------------------------------- news classification

def classify(articles, plan, meta, start, end):
    """The model sees only numbered fetched headlines; alerts are rebuilt from the real articles."""
    if not articles:
        return [], 0, None
    names = [p["name"] for d in plan["days"] for p in d["places"]]
    by_name = {" ".join(p["name"].lower().split()): p for d in plan["days"] for p in d["places"]}
    listing = "\n".join(
        f"[{i}] {a['title']} ({a.get('domain', '')}, seen {a.get('seenDate', '')})" for i, a in enumerate(articles, start=1)
    )
    prompt = (
        f"A traveller visits {meta['city']}, {meta['country']} from {start} to {end}.\n"
        f"Places in their plan: {json.dumps(names, ensure_ascii=False)}\n\n"
        f"Headlines fetched in the last 72 hours:\n{listing}\n\n"
        "For every item decide whether it matters to this traveller: the event is current, and it is in "
        f"{meta['city']} or directly affects travel to or within it during the trip.\n"
        "Severity: 0 no effect, 1 worth knowing, 2 disrupts part of a day (a closure, a local strike, a severe "
        "weather warning), 3 major (transport shutdown, attack, city-wide emergency).\n"
        "affectedPlaces: names copied exactly from the plan list, only if the item clearly affects them.\n"
        'Return {"items": [{"n": 1, "relevant": true, "severity": 0, "area": "short place or area", '
        '"affectedPlaces": [], "impact": "one line for the traveller"}]} with one entry per item.'
    )
    try:
        reply = extract_json(call_model(CLASSIFY_SYSTEM, prompt, purpose="classify", max_tokens=3000, temperature=0))
        error = None
    except Exception as exc:
        error = repr(exc)[:200]
        log("classify_failed", error=error)
        reply = keyword_classify(articles, meta["city"])
    alerts = []
    for item in reply.get("items") or []:
        try:
            n = int(item.get("n"))
            sev = max(0, min(3, int(item.get("severity", 0))))
        except (TypeError, ValueError):
            continue
        if not 1 <= n <= len(articles) or item.get("relevant") is not True or sev < 1:
            continue
        article = articles[n - 1]  # the URL and title come from GDELT, never from the model
        affected = []
        for name in item.get("affectedPlaces") or []:
            p = by_name.get(" ".join(str(name).lower().split()))
            if p and p not in affected:
                affected.append(p)
        alerts.append({
            "hash": alert_hash("news", article["url"]),
            "type": "news",
            "severity": sev,
            "title": article["title"],
            "sourceUrl": article["url"],
            "sourceName": article.get("domain", ""),
            "impact": str(item.get("impact", ""))[:240],
            "area": str(item.get("area", ""))[:80],
            "affectedPlaceIds": [p["id"] for p in affected],
            "affectedPlaces": [p["name"] for p in affected],
        })
    return alerts, len(articles), (f"model unavailable, used keyword rules: {error}" if error else None)


# Fallback when the model cannot be reached: a headline counts only if it names the city
# and a disruption word. Same reply shape as the model, so the same checks apply.
SEVERE_WORDS = ("shutdown", "attack", "evacuat", "state of emergency", "explosion", "shooting", "terror")
DISRUPT_WORDS = ("strike", "closed", "closure", "cancel", "blizzard", "storm", "flood", "avalanche", "warning",
                 "protest", "suspend", "delay", "outage", "disrupt", "snowfall", "icy")


def keyword_classify(articles, city):
    items = []
    for n, a in enumerate(articles, start=1):
        title = a["title"].lower()
        sev = 3 if any(w in title for w in SEVERE_WORDS) else 2 if any(w in title for w in DISRUPT_WORDS) else 0
        if sev and city.lower() in title:
            items.append({"n": n, "relevant": True, "severity": sev, "area": city, "affectedPlaces": [],
                          "impact": f"Headline may affect travel in {city}; check the source."})
    return {"items": items}


# ---------------------------------------------------------------- simulation (demo only)

def simulated_alert(plan, meta, kind, today):
    label, impact = SIMULATIONS.get(kind, SIMULATIONS["storm"])
    future = [d for d in plan["days"] if d.get("date", "") >= today.isoformat()] or plan["days"]
    day = max(future, key=lambda d: sum(1 for p in d["places"] if not p.get("indoor")))
    affected = [p for p in day["places"] if not p.get("indoor")] or day["places"][:1]
    return {
        "hash": alert_hash("simulated", kind, now_ts()),
        "type": "simulated",
        "simulated": True,
        "severity": 3,
        "date": day["date"],
        "title": f"SIMULATED: {label} for {meta['city']} on {day['date']}",
        "sourceUrl": None,
        "sourceName": "demo simulation",
        "impact": f"SIMULATION for the demo. {impact} on {day['date']}.",
        "area": meta["city"],
        "affectedPlaceIds": [p["id"] for p in affected],
        "affectedPlaces": [p["name"] for p in affected],
    }


# ---------------------------------------------------------------- alert storage

def store_alerts(pk, alerts):
    """Write each alert once: a SEEN#<hash> marker with a conditional put gates the ALERT# item."""
    failed = TABLE.meta.client.exceptions.ConditionalCheckFailedException
    new = []
    ts = now_ts()
    for a in alerts:
        try:
            TABLE.put_item(
                Item={"pk": pk, "sk": f"SEEN#{a['hash']}", "createdAt": ts},
                ConditionExpression="attribute_not_exists(sk)",
            )
        except failed:
            continue
        a["alertId"] = a["hash"][:10]
        a["sk"] = f"ALERT#{ts:012d}#{a['hash']}"
        TABLE.put_item(Item={"pk": pk, **{k: v for k, v in a.items() if v is not None}, "emailed": False, "createdAt": ts})
        new.append(a)
    return new


def mark_emailed(pk, alerts):
    for a in alerts:
        if a.get("sk"):
            TABLE.update_item(Key={"pk": pk, "sk": a["sk"]}, UpdateExpression="SET emailed = :t", ExpressionAttributeValues={":t": True})


# ---------------------------------------------------------------- re-plan

def replan(plan, meta, alerts, allowed_dates, removable_ids, version):
    alert_list = [
        {"alertId": a["alertId"], "type": a["type"], "severity": a["severity"], "impact": a["impact"],
         "date": a.get("date"), "affectedPlaceIds": a["affectedPlaceIds"]}
        for a in alerts
    ]
    days = [plain(d) for d in plan["days"] if d.get("date") in allowed_dates]
    for d in days:
        for p in d["places"]:
            for k in ("photoUrl", "photoCredit", "lat", "lon", "verified"):
                p.pop(k, None)
    prompt = (
        f"Trip to {meta['city']}, {meta['country']}. These days of the plan may change:\n{json.dumps(days, ensure_ascii=False)}\n\n"
        f"Alerts:\n{json.dumps(alert_list, ensure_ascii=False)}\n\n"
        "Rules:\n"
        "- Change as little as possible. Keep every place that is not affected exactly as it is: same id, name and time.\n"
        f"- You may replace only these place ids: {json.dumps(sorted(removable_ids))}. Replace each with a real place in "
        f"{meta['city']} that avoids the problem (indoor for weather), close to the other stops, similar cost.\n"
        "- A new place has no id. Give it name, category, startTime, durationMin, costUsd, indoor, why, localTip, winterNote.\n"
        "- Cite the alertId for every swap.\n"
        'Return {"days": [{"date": "YYYY-MM-DD", "theme": "...", "places": [...]}], '
        '"swaps": [{"removedId": "d1p2", "added": "new place name", "alertId": "...", "reason": "one line"}]}. '
        "Include only the days you changed."
    )
    last_error = None
    for attempt in range(2):
        text = call_model(
            REPLAN_SYSTEM,
            prompt if attempt == 0 else f"{prompt}\n\nYour previous reply was rejected: {last_error}. Fix it.",
            purpose="replan",
            temperature=0.2,
        )
        try:
            reply = extract_json(text)
            if not isinstance(reply.get("days"), list):
                raise ValueError("days must be a list")
            for d in reply["days"]:
                if d.get("date") not in allowed_dates:
                    raise ValueError(f"day {d.get('date')} may not change")
                if not isinstance(d.get("places"), list) or not d["places"]:
                    raise ValueError(f"day {d.get('date')} has no places")
            break
        except (ValueError, AttributeError) as exc:
            last_error = str(exc)[:200]
            log("replan_rejected", attempt=attempt + 1, error=last_error)
    else:
        raise ValueError(f"re-plan invalid: {last_error}")

    new_plan, fresh = plandiff.merge(plan, reply["days"], allowed_dates, removable_ids, f"v{version + 1}")
    dest = new_plan["destination"]
    dropped = []
    for p in fresh:
        if geocode_place(p, dest) is False:
            dropped.append(p["name"])
    if dropped:  # never plot a place the geocoder cannot find
        drop_ids = {p["id"] for p in fresh if p["name"] in dropped}
        for d in new_plan["days"]:
            d["places"] = [p for p in d["places"] if p["id"] not in drop_ids] or d["places"]
    return new_plan, reply.get("swaps") or [], dropped


# ---------------------------------------------------------------- the check

def run(trip_id, simulate=None):
    pk = f"TRIP#{trip_id}"
    steps = []

    def step(name, **info):
        steps.append({"step": name, **info})
        log("recheck_step", trip=trip_id, step=name, **info)

    summary = "no change"
    meta = None
    try:
        meta = TABLE.get_item(Key={"pk": pk, "sk": "META"}).get("Item")
        if not meta or meta.get("status") != "ready":
            step("load", skipped=f"trip is {meta.get('status') if meta else 'missing'}")
            summary = "skipped"
            return
        version = int(meta.get("currentVersion", 0))
        plan = TABLE.get_item(Key={"pk": pk, "sk": f"PLAN#{version:03d}"})["Item"]["plan"]
        start = date.fromisoformat(meta["startDate"])
        ndays = int(meta["days"])
        end = start + timedelta(days=ndays - 1)
        today = datetime.now(timezone.utc).date()
        step("load", version=version, places=sum(len(d["places"]) for d in plan["days"]))

        if today > end:
            delete_schedule(trip_id)
            step("ended", note="trip is over; daily schedule removed")
            summary = "trip ended"
            return

        # 2. weather: deterministic rules
        dest = plan["destination"]
        try:
            wx = weather.check(dest["lat"], dest["lon"], start, ndays, today)
            w_alerts = weather_alerts(plan, meta, wx)
            step("weather", window=wx["window"], source=wx["url"],
                 flaggedDays=[{"date": a["date"], "impact": a["impact"]} for a in w_alerts])
        except Exception as exc:
            w_alerts = []
            step("weather", error=repr(exc)[:200])

        # 3. news
        feed = news.fetch(meta["city"], meta["country"])
        step("news", status=feed["status"], query=feed["query"], articles=len(feed["articles"]),
             headlines=[{"title": a["title"], "url": a["url"]} for a in feed["articles"][:8]])

        # 4. classify
        n_alerts, n_sent, c_error = classify(feed["articles"], plan, meta, start, end)
        step("classify", sent=n_sent, relevant=len(n_alerts), model=LAST_USED["model"] if n_sent and not c_error else None,
             **({"error": c_error} if c_error else {}))

        if simulate:
            sim = simulated_alert(plan, meta, simulate, today)
            n_alerts.append(sim)
            step("simulate", note="demo simulation injected", title=sim["title"])

        new_alerts = store_alerts(pk, w_alerts + n_alerts)
        known = {a["hash"]: a for a in new_alerts}
        # weather alerts seen on earlier checks still count while outdoor places remain exposed
        for a in w_alerts:
            if a["hash"] not in known:
                a["alertId"] = a["hash"][:10]
        step("alerts", new=len(new_alerts), newSevere=sum(1 for a in new_alerts if a["severity"] >= 2))

        # 5. re-plan only if needed
        triggers = [a for a in w_alerts if a["affectedPlaceIds"]]
        triggers += [a for a in new_alerts if a["type"] != "weather" and a["severity"] >= 2]
        changes, new_version = [], version
        if triggers:
            all_dates = {d["date"] for d in plan["days"] if d["date"] >= today.isoformat()}
            allowed, removable = set(), set()
            for a in triggers:
                if a["affectedPlaceIds"]:
                    removable.update(a["affectedPlaceIds"])
                    allowed.update(d["date"] for d in plan["days"] if any(p["id"] in a["affectedPlaceIds"] for p in d["places"]))
                else:  # area-wide alert: the model may touch any remaining day, but outdoor places only
                    allowed |= all_dates
                    removable.update(p["id"] for d in plan["days"] if d["date"] in all_dates for p in d["places"] if not p.get("indoor"))
            allowed &= all_dates
            if allowed and removable:
                try:
                    new_plan, swaps, dropped = replan(plan, meta, triggers, allowed, removable, version)
                    changes = plandiff.attach_reasons(plandiff.diff(plan, new_plan), swaps, {a["alertId"]: a for a in triggers})
                    step("replan", allowedDays=sorted(allowed), changes=len(changes), droppedUnverified=dropped)
                    if changes:
                        new_version = save_version(pk, version, new_plan, changes, [a["alertId"] for a in triggers])
                        plan = new_plan
                except Exception as exc:
                    step("replan", error=repr(exc)[:200])
            else:
                step("replan", skipped="affected days are in the past")
        else:
            step("replan", skipped="no alert of severity 2+ and no exposed outdoor stop")

        # 6. notify
        severe_new = [a for a in new_alerts if a["severity"] >= 2]
        if new_version != version or severe_new:
            headline = (
                f"Plan updated to v{new_version}: {len(changes)} change(s) after {len(triggers)} alert(s)."
                if new_version != version else f"{len(severe_new)} new alert(s) for your trip; the plan did not need to change."
            )
            mail = emailer.send(meta, trip_id, plan, new_version, changes, severe_new + [a for a in triggers if a not in severe_new], headline)
            step("notify", sent=bool(mail.get("ok")), error=mail.get("error"))
            if mail.get("ok"):
                mark_emailed(pk, severe_new)
        else:
            step("notify", skipped="nothing new")

        summary = (
            f"plan v{version} -> v{new_version}" if new_version != version
            else f"{len(new_alerts)} new alert(s), plan unchanged" if new_alerts else "no change"
        )
    except Exception as exc:
        step("error", error=repr(exc)[:300])
        summary = "check failed"  # not re-raised: an async retry could send a second email
    finally:
        if not meta:
            log("recheck_done", trip=trip_id, summary=summary)
            return
        TABLE.put_item(Item={"pk": pk, "sk": f"CHECK#{now_ts():012d}", "summary": summary,
                             "simulated": bool(simulate), "steps": json.loads(json.dumps(steps, default=str), parse_float=Decimal)})
        TABLE.update_item(
            Key={"pk": pk, "sk": "META"},
            UpdateExpression="SET lastCheckAt = :t REMOVE checkingSince",
            ExpressionAttributeValues={":t": now_ts()},
        )
        log("recheck_done", trip=trip_id, summary=summary)


def save_version(pk, version, plan, changes, alert_ids):
    new_version = version + 1
    plan["version"] = new_version
    TABLE.put_item(
        Item={"pk": pk, "sk": f"PLAN#{new_version:03d}", "version": new_version, "plan": plan,
              "changeLog": changes, "alertIds": alert_ids, "createdAt": now_ts()},
        ConditionExpression="attribute_not_exists(sk)",
    )
    TABLE.update_item(
        Key={"pk": pk, "sk": "META"},
        UpdateExpression="SET currentVersion = :n",
        ConditionExpression="currentVersion = :o",
        ExpressionAttributeValues={":n": new_version, ":o": version},
    )
    return new_version


def delete_schedule(trip_id):
    try:
        boto3.client("scheduler").delete_schedule(Name=f"tv-{trip_id}")
    except Exception as exc:
        log("schedule_delete", trip=trip_id, error=repr(exc)[:200])


def send_current(trip_id):
    """POST /trips/{id}/email: send the current plan as it is."""
    pk = f"TRIP#{trip_id}"
    meta = TABLE.get_item(Key={"pk": pk, "sk": "META"}).get("Item")
    if not meta or not meta.get("currentVersion"):
        return {"ok": False, "error": "trip has no plan"}
    version = int(meta["currentVersion"])
    item = TABLE.get_item(Key={"pk": pk, "sk": f"PLAN#{version:03d}"})["Item"]
    alerts = TABLE.query(
        KeyConditionExpression=Key("pk").eq(pk) & Key("sk").begins_with("ALERT#"), ScanIndexForward=False, Limit=5
    )["Items"]
    result = emailer.send(meta, trip_id, item["plan"], version, item.get("changeLog", []),
                          [a for a in alerts if int(a.get("severity", 0)) >= 2], "Your current plan, as requested.")
    TABLE.update_item(Key={"pk": pk, "sk": "META"}, UpdateExpression="SET lastEmail = :r",
                      ExpressionAttributeValues={":r": {"at": now_ts(), "ok": bool(result.get("ok")), "error": result.get("error")}})
    return result
