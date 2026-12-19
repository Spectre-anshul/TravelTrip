"""Worker Lambda: generates a trip plan and (later) re-checks it.

Started asynchronously by the api Lambda or by EventBridge Scheduler with
{"tripId": "...", "action": "generate" | "recheck"}.
"""
import json
import os
import re
import time
from datetime import datetime, timedelta, timezone
from decimal import Decimal

import boto3
from botocore.config import Config

TABLE = boto3.resource("dynamodb").Table(os.environ["TABLE_NAME"])
# Bedrock can be called from a different region than the rest of the stack.
BEDROCK = boto3.client(
    "bedrock-runtime",
    region_name=os.environ.get("BEDROCK_REGION", "us-east-1"),
    config=Config(read_timeout=240, retries={"max_attempts": 2}),
)
MODEL_ID = os.environ["MODEL_ID"]
WORKER_ARN = os.environ.get("WORKER_ARN", "")
SCHEDULER_ROLE_ARN = os.environ.get("SCHEDULER_ROLE_ARN", "")

_places = None


def places_client():
    """Created lazily: an old boto3 without the geo-places client must not break imports."""
    global _places
    if _places is None:
        _places = boto3.client("geo-places")
    return _places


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


def now_ts():
    return int(time.time())


def build_prompt(meta):
    interests = ", ".join(meta.get("interests") or []) or "general sightseeing"
    return (
        f"Plan a {meta['days']}-day trip to {meta['city']}, {meta['country']} "
        f"starting {meta['startDate']}. Total budget {meta['budgetUsd']} USD, "
        f"interests: {interests}.\n"
        "Rules:\n"
        "- 3 to 4 places per day, ordered by time, with realistic travel between them.\n"
        "- Balance indoor and outdoor places; put outdoor places in daylight hours.\n"
        "- destination.lat and destination.lon are the city centre.\n"
        "- Costs are per person and the sum must stay within the budget.\n"
        "- Dates are consecutive starting from the start date.\n"
        f"Return exactly this JSON shape:\n{SCHEMA_HINT}"
    )


def call_model(user_text):
    resp = BEDROCK.converse(
        modelId=MODEL_ID,
        system=[{"text": SYSTEM_PROMPT}],
        messages=[{"role": "user", "content": [{"text": user_text}]}],
        inferenceConfig={"maxTokens": 4000, "temperature": 0.4},
    )
    return resp["output"]["message"]["content"][0]["text"]


def extract_json(text):
    text = re.sub(r"^```(?:json)?|```$", "", text.strip(), flags=re.MULTILINE).strip()
    start, end = text.find("{"), text.rfind("}")
    if start == -1 or end == -1:
        raise ValueError("model reply contains no JSON object")
    # parse_float=Decimal because DynamoDB rejects Python floats
    return json.loads(text[start : end + 1], parse_float=Decimal)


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


def generate_valid_plan(meta):
    prompt = build_prompt(meta)
    last_error = None
    for attempt in range(2):
        text = call_model(prompt if attempt == 0 else f"{prompt}\n\nYour previous reply was rejected: {last_error}. Fix it.")
        try:
            return validate_plan(extract_json(text))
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
    bias = [float(dest["lon"]), float(dest["lat"])]
    city, country = dest.get("city", ""), dest.get("country", "")
    kept, dropped = 0, 0
    for day in plan["days"]:
        good = []
        for place in day["places"]:
            try:
                result = places_client().search_text(
                    QueryText=f"{place['name']}, {city}, {country}",
                    MaxResults=1,
                    BiasPosition=bias,
                )
                items = result.get("ResultItems", [])
                if not items:
                    dropped += 1
                    continue
                lon, lat = items[0]["Position"]
                place["lat"], place["lon"] = Decimal(str(lat)), Decimal(str(lon))
                place["verified"] = True
            except Exception as exc:
                print(f"geocoder error for {place['name']!r}: {exc!r}")
                place["verified"] = False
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
    """One daily re-check per trip until a day after it ends. Failure must not break generation."""
    if not (WORKER_ARN and SCHEDULER_ROLE_ARN):
        return
    try:
        start = datetime.strptime(meta["startDate"], "%Y-%m-%d").replace(tzinfo=timezone.utc)
        end = start + timedelta(days=int(meta["days"]) + 1)
        if end <= datetime.now(timezone.utc):
            return
        boto3.client("scheduler").create_schedule(
            Name=f"tv-{trip_id}",
            ScheduleExpression="rate(1 day)",
            FlexibleTimeWindow={"Mode": "OFF"},
            EndDate=end,
            Target={
                "Arn": WORKER_ARN,
                "RoleArn": SCHEDULER_ROLE_ARN,
                "Input": json.dumps({"tripId": trip_id, "action": "recheck"}),
            },
        )
    except Exception as exc:
        print(f"schedule not created: {exc!r}")


def do_generate(trip_id):
    pk = f"TRIP#{trip_id}"
    meta = TABLE.get_item(Key={"pk": pk, "sk": "META"})["Item"]
    try:
        plan = generate_valid_plan(meta)
        plan = geocode_places(plan)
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
            UpdateExpression="SET #s = :s, currentVersion = :v, lastCheckAt = :t",
            ExpressionAttributeNames={"#s": "status"},
            ExpressionAttributeValues={":s": "ready", ":v": 1, ":t": now_ts()},
        )
        put_check(pk, "plan generated", model=MODEL_ID)
        ensure_schedule(trip_id, meta)
    except Exception as exc:
        print(f"generate failed for {trip_id}: {exc!r}")
        TABLE.update_item(
            Key={"pk": pk, "sk": "META"},
            UpdateExpression="SET #s = :s, errorMessage = :m",
            ExpressionAttributeNames={"#s": "status"},
            ExpressionAttributeValues={":s": "error", ":m": str(exc)[:300]},
        )


def do_recheck(trip_id):
    """TODO (workstream C): weather rules, news fetch + classify, minimal re-plan, diff, email.

    For now it only records that a check ran, so the on-open and scheduled
    triggers can be tested end to end.
    """
    pk = f"TRIP#{trip_id}"
    put_check(pk, "re-check ran (engine not implemented yet)")
    TABLE.update_item(
        Key={"pk": pk, "sk": "META"},
        UpdateExpression="SET lastCheckAt = :t REMOVE checkingSince",
        ExpressionAttributeValues={":t": now_ts()},
    )


def handler(event, _context):
    trip_id, action = event.get("tripId"), event.get("action")
    print(f"worker start: trip={trip_id} action={action}")
    if not trip_id:
        return {"ok": False, "error": "tripId missing"}
    if action == "generate":
        do_generate(trip_id)
    elif action == "recheck":
        do_recheck(trip_id)
    else:
        return {"ok": False, "error": f"unknown action {action!r}"}
    return {"ok": True}
