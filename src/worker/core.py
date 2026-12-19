"""Shared clients and helpers for the worker modules."""
import json
import os
import re
import time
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

_places = None


def places_client():
    """Created lazily: an old boto3 without the geo-places client must not break imports."""
    global _places
    if _places is None:
        _places = boto3.client("geo-places")
    return _places


def now_ts():
    return int(time.time())


def log(event, **fields):
    """One JSON line per event, so CloudWatch Logs Insights can filter on `event`."""
    print(json.dumps({"event": event, **fields}, default=str))


def call_model(system, user_text, purpose, max_tokens=4000, temperature=0.4):
    started = time.time()
    resp = BEDROCK.converse(
        modelId=MODEL_ID,
        system=[{"text": system}],
        messages=[{"role": "user", "content": [{"text": user_text}]}],
        inferenceConfig={"maxTokens": max_tokens, "temperature": temperature},
    )
    usage = resp.get("usage", {})
    log(
        "bedrock_call",
        purpose=purpose,
        model=MODEL_ID,
        inputTokens=usage.get("inputTokens"),
        outputTokens=usage.get("outputTokens"),
        latencyMs=int((time.time() - started) * 1000),
    )
    return resp["output"]["message"]["content"][0]["text"]


def extract_json(text):
    text = re.sub(r"^```(?:json)?|```$", "", text.strip(), flags=re.MULTILINE).strip()
    start, end = text.find("{"), text.rfind("}")
    if start == -1 or end == -1:
        raise ValueError("model reply contains no JSON object")
    # parse_float=Decimal because DynamoDB rejects Python floats
    return json.loads(text[start : end + 1], parse_float=Decimal)


def plain(obj):
    """DynamoDB Decimals -> int/float, for sending data to the model or the notifier."""

    def conv(o):
        if isinstance(o, Decimal):
            return int(o) if o == o.to_integral_value() else float(o)
        raise TypeError(type(o).__name__)

    return json.loads(json.dumps(obj, default=conv))


def geocode_place(place, dest):
    """Set coordinates from Amazon Location. True: found. False: not found. None: geocoder error."""
    try:
        result = places_client().search_text(
            QueryText=f"{place['name']}, {dest.get('city', '')}, {dest.get('country', '')}",
            MaxResults=1,
            BiasPosition=[float(dest["lon"]), float(dest["lat"])],
        )
    except Exception as exc:
        print(f"geocoder error for {place.get('name')!r}: {exc!r}")
        place["verified"] = False
        return None
    items = result.get("ResultItems", [])
    if not items:
        return False
    lon, lat = items[0]["Position"]
    place["lat"], place["lon"] = Decimal(str(lat)), Decimal(str(lon))
    place["verified"] = True
    return True
