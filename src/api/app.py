"""HTTP entry point: create trips, read trips, trigger re-checks.

Slow work (model calls) happens in the worker Lambda, started asynchronously,
so every request here returns quickly and the frontend polls GET /trips/{id}.
"""
import json
import os
import re
import time
import uuid
from decimal import Decimal

import boto3
from boto3.dynamodb.conditions import Key

TABLE = boto3.resource("dynamodb").Table(os.environ["TABLE_NAME"])
LAMBDA = boto3.client("lambda")
WORKER_NAME = os.environ["WORKER_NAME"]

STALE_SECONDS = 30 * 60
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


class Encoder(json.JSONEncoder):
    def default(self, o):
        if isinstance(o, Decimal):
            return int(o) if o == o.to_integral_value() else float(o)
        return super().default(o)


def respond(status, body):
    return {
        "statusCode": status,
        "headers": {"Content-Type": "application/json"},
        "body": json.dumps(body, cls=Encoder),
    }


SIMULATE_RE = re.compile(r"^[a-z]{1,20}$")


def start_worker(trip_id, action, **extra):
    LAMBDA.invoke(
        FunctionName=WORKER_NAME,
        InvocationType="Event",
        Payload=json.dumps({"tripId": trip_id, "action": action, **extra}).encode(),
    )


def simulate_flag(event):
    """Hidden demo switch: ?simulate=storm (or strike, closure) injects a labelled fake alert."""
    value = ((event.get("queryStringParameters") or {}).get("simulate") or "").strip().lower()
    if value in ("1", "true", "yes"):
        value = "storm"
    return value if SIMULATE_RE.match(value) else None


def create_trip(event):
    try:
        body = json.loads(event.get("body") or "{}")
    except json.JSONDecodeError:
        return respond(400, {"error": "Body must be JSON"})

    city = str(body.get("city", "")).strip()
    country = str(body.get("country", "")).strip()
    start_date = str(body.get("startDate", "")).strip()
    email = str(body.get("email", "")).strip()
    from_city = str(body.get("fromCity", "")).strip()[:80]
    from_country = str(body.get("fromCountry", "")).strip()[:80]
    interests = body.get("interests", [])
    if isinstance(interests, str):
        interests = [s.strip() for s in interests.split(",") if s.strip()]

    try:
        days = int(body.get("days", 0))
        budget = float(body.get("budgetUsd", 0))
    except (TypeError, ValueError):
        return respond(400, {"error": "days and budgetUsd must be numbers"})

    problems = []
    if not city or not country:
        problems.append("city and country are required")
    if not DATE_RE.match(start_date):
        problems.append("startDate must be YYYY-MM-DD")
    if not 1 <= days <= 5:
        problems.append("days must be between 1 and 5")
    if budget <= 0:
        problems.append("budgetUsd must be positive")
    if email and not EMAIL_RE.match(email):
        problems.append("email looks invalid")
    if from_country and not from_city:
        problems.append("add the city you travel from, or leave both empty")
    if problems:
        return respond(400, {"error": "; ".join(problems)})

    trip_id = uuid.uuid4().hex[:10]
    now = int(time.time())
    TABLE.put_item(
        Item={
            "pk": f"TRIP#{trip_id}",
            "sk": "META",
            "city": city,
            "country": country,
            "startDate": start_date,
            "days": days,
            "budgetUsd": Decimal(str(budget)),
            "interests": [str(i)[:40] for i in interests][:8],
            "email": email,
            **({"fromCity": from_city, "fromCountry": from_country} if from_city else {}),
            "status": "generating",
            "currentVersion": 0,
            "createdAt": now,
        }
    )
    start_worker(trip_id, "generate")
    return respond(202, {"tripId": trip_id, "status": "generating"})


def get_trip(event):
    trip_id = event["pathParameters"]["id"]
    pk = f"TRIP#{trip_id}"
    meta = TABLE.get_item(Key={"pk": pk, "sk": "META"}).get("Item")
    if not meta:
        return respond(404, {"error": "Trip not found"})

    version = int(meta.get("currentVersion", 0))
    plan = None
    if version:
        plan_item = TABLE.get_item(Key={"pk": pk, "sk": f"PLAN#{version:03d}"}).get("Item")
        if plan_item:
            plan = {
                "version": version,
                "plan": plan_item.get("plan"),
                "changeLog": plan_item.get("changeLog", []),
            }

    alerts = TABLE.query(
        KeyConditionExpression=Key("pk").eq(pk) & Key("sk").begins_with("ALERT#"),
        ScanIndexForward=False,
        Limit=20,
    )["Items"]
    checks = TABLE.query(
        KeyConditionExpression=Key("pk").eq(pk) & Key("sk").begins_with("CHECK#"),
        ScanIndexForward=False,
        Limit=10,
    )["Items"]

    # Re-evaluate on open when the last check is old. A conditional write makes
    # sure only one worker starts per stale window.
    now = int(time.time())
    refreshing = False
    if meta.get("status") == "ready" and now - int(meta.get("lastCheckAt", 0)) > STALE_SECONDS:
        refreshing = claim_check(pk, now)
        if refreshing:
            start_worker(trip_id, "recheck")

    public_meta = {k: v for k, v in meta.items() if k not in ("pk", "sk", "email", "newsAlerts", "newsSig")}
    public_meta["hasEmail"] = bool(meta.get("email"))
    return respond(
        200,
        {
            "tripId": trip_id,
            "meta": public_meta,
            "plan": plan,
            "alerts": alerts,
            "checks": checks,
            "refreshing": refreshing or bool(meta.get("checkingSince")),
        },
    )


def claim_check(pk, now):
    """Set checkingSince if nobody is checking, or the last claim is over 5 minutes old."""
    try:
        TABLE.update_item(
            Key={"pk": pk, "sk": "META"},
            UpdateExpression="SET checkingSince = :now",
            ConditionExpression="attribute_not_exists(checkingSince) OR checkingSince < :stale",
            ExpressionAttributeValues={":now": now, ":stale": now - 300},
        )
        return True
    except TABLE.meta.client.exceptions.ConditionalCheckFailedException:
        return False


def recheck(event):
    trip_id = event["pathParameters"]["id"]
    pk = f"TRIP#{trip_id}"
    meta = TABLE.get_item(Key={"pk": pk, "sk": "META"}).get("Item")
    if not meta:
        return respond(404, {"error": "Trip not found"})
    if meta.get("status") != "ready":
        return respond(409, {"error": f"Trip is {meta.get('status')}"})
    if claim_check(pk, int(time.time())):
        simulate = simulate_flag(event)
        start_worker(trip_id, "recheck", **({"simulate": simulate} if simulate else {}))
        return respond(202, {"tripId": trip_id, "status": "checking", "simulated": bool(simulate)})
    return respond(200, {"tripId": trip_id, "status": "already-checking"})


def history(event):
    trip_id = event["pathParameters"]["id"]
    pk = f"TRIP#{trip_id}"
    items = TABLE.query(KeyConditionExpression=Key("pk").eq(pk))["Items"]
    if not any(i["sk"] == "META" for i in items):
        return respond(404, {"error": "Trip not found"})
    versions = sorted(
        ({"version": int(i["version"]), "createdAt": i.get("createdAt"), "changeLog": i.get("changeLog", []),
          "alertIds": i.get("alertIds", []), "plan": i.get("plan")} for i in items if i["sk"].startswith("PLAN#")),
        key=lambda v: v["version"],
    )
    checks = sorted((i for i in items if i["sk"].startswith("CHECK#")), key=lambda i: i["sk"], reverse=True)[:30]
    alerts = sorted((i for i in items if i["sk"].startswith("ALERT#")), key=lambda i: i["sk"], reverse=True)
    return respond(200, {"tripId": trip_id, "versions": versions, "checks": checks, "alerts": alerts})


def email_plan(event):
    trip_id = event["pathParameters"]["id"]
    pk = f"TRIP#{trip_id}"
    meta = TABLE.get_item(Key={"pk": pk, "sk": "META"}).get("Item")
    if not meta:
        return respond(404, {"error": "Trip not found"})
    if meta.get("status") != "ready":
        return respond(409, {"error": f"Trip is {meta.get('status')}"})
    # optional body {"email": "..."}: send to (and remember) a new address
    try:
        body = json.loads(event.get("body") or "{}")
    except json.JSONDecodeError:
        return respond(400, {"error": "Body must be JSON"})
    email = str(body.get("email", "") if isinstance(body, dict) else "").strip()
    if email:
        if len(email) > 254 or not EMAIL_RE.match(email):
            return respond(400, {"error": "That email address looks invalid"})
        TABLE.update_item(Key={"pk": pk, "sk": "META"}, UpdateExpression="SET email = :e",
                          ExpressionAttributeValues={":e": email})
    elif not meta.get("email"):
        return respond(400, {"error": "Enter an email address to send the itinerary to"})
    start_worker(trip_id, "email")
    return respond(202, {"tripId": trip_id, "status": "sending"})


ROUTES = {
    "POST /trips": create_trip,
    "GET /trips/{id}": get_trip,
    "POST /trips/{id}/recheck": recheck,
    "GET /trips/{id}/history": history,
    "POST /trips/{id}/email": email_plan,
}


def handler(event, _context):
    fn = ROUTES.get(event.get("routeKey"))
    if not fn:
        return respond(404, {"error": "Not found"})
    try:
        return fn(event)
    except Exception as exc:  # last-resort guard so the frontend gets JSON
        print(f"ERROR {event.get('routeKey')}: {exc!r}")
        return respond(500, {"error": "Internal error"})
