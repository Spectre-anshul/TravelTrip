# TravelView web

Plain HTML/CSS/JS, no build step. Leaflet is bundled in `vendor/`.

## Run locally
    python -m http.server 8000      # then open http://localhost:8000
Add `?demo=1` to try the whole UI with sample data (clearly labelled, no API calls to your backend).

## Point it at your backend
Edit `js/config.js` and set `API_URL` to the `ApiUrl` output of `sam deploy` (no trailing slash).

## Deploy on AWS Amplify Hosting
1. Zip the *contents* of this folder (so `index.html` is at the top of the zip).
2. Amplify console, Create new app, Deploy without Git, drag the zip in.
3. Open the URL it gives you. The API already allows any origin (CORS `*`).

## Optional hero video
Drop a licensed looping clip at `media/hero.mp4` and set `HERO_VIDEO: "media/hero.mp4"` in `js/config.js`.
Without it the hero is a procedural animated winter scene (canvas, no assets).

## Credits (also in the page footer)
Leaflet (BSD-2), Esri World Imagery tiles, Open-Meteo (CC BY 4.0), GDELT, Wikipedia/Wikimedia Commons (CC BY-SA),
Inter and Instrument Serif fonts (SIL OFL). Layout and visuals are original; they were inspired by general
travel-landing and dashboard styles and no template code or assets were copied.
