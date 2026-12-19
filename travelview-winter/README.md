# TravelView Winter

Backend skeleton for the Winter Hacks build. Serverless on AWS: API Gateway, Lambda, DynamoDB, Bedrock,
Amazon Location Service, EventBridge Scheduler, SES.

## Deploy

**Region: deploy the whole stack in `ap-south-1` (Mumbai).** This account's policy denies Lambda, DynamoDB, API Gateway,
SES, Scheduler and Location Service in `us-east-1` and `us-west-2`. Bedrock calls are allowed in those regions, so the
worker calls Bedrock in `us-east-1` (`BedrockRegion` parameter) with a `us.` model id, while everything else runs in Mumbai.
Run `aws configure set region ap-south-1` before deploying, and create the SES identities in `ap-south-1` too.

Needs the AWS CLI logged in, SAM CLI, and Python 3.12 (or Docker for `--use-container`).

```
sam build            # add --use-container if you have no Python 3.12
sam deploy --guided --capabilities CAPABILITY_IAM CAPABILITY_NAMED_IAM
```

Answers for the guided prompts: stack name `travelview`, region `ap-south-1`, `ModelId` and `SenderEmail` as needed,
and `y` to "may not have authorization defined" (the API is public on purpose; it is throttled).
Later deploys: `sam build && sam deploy`.

The deploy prints `ApiUrl`. Then:

```
python scripts/smoke.py <ApiUrl>
```

It creates a 2-day trip to Oslo, polls, and prints each place as `verified` (found by the geocoder) or `UNVERIFIED`.
That run passing means: API Gateway -> Lambda -> Bedrock -> Location Service -> DynamoDB all work.

## Endpoints

| Method and path | What it does |
| --- | --- |
| `POST /trips` | body: `city, country, startDate, days (1-5), budgetUsd, interests[], email?` -> `202 {tripId}` |
| `GET /trips/{id}` | status, latest plan, alerts, check log; starts a re-check if the last one is over 30 minutes old |
| `POST /trips/{id}/recheck` | starts a re-check now |

## What is not built yet

`do_recheck` in `src/worker/app.py` only logs a check. Still to write: weather rules, news fetch and
classification, minimal-change re-plan, diff, email through the notifier Lambda, `?simulate=` switch.

## Notes

- Model id is the `ModelId` stack parameter; change it with `sam deploy --parameter-overrides ModelId=...`.
- IAM statements for Bedrock, Location, Scheduler use `Resource: '*'` for hackathon speed; tighten after the demo.
- Delete everything after judging with `sam delete`.
