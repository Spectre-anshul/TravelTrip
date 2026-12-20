"""Re-evaluation engine: load -> cadence -> weather -> news -> classify -> travel legs -> policy -> re-plan -> notify.

Every step is logged as a JSON line (CloudWatch) and kept in one CHECK# item (shown in the UI).
"""
import hashlib
import json
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal

from boto3.dynamodb.conditions import Key

import emailer
import legs
import news
import plandiff
import policy
import schedules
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
            "hash": alert_hash("weather", day["date"]),  # one issue per day; rules can shift between forecasts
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
            "seenDate": article.get("seenDate"),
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
                Item={"pk": pk, "sk": f"SEEN#{a['hash']}#{a['severity']}", "createdAt": ts},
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

def classify_cached(meta, pk, articles, plan, start, end):
    """Classify only when the set of headlines changed since the last check: hourly checks near the
    trip would otherwise spend model quota on the same headlines again."""
    sig = alert_hash(*sorted(a["url"] for a in articles)) if articles else ""
    if articles and sig == meta.get("newsSig") and isinstance(meta.get("newsAlerts"), list):
        return [dict(plain(a)) for a in meta["newsAlerts"]], len(articles), None, True
    alerts, n_sent, error = classify(articles, plan, meta, start, end)
    if not error:
        TABLE.update_item(Key={"pk": pk, "sk": "META"}, UpdateExpression="SET newsSig = :s, newsAlerts = :a",
                          ExpressionAttributeValues={":s": sig, ":a": to_dynamo(alerts)})
    return alerts, n_sent, error, False


def to_dynamo(value):
    return json.loads(json.dumps(value, default=str), parse_float=Decimal)


def travel_check(pk, meta, plan, start, end, today):
    """Returns (alerts, info, ok) for the way in and out, or None when the trip has no home city."""
    if not meta.get("fromCity"):
        return None
    origin = meta.get("origin")
    if not origin:
        origin = legs.locate(meta["fromCity"], meta.get("fromCountry", ""))
        if not origin:
            return [], [{"error": f"could not find {meta['fromCity']} on the map"}], False
        TABLE.update_item(Key={"pk": pk, "sk": "META"}, UpdateExpression="SET origin = :o",
                          ExpressionAttributeValues={":o": to_dynamo(origin)})
    origin = {k: float(v) if k in ("lat", "lon") else v for k, v in origin.items()}
    dest = {"lat": float(plan["destination"]["lat"]), "lon": float(plan["destination"]["lon"])}
    return legs.check(meta, origin, dest, start, end, today, alert_hash)


def sync_cadence(trip_id, pk, meta, start, now):
    expression, why = policy.cadence(start, now)
    if meta.get("cadence") == expression:
        return expression, why, None
    err = schedules.put(trip_id, meta, expression)
    if not err:
        TABLE.update_item(Key={"pk": pk, "sk": "META"}, UpdateExpression="SET cadence = :c",
                          ExpressionAttributeValues={":c": expression})
    return expression, why, err


def claim_run(pk):
    """One check per trip at a time (the schedule, the API and generation can start one together)."""
    now = now_ts()
    try:
        TABLE.update_item(Key={"pk": pk, "sk": "META"}, UpdateExpression="SET runLock = :n",
                          ConditionExpression="attribute_not_exists(runLock) OR runLock < :stale",
                          ExpressionAttributeValues={":n": now, ":stale": now - 290})
        return True
    except TABLE.meta.client.exceptions.ConditionalCheckFailedException:
        return False


def run(trip_id, simulate=None):
    pk = f"TRIP#{trip_id}"
    steps = []

    def step(name, **info):
        steps.append({"step": name, **info})
        log("recheck_step", trip=trip_id, step=name, **info)

    summary = "no change"
    meta = None
    decisions = []
    locked = True
    try:
        meta = TABLE.get_item(Key={"pk": pk, "sk": "META"}).get("Item")
        if not meta or meta.get("status") != "ready":
            step("load", skipped=f"trip is {meta.get('status') if meta else 'missing'}")
            summary = "skipped"
            return
        if not claim_run(pk):
            step("load", skipped="another check of this trip is running")
            summary = "skipped"
            locked = False
            return
        version = int(meta.get("currentVersion", 0))
        plan = TABLE.get_item(Key={"pk": pk, "sk": f"PLAN#{version:03d}"})["Item"]["plan"]
        start = date.fromisoformat(meta["startDate"])
        ndays = int(meta["days"])
        end = start + timedelta(days=ndays - 1)
        now = datetime.now(timezone.utc)
        today = now.date()
        step("load", version=version, places=sum(len(d["places"]) for d in plan["days"]))

        if today > end + timedelta(days=1):
            schedules.delete(trip_id)
            step("ended", note="trip is over; schedule removed")
            summary = "trip ended"
            return

        # 1. how often to look: daily, every 6 h inside 72 h, hourly inside 24 h
        expression, why, c_err = sync_cadence(trip_id, pk, meta, start, now)
        step("cadence", every=expression, why=why, **({"error": c_err} if c_err else {}))

        # 2. weather: deterministic rules
        dest = plan["destination"]
        health = {"weather": True, "news": True, "travel": True}
        try:
            wx = weather.check(dest["lat"], dest["lon"], start, ndays, today)
            w_alerts = weather_alerts(plan, meta, wx)
            step("weather", window=wx["window"], source=wx["url"],
                 flaggedDays=[{"date": a["date"], "impact": a["impact"]} for a in w_alerts])
        except Exception as exc:
            w_alerts = []
            health["weather"], health["weatherReason"] = False, f"Open-Meteo failed: {repr(exc)[:120]}"
            step("weather", error=repr(exc)[:200])

        # 3. news
        feed = news.fetch(meta["city"], meta["country"])
        if feed["status"] not in ("fresh", "cache"):
            health["news"] = False
            health["newsReason"] = ("GDELT refused or failed; using headlines from an older fetch" if feed["status"] == "stale-cache"
                                    else "GDELT refused or failed and nothing is cached")
        step("news", status=feed["status"], query=feed["query"], articles=len(feed["articles"]),
             headlines=[{"title": a["title"], "url": a["url"]} for a in feed["articles"][:8]])

        # 4. classify (reused when the headlines have not changed)
        n_alerts, n_sent, c_error, reused = classify_cached(meta, pk, feed["articles"], plan, start, end)
        step("classify", sent=n_sent, relevant=len(n_alerts), reused=reused,
             model=None if reused or c_error or not n_sent else LAST_USED["model"],
             **({"error": c_error} if c_error else {}))

        # 5. travel legs: home -> destination and back, both ends on the travel day
        t_alerts = []
        travel = travel_check(pk, meta, plan, start, end, today)
        if travel is not None:
            t_alerts, t_info, t_ok = travel
            health["travel"] = t_ok
            step("travel", legs=t_info, flagged=len(t_alerts))

        if simulate:
            sim = simulated_alert(plan, meta, simulate, today)
            n_alerts.append(sim)
            step("simulate", note="demo simulation injected", title=sim["title"])

        # 6. the alert policy: alert, watch, repeat, clear, stale, note
        candidates = w_alerts + n_alerts + t_alerts
        decisions, new_state = policy.decide(candidates, plain(meta.get("alertState") or {}), health, today, now, start, now_ts())
        step("policy", decisions=decisions,
             counts={k: sum(1 for d in decisions if d["decision"] == k) for k in {d["decision"] for d in decisions}})

        active = [a for a in candidates if a.get("decision") in ("alert", "repeat")]
        # only alerts that win the SEEN# conditional write are sent: a second run can never re-send them
        new_alerts = store_alerts(pk, [a for a in candidates if a.get("decision") == "alert"])
        to_send = new_alerts
        for a in active:
            a.setdefault("alertId", a["hash"][:10])
        step("alerts", new=len(new_alerts), newSevere=sum(1 for a in new_alerts if a["severity"] >= 2),
             watching=sum(1 for a in candidates if a.get("decision") == "watch"))

        # 7. re-plan only for issues the policy accepted
        triggers = [a for a in active if a["type"] == "weather" and a["affectedPlaceIds"]]
        triggers += [a for a in to_send if a["type"] in ("news", "simulated") and a["severity"] >= 2]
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
            # a must-visit place is the traveller's dealbreaker: an alert can flag it but never swap it out
            removable -= {p["id"] for d in plan["days"] for p in d["places"] if p.get("mustSee")}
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
            step("replan", skipped="no accepted alert touches the plan")

        # 8. notify: through the SNS alerts topic, which fans out to the email notifier
        clears = [d for d in decisions if d["decision"] == "clear"]
        notes = [d for d in decisions if d["decision"] == "note"]
        if new_version != version or to_send or clears or notes:
            headline = emailer.headline(plan, to_send, changes, clears, notes, version, new_version)
            mail = emailer.send(meta, trip_id, plan, new_version, changes,
                                to_send + [a for a in triggers if a not in to_send], headline,
                                clears=clears, notes=notes, via_topic=True)
            step("notify", sent=bool(mail.get("ok")), channel=mail.get("channel"), error=mail.get("error"))
            if mail.get("ok"):
                mark_emailed(pk, new_alerts)
        else:
            step("notify", skipped="nothing the policy wants to send")

        TABLE.update_item(Key={"pk": pk, "sk": "META"}, UpdateExpression="SET alertState = :s",
                          ExpressionAttributeValues={":s": to_dynamo(new_state)})
        summary = (
            f"plan v{version} -> v{new_version}" if new_version != version
            else f"{len(to_send)} alert(s) sent, plan unchanged" if to_send
            else f"all clear for {len(clears)} issue(s)" if clears
            else f"watching {sum(1 for d in decisions if d['decision'] == 'watch')} issue(s)" if any(d["decision"] == "watch" for d in decisions)
            else "no change"
        )
    except Exception as exc:
        step("error", error=repr(exc)[:300])
        summary = "check failed"  # not re-raised: an async retry could send a second email
    finally:
        if not meta:
            log("recheck_done", trip=trip_id, summary=summary)
            return
        TABLE.put_item(Item={"pk": pk, "sk": f"CHECK#{now_ts():012d}", "summary": summary,
                             "simulated": bool(simulate), "steps": to_dynamo(steps), "decisions": to_dynamo(decisions)})
        TABLE.update_item(
            Key={"pk": pk, "sk": "META"},
            UpdateExpression="SET lastCheckAt = :t REMOVE checkingSince" + (", runLock" if locked else ""),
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
