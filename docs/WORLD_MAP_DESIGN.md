# TravelTrip World: map dashboard design

This is the build spec for the full-screen **World** page that opens from the World button (nav, dock and trip
dashboard). It takes its structure from the "Vintra vineyard operations dashboard" prompt: a full-bleed map, dark
frosted cards floating over it, a vertical icon rail, layer chips, pinned markers, a detail card and a chain of live
updates. Its look comes from TravelTrip's current Hanami Hollow UI: moss glass, lime accent, blossom pink, Inter Tight
and Instrument Serif italics.

**Rules carried over from the hackathon brief**

- **Real data only.** Every number, name and chart comes from the trip API, Open-Meteo, OSRM, GDELT (through the re-check log) or Wikipedia. Vintra's numbers, people and messages are fictional, so none of them carry over.
- **No Vintra assets.** None of Vintra's photos, video or URLs are used. The "plate" is the live Esri World Imagery map.
- **Plain JavaScript.** No new libraries are added; it uses the Leaflet that is already bundled. All motion is CSS transitions plus the Web Animations API.

---

## 1. What maps to what

| Vintra | TravelTrip World |
|---|---|
| Aerial vineyard photo + MAGI video loop | Live Leaflet map: Esri World Imagery + Esri boundaries/places labels; pannable, zoomable |
| Block markers (dot, stem, pill) | One marker per **geocoder-verified** trip stop, label `1.2 · Munch Museum`; stops changed in the latest plan version or named by an alert use the highlighted "ready" style with a ping ring |
| Block 07 field outline (draw-on stroke) | The OSRM walking route for each day, drawn on with a stroke-dash animation in the day colour; dashed straight line if no route |
| Ripe-zone glows (Harvest layer) | **Weather layer**: stops on days whose forecast trips a rule get a pink glow ring |
| Harvest Overview (4 tiles) | **Trip Overview**: Walking km · Stops · Planned spend · Weather-safe days (gauge) |
| Work order (segments) | **Day plan**: selected day, one segment per stop, prev/next day buttons, click a segment to fly to that stop |
| Recent Messages | **Alerts & headlines**: trip alerts (severity, simulated label) and the GDELT headlines from the latest re-check, each linking to its source |
| Varietals donut | **Stop mix**: top three categories of the trip's stops, centre = number of places |
| Barrel Orders bars + tooltip | **Forecast**: 14 days from Open-Meteo for the selected point (destination by default, or any clicked point). A metric dropdown switches between rain %, snow cm, gusts km/h and max °C. Trip days are outlined, and hover moves the highlight and tooltip |
| Block 07 detail card + "Start picking" | **Place card**: photo, name, day, stop, time, cost, Wikipedia summary, live weather; primary button **Open in Google Maps**, secondary **Show walk from previous stop** |
| Start-picking chain reaction | **Re-evaluate now** (overview header) calls the real `POST /trips/{id}/recheck`; when the new result arrives, every card animates from old to new values (counts, gauge, bars, new feed rows sliding in) |
| Icon rail | Overview · Stops · Weather · Alerts · News · Explore |
| Layer chips Brix / Canopy | **Route** and **Labels** (toggle the route lines and the place-name layer) |
| Profile pill "Lena M." | Trip pill: avatar = city initials, "Oslo, Norway" over "plan v2 · checked 5 min ago" |
| Bell with dot | Alerts bell: dot shows when there is an alert of severity 2 or more; click = Alerts mode |

## 2. Fonts

- Body, numbers and UI text use **Inter Tight** at weights 400, 500 and 600 (already loaded by the page). Numbers use `tabular-nums`.
- Card titles and the wordmark use **Instrument Serif italic**, the TravelTrip accent face.
- Text never goes below 11px.

## 3. Tokens (scoped to `.world`)

| Token | Value | Use |
|---|---|---|
| `--w-card` | `rgba(16,26,10,.78)` | moss glass for cards |
| `--w-tile` | `rgba(233,243,201,.05)` | inner tiles |
| `--w-line` | `rgba(233,243,201,.11)` | 1px borders |
| `--w-line2` | `rgba(233,243,201,.18)` | stronger borders |
| `--w-text` | `#f3f6ea` | |
| `--w-muted` | `#a7b394` | |
| `--w-accent` | `#b9dc4e` | lime (Hanami `--lime`) |
| `--w-accent-d` | `#9cc236` | |
| `--w-ink` | `#22340a` | text on lime |
| `--w-pink` | `#f7a9c9` | alerts, simulated, weather glow |
| `--w-ease` | `cubic-bezier(.22,1,.36,1)` | every eased motion |

- **Glass.** `backdrop-filter: blur(18px) saturate(1.15)`; shadow `0 18u 40u rgba(4,8,2,.38)`.
- **Day colours** (same as the dashboard): `#b9dc4e`, `#f7a9c9`, `#8fc3ff`, `#ffc27a`, `#c9a7ff`. The lime and pink are brighter than the dashboard's so they read on satellite imagery.

## 4. Scaling

- **Unit.** The design canvas is 1440×900 and `--u: min(calc(100vw/1440), calc(100vh/900))`; "N u" means `calc(var(--u)*N)`.
- **Font floors.** 11px for captions, 12px for names and buttons, 13px for titles.
- **Map.** The map fills the viewport (`position:absolute; inset:0`). A vignette sits above the tiles and below the markers: `radial-gradient(120% 90% at 55% 45%, transparent 55%, rgba(6,12,3,.42) 100%)`.

## 5. Layout (desktop)

### Top bar

- **Brand group** (top 20u, left `calc(50% − 330u)`, gap 18u):
  - Back button: a 46u round glass button with an arrow; it closes World. Escape also closes it.
  - Mark: a 38u lime square, radius 10u, with the TravelTrip blossom drawn in `--w-ink`.
  - Wordmark: "World" in serif italic at 31u.
  - Search pill: 419×46u, radius 23u, glass, magnifier icon, placeholder "Search a city, landmark or address…" (Open-Meteo geocoding; the result flies there and opens the place card).
- **Trip group** (top 15u, right 23u, gap 18u):
  - Bell: a 50u round glass button. It shows an 8u pink dot when there is an alert of severity 2 or more.
  - Trip pill: 54u tall. The 40u lime avatar holds the city initials, beside the name at 15.5u/500 over the sub-line at 13.5u. With no trip it reads "No trip yet" over "Click anywhere on the map".

### Right rail

- **Container.** Top 106u, right 15u, 63u wide, glass, radius 31u. It widens to 196u on hover and shows the labels.
- **Rows.** Six rows, each 51u: Overview, Stops, Weather, Alerts, News, Explore.
- **Pills.** The lime active pill slides with `translateY` over .3s; the hover pill follows the pointer over .14s.
- **Row behaviour:**
  - **Overview.** All cards, and the map fits the whole trip.
  - **Stops.** Fits the selected day and opens the first stop's card.
  - **Weather.** Turns the Weather layer on, outlines the forecast card and resets it to the destination.
  - **Alerts.** Filters the feed to alerts.
  - **News.** Filters the feed to headlines.
  - **Explore.** Hides the trip cards and keeps only the forecast card, for free exploring.

### Layer chips

- **Placement.** A column at right 77u, top 456u, gap 11u.
- **Chips.** Each is 37u tall with a "stacked layers" icon. The two chips are **Route** and **Labels**, both on by default; on means lime fill with ink text.

### Markers (Leaflet `divIcon`, so they stay locked to the map)

- **Shape.** Each marker has three parts:
  - a 15u white dot;
  - a 14u stem;
  - a 33u glass pill containing an 8u dot in the day colour, the label `D.S · Name` and a muted `· Indoor` or `· Outdoor`.
- **Highlighted (`.hot`).** Used for changed or alerted stops: the dot and pill accent are pink, and a ping ring scales from .4 to 1.6 every 2.4s.
- **Weather layer.** Stops on flagged days get a pink glow.
- **Click.** Opens the place card. A click on empty map drops a temporary lime pin and opens the place card for that point, with the Wikipedia article nearest the point and the live weather.

### Route

- One polyline per day, in the day colour at weight 4.
- It draws on when World opens or the trip changes: `stroke-dasharray` and `stroke-dashoffset` animate from the path length to 0 over 900 ms.
- Without a route it is a dashed straight line. The Route chip hides all of them.

### Trip Overview card (`#wOv`)

- **Box.** Left 27u, top 86u, 470×352u.
- **Header.** "Trip Overview" (serif italic, 23u), a sub-line with the city and days, and on the right a **Re-evaluate** button: icon plus label, lime outline, with a spinning icon while a check runs.
- **Tiles.** A 2×2 grid, rows 139u and 132u:
  1. **Walking.** Total km across all days (OSRM, straight-line fallback), with chip "N legs". An area sparkline shows cumulative km leg by leg.
  2. **Stops.** The number of places, with chip "All verified" or "N unverified". Lollipops show each stop's visit length, with a dashed line at the average and the chip "Avg N min".
  3. **Planned spend.** "$X", with chip "of $budget". A dashed sparkline shows cumulative spend stop by stop.
  4. **Weather-safe days.** A tick gauge (34 ticks, 180°) showing the percentage of trip days inside the forecast horizon with no rule tripped. It shows "—" when the trip is beyond 16 days.

### Day plan card (`#wDay`)

- **Box.** Left 27u, top 450u, 470×150u.
- **Top left.** "Day 2 · Tue 22 Dec" over the day theme at 17.5u/500.
- **Top right.** Prev and next day icon buttons, and an avatar showing the day number.
- **Progress row.** "N stops · X km walk" with "Stop k of N" on the right.
- **Segments.** One per stop, filled up to the selected stop. A click on a segment flies to that stop and opens its card.

### Alerts & headlines card (`#wFeed`)

- **Box.** Left 27u, top 612u, 470×252u. Rows are 63u tall, and the list scrolls inside the card.
- **Alert row.** A round avatar shows the severity (S1–S3, pink when simulated), then the impact on one line, then the source and time ago.
- **Headline row.** A round avatar shows "N", then the headline linked to the article, then the domain and when the check ran.
- **Header.** "View all" opens the dashboard history (it closes World and scrolls there).

### Stop mix card (`#wMix`)

- **Box.** Left 512u, bottom 36u, 340×278u.
- **Donut.** Three 270° arcs for the top three categories by number of stops, as their share of all stops; the centre shows the number of places.
- **Legend.** Category name, a colour dot and the share in %.

### Forecast card (`#wFc`)

- **Box.** Right 23u, bottom 36u, 550×278u.
- **Header.** "Forecast" over "14 days · Oslo" (or the clicked place), plus the metric dropdown (Rain % / Snow cm / Gusts km/h / Max °C).
- **Bars.** 14 bars with a y-axis of 5 ticks scaled to the data and x labels "Mon 21". Bars on trip days carry a lime outline, and bars that trip a backend rule are pink.
- **Highlight and tooltip.** The highlighted bar defaults to the first trip day in range, otherwise today. The tooltip reads "Mon 21 · 49% rain · 4°/2°". Hover or click moves both, and leaving the chart returns the highlight to the default.

### Place card (`#wDet`)

- **Position.** Anchored to its marker: 100u right of it and 300u above, clamped inside the viewport. It follows the map when panned or zoomed.
- **Size.** 280u wide, radius 18u, glass `rgba(16,26,10,.88)`.
- **Contents, top to bottom:**
  - Photo, 128u tall: the backend photo, otherwise the Wikipedia thumbnail, otherwise a gradient with the category emoji. A glass chip at the top left reads "Outdoor · 10:00" or "Indoor".
  - Name at 16u/500.
  - "Day 1 · stop 2 · 90 min · $10".
  - Wikipedia summary, three lines with an ellipsis.
  - Weather row: Now °C · Wind · Rain today.
  - If the stop was changed or alerted: a pink note with the alert impact.
  - Primary button: **Open in Google Maps**.
  - Secondary button (stops only): **Walk from previous stop**, which flies along that day's leg and shows "12 min · 0.9 km".
- **Motion.** Opacity, scale from .96 and blur 6px→0. An outside click (not on a marker) or Escape closes it.

## 6. Interactions and live updates

1. **Rail hover.** The rail widens and the hover pill follows the pointer. A click moves the active pill and applies that row's mode (§5).
2. **Layer chips.** Each click toggles its layer.
3. **Re-evaluate now.** It clicks the dashboard's real re-check button, so the "simulate" switch applies too, and the icon spins while `refreshing` is true. When the poll returns a new trip:
   - Numbers count from the old to the new value over 800 ms with a `1-(1-t)^3` ease.
   - The gauge sweeps, and new feed rows slide in from −1 row while the overflow fades out.
   - Changed stops switch to the highlighted style and their routes redraw.
4. **Opening World with a trip.** The map flies to the trip bounds, then the intro runs (§7).
5. **No trip.** The cards show short empty states ("Plan a trip to see …"). The forecast card follows clicked points.

## 7. Opening animation (each time World opens)

All motion uses the Web Animations API with `fill: backwards` and `--w-ease`. "Rise" means opacity 0→1, translateY 14u→0 and blur 6px→0.

| Element | Delay (ms) | Duration (ms) | Motion |
|---|---|---|---|
| Map | 0 | 700 | opacity 0→1, scale 1.03→1 |
| Brand group, trip group | 120 | 450 | rise |
| Overview | 120 | 450 | rise |
| Rail | 150 | 450 | from right (translateX 14u) + blur |
| Day plan | 230 | 450 | rise |
| Stop mix | 250 | 450 | rise |
| Feed | 270 | 450 | rise |
| Forecast | 290 | 450 | rise |
| Markers | 350 + 40·i | 380 | opacity + translateY 8u |
| Layer chips | 650 | 420 | from right + blur |
| Routes | 650 | 900 | stroke draws on |
| Sparklines, lollipops, gauge, donut, bars | 550–1000 | 600–800 | grow and count from 0 |

## 8. Tablet and mobile (`max-width:820px` or `max-aspect-ratio:4/5`)

- **Scrolling.** The unit becomes `calc(min(100vw,520px)/430)` and World scrolls vertically.
- **Map.** A block at the top, `min(58svh,520px)` tall, with a bottom radius of 22px.
- **Top bar.** Over the map: back button, mark and bell. The search pill and the trip name are hidden.
- **Rail.** A horizontal dock at the bottom of the map with 46px icons; the pills slide with translateX.
- **Layer chips.** A row above the dock.
- **Cards.** Stacked in this order: Overview, Day plan, Forecast, Stop mix, Feed.
- **Place card.** Sits inside the map, centred at bottom 72px, `min(300px,86vw)` wide.

## 9. Reduced motion

Under `prefers-reduced-motion: reduce`, the intro is skipped, counts jump to their final values, routes draw solid and the ping is off.

## 10. Acceptance checklist

- [ ] At 1440×900 the cards sit at the listed positions without covering the trip's centre.
- [ ] Every stop marker sits on its geocoded point at any zoom, and unverified stops are never plotted.
- [ ] Each card shows real data and has an empty state when there is no trip.
- [ ] Re-evaluate runs a real re-check, and the cards animate to the new values.
- [ ] Clicking a stop or empty map opens the place card, and the card follows the map while panning.
- [ ] Forecast bars respond to hover and the metric dropdown; trip days are outlined and flagged days are pink.
- [ ] Route and Labels chips toggle their layers, and the rail modes work.
- [ ] At 390×844 there is no sideways scroll, and the dock, chips and place card fit inside the map.
- [ ] All attribution stays visible: Esri, OpenStreetMap/OSRM, Open-Meteo and Wikipedia.
