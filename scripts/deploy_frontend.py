"""Publish frontend/ to AWS Amplify Hosting as a manual deployment.

Usage:  python scripts/deploy_frontend.py [--region ap-south-1] [--app-name TravelTrip]

Creates the Amplify app and the `main` branch the first time, then zips frontend/,
uploads it and starts the deployment. Prints the public URL.
(The alternative, connecting the GitHub repo in the Amplify console, deploys on
every push; it needs a GitHub authorization only the repo owner can grant.)
"""
import argparse
import io
import os
import time
import urllib.request
import zipfile

import boto3

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "frontend")


def zip_frontend():
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        for folder, _, files in os.walk(ROOT):
            for name in files:
                full = os.path.join(folder, name)
                z.write(full, os.path.relpath(full, ROOT).replace(os.sep, "/"))
    return buf.getvalue()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--region", default="ap-south-1")
    ap.add_argument("--app-name", default="TravelTrip")
    args = ap.parse_args()
    amp = boto3.client("amplify", region_name=args.region)

    app = next((a for a in amp.list_apps()["apps"] if a["name"] == args.app_name), None)
    if not app:
        app = amp.create_app(name=args.app_name, platform="WEB")["app"]
        print("created app", app["appId"])
    app_id = app["appId"]
    branches = [b["branchName"] for b in amp.list_branches(appId=app_id)["branches"]]
    if "main" not in branches:
        amp.create_branch(appId=app_id, branchName="main", stage="PRODUCTION")
        print("created branch main")

    dep = amp.create_deployment(appId=app_id, branchName="main")
    body = zip_frontend()
    req = urllib.request.Request(dep["zipUploadUrl"], data=body, method="PUT", headers={"Content-Type": "application/zip"})
    urllib.request.urlopen(req, timeout=60).read()
    amp.start_deployment(appId=app_id, branchName="main", jobId=dep["jobId"])
    for _ in range(60):
        status = amp.get_job(appId=app_id, branchName="main", jobId=dep["jobId"])["job"]["summary"]["status"]
        if status in ("SUCCEED", "FAILED", "CANCELLED"):
            break
        time.sleep(3)
    print("deployment", status)
    print(f"https://main.{app['defaultDomain']}")


if __name__ == "__main__":
    main()
