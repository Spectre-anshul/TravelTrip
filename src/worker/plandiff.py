"""Merging a model re-plan into the current plan, and computing the diff in code.

The model proposes replacement days; this module decides what is accepted:
- only days in `allowed_dates` may change; every other day is copied word for word;
- a place may only disappear if it is in `removable_ids`; anything else the model
  dropped is put back;
- a place the model kept (same id and name) is the old object verbatim, so photos
  and geocoder results survive.
"""
import copy


def _key(name):
    return " ".join(str(name).lower().split())


def merge(old_plan, proposed_days, allowed_dates, removable_ids, new_id_prefix):
    """Returns (new_plan, new_places) where new_places are the dicts that still need geocoding."""
    new_plan = copy.deepcopy(old_plan)
    proposed = {d.get("date"): d for d in proposed_days if isinstance(d, dict)}
    new_places = []
    for di, day in enumerate(new_plan["days"]):
        date = day.get("date")
        if date not in allowed_dates or date not in proposed:
            continue
        old_by_id = {p.get("id"): p for p in day["places"]}
        merged = []
        for pi, p in enumerate(proposed[date].get("places") or []):
            if not isinstance(p, dict) or not p.get("name"):
                continue
            old = old_by_id.get(p.get("id"))
            if old is not None and _key(old["name"]) == _key(p["name"]):
                kept = copy.deepcopy(old)
                # the model may move a kept place in time; accept only the time
                if p.get("startTime"):
                    kept["startTime"] = str(p["startTime"])
                merged.append(kept)
                continue
            fresh = {k: p.get(k) for k in (
                "name", "category", "startTime", "durationMin", "costUsd", "indoor", "why", "localTip", "winterNote"
            ) if p.get(k) is not None}
            fresh["id"] = f"{new_id_prefix}d{di + 1}n{pi + 1}"
            fresh.setdefault("indoor", True)
            merged.append(fresh)
            new_places.append(fresh)
        present = {p["id"] for p in merged}
        for old in day["places"]:
            if old["id"] not in present and old["id"] not in removable_ids:
                merged.append(copy.deepcopy(old))  # not allowed to go: restore it
        merged.sort(key=lambda p: str(p.get("startTime", "")))
        if merged:
            day["places"] = merged
            if proposed[date].get("theme"):
                day["theme"] = str(proposed[date]["theme"])[:80]
    return new_plan, new_places


def diff(old_plan, new_plan):
    """Per-day list of removed / added / moved places, computed only from the two plans."""
    changes = []
    old_days = {d.get("date"): d for d in old_plan.get("days", [])}
    for day in new_plan.get("days", []):
        date = day.get("date")
        old = old_days.get(date, {"places": []})
        old_ids = {p["id"]: p for p in old["places"]}
        new_ids = {p["id"]: p for p in day["places"]}
        for pid, p in old_ids.items():
            if pid not in new_ids:
                changes.append({"date": date, "type": "removed", "placeId": pid, "place": p["name"]})
        for pid, p in new_ids.items():
            if pid not in old_ids:
                changes.append({"date": date, "type": "added", "placeId": pid, "place": p["name"]})
            elif str(old_ids[pid].get("startTime")) != str(p.get("startTime")):
                changes.append({
                    "date": date, "type": "moved", "placeId": pid, "place": p["name"],
                    "from": str(old_ids[pid].get("startTime")), "to": str(p.get("startTime")),
                })
    return changes


def attach_reasons(changes, swaps, alerts_by_id):
    """Link each change to the alert the model cited; drop citations of unknown alerts."""
    by_removed, by_added = {}, {}
    for s in swaps or []:
        if not isinstance(s, dict) or s.get("alertId") not in alerts_by_id:
            continue
        if s.get("removedId"):
            by_removed[str(s["removedId"])] = s
        if s.get("added"):
            by_added[_key(s["added"])] = s
    for c in changes:
        s = by_removed.get(c["placeId"]) if c["type"] == "removed" else by_added.get(_key(c["place"]))
        if s:
            alert = alerts_by_id[s["alertId"]]
            c["alertId"] = s["alertId"]
            c["reason"] = str(s.get("reason", ""))[:200]
            c["sourceUrl"] = alert.get("sourceUrl")
            c["sourceTitle"] = alert.get("title")
    return changes
