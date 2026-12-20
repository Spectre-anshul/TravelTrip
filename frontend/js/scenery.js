/* Procedural animated winter scenery (canvas 2D). No images or video needed.
   TVScene.create(canvas, 'dawn' | 'dusk') -> { setScroll(0..1), destroy() } */
(function () {
  const PALETTES = {
    dawn: {
      sky: [[0, '#08183a'], [0.42, '#37479a'], [0.72, '#d58aa4'], [1, '#ffd3a3']],
      glow: { x: 0.66, y: 0.58, r: 0.6, c: '255,196,150' },
      layers: ['#8c97d0', '#6372b8', '#3f4e93', '#202e66'],
      mist: '255,220,200', forest: '#0a1230', stars: 0.35, aurora: [[110, 255, 200], [120, 170, 255], [190, 130, 255]], auroraAlpha: 0.32
    },
    dusk: {
      sky: [[0, '#040a20'], [0.5, '#132858'], [0.86, '#3d65a8'], [1, '#8fb6e6']],
      glow: { x: 0.22, y: 0.5, r: 0.4, c: '190,220,255' },
      layers: ['#5873b0', '#3a5894', '#243c70', '#13224c'],
      mist: '150,185,235', forest: '#050a1e', stars: 1, aurora: [[80, 230, 200], [90, 170, 255], [160, 120, 255]], auroraAlpha: 0.3
    }
  };

  function rng(seed) { let a = seed >>> 0; return () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }

  function ridge(width, seed, octaves) {
    const r = rng(seed), out = new Float32Array(width + 1);
    const lattices = [];
    for (let o = 0; o < octaves; o++) { const n = 4 * (2 ** o) + 2; lattices.push(Array.from({ length: n }, r)); }
    const smooth = t => t * t * (3 - 2 * t);
    for (let x = 0; x <= width; x++) {
      let v = 0, amp = 1, sum = 0;
      for (let o = 0; o < octaves; o++) {
        const L = lattices[o], f = (x / width) * (L.length - 2), i = Math.floor(f), t = smooth(f - i);
        v += (L[i] * (1 - t) + L[i + 1] * t) * amp; sum += amp; amp *= 0.5;
      }
      out[x] = v / sum;
    }
    return out;
  }

  function create(canvas, paletteName) {
    const P = PALETTES[paletteName] || PALETTES.dawn;
    const ctx = canvas.getContext('2d');
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let W = 0, H = 0, dpr = 1, layers = [], clouds = [], stars = [], flakes = [], raf = 0, visible = true, destroyed = false;
    let mx = 0, my = 0, tx = 0, ty = 0, scroll = 0;
    const aur = document.createElement('canvas'), actx = aur.getContext('2d');

    function build() {
      dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      W = Math.max(320, canvas.clientWidth); H = Math.max(320, canvas.clientHeight);
      canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
      aur.width = Math.ceil(W / 5); aur.height = Math.ceil(H / 5);
      const bases = [0.56, 0.64, 0.73, 0.84], amps = [0.34, 0.26, 0.19, 0.13], par = [8, 18, 34, 58], sc = [30, 70, 130, 210];
      layers = P.layers.map((color, k) => {
        const cw = Math.round(W * 1.3), c = document.createElement('canvas');
        c.width = Math.round(cw * dpr); c.height = Math.round(H * dpr);
        const g = c.getContext('2d'); g.scale(dpr, dpr);
        let heights = ridge(cw, 11 + k * 7, k < 2 ? 6 : 4);
        if (k < 2) heights = heights.map(v => Math.pow(1 - Math.abs(2 * v - 1), 0.9));
        const base = H * bases[k], amp = H * amps[k];
        const yAt = x => base - heights[Math.min(cw, Math.max(0, Math.round(x)))] * amp;
        g.beginPath(); g.moveTo(0, H);
        for (let x = 0; x <= cw; x += 3) g.lineTo(x, yAt(x));
        g.lineTo(cw, H); g.closePath();
        const grad = g.createLinearGradient(0, base - amp, 0, H);
        grad.addColorStop(0, color); grad.addColorStop(1, shade(color, -0.18));
        g.fillStyle = grad; g.fill();
        // snow on the high parts
        g.save(); g.clip();
        const sg = g.createLinearGradient(0, base - amp, 0, base - amp * (k < 2 ? 0.55 : 0.3));
        sg.addColorStop(0, 'rgba(255,255,255,' + [0.5, 0.62, 0.7, 0.6][k] + ')'); sg.addColorStop(1, 'rgba(255,255,255,0)');
        g.fillStyle = sg; g.fillRect(0, 0, cw, H);
        // mist at the foot of each layer
        const mg = g.createLinearGradient(0, base - amp * 0.2, 0, H);
        mg.addColorStop(0, 'rgba(' + P.mist + ',0)'); mg.addColorStop(1, 'rgba(' + P.mist + ',' + (0.35 - k * 0.07) + ')');
        g.fillStyle = mg; g.fillRect(0, 0, cw, H);
        g.restore();
        return { c, par: par[k], sc: sc[k], cw };
      });
      // forest in front
      const fcw = Math.round(W * 1.3), fc = document.createElement('canvas');
      fc.width = Math.round(fcw * dpr); fc.height = Math.round(H * dpr);
      const fg = fc.getContext('2d'); fg.scale(dpr, dpr);
      const fr = rng(99); fg.fillStyle = P.forest;
      fg.fillRect(0, H * 0.93, fcw, H * 0.07 + 2);
      for (let x = -10; x < fcw + 10; x += 9 + fr() * 16) {
        const h = H * (0.07 + fr() * 0.12), w = h * (0.3 + fr() * 0.12), y = H * 0.95;
        for (let t = 0; t < 4; t++) {
          const ty = y - h * (t / 4) * 0.82, tw = w * (1 - t * 0.2);
          fg.beginPath(); fg.moveTo(x - tw, ty); fg.lineTo(x, ty - h * 0.36); fg.lineTo(x + tw, ty); fg.closePath(); fg.fill();
        }
        fg.fillStyle = 'rgba(255,255,255,0.10)';
        fg.beginPath(); fg.moveTo(x - w * 0.3, y - h * 0.62); fg.lineTo(x, y - h * 1.0); fg.lineTo(x + w * 0.3, y - h * 0.62); fg.closePath(); fg.fill();
        fg.fillStyle = P.forest;
      }
      layers.push({ c: fc, par: 90, sc: 300, cw: fcw });

      const r = rng(5);
      clouds = Array.from({ length: 5 }, (_, i) => ({ x: r() * W * 1.4, y: H * (0.12 + r() * 0.3), s: 0.7 + r() * 1.1, v: 6 + r() * 10, a: 0.10 + r() * 0.12 }));
      stars = Array.from({ length: Math.round(110 * P.stars) }, () => ({ x: r() * W, y: r() * H * 0.5, r: 0.4 + r() * 1.2, p: r() * 6 }));
      flakes = Array.from({ length: Math.round(Math.min(260, W / 6)) }, () => makeFlake(r, true));
    }
    function makeFlake(r, anywhere) { return { x: r() * W, y: anywhere ? r() * H : -10, z: 0.4 + r() * 1.1, p: r() * 6, v: 18 + r() * 40 }; }
    function shade(hex, amt) {
      const n = parseInt(hex.slice(1), 16); let r = n >> 16, g = (n >> 8) & 255, b = n & 255;
      const f = v => Math.max(0, Math.min(255, Math.round(v + 255 * amt)));
      return 'rgb(' + f(r) + ',' + f(g) + ',' + f(b) + ')';
    }

    let last = 0, time = 0;
    function frame(now) {
      raf = 0; if (destroyed) return;
      const dt = Math.min(0.05, (now - last) / 1000 || 0.016); last = now;
      if (!reduce) time += dt;
      tx += (mx - tx) * 0.04; ty += (my - ty) * 0.04;
      draw(dt);
      if (visible && !reduce && !document.hidden) raf = requestAnimationFrame(frame);
    }

    function draw(dt) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const sky = ctx.createLinearGradient(0, 0, 0, H);
      P.sky.forEach(s => sky.addColorStop(s[0], s[1]));
      ctx.fillStyle = sky; ctx.fillRect(0, 0, W, H);

      // stars
      if (P.stars) for (const s of stars) {
        ctx.fillStyle = 'rgba(255,255,255,' + (0.35 + 0.5 * Math.abs(Math.sin(time * 0.8 + s.p))) * P.stars + ')';
        ctx.fillRect(s.x - tx * 6, s.y, s.r, s.r);
      }
      // glow (sun or moon)
      const gl = P.glow, gx = gl.x * W - tx * 14, gy = gl.y * H - scroll * 60;
      const rg = ctx.createRadialGradient(gx, gy, 0, gx, gy, gl.r * Math.max(W, H));
      rg.addColorStop(0, 'rgba(' + gl.c + ',0.95)'); rg.addColorStop(0.3, 'rgba(' + gl.c + ',0.36)'); rg.addColorStop(1, 'rgba(' + gl.c + ',0)');
      ctx.fillStyle = rg; ctx.fillRect(0, 0, W, H);

      // aurora, drawn small and scaled up so it is soft and cheap
      const aw = aur.width, ah = aur.height;
      actx.clearRect(0, 0, aw, ah); actx.globalCompositeOperation = 'lighter';
      P.aurora.forEach((col, i) => {
        const base = ah * (0.2 + i * 0.1), t = time * (0.18 + i * 0.07);
        const g = actx.createLinearGradient(0, 0, 0, ah * 0.5);
        g.addColorStop(0, 'rgba(' + col + ',0)'); g.addColorStop(0.35, 'rgba(' + col + ',' + P.auroraAlpha + ')'); g.addColorStop(1, 'rgba(' + col + ',0)');
        actx.fillStyle = g;
        for (let x = 0; x < aw; x += 2) {
          const y = base + Math.sin(x * 0.045 + t * 3 + i) * ah * 0.07 + Math.sin(x * 0.017 - t * 2) * ah * 0.09;
          const h = ah * (0.28 + 0.14 * Math.sin(x * 0.03 + t * 4 + i * 2));
          actx.save(); actx.translate(0, y - ah * 0.1); actx.fillRect(x, 0, 2, h); actx.restore();
        }
      });
      actx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = paletteName === 'dusk' ? 1 : 0.8;
      ctx.drawImage(aur, 0, -scroll * 40, W, H);
      ctx.globalAlpha = 1;

      // clouds
      for (const c of clouds) {
        c.x += c.v * dt; if (c.x > W + 260) c.x = -260;
        const cx = c.x - tx * 10, cy = c.y - scroll * 30;
        for (let k = 0; k < 5; k++) {
          const rr = (60 + k * 22) * c.s, ox = (k - 2) * 46 * c.s, oy = Math.sin(k * 1.7) * 10 * c.s;
          const cg = ctx.createRadialGradient(cx + ox, cy + oy, 0, cx + ox, cy + oy, rr);
          cg.addColorStop(0, 'rgba(255,240,235,' + c.a + ')'); cg.addColorStop(1, 'rgba(255,240,235,0)');
          ctx.fillStyle = cg; ctx.fillRect(cx + ox - rr, cy + oy - rr, rr * 2, rr * 2);
        }
      }

      // mountain layers with mouse and scroll parallax
      for (const L of layers) {
        const margin = (L.cw - W) / 2;
        const x = -margin - tx * L.par - Math.sin(time * 0.05) * 6;
        const y = -scroll * L.sc * 0.25 + ty * L.par * 0.2;
        ctx.drawImage(L.c, 0, 0, L.c.width, L.c.height, x, y, L.cw, H);
      }

      // snow
      for (const f of flakes) {
        f.y += f.v * f.z * dt; f.x += (Math.sin(time * 0.6 + f.p) * 14 + 8) * f.z * dt;
        if (f.y > H + 10) { f.y = -10; f.x = Math.random() * W; }
        if (f.x > W + 10) f.x = -10;
        const a = Math.min(1, 0.35 + f.z * 0.4);
        ctx.fillStyle = 'rgba(255,255,255,' + a + ')';
        ctx.beginPath(); ctx.arc(f.x - tx * 20 * f.z, f.y, 0.9 + f.z * 1.5, 0, 6.283); ctx.fill();
      }
    }

    function start() { if (!raf && !destroyed) { last = performance.now(); raf = requestAnimationFrame(frame); } }
    const onMove = e => { mx = (e.clientX / innerWidth - 0.5) * 2; my = (e.clientY / innerHeight - 0.5) * 2; };
    const onResize = () => { clearTimeout(onResize.t); onResize.t = setTimeout(() => { build(); draw(0); }, 150); };
    const io = new IntersectionObserver(es => { visible = es[0].isIntersecting; if (visible) start(); }, { threshold: 0 });
    const onVis = () => { if (!document.hidden) start(); };
    build(); draw(0);
    if (!reduce) { window.addEventListener('pointermove', onMove, { passive: true }); start(); }
    window.addEventListener('resize', onResize); document.addEventListener('visibilitychange', onVis); io.observe(canvas);

    return {
      setScroll(p) { scroll = Math.max(0, Math.min(1, p)); if (reduce) draw(0); },
      destroy() { destroyed = true; cancelAnimationFrame(raf); io.disconnect(); window.removeEventListener('pointermove', onMove); window.removeEventListener('resize', onResize); document.removeEventListener('visibilitychange', onVis); }
    };
  }
  window.TVScene = { create };
})();
