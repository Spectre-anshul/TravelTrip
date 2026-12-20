# TravelTrip

Winter trip plans that re-check themselves. You enter a destination, dates, budget and interests; TravelTrip plans the
days, then keeps re-reading the weather forecast and local news. When a storm, strike or closure affects the trip, it
swaps only the affected stops and emails the revised plan with a source link for every change.

Live demo: https://main.d3r2odoprsw334.amplifyapp.com (no sign-up)

## Frontend (frontend/)

Plain HTML, CSS and JavaScript, no build step. The look is the Hanami Hollow scroll design: a sticky stage driven by
scroll progress (`js/landing.js`), a "living photograph" hero animated by a WebGL shader (`js/gl.js`,
`assets/scene.jpg`), falling petals, a blossom canopy wipe drawn as SVG (`js/hanami-scenery.js`) and a twilight finale.
Base styles are in `css/hanami.css`; everything TravelTrip adds is in `css/app.css`.

- Hero with destination shortcuts that fill the form; "Always watching" tickets show real numbers from the rules in the code (16-day forecast, 4 weather rules, 8 news signals, 24 h re-checks)
- Three steps (Plan, Watch, Adapt) slide sideways; the twilight card holds the trip form and the real generation stages
- Trip dashboard: summary tickets, alert banner (simulated alerts labelled), "What changed" with reason and source, live Open-Meteo forecast strip flagged with the backend thresholds
- Day cards: photo with credit, indoor or outdoor, time, cost, winter note, local tip, walking time from the previous stop, Google Maps link
- Route map: this day or all days, pins coloured by day, popups, OSRM walking route, dashed line when no route is found; only geocoder-confirmed places are plotted
- World map: satellite imagery, click anywhere for the Wikipedia summary and a 7-day forecast; trip stops listed and clickable
- Winter specials on the hero (js/snow.js): one Open-Meteo request for 19 winter towns, showing the ones where it is snowing right now (or with snow on the ground); if the request fails, a static list is shown with no snow claim
- Local apps card on the World map (js/apps.js): a hand-picked list of apps per country (rides, transit, food, payments), with city extras such as the Delhi Metro app; other countries get general travel apps. Names link to a Google Play search
- History: every plan version, every alert, the step-by-step re-check log
- Buttons: Re-evaluate now (with a labelled "simulate an alert" switch), Email me the plan, Open on the world map, Plan another trip

## Architecture

```
Browser (Amplify Hosting: frontend/)
   │  HTTPS, throttled
   ▼
API Gateway HTTP API ──► api Lambda ──► DynamoDB (trips, plan versions, alerts, check log)
                             │ async invoke
                             ▼
EventBridge Scheduler ──► worker Lambda ──► Strands Agents ─► Google Gemini, Groq as backup (generate · classify · re-plan)
   (daily, per trip)         │          ──► Amazon Location Service (geocode every place)
                             │          ──► Open-Meteo, GDELT, Wikipedia (public, no keys)
                             ▼
                        notifier Lambda ──► Amazon SES (email)
```

Everything is serverless and deployed from one SAM template (`template.yaml`). The worker is the only component that
calls the model, Location Service and the public data sources. Opening a trip, the "Re-evaluate now" button and the daily
schedule all run the same code path (`src/worker/recheck.py`).

| Service | Role |
| --- | --- |
| Amplify Hosting | Serves `frontend/` |
| API Gateway (HTTP API) | Public entry point, throttled (burst 10, 5 req/s) |
| Lambda | `api` (HTTP), `worker` (generation and re-checks), `notifier` (email) |
| Strands Agents (AWS open source) | Runs the three model calls (itinerary generation, headline classification, minimal-change re-plan) against Google Gemini, switching to Groq (`openai/gpt-oss-120b`) when Gemini fails; packaged as a Lambda layer |
| SSM Parameter Store | Holds the Gemini and Groq API keys as SecureStrings; only the worker may read them |
| Amazon Location Service | Geocodes every place; a place it cannot find is dropped, so the map shows no invented points |
| DynamoDB | One table: `META`, `PLAN#nnn`, `ALERT#…`, `CHECK#…`, plus `SEEN#` dedupe markers and the GDELT cache |
| EventBridge Scheduler | One daily re-check per trip, ending the day after the trip |
| Amazon SES | Sends the revised plan |
| CloudWatch Logs | One JSON line per step (`event: recheck_step`) and per model call (`event: model_call`, with tokens and latency) |

## The re-check (src/worker/recheck.py)

1. **Load** the trip and its current plan version.
2. **Weather**, no model (`weather.py`): Open-Meteo daily forecast for the part of the trip within 16 days. A day is
   flagged at precipitation probability ≥ 70 %, snowfall > 5 cm, minimum temperature < −10 °C, or gusts ≥ 50 km/h.
   Outdoor stops on flagged days are affected.
3. **News** (`news.py`): GDELT DOC API, last 72 h, city or country plus disruption terms, English only, deduplicated.
   One request per 6 s across all workers (shared limiter in DynamoDB); cached 30 min per city; a throttled reply
   falls back to the cache.
4. **Classify** (model): the model sees only numbered fetched headlines and returns, per number, relevance,
   severity 0–3, area, affected plan places and a one-line impact. The alert's title and URL are copied from the
   fetched article, never from the model. If the model cannot be reached, a keyword rule (city name plus a
   disruption word) classifies the headlines instead, and the check log says so.
5. **Re-plan** only if a flagged day has outdoor stops or a new alert has severity ≥ 2. The model proposes replacement
   days; code (`plandiff.py`) accepts changes only on affected days, puts back any place it was not allowed to remove,
   geocodes new places, computes the diff and writes `PLAN#n+1`.
6. **Notify**: if the plan changed or a new severity ≥ 2 alert appeared, email through SES (at most 5 per trip per day).
   Each alert is written once (conditional put on `SEEN#<hash>`), so one alert never sends two emails.

Every step is stored in a `CHECK#` item, shown in the "Re-check log" on the trip page.

**Demo switch:** `?simulate=storm` (or `strike`, `closure`) on the trip page URL makes "Re-evaluate now" inject a
severity-3 alert that is labelled *simulated* everywhere it appears and has no source link.

## Endpoints

| Method and path | What it does |
| --- | --- |
| `POST /trips` | body: `city, country, startDate, days (1-5), budgetUsd, interests[], email?` -> `202 {tripId}` |
| `GET /trips/{id}` | status and progress stage, latest plan, alerts, recent checks; starts a re-check if the last is > 30 min old |
| `POST /trips/{id}/recheck[?simulate=storm]` | starts a re-check now |
| `GET /trips/{id}/history` | every plan version with its change log, all alerts, the check log |
| `POST /trips/{id}/email` | emails the current plan |

## Deploy

**Region: `ap-south-1` (Mumbai) for the whole stack.** This account's policy denies Lambda, DynamoDB, API Gateway, SES,
Scheduler and Location Service in `us-east-1` and `us-west-2`.

The model is Google Gemini, called through Strands Agents. Put a Gemini API key (Google AI Studio) in SSM once:

```
aws ssm put-parameter --region ap-south-1 --name /traveltrip/gemini-api-key --type SecureString --value <key>
aws ssm put-parameter --region ap-south-1 --name /traveltrip/groq-api-key --type SecureString --value <key>   # backup provider
```

Needs the AWS CLI, the SAM CLI and Python 3.11.

```
python scripts/build_layer.py                                            # Strands + Gemini layer (Linux wheels)
sam build
sam deploy --guided --capabilities CAPABILITY_IAM CAPABILITY_NAMED_IAM   # later: sam build && sam deploy
python scripts/deploy_frontend.py                                        # publishes frontend/ to Amplify
```

Parameters: `ModelId` (default `gemini-3.5-flash-lite`, falling back to `gemini-3.1-flash-lite` and `gemini-3.5-flash` when a model is out of free-tier quota), `GeminiKeyParam`, `SenderEmail` (an SES identity verified in ap-south-1) and `FrontendUrl`
(used for the link in emails). Put the deployed `ApiUrl` in `frontend/js/config.js`.

## Test

```
python -m unittest discover -s tests                          # weather rules, merge/diff guarantees, news cleaning
python scripts/smoke.py <ApiUrl>                              # create a trip, wait for the plan
python scripts/e2e.py <ApiUrl> <verified-email>               # plan, first check, simulated storm, print every step
```

## Credits

- Weather: [Open-Meteo](https://open-meteo.com/) (CC BY 4.0)
- News: [The GDELT Project](https://www.gdeltproject.org/) DOC 2.0 API
- Photos: Wikipedia REST API thumbnails, images from Wikimedia Commons, credited under each photo
- Live forecast strip and world-map weather: [Open-Meteo](https://open-meteo.com/) forecast and geocoding APIs, called from the browser
- Map: [Leaflet](https://leafletjs.com/) 1.9.4 (BSD-2-Clause, bundled in `frontend/vendor/leaflet` with its licence), tiles © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors, world imagery © Esri, Maxar, Earthstar Geographics
- Walking routes: [OSRM](https://project-osrm.org/) on the [FOSSGIS](https://routing.openstreetmap.de/) public server (foot profile)
- Font: General Sans from Fontshare (ITF Free Font License)
- Design: Hanami Hollow scroll layout, shader and scenery (`frontend/js/gl.js`, `frontend/js/hanami-scenery.js`, `frontend/assets/scene.jpg`)
- Models: [Google Gemini](https://ai.google.dev/) API, with [Groq](https://groq.com/) (`openai/gpt-oss-120b`) as the backup, called through [Strands Agents](https://strandsagents.com/) (Apache-2.0) the Google Gen AI SDK and the OpenAI Python SDK
- AWS SDK for Python (boto3), AWS SAM

## Notes

- IAM statements for Location and Scheduler use `Resource: '*'` for hackathon speed.
- Delete everything after judging with `sam delete` and by deleting the Amplify app.
