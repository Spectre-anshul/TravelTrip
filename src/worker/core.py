"""Shared clients and helpers for the worker modules."""
import json
import os
import re
import time
from decimal import Decimal

import boto3

TABLE = boto3.resource("dynamodb").Table(os.environ["TABLE_NAME"])
# Model calls go through Strands Agents (AWS open source) with Google Gemini as the provider.
MODEL_ID = os.environ.get("MODEL_ID", "gemini-3.5-flash")
# The API key lives in SSM Parameter Store as a SecureString, never in code or template parameters.
KEY_PARAM = os.environ.get("GEMINI_KEY_PARAM", "/traveltrip/gemini-api-key")

_places = None
_api_key = None


def api_key():
    global _api_key
    if _api_key is None:
        _api_key = os.environ.get("GEMINI_API_KEY") or boto3.client("ssm").get_parameter(
            Name=KEY_PARAM, WithDecryption=True
        )["Parameter"]["Value"]
    return _api_key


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


def call_model(system, user_text, purpose, max_tokens=8000, temperature=0.4):
    """One stateless Strands agent turn: system prompt + one user message -> reply text (JSON)."""
    t0 = time.time()
    # imported here so the unit tests and the other modules do not need the SDK
    from strands import Agent
    from strands.models.gemini import GeminiModel

    key = api_key()
    log("model_ready", purpose=purpose, setupMs=int((time.time() - t0) * 1000))
    params = {"temperature": temperature, "max_output_tokens": max_tokens, "response_mime_type": "application/json"}
    if MODEL_ID.startswith("gemini-3"):
        params["thinking_config"] = {"thinking_level": "low"}  # plain JSON tasks: keep hidden reasoning short
    # a hung connection must fail fast instead of eating the whole Lambda timeout
    model = GeminiModel(client_args={"api_key": key, "http_options": {"timeout": 120_000}}, model_id=MODEL_ID, params=params)
    agent = Agent(model=model, system_prompt=system, callback_handler=None)
    started = time.time()
    result = agent(user_text)
    usage = result.metrics.accumulated_usage or {}
    log(
        "model_call",
        via="strands-agents",
        provider="gemini",
        purpose=purpose,
        model=MODEL_ID,
        inputTokens=usage.get("inputTokens"),
        outputTokens=usage.get("outputTokens"),
        latencyMs=int((time.time() - started) * 1000),
    )
    return str(result).strip()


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
