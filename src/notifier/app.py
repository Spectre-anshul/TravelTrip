"""Notifier Lambda: sends one HTML email through SES.

Invoked by the worker with {"to": "...", "subject": "...", "html": "...", "text": "..."}, either
directly (the on-demand "email me the plan") or through the SNS alerts topic (re-check alerts).
In the SES sandbox both the sender and the recipient must be verified.
"""
import json
import os

import boto3
from botocore.exceptions import ClientError

SES = boto3.client("sesv2")
SENDER = os.environ.get("SENDER_EMAIL", "")


def handler(event, _context):
    if "Records" in event:  # SNS: one message per record, the payload is the JSON message
        results = []
        for record in event["Records"]:
            try:
                results.append(send(json.loads(record["Sns"]["Message"])))
            except (KeyError, ValueError) as exc:
                print(f"bad SNS record: {exc!r}")
                results.append({"ok": False, "error": "bad message"})
        return {"ok": all(r.get("ok") for r in results), "results": results}
    return send(event)


def send(event):
    if not SENDER:
        return {"ok": False, "error": "SENDER_EMAIL is not set"}
    to = event.get("to")
    if not to:
        return {"ok": False, "error": "to is missing"}
    body = {"Html": {"Data": event.get("html", ""), "Charset": "UTF-8"}}
    if event.get("text"):
        body["Text"] = {"Data": event["text"], "Charset": "UTF-8"}
    try:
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
    except ClientError as err:
        # In the SES sandbox an unverified recipient gives MessageRejected: report it, do not crash.
        code = err.response.get("Error", {}).get("Code", "ClientError")
        msg = err.response.get("Error", {}).get("Message", "")
        print(f"SES rejected: {code}: {msg}")
        return {"ok": False, "error": f"{code}: {msg}"[:300]}
    print(f"SES sent {resp['MessageId']}")
    return {"ok": True, "messageId": resp["MessageId"]}
