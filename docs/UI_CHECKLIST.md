# UI checklist: ideas from the April TravelView, rebuilt new for TravelTrip

The old TravelView repo (April 2026) was read only to understand the look and the map behaviour the team wants.
**No code, styles, images or text from it go into this repo.** Hackathon rules: everything is created 17–20 December;
only ideas may be reused. Each item below is an idea to build from scratch in `frontend/`.

Status: ✅ already in TravelTrip · ⬜ to build · ✋ cannot be built from scratch (owner decision or blocker)

## 1. Look and feel

| | Idea from the old app | How TravelTrip does it (new) |
|---|---|---|
| ⬜ | Dark, premium theme: near-black background, one warm accent colour, light text | Dark "winter night" theme: deep navy-black, ice-white text, one accent (frost blue or warm amber), our own tokens |
| ⬜ | Big display headlines with a highlighted second line ("Country / *Unveiled.*") | Trip hero: "Oslo, Norway" + an accent line, written fresh |
| ⬜ | Pill-shaped buttons, an outlined secondary style | Restyle our buttons as pills; primary = accent fill |
| ⬜ | Navbar that turns solid/blurred after scrolling | Sticky top bar with blur once the page scrolls |
| ⬜ | Elements fade and slide in as they scroll into view | Small CSS/IntersectionObserver reveal; respects `prefers-reduced-motion` |
| ⬜ | Meta chips under the hero (days, budget, start date, city) | Chips: dates, days, budget, plan version, last checked |
| ⬜ | Custom thin scrollbar, smooth transitions | Same idea, our own CSS |
| ✋ | Scroll-driven full-screen intro animation (192 frames of an AI-generated globe → pool video) | Those frames are pre-event, watermarked and tropical: not usable. Optional: a new winter intro (CSS snow / our own short clip) only if time allows |

## 2. Landing and trip form

| | Idea | TravelTrip |
|---|---|---|
| ⬜ | Landing hero with one clear call to action that opens the planner | Hero + "Plan a winter trip" button; keep the form on the same page (no modal needed) |
| ⬜ | "How it works" feature cards (four cards with icons) | Three honest cards: *Plans the days* · *Re-checks weather and news* · *Emails what changed* |
| ✅ | Booking form: destination, dates, days, budget | Already built (city, country, dates, days, budget, interests, email) |
| ⬜ | Restyle the form for the dark theme | Dark inputs, accent focus ring, pill chips |

## 3. Loading screen

| | Idea | TravelTrip |
|---|---|---|
| ⬜ | Full-screen loader with animated rings and a progress bar | Full-screen dark loader with our own animation |
| ✅ | Rotating status messages | Ours shows **real** stages from the API (planning → geocoding → photos → first check), not random text and a fake percentage |
| ✅ | Error state with a friendly title, detail and "Try again" | Already built; restyle to match |

## 4. Itinerary page

| | Idea | TravelTrip |
|---|---|---|
| ⬜ | Day cards with a "Day N" badge, title, city and date | Restyle our day view as large dark cards; keep the day tabs or show all days stacked |
| ✅ | Place cards: photo, category badge on the image, name, description, duration, cost, tip | Already built, with Wikipedia photos + credit; add the category badge over the photo |
| ✅ | Category emoji fallback when a photo fails | Already built |
| ⬜ | Weather dashboard: a horizontal row of cards (icon, high/low, condition, wind) | Build from **real Open-Meteo data** (new: expose the forecast the re-check already fetches), one card per trip day, flagged days highlighted |
| ⬜ | "Plan another trip" button at the bottom | Add |
| ✅ | — (new for winter) | Alert banner, what-changed list, re-check log, Re-evaluate and Email buttons |

## 5. Map (main ask)

| | Idea | TravelTrip |
|---|---|---|
| ⬜ | **One route-overview map with every place of the whole trip**, auto-zoomed to fit all of them | Add an "All days" view next to the per-day view; colour or number markers by day |
| ⬜ | Custom pin markers in the accent colour (not Leaflet's default blue) | Our own SVG pin, drawn new; new/changed places in a second colour |
| ⬜ | Rich popup per place: number + name, category, visit length, short description, cost, tip | Popup card built with DOM (no HTML strings from model text) |
| ⬜ | "Open in Google Maps" link in each popup | Link built from the geocoded lat/lon |
| ⬜ | Road route between stops (OSRM), with "N min · N km from previous" in each popup; straight dashed line if routing fails | OSRM public demo server, **walking or driving** profile, credited; fallback to a dashed line (we have this) |
| ⬜ | Dark map tiles to match the theme (CARTO dark) | Dark basemap with CARTO + OpenStreetMap attribution kept visible (the old app hid attribution: do not) |
| ⬜ | Map gets a fixed height and re-measures after layout (grey-tile bug) | Keep `invalidateSize()` after showing/resizing |
| ⬜ | Separate world-map overlay from a globe button: city markers, weather popup on hover | Optional: an "Explore" map of sample winter cities with **live Open-Meteo** weather on hover. The old version had hard-coded fallback weather: do not do that |
| ✅ | Only plot real coordinates | Ours is stricter: only geocoder-verified places are plotted |

## 6. Do not bring back (faked or not built in the old app)

The hackathon brief says the video may show only what exists. These were in the old UI and must stay out:

- ❌ Traveller reviews and the testimonial marquee (invented names, quotes and magazine titles)
- ❌ Model-written weather ("weatherOverview" from the LLM): weather comes only from Open-Meteo
- ❌ "Premium packages" partner cards (TripAdvisor, Expedia, Booking.com, Airbnb, Viator): no partnership exists, and their names and brands are not ours to use
- ❌ Chatbot that claims features the app does not have
- ❌ Hard-coded mock weather when the backend fails
- ❌ Footer links to pages that do not exist (Pricing, Careers, Privacy…)
- ❌ Unsplash Source images (the service is shut down and gave random photos)

## 7. Order of work (while Bedrock access is pending)

All of this can be built and tested on the seeded test trip, without Bedrock:

1. ⬜ Dark theme tokens and restyle of existing screens (form, loader, trip page)
2. ⬜ All-days route map: custom pins, rich popups, Google Maps link, fit to all places
3. ⬜ OSRM route + travel time per leg, dashed fallback
4. ⬜ Weather strip from real Open-Meteo data (small API addition)
5. ⬜ Landing hero + three "how it works" cards, sticky blurred navbar, scroll reveals
6. ⬜ Optional: explore map with live weather; optional winter intro
7. ⬜ Credits in the footer and README: CARTO, OSRM, anything new
