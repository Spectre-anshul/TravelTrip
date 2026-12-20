/* World dashboard: a full-screen satellite map. Click anywhere (or a trip stop) to load a photo
   and summary from Wikipedia and a live forecast from Open-Meteo. Also exports TVData, the
   small fetch helpers the trip page uses (Wikipedia, Open-Meteo, OSRM), all memoised. */
(function () {
  const $ = s => document.querySelector(s);
  const memo = new Map();

  // Small DOM builder. Text is always inserted as text nodes, never parsed as HTML.
  function el(tag, attrs, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') n.className = v;
      else if (k === 'text') n.textContent = v;
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else n.setAttribute(k, v === true ? '' : v);
    }
    for (const c of kids.flat(Infinity)) if (c !== null && c !== undefined && c !== false) n.append(c instanceof Node ? c : document.createTextNode(String(c)));
    return n;
  }
  const safeUrl = u => /^https?:\/\//i.test(u || '') ? u : null;
  function link(href, text) {
    return safeUrl(href) ? el('a', { href, target: '_blank', rel: 'noopener noreferrer' }, text || href) : el('span', {}, text || '');
  }

  function jget(url) {
    if (memo.has(url)) return memo.get(url);
    const p = fetch(url).then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); });
    memo.set(url, p); p.catch(() => memo.delete(url));
    return p;
  }

  const WIKI = 'https://en.wikipedia.org/w/api.php?action=query&format=json&origin=*&prop=pageimages%7Cextracts%7Cinfo%7Ccoordinates&inprop=url&piprop=thumbnail&pithumbsize=640&exintro=1&explaintext=1&exsentences=3';

  function pages(d) {
    const ps = d && d.query && Object.values(d.query.pages || {});
    return (ps || []).sort((a, b) => (a.index || 0) - (b.index || 0)).filter(p => p.extract).map(p => ({
      title: p.title, thumb: p.thumbnail && p.thumbnail.source, extract: p.extract, url: p.fullurl,
      lat: p.coordinates && p.coordinates[0] && p.coordinates[0].lat, lon: p.coordinates && p.coordinates[0] && p.coordinates[0].lon
    }));
  }
  function km(aLat, aLon, bLat, bLon) {
    const R = 6371, r = Math.PI / 180, dLat = (bLat - aLat) * r, dLon = (bLon - aLon) * r;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(aLat * r) * Math.cos(bLat * r) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  }

  const TVData = {
    jget, km,
    // Search by name. With a known point, only accept an article whose coordinates are within 10 km,
    // so a place never gets the photo of a namesake somewhere else.
    async wikiSearch(query, lat, lon) {
      try {
        const list = pages(await jget(WIKI + '&generator=search&gsrnamespace=0&gsrlimit=3&gsrsearch=' + encodeURIComponent(query)));
        if (!isFinite(lat) || !isFinite(lon)) return list[0] || null;
        return list.find(p => isFinite(p.lat) && km(lat, lon, p.lat, p.lon) <= 10) || null;
      } catch (e) { return null; }
    },
    async wikiNear(lat, lon) {
      try {
        const list = pages(await jget(WIKI + '&generator=geosearch&ggsradius=10000&ggslimit=8&ggscoord=' + lat.toFixed(5) + '%7C' + lon.toFixed(5)));
        return list.slice(0, 3).find(p => p.thumb) || list[0] || null;
      } catch (e) { return null; }
    },
    async forecast(lat, lon) {
      const u = 'https://api.open-meteo.com/v1/forecast?latitude=' + lat.toFixed(4) + '&longitude=' + lon.toFixed(4) +
        '&current=temperature_2m,wind_speed_10m,precipitation&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max,snowfall_sum,wind_gusts_10m_max&timezone=auto&forecast_days=7';
      try { return await jget(u); } catch (e) { return null; }
    },
    // Daily forecast for exact dates; Open-Meteo rejects dates beyond its 16-day horizon.
    async forecastRange(lat, lon, start, end) {
      const u = 'https://api.open-meteo.com/v1/forecast?latitude=' + Number(lat).toFixed(4) + '&longitude=' + Number(lon).toFixed(4) +
        '&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,snowfall_sum,wind_gusts_10m_max&timezone=auto&start_date=' + start + '&end_date=' + end;
      try { return { url: u, data: await jget(u) }; } catch (e) { return { url: u, data: null }; }
    },
    // One OSRM request per day: the route geometry plus time and distance for each leg.
    async route(points) {
      const base = (window.TRAVELTRIP || {}).ROUTER_URL;
      if (!base || points.length < 2) return null;
      const u = base + points.map(p => Number(p[1]).toFixed(6) + ',' + Number(p[0]).toFixed(6)).join(';') + '?overview=full&geometries=geojson';
      try {
        const d = await jget(u);
        const r = d.code === 'Ok' && d.routes && d.routes[0];
        return r ? { line: r.geometry.coordinates.map(c => [c[1], c[0]]), legs: r.legs.map(l => ({ min: l.duration / 60, km: l.distance / 1000 })) } : null;
      } catch (e) { return null; }
    },
    async geocode(q) {
      try {
        const d = await jget('https://geocoding-api.open-meteo.com/v1/search?count=1&language=en&name=' + encodeURIComponent(q));
        const r = d.results && d.results[0];
        return r ? { lat: r.latitude, lon: r.longitude, name: [r.name, r.admin1, r.country].filter(Boolean).join(', ') } : null;
      } catch (e) { return null; }
    }
  };
  window.TVData = TVData; window.tvEl = el; window.tvLink = link;

  // same thresholds as the backend rules (src/worker/weather.py)
  function dayFlags(d, i) {
    const f = [];
    if (d.precipitation_probability_max[i] >= 70) f.push('rain ' + Math.round(d.precipitation_probability_max[i]) + '%');
    if (d.snowfall_sum[i] > 5) f.push('snow ' + Math.round(d.snowfall_sum[i]) + ' cm');
    if (d.temperature_2m_min[i] < -10) f.push('low ' + Math.round(d.temperature_2m_min[i]) + ' °C');
    if (d.wind_gusts_10m_max[i] >= 50) f.push('gusts ' + Math.round(d.wind_gusts_10m_max[i]) + ' km/h');
    return f;
  }
  TVData.dayFlags = dayFlags;

  let map, tripLayer, clickMarker, trip = null, pts = [], ready = false, token = 0;

  function ensureMap() {
    if (ready) return;
    if (!window.L) { $('#worldSub').textContent = 'Map library failed to load'; return; }
    ready = true;
    map = L.map('map', { zoomControl: false, minZoom: 2, worldCopyJump: true, zoomSnap: 0.25 }).setView([24, 12], 2.5);
    L.control.zoom({ position: 'bottomleft' }).addTo(map);
    L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
      maxZoom: 18, attribution: 'Imagery © Esri, Maxar, Earthstar Geographics'
    }).addTo(map);
    L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}', { maxZoom: 18, opacity: 0.85 }).addTo(map);
    tripLayer = L.layerGroup().addTo(map);
    map.on('click', e => showPlace(e.latlng.lat, L.Util.wrapNum(e.latlng.lng, [-180, 180], true), null, true));
    $('#worldSearch').addEventListener('submit', async ev => {
      ev.preventDefault();
      const q = $('#worldQuery').value.trim(); if (!q) return;
      $('#worldSub').textContent = 'Searching…';
      const r = await TVData.geocode(q);
      if (!r) { $('#worldSub').textContent = 'No place found for “' + q + '”'; return; }
      map.flyTo([r.lat, r.lon], 11, { duration: 1.6 });
      showPlace(r.lat, r.lon, null, false, r.name);
    });
  }

  function pin(n, cls) { return L.divIcon({ className: '', html: '<div class="pin ' + (cls || '') + '"><b>' + n + '</b></div>', iconSize: [30, 30], iconAnchor: [15, 30] }); }

  // data: the GET /trips/{id} response
  function setTrip(data) {
    trip = data; pts = [];
    const body = $('#tripPanelBody'); body.replaceChildren();
    if (ready) tripLayer.clearLayers();
    const p = data && data.plan && data.plan.plan;
    if (!p) { body.append(el('p', { class: 'muted' }, 'Generate a trip to see its stops here. You can still click anywhere on the map.')); return; }
    const log = data.plan.changeLog || [];
    const changed = new Set(log.filter(c => c.type !== 'removed').map(c => c.placeId));
    body.append(el('p', { class: 'sub' }, p.destination.city + ', ' + p.destination.country + ' · plan v' + data.plan.version));
    (data.alerts || []).filter(a => Number(a.severity) >= 2).slice(0, 2).forEach(a => body.append(el('div', { class: 'alertmini' },
      el('b', {}, a.simulated ? 'Simulated: ' : '', a.impact || a.title),
      safeUrl(a.sourceUrl) ? el('div', {}, link(a.sourceUrl, a.sourceName || 'source')) : null
    )));
    p.days.forEach((day, di) => {
      body.append(el('div', { class: 'daylabel' }, 'Day ' + (di + 1) + ' · ' + day.date));
      day.places.forEach((pl, pi) => {
        const lat = Number(pl.lat), lon = Number(pl.lon);
        const onMap = pl.verified === true && isFinite(lat) && isFinite(lon);
        const moved = changed.has(pl.id), label = (di + 1) + '.' + (pi + 1);
        if (onMap) pts.push([lat, lon]);
        body.append(el('div', { class: 'stop' + (onMap ? '' : ' off'), onclick: onMap ? () => focusStop(lat, lon, pl) : null },
          el('span', { class: 'n' + (moved ? ' moved' : '') }, String(pi + 1)),
          el('div', {}, pl.name, el('small', {}, (pl.indoor ? 'Indoor' : 'Outdoor') + (pl.startTime ? ' · ' + pl.startTime : '') + (moved ? ' · changed' : '') + (onMap ? '' : ' · not on map')))
        ));
        if (ready && onMap) L.marker([lat, lon], { icon: pin(label, moved ? 'moved' : ''), title: pl.name }).addTo(tripLayer).on('click', () => showPlace(lat, lon, pl, false));
      });
    });
  }

  function focusStop(lat, lon, pl) { if (!ready) return; map.flyTo([lat, lon], 15, { duration: 1.4 }); showPlace(lat, lon, pl, false); }

  async function showPlace(lat, lon, stop, isClick, nameHint) {
    const my = ++token, card = $('#placeCard'), body = $('#placeBody');
    card.hidden = false; body.replaceChildren(
      el('h3', {}, stop ? stop.name : (nameHint || 'Loading…')),
      el('p', { class: 'sub' }, lat.toFixed(3) + ', ' + lon.toFixed(3)),
      el('div', { class: 'loading-line' }, el('i'))
    );
    $('#worldSub').textContent = stop ? stop.name : 'Looking up this place…';
    if (clickMarker) { map.removeLayer(clickMarker); clickMarker = null; }
    if (isClick || nameHint) clickMarker = L.marker([lat, lon], { icon: pin('·', 'click') }).addTo(map);

    const city = trip && trip.plan && trip.plan.plan ? trip.plan.plan.destination.city : '';
    const [wiki, fc] = await Promise.all([
      stop ? TVData.wikiSearch(stop.name + ' ' + city, lat, lon) : TVData.wikiNear(lat, lon),
      TVData.forecast(lat, lon)
    ]);
    if (my !== token) return; // a newer click replaced this one

    const title = stop ? stop.name : (wiki ? wiki.title : (nameHint || 'This place'));
    $('#worldSub').textContent = title;
    body.replaceChildren();
    const photo = stop && safeUrl(stop.photoUrl) ? stop.photoUrl : wiki && wiki.thumb;
    if (photo) body.append(el('div', { class: 'pc-photo' }, el('img', { src: photo, alt: title })));
    body.append(el('h3', {}, title), el('p', { class: 'sub' }, lat.toFixed(3) + ', ' + lon.toFixed(3)));

    if (stop) {
      if (stop.why) body.append(el('p', {}, stop.why));
      if (stop.winterNote) body.append(el('p', { class: 'sub' }, 'Winter: ' + stop.winterNote));
      if (stop.localTip) body.append(el('p', { class: 'sub' }, 'Tip: ' + stop.localTip));
      body.append(el('p', {}, el('a', { class: 'gmaps', href: gmaps(stop, lat, lon), target: '_blank', rel: 'noopener noreferrer' }, 'Open in Google Maps ↗')));
    }
    if (wiki) body.append(el('p', {}, wiki.extract.length > 360 ? wiki.extract.slice(0, 357).replace(/\s+\S*$/, '') + '…' : wiki.extract));
    else body.append(el('p', { class: 'sub' }, stop ? 'No Wikipedia article found for this place.' : 'No Wikipedia article found near this point.'));

    if (fc && fc.current && fc.daily) {
      const d = fc.daily;
      body.append(el('div', { class: 'stats' },
        stat('Now', Math.round(fc.current.temperature_2m) + '°C'),
        stat('Wind', Math.round(fc.current.wind_speed_10m) + ' km/h'),
        stat('Rain today', Math.round(d.precipitation_probability_max[0]) + '%')
      ));
      const max = Math.max(...d.temperature_2m_max, 1), min = Math.min(...d.temperature_2m_min, 0), span = Math.max(8, max - min);
      const bars = el('div', { class: 'forecast' }), flags = [];
      d.time.forEach((t, i) => {
        const h = 18 + ((d.temperature_2m_max[i] - min) / span) * 56;
        const wet = d.precipitation_probability_max[i] >= 70;
        bars.append(el('div', { class: 'fc', title: t + ': ' + Math.round(d.temperature_2m_min[i]) + ' to ' + Math.round(d.temperature_2m_max[i]) + ' °C, rain ' + Math.round(d.precipitation_probability_max[i]) + '%' },
          el('small', {}, Math.round(d.temperature_2m_max[i]) + '°'),
          el('i', { class: wet ? 'wet' : '', style: 'height:' + h + 'px' }),
          el('small', {}, new Date(t + 'T00:00:00Z').toLocaleDateString('en', { weekday: 'short', timeZone: 'UTC' }))
        ));
        const f = dayFlags(d, i); if (f.length) flags.push(t.slice(5) + ': ' + f.join(', '));
      });
      body.append(el('p', { class: 'sub' }, '7-day forecast (blue = rain 70% or more)'), bars);
      if (flags.length) body.append(el('div', { class: 'flagrow' }, 'Travel flags: ' + flags.join(' · ')));
    } else body.append(el('p', { class: 'sub' }, 'Live weather is unavailable right now.'));

    const src = el('div', { class: 'srcline' }, 'Weather: ', link('https://open-meteo.com/', 'Open-Meteo'));
    if (wiki) src.append(' · Text', photo === (wiki && wiki.thumb) ? ' and photo' : '', ': ', link(wiki.url, 'Wikipedia'));
    if (stop && photo === stop.photoUrl && stop.photoCredit) src.append(' · Photo: ', safeUrl(stop.photoPage) ? link(stop.photoPage, stop.photoCredit) : stop.photoCredit);
    body.append(src);
  }
  function stat(k, v) { return el('div', { class: 'stat' }, el('small', {}, k), el('b', {}, v)); }
  function gmaps(stop, lat, lon) {
    const city = trip && trip.plan && trip.plan.plan ? trip.plan.plan.destination.city : '';
    return 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(stop ? stop.name + ', ' + city : lat + ',' + lon);
  }
  TVData.gmaps = (stop, city) => 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(stop.name + (city ? ', ' + city : ''));

  function open() {
    $('#world').hidden = false; document.body.classList.add('world-open');
    ensureMap(); if (!ready) return;
    if (trip && trip.plan) setTrip(trip);
    setTimeout(() => {
      map.invalidateSize();
      if (pts.length) map.flyToBounds(pts, { padding: [90, 90], maxZoom: 13, duration: 1.8 });
    }, 60);
  }
  function close() { $('#world').hidden = true; document.body.classList.remove('world-open'); }

  document.addEventListener('click', e => { if (e.target.closest('[data-open-world]')) open(); });
  $('#worldClose').addEventListener('click', close);
  $('#placeClose').addEventListener('click', () => { $('#placeCard').hidden = true; token++; if (clickMarker) { map.removeLayer(clickMarker); clickMarker = null; } });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('#world').hidden) close(); });

  window.TVWorld = { open, close, setTrip, ensureMap };
})();
