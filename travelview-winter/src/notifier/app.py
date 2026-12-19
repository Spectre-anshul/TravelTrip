"""Notifier Lambda: sends one HTML email through SES.

Invoked by the worker with {"to": "...", "subject": "...", "html": "...", "text": "..."}.
In the SES sandbox both the sender and the recipient must be verified.
"""
import os

import boto3

SES = boto3.client("sesv2")
SENDER = os.environ.get("SENDER_EMAIL", "")


def handler(event, _context):
    if not SENDER:
        return {"ok": False, "error": "SENDER_EMAIL is not set"}
    to = event.get("to")
    if not to:
        return {"ok": False, "error": "to is missing"}
    body = {"Html": {"Data": event.get("html", ""), "Charset": "UTF-8"}}
    if event.get("text"):
        body["Text"] = {"Data": event["text"], "Charset": "UTF-8"}
    resp = SES.send_email(
        FromEmailAddress=SENDER,
        Destination={"ToAddresses": [to]},
        Content={
            "Simple": {
                "Subject": {"Data": event.get("subject", "Your trip update"), "Charset": "UTF-8"},
                "Body": body,
            }
        },
    )
    return {"ok": True, "messageId": resp["MessageId"]}
