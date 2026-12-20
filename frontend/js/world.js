/* World: a full-screen satellite map dashboard (docs/WORLD_MAP_DESIGN.md). Click a stop or anywhere
   on the map for a photo and summary from Wikipedia and live weather from Open-Meteo. Also exports
   TVData, the small memoised fetch helpers the trip page uses (Wikipedia, Open-Meteo, OSRM). */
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
  TVData.gmaps = (stop, city) => 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(stop.name + (city ? ', ' + city : ''));

  /* ================================================================ World dashboard
     Layout and behaviour follow docs/WORLD_MAP_DESIGN.md. Every number comes from the trip
     (GET /trips/{id}), OSRM, Open-Meteo or Wikipedia; nothing is made up. */

  const NS = 'http://www.w3.org/2000/svg';
  function sv(tag, attrs, ...kids) {
    const n = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs || {})) if (v !== null && v !== undefined) n.setAttribute(k, v);
    kids.flat().forEach(c => c && n.append(c));
    return n;
  }
  const COLORS = ['#b9dc4e', '#f7a9c9', '#8cc4ff', '#ffbf6b', '#cfa8ff'];
  const LIME = '#b9dc4e', FAINT = 'rgba(233,243,201,.16)';
  const CAT_ICON = { landmark: '🏛️', food: '🍲', nature: '🌲', culture: '🎭', shopping: '🛍️', adventure: '⛷️', nightlife: '🌙' };
  const EASE = 'cubic-bezier(.22,1,.36,1)';
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  const narrow = matchMedia('(max-width:820px),(max-aspect-ratio:4/5)');
  const world = $('#world');
  const unit = () => narrow.matches ? Math.min(innerWidth, 520) / 430 : Math.min(innerWidth / 1440, innerHeight / 900);

  const utc = (d, o) => new Date(d + 'T00:00:00Z').toLocaleDateString('en-GB', Object.assign({ timeZone: 'UTC' }, o));
  const fmtShort = d => utc(d, { weekday: 'short', day: 'numeric' });
  const fmtDay = d => utc(d, { weekday: 'short', day: 'numeric', month: 'short' });
  const fmtDM = d => utc(d, { day: 'numeric', month: 'short' });
  function ago(ts) {
    if (!ts) return '';
    const s = Math.max(0, Math.round(Date.now() / 1000 - ts));
    return s < 60 ? 'just now' : s < 3600 ? Math.round(s / 60) + ' min ago' : s < 86400 ? Math.round(s / 3600) + ' h ago' : Math.round(s / 86400) + ' d ago';
  }
  function domain(u) { try { return new URL(u).hostname.replace(/^www\./, ''); } catch (e) { return ''; } }
  const plural = (n, w) => n + ' ' + w + (n === 1 ? '' : 's');

  // -------- motion helpers
  let openedAt = -1e9;
  const after = base => Math.max(0, base - (performance.now() - openedAt)); // delay that lines up with the intro
  function tween(from, to, dur, cb) {
    if (reduce.matches || from === to) { cb(to); return; }
    const t0 = performance.now();
    (function step(now) {
      const t = Math.min(1, Math.max(0, (now - t0) / dur));
      cb(from + (to - from) * (1 - Math.pow(1 - t, 3)));
      if (t < 1) requestAnimationFrame(step);
    })(t0);
  }
  function countTo(node, to, fmt) { const from = node._v || 0; node._v = to; tween(from, to, 800, v => { node.textContent = fmt(v); }); }
  function setText(node, s) { node._v = 0; node.textContent = s; }
  function grow(node, from, delay, dur) {
    if (reduce.matches || !node.animate) return;
    node.animate([{ clipPath: from }, { clipPath: 'inset(0 0 0 0)' }], { duration: dur || 700, delay: after(delay || 0), easing: EASE, fill: 'backwards' });
  }

  // -------- data model built from the trip response
  let M = null;
  function build(data) {
    const p = data && data.plan && data.plan.plan;
    if (!p || !p.days || !p.days.length) return null;
    const hot = new Map();
    (data.plan.changeLog || []).filter(c => c.type !== 'removed' && c.placeId).forEach(c => hot.set(c.placeId, 'Changed in plan v' + data.plan.version + (c.reason ? ': ' + c.reason : '')));
    (data.alerts || []).filter(a => Number(a.severity) >= 2).forEach(a => (a.affectedPlaceIds || []).forEach(id => hot.set(id, (a.simulated ? 'Simulated alert: ' : 'Alert: ') + (a.impact || a.title))));
    const days = p.days.map((d, di) => ({
      date: d.date, theme: d.theme, color: COLORS[di % COLORS.length],
      stops: (d.places || []).map((pl, pi) => {
        const lat = Number(pl.lat), lon = Number(pl.lon);
        return { pl, di, pi, lat, lon, on: pl.verified === true && isFinite(lat) && isFinite(lon), hot: hot.get(pl.id) || '' };
      })
    }));
    return { data, p, days, all: days.flatMap(d => d.stops), city: p.destination.city, country: p.destination.country, dest: p.destination, key: data.tripId || p.destination.city + days[0].date };
  }

  // one walking route per day (OSRM), straight lines when no route is found
  const routeMemo = new Map();
  function dayRoute(day) {
    const pts = day.stops.filter(s => s.on).map(s => [s.lat, s.lon]);
    if (pts.length < 2) return Promise.resolve({ line: pts, legs: [], real: false });
    const k = JSON.stringify(pts);
    if (!routeMemo.has(k)) routeMemo.set(k, TVData.route(pts).then(r => r ? Object.assign({ real: true }, r) : {
      line: pts, real: false, legs: pts.slice(1).map((q, i) => ({ km: km(pts[i][0], pts[i][1], q[0], q[1]), min: null }))
    }));
    return routeMemo.get(k);
  }

  const FC_DAILY = 'temperature_2m_max,temperature_2m_min,precipitation_probability_max,snowfall_sum,wind_gusts_10m_max';
  function fc16(lat, lon) {
    return jget('https://api.open-meteo.com/v1/forecast?latitude=' + Number(lat).toFixed(3) + '&longitude=' + Number(lon).toFixed(3) +
      '&daily=' + FC_DAILY + '&timezone=auto&forecast_days=16').catch(() => null);
  }

  // -------- state
  let map, stopLayer, routeLayer, labelLayer, imagery, tmpPin = null, ready = false, token = 0;
  let dayIdx = 0, stopIdx = -1, dayFocus = false, mode = 'overview', anchor = null, feedKeys = null;
  const layersOn = { route: true, labels: true };
  const markers = new Map();
  const fc = { lat: null, lon: null, name: '', data: null, hl: 0, def: 0, req: 0 };

  function ensureMap() {
    if (ready) return true;
    if (!window.L) { $('#worldSub').textContent = 'Map library failed to load'; return false; }
    ready = true;
    map = L.map('map', { zoomControl: false, minZoom: 2, worldCopyJump: true, zoomSnap: 0.25 }).setView([30, 12], 2.5);
    imagery = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
      maxZoom: 18, attribution: 'Imagery © Esri, Maxar, Earthstar Geographics · Routes: OSRM, © OpenStreetMap contributors · Weather: Open-Meteo · Places: Wikipedia'
    }).addTo(map);
    labelLayer = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}', { maxZoom: 18, opacity: 0.85 }).addTo(map);
    routeLayer = L.layerGroup().addTo(map);
    stopLayer = L.layerGroup().addTo(map);
    map.on('click', onMapClick);
    map.on('move zoom resize', placeCard);
    return true;
  }

  function pads() {
    const u = unit();
    return narrow.matches ? { paddingTopLeft: [30, 70], paddingBottomRight: [30, 110] } : { paddingTopLeft: [560 * u, 150 * u], paddingBottomRight: [400 * u, 340 * u] };
  }
  function flyTo(pts, maxZoom) {
    if (!ready || !pts.length) return;
    if (pts.length === 1) { map.flyTo(pts[0], Math.max(map.getZoom(), maxZoom || 14), { duration: reduce.matches ? 0 : 1.2 }); return; }
    map.flyToBounds(pts, Object.assign({ maxZoom: maxZoom || 14, duration: reduce.matches ? 0 : 1.4 }, pads()));
  }
  function fitTrip() {
    if (!M) return;
    const pts = M.all.filter(s => s.on).map(s => [s.lat, s.lon]);
    if (pts.length) flyTo(pts, 14);
    else if (isFinite(Number(M.dest.lat))) flyTo([[Number(M.dest.lat), Number(M.dest.lon)]], 11);
  }
  function fitDay() { if (M) flyTo(M.days[dayIdx].stops.filter(s => s.on).map(s => [s.lat, s.lon]), 15); }

  // -------- markers and routes
  function renderMap() {
    if (!ready) return;
    stopLayer.clearLayers(); routeLayer.clearLayers(); markers.clear();
    if (!M) return;
    const m = M;
    m.all.filter(s => s.on).forEach(s => {
      const inner = el('div', { class: 'wmk' + (s.hot ? ' hot' : '') },
        el('div', { class: 'stem' }), el('div', { class: 'dot' }),
        el('div', { class: 'mpill' }, el('i', { style: '--c:' + m.days[s.di].color }), (s.di + 1) + '.' + (s.pi + 1) + ' · ' + s.pl.name,
          el('em', {}, ' · ' + (s.pl.indoor ? 'Indoor' : 'Outdoor'))));
      const mk = L.marker([s.lat, s.lon], { icon: L.divIcon({ className: 'wmk-i', html: inner, iconSize: [0, 0] }), title: s.pl.name, riseOnHover: true }).addTo(stopLayer);
      mk.on('click', () => openStop(s, false));
      markers.set(s, inner);
    });
    applyFlags(); styleDays();
    m.days.forEach(d => dayRoute(d).then(r => {
      if (M !== m || r.line.length < 2) return;
      d.poly = L.polyline(r.line, { color: d.color, weight: 4, opacity: .95, dashArray: r.real ? null : '6 9', lineCap: 'round', interactive: false });
      d.poly.addTo(routeLayer);
      styleDays(); drawOn(d.poly, r.real);
    }));
  }
  function drawOn(poly, real) {
    const path = poly._path;
    if (!real || !path || reduce.matches || !path.animate) return;
    const len = path.getTotalLength();
    path.style.strokeDasharray = len;
    const a = path.animate([{ strokeDashoffset: len }, { strokeDashoffset: 0 }], { duration: 900, delay: after(650), easing: EASE, fill: 'backwards' });
    a.onfinish = a.oncancel = () => { path.style.strokeDasharray = ''; };
  }
  function styleDays() {
    if (!M) return;
    M.days.forEach((d, di) => d.poly && d.poly.setStyle({ opacity: !dayFocus || di === dayIdx ? .95 : .3 }));
    markers.forEach((inner, s) => inner.classList.toggle('dim', dayFocus && s.di !== dayIdx));
  }
  function applyFlags() {
    markers.forEach((inner, s) => inner.classList.toggle('flag', !!(M && M.flagDates && M.flagDates.has(M.days[s.di].date))));
  }

  // -------- place card
  function photoBox(pl, wiki) {
    const src = (pl && safeUrl(pl.photoUrl)) || (wiki && wiki.thumb);
    const chip = el('span', { class: 'dchip' }, el('i'), pl ? (pl.indoor ? 'Indoor' : 'Outdoor') + (pl.startTime ? ' · ' + pl.startTime : '') : 'Dropped pin');
    const box = el('div', { class: 'dphoto' }, pl ? (CAT_ICON[pl.category] || '📍') : '📍');
    if (src) box.append(el('img', { src, alt: '', onerror: e => e.target.remove(), onload: placeCard }));
    box.append(chip);
    return box;
  }
  function metaLine(s, lat, lon) {
    if (!s) return lat.toFixed(3) + ', ' + lon.toFixed(3);
    const p = s.pl, cost = Number(p.costUsd) || 0, meta = M.data && M.data.meta;
    const price = p.costUsd == null ? '' : cost ? (window.TVMoney ? TVMoney(meta, cost) : '$' + cost) : 'free';
    return [p.mustSee ? 'must-visit' : '', 'Day ' + (s.di + 1), 'stop ' + (s.pi + 1), p.durationMin ? p.durationMin + ' min' : '', price].filter(Boolean).join(' · ');
  }
  function openStop(s, fly) {
    dayIdx = s.di; stopIdx = s.pi;
    renderDay(); styleDays();
    if (fly) map.flyTo([s.lat, s.lon], Math.max(map.getZoom(), 15), { duration: reduce.matches ? 0 : 1.1 });
    showCard(s.lat, s.lon, s);
  }
  async function showCard(lat, lon, s, nameHint) {
    const my = ++token, box = $('#placeCard'), body = $('#placeBody');
    anchor = L.latLng(lat, lon);
    body.replaceChildren(photoBox(s && s.pl, null), el('div', { class: 'dbody' },
      el('h4', {}, s ? s.pl.name : (nameHint || 'Looking up this place…')),
      el('div', { class: 'dmeta' }, metaLine(s, lat, lon)),
      el('div', { class: 'wloading' }, el('i'))));
    box.classList.add('open'); placeCard();

    const [wiki, now] = await Promise.all([
      s ? TVData.wikiSearch(s.pl.name + ' ' + M.city, lat, lon) : TVData.wikiNear(lat, lon),
      TVData.forecast(lat, lon)
    ]);
    if (my !== token) return;
    const title = s ? s.pl.name : (wiki ? wiki.title : (nameHint || 'This place'));
    if (!s && (wiki || nameHint) && fc.lat === lat && fc.lon === lon) { fc.name = title; $('#wFcSub').textContent = '14 days · ' + title; }
    $('#worldSub').textContent = title;

    const b = el('div', { class: 'dbody' }, el('h4', {}, title), el('div', { class: 'dmeta' }, metaLine(s, lat, lon)));
    const text = wiki ? wiki.extract : s && s.pl.why;
    b.append(el('p', { class: 'dtext' }, text || (s ? 'No Wikipedia article found for this place.' : 'No Wikipedia article found near this point.')));
    if (now && now.current && now.daily) b.append(el('div', { class: 'dstats' },
      el('span', {}, 'Now ', el('b', {}, Math.round(now.current.temperature_2m) + '°C')),
      el('span', {}, 'Wind ', el('b', {}, Math.round(now.current.wind_speed_10m) + ' km/h')),
      el('span', {}, 'Rain today ', el('b', {}, Math.round(now.daily.precipitation_probability_max[0]) + '%'))));
    else b.append(el('div', { class: 'dsrc' }, 'Live weather is unavailable right now.'));
    if (s && s.hot) b.append(el('div', { class: 'dnote' }, s.hot));
    const q = s ? s.pl.name + ', ' + M.city : lat.toFixed(5) + ',' + lon.toFixed(5);
    b.append(el('a', { class: 'wgo', href: 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(q), target: '_blank', rel: 'noopener noreferrer' },
      sv('svg', { viewBox: '0 0 24 24' }, sv('path', { d: 'M12 21s-7-6.2-7-11a7 7 0 0 1 14 0c0 4.8-7 11-7 11z' }), sv('circle', { cx: 12, cy: 10, r: 2.5 })), 'Open in Google Maps'));
    if (s) {
      const v = M.days[s.di].stops.filter(x => x.on), k = v.indexOf(s);
      if (k > 0) {
        const prev = v[k - 1];
        const btn = el('button', { type: 'button', class: 'wgo-line' }, 'Walk from ' + prev.pl.name);
        btn.addEventListener('click', async () => {
          flyTo([[prev.lat, prev.lon], [s.lat, s.lon]], 16);
          const r = await dayRoute(M.days[s.di]), leg = r && r.legs[k - 1];
          if (leg) btn.textContent = (leg.min !== null ? Math.round(leg.min) + ' min · ' : '') + leg.km.toFixed(1) + ' km' + (r.real ? ' on foot' : ' in a straight line');
        });
        b.append(btn);
      }
    }
    const src = el('div', { class: 'dsrc' }, 'Weather: ', link('https://open-meteo.com/', 'Open-Meteo'));
    if (wiki) src.append(' · Text: ', link(wiki.url, 'Wikipedia'));
    if (s && safeUrl(s.pl.photoUrl) && s.pl.photoCredit) src.append(' · Photo: ', safeUrl(s.pl.photoPage) ? link(s.pl.photoPage, s.pl.photoCredit) : s.pl.photoCredit);
    else if (wiki && wiki.thumb) src.append(' · Photo: Wikipedia');
    b.append(src);
    body.replaceChildren(photoBox(s && s.pl, wiki), b);
    placeCard();
  }
  function placeCard() {
    const box = $('#placeCard');
    if (!ready || !anchor || !box.classList.contains('open')) return;
    if (narrow.matches) { box.style.left = box.style.top = ''; return; }
    const u = unit(), p = map.latLngToContainerPoint(anchor), size = map.getSize(), w = box.offsetWidth, h = box.offsetHeight;
    let x = p.x + 36 * u;
    if (x + w > size.x - 90 * u) x = p.x - 36 * u - w;
    x = Math.max(12, Math.min(size.x - w - 12, x));
    const y = Math.max(80 * u, Math.min(size.y - h - 12, p.y - h * 0.62));
    box.style.left = x + 'px'; box.style.top = y + 'px';
  }
  function closeCard() {
    token++; anchor = null;
    $('#placeCard').classList.remove('open');
    if (tmpPin) { map.removeLayer(tmpPin); tmpPin = null; }
  }
  function dropPin(lat, lon) {
    if (tmpPin) map.removeLayer(tmpPin);
    tmpPin = L.marker([lat, lon], { icon: L.divIcon({ className: 'wmk-i', html: el('div', { class: 'wmk tmp' }, el('div', { class: 'dot' })), iconSize: [0, 0] }), interactive: false }).addTo(map);
  }
  function onMapClick(e) {
    if ($('#placeCard').classList.contains('open')) { closeCard(); return; }
    const lat = e.latlng.lat, lon = L.Util.wrapNum(e.latlng.lng, [-180, 180], true);
    dropPin(lat, lon);
    setForecast(lat, lon, lat.toFixed(2) + ', ' + lon.toFixed(2));
    showCard(lat, lon, null);
  }

  // -------- header, overview tiles
  function renderApps() {
    const list = $('#wAppsList'), sub = $('#wAppsSub');
    if (!M || !window.TVApps) { sub.textContent = 'Plan a trip to see apps worth installing.'; list.replaceChildren(); return; }
    const r = TVApps(M.city, M.country, 8);
    sub.textContent = r.general ? 'General travel apps for ' + M.city : 'Worth installing for ' + M.city;
    list.replaceChildren(...r.apps.map(a => el('li', {},
      el('span', { class: 'wav nws' }, a.name.replace(/[^A-Za-zÀ-ÿ0-9]/g, '').slice(0, 2)),
      el('div', { class: 'at' },
        el('b', {}, link('https://play.google.com/store/search?q=' + encodeURIComponent(a.name) + '&c=apps', a.name)),
        el('small', {}, a.what)),
      el('span', { class: 'wchip' }, a.tag))));
  }
  function renderCards() {
    renderApps();
    const has = !!M, busy = has && !!M.data.refreshing;
    $('#wRecheck').hidden = !has;
    $('#wRecheck').classList.toggle('busy', busy);
    $('#wRecheck span').textContent = busy ? 'Checking…' : 'Re-evaluate';
    $('#wTripName').textContent = has ? M.city + ', ' + M.country : 'No trip yet';
    $('#wTripAv').textContent = has ? M.city.replace(/[^A-Za-zÀ-ÿ]/g, '').slice(0, 2) || '··' : '··';
    $('#worldSub').textContent = has ? plural(M.days.length, 'day') + ' · plan v' + M.data.plan.version : 'Click anywhere on the map';
    const live = has && (M.data.alerts || []).some(a => Number(a.severity) >= 2);
    $('#wBellDot').hidden = !live; $('#wRailDot').hidden = !live;
    renderOverview(); renderDay(); renderFeed(); renderMix();
  }
  function tile(id) { const t = $(id); return { t, num: t.querySelector('[data-num]'), chip: t.querySelector('[data-chip]'), svg: t.querySelector('svg') }; }
  const cumulative = a => { let s = 0; return a.map(v => (s += v)); };

  function renderOverview() {
    const S = tile('#tStops'), P = tile('#tSpend');
    if (!M) {
      $('#wOvSub').textContent = 'Plan a trip to see its numbers here.';
      [tile('#tWalk'), S, P, tile('#tSafe')].forEach(x => { setText(x.num, '—'); if (x.chip) x.chip.textContent = ''; x.svg.replaceChildren(); });
      $('#tStops .avgline').hidden = true;
      return;
    }
    $('#wOvSub').textContent = M.city + ' · ' + fmtDM(M.days[0].date) + ' – ' + fmtDM(M.days[M.days.length - 1].date);
    const unv = M.all.filter(s => !s.on).length;
    countTo(S.num, M.all.length, v => String(Math.round(v)));
    S.chip.textContent = unv ? unv + ' unverified' : 'All verified'; S.chip.classList.toggle('warn', !!unv);
    lollipops(S.svg, M.all.map(s => Number(s.pl.durationMin) || 0));
    const costs = M.all.map(s => Number(s.pl.costUsd) || 0), spend = costs.reduce((a, b) => a + b, 0), budget = Number(M.data.meta && M.data.meta.budgetUsd) || 0;
    const meta = M.data.meta || {}, money = v => window.TVMoney ? TVMoney(meta, v) : '$' + Math.round(v);
    countTo(P.num, spend, money);
    P.chip.textContent = budget ? 'of ' + money(budget) : ''; P.chip.classList.toggle('warn', budget > 0 && spend > budget);
    spark(P.svg, cumulative(costs), true, 700);
    renderWalk(); renderSafe();
  }
  function renderWalk() {
    const W = tile('#tWalk');
    if (!M || !M.routes) { setText(W.num, '…'); W.chip.textContent = ''; W.svg.replaceChildren(); return; }
    const legs = M.routes.flatMap(r => r.legs), total = legs.reduce((a, l) => a + l.km, 0);
    countTo(W.num, total, v => v.toFixed(1));
    W.chip.textContent = plural(legs.length, 'leg');
    spark(W.svg, cumulative(legs.map(l => l.km)), false, 550);
  }
  function renderSafe() {
    const G = tile('#tSafe');
    if (!M || M.safe === undefined) { setText(G.num, M ? '…' : '—'); gauge(G.svg, null); return; }
    G.t.title = M.safe === null ? 'The trip dates are beyond the 16-day forecast, so no day can be rated yet' : M.safeNote;
    if (M.safe === null) { setText(G.num, '—'); gauge(G.svg, null); return; }
    countTo(G.num, M.safe, v => Math.round(v) + '%');
    gauge(G.svg, M.safe);
  }

  let gid = 0;
  function spark(svg, vals, dashed, delay) {
    svg.replaceChildren();
    if (!vals.length) return;
    const w = 182, h = Number(svg.getAttribute('viewBox').split(' ')[3]), max = Math.max(...vals) || 1;
    const pts = [[0, h - 2]].concat(vals.map((v, i) => [(i + 1) / vals.length * w, h - 2 - (v / max) * (h - 8)]));
    const d = 'M' + pts.map(p => p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join(' L');
    const id = 'wg' + (++gid);
    svg.append(sv('defs', {}, sv('linearGradient', { id, x1: 0, y1: 0, x2: 0, y2: 1 },
      sv('stop', { offset: 0, 'stop-color': LIME, 'stop-opacity': .42 }), sv('stop', { offset: 1, 'stop-color': LIME, 'stop-opacity': 0 }))));
    if (!dashed) svg.append(sv('path', { d: d + ' L' + w + ' ' + h + ' L0 ' + h + ' Z', fill: 'url(#' + id + ')' }));
    svg.append(sv('path', { d, fill: 'none', stroke: LIME, 'stroke-width': 2, 'vector-effect': 'non-scaling-stroke', 'stroke-linejoin': 'round', 'stroke-dasharray': dashed ? '4 4' : null }));
    grow(svg, 'inset(0 100% 0 0)', delay, 800);
  }
  function lollipops(svg, vals) {
    svg.replaceChildren();
    const avgLine = svg.parentNode.querySelector('.avgline');
    const w = svg.clientWidth || 182, h = svg.clientHeight || 46;
    svg.setAttribute('viewBox', '0 0 ' + w + ' ' + h);
    if (!vals.length) { avgLine.hidden = true; return; }
    const max = Math.max(...vals) || 1, step = w / vals.length, y = v => h - 1 - (v / max) * (h - 8);
    vals.forEach((v, i) => {
      const x = step * (i + .5);
      svg.append(sv('line', { x1: x, x2: x, y1: h, y2: y(v), stroke: 'rgba(243,246,234,.42)', 'stroke-width': 1.2 }),
        sv('circle', { cx: x, cy: y(v), r: Math.min(4, step / 3), fill: LIME }));
    });
    const avg = vals.reduce((a, b) => a + b, 0) / vals.length;
    avgLine.hidden = false;
    avgLine.style.top = (svg.getBoundingClientRect().top - svg.parentNode.getBoundingClientRect().top + y(avg) * (svg.getBoundingClientRect().height / h || 1)) + 'px';
    avgLine.querySelector('span').textContent = 'Avg ' + Math.round(avg) + ' min';
    grow(svg, 'inset(100% 0 0 0)', 650, 700);
  }
  function gauge(svg, pct) {
    svg.replaceChildren();
    const cx = 91, cy = 80, r0 = 58, r1 = 74, ticks = [];
    for (let i = 0; i < 34; i++) {
      const a = Math.PI * (1 - i / 33), c = Math.cos(a), s = Math.sin(a);
      const t = sv('line', { x1: cx + c * r0, y1: cy - s * r0, x2: cx + c * r1, y2: cy - s * r1, stroke: FAINT, 'stroke-width': 3.4, 'stroke-linecap': 'round' });
      svg.append(t); ticks.push(t);
    }
    if (pct === null) return;
    const on = Math.round(pct / 100 * 34);
    setTimeout(() => tween(0, on, 800, v => ticks.forEach((t, i) => t.setAttribute('stroke', i < Math.round(v) ? LIME : FAINT))), after(750));
  }

  // -------- day plan
  function renderDay() {
    const segs = $('#wDaySegs');
    if (!M) {
      $('#wDayKicker').textContent = 'Day plan'; $('#wDayTitle').textContent = 'No trip yet'; $('#wDayNum').textContent = '–';
      $('#wDayInfo').textContent = 'Plan a trip to see each day here.'; $('#wDayStep').textContent = '';
      segs.replaceChildren(); $('#wDayPrev').disabled = $('#wDayNext').disabled = true;
      return;
    }
    dayIdx = Math.min(dayIdx, M.days.length - 1);
    const d = M.days[dayIdx], r = M.routes && M.routes[dayIdx];
    $('#wDayKicker').textContent = 'Day ' + (dayIdx + 1) + ' · ' + fmtDay(d.date);
    $('#wDayTitle').textContent = d.theme || 'Day ' + (dayIdx + 1);
    $('#wDayNum').textContent = String(dayIdx + 1);
    $('#wDayInfo').textContent = plural(d.stops.length, 'stop') + (r && r.legs.length ? ' · ' + r.legs.reduce((a, l) => a + l.km, 0).toFixed(1) + ' km walk' : '');
    $('#wDayStep').textContent = stopIdx >= 0 && stopIdx < d.stops.length ? 'Stop ' + (stopIdx + 1) + ' of ' + d.stops.length : d.stops.length ? 'Pick a stop' : '';
    segs.replaceChildren(...d.stops.map((s, i) => el('button', {
      type: 'button', class: i <= stopIdx ? 'fill' : '', title: s.pl.name + (s.on ? '' : ' (not on the map)'), 'aria-label': 'Stop ' + (i + 1) + ': ' + s.pl.name,
      onclick: () => { stopIdx = i; renderDay(); if (s.on) openStop(s, true); }
    }, el('i'), el('span', {}, String(i + 1)))));
    $('#wDayPrev').disabled = dayIdx === 0; $('#wDayNext').disabled = dayIdx === M.days.length - 1;
  }
  function stepDay(n) {
    if (!M) return;
    const next = Math.max(0, Math.min(M.days.length - 1, dayIdx + n));
    if (next === dayIdx) return;
    dayIdx = next; stopIdx = -1; dayFocus = true;
    closeCard(); renderDay(); styleDays(); fitDay();
  }

  // -------- alerts and headlines
  const DEC = { alert: ['Sent', 'd-sent', 'We told you'], watch: ['Watch', 'd-watch', 'Not yet: waiting to confirm'], repeat: ['Told', 'd-told', 'Already told you'],
    clear: ['Clear', 'd-clear', 'All clear sent'], dropped: ['Drop', 'd-drop', 'Not confirmed'], stale: ['Stale', 'd-stale', 'Data missing'], note: ['Note', 'd-stale', 'Honest note sent'] };
  const CAD = { 'rate(1 day)': 'once a day', 'rate(6 hours)': 'every 6 hours', 'rate(1 hour)': 'every hour' };
  function renderFeed() {
    const list = $('#wFeedList');
    const cad = M && M.data.meta && M.data.meta.cadence;
    $('#wFeedSub').textContent = M ? (cad ? 'Checking ' + (CAD[cad] || cad) + ' · ' : '') + 'why you were or weren\'t alerted' : '';
    if (!M) { feedKeys = null; list.replaceChildren(el('p', { class: 'wempty' }, 'Plan a trip to see weather alerts and local headlines here.')); return; }
    const rows = [];
    const dc = (M.data.checks || []).find(c => Array.isArray(c.decisions));
    ((dc && dc.decisions) || []).forEach(d => {
      const k = DEC[d.decision] || [d.decision, 'd-drop', d.decision];
      rows.push(['dec' + (d.hash || d.kind) + d.decision, el('div', { class: 'frow f-alert f-dec' },
        el('span', { class: 'wav ' + k[1], title: k[2] }, k[0]),
        el('div', { class: 'ft' },
          el('b', {}, d.title || d.kind),
          el('small', { title: (d.factors || []).join(', ') }, (d.confidence !== undefined ? 'Confidence ' + d.confidence + ' · ' : '') + d.reason)))]);
    });
    (M.data.alerts || []).forEach(a => {
      const sev = Math.max(0, Math.min(3, Number(a.severity) || 0));
      rows.push([a.type + a.title + a.date, el('div', { class: 'frow f-alert' },
        el('span', { class: 'wav ' + (a.simulated ? 'sim' : 's' + sev), title: 'Severity ' + sev }, 'S' + sev),
        el('div', { class: 'ft' },
          el('b', {}, safeUrl(a.sourceUrl) ? link(a.sourceUrl, (a.simulated ? 'Simulated · ' : '') + (a.impact || a.title)) : (a.simulated ? 'Simulated · ' : '') + (a.impact || a.title)),
          el('small', {}, [a.sourceName || a.type, a.date].filter(Boolean).join(' · '))))]);
    });
    const c = (M.data.checks || [])[0], news = c && c.steps && c.steps.find(s => s.step === 'news');
    const when = c ? ago(Number(String(c.sk || '').split('#')[1])) : '';
    ((news && news.headlines) || []).forEach(h => rows.push([h.url, el('div', { class: 'frow f-news' },
      el('span', { class: 'wav nws' }, 'N'),
      el('div', { class: 'ft' }, el('b', {}, link(h.url, h.title)), el('small', {}, [domain(h.url), when && 'checked ' + when].filter(Boolean).join(' · '))))]));
    if (!rows.length) { feedKeys = []; list.replaceChildren(el('p', { class: 'wempty' }, 'No alerts, and no recent news that names ' + M.city + '. The next check looks again.')); return; }
    const old = feedKeys ? new Set(feedKeys) : null;
    feedKeys = rows.map(r => r[0]);
    list.replaceChildren(...rows.map(r => r[1]));
    if (old && !reduce.matches) rows.forEach(r => { if (!old.has(r[0])) r[1].animate([{ opacity: 0, transform: 'translateY(-' + 63 * unit() + 'px)' }, { opacity: 1, transform: 'none' }], { duration: 500, easing: EASE }); });
  }

  // -------- stop mix donut
  function renderMix() {
    const svg = $('#wDonut'), lg = $('#wMixLegend');
    svg.replaceChildren();
    if (!M || !M.all.length) { setText($('#wMixN'), '—'); lg.replaceChildren(el('li', { class: 'wempty' }, 'Plan a trip to see what kind of places it has.')); return; }
    const counts = {};
    M.all.forEach(s => { const c = s.pl.category || 'other'; counts[c] = (counts[c] || 0) + 1; });
    const top = Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 3), n = M.all.length, radii = [78, 60, 42], cols = [LIME, '#f7a9c9', '#8cc4ff'];
    countTo($('#wMixN'), n, v => String(Math.round(v)));
    top.forEach(([, k], i) => {
      const r = radii[i], C = 2 * Math.PI * r, track = C * .75, len = track * k / n;
      const base = { cx: 92, cy: 92, r, fill: 'none', 'stroke-width': 12, 'stroke-linecap': 'round', transform: 'rotate(135 92 92)' };
      svg.append(sv('circle', Object.assign({ stroke: 'rgba(233,243,201,.1)', 'stroke-dasharray': track + ' ' + C }, base)));
      const arc = sv('circle', Object.assign({ stroke: cols[i], 'stroke-dasharray': len + ' ' + C }, base));
      svg.append(arc);
      if (!reduce.matches && arc.animate) arc.animate([{ strokeDasharray: '0 ' + C }, { strokeDasharray: len + ' ' + C }], { duration: 800, delay: after(700 + i * 90), easing: EASE, fill: 'backwards' });
    });
    lg.replaceChildren(...top.map(([c, k], i) => el('li', {},
      el('span', {}, el('i', { style: 'background:' + cols[i] }), c.charAt(0).toUpperCase() + c.slice(1)),
      el('b', {}, Math.round(k / n * 100) + '%'))));
  }

  // -------- destination forecast: weather-safe days and marker glow
  function loadDest(m) {
    if (!isFinite(Number(m.dest.lat)) || !isFinite(Number(m.dest.lon))) { m.safe = null; return; }
    fc16(m.dest.lat, m.dest.lon).then(d => {
      if (M !== m) return;
      const dd = d && d.daily;
      if (!dd) { m.safe = null; }
      else {
        const idx = m.days.map(x => dd.time.indexOf(x.date)).filter(i => i >= 0);
        m.flagDates = new Set(idx.filter(i => dayFlags(dd, i).length).map(i => dd.time[i]));
        m.safe = idx.length ? (idx.length - m.flagDates.size) / idx.length * 100 : null;
        m.safeNote = (idx.length - m.flagDates.size) + ' of ' + plural(idx.length, 'trip day') + ' inside the forecast trip no re-plan rule';
      }
      if (!world.hidden) { renderSafe(); applyFlags(); }
    });
  }

  // -------- forecast card
  const METRIC = {
    rain: { k: 'precipitation_probability_max', max: 100, tip: v => Math.round(v) + '% rain', ax: v => v + '%' },
    snow: { k: 'snowfall_sum', tip: v => Number(v).toFixed(1) + ' cm snow', ax: v => String(v) },
    gust: { k: 'wind_gusts_10m_max', tip: v => Math.round(v) + ' km/h gusts', ax: v => String(v) },
    tmax: { k: 'temperature_2m_max', tip: v => Math.round(v) + '° max', ax: v => v + '°' }
  };
  function niceStep(span) { const raw = span / 4, p = Math.pow(10, Math.floor(Math.log10(raw || 1))), f = raw / p; return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p; }
  async function setForecast(lat, lon, name) {
    const my = ++fc.req;
    fc.lat = lat; fc.lon = lon; fc.name = name; fc.hl = null;
    $('#wFcSub').textContent = '14 days · ' + name;
    const d = await fc16(lat, lon);
    if (my !== fc.req) return;
    fc.data = d && d.daily;
    drawFc();
  }
  function drawFc() {
    const bars = $('#wBars'), X = $('#wX'), Y = $('#wY'), tip = $('#wTip');
    const d = fc.data;
    if (!d) {
      bars.replaceChildren(el('p', { class: 'wempty' }, fc.lat === null ? 'Click the map to see 14 days of weather for any place.' : 'The forecast is unavailable right now.'));
      X.replaceChildren(); Y.replaceChildren(); tip.hidden = true; return;
    }
    const m = METRIC[$('#wFcMetric').value] || METRIC.rain, n = Math.min(14, d.time.length);
    const vals = d[m.k].slice(0, n).map(v => (v === null || v === undefined) ? 0 : Number(v));
    let lo = Math.min(0, ...vals), hi = m.max || Math.max(...vals, 0);
    const st = niceStep(Math.max(hi - lo, m.k === 'snowfall_sum' ? 2 : 4));
    hi = m.max || Math.ceil(hi / st) * st || st * 4; lo = Math.floor(lo / st) * st;
    const tickVals = []; for (let i = 4; i >= 0; i--) tickVals.push(+(lo + (hi - lo) * i / 4).toFixed(1));
    Y.replaceChildren(...tickVals.map(t => el('span', {}, m.ax(t))));
    const trip = new Set(M ? M.days.map(x => x.date) : []);
    const firstTrip = d.time.slice(0, n).findIndex(t => trip.has(t));
    fc.def = firstTrip >= 0 ? firstTrip : 0;
    if (fc.hl === null || fc.hl >= n) fc.hl = fc.def;
    fc.n = n; fc.vals = vals; fc.m = m;
    bars.replaceChildren(...vals.map((v, i) => {
      const b = el('div', { class: 'wbar' + (trip.has(d.time[i]) ? ' tday' : '') + (dayFlags(d, i).length ? ' flag' : ''), title: dayFlags(d, i).join(', ') || null });
      b._h = Math.max(0, Math.min(100, (v - lo) / (hi - lo) * 100));
      b.style.height = Math.max(1.5, b._h) + '%';
      b.addEventListener('mouseenter', () => highlight(i));
      b.addEventListener('click', () => { fc.def = i; highlight(i); });
      if (!reduce.matches && b.animate) b.animate([{ transform: 'scaleY(0)' }, { transform: 'scaleY(1)' }], { duration: 600, delay: after(800) + i * 25, easing: EASE, fill: 'backwards' });
      return b;
    }));
    X.replaceChildren(...vals.map((v, i) => el('span', {}, i % 2 ? '' : fmtShort(d.time[i]))));
    highlight(fc.hl);
  }
  function highlight(i) {
    const d = fc.data; if (!d) return;
    fc.hl = i;
    const bars = [...$('#wBars').children];
    bars.forEach((b, j) => b.classList.toggle('on', j === i));
    const b = bars[i], tip = $('#wTip');
    if (!b) { tip.hidden = true; return; }
    tip.hidden = false;
    tip.textContent = fmtShort(d.time[i]) + ' · ' + fc.m.tip(fc.vals[i]) + ' · ' + Math.round(d.temperature_2m_max[i]) + '°/' + Math.round(d.temperature_2m_min[i]) + '°';
    tip.style.left = ((i + .5) / fc.n * 100) + '%';
    tip.style.bottom = b._h + '%';
    tip.style.transform = 'translate(' + (i < 3 ? -12 : i > fc.n - 4 ? -88 : -50) + '%,-12px)';
  }

  // -------- rail modes and layer chips
  function movePill(cls, row) {
    const p = $('#wRail .' + cls);
    if (!row || !p) return;
    p.style.transform = narrow.matches ? 'translateX(' + (row.offsetLeft - 5) + 'px)' : 'translateY(' + row.offsetTop + 'px)';
  }
  function setMode(m) {
    mode = m; world.dataset.mode = m;
    const rows = [...document.querySelectorAll('#wRail .wrow')], row = rows.find(r => r.dataset.mode === m);
    rows.forEach(r => { r.classList.toggle('on', r === row); r.setAttribute('aria-pressed', String(r === row)); });
    movePill('act', row);
    world.classList.toggle('wx-on', m === 'weather');
    $('#wFc').classList.toggle('hl', m === 'weather');
  }
  function applyMode(m) {
    setMode(m);
    if (m === 'overview') { dayFocus = false; styleDays(); closeCard(); fitTrip(); }
    else if (m === 'stops' && M) {
      dayFocus = true; styleDays(); fitDay();
      const s = M.days[dayIdx].stops.find(x => x.on);
      if (s) openStop(s, false);
    }
    else if (m === 'weather' && M) setForecast(Number(M.dest.lat), Number(M.dest.lon), M.city);
    else if (m === 'alerts' || m === 'news') $('#wFeedList').scrollTop = 0;
    else if (m === 'explore') closeCard();
  }

  // -------- opening animation
  function intro() {
    openedAt = performance.now();
    world.classList.remove('intro');
    if (reduce.matches || !world.animate) return;
    const u = unit();
    const run = (node, delay, dur, from) => node && node.animate(
      [{ opacity: 0, translate: from }, { opacity: 1, translate: '0 0' }],
      { duration: dur, delay, easing: EASE, fill: 'backwards' });
    const rise = '0 ' + 14 * u + 'px', side = 14 * u + 'px 0';
    $('#map').animate([{ opacity: 0, transform: 'scale(1.03)' }, { opacity: 1, transform: 'none' }], { duration: 700, easing: EASE });
    run($('.wbrand'), 120, 450, rise); run($('.wuser'), 120, 450, rise);
    run($('#wOv'), 120, 450, rise);
    run($('#wRail'), 150, 450, narrow.matches ? rise : side);
    run($('#wDay'), 230, 450, rise); run($('#wMix'), 250, 450, rise); run($('#wFeed'), 270, 450, rise); run($('#wFc'), 290, 450, rise);
    run($('#wChips'), 650, 420, narrow.matches ? rise : side);
    let i = 0;
    markers.forEach(inner => run(inner, 350 + 40 * Math.min(i++, 15), 380, '0 ' + 8 * u + 'px'));
  }

  // -------- public API
  // data: the GET /trips/{id} response, or null
  function setTrip(data) {
    const prevKey = M && M.key;
    M = build(data);
    if (!M) {
      dayIdx = 0; stopIdx = -1; feedKeys = null;
      if (ready) { stopLayer.clearLayers(); routeLayer.clearLayers(); markers.clear(); }
      if (!world.hidden) renderCards();
      return;
    }
    const fresh = M.key !== prevKey;
    if (fresh) { dayIdx = 0; stopIdx = -1; dayFocus = false; feedKeys = null; fc.lat = null; }
    const m = M;
    Promise.all(m.days.map(dayRoute)).then(rs => { if (M !== m) return; m.routes = rs; if (!world.hidden) { renderWalk(); renderDay(); } });
    loadDest(m);
    if (fc.lat === null && isFinite(Number(m.dest.lat))) setForecast(Number(m.dest.lat), Number(m.dest.lon), m.city);
    if (world.hidden) return;
    renderCards(); renderMap();
    if (fresh) fitTrip();
  }

  function open() {
    world.classList.add('intro');
    world.hidden = false; document.body.classList.add('world-open');
    if (!ensureMap()) { world.classList.remove('intro'); return; }
    openedAt = performance.now();
    map.invalidateSize();
    renderCards(); renderMap();
    if (fc.data) drawFc(); else if (fc.lat === null) drawFc();
    setMode(mode);
    if (M) fitTrip();
    intro();
    requestAnimationFrame(() => { setMode(mode); placeCard(); });
  }
  function close() {
    world.hidden = true; document.body.classList.remove('world-open');
    if (ready) closeCard();
  }

  document.addEventListener('click', e => { if (e.target.closest('[data-open-world]')) open(); });
  $('#worldClose').addEventListener('click', close);
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape' || world.hidden) return;
    if ($('#placeCard').classList.contains('open')) closeCard(); else close();
  });
  $('#worldSearch').addEventListener('submit', async ev => {
    ev.preventDefault();
    const q = $('#worldQuery').value.trim();
    if (!q || !ensureMap()) return;
    $('#worldSub').textContent = 'Searching…';
    const r = await TVData.geocode(q);
    if (!r) { $('#worldSub').textContent = 'No place found for “' + q + '”'; return; }
    map.flyTo([r.lat, r.lon], 11, { duration: reduce.matches ? 0 : 1.6 });
    dropPin(r.lat, r.lon);
    setForecast(r.lat, r.lon, r.name);
    showCard(r.lat, r.lon, null, r.name);
  });
  $('#wRail').addEventListener('click', e => { const r = e.target.closest('.wrow'); if (r) applyMode(r.dataset.mode); });
  $('#wRail').addEventListener('mouseover', e => { const r = e.target.closest('.wrow'); if (r) movePill('hi', r); });
  $('#wBell').addEventListener('click', () => applyMode('alerts'));
  $('#wChips').addEventListener('click', e => {
    const c = e.target.closest('.lchip'); if (!c || !ready) return;
    const k = c.dataset.layer, on = layersOn[k] = !layersOn[k];
    c.classList.toggle('on', on); c.setAttribute('aria-pressed', String(on));
    const layer = k === 'route' ? routeLayer : labelLayer;
    if (on) map.addLayer(layer); else map.removeLayer(layer);
  });
  $('#wDayPrev').addEventListener('click', () => stepDay(-1));
  $('#wDayNext').addEventListener('click', () => stepDay(1));
  $('#wRecheck').addEventListener('click', () => {
    const b = document.getElementById('recheckBtn');
    if (!b || b.disabled) return;
    $('#wRecheck').classList.add('busy'); $('#wRecheck span').textContent = 'Checking…';
    b.click();
  });
  $('#wFeedAll').addEventListener('click', () => {
    close();
    const h = document.getElementById('history');
    if (h) h.scrollIntoView({ behavior: reduce.matches ? 'auto' : 'smooth', block: 'start' });
  });
  $('#wFcMetric').addEventListener('change', drawFc);
  $('#wBars').addEventListener('mouseleave', () => highlight(fc.def));
  const relayout = () => { if (world.hidden) return; setMode(mode); placeCard(); if (M) { renderOverview(); } };
  addEventListener('resize', () => { clearTimeout(relayout.t); relayout.t = setTimeout(relayout, 150); });

  window.TVWorld = { open, close, setTrip, ensureMap };
})();
