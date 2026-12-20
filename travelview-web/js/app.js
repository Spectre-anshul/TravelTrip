(function () {
  const CFG = window.TRAVELVIEW || {};
  const API = (CFG.API_URL || '').replace(/\/$/, '');
  const $ = (s, r) => (r || document).querySelector(s);
  const el = window.tvEl;
  const params = new URLSearchParams(location.search);
  const DEMO = params.get('demo') === '1';

  // ---------- scenery and page effects ----------
  const heroScene = TVScene.create($('#heroScene'), 'dawn');
  TVScene.create($('#formScene'), 'dusk');
  if (CFG.HERO_VIDEO) {
    const v = $('#heroVideo'); v.src = CFG.HERO_VIDEO; v.hidden = false;
    v.play().catch(() => { v.hidden = true; });
  }
  const nav = $('#nav');
  let ticking = false;
  function onScroll() {
    if (ticking) return; ticking = true;
    requestAnimationFrame(() => {
      ticking = false;
      heroScene.setScroll(scrollY / innerHeight);
      const under = document.elementsFromPoint(innerWidth / 2, 60).find(n => n.matches && n.matches('section, footer'));
      nav.classList.toggle('solid', !!(under && (under.classList.contains('light') || under.tagName === 'FOOTER')));
    });
  }
  addEventListener('scroll', onScroll, { passive: true }); onScroll();
  const io = new IntersectionObserver(es => es.forEach(e => { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } }), { threshold: 0.12 });
  const observeReveals = r => (r || document).querySelectorAll('.reveal:not(.in)').forEach(n => io.observe(n));
  observeReveals();
  document.addEventListener('click', e => {
    const b = e.target.closest('[data-scroll]'); if (!b) return;
    const t = $(b.dataset.scroll); if (t) t.scrollIntoView({ behavior: 'smooth' });
  });

  // ---------- form ----------
  const form = $('#tripForm');
  const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  form.startDate.value = tomorrow; form.startDate.min = new Date().toISOString().slice(0, 10);
  let busy = false, current = null;

  function say(msg) { $('#progressText').textContent = msg; }
  function fail(msg) { const e = $('#formError'); e.textContent = msg; e.hidden = !msg; }
  function lock(on) { busy = on; $('#submitBtn').disabled = on; $('#progress').hidden = !on; }

  async function api(path, opts) {
    if (!API) throw new Error('API_URL is not set in js/config.js');
    const r = await fetch(API + path, opts);
    let body = null; try { body = await r.json(); } catch (e) { /* non-JSON */ }
    if (!r.ok) throw new Error((body && body.error) || ('Request failed (' + r.status + ')'));
    return body;
  }
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  form.addEventListener('submit', async ev => {
    ev.preventDefault(); if (busy) return; fail('');
    const f = new FormData(form);
    const body = {
      city: String(f.get('city')).trim(), country: String(f.get('country')).trim(),
      startDate: String(f.get('startDate')), days: Number(f.get('days')), budgetUsd: Number(f.get('budgetUsd')),
      email: String(f.get('email') || '').trim(), interests: f.getAll('interest')
    };
    if (!body.city || !body.country) return fail('Please enter a city and a country.');
    if (!body.startDate) return fail('Pick a start date.');
    if (!(body.budgetUsd > 0)) return fail('Budget must be above zero.');
    lock(true); say('Planning your trip…');
    try {
      let id;
      if (DEMO) { await sleep(900); current = demoTrip(body); return finish(current, true); }
      const created = await api('/trips', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      id = created.tripId; remember(id);
      const steps = ['Planning your trip…', 'Checking every place against a geocoder…', 'Saving your plan…'];
      for (let i = 0; i < 90; i++) {
        await sleep(CFG.POLL_MS || 2500); say(steps[Math.min(steps.length - 1, Math.floor(i / 3))]);
        const t = await api('/trips/' + id);
        if (t.meta.status === 'error') throw new Error('Could not generate this trip: ' + (t.meta.errorMessage || 'unknown error'));
        if (t.meta.status === 'ready') { current = t; return finish(t, true); }
      }
      throw new Error('This is taking longer than expected. Try again in a moment.');
    } catch (e) { fail(e.message); } finally { lock(false); }
  });

  function remember(id) { try { localStorage.setItem('tv_trip', id); } catch (e) { /* storage may be blocked */ } }
  function recall() { try { return localStorage.getItem('tv_trip'); } catch (e) { return null; } }

  // ---------- trip view ----------
  const fmtDate = d => new Date(d + 'T00:00:00Z').toLocaleDateString('en', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
  const ago = ts => { const s = Math.max(0, Date.now() / 1000 - ts); return s < 90 ? 'just now' : s < 5400 ? Math.round(s / 60) + ' min ago' : s < 129600 ? Math.round(s / 3600) + ' h ago' : Math.round(s / 86400) + ' d ago'; };

  function finish(t, scroll) {
    render(t);
    const sec = $('#trip'); sec.hidden = false; $('#navTrip').hidden = false;
    if (scroll) sec.scrollIntoView({ behavior: 'smooth' });
    // opening a trip may trigger a re-check on the server (stale > 30 min); follow it
    if (t.refreshing && !DEMO) followRefresh(t.tripId, t.meta.lastCheckAt);
  }

  function render(t) {
    current = t;
    const plan = t.plan && t.plan.plan, m = t.meta;
    if (!plan) return;
    $('#tripTitle').replaceChildren(el('span', { text: plan.destination.city + ', ' }), el('em', { text: plan.destination.country }));
    const total = plan.days.reduce((s, d) => s + d.places.reduce((a, p) => a + Number(p.costUsd || 0), 0), 0);
    $('#tripMeta').textContent = fmtDate(plan.days[0].date) + ' to ' + fmtDate(plan.days[plan.days.length - 1].date) + ' · ' + plan.days.length + ' days · budget $' + Number(m.budgetUsd) + ' · planned spend about $' + Math.round(total) + ' per person · plan v' + t.plan.version + (m.hasEmail ? '' : ' · no email set');
    if (plan.mock || DEMO) $('#tripKicker').textContent = DEMO ? 'Your trip · DEMO DATA, not from the API' : 'Your trip · generated without an AI model (mock mode)';
    else $('#tripKicker').textContent = 'Your trip';

    // alerts
    const al = $('#alerts'); al.replaceChildren();
    (t.alerts || []).slice(0, 4).forEach(a => {
      al.append(el('div', { class: 'alert sev' + a.severity }, [
        el('span', { class: 'dot' }),
        el('div', {}, [
          el('b', {}, [a.title, a.simulated ? el('span', { class: 'tag sim', text: 'Simulated' }) : el('span', { class: 'tag', text: a.kind })]),
          el('small', { text: (a.detail || '') + (a.source && a.source !== 'simulation' ? ' · ' + a.source : '') })
        ]),
        a.url ? el('a', { href: a.url, target: '_blank', rel: 'noopener noreferrer', text: 'Source ↗' }) : el('span')
      ]));
    });

    // what changed (latest plan version)
    const ch = $('#changes'); ch.replaceChildren();
    const log = (t.plan.changeLog || []);
    if (log.length) {
      ch.append(el('div', { class: 'changes-card' }, [
        el('h4', { text: 'What changed in v' + t.plan.version }),
        el('ul', {}, log.map(c => el('li', { text: c.type === 'swap'
          ? c.out + ' (' + fmtDate(c.fromDate) + ') swapped with ' + c.in + ' (' + fmtDate(c.toDate) + '): ' + c.reason
          : c.place + ' on ' + fmtDate(c.date) + ': ' + c.reason + ' (no indoor alternative)' })))
      ]));
    }

    // status line
    const sl = $('#statusLine'); sl.replaceChildren();
    const chk = (t.checks || []).find(c => c.status) || (t.checks || [])[0];
    if (chk) {
      sl.append(el('span', { class: 'ok', text: 'Last check ' + ago(chk.sk ? Number(String(chk.sk).split('#')[1]) : m.lastCheckAt) + ': ' + (chk.summary || '') }));
      Object.entries(chk.status || {}).forEach(([k, v]) => sl.append(el('span', { class: /^(ok|sent|fake)/.test(v) ? 'ok' : (/^(unavailable|failed)/.test(v) ? 'bad' : ''), text: k + ': ' + v })));
    }

    // days
    const tabs = $('#dayTabs'), days = $('#days'); tabs.replaceChildren(); days.replaceChildren();
    const flagged = new Set((t.alerts || []).filter(a => a.kind === 'weather' && a.date).map(a => a.date));
    const keep = Number(tabs.dataset.sel || 0);
    plan.days.forEach((d, i) => {
      const sel = i === Math.min(keep, plan.days.length - 1);
      tabs.append(el('button', { class: 'day-tab' + (flagged.has(d.date) ? ' flag' : ''), role: 'tab', 'aria-selected': sel ? 'true' : 'false', type: 'button', onclick: () => pick(i) }, ['Day ' + (i + 1), el('small', { text: fmtDate(d.date) })]));
      const sec = el('section', { class: sel ? 'on' : '', role: 'tabpanel' }, [
        el('h3', { class: 'day-theme', text: d.theme || ('Day ' + (i + 1)) }),
        el('div', { class: 'places' }, d.places.map(p => placeCard(p, plan.destination.city)))
      ]);
      days.append(sec);
    });
    window.TVWorld && TVWorld.setTrip(t);
  }

  function pick(i) {
    const tabs = $('#dayTabs'); tabs.dataset.sel = i;
    [...tabs.children].forEach((b, k) => b.setAttribute('aria-selected', k === i ? 'true' : 'false'));
    [...$('#days').children].forEach((s, k) => s.classList.toggle('on', k === i));
  }

  const photoIO = new IntersectionObserver(es => es.forEach(e => {
    if (!e.isIntersecting) return; photoIO.unobserve(e.target);
    const n = e.target; TVData.wikiSearch(n.dataset.q).then(w => {
      if (!w) return;
      if (w.thumb) { const img = el('img', { alt: n.dataset.name, loading: 'lazy' }); img.onload = () => img.classList.add('in'); img.src = w.thumb; n.prepend(img); }
      const link = n.parentElement.querySelector('.wiki-link');
      if (link) link.replaceChildren('Photo and background: ', el('a', { href: w.url, target: '_blank', rel: 'noopener noreferrer', text: 'Wikipedia' }));
    });
  }), { rootMargin: '200px' });

  function placeCard(p, city) {
    const photo = el('div', { class: 'photo', 'data-q': p.name + ' ' + city, 'data-name': p.name }, [
      el('span', { class: 'badge' + (p.indoor ? '' : ' out'), text: p.indoor ? 'Indoor' : 'Outdoor' }),
      p.startTime ? el('span', { class: 'time', text: p.startTime }) : null
    ]);
    photoIO.observe(photo);
    return el('article', { class: 'place' }, [
      photo,
      el('div', { class: 'pbody' }, [
        el('h4', { text: p.name }),
        el('div', { class: 'meta' }, [
          p.category ? el('span', { text: p.category }) : null,
          p.durationMin ? el('span', { text: p.durationMin + ' min' }) : null,
          p.costUsd != null ? el('span', { text: '$' + p.costUsd }) : null,
          el('span', { class: 'verified' + (p.verified === false ? ' no' : ''), text: p.verified === false ? 'location unverified' : (p.verified ? 'location verified' : '') })
        ]),
        p.why ? el('p', { text: p.why }) : null,
        p.changeNote ? el('div', { class: 'note moved', text: p.changeNote }) : null,
        p.advisory ? el('div', { class: 'note adv', text: p.advisory }) : null,
        p.localTip ? el('div', { class: 'note tip', text: 'Local tip: ' + p.localTip }) : null,
        p.winterNote ? el('div', { class: 'note', text: p.winterNote }) : null,
        el('div', { class: 'wiki-link' })
      ])
    ]);
  }

  // ---------- re-evaluate ----------
  $('#recheckBtn').addEventListener('click', async () => {
    if (!current) return;
    const btn = $('#recheckBtn'), sim = $('#simulateToggle').checked;
    btn.disabled = true; btn.textContent = 'Checking weather and news…';
    try {
      if (DEMO) { await sleep(1200); current = demoRecheck(current, sim); render(current); return; }
      const before = current.meta.lastCheckAt || 0;
      const r = await api('/trips/' + current.tripId + '/recheck' + (sim ? '?simulate=1' : ''), { method: 'POST' });
      if (r.status === 'already-checking') btn.textContent = 'A check is already running…';
      await followRefresh(current.tripId, before);
    } catch (e) { alert(e.message); }
    finally { btn.disabled = false; btn.textContent = 'Re-evaluate now'; }
  });

  async function followRefresh(id, before) {
    const btn = $('#recheckBtn'); btn.disabled = true; btn.textContent = 'Checking weather and news…';
    try {
      for (let i = 0; i < 40; i++) {
        await sleep(CFG.POLL_MS || 2500);
        const t = await api('/trips/' + id);
        if (!t.refreshing && (t.meta.lastCheckAt || 0) !== before) { render(t); return; }
        if (!t.refreshing && i > 4) { render(t); return; }
      }
    } finally { btn.disabled = false; btn.textContent = 'Re-evaluate now'; }
  }

  // ---------- resume, demo ----------
  async function boot() {
    if (DEMO) { const b = el('div', { style: 'position:fixed;z-index:99;top:84px;right:16px;background:#7a3dd6;color:#fff;padding:6px 12px;border-radius:99px;font:600 12px Inter,sans-serif', text: 'DEMO MODE · sample data' }); document.body.append(b); form.city.value = 'Oslo'; form.country.value = 'Norway'; return; }
    const id = params.get('trip') || recall();
    if (!id || !API) return;
    try {
      const t = await api('/trips/' + id);
      if (t.meta.status === 'ready') { finish(t, false); }
    } catch (e) { /* trip may have expired; ignore */ }
  }

  function demoTrip(body) {
    const d0 = new Date(body.startDate + 'T00:00:00Z'), day = n => new Date(d0.getTime() + n * 86400000).toISOString().slice(0, 10);
    const P = (id, name, lat, lon, t, indoor, cat, why, tip, w) => ({ id, name, lat, lon, startTime: t, durationMin: 90, costUsd: 12, indoor, category: cat, why, localTip: tip, winterNote: w, verified: true });
    return {
      tripId: 'demo', refreshing: false,
      meta: { status: 'ready', budgetUsd: body.budgetUsd, hasEmail: !!body.email, lastCheckAt: Math.floor(Date.now() / 1000) },
      plan: { version: 1, changeLog: [], plan: { destination: { city: 'Oslo', country: 'Norway', lat: 59.9139, lon: 10.7522 }, days: [
        { date: day(0), theme: 'Harbour and fjord light', places: [
          P('d1p1', 'Vigeland Sculpture Park', 59.9270, 10.7006, '09:30', false, 'nature', 'Open-air sculptures, striking under snow.', 'Go before 11:00 for clear paths.', 'Daylight is short, so outdoor stops are placed before 15:00.'),
          P('d1p2', 'Mathallen Oslo', 59.9227, 10.7527, '13:00', true, 'food', 'Indoor food hall.', 'Go at 13:30 to avoid the lunch queue.', 'Indoor stop, good in cold or wet weather.'),
          P('d1p3', 'Oslo Opera House', 59.9075, 10.7530, '15:30', false, 'landmark', 'Walk on the sloping marble roof.', 'Wear grippy shoes when icy.', 'Daylight is short, so outdoor stops are placed before 15:00.')] },
        { date: day(1), theme: 'Museums and history', places: [
          P('d2p1', 'Munch Museum', 59.9060, 10.7550, '09:30', true, 'culture', 'Home of The Scream.', 'Book a timed ticket online.', 'Indoor stop, good in cold or wet weather.'),
          P('d2p2', 'Fram Museum', 59.9033, 10.6998, '13:00', true, 'culture', 'Polar exploration ships.', 'Allow two hours.', 'Indoor stop, good in cold or wet weather.'),
          P('d2p3', 'Akershus Fortress', 59.9071, 10.7366, '15:30', false, 'landmark', 'Medieval fortress over the harbour.', 'Grounds are free to walk.', 'Daylight is short, so outdoor stops are placed before 15:00.')] }
      ] } },
      alerts: [], checks: [{ sk: 'CHECK#' + String(Math.floor(Date.now() / 1000)).padStart(12, '0'), summary: 'plan generated', status: { weather: 'ok', news: 'ok (demo)' } }]
    };
  }
  function demoRecheck(t, sim) {
    const n = JSON.parse(JSON.stringify(t)), days = n.plan.plan.days;
    if (!sim) { n.checks.unshift({ sk: 'CHECK#' + String(Math.floor(Date.now() / 1000)).padStart(12, '0'), summary: '0 new alert(s), 0 swap(s)', status: { weather: 'ok (demo)', news: 'ok (demo)' } }); return n; }
    const a = days[0].places[0], b = days[1].places[0], at = a.startTime, bt = b.startTime;
    days[0].places[0] = b; days[1].places[0] = a; b.startTime = at; a.startTime = bt;
    b.movedFrom = days[1].date; a.movedFrom = days[0].date;
    b.changeNote = 'Moved here from ' + days[1].date + ': news: simulated incident'; a.changeNote = 'Moved to ' + days[1].date + ' for better conditions';
    n.plan.version = 2; n.plan.changeLog = [{ type: 'swap', fromDate: days[0].date, toDate: days[1].date, out: a.name, in: b.name, reason: 'news: SIMULATED incident' }];
    n.alerts.unshift({ kind: 'news', severity: 3, simulated: true, title: 'SIMULATED: major incident reported in central Oslo', detail: 'Demo alert injected with the simulate switch. Not real news.', source: 'simulation' });
    n.checks.unshift({ sk: 'CHECK#' + String(Math.floor(Date.now() / 1000)).padStart(12, '0'), summary: '1 new alert(s), 1 swap(s)', status: { weather: 'ok (demo)', news: 'ok (demo)', simulation: 'fake severity-3 alert injected' } });
    return n;
  }
  boot();
  window.TV = { render: t => { finish(t, false); }, demoTrip, demoRecheck };
})();
