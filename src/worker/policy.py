"""Alert policy: for every issue a check finds, decide whether to tell the traveller now.

The data is patchy (GDELT throttles, forecasts change, one headline can be wrong), so an issue
is not an alert by default. Each one gets a confidence score from four things:

  severity      1 -> 25, 2 -> 50, 3 -> 80 points
  agreement     +15 when weather and news point the same way, +10 per extra news source (max +20)
  recency       news seen < 24 h ago +10, > 48 h ago -10; a forecast <= 2 days out +10, >= 7 days out -15
  confirmation  +20 when the previous check saw the same issue

Decisions (every one is logged in the CHECK# item with its reason):
  alert   tell now: severity 3, a demo simulation, confidence >= ALERT_AT, a watched issue that a
          second check confirmed (confidence >= CONFIRM_AT), or an issue that got worse
  watch   one weak signal: wait for the next check
  repeat  already told and still active: not sent again
  clear   told earlier, gone now, and the data that would show it is fresh: send an all-clear
  dropped a watched issue the next check did not see again
  stale   a source failed: its silence is not read as "all clear", and nothing is sent because of it
  note    the trip is close and the weather is still stale: one honest "we could not confirm" note

State lives in META.alertState: {hash: {status: watch|sent, kind, title, date, severity, count, ...}}.
"""
from datetime import date, datetime, timedelta, timezone

ALERT_AT = 60
CONFIRM_AT = 35
BASE = {1: 25, 2: 50, 3: 80}
WEATHER_WORDS = ("snow", "storm", "blizzard", "flood", "rain", "wind", "gale", "fog", "ice", "icy", "cold",
                 "avalanche", "typhoon", "cyclone", "heat", "weather")


def _news_age_hours(seen, now):
    """GDELT seendate looks like 20261220T101500Z."""
    try:
        t = datetime.strptime(seen, "%Y%m%dT%H%M%SZ").replace(tzinfo=timezone.utc)
    except (TypeError, ValueError):
        return None
    return (now - t).total_seconds() / 3600


def _mentions_weather(a):
    text = f"{a.get('title', '')} {a.get('impact', '')}".lower()
    return any(w in text for w in WEATHER_WORDS)


def score(a, candidates, prev, today, now):
    """Returns (confidence 0-100, [reason, ...])."""
    sev = max(1, min(3, int(a.get("severity", 1))))
    s, why = BASE[sev], [f"severity {sev}"]
    kind = a.get("type")
    news = [c for c in candidates if c.get("type") == "news"]
    weather_flags = [c for c in candidates if c.get("type") == "weather"]

    if kind == "weather" and any(_mentions_weather(n) for n in news):
        s += 15; why.append("news agrees")
    if kind == "news":
        others = len(news) - 1
        if others > 0:
            s += min(20, 10 * others); why.append(f"{others + 1} news sources")
        if weather_flags and _mentions_weather(a):
            s += 15; why.append("forecast agrees")
    if kind == "news":
        age = _news_age_hours(a.get("seenDate"), now)
        if age is not None and age < 24:
            s += 10; why.append("reported in the last 24 h")
        elif age is not None and age > 48:
            s -= 10; why.append("report is over 2 days old")
    if kind in ("weather", "travel") and a.get("date"):
        lead = (date.fromisoformat(a["date"]) - today).days
        if lead <= 2:
            s += 10; why.append(f"forecast {max(lead, 0)} day(s) out")
        elif lead >= 7:
            s -= 15; why.append(f"forecast {lead} days out, likely to change")
    if prev and prev.get("status") == "watch":
        s += 20; why.append("seen on the last check too")
    return max(0, min(100, s)), why


def _record(a, status, conf, now_ts, prev=None):
    rec = dict(prev or {})
    rec.update({"status": status, "kind": a.get("type"), "title": str(a.get("title", ""))[:160],
                "date": a.get("date"), "severity": int(a.get("severity", 1)), "confidence": conf,
                "lastSeen": now_ts, "count": int((prev or {}).get("count", 0)) + 1})
    rec.setdefault("firstSeen", now_ts)
    if status == "sent" and (prev or {}).get("status") != "sent":
        rec["sentAt"] = now_ts
    return {k: v for k, v in rec.items() if v is not None}


def _source_ok(kind, health):
    if kind == "weather":
        return health["weather"]
    if kind == "news":
        return health["news"]
    if kind == "travel":
        return health["weather"] and health.get("travel", True)
    return True


def decide(candidates, state, health, today, now, trip_start, now_ts):
    """candidates: alerts found by this check. state: META.alertState. health: {"weather": bool, "news": bool,
    "travel": bool, "weatherReason": str, "newsReason": str}. Returns (decisions, new_state)."""
    state = dict(state or {})
    decisions, new_state, seen = [], {}, set()
    for a in candidates:
        h = a["hash"]
        if h in seen:
            continue
        seen.add(h)
        prev = state.get(h)
        conf, why = score(a, candidates, prev, today, now)
        sev = int(a.get("severity", 1))
        if prev and prev.get("status") == "sent":
            if sev > int(prev.get("severity", 0)):
                d, reason = "alert", f"got worse since we told you (severity {prev.get('severity')} -> {sev})"
            else:
                d, reason = "repeat", "already told you; still active, so not sent again"
        elif a.get("simulated"):
            d, reason = "alert", "demo simulation"
        elif sev >= 3:
            d, reason = "alert", "severe: alert straight away"
        elif conf >= ALERT_AT:
            d, reason = "alert", f"confidence {conf} >= {ALERT_AT}"
        elif prev and prev.get("status") == "watch" and conf >= CONFIRM_AT:
            d, reason = "alert", "confirmed by a second check"
        else:
            d, reason = "watch", f"confidence {conf} < {ALERT_AT}: one weak signal, waiting for the next check"
        a["confidence"], a["decision"] = conf, d
        new_state[h] = _record(a, "sent" if d in ("alert", "repeat") else "watch", conf, now_ts, prev)
        decisions.append({"hash": h, "kind": a.get("type"), "title": a.get("title"), "date": a.get("date"),
                          "severity": sev, "confidence": conf, "decision": d, "reason": reason, "factors": why})

    for h, prev in state.items():
        if h in seen or h.startswith("_"):
            continue
        kind, title = prev.get("kind"), prev.get("title")
        past = prev.get("date") and prev["date"] < today.isoformat()
        if past:
            continue  # the day is over: forget it quietly
        if not _source_ok(kind, health):
            new_state[h] = prev
            decisions.append({"hash": h, "kind": kind, "title": title, "date": prev.get("date"), "decision": "stale",
                              "reason": f"not seen this time, but the {kind} source failed, so it is not treated as cleared"})
        elif prev.get("status") == "sent":
            decisions.append({"hash": h, "kind": kind, "title": title, "date": prev.get("date"), "decision": "clear",
                              "reason": "gone on fresh data: all-clear sent"})
        else:
            decisions.append({"hash": h, "kind": kind, "title": title, "date": prev.get("date"), "decision": "dropped",
                              "reason": "not confirmed by this check"})

    for src in ("weather", "news"):
        if not health[src]:
            decisions.append({"kind": src, "decision": "stale", "title": f"{src} data unavailable",
                              "reason": health.get(f"{src}Reason") or "source failed; nothing inferred from its silence"})

    # an honest note when the trip is close and the weather still cannot be confirmed
    hours_to_start = (datetime.combine(trip_start, datetime.min.time(), timezone.utc) - now).total_seconds() / 3600
    if not health["weather"] and hours_to_start <= 48 and not state.get("_staleNote"):
        decisions.append({"kind": "weather", "decision": "note",
                          "title": f"Could not confirm conditions for {trip_start.isoformat()}",
                          "reason": "trip starts within 48 h and the forecast is unavailable: one note, sent once"})
        new_state["_staleNote"] = {"sentAt": now_ts}
    elif state.get("_staleNote"):
        new_state["_staleNote"] = state["_staleNote"]
    return decisions, new_state


def cadence(trip_start, now):
    """How often to re-check: daily far out, every 6 h inside 72 h, hourly inside 24 h and during the trip."""
    hours = (datetime.combine(trip_start, datetime.min.time(), timezone.utc) - now).total_seconds() / 3600
    if hours > 72:
        return "rate(1 day)", "trip is more than 3 days away"
    if hours > 24:
        return "rate(6 hours)", "trip starts within 72 hours"
    return "rate(1 hour)", "trip starts within 24 hours" if hours > 0 else "trip is under way"


def nearest_clear_day(leg_date, ok_by_date):
    """ok_by_date: {iso: bool} for dates where both ends were checked. The closest clear day, earlier first."""
    d0 = date.fromisoformat(leg_date)
    for off in (1, 2, 3):
        for cand in (d0 - timedelta(days=off), d0 + timedelta(days=off)):
            if ok_by_date.get(cand.isoformat()):
                return cand.isoformat()
    return None
