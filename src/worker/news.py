"""News check: GDELT DOC API, one request per ~6 seconds account-wide, cached 30 minutes per city.

Only headlines that name the trip's city in the title are kept, so the feed is about that place.
"""
import json
import re
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request

from core import TABLE, log, now_ts

GDELT_URL = "https://api.gdeltproject.org/api/v2/doc/doc"
TERMS = ["strike", "protest", "closure", "closed", "storm", "flood", "snow", "earthquake", "avalanche", "attack",
         "outbreak", "airport", "flights", "train", "transit", "weather", "festival", "tourists"]
CACHE_SECONDS = 30 * 60
MIN_GAP_MS = 6000
MAX_ARTICLES = 25


def _term(name):
    """GDELT rejects a quoted single word ("phrase is too short"): quote multi-word names only."""
    name = re.sub(r'["()]', " ", name).strip()
    return f'"{name}"' if " " in name else name


def build_query(city, country):
    """City only: a country-wide query let in stories that merely mention the country somewhere."""
    return f"{_term(city)} ({' OR '.join(TERMS)}) sourcelang:english"


def _fold(text):
    """Lower case without accents, so "Tromsø" matches "Tromso"."""
    text = unicodedata.normalize("NFKD", text.replace("ø", "o").replace("Ø", "O")).encode("ascii", "ignore").decode()
    return re.sub(r"[^a-z0-9]+", " ", text.lower()).strip()


def about_place(articles, city):
    """Keep only headlines whose title names the city (GDELT matches the whole article text)."""
    name = _fold(city)
    if not name:
        return []
    pattern = re.compile(rf"(^| ){re.escape(name)}( |$)")
    return [a for a in articles if pattern.search(_fold(a.get("title", "")))]


def gdelt_url(query):
    return GDELT_URL + "?" + urllib.parse.urlencode(
        {"query": query, "mode": "artlist", "format": "json", "maxrecords": 75, "timespan": "72h", "sort": "datedesc"}
    )


def claim_slot():
    """Shared rate limiter in DynamoDB: only one GDELT call per MIN_GAP_MS across all workers."""
    cond_failed = TABLE.meta.client.exceptions.ConditionalCheckFailedException
    for _ in range(20):
        now_ms = int(time.time() * 1000)
        try:
            TABLE.update_item(
                Key={"pk": "GDELT", "sk": "RATE"},
                UpdateExpression="SET lastCallMs = :n",
                ConditionExpression="attribute_not_exists(lastCallMs) OR lastCallMs <= :c",
                ExpressionAttributeValues={":n": now_ms, ":c": now_ms - MIN_GAP_MS},
            )
            return True
        except cond_failed:
            time.sleep(1.5)
    return False


def _norm_title(title):
    return re.sub(r"[^a-z0-9]+", " ", title.lower()).strip()


def clean(articles):
    """English only, deduplicated by URL and by title."""
    seen_urls, seen_titles, out = set(), set(), []
    for a in articles:
        url, title = (a.get("url") or "").strip(), (a.get("title") or "").strip()
        if not url.startswith("http") or not title:
            continue
        if (a.get("language") or "English").lower() != "english":
            continue
        key = _norm_title(title)
        if url in seen_urls or key in seen_titles:
            continue
        seen_urls.add(url)
        seen_titles.add(key)
        out.append(
            {
                "title": title[:300],
                "url": url,
                "domain": a.get("domain", ""),
                "seenDate": a.get("seendate", ""),
            }
        )
    return out[:MAX_ARTICLES]


THROTTLED = "throttled"


def _request(url):
    """Returns parsed JSON; THROTTLED when GDELT asked us to slow down; None on any other failure."""
    req = urllib.request.Request(url, headers={"User-Agent": "TravelTrip/1.0"})
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            body = resp.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as err:
        log("gdelt_http_error", status=err.code)
        return THROTTLED if err.code == 429 else None
    except (urllib.error.URLError, TimeoutError) as err:
        log("gdelt_network_error", error=repr(err))
        return None
    try:
        return json.loads(body)
    except json.JSONDecodeError:
        log("gdelt_not_json", start=body[:120])
        return THROTTLED if body.lower().startswith("please limit") else None


def fetch(city, country):
    """Returns {"status", "query", "articles", "fetchedAt"}; never raises for GDELT trouble."""
    query = build_query(city, country)
    key = {"pk": f"NEWS#{city.strip().lower()}|{country.strip().lower()}", "sk": "CACHE"}
    cached = TABLE.get_item(Key=key).get("Item")
    if cached and now_ts() - int(cached.get("fetchedAt", 0)) < CACHE_SECONDS:
        return {"status": "cache", "query": query, "articles": about_place(cached.get("articles", []), city), "fetchedAt": int(cached["fetchedAt"])}

    payload = None
    for _attempt in range(2):
        if not claim_slot():
            break
        payload = _request(gdelt_url(query))
        if payload is not THROTTLED:
            break  # only a throttled reply is worth one retry
    if payload is None or payload is THROTTLED:
        if cached:
            return {"status": "stale-cache", "query": query, "articles": about_place(cached.get("articles", []), city), "fetchedAt": int(cached["fetchedAt"])}
        return {"status": "unavailable", "query": query, "articles": [], "fetchedAt": None}

    articles = about_place(clean(payload.get("articles") or []), city)
    TABLE.put_item(Item={**key, "articles": articles, "fetchedAt": now_ts(), "query": query})
    return {"status": "fresh", "query": query, "articles": articles, "fetchedAt": now_ts()}
