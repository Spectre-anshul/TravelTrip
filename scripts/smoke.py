"""Create a trip against the deployed API and poll until it is ready.

Usage:  python scripts/smoke.py https://xxxx.execute-api.us-east-1.amazonaws.com
"""
import json
import sys
import time
import urllib.error
import urllib.request
from datetime import date, timedelta


def call(method, url, body=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method, headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            return resp.status, json.loads(resp.read())
    except urllib.error.HTTPError as err:
        return err.code, json.loads(err.read() or b"{}")


def main():
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    base = sys.argv[1].rstrip("/")
    start = (date.today() + timedelta(days=3)).isoformat()
    status, created = call(
        "POST",
        f"{base}/trips",
        {"city": "Oslo", "country": "Norway", "startDate": start, "days": 2,
         "budgetUsd": 600, "interests": ["museums", "food"]},
    )
    print("create:", status, created)
    if status != 202:
        sys.exit(1)
    trip_id = created["tripId"]
    for i in range(40):
        time.sleep(5)
        status, trip = call("GET", f"{base}/trips/{trip_id}")
        state = trip["meta"]["status"]
        print(f"poll {i + 1}: {state}")
        if state == "ready":
            for day in trip["plan"]["plan"]["days"]:
                print(day["date"], day["theme"])
                for p in day["places"]:
                    print("   ", p["name"], "verified" if p.get("verified") else "UNVERIFIED")
            return
        if state == "error":
            sys.exit(f"generation failed: {trip['meta'].get('errorMessage')}")
    sys.exit("timed out waiting for the plan")


if __name__ == "__main__":
    main()
