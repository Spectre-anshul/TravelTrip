"""Weather check: Open-Meteo daily forecast plus four fixed rules. No model involved."""
import json
import os
import urllib.parse
import urllib.request
from datetime import date, timedelta

FORECAST_URL = "https://api.open-meteo.com/v1/forecast"
HORIZON_DAYS = 16  # Open-Meteo forecasts reach about 16 days ahead

RAIN_PCT = 70
SNOW_CM = float(os.environ.get("SNOW_CM_THRESHOLD", "5"))
COLD_C = -10
GUST_KMH = 50

DAILY_FIELDS = "precipitation_probability_max,snowfall_sum,temperature_2m_min,temperature_2m_max,wind_gusts_10m_max,weather_code"


def flag_reasons(day):
    """Return [(rule, text)] for every rule the day breaks. Missing values never flag."""
    reasons = []
    p, s, t, g = day.get("precipProb"), day.get("snowCm"), day.get("tMinC"), day.get("gustKmh")
    if p is not None and p >= RAIN_PCT:
        reasons.append(("precip", f"{p:.0f}% chance of rain or snow"))
    if s is not None and s > SNOW_CM:
        reasons.append(("snow", f"{s:.1f} cm of snowfall"))
    if t is not None and t < COLD_C:
        reasons.append(("cold", f"low of {t:.0f} °C"))
    if g is not None and g >= GUST_KMH:
        reasons.append(("gust", f"wind gusts up to {g:.0f} km/h"))
    return reasons


def severity(day, reasons):
    if not reasons:
        return 0
    s, t, g = day.get("snowCm") or 0, day.get("tMinC"), day.get("gustKmh") or 0
    if s >= 20 or g >= 80 or (t is not None and t <= -20):
        return 3
    return 2


def forecast_window(start, ndays, today):
    """The part of the trip the forecast can see, or None."""
    first = max(start, today)
    last = min(start + timedelta(days=ndays - 1), today + timedelta(days=HORIZON_DAYS - 1))
    return (first, last) if first <= last else None


def forecast_url(lat, lon, first, last):
    query = urllib.parse.urlencode(
        {
            "latitude": f"{float(lat):.4f}",
            "longitude": f"{float(lon):.4f}",
            "daily": DAILY_FIELDS,
            "timezone": "auto",
            "start_date": first.isoformat(),
            "end_date": last.isoformat(),
        }
    )
    return f"{FORECAST_URL}?{query}"


def parse_daily(payload):
    daily = payload.get("daily") or {}
    out = {}
    for i, d in enumerate(daily.get("time", [])):
        def val(key):
            seq = daily.get(key) or []
            return seq[i] if i < len(seq) else None

        out[d] = {
            "precipProb": val("precipitation_probability_max"),
            "snowCm": val("snowfall_sum"),
            "tMinC": val("temperature_2m_min"),
            "tMaxC": val("temperature_2m_max"),
            "gustKmh": val("wind_gusts_10m_max"),
            "weatherCode": val("weather_code"),
        }
    return out


def check(lat, lon, start, ndays, today=None):
    """Fetch and evaluate. Returns {"url", "window", "days": {date: {...values, reasons, severity}}}."""
    today = today or date.today()
    window = forecast_window(start, ndays, today)
    if not window:
        return {"url": None, "window": None, "days": {}}
    url = forecast_url(lat, lon, *window)
    req = urllib.request.Request(url, headers={"User-Agent": "TravelTrip/1.0"})
    with urllib.request.urlopen(req, timeout=15) as resp:
        days = parse_daily(json.loads(resp.read()))
    for d in days.values():
        reasons = flag_reasons(d)
        d["reasons"] = reasons
        d["severity"] = severity(d, reasons)
    return {"url": url, "window": [window[0].isoformat(), window[1].isoformat()], "days": days}
