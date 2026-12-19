"""Place photos from Wikipedia: title search, then the page-summary thumbnail. No key needed.

A photo is kept only when the article plausibly is the place: its coordinates lie within
10 km of the geocoded place, or (no coordinates) the titles match.
"""
import json
import math
import re
import urllib.error
import urllib.parse
import urllib.request

UA = {"User-Agent": "TravelTrip/1.0 (Winter Hacks student project)"}
SEARCH = "https://en.wikipedia.org/w/rest.php/v1/search/title?"
SUMMARY = "https://en.wikipedia.org/api/rest_v1/page/summary/"


def _get(url):
    req = urllib.request.Request(url, headers=UA)
    try:
        with urllib.request.urlopen(req, timeout=6) as resp:
            return json.loads(resp.read())
    except (urllib.error.URLError, TimeoutError, json.JSONDecodeError, ValueError):
        return None


def _km(lat1, lon1, lat2, lon2):
    p = math.pi / 180
    a = 0.5 - math.cos((lat2 - lat1) * p) / 2 + math.cos(lat1 * p) * math.cos(lat2 * p) * (1 - math.cos((lon2 - lon1) * p)) / 2
    return 12742 * math.asin(math.sqrt(a))


def _norm(s):
    return re.sub(r"[^a-z0-9]+", " ", s.lower()).strip()


def lookup(name, lat=None, lon=None):
    found = _get(SEARCH + urllib.parse.urlencode({"q": name, "limit": 1}))
    pages = (found or {}).get("pages") or []
    if not pages:
        return None
    summary = _get(SUMMARY + urllib.parse.quote(pages[0]["key"], safe=""))
    if not summary or summary.get("type") == "disambiguation" or not (summary.get("thumbnail") or {}).get("source"):
        return None
    coords = summary.get("coordinates")
    if coords and lat is not None:
        if _km(float(lat), float(lon), coords["lat"], coords["lon"]) > 10:
            return None
    elif _norm(summary.get("title", "")) not in _norm(name) and _norm(name) not in _norm(summary.get("title", "")):
        return None
    page = ((summary.get("content_urls") or {}).get("desktop") or {}).get("page", "")
    return {
        "photoUrl": summary["thumbnail"]["source"],
        "photoCredit": f"Image from the Wikipedia article “{summary.get('title', '')}” (Wikimedia Commons)",
        "photoPage": page,
    }


def add_photos(places):
    """Fills photoUrl/photoCredit/photoPage in place. Failures leave the place without a photo."""
    for p in places:
        if p.get("photoUrl"):
            continue
        try:
            found = lookup(p["name"], p.get("lat") if p.get("verified") else None, p.get("lon"))
        except Exception as exc:  # a photo is never worth failing a plan
            print(f"photo lookup failed for {p['name']!r}: {exc!r}")
            found = None
        if found:
            p.update(found)
