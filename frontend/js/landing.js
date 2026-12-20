(function () {
  'use strict';
  var $ = function (s, c) { return (c || document).querySelector(s); };
  var $$ = function (s, c) { return Array.prototype.slice.call((c || document).querySelectorAll(s)); };
  var clamp = function (x, a, b) { return Math.min(b === undefined ? 1 : b, Math.max(a === undefined ? 0 : a, x)); };
  var seg = function (p, a, b) { return clamp((p - a) / (b - a)); };
  var eo = function (t) { return 1 - Math.pow(1 - t, 3); };
  var eio = function (t) { return t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; };
  var lerp = function (a, b, t) { return a + (b - a) * t; };
  var reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;

  var track = $('#track'), sA = $('#sA'), sB = $('#sB'), sC = $('#sC'), sD = $('#sD');
  var heroFx = $('#heroFx'), heroText = $('#heroText'), partners = $('#partners'), nav = $('.nav');
  var glHeroC = $('#glHero'), glDuskC = $('#glDusk'), glHero = null, glDusk = null;
  var bHead = $('#bHead'), tickets = $$('.ticket'), press = $('#press');
  var wipe = $('#wipe'), cHead = $('#cHead'), steps = $('#steps'), stepEls = $$('.step'), cloudC = $('#cloudC');
  var duskWrap = $('.dusk-wrap'), card = $('#dCard');
  var counters = $$('.ticket strong');

  /* Scroll story adapted from the Hanami Hollow design: a sticky stage whose scenes are driven by
     scroll progress over #track. The trip dashboard follows #track in normal page flow. */
  /* timeline (progress 0..1 over the sticky track) */
  var T = { valleyOut: [0.0, 0.15], bIn: [0.115, 0.205], wipe: [0.34, 0.56], steps: [0.60, 0.80], dIn: [0.80, 0.945], card: [0.925, 0.99] };

  var vw, vh, maxScroll, H, y0, y1, sw0, sw1, maxTx;
  var WVB = 1800; // wipe viewBox height
  function measure() {
    vw = innerWidth; vh = innerHeight;
    maxScroll = Math.max(1, track.offsetHeight - vh);
    H = wipe.offsetHeight;
    var peek = vh * 0.15;
    y0 = vh - peek - (200 / WVB) * H;          // dome apex peeks above the bottom edge
    y1 = -((1740 / WVB) * H) - 24;             // last hanging petals clear the top
    var coverStart = -((480 / WVB) * H);        // side edge of canopy has left the bottom... (top edge above viewport top)
    var coverEnd = vh - (1560 / WVB) * H;       // bottom edge still below viewport bottom
    var travel = y0 - y1;
    var t0 = (y0 - coverStart) / travel, t1 = (y0 - coverEnd) / travel;
    var mid = (t0 + t1) / 2, half = Math.max((t1 - t0) / 2, 0.004);
    sw0 = T.wipe[0] + (T.wipe[1] - T.wipe[0]) * (mid - half * 0.9);
    sw1 = T.wipe[0] + (T.wipe[1] - T.wipe[0]) * (mid + half * 0.9);
    var last = stepEls[stepEls.length - 1], first = stepEls[0];
    maxTx = last.offsetLeft - first.offsetLeft;
    petalsResize();
  }

  var target = 0, cur = 0, lastCur = -1, mx = 0, my = 0, smx = 0, smy = 0;
  function onScroll() { target = clamp(scrollY / maxScroll); }

  var lastText = [];
  function setCounters(k) {
    counters.forEach(function (el, i) {
      var to = parseFloat(el.dataset.to), dec = parseInt(el.dataset.dec, 10);
      var v = (to * k).toFixed(dec) + (el.dataset.suf || '');
      if (lastText[i] !== v) { el.textContent = v; lastText[i] = v; }
    });
  }

  function render(p) {
    /* A — the camera glides forward: foreground flowers rush past, the scene dissolves into the page */
    var dl = eio(seg(p, T.valleyOut[0], T.valleyOut[1]));
    dolly = dl;
    var ht = seg(p, 0, 0.1);
    heroText.style.opacity = 1 - ht;
    heroText.style.transform = 'translate3d(0,' + (-ht * 80) + 'px,0)';
    heroText.style.filter = ht > 0.001 ? 'blur(' + (ht * 10).toFixed(1) + 'px)' : 'none';
    partners.style.opacity = 1 - seg(p, 0, 0.05);
    heroFx.style.opacity = 1 - seg(p, 0.10, 0.175);
    sA.style.visibility = p > 0.2 ? 'hidden' : 'visible';
    nav.classList.toggle('onwhite', (p > 0.12 && p < 0.86) || pastStory());

    /* B — stat tickets count up as they arrive */
    var bi = eo(seg(p, T.bIn[0], T.bIn[1]));
    bHead.style.opacity = bi;
    bHead.style.transform = 'translate3d(0,' + ((1 - bi) * 46) + 'px,0)';
    bHead.style.filter = bi < 0.999 ? 'blur(' + ((1 - bi) * 8).toFixed(1) + 'px)' : 'none';
    tickets.forEach(function (el, i) {
      var t = eo(seg(p, 0.13 + i * 0.016, 0.225 + i * 0.016));
      el.style.opacity = t;
      el.style.transform = 'translate3d(0,' + ((1 - t) * 90) + 'px,0) rotate(' + ((1 - t) * (i % 2 ? 5 : -5)) + 'deg)';
    });
    setCounters(eo(seg(p, 0.14, 0.32)));
    var pr = eo(seg(p, 0.23, 0.31));
    press.style.opacity = pr; press.style.transform = 'translate3d(0,' + ((1 - pr) * 24) + 'px,0)';
    var bOut = 1 - seg(p, sw0, sw1);
    sB.style.opacity = bOut;
    sB.style.transform = 'translate3d(0,' + (-seg(p, 0.22, sw1) * 7) + 'vh,0)';
    sB.style.visibility = bOut <= 0 ? 'hidden' : 'visible';

    /* canopy: peeks up under the tickets, then sweeps through the screen */
    var wy;
    if (p < T.wipe[0]) {
      var pk = eo(seg(p, 0.22, 0.32));
      wy = lerp(vh + 8, y0, pk);
    } else {
      wy = lerp(y0, y1, seg(p, T.wipe[0], T.wipe[1]));
    }
    wipe.style.transform = 'translate3d(0,' + wy.toFixed(1) + 'px,0)';
    wipe.style.visibility = (p > T.wipe[1] + 0.01 || p < 0.2) ? 'hidden' : 'visible';

    /* C — steps slide sideways, numbers light up as they arrive */
    var cOp = seg(p, sw0, sw1);
    sC.style.opacity = cOp;
    sC.style.visibility = (cOp <= 0 || p > T.dIn[1] + 0.02) ? 'hidden' : 'visible';
    var ch = eo(seg(p, sw1, sw1 + 0.06));
    cHead.style.opacity = ch;
    cHead.style.transform = 'translate3d(0,' + ((1 - ch) * 40) + 'px,0)';
    var sp = seg(p, T.steps[0], T.steps[1]);
    var tx = -sp * maxTx;
    steps.style.transform = 'translate3d(' + tx.toFixed(1) + 'px,0,0)';
    var a = sp * (stepEls.length - 1);
    stepEls.forEach(function (el, i) {
      var k = clamp(1 - Math.abs(a - i) * 1.15);
      var rising = (i === 0) ? 1 : eo(seg(p, sw1 - 0.01, sw1 + 0.07));
      el.firstElementChild.style.color = 'color-mix(in srgb,#2f5a0a ' + Math.round(k * 100) + '%,#b9dc4e)';
      el.lastElementChild.style.opacity = (0.3 + 0.7 * k) * rising;
    });
    cloudC.style.transform = 'translate3d(' + (-sp * 16) + 'vw,' + (sp * 4) + 'vh,0)';

    /* D — twilight lake rises in; card fades up */
    var d = eio(seg(p, T.dIn[0], T.dIn[1]));
    sD.style.transform = 'translate3d(0,' + ((1 - d) * 100) + '%,0)';
    duskWrap.style.transform = 'translate3d(0,' + ((1 - d) * -12) + 'vh,0) scale(' + (1 + (1 - d) * 0.1 + seg(p, 0.945, 1) * 0.03) + ')';
    dduskOn = d > 0;
    sD.style.visibility = d <= 0 ? 'hidden' : 'visible';
    var ct = eo(seg(p, T.card[0], T.card[1]));
    card.style.opacity = ct;
    card.style.transform = 'translate(-50%,-50%) translate3d(0,' + ((1 - ct) * 44) + 'px,0)';
    card.style.filter = ct < 0.999 ? 'blur(' + ((1 - ct) * 10).toFixed(1) + 'px)' : 'none';
  }

  /* ---------- pointer + layer placement ---------- */
  var dolly = 0, dduskOn = false;
  addEventListener('pointermove', function (e) {
    mx = (e.clientX / vw - 0.5) * 2; my = (e.clientY / vh - 0.5) * 2;
  }, { passive: true });
  function sizeGL() {
    var d = Math.min(devicePixelRatio || 1, vw < 700 ? 1.5 : 1.25);
    if (glHero) glHero.resize(vw, vh, d);
    if (glDusk) glDusk.resize(vw, vh, d);
  }
  function initGL() {
    if (!window.HanamiGL) return;
    try { glHero = HanamiGL.create(glHeroC, 0, 'assets/scene.jpg'); glDusk = HanamiGL.create(glDuskC, 1, 'assets/scene.jpg'); } catch (e) { glHero = glDusk = null; }
  }
  var rt = 0;
  function onResize() {
    clearTimeout(rt);
    sizeGL();
  }

  /* ---------- petals ---------- */
  var cv = $('#petals'), cx = cv.getContext('2d'), petals = [], dpr = 1, scrollDelta = 0, lastScrollY = 0;
  function petalsResize() {
    dpr = Math.min(2, devicePixelRatio || 1);
    cv.width = vw * dpr; cv.height = vh * dpr;
    var n = reduce ? 0 : (vw < 700 ? 26 : 56);
    while (petals.length < n) petals.push(newPetal(true));
    petals.length = n;
  }
  function newPetal(init) {
    return {
      x: Math.random() * vw, y: init ? Math.random() * vh : -20 - Math.random() * 80,
      s: 5 + Math.random() * 8, vy: 0.35 + Math.random() * 0.8, vx: 0.2 + Math.random() * 0.6,
      ph: Math.random() * 6.28, sw: 0.6 + Math.random() * 1.2, r: Math.random() * 6.28, vr: (Math.random() - 0.5) * 0.04,
      c: ['#f7a9c9', '#fbc3d9', '#f48fb8', '#ffd7e6'][Math.floor(Math.random() * 4)], a: 0.55 + Math.random() * 0.4
    };
  }
  function drawPetals(t) {
    cx.setTransform(dpr, 0, 0, dpr, 0, 0);
    cx.clearRect(0, 0, vw, vh);
    var push = clamp(scrollDelta * 0.5, -40, 40);
    for (var i = 0; i < petals.length; i++) {
      var q = petals[i];
      q.ph += 0.012 * q.sw;
      q.x += q.vx + Math.sin(q.ph) * 0.9;
      q.y += q.vy - push * (0.25 + q.s / 40);
      q.r += q.vr;
      if (q.y > vh + 20 || q.x > vw + 30 || q.y < -120) { var n = newPetal(false); if (q.y < -120) n.y = vh + 10; petals[i] = n; continue; }
      cx.save();
      cx.translate(q.x, q.y); cx.rotate(q.r); cx.scale(1, 0.55 + 0.45 * Math.cos(q.ph * 1.3));
      cx.globalAlpha = q.a; cx.fillStyle = q.c;
      cx.beginPath();
      cx.moveTo(0, -q.s); cx.bezierCurveTo(q.s * 0.9, -q.s * 0.7, q.s * 0.7, q.s * 0.7, 0, q.s * 0.9);
      cx.bezierCurveTo(-q.s * 0.7, q.s * 0.7, -q.s * 0.9, -q.s * 0.7, 0, -q.s);
      cx.fill(); cx.restore();
    }
  }

  /* ---------- loop ---------- */
  function frame(t) {
    var dy = scrollY - lastScrollY; lastScrollY = scrollY;
    scrollDelta += (dy - scrollDelta) * 0.2;
    onScroll();
    cur = reduce ? target : cur + (target - cur) * 0.12;
    if (Math.abs(target - cur) < 0.00004) cur = target;
    if (cur !== lastCur) { render(cur); lastCur = cur; }
    smx += (mx - smx) * 0.06; smy += (my - smy) * 0.06;
    if (cur < 0.19) { lastCur = -1; }
    var tt = t / 1000;
    if (glHero && cur < 0.19) glHero.draw(tt, dolly);
    var stageOnScreen = scrollY < maxScroll + vh;
    if (glDusk && cur > 0.76 && stageOnScreen) glDusk.draw(tt, seg(cur, 0.945, 1) * 0.3);
    var past = pastStory();
    if (past !== wasPast) { wasPast = past; document.body.classList.toggle('past-story', past); nav.classList.toggle('onwhite', past || (cur > 0.12 && cur < 0.86)); }
    drawPetals(t);
    requestAnimationFrame(frame);
  }

  /* ---------- nav / buttons jump to a point on the timeline ---------- */
  function go(p, instant) { scrollTo({ top: p * maxScroll, behavior: reduce || instant ? 'auto' : 'smooth' }); }
  function pastStory() { return scrollY > maxScroll + vh * 0.55; }
  var wasPast = null;
  document.addEventListener('click', function (e) {
    var a = e.target.closest('[data-go]'); if (!a) return;
    e.preventDefault();
    go(parseFloat(a.getAttribute('data-go')));
  });
  window.TTLanding = { go: go, pastStory: pastStory };

  addEventListener('resize', function () { measure(); lastCur = -1; onResize(); });
  initGL(); measure(); sizeGL(); onScroll(); cur = target; render(cur); lastCur = cur;
  requestAnimationFrame(frame);
})();
