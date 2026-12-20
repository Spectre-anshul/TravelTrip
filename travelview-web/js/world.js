/* World dashboard: a full-screen map. Click anywhere (or a trip stop) to load
   a photo and summary from Wikipedia and a live forecast from Open-Meteo. */
(function () {
  const $ = s => document.querySelector(s);
  const memo = new Map();

  function el(tag, attrs, kids) {
    const n = document.createElement(tag);
    for (const k in (attrs || {})) {
      if (k === 'class') n.className = attrs[k];
      else if (k === 'text') n.textContent = attrs[k];
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), attrs[k]);
      else if (attrs[k] !== false && attrs[k] != null) n.setAttribute(k, attrs[k]);
    }
    for (const c of [].concat(kids || [])) if (c != null) n.append(c.nodeType ? c : document.createTextNode(c));
    return n;
  }

  async function jget(url) {
    if (memo.has(url)) return memo.get(url);
    const p = fetch(url).then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); });
    memo.set(url, p); p.catch(() => memo.delete(url));
    return p;
  }

  const WIKI = 'https://en.wikipedia.org/w/api.php?action=query&format=json&origin=*&prop=pageimages%7Cextracts%7Cinfo&inprop=url&piprop=thumbnail&pithumbsize=640&exintro=1&explaintext=1&exsentences=3';

  function pickPage(d, preferThumb) {
    const pages = d && d.query && Object.values(d.query.pages || {});
    if (!pages || !pages.length) return null;
    pages.sort((a, b) => (a.index || 0) - (b.index || 0));
    let p = pages[0];
    if (preferThumb) { const withImg = pages.slice(0, 3).find(x => x.thumbnail && x.extract); if (withImg) p = withImg; }
    return p && p.extract ? { title: p.title, thumb: p.thumbnail && p.thumbnail.source, extract: p.extract, url: p.fullurl } : null;
  }

  const TVData = {
    async wikiSearch(query) {
      try { return pickPage(await jget(WIKI + '&generator=search&gsrnamespace=0&gsrlimit=1&gsrsearch=' + encodeURIComponent(query)), false); }
      catch (e) { return null; }
    },
    async wikiNear(lat, lon) {
      try { return pickPage(await jget(WIKI + '&generator=geosearch&ggsradius=10000&ggslimit=8&ggscoord=' + lat.toFixed(5) + '%7C' + lon.toFixed(5)), true); }
      catch (e) { return null; }
    },
    async forecast(lat, lon) {
      const u = 'https://api.open-meteo.com/v1/forecast?latitude=' + lat.toFixed(4) + '&longitude=' + lon.toFixed(4) +
        '&current=temperature_2m,wind_speed_10m,precipitation&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max,snowfall_sum,wind_gusts_10m_max&timezone=auto&forecast_days=7';
      try { return await jget(u); } catch (e) { return null; }
    },
    async geocode(q) {
      try {
        const d = await jget('https://geocoding-api.open-meteo.com/v1/search?count=1&language=en&name=' + encodeURIComponent(q));
        const r = d.results && d.results[0];
        return r ? { lat: r.latitude, lon: r.longitude, name: [r.name, r.admin1, r.country].filter(Boolean).join(', ') } : null;
      } catch (e) { return null; }
    }
  };
  window.TVData = TVData; window.tvEl = el;

  // same thresholds as the backend rules
  function dayFlags(d, i) {
    const f = [];
    if (d.precipitation_probability_max[i] >= 70) f.push('rain ' + Math.round(d.precipitation_probability_max[i]) + '%');
    if (d.snowfall_sum[i] >= 5) f.push('snow ' + Math.round(d.snowfall_sum[i]) + ' cm');
    if (d.temperature_2m_min[i] < -10) f.push('low ' + Math.round(d.temperature_2m_min[i]) + ' °C');
    if (d.wind_gusts_10m_max[i] >= 50) f.push('gusts ' + Math.round(d.wind_gusts_10m_max[i]) + ' km/h');
    return f;
  }

  let map, tripLayer, clickMarker, trip = null, ready = false, token = 0;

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
    map.on('click', e => showPlace(e.latlng.lat, e.latlng.lng % 360 > 180 ? e.latlng.lng - 360 : e.latlng.lng, null, true));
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

  function setTrip(data) {
    trip = data;
    const body = $('#tripPanelBody'); body.replaceChildren();
    if (ready) tripLayer.clearLayers();
    const p = data && data.plan && data.plan.plan;
    if (!p) { body.append(el('p', { class: 'muted', text: 'Generate a trip to see its stops here. You can still click anywhere on the map.' })); return; }
    body.append(el('p', { class: 'sub', text: p.destination.city + ', ' + p.destination.country + ' · plan v' + data.plan.version }));
    const alerts = (data.alerts || []).slice(0, 2);
    alerts.forEach(a => body.append(el('div', { class: 'alertmini' }, [
      el('b', { text: a.title }),
      a.url ? el('div', {}, [el('a', { href: a.url, target: '_blank', rel: 'noopener', text: 'source' })]) : null
    ])));
    const pts = [];
    p.days.forEach((day, di) => {
      body.append(el('div', { class: 'daylabel', text: 'Day ' + (di + 1) + ' · ' + day.date }));
      day.places.forEach((pl, pi) => {
        const lat = Number(pl.lat), lon = Number(pl.lon); if (!isFinite(lat) || !isFinite(lon)) return;
        const moved = !!pl.movedFrom, label = di + 1 + '.' + (pi + 1);
        pts.push([lat, lon]);
        body.append(el('div', { class: 'stop', onclick: () => focusStop(lat, lon, pl) }, [
          el('span', { class: 'n' + (moved ? ' moved' : ''), text: String(pi + 1) }),
          el('div', {}, [pl.name, el('small', { text: (pl.indoor ? 'Indoor' : 'Outdoor') + (pl.startTime ? ' · ' + pl.startTime : '') + (moved ? ' · moved' : '') })])
        ]));
        if (ready) L.marker([lat, lon], { icon: pin(label, moved ? 'moved' : '') }).addTo(tripLayer).on('click', () => showPlace(lat, lon, pl, false));
      });
    });
    trip._pts = pts;
  }

  function focusStop(lat, lon, pl) { if (!ready) return; map.flyTo([lat, lon], 14, { duration: 1.4 }); showPlace(lat, lon, pl, false); }

  async function showPlace(lat, lon, stop, isClick, nameHint) {
    const my = ++token, card = $('#placeCard'), body = $('#placeBody');
    card.hidden = false; body.replaceChildren(
      el('h3', { text: stop ? stop.name : (nameHint || 'Loading…') }),
      el('p', { class: 'sub', text: lat.toFixed(3) + ', ' + lon.toFixed(3) }),
      el('div', { class: 'loading-line' }, [el('i')])
    );
    $('#worldSub').textContent = stop ? stop.name : 'Looking up this place…';
    if (clickMarker) { map.removeLayer(clickMarker); clickMarker = null; }
    if (isClick || nameHint) clickMarker = L.marker([lat, lon], { icon: pin('·', 'click') }).addTo(map);

    const city = trip && trip.plan && trip.plan.plan ? trip.plan.plan.destination.city : '';
    const [wiki, fc] = await Promise.all([
      stop ? TVData.wikiSearch(stop.name + ' ' + city).then(w => w || TVData.wikiNear(lat, lon)) : TVData.wikiNear(lat, lon),
      TVData.forecast(lat, lon)
    ]);
    if (my !== token) return; // a newer click replaced this one

    const title = stop ? stop.name : (wiki ? wiki.title : (nameHint || 'This place'));
    $('#worldSub').textContent = title;
    body.replaceChildren();
    if (wiki && wiki.thumb) body.append(el('div', { class: 'pc-photo' }, [el('img', { src: wiki.thumb, alt: title })]));
    body.append(el('h3', { text: title }), el('p', { class: 'sub', text: lat.toFixed(3) + ', ' + lon.toFixed(3) + (wiki && !stop && wiki.title !== title ? '' : '') }));

    if (stop) {
      if (stop.why) body.append(el('p', { text: stop.why }));
      const extra = [];
      if (stop.localTip) extra.push('Tip: ' + stop.localTip);
      if (stop.winterNote) extra.push(stop.winterNote);
      extra.forEach(t => body.append(el('p', { class: 'sub', text: t })));
      if (stop.changeNote) body.append(el('div', { class: 'alertmini', text: stop.changeNote }));
    }
    if (wiki) body.append(el('p', { text: wiki.extract.length > 360 ? wiki.extract.slice(0, 357).replace(/\s+\S*$/, '') + '…' : wiki.extract }));
    else body.append(el('p', { class: 'sub', text: 'No Wikipedia article found near this point.' }));

    if (fc && fc.current && fc.daily) {
      const d = fc.daily;
      body.append(el('div', { class: 'stats' }, [
        stat('Now', Math.round(fc.current.temperature_2m) + '°C'),
        stat('Wind', Math.round(fc.current.wind_speed_10m) + ' km/h'),
        stat('Rain today', Math.round(d.precipitation_probability_max[0]) + '%')
      ]));
      const max = Math.max(...d.temperature_2m_max, 1), min = Math.min(...d.temperature_2m_min, 0), span = Math.max(8, max - min);
      const bars = el('div', { class: 'forecast' }), flags = [];
      d.time.forEach((t, i) => {
        const h = 18 + ((d.temperature_2m_max[i] - min) / span) * 56;
        const wet = d.precipitation_probability_max[i] >= 70;
        bars.append(el('div', { class: 'fc', title: t + ': ' + Math.round(d.temperature_2m_min[i]) + ' to ' + Math.round(d.temperature_2m_max[i]) + ' °C, rain ' + Math.round(d.precipitation_probability_max[i]) + '%' }, [
          el('small', { text: Math.round(d.temperature_2m_max[i]) + '°' }),
          el('i', { class: wet ? 'wet' : '', style: 'height:' + h + 'px' }),
          el('small', { text: new Date(t + 'T00:00:00Z').toLocaleDateString('en', { weekday: 'short', timeZone: 'UTC' }) })
        ]));
        const f = dayFlags(d, i); if (f.length) flags.push(t.slice(5) + ': ' + f.join(', '));
      });
      body.append(el('p', { class: 'sub', text: '7-day forecast (blue = rain 70% or more)' }), bars);
      if (flags.length) body.append(el('div', { class: 'flagrow', text: 'Travel flags: ' + flags.join(' · ') }));
    } else body.append(el('p', { class: 'sub', text: 'Live weather is unavailable right now.' }));

    const src = el('div', { class: 'srcline' }, ['Weather: ', el('a', { href: 'https://open-meteo.com/', target: '_blank', rel: 'noopener', text: 'Open-Meteo' })]);
    if (wiki) src.append(' · Text and photo: ', el('a', { href: wiki.url, target: '_blank', rel: 'noopener', text: 'Wikipedia' }));
    body.append(src);
  }
  function stat(k, v) { return el('div', { class: 'stat' }, [el('small', { text: k }), el('b', { text: v })]); }

  function open() {
    $('#world').hidden = false; document.body.classList.add('world-open');
    ensureMap(); if (!ready) return;
    if (trip && trip.plan) setTrip(trip);
    setTimeout(() => {
      map.invalidateSize();
      if (trip && trip._pts && trip._pts.length) map.flyToBounds(trip._pts, { padding: [90, 90], maxZoom: 12, duration: 1.8 });
    }, 60);
  }
  function close() { $('#world').hidden = true; document.body.classList.remove('world-open'); }

  document.addEventListener('click', e => { if (e.target.closest('[data-open-world]')) open(); });
  $('#worldClose').addEventListener('click', close);
  $('#placeClose').addEventListener('click', () => { $('#placeCard').hidden = true; token++; if (clickMarker) { map.removeLayer(clickMarker); clickMarker = null; } });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('#world').hidden) close(); });

  window.TVWorld = { open, close, setTrip, ensureMap, _show: (la, lo, s) => { ensureMap(); return showPlace(la, lo, s || null, true); } };
})();
