"""Shared clients and helpers for the worker modules."""
import json
import os
import re
import time
from decimal import Decimal

import boto3

TABLE = boto3.resource("dynamodb").Table(os.environ["TABLE_NAME"])
# Model calls go through Strands Agents (AWS open source). Google Gemini first, Groq as the backup provider.
MODEL_ID = os.environ.get("MODEL_ID", "gemini-3.5-flash-lite")
# Tried in order when a model is out of quota (the Gemini free tier has small per-model daily limits).
FALLBACK_MODELS = [m for m in os.environ.get("FALLBACK_MODELS", "gemini-3.1-flash-lite,gemini-3.5-flash").split(",") if m and m != MODEL_ID]
GROQ_MODEL = os.environ.get("GROQ_MODEL", "openai/gpt-oss-120b")
GROQ_URL = "https://api.groq.com/openai/v1"
# API keys live in SSM Parameter Store as SecureStrings, never in code or template parameters.
KEY_PARAMS = {
    "gemini": os.environ.get("GEMINI_KEY_PARAM", "/traveltrip/gemini-api-key"),
    "groq": os.environ.get("GROQ_KEY_PARAM", "/traveltrip/groq-api-key"),
}

_places = None
_keys = {}
LAST_USED = {"model": None}  # provider/model that answered the latest call, for the check log


def api_key(provider="gemini"):
    if provider not in _keys:
        _keys[provider] = os.environ.get(f"{provider.upper()}_API_KEY") or boto3.client("ssm").get_parameter(
            Name=KEY_PARAMS[provider], WithDecryption=True
        )["Parameter"]["Value"]
    return _keys[provider]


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


def _out_of_quota(exc):
    text = f"{type(exc).__name__} {exc}"
    return "Throttled" in text or "RESOURCE_EXHAUSTED" in text or "429" in text


def _attempts(temperature, max_tokens):
    """(provider, model id, build function) in the order they are tried."""
    from strands.models.gemini import GeminiModel
    from strands.models.openai import OpenAIModel

    def gemini(model_id):
        params = {"temperature": temperature, "max_output_tokens": max_tokens, "response_mime_type": "application/json"}
        if model_id.startswith("gemini-3") and "lite" not in model_id:
            params["thinking_config"] = {"thinking_level": "low"}  # plain JSON tasks: keep hidden reasoning short
        # a hung connection must fail fast instead of eating the whole Lambda timeout
        return GeminiModel(client_args={"api_key": api_key("gemini"), "http_options": {"timeout": 120_000}}, model_id=model_id, params=params)

    def groq(model_id):
        params = {"temperature": temperature, "max_completion_tokens": max_tokens, "response_format": {"type": "json_object"}}
        return OpenAIModel(client_args={"api_key": api_key("groq"), "base_url": GROQ_URL, "timeout": 120}, model_id=model_id, params=params)

    return [("gemini", m, gemini) for m in [MODEL_ID] + FALLBACK_MODELS] + [("groq", GROQ_MODEL, groq)]


def call_model(system, user_text, purpose, max_tokens=8000, temperature=0.4):
    """One stateless Strands agent turn: system prompt + one user message -> reply text (JSON).

    Gemini models are tried in order while they are out of quota. If Gemini fails for any other reason
    (bad key, billing, outage), the call goes straight to Groq.
    """
    t0 = time.time()
    # imported here so the unit tests and the other modules do not need the SDK
    from strands import Agent

    attempts = _attempts(temperature, max_tokens)
    log("model_ready", purpose=purpose, setupMs=int((time.time() - t0) * 1000))
    i = 0
    while i < len(attempts):
        provider, model_id, build = attempts[i]
        started = time.time()
        try:
            # no built-in retry: a daily quota does not come back after a few seconds; the next model is tried instead
            agent = Agent(model=build(model_id), system_prompt=system, callback_handler=None, retry_strategy=None)
            result = agent(user_text)
        except Exception as exc:
            if i + 1 >= len(attempts):
                raise
            # out of quota: try the next Gemini model; anything else: skip the other Gemini models
            nxt = i + 1 if (provider != "gemini" or _out_of_quota(exc)) else len(attempts) - 1
            log("model_fallback", purpose=purpose, provider=provider, model=model_id,
                next=attempts[nxt][1], error=repr(exc)[:160])
            i = nxt
            continue
        usage = result.metrics.accumulated_usage or {}
        LAST_USED["model"] = f"{provider}/{model_id}"
        log(
            "model_call",
            via="strands-agents",
            provider=provider,
            purpose=purpose,
            model=model_id,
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
