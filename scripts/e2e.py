"""End-to-end check of the re-check loop against the deployed API.

Usage:  python scripts/e2e.py <ApiUrl> [email] [city] [country]

1. creates a 3-day trip starting tomorrow, waits for the plan and its first check;
2. forces a re-check with ?simulate=storm and waits for it;
3. prints every check step, the alerts, and the change log of each plan version.
"""
import json
import sys
import time
from datetime import date, timedelta

from smoke import call


def wait(base, trip_id, done, label, tries=60):
    for _ in range(tries):
        time.sleep(5)
        _, trip = call("GET", f"{base}/trips/{trip_id}")
        if done(trip):
            return trip
        print(f"  waiting for {label}: status={trip['meta'].get('status')} stage={trip['meta'].get('stage')} refreshing={trip.get('refreshing')}")
    sys.exit(f"timed out waiting for {label}")


def show_checks(base, trip_id):
    _, hist = call("GET", f"{base}/trips/{trip_id}/history")
    for c in reversed(hist["checks"]):
        print(f"\nCHECK {c['sk']}: {c['summary']}{' (simulated)' if c.get('simulated') else ''}")
        for s in c.get("steps", []):
            print("   ", json.dumps(s)[:400])
    print("\nALERTS")
    for a in hist["alerts"]:
        print(f"  sev {a['severity']} {a['type']}: {a['impact']}\n      source: {a.get('sourceUrl')}")
    for v in hist["versions"]:
        print(f"\nPLAN v{v['version']}: {len(v['changeLog'])} change(s)")
        for c in v["changeLog"]:
            print(f"   {c['type']:8} {c['date']} {c['place']}  <- {c.get('reason', '')} {c.get('sourceUrl', '') or ''}")
    return hist


def main():
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    base = sys.argv[1].rstrip("/")
    email = sys.argv[2] if len(sys.argv) > 2 else ""
    city = sys.argv[3] if len(sys.argv) > 3 else "Oslo"
    country = sys.argv[4] if len(sys.argv) > 4 else "Norway"
    start = (date.today() + timedelta(days=1)).isoformat()
    status, created = call("POST", f"{base}/trips", {
        "city": city, "country": country, "startDate": start, "days": 3, "budgetUsd": 800,
        "interests": ["museums", "outdoors", "food"], "email": email,
    })
    print("create:", status, created)
    trip_id = created["tripId"]
    trip = wait(base, trip_id, lambda t: t["meta"]["status"] in ("ready", "error") and not t.get("refreshing"), "plan + first check", 80)
    if trip["meta"]["status"] == "error":
        sys.exit(f"generation failed: {trip['meta'].get('errorMessage')}")
    before = len(trip["checks"])
    print("\nforcing re-check with simulate=storm:", call("POST", f"{base}/trips/{trip_id}/recheck?simulate=storm"))
    wait(base, trip_id, lambda t: len(t["checks"]) > before and not t.get("refreshing"), "simulated check")
    show_checks(base, trip_id)
    print(f"\ntrip id: {trip_id}")


if __name__ == "__main__":
    main()
