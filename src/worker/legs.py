"""Travel legs: the way in (home -> destination on the first day) and the way out (back on the last day).

Each leg is checked at both ends on its travel day: the Open-Meteo forecast (the usual rules plus fog),
and GDELT headlines from the home city that name transport trouble. When a leg is at risk, the alert
names the nearest day within 3 days that is clear at both ends: the "next service you could take".
No model is involved, so this costs no model quota on hourly checks.
"""
import json
import urllib.parse
import urllib.request
from datetime import date, timedelta

import news
import weather
from core import log
from policy import nearest_clear_day

GEO_URL = "https://geocoding-api.open-meteo.com/v1/search"
TRANSPORT = ("airport", "flight", "flights", "airline", "train", "trains", "rail", "railway", "metro", "highway",
             "expressway", "road", "roads", "bus", "ferry", "port")
DISRUPT = ("delay", "delays", "delayed", "cancel", "cancelled", "canceled", "strike", "closed", "closure", "suspend",
           "suspended", "fog", "snow", "storm", "diverted", "stranded", "shutdown", "disrupt", "disrupted", "halt")
FOG_CODES = (45, 48)


def locate(city, country):
    """Open-Meteo geocoding. Returns {"lat", "lon", "name"} or None."""
    url = GEO_URL + "?" + urllib.parse.urlencode({"name": city, "count": 10, "language": "en", "format": "json"})
    try:
        with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "TravelTrip/1.0"}), timeout=10) as r:
            results = json.loads(r.read()).get("results") or []
    except Exception as exc:
        log("origin_geocode_failed", error=repr(exc)[:200])
        return None
    want = (country or "").strip().lower()
    best = next((x for x in results if want and want in str(x.get("country", "")).lower()), results[0] if results else None)
    if not best:
        return None
    return {"lat": round(best["latitude"], 4), "lon": round(best["longitude"], 4),
            "name": ", ".join(str(p) for p in (best.get("name"), best.get("country")) if p)}


TRAVEL_RULES = ("snow", "gust")  # cold and a chance of rain do not stop planes or trains; snow, wind and fog do


def end_reasons(day):
    if not day:
        return []
    reasons = [r for r in weather.flag_reasons(day) if r[0] in TRAVEL_RULES]
    if day.get("weatherCode") in FOG_CODES:
        reasons.append(("fog", "fog expected"))
    return reasons


def end_severity(day, reasons):
    core = [r for r in reasons if r[0] != "fog"]
    return weather.severity(day, core) if core else (2 if reasons else 0)


def _window(lat, lon, around, today):
    first = max(today, around - timedelta(days=3))
    n = (around + timedelta(days=3) - first).days + 1
    return weather.check(lat, lon, first, n, today)


def check(meta, origin, dest, start, end, today, alert_hash):
    """Returns (alerts, info, ok). ok is False when a forecast could not be fetched."""
    home, there = meta.get("fromCity", ""), meta.get("city", "")
    legs = [("outbound", start, f"{home} → {there}"), ("return", end, f"{there} → {home}")]
    alerts, info, ok = [], [], True
    for leg, when, label in legs:
        if when < today or (when - today).days >= weather.HORIZON_DAYS:
            info.append({"leg": leg, "date": when.isoformat(), "note": "outside the forecast window"})
            continue
        try:
            o = _window(origin["lat"], origin["lon"], when, today)
            t = _window(dest["lat"], dest["lon"], when, today)
        except Exception as exc:
            ok = False
            info.append({"leg": leg, "date": when.isoformat(), "error": repr(exc)[:160]})
            continue
        iso = when.isoformat()
        clear = {d: not end_reasons(o["days"].get(d)) and not end_reasons(t["days"].get(d))
                 for d in o["days"] if d in t["days"]}
        alt = nearest_clear_day(iso, clear)
        alt_text = (f"Nearest day clear at both ends: {alt}." if alt
                    else "No clear day within 3 days at both ends: leave extra time at every connection.")
        flagged = []
        for end_name, place, wx in (("home", home, o), ("destination", there, t)):
            day = wx["days"].get(iso)
            reasons = end_reasons(day)
            if not reasons:
                continue
            flagged.append(end_name)
            alerts.append({
                "hash": alert_hash("travel", leg, iso, end_name),
                "type": "travel", "leg": leg, "severity": end_severity(day, reasons), "date": iso,
                "title": f"{leg.capitalize()} trip {label} on {iso}: {', '.join(r for r, _ in reasons)} at {place}",
                "sourceUrl": wx["url"], "sourceName": "Open-Meteo",
                "impact": f"{'; '.join(x for _, x in reasons)} at {place} on the travel day. {alt_text}",
                "area": place, "affectedPlaceIds": [], "affectedPlaces": [], "alternative": alt,
            })
        info.append({"leg": leg, "date": iso, "route": label, "flaggedEnds": flagged, "nearestClearDay": alt})

    # transport headlines from the home city, for legs in the next 2 days
    soon = [(leg, when, label) for leg, when, label in legs if 0 <= (when - today).days <= 2]
    feed = {"status": "skipped", "articles": []}
    if soon and home:
        feed = news.fetch(home, meta.get("fromCountry", ""))
        for a in feed["articles"]:
            words = set(news._fold(a["title"]).split())
            if words & set(TRANSPORT) and words & set(DISRUPT):
                for leg, when, label in soon:
                    alerts.append({
                        "hash": alert_hash("travel-news", leg, a["url"]),
                        "type": "travel", "leg": leg, "severity": 2, "date": when.isoformat(),
                        "title": a["title"], "sourceUrl": a["url"], "sourceName": a.get("domain", ""),
                        "seenDate": a.get("seenDate"),
                        "impact": f"Transport trouble reported in {home} before your {leg} trip on {when.isoformat()}; check with your carrier.",
                        "area": home, "affectedPlaceIds": [], "affectedPlaces": [],
                    })
    info.append({"homeNews": feed["status"], "articles": len(feed["articles"])})
    return alerts, info, ok
