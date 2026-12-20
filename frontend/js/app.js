/* TravelTrip page: scenery, trip form with real progress, trip view (alerts, what changed,
   live forecast strip, day cards, route map), history, re-check and email buttons.
   Everything that comes from the API or a third party (model output, news titles, Wikipedia text)
   is inserted as text through el(), never as HTML. */
(function () {
  'use strict';
  const CFG = window.TRAVELTRIP || {};
  const API = (CFG.API_URL || '').replace(/\/$/, '');
  const $ = s => document.querySelector(s);
  const el = window.tvEl, link = window.tvLink, D = window.TVData;
  const params = new URLSearchParams(location.search);
  const URL_SIM = (params.get('simulate') || '').toLowerCase();

  const INTERESTS = ['museums', 'food', 'outdoors', 'history', 'architecture', 'sports', 'art', 'nightlife', 'shopping', 'local life'];
  const CAT_ICON = { landmark: '🏛️', food: '🍲', nature: '🌲', culture: '🎭', shopping: '🛍️', adventure: '⛷️', nightlife: '🌙' };
  const SEV = ['info', 'minor', 'disruptive', 'severe'];
  const STAGES = ['checking places', 'planning', 'geocoding', 'photos', 'ready'];
  const DAY_COLORS = ['#4a7414', '#e0679d', '#2f6fb3', '#d9822b', '#7b4fa8'];

  /* ------------------------------------------------------------ page navigation */

  // The scroll story (landing.js) owns the top of the page; go(1) lands on the trip form card.
  const goForm = () => window.TTLanding ? TTLanding.go(1) : null;
  function scrollToTrip(instant) { const t = $('#trip'); if (t && !t.hidden) t.scrollIntoView({ behavior: instant ? 'auto' : 'smooth' }); }
  document.addEventListener('click', e => {
    const b = e.target.closest('[data-scroll]');
    if (b) { e.preventDefault(); const t = $(b.dataset.scroll); if (t && !t.hidden) t.scrollIntoView({ behavior: 'smooth' }); return; }
    const d = e.target.closest('[data-dest]');
    if (d) { const [city, country] = d.dataset.dest.split('|'); form.city.value = city; form.country.value = country; goForm(); }
  });

  /* ------------------------------------------------------------ helpers */

  async function api(method, path, body) {
    if (!API) throw new Error('API_URL is not set in js/config.js');
    const r = await fetch(API + path, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    let data = {}; try { data = await r.json(); } catch (e) { /* empty body */ }
    if (!r.ok) { const err = new Error(data.error || 'Request failed (' + r.status + ')'); err.status = r.status; err.suggest = data.suggest; throw err; }
    return data;
  }
  const fmtDate = (iso, o) => new Date(iso + 'T12:00:00').toLocaleDateString('en', o || { weekday: 'short', day: 'numeric', month: 'short' });
  function ago(ts) {
    if (!ts) return 'never';
    const s = Math.max(0, Math.round(Date.now() / 1000 - ts));
    return s < 60 ? 'just now' : s < 3600 ? Math.round(s / 60) + ' min ago' : s < 86400 ? Math.round(s / 3600) + ' h ago' : Math.round(s / 86400) + ' d ago';
  }
  function toast(msg, bad) {
    const t = $('#toast'); t.textContent = msg; t.className = 'toast' + (bad ? ' bad' : ''); t.hidden = false;
    clearTimeout(toast.timer); toast.timer = setTimeout(() => { t.hidden = true; }, 7000);
  }
  function remember(id) { try { id ? localStorage.setItem('tt_trip', id) : localStorage.removeItem('tt_trip'); } catch (e) { /* storage blocked */ } }
  function recall() { try { return localStorage.getItem('tt_trip'); } catch (e) { return null; } }
  function setUrl(id) {
    const q = new URLSearchParams();
    if (id) q.set('trip', id);
    if (URL_SIM) q.set('simulate', URL_SIM);
    const s = q.toString();
    history.replaceState(null, '', s ? '?' + s : location.pathname);
  }
  const placeKm = (a, b) => D.km(Number(a.lat), Number(a.lon), Number(b.lat), Number(b.lon));
  const onMap = p => p.verified === true && isFinite(Number(p.lat)) && isFinite(Number(p.lon));
  const fmtLeg = l => (l.min < 1 ? '<1' : Math.round(l.min)) + ' min walk · ' + (l.km < 1 ? Math.round(l.km * 1000) + ' m' : l.km.toFixed(1) + ' km');

  /* dismissable hero notes: closed once, stay closed (the nav's World tab still opens the map) */
  document.querySelectorAll('[data-dismiss]').forEach(b => {
    const box = document.getElementById(b.dataset.dismiss), key = 'tv-dismiss-' + b.dataset.dismiss;
    let gone = false; try { gone = localStorage.getItem(key) === '1'; } catch (e) { /* private mode */ }
    if (gone) box.hidden = true;
    b.addEventListener('click', e => {
      e.stopPropagation();
      box.classList.add('gone'); setTimeout(() => { box.hidden = true; }, 260);
      try { localStorage.setItem(key, '1'); } catch (err) { /* private mode */ }
    });
  });

  /* ------------------------------------------------------------ form */

  const form = $('#tripForm');
  const isoDay = d => d.toISOString().slice(0, 10);
  form.startDate.value = isoDay(new Date(Date.now() + 86400000));
  form.startDate.min = isoDay(new Date());
  INTERESTS.forEach((name, i) => $('#interests').append(el('label', { class: 'ichip' },
    el('input', { type: 'checkbox', name: 'interest', value: name, checked: i < 3 }), el('span', {}, name))));
  if (URL_SIM) $('#simulateToggle').checked = true;

  function fail(msg, suggest) {
    const e = $('#formError'); e.replaceChildren(msg || ''); e.hidden = !msg;
    if (suggest) {  // "We found Kyoto in Japan, not India" -> one click to fix the field the API named
      e.append(' ', el('button', { type: 'button', class: 'must-add', onclick: () => {
        const [c, k] = suggest.field === 'from' ? ['fromCity', 'fromCountry'] : ['city', 'country'];
        form[c].value = suggest.city; form[k].value = suggest.country; fail('');
      } }, 'Use ' + suggest.city + ', ' + suggest.country));
    }
  }

  /* budget in any currency: the list and the live hint use ExchangeRate-API's open rates;
     the server fetches the rate again itself, so what is stored never depends on the browser */
  const fx = { rates: null };
  let lastCur = 'USD';
  const REGION_CUR = { IN: 'INR', GB: 'GBP', JP: 'JPY', CN: 'CNY', AU: 'AUD', CA: 'CAD', SG: 'SGD', AE: 'AED', CH: 'CHF',
    NO: 'NOK', SE: 'SEK', DK: 'DKK', KR: 'KRW', BR: 'BRL', MX: 'MXN', ZA: 'ZAR', NZ: 'NZD', TH: 'THB', ID: 'IDR', TR: 'TRY',
    DE: 'EUR', FR: 'EUR', ES: 'EUR', IT: 'EUR', NL: 'EUR', IE: 'EUR', AT: 'EUR', FI: 'EUR', PT: 'EUR', BE: 'EUR', GR: 'EUR' };
  const curName = (() => { try { const d = new Intl.DisplayNames(['en'], { type: 'currency' }); return c => d.of(c); } catch (e) { return c => c; } })();
  function moneyFmt(amount, cur) {
    try { return new Intl.NumberFormat(undefined, { style: 'currency', currency: cur, maximumFractionDigits: 0 }).format(amount); }
    catch (e) { return cur + ' ' + Math.round(amount); }
  }
  window.TVMoney = (meta, usd) => {
    const cur = (meta && meta.currency) || 'USD', rate = Number(meta && meta.fxRate) || 1;
    return moneyFmt(Number(usd) * (cur === 'USD' ? 1 : rate), cur);
  };
  function fxHint() {
    const cur = form.currency.value, amt = Number(form.budget.value), r = fx.rates && fx.rates[cur];
    $('#fxHint').textContent = cur !== 'USD' && r && amt > 0 ? '≈ ' + moneyFmt(amt / r, 'USD') : '';
  }
  (async () => {
    const sel = form.currency;
    const region = ((navigator.language || '').split('-')[1] || '').toUpperCase();
    let codes = ['USD', 'EUR', 'GBP', 'INR', 'JPY', 'AUD', 'CAD', 'CHF', 'CNY', 'SGD', 'AED', 'NOK', 'SEK'];
    try {
      const r = await fetch('https://open.er-api.com/v6/latest/USD');
      const j = await r.json();
      if (j.result === 'success') { fx.rates = j.rates; codes = Object.keys(j.rates).sort(); }
    } catch (e) { /* keep the short list; the server still converts */ }
    const want = REGION_CUR[region] && codes.includes(REGION_CUR[region]) ? REGION_CUR[region] : 'USD';
    sel.replaceChildren(...codes.map(c => el('option', { value: c, title: curName(c) }, c)));
    sel.value = want; lastCur = want;
    if (want !== 'USD' && fx.rates) form.budget.value = String(Math.round(600 * fx.rates[want] / 10) * 10 || 600);
    fxHint();
  })();
  form.currency.addEventListener('focus', () => { lastCur = form.currency.value; });
  form.currency.addEventListener('change', () => {  // keep the same budget: 600 USD becomes about 55,600 INR
    const r = fx.rates, to = form.currency.value, amt = Number(form.budget.value);
    if (r && r[lastCur] && r[to] && amt > 0) {
      const v = amt / r[lastCur] * r[to], step = v >= 1000 ? 100 : v >= 100 ? 10 : 1;
      form.budget.value = String(Math.max(1, Math.round(v / step) * step));
    }
    lastCur = to; fxHint();
  });
  form.budget.addEventListener('input', fxHint);

  /* must-visit places: a small chat-style list. The same character rule as the API; the worker then
     checks each one on the map, and only the map's own name for the place ever reaches the model */
  const PLACE_OK = /^[\p{L}\p{N}][\p{L}\p{N}\p{M} '’.,&()-]{1,59}$/u;
  const musts = [];
  function mustNote(msg) { const n = $('#mustNote'); if (!n.dataset.base) n.dataset.base = n.textContent; n.textContent = msg || n.dataset.base; n.classList.toggle('err', !!msg); }
  function drawMusts() {
    $('#mustList').replaceChildren(...musts.map((m, i) => el('li', {}, m,
      el('button', { type: 'button', 'aria-label': 'Remove ' + m, onclick: () => { musts.splice(i, 1); drawMusts(); mustNote(''); } }, '✕'))));
    $('#mustInput').placeholder = musts.length ? (musts.length < 5 ? 'Add another' : 'That\'s 5, the most we plan around') : 'Type a place and press Enter, e.g. Vigeland Park';
    $('#mustInput').disabled = musts.length >= 5;
  }
  function addMust() {
    const inp = $('#mustInput'), v = inp.value.replace(/\s+/g, ' ').trim();
    if (!v) return;
    if (!PLACE_OK.test(v)) return mustNote('That doesn\'t look like a place name. Use letters, numbers and spaces, 2 to 60 characters.');
    if (musts.some(m => m.toLowerCase() === v.toLowerCase())) return mustNote('Already on the list.');
    if (musts.length >= 5) return mustNote('Up to 5 must-visit places.');
    musts.push(v); inp.value = ''; mustNote(''); drawMusts();
  }
  $('#mustInput').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); addMust(); } });
  $('#mustAdd').addEventListener('click', addMust);

  form.addEventListener('submit', async ev => {
    ev.preventDefault(); fail('');
    const f = new FormData(form);
    const body = {
      city: String(f.get('city')).trim(), country: String(f.get('country')).trim(),
      startDate: String(f.get('startDate')), days: Number(f.get('days')), budget: Number(f.get('budget')),
      currency: String(f.get('currency') || 'USD'), mustSee: musts.slice(),
      email: String(f.get('email') || '').trim(), interests: f.getAll('interest'),
      fromCity: String(f.get('fromCity') || '').trim(), fromCountry: String(f.get('fromCountry') || '').trim()
    };
    if (!body.city || !body.country) return fail('Please enter a city and a country.');
    if (!body.startDate) return fail('Pick a start date.');
    if (!(body.budget > 0)) return fail('Budget must be above zero.');
    if ($('#mustInput').value.trim()) addMust();
    body.mustSee = musts.slice();
    const btn = $('#submitBtn'); btn.disabled = true; btn.textContent = 'Starting…';
    try {
      const r = await api('POST', '/trips', body);
      remember(r.tripId); setUrl(r.tripId);
      startTrip(r.tripId, true);
    } catch (e) { fail(e.message, e.suggest); }
    finally { btn.disabled = false; btn.textContent = 'Generate my trip'; }
  });

  function showProgress(meta, error) {
    const wasHidden = $('#progress').hidden;
    $('#progress').hidden = false;
    // the form lives in a scrollable card: bring the progress (or the error) into view inside it
    if (wasHidden || error) { const c = $('#dCard'); requestAnimationFrame(() => c.scrollTo({ top: c.scrollHeight, behavior: 'smooth' })); }
    $('#submitBtn').disabled = !error;
    const idx = Math.max(0, STAGES.indexOf((meta && meta.stage) || 'planning'));
    document.querySelectorAll('#stages li').forEach((li, i) => { li.className = i < idx ? 'done' : (i === idx && !error ? 'active' : ''); });
    $('#genTitle').textContent = meta && meta.city ? 'Planning ' + meta.city + ', ' + meta.country : 'Planning your trip';
    $('#progress .bar').hidden = !!error;
    $('#genError').hidden = !error; $('#genError').textContent = error || '';
    $('#genReset').hidden = !error;
  }
  function hideProgress() { $('#progress').hidden = true; $('#submitBtn').disabled = false; }
  $('#genReset').addEventListener('click', resetTrip);
  $('#newTrip').addEventListener('click', resetTrip);

  function resetTrip() {
    clearTimeout(state.timer);
    Object.assign(state, { id: null, trip: null, hist: null, sig: '', histSig: '', day: 0, lastEmailAt: null, wxKey: '' });
    remember(null); setUrl(null); hideProgress();
    $('#trip').hidden = true; $('#navTrip').hidden = true; $('#dockTrip').hidden = true;
    window.TVWorld && TVWorld.setTrip(null);
    goForm();
  }

  /* ------------------------------------------------------------ trip state and polling */

  const state = { id: null, trip: null, hist: null, day: 0, scope: 'day', sig: '', histSig: '', timer: null, lastEmailAt: null, scrollOnReady: false, wxKey: '', wx: null, legs: {}, map: null, layer: null, markers: {}, mapToken: 0 };

  function startTrip(id, fresh) {
    clearTimeout(state.timer);
    state.id = id; state.scrollOnReady = !!fresh; state.sig = ''; state.histSig = '';
    if (fresh) { showProgress({ stage: 'planning' }); goForm(); }
    poll();
  }

  async function poll() {
    clearTimeout(state.timer);
    const id = state.id; if (!id) return;
    let t;
    try { t = await api('GET', '/trips/' + encodeURIComponent(id)); }
    catch (e) {
      if (id !== state.id) return;
      if (e.status === 404) { remember(null); setUrl(null); if (state.scrollOnReady || params.get('trip')) showProgress(null, 'This trip no longer exists.'); return; }
      if (!state.trip && state.scrollOnReady) showProgress(null, e.message);
      state.timer = setTimeout(poll, 10000); return;
    }
    if (id !== state.id) return; // the user started over meanwhile
    const m = t.meta;
    if (m.status === 'error') { state.trip = null; showProgress(m, 'Could not plan this trip: ' + (m.errorMessage || 'unknown error')); if (params.get('trip') && !state.shownError) { state.shownError = true; goForm(); } return; }
    if (m.status !== 'ready' || !t.plan) {
      if (!$('#progress').hidden || state.scrollOnReady || !state.trip) showProgress(m);
      if (!state.scrollOnReady && $('#trip').hidden) { state.scrollOnReady = true; goForm(); }
      state.timer = setTimeout(poll, 2500); return;
    }
    state.trip = t;
    hideProgress(); remember(id);
    reportEmail(m.lastEmail);
    // unhide before rendering so the map measures its real size when it fits the bounds
    const firstShow = $('#trip').hidden;
    if (firstShow) { $('#trip').hidden = false; $('#navTrip').hidden = false; $('#dockTrip').hidden = false; }
    const sig = JSON.stringify([t.plan.version, t.alerts.length, t.checks[0] && t.checks[0].sk, !!t.refreshing]);
    if (sig !== state.sig) { state.sig = sig; renderTrip(); loadHistory(); }
    else renderChecked();
    if (state.scrollOnReady) { state.scrollOnReady = false; scrollToTrip(false); }
    else if (firstShow && params.get('trip')) requestAnimationFrame(() => scrollToTrip(true));
    state.timer = setTimeout(poll, t.refreshing ? 3000 : 60000);
  }

  async function loadHistory() {
    try { state.hist = await api('GET', '/trips/' + encodeURIComponent(state.id) + '/history'); renderHistory(); }
    catch (e) { /* history is optional */ }
  }

  function reportEmail(last) {
    if (!last || !last.at) return;
    if (state.lastEmailAt === null) { state.lastEmailAt = last.at; return; }
    if (last.at === state.lastEmailAt) return;
    state.lastEmailAt = last.at;
    if (last.ok) toast('Email sent. Check your inbox.');
    else toast('Email not sent: ' + (last.error || 'unknown error'), true);
  }

  /* ------------------------------------------------------------ trip page */

  function renderChecked() {
    const t = state.trip, box = $('#lastChecked');
    box.className = 'checked' + (t.refreshing ? ' busy' : '');
    box.replaceChildren(el('span', { class: 'dot' }), t.refreshing ? 'Checking weather and news…' : 'Last checked ' + ago(t.meta.lastCheckAt));
    const btn = $('#recheckBtn');
    btn.disabled = !!t.refreshing; btn.textContent = t.refreshing ? 'Checking…' : 'Re-evaluate now';
  }

  function renderTrip() {
    const t = state.trip, m = t.meta, plan = t.plan.plan, days = plan.days;
    state.day = Math.min(state.day, days.length - 1);
    document.title = m.city + ' · TravelTrip';
    $('#tripTitle').replaceChildren(plan.destination.city + ', ', el('em', {}, plan.destination.country));
    const spend = days.reduce((s, d) => s + d.places.reduce((a, p) => a + Number(p.costUsd || 0), 0), 0);
    $('#tripMeta').replaceChildren(
      fmtDate(days[0].date) + ' to ' + fmtDate(days[days.length - 1].date) + ' · ' + days.length + ' day' + (days.length > 1 ? 's' : '') +
      ' · budget ' + budgetText(m) + ' · planned entry costs about ' + TVMoney(m, spend) +
      ((m.interests || []).length ? ' · ' + m.interests.join(', ') : '') + ' ',
      el('span', { class: 'vbadge' }, 'plan v' + t.plan.version)
    );
    const live = t.alerts.filter(a => Number(a.severity) >= 2).length;
    const tk = (label, value, suf) => el('div', { class: 'ticket' }, el('small', {}, label), el('strong', {}, String(value), suf ? el('span', {}, suf) : null));
    $('#tripTickets').replaceChildren(
      tk('Days', days.length),
      tk('Budget', budgetText(m)),
      tk('Plan version', 'v' + t.plan.version),
      tk('Alerts of severity 2+', live));
    renderMusts(m, plan);
    renderChecked();
    renderAlerts();
    renderChanges();
    renderWeather();
    renderDays();
    window.TVWorld && TVWorld.setTrip(t);
  }

  function budgetText(m) {
    return m.currency && m.currency !== 'USD' && m.budget ? moneyFmt(Number(m.budget), m.currency) : '$' + Number(m.budgetUsd);
  }

  /* what the map made of the must-visit list: typed -> found, or why it was left out */
  function renderMusts(m, plan) {
    let box = $('#mustRes');
    const found = m.mustSeeFound || [], no = m.mustSeeRejected || [];
    if (!found.length && !no.length) { if (box) box.remove(); return; }
    if (!box) { box = el('div', { class: 'mustres', id: 'mustRes' }); $('#tripMeta').after(box); }
    const dayOf = name => { const i = plan.days.findIndex(d => d.places.some(p => p.mustSee && p.name === name)); return i < 0 ? '' : ' · day ' + (i + 1); };
    box.replaceChildren(el('b', {}, 'Your must-visit places'), el('ul', {},
      ...found.map(f => el('li', {}, '✓ ' + f.name + (!f.name.toLowerCase().includes(String(f.typed).toLowerCase()) ? ' (you typed “' + f.typed + '”)' : '') + dayOf(f.name))),
      ...no.map(r => el('li', { class: 'no' }, '✕ ' + r.typed + ': ' + r.reason))));
    // most of the list is somewhere else (Kyoto places on a Delhi trip): offer to plan that city instead
    const away = no.filter(r => r.elsewhere && r.elsewhere.city), tally = {};
    away.forEach(r => { const k = r.elsewhere.city + '|' + r.elsewhere.country; tally[k] = (tally[k] || 0) + 1; });
    const top = Object.entries(tally).sort((x, y) => y[1] - x[1])[0];
    if (top && top[1] >= 2 && top[1] > found.length) {
      const [city, country] = top[0].split('|');
      box.append(el('p', { class: 'mustswap' }, 'Most of your must-visit places are in ' + city + ', ' + country + ', not ' + m.city + '. ',
        el('button', { type: 'button', class: 'must-add', onclick: () => {
          form.city.value = city; form.country.value = country;
          musts.splice(0, musts.length, ...no.filter(r => r.elsewhere && r.elsewhere.city === city).map(r => r.typed).slice(0, 5));
          drawMusts(); resetTrip();
        } }, 'Plan ' + city + ' instead')));
    }
  }

  function alertNode(a) {
    const sev = Number(a.severity) || 0, sim = a.type === 'simulated' || a.simulated;
    return el('div', { class: 'alert sev' + sev + (sim ? ' sim' : '') },
      el('span', { class: 'dot' }),
      el('div', {},
        el('b', {}, a.impact || a.title,
          el('span', { class: 'tag' + (sim ? ' sim' : '') }, sim ? 'Simulated for the demo' : (a.type || 'alert') + ' · ' + SEV[sev])),
        el('small', {},
          a.type === 'weather' ? 'Forecast rule' + (a.date ? ' · ' + fmtDate(a.date) : '') : a.type === 'news' ? 'News: ' + (a.title || '') : 'No real source: this alert was injected for the demo.',
          (a.affectedPlaces || []).length ? ' · affects ' + a.affectedPlaces.join(', ') : '')
      ),
      a.sourceUrl ? link(a.sourceUrl, (a.sourceName || 'Source') + ' ↗') : el('span')
    );
  }

  function renderAlerts() {
    const shown = state.trip.alerts.filter(a => Number(a.severity) >= 1)
      .sort((a, b) => b.severity - a.severity || (b.createdAt || 0) - (a.createdAt || 0));
    $('#alerts').replaceChildren(...shown.slice(0, 3).map(alertNode),
      shown.length > 3 ? el('a', { class: 'more', href: '#history' }, (shown.length - 3) + ' more alert(s) in the history below') : '');
  }

  function changeNode(c) {
    return el('li', { class: 'chg ' + c.type },
      el('span', { class: 'kind' }, c.type),
      el('span', { class: 'name' }, c.place),
      el('span', { class: 'why' }, fmtDate(c.date),
        c.type === 'moved' ? ' · ' + c.from + ' → ' + c.to : '',
        c.reason ? ' · ' + c.reason : '',
        c.sourceUrl ? [' · ', link(c.sourceUrl, 'source')] : ''));
  }

  function renderChanges() {
    const p = state.trip.plan, log = p.changeLog || [];
    $('#changes').replaceChildren(p.version > 1 && log.length ? el('div', { class: 'changes-card' },
      el('h4', {}, 'What changed in v' + p.version), el('ul', {}, log.map(changeNode))) : '');
  }

  /* -------- live forecast strip (Open-Meteo, same thresholds as the backend rules) */

  const WMO = [[0, '☀️', 'Clear'], [2, '⛅', 'Partly cloudy'], [3, '☁️', 'Overcast'], [48, '🌫️', 'Fog'], [57, '🌦️', 'Drizzle'], [67, '🌧️', 'Rain'], [77, '🌨️', 'Snow'], [82, '🌦️', 'Showers'], [86, '🌨️', 'Snow showers'], [99, '⛈️', 'Thunderstorm']];
  const wmo = c => WMO.find(w => c <= w[0]) || ['', '🌡️', ''];

  async function renderWeather() {
    const plan = state.trip.plan.plan, days = plan.days, box = $('#wxStrip');
    const first = days[0].date, last = days[days.length - 1].date, key = state.id + first + last;
    if (state.wxKey === key && state.wx) return drawWeather(state.wx);
    state.wxKey = key; state.wx = null;
    const horizon = isoDay(new Date(Date.now() + 15 * 86400000));
    if (first > horizon) { box.replaceChildren(el('p', { class: 'wx-note' }, 'The forecast reaches 16 days ahead, so weather for this trip appears from ' + fmtDate(isoDay(new Date(new Date(first + 'T12:00:00Z').getTime() - 15 * 86400000)), { day: 'numeric', month: 'long' }) + '. The daily re-check will pick it up then.')); return; }
    if (last < isoDay(new Date())) { box.replaceChildren(); return; }
    box.replaceChildren(el('p', { class: 'wx-note' }, 'Loading the live forecast…'));
    const from = first < isoDay(new Date()) ? isoDay(new Date()) : first, to = last > horizon ? horizon : last;
    const r = await D.forecastRange(plan.destination.lat, plan.destination.lon, from, to);
    if (state.wxKey !== key) return;
    if (!r.data || !r.data.daily) { box.replaceChildren(el('p', { class: 'wx-note' }, 'Live forecast unavailable right now.')); return; }
    state.wx = r; drawWeather(r);
  }

  function drawWeather(r) {
    const d = r.data.daily, alertDates = new Set(state.trip.alerts.filter(a => a.type === 'weather').map(a => a.date));
    const cells = d.time.map((t, i) => {
      const flags = D.dayFlags(d, i), w = wmo(d.weather_code[i]);
      return el('div', { class: 'wx-day' + (flags.length ? ' flag' : '') + (alertDates.has(t) ? ' alerted' : ''), title: w[2] },
        el('small', {}, fmtDate(t)),
        el('span', { class: 'wx-ico', 'aria-hidden': 'true' }, w[1]),
        el('b', {}, Math.round(d.temperature_2m_max[i]) + '° ', el('span', {}, Math.round(d.temperature_2m_min[i]) + '°')),
        el('small', {}, w[2]),
        el('small', { class: 'wx-nums' }, '💧 ' + Math.round(d.precipitation_probability_max[i] || 0) + '% · ❄ ' + (Math.round((d.snowfall_sum[i] || 0) * 10) / 10) + ' cm · 💨 ' + Math.round(d.wind_gusts_10m_max[i] || 0)),
        flags.length ? el('em', { class: 'wx-flag' }, flags.join(', ')) : null);
    });
    $('#wxStrip').replaceChildren(el('div', { class: 'wx-head' }, el('h4', {}, 'Forecast for your days'), el('span', { class: 'fine' }, 'Live from ', link(r.url, 'Open-Meteo'), '. Highlighted days trip a re-plan rule.')), el('div', { class: 'wx-row' }, cells));
  }

  /* -------- day tabs and place cards */

  function renderDays() {
    const t = state.trip, plan = t.plan.plan, days = plan.days;
    const wxDates = new Set(t.alerts.filter(a => a.type === 'weather' || a.type === 'simulated').map(a => a.date));
    $('#dayTabs').replaceChildren(...days.map((d, i) => el('button', {
      class: 'day-tab' + (wxDates.has(d.date) ? ' flag' : ''), type: 'button', role: 'tab', 'aria-selected': String(i === state.day),
      onclick: () => { state.day = i; renderDays(); }
    }, 'Day ' + (i + 1), el('small', {}, fmtDate(d.date, { day: 'numeric', month: 'short' })))));

    const day = days[state.day];
    const log = t.plan.changeLog || [];
    const added = new Set(log.filter(c => c.type === 'added').map(c => c.placeId));
    const moved = new Set(log.filter(c => c.type === 'moved').map(c => c.placeId));
    const hits = {};
    t.alerts.forEach(a => (a.affectedPlaceIds || []).forEach(id => { (hits[id] = hits[id] || []).push(a); }));
    $('#days').replaceChildren(el('section', { class: 'on', role: 'tabpanel' },
      el('div', { class: 'day-head' }, el('h3', { class: 'day-theme' }, day.theme || 'Day ' + (state.day + 1)), el('p', { class: 'muted' }, fmtDate(day.date, { weekday: 'long', day: 'numeric', month: 'long' }))),
      el('div', { class: 'places' }, day.places.map((p, i) => placeCard(p, i, day, { isNew: added.has(p.id), isMoved: moved.has(p.id), alerts: hits[p.id] || [] })))));
    renderMap();
  }

  const photoIO = new IntersectionObserver(es => es.forEach(e => {
    if (!e.isIntersecting) return; photoIO.unobserve(e.target);
    const n = e.target, p = n._place;
    D.wikiSearch(p.name + ' ' + n.dataset.city, Number(p.lat), Number(p.lon)).then(w => {
      if (!w || !w.thumb) return;
      const img = el('img', { alt: p.name, loading: 'lazy' }); img.onload = () => img.classList.add('in'); img.src = w.thumb;
      n.querySelector('.fallback') && n.querySelector('.fallback').remove(); n.prepend(img);
      const c = n.closest('.place').querySelector('.credit'); if (c) c.replaceChildren('Photo: ', link(w.url, 'Wikipedia · ' + w.title));
    });
  }), { rootMargin: '200px' });

  function placeCard(p, i, day, info) {
    const city = state.trip.plan.plan.destination.city;
    const fallback = el('div', { class: 'fallback', 'aria-hidden': 'true' }, CAT_ICON[p.category] || '📍');
    const photo = el('div', { class: 'photo', 'data-city': city },
      p.photoUrl ? el('img', { src: p.photoUrl, alt: p.name, loading: 'lazy', class: 'in', onerror: e => e.target.replaceWith(fallback) }) : fallback,
      el('span', { class: 'pnum', style: 'background:' + DAY_COLORS[state.day % DAY_COLORS.length] }, String(i + 1)),
      el('span', { class: 'badge' + (p.indoor ? '' : ' out') }, p.indoor ? 'Indoor' : 'Outdoor'),
      p.startTime ? el('span', { class: 'time' }, p.startTime) : null);
    if (!p.photoUrl && onMap(p)) { photo._place = p; photoIO.observe(photo); }
    const leg = el('div', { class: 'leg', 'data-leg': day.date + '#' + i });
    fillLeg(leg, day.date, i);
    return el('article', { class: 'place' + (info.isNew ? ' new' : '') + (info.alerts.length && !info.isNew ? ' affected' : '') },
      photo,
      el('div', { class: 'pbody' },
        el('h4', {}, p.name),
        el('div', { class: 'meta' },
          p.category ? el('span', {}, p.category) : null,
          p.durationMin ? el('span', {}, p.durationMin + ' min') : null,
          p.mustSee ? el('span', { class: 'mustTag' }, '★ must-visit') : null,
          p.costUsd != null ? el('span', {}, Number(p.costUsd) ? TVMoney(state.trip.meta, p.costUsd) : 'free') : null,
          el('span', { class: 'verified' + (p.verified === false ? ' no' : '') }, p.verified === false ? 'location unverified' : p.verified ? 'location verified' : '')),
        info.isNew ? el('div', { class: 'note moved' }, 'New in plan v' + state.trip.plan.version) : null,
        info.isMoved ? el('div', { class: 'note moved' }, 'Time changed in plan v' + state.trip.plan.version) : null,
        info.alerts.map(a => el('div', { class: 'note adv' }, (a.simulated ? 'Simulated alert: ' : 'Alert: ') + (a.impact || a.title))),
        p.why ? el('p', {}, p.why) : null,
        p.winterNote ? el('div', { class: 'note' }, el('b', {}, 'Winter: '), p.winterNote) : null,
        p.localTip ? el('div', { class: 'note tip' }, el('b', {}, 'Local tip: '), p.localTip) : null,
        leg,
        el('div', { class: 'pactions' },
          onMap(p) ? el('button', { type: 'button', class: 'mini', onclick: () => focusPlace(p.id) }, 'Show on map') : null,
          el('a', { class: 'mini', href: D.gmaps(p, city), target: '_blank', rel: 'noopener noreferrer' }, 'Google Maps ↗')),
        el('p', { class: 'credit' }, p.photoCredit ? ['Photo: ', p.photoPage ? link(p.photoPage, p.photoCredit) : p.photoCredit] : '')));
  }

  // "12 min walk · 900 m from the previous stop", once the route for that day is known
  function fillLeg(node, date, i) {
    const r = state.legs[date];
    if (!r || i === 0 || !r.byIndex[i]) { node.replaceChildren(); return; }
    const l = r.byIndex[i];
    node.replaceChildren(el('span', { class: 'leg-ico', 'aria-hidden': 'true' }, '↳'), l.straight ? 'about ' + l.km.toFixed(1) + ' km in a straight line from the previous stop' : fmtLeg(l) + ' from the previous stop', l.min > 40 && !l.straight ? ' · consider transit' : '');
  }

  /* -------- route map */

  function pinIcon(label, color, cls) {
    return L.divIcon({ className: '', html: '<div class="tpin ' + (cls || '') + '" style="--c:' + color + '"><b>' + label + '</b></div>', iconSize: [30, 30], iconAnchor: [15, 30], popupAnchor: [0, -28] });
  }

  function ensureTripMap() {
    if (state.map || !window.L) return;
    state.map = L.map('tripMap', { scrollWheelZoom: false, zoomControl: true });
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19, attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
    }).addTo(state.map);
    state.layer = L.layerGroup().addTo(state.map);
    state.map.on('click', () => state.map.scrollWheelZoom.enable());
    state.map.on('mouseout', () => state.map.scrollWheelZoom.disable());
  }

  function popup(p, label, date, i) {
    const city = state.trip.plan.plan.destination.city, l = state.legs[date] && state.legs[date].byIndex[i];
    return el('div', { class: 'pop' },
      el('small', {}, label + ' · ' + fmtDate(date) + (p.startTime ? ' · ' + p.startTime : '')),
      el('b', {}, p.name),
      el('div', { class: 'pop-meta' }, [p.category, p.durationMin ? p.durationMin + ' min' : '', p.indoor ? 'indoor' : 'outdoor', p.costUsd == null ? '' : Number(p.costUsd) ? TVMoney(state.trip.meta, p.costUsd) : 'free'].filter(Boolean).join(' · ')),
      p.why ? el('p', {}, p.why) : null,
      l && i > 0 ? el('div', { class: 'pop-leg' }, l.straight ? '≈ ' + l.km.toFixed(1) + ' km from the previous stop' : fmtLeg(l) + ' from the previous stop') : null,
      el('a', { href: D.gmaps(p, city), target: '_blank', rel: 'noopener noreferrer' }, 'Open in Google Maps ↗'));
  }

  function renderMap() {
    if (!window.L) return;
    ensureTripMap();
    const my = ++state.mapToken, plan = state.trip.plan.plan;
    const log = state.trip.plan.changeLog || [];
    const changed = new Set(log.filter(c => c.type !== 'removed').map(c => c.placeId));
    const dayIdx = state.scope === 'all' ? plan.days.map((_, i) => i) : [state.day];
    state.layer.clearLayers(); state.markers = {};
    const all = [];
    dayIdx.forEach(di => {
      const day = plan.days[di], color = DAY_COLORS[di % DAY_COLORS.length], pts = [];
      day.places.forEach((p, i) => {
        if (!onMap(p)) return;
        const ll = [Number(p.lat), Number(p.lon)], label = state.scope === 'all' ? (di + 1) + '.' + (i + 1) : String(i + 1);
        pts.push({ ll, i }); all.push(ll);
        const m = L.marker(ll, { icon: pinIcon(label, color, changed.has(p.id) ? 'changed' : ''), title: p.name, alt: p.name, riseOnHover: true }).addTo(state.layer);
        m.bindPopup(() => popup(p, (state.scope === 'all' ? 'Day ' + (di + 1) + ', stop ' : 'Stop ') + (i + 1), day.date, i), { maxWidth: 260 });
        state.markers[p.id] = m;
      });
      drawRoute(day, pts, color, my);
    });
    const frame = () => all.length ? state.map.fitBounds(all, { padding: [40, 40], maxZoom: 15 }) : state.map.setView([Number(plan.destination.lat), Number(plan.destination.lon)], 12);
    frame();
    $('#mapLegend').replaceChildren(...(state.scope === 'all' ? plan.days.map((d, i) => el('span', {}, el('i', { style: 'background:' + DAY_COLORS[i % DAY_COLORS.length] }), 'Day ' + (i + 1))) : []));
    $('#mapDay').setAttribute('aria-pressed', String(state.scope === 'day'));
    $('#mapAll').setAttribute('aria-pressed', String(state.scope === 'all'));
    updateRouteSummary();
    setTimeout(() => { state.map.invalidateSize(); if (my === state.mapToken) frame(); }, 80);
  }

  async function drawRoute(day, pts, color, my) {
    if (pts.length < 2) return;
    const straight = () => L.polyline(pts.map(p => p.ll), { color, weight: 3, opacity: 0.75, dashArray: '6 8' }).addTo(state.layer);
    let r = state.legs[day.date];
    const key = pts.map(p => p.ll.join(',')).join(';');
    if (!r || r.key !== key) {
      const route = await D.route(pts.map(p => p.ll));
      if (my !== state.mapToken && state.legs[day.date] && state.legs[day.date].key === key) return;
      r = { key, line: route && route.line, byIndex: {} };
      pts.forEach((p, k) => {
        if (k === 0) return;
        r.byIndex[p.i] = route ? route.legs[k - 1] : { km: D.km(pts[k - 1].ll[0], pts[k - 1].ll[1], p.ll[0], p.ll[1]), straight: true };
      });
      state.legs[day.date] = r;
      document.querySelectorAll('[data-leg^="' + day.date + '#"]').forEach(n => fillLeg(n, day.date, Number(n.dataset.leg.split('#')[1])));
    }
    if (my !== state.mapToken) return; // the map was redrawn meanwhile
    if (r.line) L.polyline(r.line, { color, weight: 4, opacity: 0.85 }).addTo(state.layer);
    else straight();
    updateRouteSummary();
  }

  function updateRouteSummary() {
    const plan = state.trip.plan.plan;
    const dates = state.scope === 'all' ? plan.days.map(d => d.date) : [plan.days[state.day].date];
    let km = 0, min = 0, routed = true, any = false;
    dates.forEach(d => { const r = state.legs[d]; if (!r) return; Object.values(r.byIndex).forEach(l => { any = true; km += l.km; min += l.min || 0; if (l.straight) routed = false; }); });
    $('#mapRoute').textContent = !any ? '' : routed ? 'Walking ' + km.toFixed(1) + ' km · ' + Math.round(min) + ' min' : '≈ ' + km.toFixed(1) + ' km between stops';
  }

  function focusPlace(id) {
    const m = state.markers[id];
    if (!m) { state.scope = 'day'; renderMap(); }
    const mk = state.markers[id]; if (!mk) return;
    if (innerWidth < 980) $('#tripMap').scrollIntoView({ behavior: 'smooth', block: 'center' });
    state.map.flyTo(mk.getLatLng(), Math.max(state.map.getZoom(), 15), { duration: 0.8 });
    setTimeout(() => mk.openPopup(), 850);
  }

  $('#mapDay').addEventListener('click', () => { state.scope = 'day'; renderMap(); });
  $('#mapAll').addEventListener('click', () => { state.scope = 'all'; renderMap(); });

  /* ------------------------------------------------------------ history */

  const DECISION = { alert: 'Sent', watch: 'Watching', repeat: 'Already told', clear: 'All clear', dropped: 'Dropped', stale: 'Data stale', note: 'Note sent' };
  function stepText(s) {
    switch (s.step) {
      case 'load': return s.skipped ? 'Skipped: ' + s.skipped : 'Loaded plan v' + s.version + ' (' + s.places + ' places)';
      case 'weather':
        if (s.error) return 'Weather check failed: ' + s.error;
        if (!s.window) return 'Trip is beyond the 16-day forecast; weather not checked yet';
        return ['Open-Meteo forecast ' + s.window[0] + ' to ' + s.window[1] + ': ',
          s.flaggedDays && s.flaggedDays.length ? s.flaggedDays.map(d => d.impact).join('; ') : 'no day flagged',
          s.source ? [' (', link(s.source, 'data'), ')'] : ''];
      case 'news':
        return ['GDELT news (' + s.status + '): ' + s.articles + ' article(s)',
          (s.headlines || []).length ? el('ul', {}, s.headlines.map(h => el('li', {}, link(h.url, h.title)))) : ''];
      case 'classify':
        if (s.error) return 'Classification failed: ' + s.error;
        if (s.reused) return 'Headlines unchanged since the last check: reused its classification (' + s.relevant + ' relevant)';
        return s.sent ? s.sent + ' headline(s) classified by ' + s.model + ': ' + s.relevant + ' relevant' : 'No headlines to classify';
      case 'simulate': return 'Demo simulation injected: ' + s.title;
      case 'cadence': return 'Checking ' + ({ 'rate(1 day)': 'once a day', 'rate(6 hours)': 'every 6 hours', 'rate(1 hour)': 'every hour' }[s.every] || s.every) + ': ' + s.why + (s.error ? ' (schedule not updated: ' + s.error + ')' : '');
      case 'travel': return 'Travel legs: ' + (s.legs || []).filter(l => l.leg).map(l => l.leg + ' ' + l.date + (l.note ? ' (' + l.note + ')' : l.error ? ' (forecast failed)' : (l.flaggedEnds || []).length ? ' at risk at ' + l.flaggedEnds.join(' and ') + (l.nearestClearDay ? '; nearest clear day ' + l.nearestClearDay : '') : ' clear at both ends')).join('; ');
      case 'policy':
        return ['Alert policy: ' + (s.decisions || []).length + ' decision(s)', (s.decisions || []).length ? el('ul', {}, s.decisions.map(d => el('li', {},
          el('b', {}, DECISION[d.decision] || d.decision), ' ' + (d.title || d.kind) + (d.confidence !== undefined ? ' (confidence ' + d.confidence + ')' : '') + ': ' + d.reason))) : ''];
      case 'alerts': return s.new + ' alert(s) sent, ' + s.newSevere + ' of severity 2 or more' + (s.watching ? '; watching ' + s.watching : '');
      case 'replan':
        if (s.error) return 'Re-plan failed: ' + s.error;
        if (s.skipped) return 'No re-plan: ' + s.skipped;
        return 'Re-planned ' + (s.allowedDays || []).join(', ') + ': ' + s.changes + ' change(s)' + ((s.droppedUnverified || []).length ? '; dropped unverifiable: ' + s.droppedUnverified.join(', ') : '');
      case 'notify':
        if (s.skipped) return 'No email: ' + s.skipped;
        return s.sent ? (s.channel === 'sns' ? 'Alert published to the SNS topic; the notifier emails it through Amazon SES' : 'Email sent through Amazon SES') : 'Email not sent: ' + s.error;
      case 'ended': return s.note;
      case 'error': return 'Error: ' + s.error;
      default: return JSON.stringify(s);
    }
  }

  function renderHistory() {
    const h = state.hist; if (!h) return;
    const sig = JSON.stringify([h.versions.length, h.alerts.length, h.checks[0] && h.checks[0].sk]);
    if (sig === state.histSig) return;
    state.histSig = sig;
    $('#versions').replaceChildren(...(h.versions.length ? h.versions.slice().reverse().map((v, i) => el('details', { open: i === 0 && v.version > 1 },
      el('summary', {}, 'v' + v.version, el('small', {}, (v.createdAt ? new Date(v.createdAt * 1000).toLocaleString() : '') + ' · ' + (v.version === 1 ? 'first plan' : v.changeLog.length + ' change(s)'))),
      v.changeLog.length ? el('ul', { class: 'chglist' }, v.changeLog.map(changeNode)) : el('p', { class: 'empty' }, 'Generated from the trip form.'))) : [el('p', { class: 'empty' }, 'No versions yet.')]));
    if (h.alerts.length) $('#versions').append(el('details', {}, el('summary', {}, 'All alerts', el('small', {}, String(h.alerts.length))), el('div', { class: 'alerts compact' }, h.alerts.map(alertNode))));
    $('#checks').replaceChildren(...(h.checks.length ? h.checks.map((c, i) => el('details', { open: i === 0 && !!c.steps },
      el('summary', {}, c.summary, el('small', {}, new Date(Number(c.sk.split('#')[1]) * 1000).toLocaleString() + (c.simulated ? ' · simulated' : ''))),
      c.steps ? el('ul', { class: 'steps-log' }, c.steps.map(s => el('li', {}, el('span', { class: 'step-name' }, s.step), stepText(s)))) : null)) : [el('p', { class: 'empty' }, 'No checks yet.')]));
  }

  /* ------------------------------------------------------------ buttons */

  $('#recheckBtn').addEventListener('click', async () => {
    if (!state.trip) return;
    const btn = $('#recheckBtn'); btn.disabled = true;
    try {
      const sim = $('#simulateToggle').checked ? (URL_SIM && /^[a-z]{1,20}$/.test(URL_SIM) && !/^(1|true|yes)$/.test(URL_SIM) ? URL_SIM : 'storm') : '';
      const r = await api('POST', '/trips/' + encodeURIComponent(state.id) + '/recheck' + (sim ? '?simulate=' + encodeURIComponent(sim) : ''));
      toast(r.status === 'already-checking' ? 'A check is already running.' : r.simulated ? 'Re-checking, with a simulated alert for the demo…' : 'Re-checking weather and local news…');
      state.trip.refreshing = true; renderChecked();
      state.timer && clearTimeout(state.timer); state.timer = setTimeout(poll, 2500);
    } catch (e) { toast(e.message, true); btn.disabled = false; }
  });

  // Email: the button opens a small form; an empty address uses the one saved with the trip
  function setMailForm(open) {
    $('#emailForm').hidden = !open; $('#emailBtn').setAttribute('aria-expanded', String(open));
    if (!open) return;
    const saved = state.trip && state.trip.meta.hasEmail;
    $('#emailTo').placeholder = saved ? 'Leave empty to use the address saved with this trip' : 'you@example.com';
    $('#emailHint').textContent = (saved ? 'This trip already has an address; a new one replaces it. ' : '') +
      'We also email you when the plan changes (at most 5 emails a day).';
    $('#emailTo').focus();
  }
  $('#emailBtn').addEventListener('click', () => setMailForm($('#emailForm').hidden));
  $('#emailCancel').addEventListener('click', () => setMailForm(false));
  $('#emailForm').addEventListener('submit', async ev => {
    ev.preventDefault();
    if (!state.trip) return;
    const to = $('#emailTo').value.trim();
    if (!to && !state.trip.meta.hasEmail) { toast('Enter an email address first.', true); $('#emailTo').focus(); return; }
    if (to && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) { toast('That email address looks invalid.', true); $('#emailTo').focus(); return; }
    const btn = $('#emailSend'); btn.disabled = true;
    try {
      await api('POST', '/trips/' + encodeURIComponent(state.id) + '/email', to ? { email: to } : {});
      toast('Sending the itinerary' + (to ? ' to ' + to : '') + '…');
      state.trip.meta.hasEmail = true;
      $('#emailTo').value = ''; setMailForm(false);
      clearTimeout(state.timer); state.timer = setTimeout(poll, 4000);
    } catch (e) { toast(e.message, true); }
    finally { setTimeout(() => { btn.disabled = false; }, 3000); }
  });

  // refresh right away when the tab comes back, instead of waiting for the slow poll
  document.addEventListener('visibilitychange', () => { if (!document.hidden && state.trip) poll(); });

  /* ------------------------------------------------------------ start */

  const startId = params.get('trip') || recall();
  if (startId && API) startTrip(startId, false);
})();
