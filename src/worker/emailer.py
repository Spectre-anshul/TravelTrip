"""Builds the plan email (plain HTML, inline styles) and sends it through the notifier Lambda."""
import json
import os
import re
from datetime import date
from html import escape

import boto3

from core import TABLE, log, plain

NOTIFIER_NAME = os.environ.get("NOTIFIER_NAME", "")
FRONTEND_URL = os.environ.get("FRONTEND_URL", "").rstrip("/")
MAX_EMAILS_PER_DAY = int(os.environ.get("MAX_EMAILS_PER_TRIP_PER_DAY", "5"))

_lambda = None
EMAIL_IN_TEXT = re.compile(r"[^@\s'\":,;<>()]+@[^@\s'\":,;<>()]+\.[A-Za-z]{2,}")


def trip_link(trip_id):
    return f"{FRONTEND_URL}/?trip={trip_id}" if FRONTEND_URL else ""


def claim_email_quota(pk):
    """At most MAX_EMAILS_PER_DAY emails per trip per UTC day."""
    today = date.today().isoformat()
    failed = TABLE.meta.client.exceptions.ConditionalCheckFailedException
    try:
        TABLE.update_item(
            Key={"pk": pk, "sk": "META"},
            UpdateExpression="ADD emailCount :one",
            ConditionExpression="emailDay = :d AND emailCount < :max",
            ExpressionAttributeValues={":one": 1, ":d": today, ":max": MAX_EMAILS_PER_DAY},
        )
        return True
    except failed:
        pass
    try:
        TABLE.update_item(
            Key={"pk": pk, "sk": "META"},
            UpdateExpression="SET emailDay = :d, emailCount = :one",
            ConditionExpression="attribute_not_exists(emailDay) OR emailDay <> :d",
            ExpressionAttributeValues={":one": 1, ":d": today},
        )
        return True
    except failed:
        return False


SEV_COLOR = {0: "#64748b", 1: "#0369a1", 2: "#b45309", 3: "#b91c1c"}
SEV_LABEL = {0: "info", 1: "minor", 2: "disruptive", 3: "severe"}


def _alert_html(a):
    sev = int(a.get("severity", 0))
    if a.get("sourceUrl"):
        src = f'<a href="{escape(a["sourceUrl"])}" style="color:#0369a1">{escape(a.get("title") or a["sourceUrl"])}</a>'
    else:
        src = '<em>Simulated alert for the demo: no real source.</em>'
    return (
        f'<li style="margin:0 0 10px">'
        f'<span style="background:{SEV_COLOR.get(sev)};color:#fff;border-radius:4px;padding:1px 6px;font-size:12px">'
        f'{SEV_LABEL.get(sev)} · {escape(a.get("type", ""))}</span> '
        f'{escape(a.get("impact", ""))}<br><span style="font-size:13px">Source: {src}</span></li>'
    )


def _change_html(c):
    verb = {"removed": "Removed", "added": "Added", "moved": "Moved"}.get(c["type"], c["type"])
    extra = f' ({escape(c.get("from", ""))} → {escape(c.get("to", ""))})' if c["type"] == "moved" else ""
    why = f' — {escape(c["reason"])}' if c.get("reason") else ""
    src = f' <a href="{escape(c["sourceUrl"])}" style="color:#0369a1">source</a>' if c.get("sourceUrl") else ""
    return f'<li style="margin:0 0 6px"><b>{verb}</b> {escape(c["place"])} on {escape(c["date"])}{extra}{why}{src}</li>'


def _day_html(i, day):
    rows = "".join(
        f'<tr><td style="padding:4px 8px;color:#475569;white-space:nowrap;vertical-align:top">{escape(str(p.get("startTime", "")))}</td>'
        f'<td style="padding:4px 8px"><b>{escape(p["name"])}</b> '
        f'<span style="color:#64748b;font-size:12px">{"indoor" if p.get("indoor") else "outdoor"}</span><br>'
        f'<span style="font-size:13px;color:#334155">{escape(str(p.get("winterNote") or p.get("why") or ""))}</span></td></tr>'
        for p in day["places"]
    )
    return (
        f'<h3 style="margin:18px 0 6px;font-size:15px;color:#0f172a">Day {i} · {escape(day.get("date", ""))} · {escape(day.get("theme", ""))}</h3>'
        f'<table style="border-collapse:collapse;width:100%">{rows}</table>'
    )


def build(meta, trip_id, plan, version, changes, alerts, headline):
    city = f'{meta.get("city", "")}, {meta.get("country", "")}'
    link = trip_link(trip_id)
    parts = [
        '<div style="font-family:Segoe UI,Helvetica,Arial,sans-serif;max-width:640px;margin:auto;color:#0f172a">',
        f'<h2 style="margin:0 0 4px">Your {escape(city)} trip · plan v{version}</h2>',
        f'<p style="margin:0 0 16px;color:#475569">{escape(headline)}</p>',
    ]
    if changes:
        parts.append('<h3 style="font-size:15px;margin:12px 0 6px">What changed and why</h3><ul style="padding-left:18px">')
        parts += [_change_html(c) for c in changes]
        parts.append("</ul>")
    if alerts:
        parts.append('<h3 style="font-size:15px;margin:12px 0 6px">Alerts</h3><ul style="padding-left:18px;list-style:none">')
        parts += [_alert_html(a) for a in alerts]
        parts.append("</ul>")
    parts += [_day_html(i, d) for i, d in enumerate(plan["days"], start=1)]
    if link:
        parts.append(f'<p style="margin:24px 0"><a href="{escape(link)}" style="background:#0f172a;color:#fff;padding:10px 16px;border-radius:6px;text-decoration:none">Open the trip</a></p>')
    parts.append('<p style="font-size:11px;color:#94a3b8">Weather: Open-Meteo.com. News: GDELT Project. Sent by TravelTrip.</p></div>')
    html = "".join(parts)

    text_lines = [f"Your {city} trip - plan v{version}", headline, ""]
    for c in changes:
        text_lines.append(f"- {c['type']} {c['place']} on {c['date']}" + (f": {c['reason']}" if c.get("reason") else "") + (f" ({c['sourceUrl']})" if c.get("sourceUrl") else ""))
    for i, d in enumerate(plan["days"], start=1):
        text_lines.append(f"\nDay {i} {d.get('date', '')} {d.get('theme', '')}")
        text_lines += [f"  {p.get('startTime', '')} {p['name']}" for p in d["places"]]
    if link:
        text_lines.append(f"\n{link}")
    return html, "\n".join(text_lines)


def send(meta, trip_id, plan, version, changes, alerts, headline):
    """Returns {"ok": bool, ...}. Never raises: email trouble must not fail a re-check."""
    global _lambda
    pk = f"TRIP#{trip_id}"
    if not meta.get("email"):
        return {"ok": False, "error": "trip has no email address"}
    if not NOTIFIER_NAME:
        return {"ok": False, "error": "NOTIFIER_NAME not set"}
    if not claim_email_quota(pk):
        return {"ok": False, "error": f"daily email limit ({MAX_EMAILS_PER_DAY}) reached"}
    html, text = build(meta, trip_id, plain(plan), version, plain(changes), plain(alerts), headline)
    subject = f"TravelTrip: {meta.get('city', '')} plan v{version}" + (" updated" if changes else "")
    try:
        _lambda = _lambda or boto3.client("lambda")
        resp = _lambda.invoke(
            FunctionName=NOTIFIER_NAME,
            InvocationType="RequestResponse",
            Payload=json.dumps({"to": meta["email"], "subject": subject, "html": html, "text": text}).encode(),
        )
        result = json.loads(resp["Payload"].read() or b"{}")
        if resp.get("FunctionError"):
            result = {"ok": False, "error": result.get("errorMessage", "notifier failed")}
    except Exception as exc:
        result = {"ok": False, "error": repr(exc)[:200]}
    if result.get("error"):
        # SES names the address in its errors; this text ends up in the public check log
        result["error"] = EMAIL_IN_TEXT.sub("[address hidden]", str(result["error"]))
    log("email", trip=trip_id, version=version, ok=result.get("ok"), error=result.get("error"))
    return result
