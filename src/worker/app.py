"""Worker Lambda: generates a trip plan, re-checks it, emails it.

Started asynchronously by the api Lambda or by EventBridge Scheduler with
{"tripId": "...", "action": "generate" | "recheck" | "email", "simulate": "storm"?}.
"""
import json
from datetime import datetime, timezone

import legs
import mustsee
import photos
import policy
import recheck
import schedules
from core import LAST_USED, TABLE, call_model, extract_json, geocode_place, now_ts



SYSTEM_PROMPT = (
    "You are a careful travel planner for cold-season trips. "
    "Reply with one JSON object only: no markdown, no code fences, no commentary. "
    "Use only real, well-known places that exist. Do not invent reviews, ratings or news."
)

SCHEMA_HINT = """{
  "destination": {"city": "string", "country": "string", "lat": 0.0, "lon": 0.0},
  "days": [
    {
      "date": "YYYY-MM-DD",
      "theme": "short title",
      "places": [
        {
          "id": "d1p1",
          "name": "real place name",
          "category": "landmark|food|nature|culture|shopping|adventure|nightlife",
          "lat": 0.0,
          "lon": 0.0,
          "startTime": "HH:MM",
          "durationMin": 90,
          "costUsd": 10,
          "indoor": true,
          "why": "one sentence",
          "localTip": "one practical tip",
          "winterNote": "one sentence about cold, snow, daylight or closures"
        }
      ]
    }
  ]
}"""




INTEREST_NOTES = {
    "local life": "local life means everyday places locals use: neighbourhood markets, bakeries, cafes, food halls, "
                  "public saunas or baths, parks, local transport rides; not only the famous sights",
}


def build_prompt(meta, musts=()):
    picked = [i for i in (meta.get("interests") or [])]
    interests = ", ".join(picked) or "general sightseeing"
    notes = "".join(f"- {INTEREST_NOTES[i]}.\n" for i in picked if i in INTEREST_NOTES)
    # musts hold geocoder names only (see mustsee.py), never the traveller's own text
    must_rule = ("- The traveller must visit every place in this JSON list (names from a map service): "
                 f"{json.dumps([m['name'] for m in musts], ensure_ascii=False)}. Use these exact names and put each "
                 "on a day and time when it is open.\n") if musts else ""
    return (
        f"Plan a {meta['days']}-day trip to {meta['city']}, {meta['country']} "
        f"starting {meta['startDate']}. Total budget {meta['budgetUsd']} USD, "
        f"interests: {interests}.\n"
        "Rules:\n"
        f"{notes}{must_rule}"
        "- 3 to 4 places per day, ordered by time, with realistic travel between them.\n"
        "- Balance indoor and outdoor places; put outdoor places in daylight hours.\n"
        "- destination.lat and destination.lon are the city centre.\n"
        "- Costs are per person and the sum must stay within the budget.\n"
        "- Dates are consecutive starting from the start date.\n"
        f"Return exactly this JSON shape:\n{SCHEMA_HINT}"
    )






def validate_plan(plan):
    if not isinstance(plan, dict) or not isinstance(plan.get("days"), list) or not plan["days"]:
        raise ValueError("plan has no days")
    dest = plan.get("destination") or {}
    if "lat" not in dest or "lon" not in dest:
        raise ValueError("destination has no coordinates")
    for i, day in enumerate(plan["days"], start=1):
        if not isinstance(day.get("places"), list) or not day["places"]:
            raise ValueError(f"day {i} has no places")
        for j, place in enumerate(day["places"], start=1):
            if not place.get("name"):
                raise ValueError(f"day {i} place {j} has no name")
            place.setdefault("id", f"d{i}p{j}")
            place.setdefault("indoor", True)
    return plan


def generate_valid_plan(meta, musts=()):
    prompt = build_prompt(meta, musts)
    last_error = None
    for attempt in range(2):
        text = call_model(SYSTEM_PROMPT, prompt if attempt == 0 else f"{prompt}\n\nYour previous reply was rejected: {last_error}. Fix it.", purpose="generate")
        try:
            plan = validate_plan(extract_json(text))
            left_out = mustsee.missing(musts, plan)
            if left_out and attempt == 0:  # one retry; after that mustsee.pin adds them itself
                raise ValueError("the plan leaves out the must-visit places " + ", ".join(m["name"] for m in left_out))
            return plan
        except (ValueError, json.JSONDecodeError) as exc:
            last_error = str(exc)[:200]
            print(f"plan rejected on attempt {attempt + 1}: {last_error}")
    raise ValueError(f"model did not return a valid plan: {last_error}")


def geocode_places(plan):
    """Replace model coordinates with geocoder results; drop places it cannot find.

    If the geocoder itself errors (service problem, old boto3), keep the places
    but mark them unverified, so one outage does not empty the plan.
    """
    dest = plan["destination"]
    kept, dropped = 0, 0
    for day in plan["days"]:
        good = []
        for place in day["places"]:
            if place.get("mustSee"):  # already placed by the geocoder in mustsee.verify
                good.append(place)
                kept += 1
                continue
            if geocode_place(place, dest) is False:
                dropped += 1
                continue
            good.append(place)
            kept += 1
        day["places"] = good
    plan["days"] = [d for d in plan["days"] if d["places"]]
    if not plan["days"]:
        raise ValueError("no place could be verified")
    print(f"geocoding kept {kept}, dropped {dropped}")
    return plan


def put_check(pk, summary, **extra):
    TABLE.put_item(Item={"pk": pk, "sk": f"CHECK#{now_ts():012d}", "summary": summary, **extra})


def ensure_schedule(trip_id, meta):
    """The trip's re-check schedule; its rate then follows policy.cadence on every check."""
    expression, _why = policy.cadence(datetime.strptime(meta["startDate"], "%Y-%m-%d").date(), datetime.now(timezone.utc))
    if not schedules.put(trip_id, meta, expression):
        TABLE.update_item(Key={"pk": f"TRIP#{trip_id}", "sk": "META"}, UpdateExpression="SET cadence = :c",
                          ExpressionAttributeValues={":c": expression})


def set_stage(pk, stage):
    """Progress shown on the generating screen: planning -> geocoding -> photos -> ready."""
    TABLE.update_item(Key={"pk": pk, "sk": "META"}, UpdateExpression="SET stage = :s", ExpressionAttributeValues={":s": stage})


def check_must_sees(pk, meta):
    """Geocode the traveller's must-visit places; store what was found and what was turned down, and why."""
    typed = [str(t) for t in (meta.get("mustSee") or [])]
    if not typed:
        return []
    set_stage(pk, "checking places")
    centre = legs.locate(meta["city"], meta["country"])
    if not centre:
        found, rejected = [], [{"typed": t, "reason": f"could not find {meta['city']} on the map"} for t in typed]
    else:
        found, rejected = mustsee.verify(typed, meta["city"], meta["country"], centre)
    TABLE.update_item(Key={"pk": pk, "sk": "META"}, UpdateExpression="SET mustSeeFound = :f, mustSeeRejected = :r",
                      ExpressionAttributeValues={":f": [{"typed": f["typed"], "name": f["name"]} for f in found],
                                                 ":r": rejected})
    return found


def do_generate(trip_id):
    """Returns True when a plan was saved."""
    pk = f"TRIP#{trip_id}"
    meta = TABLE.get_item(Key={"pk": pk, "sk": "META"})["Item"]
    try:
        musts = check_must_sees(pk, meta)
        set_stage(pk, "planning")
        plan = generate_valid_plan(meta, musts)
        set_stage(pk, "geocoding")
        plan = mustsee.pin(musts, plan)
        plan = geocode_places(plan)
        set_stage(pk, "photos")
        photos.add_photos([p for d in plan["days"] for p in d["places"]])
        plan.update({"startDate": meta["startDate"], "dayCount": int(meta["days"]), "budgetUsd": meta["budgetUsd"], "version": 1})
        TABLE.put_item(
            Item={
                "pk": pk,
                "sk": "PLAN#001",
                "version": 1,
                "plan": plan,
                "changeLog": [],
                "createdAt": now_ts(),
            }
        )
        TABLE.update_item(
            Key={"pk": pk, "sk": "META"},
            # checkingSince: the first re-check starts right after this, in the same invocation
            UpdateExpression="SET #s = :s, stage = :s, currentVersion = :v, lastCheckAt = :t, checkingSince = :t",
            ExpressionAttributeNames={"#s": "status"},
            ExpressionAttributeValues={":s": "ready", ":v": 1, ":t": now_ts()},
        )
        put_check(pk, "plan generated", model=LAST_USED["model"])
        ensure_schedule(trip_id, meta)
        return True
    except Exception as exc:
        print(f"generate failed for {trip_id}: {exc!r}")
        TABLE.update_item(
            Key={"pk": pk, "sk": "META"},
            UpdateExpression="SET #s = :s, errorMessage = :m",
            ExpressionAttributeNames={"#s": "status"},
            ExpressionAttributeValues={":s": "error", ":m": str(exc)[:300]},
        )
        return False


def handler(event, _context):
    trip_id, action = event.get("tripId"), event.get("action")
    print(f"worker start: trip={trip_id} action={action}")
    if not trip_id:
        return {"ok": False, "error": "tripId missing"}
    if action == "generate":
        if do_generate(trip_id):
            recheck.run(trip_id)  # first check straight after generation
    elif action == "recheck":
        recheck.run(trip_id, simulate=event.get("simulate"))
    elif action == "email":
        return recheck.send_current(trip_id)
    else:
        return {"ok": False, "error": f"unknown action {action!r}"}
    return {"ok": True}
