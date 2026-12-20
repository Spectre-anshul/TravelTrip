"""EventBridge Scheduler: one schedule per trip (tv-<tripId>) whose rate follows policy.cadence."""
import json
import os
from datetime import datetime, timedelta, timezone

import boto3

from core import log

WORKER_ARN = os.environ.get("WORKER_ARN", "")
SCHEDULER_ROLE_ARN = os.environ.get("SCHEDULER_ROLE_ARN", "")
_client = None


def _sched():
    global _client
    _client = _client or boto3.client("scheduler")
    return _client


STEP = {"rate(1 day)": timedelta(days=1), "rate(6 hours)": timedelta(hours=6), "rate(1 hour)": timedelta(hours=1)}


def _spec(trip_id, expression, end):
    # a new rate fires at once unless it has a start date; the check that set it has just run
    first = datetime.now(timezone.utc) + STEP.get(expression, timedelta(hours=1))
    return dict(
        Name=f"tv-{trip_id}",
        ScheduleExpression=expression,
        **({"StartDate": first} if first < end else {}),
        FlexibleTimeWindow={"Mode": "OFF"},
        EndDate=end,
        Target={"Arn": WORKER_ARN, "RoleArn": SCHEDULER_ROLE_ARN,
                "Input": json.dumps({"tripId": trip_id, "action": "recheck"})},
    )


def put(trip_id, meta, expression):
    """Create or update the trip's schedule. Returns None on success, else an error string. Never raises."""
    if not (WORKER_ARN and SCHEDULER_ROLE_ARN):
        return "scheduler not configured"
    try:
        start = datetime.strptime(meta["startDate"], "%Y-%m-%d").replace(tzinfo=timezone.utc)
        end = start + timedelta(days=int(meta["days"]) + 1)
        if end <= datetime.now(timezone.utc):
            return "trip is over"
        spec = _spec(trip_id, expression, end)
        try:
            _sched().update_schedule(**spec)
        except _sched().exceptions.ResourceNotFoundException:
            _sched().create_schedule(**spec)
        return None
    except Exception as exc:
        log("schedule_put_failed", trip=trip_id, error=repr(exc)[:200])
        return repr(exc)[:200]


def delete(trip_id):
    try:
        _sched().delete_schedule(Name=f"tv-{trip_id}")
    except Exception as exc:
        log("schedule_delete", trip=trip_id, error=repr(exc)[:200])
