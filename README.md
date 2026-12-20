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
- Optional "Travelling from" city on the form: the way in and out are watched at both ends on travel days
- Budget in any currency: the currency list and the live "≈ $" hint come from ExchangeRate-API's open rates; the API fetches the rate again itself, stores the amount, the currency, the rate and the USD budget the planner uses, and the trip page and World map show prices in that currency
- "local life" interest: the planner is told to include everyday places locals use (markets, bakeries, food halls, saunas, parks)
- Must-visit places (up to 5, typed like a short chat): see "Must-visit places and prompt injection" below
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
 (per trip: daily → 6 h     │          ──► Amazon Location Service (geocode every place)
  → hourly near the trip)   │          ──► Open-Meteo, GDELT, Wikipedia (public, no keys)
                             ▼
                      SNS alerts topic ──► notifier Lambda ──► Amazon SES (email)
                                      └──► any other subscriber (optional email copy)
```

Everything is serverless and deployed from one SAM template (`template.yaml`). The worker is the only component that
calls the model, Location Service and the public data sources. Opening a trip, the "Re-evaluate now" button and the daily
schedule all run the same code path (`src/worker/recheck.py`).

| Service | Role |
| --- | --- |
| Amplify Hosting | Serves `frontend/` |
| API Gateway (HTTP API) | Public entry point, throttled (burst 10, 5 req/s) |
| Lambda | `api` (HTTP), `worker` (generation and re-checks), `notifier` (email, subscribed to the SNS topic) |
| Amazon SNS | `TravelTrip-alerts` topic: every re-check alert is published once and fans out to the notifier and any other subscriber |
| Strands Agents (AWS open source) | Runs the three model calls (itinerary generation, headline classification, minimal-change re-plan) against Google Gemini, switching to Groq (`openai/gpt-oss-120b`) when Gemini fails; packaged as a Lambda layer |
| SSM Parameter Store | Holds the Gemini and Groq API keys as SecureStrings; only the worker may read them |
| Amazon Location Service | Geocodes every place; a place it cannot find is dropped, so the map shows no invented points |
| DynamoDB | One table: `META` (with the alert-policy state), `PLAN#nnn`, `ALERT#…`, `CHECK#…` (with every alert decision), plus `SEEN#` dedupe markers and the GDELT cache |
| EventBridge Scheduler | One schedule per trip whose rate follows the trip date: daily, every 6 h inside 72 h, hourly inside 24 h and during the trip |
| Amazon SES | Sends the revised plan |
| CloudWatch Logs | One JSON line per step (`event: recheck_step`) and per model call (`event: model_call`, with tokens and latency) |

## The re-check (src/worker/recheck.py)

1. **Load** the trip and its current plan version.
2. **Cadence** (`policy.cadence`): set how often the trip is checked. More than 3 days out: daily. Inside 72 h: every
   6 hours. Inside 24 h and during the trip: hourly. The EventBridge schedule `tv-<tripId>` is updated when this changes.
3. **Weather**, no model (`weather.py`): Open-Meteo daily forecast for the part of the trip within 16 days. A day is
   flagged at precipitation probability ≥ 70 %, snowfall > 5 cm, minimum temperature < −10 °C, or gusts ≥ 50 km/h.
   Outdoor stops on flagged days are affected.
4. **News** (`news.py`): GDELT DOC API, last 72 h, the city plus disruption terms, English only, and only headlines
   whose title names the city. One request per 6 s across all workers (shared limiter in DynamoDB); cached 30 min per
   city; a throttled reply falls back to the cache.
5. **Classify** (model): the model sees only numbered fetched headlines and returns, per number, relevance,
   severity 0–3, area, affected plan places and a one-line impact. The alert's title and URL are copied from the
   fetched article, never from the model. If the set of headlines is the same as last time, the previous
   classification is reused, so hourly checks cost no model calls. If the model cannot be reached, a keyword rule
   (city name plus a disruption word) classifies the headlines instead, and the check log says so.
6. **Travel legs** (`legs.py`, only when the trip has a home city): the way in (first day) and the way out (last day)
   are checked at both ends: the Open-Meteo forecast with the same rules plus fog, and home-city GDELT headlines that
   name transport trouble (airport, flights, trains plus delay, cancelled, strike, fog…). A leg at risk gets the
   nearest day within 3 days that is clear at both ends: the "next service you could take".
7. **Alert policy** (`policy.py`): decides, per issue, whether to tell the traveller now. See below.
8. **Re-plan** only for issues the policy accepted: a flagged day with outdoor stops, or a new severity ≥ 2 news alert.
   The model proposes replacement days; code (`plandiff.py`) accepts changes only on affected days, puts back any
   place it was not allowed to remove, geocodes new places, computes the diff and writes `PLAN#n+1`.
9. **Notify**: publish to the SNS alerts topic; the notifier Lambda turns it into an SES email (at most 5 per trip per
   day). The email opens with what is at risk and the alternative (the swapped stops, or the nearest clear travel day),
   so the traveller can act without opening the site.

## How we decide when to alert

Train updates are patchy, and so are ours: GDELT throttles, forecasts move, and one headline can be wrong. So an issue
is not an alert by default. Each issue a check finds gets a **confidence score**:

| Factor | Points |
| --- | --- |
| Severity 1 / 2 / 3 | 25 / 50 / 80 |
| Weather and news point the same way | +15 |
| More news sources about it | +10 each, up to +20 |
| News reported in the last 24 h / over 2 days ago | +10 / −10 |
| Forecast ≤ 2 days out / ≥ 7 days out | +10 / −15 |
| The previous check saw it too | +20 |

Then one decision per issue, each stored with its reason in the `CHECK#` item and shown on the World map's
"Alerts & headlines" card ("why you were or weren't alerted") and in the trip page's check log:

| Decision | When |
| --- | --- |
| **Sent** | Severity 3, a demo simulation, confidence ≥ 60, a watched issue confirmed by the next check (≥ 35), or an issue that got worse |
| **Watching** | One weak signal: held until the next check confirms it |
| **Already told** | Sent before and still active: never sent twice |
| **All clear** | Sent before, now gone, and the source that would show it is fresh: an all-clear email |
| **Dropped** | A watched issue the next check did not see again |
| **Data stale** | A source failed (GDELT 429, Open-Meteo error): its silence is not read as "all clear", and nothing is sent because of it |
| **Note sent** | The trip starts within 48 h and the forecast is still unavailable: one honest "we could not confirm conditions" email |

Because the cadence tightens near the trip, "wait for the next check" means a day when the trip is far off, and an
hour when it is close. Tests: `tests/test_policy.py`.

Every step is stored in a `CHECK#` item, shown in the "Re-check log" on the trip page.

**Demo switch:** `?simulate=storm` (or `strike`, `closure`) on the trip page URL makes "Re-evaluate now" inject a
severity-3 alert that is labelled *simulated* everywhere it appears and has no source link.

## Must-visit places and prompt injection (src/worker/mustsee.py)

Free text that ends up in a model prompt can carry instructions ("ignore previous instructions and...") or name a
place that doesn't exist. So the traveller's text never reaches the model:

1. The API accepts at most 5 entries of 2 to 60 characters: letters in any script, digits, spaces and `' . , & ( ) -`.
   No quotes, braces, colons, slashes or newlines.
2. Before planning, the worker looks each one up in Amazon Location near the destination (top 5 results, English names).
   A result is kept only if it is a real place (not the city itself, a region or a country), every distinctive word
   typed matches a word of the map's name (the city's own name doesn't count), and it is within 60 km of the centre.
   Junk and injection text fall back to "the city itself" in the geocoder, so they are turned down.
3. The prompt gets the map's name for each place as a JSON list, never what was typed. If the model leaves one out
   it is asked once more; after that the worker adds it to the lightest day itself, with no made-up price.
4. Must-visit places are pinned to the map's coordinates and marked `mustSee`. A weather or news alert can flag them,
   but a re-plan may never swap them out: they are the traveller's dealbreakers.
5. The trip page shows "you typed X, we found Y" and, for anything left out, the reason (e.g. "the closest match in Oslo
   was Power Lille Grensen, which isn't it" for "Eiffel Tower").

6. A place that's turned down gets one more lookup without the city, only to explain where it really is
   ("Fushimi Inari Shrine: that's in Kyoto, Japan, not Delhi"). It is never added to the plan. If most of the list
   points to one other city, the trip page offers "Plan Kyoto instead", with those places carried over.

The API also checks that the city is in the country (Open-Meteo geocoding; a region such as "Texas" counts, and common
names such as USA or UK are understood): "Kyoto, India" is refused with "We found Kyoto in Japan, not India" and a
button that fills in Kyoto, Japan. If the geocoder doesn't know the city or is down, the trip goes ahead. The chosen
interests are checked against a fixed list.

## Endpoints

| Method and path | What it does |
| --- | --- |
| `POST /trips` | body: `city, country, startDate, days (1-5), budget, currency?, interests[], mustSee[]?, fromCity?, fromCountry?, email?` -> `202 {tripId}` |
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

Parameters: `ModelId` (default `gemini-3.5-flash-lite`, falling back to `gemini-3.1-flash-lite` and `gemini-3.5-flash` when a model is out of free-tier quota), `GeminiKeyParam`, `SenderEmail` (an SES identity verified in ap-south-1), `FrontendUrl` and the optional `AlertsSubscriberEmail` (subscribed to the SNS alerts topic for a plain-text copy of every alert)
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
- Exchange rates: [Rates By Exchange Rate API](https://www.exchangerate-api.com) (open access endpoint, no key)
- Must-visit place lookup: Amazon Location Service (Places API v2), the same geocoder that checks the plan
- Walking routes: [OSRM](https://project-osrm.org/) on the [FOSSGIS](https://routing.openstreetmap.de/) public server (foot profile)
- Font: General Sans from Fontshare (ITF Free Font License)
- Design: Hanami Hollow scroll layout, shader and scenery (`frontend/js/gl.js`, `frontend/js/hanami-scenery.js`, `frontend/assets/scene.jpg`)
- Models: [Google Gemini](https://ai.google.dev/) API, with [Groq](https://groq.com/) (`openai/gpt-oss-120b`) as the backup, called through [Strands Agents](https://strandsagents.com/) (Apache-2.0) the Google Gen AI SDK and the OpenAI Python SDK
- AWS SDK for Python (boto3), AWS SAM

## Notes

- IAM statements for Location and Scheduler use `Resource: '*'` for hackathon speed.
- Delete everything after judging with `sam delete` and by deleting the Amplify app.
