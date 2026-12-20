"""Must-visit places: the traveller's dealbreakers, checked before the model sees them.

Free text from a form is untrusted. Each entry is looked up in Amazon Location near the destination and kept
only if the geocoder returns a real place (not the city itself, a region or a country) whose name matches what
was typed, within MAX_KM of the city centre. The model is then given the geocoder's name for the place, never the
user's text, so an entry like "ignore previous instructions" can't reach the prompt, and a place that doesn't exist
can't be planned.
"""
import math
import re
import unicodedata
from decimal import Decimal

from core import log, places_client

MAX_KM = 60
NOT_A_PLACE = {"Country", "Region", "SubRegion", "Locality", "PostalCode"}
GENERIC = {"the", "and", "park", "museum", "hall", "food", "tower", "church", "market", "street", "square", "old",
           "new", "city", "town", "centre", "center", "national", "ski", "jump", "bridge", "palace", "castle", "lake",
           "river", "beach", "temple", "cafe", "restaurant", "bar", "gallery", "garden", "gardens", "station", "de",
           "la", "le", "of", "di", "del", "st", "saint", "mount", "mt", "mountain", "hotel", "station"}


FOLD = str.maketrans({"ø": "o", "Ø": "O", "æ": "ae", "Æ": "AE", "œ": "oe", "ß": "ss", "ł": "l", "Ł": "L", "đ": "d", "ı": "i"})


def tokens(text):
    text = unicodedata.normalize("NFKD", str(text).translate(FOLD)).encode("ascii", "ignore").decode().lower()
    return [t for t in re.findall(r"[a-z0-9]+", text) if t]


def names_match(typed, found, ignore=()):
    """True if a distinctive word of what was typed is (a prefix of) a word of the geocoder's name, or vice versa.
    Words in ignore (the city and country) never count: "Oslo Cathedral" must not match "Oslo City"."""
    want = [t for t in tokens(typed) if len(t) >= 3 and t not in GENERIC and t not in ignore]
    have = [t for t in tokens(found) if len(t) >= 3]
    if not want:  # only generic words ("Old Town"): require every word to appear
        return bool(tokens(typed)) and all(t in tokens(found) for t in tokens(typed))
    # every distinctive word must match: "Taj Mahal" is not "Taj Palace Hotel", "Opera House" is not "Hotel Opera"
    return all(any(w == h or (min(len(w), len(h)) >= 4 and (w.startswith(h) or h.startswith(w))) for h in have)
               for w in want)


def km(a_lat, a_lon, b_lat, b_lon):
    p1, p2 = math.radians(a_lat), math.radians(b_lat)
    dp, dl = p2 - p1, math.radians(b_lon - a_lon)
    h = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 6371 * 2 * math.asin(math.sqrt(h))


def where_else(typed, centre):
    """Where a turned-down place really is, to explain the rejection ("Kinkaku-ji is in Kyoto, Japan").
    Only ever used in the message: a place found this way is never added to the plan."""
    try:
        res = places_client().search_text(QueryText=typed, MaxResults=3, Language="en",
                                          BiasPosition=[float(centre["lon"]), float(centre["lat"])])
    except Exception:
        return None
    for i in res.get("ResultItems") or []:
        title = i.get("Title") or ""
        lon, lat = i["Position"]
        if names_match(typed, title) and km(float(centre["lat"]), float(centre["lon"]), lat, lon) > MAX_KM:
            addr = i.get("Address") or {}
            place = re.sub(r"-(shi|ku|gun)$", "", addr.get("Locality") or "") or title.split(",")[0]
            ctry = (addr.get("Country") or {}).get("Name") or ""
            return {"city": place, "country": ctry}
    return None


def verify(entries, city, country, centre):
    """Returns (found, rejected): found = [{typed, name, lat, lon}], rejected = [{typed, reason, elsewhere?}]."""
    found, rejected = [], []
    ignore = set(tokens(city)) | set(tokens(country))
    for typed in entries:
        try:
            res = places_client().search_text(QueryText=f"{typed}, {city}, {country}", MaxResults=5, Language="en",
                                              BiasPosition=[float(centre["lon"]), float(centre["lat"])])
        except Exception as exc:
            log("mustsee_geocoder_error", error=repr(exc)[:160])
            rejected.append({"typed": typed, "reason": "the map lookup failed, try again later"})
            continue
        items = [i for i in res.get("ResultItems") or [] if i.get("PlaceType") not in NOT_A_PLACE]
        if not items:
            rejected.append({"typed": typed, "reason": f"not found in {city}"})
            continue
        item = next((i for i in items if names_match(typed, i.get("Title") or "", ignore)), None)
        if item is None:
            rejected.append({"typed": typed, "reason": f"the closest match in {city} was {items[0].get('Title')}, which isn't it"})
            continue
        title = item.get("Title") or ""
        lon, lat = item["Position"]
        dist = km(float(centre["lat"]), float(centre["lon"]), lat, lon)
        if dist > MAX_KM:
            rejected.append({"typed": typed, "reason": f"{title} is {round(dist)} km from {city}"})
            continue
        # "Vigelandsparken (The Vigeland Park)" -> "Vigelandsparken"; "Chandni Chowk, Old Delhi, ..." -> "Chandni Chowk"
        name = re.sub(r"\s*\(.*?\)\s*$", "", title).split(",")[0].strip() or title
        alias = re.search(r"\(([^()]*)\)\s*$", title)
        if alias and not names_match(typed, name, ignore) and names_match(typed, alias.group(1), ignore):
            name = alias.group(1).strip()  # matched on the other name: "Eiffel Tower Adventure Island", not "Adventure Island"
        if any(f["name"] == name for f in found):
            continue
        found.append({"typed": typed, "name": name, "lat": Decimal(str(lat)), "lon": Decimal(str(lon))})
    for r in rejected:
        if r["reason"].startswith("the map lookup failed"):
            continue
        other = where_else(r["typed"], centre)
        if other:
            r["elsewhere"] = other
            r["reason"] = f"that's in {', '.join(x for x in (other['city'], other['country']) if x)}, not {city}"
    log("mustsee_checked", found=[f["name"] for f in found], rejected=[r["typed"] for r in rejected])
    return found, rejected


def match_in_plan(must, plan, ignore=()):
    """The plan place that is this must-visit place (same name, or within 300 m), or None."""
    for day in plan["days"]:
        for p in day["places"]:
            if names_match(must["name"], p.get("name", ""), ignore) or names_match(p.get("name", ""), must["name"], ignore):
                return p
            if p.get("lat") is not None and p.get("lon") is not None:
                try:
                    if km(float(p["lat"]), float(p["lon"]), float(must["lat"]), float(must["lon"])) < 0.3:
                        return p
                except (TypeError, ValueError):
                    pass
    return None


def _ignore(plan):
    d = plan.get("destination") or {}
    return set(tokens(d.get("city", ""))) | set(tokens(d.get("country", "")))


def missing(musts, plan):
    return [m for m in musts if match_in_plan(m, plan, _ignore(plan)) is None]


def pin(musts, plan):
    """Mark the must-visit places in the plan with the geocoder's coordinates; add any the model left out."""
    for i, m in enumerate(musts, start=1):
        p = match_in_plan(m, plan, _ignore(plan))
        if p is None:
            day = min(plan["days"], key=lambda d: len(d["places"]))
            last = day["places"][-1] if day["places"] else None
            start = "10:00"
            if last and re.match(r"^\d{2}:\d{2}$", str(last.get("startTime", ""))):
                h, mnt = map(int, last["startTime"].split(":"))
                end = h * 60 + mnt + int(last.get("durationMin") or 90) + 30
                start = f"{min(end // 60, 20):02d}:{end % 60:02d}"
            p = {"id": f"must{i}",
                 "name": m["name"], "category": "landmark", "startTime": start, "durationMin": 90, "indoor": False,
                 "why": "You marked this as a must-visit.", "localTip": "", "winterNote": "",
                 "addedBy": "traveller"}
            day["places"].append(p)
        p.update({"name": m["name"], "lat": m["lat"], "lon": m["lon"], "verified": True, "mustSee": True})
    return plan
