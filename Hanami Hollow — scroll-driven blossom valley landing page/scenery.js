/* Procedural painterly scenery for Hanami Hollow.
   Everything is generated as inline SVG so the page ships with no image files. */
(function () {
  'use strict';

  function rng(a) {
    return function () {
      a |= 0; a = a + 0x6D2B79F5 | 0;
      var t = Math.imul(a ^ a >>> 15, 1 | a);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }
  var f = function (n) { return Math.round(n * 10) / 10; };

  // Catmull-Rom spline through points -> cubic bezier path (open)
  function smooth(pts) {
    var d = 'M' + f(pts[0][0]) + ' ' + f(pts[0][1]);
    for (var i = 0; i < pts.length - 1; i++) {
      var p0 = pts[i - 1] || pts[i], p1 = pts[i], p2 = pts[i + 1], p3 = pts[i + 2] || p2;
      d += 'C' + f(p1[0] + (p2[0] - p0[0]) / 6) + ' ' + f(p1[1] + (p2[1] - p0[1]) / 6) + ' ' +
        f(p2[0] - (p3[0] - p1[0]) / 6) + ' ' + f(p2[1] - (p3[1] - p1[1]) / 6) + ' ' + f(p2[0]) + ' ' + f(p2[1]);
    }
    return d;
  }
  function ridge(pts, bottom) {
    var last = pts[pts.length - 1], first = pts[0];
    return smooth(pts) + 'L' + last[0] + ' ' + bottom + 'L' + first[0] + ' ' + bottom + 'Z';
  }
  function lerpY(pts, x) {
    for (var i = 0; i < pts.length - 1; i++) {
      if (x >= pts[i][0] && x <= pts[i + 1][0]) {
        var t = (x - pts[i][0]) / (pts[i + 1][0] - pts[i][0]);
        return pts[i][1] + (pts[i + 1][1] - pts[i][1]) * t;
      }
    }
    return pts[pts.length - 1][1];
  }
  function pip(poly, x, y) {
    var inside = false;
    for (var i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      var xi = poly[i][0], yi = poly[i][1], xj = poly[j][0], yj = poly[j][1];
      if (((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / (yj - yi) + xi)) inside = !inside;
    }
    return inside;
  }
  function pk(r, a) { return a[Math.floor(r() * a.length)]; }

  var SAKURA = {
    dark: ['#d9679a', '#e57aa6', '#cf5c92'],
    mid: ['#f394bb', '#f7a6c7', '#f08bb5', '#f9b6d1'],
    light: ['#fdd3e3', '#ffe3ee', '#ffc7dc']
  };
  var DUSK = {
    dark: ['#8e57b0', '#a65fb5', '#7b4fa8'],
    mid: ['#d58bd0', '#e29ad8', '#c97fc9'],
    light: ['#f3c1ea', '#fbd2f1', '#e6aee5']
  };
  var GREEN = {
    dark: ['#4f8a3c', '#5b9a42', '#427a38'],
    mid: ['#7fb551', '#8cc15a', '#74ab4b'],
    light: ['#b8dc7a', '#c9e58c', '#a9d26c']
  };

  // A blob of overlapping blossom circles, shaded by position (light from upper right)
  function blob(r, cx, cy, rx, ry, n, rmin, rmax, pal) {
    var s = '<ellipse cx="' + f(cx) + '" cy="' + f(cy) + '" rx="' + f(rx * 0.9) + '" ry="' + f(ry * 0.86) + '" fill="' + pal.mid[0] + '"/>';
    for (var i = 0; i < n; i++) {
      var a = r() * 6.2832, d = Math.sqrt(r());
      var x = cx + Math.cos(a) * rx * d, y = cy + Math.sin(a) * ry * d;
      var u = (x - cx) / rx, v = (y - cy) / ry;
      var lit = u * 0.45 - v * 0.85 + (r() - 0.5) * 0.7;
      var col = lit < -0.35 ? pk(r, pal.dark) : (lit > 0.4 ? pk(r, pal.light) : pk(r, pal.mid));
      var sz = rmin + r() * (rmax - rmin);
      s += '<circle cx="' + f(x) + '" cy="' + f(y) + '" r="' + f(sz) + '" fill="' + col + '"/>';
    }
    return s;
  }

  // Cherry tree drawn with its base at (0,0), growing upward (negative y)
  function cherryTree(r, x, y, sc, pal, trunk, trunkHi, withFlowers) {
    var s = '<g transform="translate(' + x + ' ' + y + ') scale(' + sc + ')"><g class="sway">';
    s += '<g fill="none" stroke-linecap="round">' +
      '<path d="M0 0C-10 -120 20 -200 -10 -300" stroke="' + trunk + '" stroke-width="38"/>' +
      '<path d="M-5 -190C-60 -230 -110 -250 -170 -300" stroke="' + trunk + '" stroke-width="18"/>' +
      '<path d="M5 -230C60 -270 110 -280 170 -330" stroke="' + trunk + '" stroke-width="16"/>' +
      '<path d="M-8 -290C-20 -330 -10 -360 10 -390" stroke="' + trunk + '" stroke-width="12"/>' +
      '<path d="M8 0C0 -110 28 -190 0 -290" stroke="' + trunkHi + '" stroke-width="8" opacity=".55"/>' +
      '</g>';
    s += blob(r, -190, -300, 150, 105, 90, 10, 26, pal);
    s += blob(r, 200, -330, 175, 125, 110, 10, 26, pal);
    s += blob(r, 0, -385, 290, 175, 250, 11, 30, pal);
    s += blob(r, 20, -480, 175, 105, 100, 10, 26, pal);
    if (withFlowers) {
      for (var i = 0; i < 40; i++) {
        s += '<circle cx="' + f(-300 + r() * 600) + '" cy="' + f(-260 + r() * 70) + '" r="' + f(4 + r() * 5) + '" fill="' + pk(r, pal.light) + '" opacity=".9"/>';
      }
    }
    return s + '</g></g>';
  }

  function smallTree(r, x, y, sc, pal) {
    return '<g transform="translate(' + f(x) + ' ' + f(y) + ') scale(' + sc + ')">' +
      '<path d="M0 0L0 -22" stroke="#6a4a46" stroke-width="5" stroke-linecap="round"/>' +
      blob(r, 0, -36, 34, 26, 30, 5, 12, pal) + '</g>';
  }

  function pine(x, y, h, w, col, col2) {
    var s = '', tiers = 6;
    for (var i = 0; i < tiers; i++) {
      var ty = y - h + (h * 0.9) * (i / tiers), tw = w * (0.35 + 0.65 * (i + 1) / tiers), th = h * 0.28;
      s += '<path d="M' + f(x) + ' ' + f(ty) + 'L' + f(x + tw / 2) + ' ' + f(ty + th) + 'L' + f(x - tw / 2) + ' ' + f(ty + th) + 'Z" fill="' + (i % 2 ? col2 : col) + '"/>';
    }
    return s + '<rect x="' + f(x - 2) + '" y="' + f(y - 6) + '" width="4" height="10" fill="' + col + '"/>';
  }

  /* ------------------------------------------------------------------ */
  /* Clouds                                                             */
  /* ------------------------------------------------------------------ */
  function cloud(seed) {
    var r = rng(seed), id = 'cg' + seed;
    var s = '<svg viewBox="0 0 640 270" aria-hidden="true"><defs>' +
      '<linearGradient id="' + id + '" gradientUnits="userSpaceOnUse" x1="0" y1="30" x2="0" y2="250">' +
      '<stop offset="0" stop-color="#ffe8d8"/><stop offset=".36" stop-color="#fcc3d8"/>' +
      '<stop offset=".72" stop-color="#d3b0ea"/><stop offset="1" stop-color="#a99be3"/></linearGradient></defs>';
    s += '<g fill="url(#' + id + ')">';
    s += '<rect x="40" y="168" width="560" height="56" rx="28"/>';
    var x, i;
    for (x = 70, i = 0; x < 590; x += 58 + r() * 24, i++) {
      s += '<circle cx="' + f(x) + '" cy="' + f(184 - r() * 22) + '" r="' + f(36 + r() * 26) + '"/>';
    }
    for (x = 150; x < 470; x += 70 + r() * 30) {
      s += '<circle cx="' + f(x) + '" cy="' + f(118 - r() * 24) + '" r="' + f(46 + r() * 36) + '"/>';
    }
    s += '<circle cx="' + f(300 + r() * 40) + '" cy="' + f(74 + r() * 10) + '" r="' + f(56 + r() * 16) + '"/>';
    s += '<ellipse cx="535" cy="205" rx="92" ry="22" opacity=".85"/>';
    s += '</g><g fill="#fff" opacity=".42">';
    for (i = 0; i < 6; i++) {
      s += '<circle cx="' + f(150 + r() * 260) + '" cy="' + f(70 + r() * 60) + '" r="' + f(12 + r() * 22) + '"/>';
    }
    s += '</g></svg>';
    return s;
  }

  /* ------------------------------------------------------------------ */
  /* Hero valley (daytime, cherry-blossom river valley)                 */
  /* ------------------------------------------------------------------ */
  function heroScene() {
    var r = rng(11), W = 1600, i, x, y, s = '';
    var cY = function (yy) { return 790 + 55 * Math.sin((yy - 660) * 0.018) - (yy - 660) * 0.12; };
    var wY = function (yy) { return 8 + (yy - 660) * 0.6; };

    s += '<defs>' +
      '<linearGradient id="hmA" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#c6bfec"/><stop offset="1" stop-color="#eeeaf9"/></linearGradient>' +
      '<linearGradient id="hmB" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#9a8fd2"/><stop offset="1" stop-color="#d4cdf0"/></linearGradient>' +
      '<linearGradient id="hill1" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#8fb857"/><stop offset="1" stop-color="#d3e394"/></linearGradient>' +
      '<linearGradient id="hill2" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#7fae45"/><stop offset="1" stop-color="#c3da72"/></linearGradient>' +
      '<linearGradient id="slope" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#86b03c"/><stop offset=".5" stop-color="#c2d84e"/><stop offset="1" stop-color="#f0e67e"/></linearGradient>' +
      '<linearGradient id="river" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#d3e6f8"/><stop offset=".45" stop-color="#86b5e8"/><stop offset="1" stop-color="#3f79c9"/></linearGradient>' +
      '<linearGradient id="haze" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset="1" stop-color="#fff" stop-opacity=".78"/></linearGradient>' +
      '<filter id="soft" x="-5%" y="-5%" width="110%" height="110%"><feGaussianBlur stdDeviation="1.8"/></filter>' +
      '<filter id="dof" x="-5%" y="-5%" width="110%" height="110%"><feGaussianBlur stdDeviation="1.6"/></filter>' +
      '</defs>';

    // far mountains
    s += '<g class="lay" data-depth="0.15"><g class="drift-slow" filter="url(#soft)">';
    s += '<path d="' + ridge([[0, 520], [110, 490], [230, 520], [360, 455], [470, 500], [600, 430], [740, 490], [880, 445], [1010, 505], [1150, 450], [1290, 500], [1420, 465], [1530, 500], [1600, 480]], 790) + '" fill="url(#hmA)"/>';
    s += '<path d="M600 430L650 505L560 512Z M880 445L925 508L845 510Z M360 455L402 512L322 512Z M1150 450L1196 510L1108 512Z" fill="#fff" opacity=".3"/>';
    s += '<path d="' + ridge([[0, 580], [140, 540], [300, 575], [430, 520], [590, 570], [720, 525], [860, 575], [1000, 530], [1160, 580], [1300, 540], [1450, 575], [1600, 550]], 790) + '" fill="url(#hmB)"/>';
    s += '</g><rect x="0" y="560" width="1600" height="230" fill="url(#haze)"/></g>';

    // mid hills, tiny village and pagoda
    s += '<g class="lay" data-depth="0.3">';
    var h1 = [[0, 650], [160, 625], [340, 650], [520, 622], [700, 648], [860, 632], [1040, 650], [1220, 620], [1400, 645], [1600, 625]];
    s += '<path d="' + ridge(h1, 800) + '" fill="url(#hill1)"/>';
    for (x = -10; x < 1620; x += 44 + r() * 26) {
      var gy = lerpY(h1, Math.max(0, Math.min(1600, x))) + 6 + r() * 26;
      s += smallTree(r, x, gy, 0.55 + r() * 0.5, r() < 0.55 ? SAKURA : GREEN);
    }
    // village + pagoda
    var vx = [1080, 1104, 1130, 1156];
    for (i = 0; i < vx.length; i++) {
      var vy = lerpY(h1, vx[i]) + 22;
      s += '<rect x="' + vx[i] + '" y="' + (vy - 9) + '" width="16" height="10" fill="#f3e6d3"/><path d="M' + (vx[i] - 3) + ' ' + (vy - 9) + 'L' + (vx[i] + 8) + ' ' + (vy - 19) + 'L' + (vx[i] + 19) + ' ' + (vy - 9) + 'Z" fill="#6b5a7c"/>';
    }
    var px = 1185, py = lerpY(h1, px) + 24;
    s += '<g fill="#f3e6d3"><rect x="' + (px - 6) + '" y="' + (py - 26) + '" width="12" height="26"/></g>' +
      '<g fill="#7a3f55"><path d="M' + (px - 18) + ' ' + (py - 4) + 'L' + px + ' ' + (py - 14) + 'L' + (px + 18) + ' ' + (py - 4) + 'Z"/>' +
      '<path d="M' + (px - 14) + ' ' + (py - 15) + 'L' + px + ' ' + (py - 24) + 'L' + (px + 14) + ' ' + (py - 15) + 'Z"/>' +
      '<path d="M' + (px - 10) + ' ' + (py - 26) + 'L' + px + ' ' + (py - 36) + 'L' + (px + 10) + ' ' + (py - 26) + 'Z"/></g>';
    var h2 = [[0, 700], [240, 680], [480, 712], [680, 690], [790, 662], [890, 690], [1180, 676], [1420, 708], [1600, 690]];
    s += '<path d="' + ridge(h2, 1000) + '" fill="url(#hill2)"/>';
    for (x = 10; x < 1600; x += 36 + r() * 30) {
      if (x > 640 && x < 960) continue;
      var gy2 = lerpY(h2, x) + 10 + r() * 36;
      s += smallTree(r, x, gy2, 0.7 + r() * 0.6, r() < 0.7 ? SAKURA : GREEN);
    }
    s += '</g>';

    // river
    s += '<g class="lay" data-depth="0.55">';
    var L = [], R = [];
    for (y = 660; y <= 1004; y += 14) { L.push([cY(y) - wY(y) / 2, y]); R.push([cY(y) + wY(y) / 2, y]); }
    R.reverse();
    var rp = smooth(L) + 'L' + R[0][0] + ' ' + R[0][1] + smooth(R).replace(/^M[^C]*/, '') + 'Z';
    s += '<path d="' + rp + '" fill="url(#river)"/>';
    s += '<path d="' + smooth(L) + '" fill="none" stroke="#2f5da0" stroke-opacity=".22" stroke-width="3"/>';
    // flowing highlights
    [-0.28, 0, 0.3].forEach(function (k, idx) {
      var pts = [];
      for (var yy = 664; yy <= 1004; yy += 14) pts.push([cY(yy) + wY(yy) * k, yy]);
      s += '<path class="flow" style="animation-delay:' + (-idx * 1.7) + 's" d="' + smooth(pts) + '" fill="none" stroke="#fff" stroke-opacity=".5" stroke-width="2.4" stroke-linecap="round" stroke-dasharray="26 70"/>';
    });
    for (i = 0; i < 26; i++) {
      var sy = 680 + r() * 318, sx = cY(sy) + (r() - 0.5) * wY(sy) * 0.8;
      s += '<ellipse class="tw" style="animation-delay:' + f(r() * 6) + 's;animation-duration:' + f(3 + r() * 4) + 's" cx="' + f(sx) + '" cy="' + f(sy) + '" rx="' + f(5 + (sy - 660) * 0.05 * (0.5 + r())) + '" ry="1.6" fill="#fff"/>';
    }
    // bridge
    s += '<ellipse cx="814" cy="800" rx="56" ry="7" fill="#2a4f90" opacity=".28"/>' +
      '<path d="M758 800Q814 752 870 800" fill="none" stroke="#6b4636" stroke-width="11" stroke-linecap="round"/>' +
      '<path d="M758 794Q814 744 870 794" fill="none" stroke="#9b6a52" stroke-width="3" stroke-linecap="round"/>';
    for (i = 0; i < 7; i++) {
      var bx = 770 + i * 14.5, by = 797 - Math.sin((i + 0.5) / 7 * Math.PI) * 44 + 6;
      s += '<path d="M' + f(bx) + ' ' + f(by) + 'l0 -13" stroke="#6b4636" stroke-width="2.5"/>';
    }
    s += '</g>';

    // near slopes with flowers
    s += '<g class="lay" data-depth="0.8">';
    var lch = [[0, 740], [150, 712], [330, 730], [470, 790], [560, 880], [605, 1004]];
    var rch = [[1600, 700], [1450, 718], [1290, 750], [1100, 820], [980, 900], [905, 1004]];
    s += '<path d="' + smooth(lch) + 'L0 1004Z" fill="url(#slope)"/>';
    s += '<path d="' + smooth(rch) + 'L1600 1004Z" fill="url(#slope)"/>';
    var lpoly = lch.concat([[0, 1004]]), rpoly = rch.concat([[1600, 1004]]);
    var flowerCols = ['#ffffff', '#ffd1e3', '#ff9fc4', '#f06fa5', '#ffe36e', '#fff3f8'];
    var cnt = 0, tries = 0;
    while (cnt < 700 && tries < 6000) {
      tries++;
      x = r() * 1600; y = 690 + r() * 314;
      var left = x < 800;
      if (!pip(left ? lpoly : rpoly, x, y)) continue;
      var rr = 1.6 + Math.pow((y - 690) / 314, 1.4) * 6.5 * (0.6 + r() * 0.8);
      s += '<circle cx="' + f(x) + '" cy="' + f(y) + '" r="' + f(rr) + '" fill="' + pk(r, flowerCols) + '"/>';
      cnt++;
    }
    s += '</g>';

    // foreground: big cherry trees, grass, flowers, rocks
    s += '<g class="lay" data-depth="1.25">';
    s += cherryTree(r, 1400, 1008, 0.5, SAKURA, '#5a3b3c', '#8a5c55', false);
    s += cherryTree(r, 1545, 1012, 0.36, SAKURA, '#5a3b3c', '#8a5c55', false);
    s += cherryTree(r, 250, 1012, 0.72, SAKURA, '#563739', '#8a5c55', true);
    s += '<g class="grass">';
    for (i = 0; i < 120; i++) {
      x = r() * 1600; if (x > 630 && x < 900) continue;
      y = 950 + r() * 56; var hh = 16 + r() * 26, lean = (r() - 0.5) * 14;
      s += '<path d="M' + f(x) + ' ' + f(y) + 'q' + f(lean / 2) + ' ' + f(-hh / 2) + ' ' + f(lean) + ' ' + f(-hh) + '" stroke="' + pk(r, ['#6f9b2e', '#86b13c', '#5b8a2a']) + '" stroke-width="2.4" fill="none" stroke-linecap="round"/>';
    }
    s += '</g>';
    s += '<g filter="url(#dof)">';
    for (i = 0; i < 90; i++) {
      x = r() * 1600; if (x > 600 && x < 930) continue;
      y = 952 + r() * 52;
      s += '<circle cx="' + f(x) + '" cy="' + f(y) + '" r="' + f(6 + r() * 9) + '" fill="' + pk(r, ['#ffffff', '#ffc4da', '#ff9bc2', '#f06fa5', '#fff0f6']) + '"/>';
    }
    s += '</g>';
    s += '<path d="M40 1004Q70 940 150 930Q250 922 300 980L330 1004Z" fill="#9a93bb"/><path d="M40 1004Q70 945 150 936Q210 934 230 950Q150 960 110 1004Z" fill="#c4bede"/>';
    s += '<path d="M1180 1004Q1210 962 1270 956Q1340 954 1370 1004Z" fill="#9a93bb"/><path d="M1180 1004Q1210 966 1262 960Q1290 960 1300 966Q1240 976 1220 1004Z" fill="#c4bede"/>';
    s += '</g>';

    return s;
  }

  /* ------------------------------------------------------------------ */
  /* Twilight lake (final scene)                                        */
  /* ------------------------------------------------------------------ */
  function duskScene() {
    var r = rng(77), s = '', i, x, y;
    s += '<defs>' +
      '<linearGradient id="dSky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#091a68"/><stop offset=".5" stop-color="#2744b0"/><stop offset="1" stop-color="#8296e6"/></linearGradient>' +
      '<linearGradient id="dLake" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#6d86e0"/><stop offset=".4" stop-color="#2f56cc"/><stop offset="1" stop-color="#0f2a92"/></linearGradient>' +
      '<radialGradient id="dMoon" cx=".5" cy=".5" r=".5"><stop offset="0" stop-color="#fff" stop-opacity=".95"/><stop offset=".25" stop-color="#dfe6ff" stop-opacity=".5"/><stop offset="1" stop-color="#8da0ff" stop-opacity="0"/></radialGradient>' +
      '<linearGradient id="dHillL" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#123a5e"/><stop offset=".6" stop-color="#1d6a55"/><stop offset="1" stop-color="#9ec04c"/></linearGradient>' +
      '<linearGradient id="dMt1" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#6d85d8"/><stop offset="1" stop-color="#4059b8"/></linearGradient>' +
      '<linearGradient id="dMt2" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#4a63c4"/><stop offset="1" stop-color="#2b44a2"/></linearGradient>' +
      '<linearGradient id="dMt3" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2d4399"/><stop offset="1" stop-color="#1b2f80"/></linearGradient>' +
      '<filter id="dBlur"><feGaussianBlur stdDeviation="22"/></filter>' +
      '<filter id="dGlow" x="-200%" y="-200%" width="500%" height="500%"><feGaussianBlur stdDeviation="3"/></filter>' +
      '</defs>';
    s += '<rect width="1600" height="640" fill="url(#dSky)"/>';
    for (i = 0; i < 110; i++) {
      s += '<circle class="tw" style="animation-delay:' + f(r() * 6) + 's;animation-duration:' + f(2 + r() * 4) + 's" cx="' + f(r() * 1600) + '" cy="' + f(r() * 400) + '" r="' + f(0.6 + r() * 1.4) + '" fill="#fff"/>';
    }
    s += '<circle cx="1260" cy="420" r="380" fill="url(#dMoon)"/><circle cx="1260" cy="420" r="30" fill="#f5f8ff"/>';
    for (i = 0; i < 6; i++) s += '<ellipse cx="' + f(200 + r() * 1200) + '" cy="' + f(120 + r() * 300) + '" rx="' + f(120 + r() * 200) + '" ry="' + f(6 + r() * 10) + '" fill="#fff" opacity=".06"/>';

    var m1 = [[0, 520], [170, 470], [340, 510], [520, 450], [700, 505], [900, 470], [1100, 520], [1300, 462], [1480, 505], [1600, 480]];
    var m2 = [[0, 570], [200, 520], [400, 565], [620, 512], [820, 560], [1040, 515], [1240, 565], [1440, 520], [1600, 555]];
    var m3 = [[0, 600], [260, 565], [520, 600], [800, 575], [1100, 603], [1380, 570], [1600, 595]];
    s += '<path d="' + ridge(m1, 640) + '" fill="url(#dMt1)"/><path d="' + ridge(m2, 640) + '" fill="url(#dMt2)"/><path d="' + ridge(m3, 640) + '" fill="url(#dMt3)"/>';
    s += '<rect y="560" width="1600" height="80" fill="#9fb0f0" opacity=".25"/>';

    // lake
    s += '<rect y="630" width="1600" height="380" fill="url(#dLake)"/>';
    s += '<g opacity=".22" transform="translate(0 1260) scale(1 -1)">' +
      '<path d="' + ridge(m2, 640) + '" fill="#6d85d8"/><path d="' + ridge(m3, 640) + '" fill="#9fb0f0"/></g>';
    s += '<rect y="630" width="1600" height="380" fill="url(#dLake)" opacity=".7"/>';
    s += '<ellipse cx="1260" cy="760" rx="150" ry="260" fill="#cfd9ff" opacity=".28" filter="url(#dBlur)"/>';
    for (i = 0; i < 24; i++) {
      var gy = 645 + i * 15, gw = 16 + i * 8 + r() * 14;
      s += '<rect class="glint" style="animation-delay:' + f(r() * 4) + 's;animation-duration:' + f(2.4 + r() * 3) + 's" x="' + f(1260 - gw / 2 + (r() - 0.5) * 16) + '" y="' + gy + '" width="' + f(gw) + '" height="' + f(2.4 + i * 0.12) + '" rx="2" fill="#fff" opacity="' + f(0.85 - i * 0.025) + '"/>';
    }
    for (i = 0; i < 3; i++) {
      s += '<ellipse class="ripple" style="animation-delay:' + (-i * 2.6) + 's" cx="' + (700 + i * 120) + '" cy="' + (820 + i * 40) + '" rx="70" ry="12" fill="none" stroke="#fff" stroke-opacity=".5" stroke-width="2"/>';
    }

    // left shore
    var shore = [[0, 700], [140, 690], [300, 720], [470, 780], [640, 880], [760, 1004]];
    s += '<path d="' + smooth(shore) + 'L0 1004Z" fill="url(#dHillL)"/>';
    var pal = [['#0e3a56', '#12506a'], ['#0b2f4d', '#0f4663'], ['#123f55', '#185c6c']];
    for (i = 0; i < 26; i++) {
      x = 10 + r() * 560; y = lerpY(shore, x) + 8 + r() * 12;
      var ph = 90 + r() * 170, pc = pk(r, pal);
      s += pine(x, y + ph * 0.1, ph, ph * 0.38, pc[0], pc[1]);
    }
    for (i = 0; i < 7; i++) {
      x = 30 + r() * 600; y = lerpY(shore, x) + 30 + r() * 40;
      s += '<g transform="translate(' + f(x) + ' ' + f(y) + ') scale(' + f(0.5 + r() * 0.5) + ')"><g class="sway">' +
        '<path d="M0 0L0 -90" stroke="#1d1f4a" stroke-width="12" stroke-linecap="round"/>' +
        blob(r, 0, -130, 120, 80, 70, 8, 20, DUSK) + '</g></g>';
    }
    // bright flowers at bottom-left shore
    var fpoly = [[0, 860], [150, 850], [330, 890], [480, 960], [560, 1004], [0, 1004]];
    for (i = 0; i < 260; i++) {
      x = r() * 560; y = 840 + r() * 164;
      if (!pip(fpoly, x, y)) continue;
      s += '<circle cx="' + f(x) + '" cy="' + f(y) + '" r="' + f(2 + (y - 840) / 164 * 7 * (0.5 + r())) + '" fill="' + pk(r, ['#ff9fd0', '#ffd0e8', '#fff', '#f27ab8', '#ffe27a']) + '"/>';
    }
    // right shore
    var rsh = [[1600, 800], [1520, 808], [1450, 840], [1410, 910], [1390, 1004]];
    s += '<path d="' + smooth(rsh) + 'L1600 1004Z" fill="#0c2b4d"/>';
    for (i = 0; i < 14; i++) {
      x = 1420 + r() * 170; y = lerpY(rsh.slice().reverse().map(function (p) { return [p[0], p[1]]; }).sort(function (a, b) { return a[0] - b[0]; }), x) + 8;
      var ph2 = 80 + r() * 150;
      s += pine(x, y + 12, ph2, ph2 * 0.38, '#0a2342', '#0f3150');
    }
    for (i = 0; i < 4; i++) {
      x = 1450 + r() * 130; y = 900 + r() * 90;
      s += '<g transform="translate(' + f(x) + ' ' + f(y) + ') scale(' + f(0.55 + r() * 0.5) + ')"><g class="sway">' +
        '<path d="M0 0L0 -80" stroke="#171a42" stroke-width="12" stroke-linecap="round"/>' +
        blob(r, 0, -120, 110, 72, 60, 8, 18, DUSK) + '</g></g>';
    }
    // fireflies
    for (i = 0; i < 26; i++) {
      s += '<circle class="ff" style="animation-delay:' + f(-r() * 10) + 's;animation-duration:' + f(7 + r() * 8) + 's" cx="' + f(120 + r() * 1360) + '" cy="' + f(560 + r() * 400) + '" r="' + f(1.6 + r() * 1.8) + '" fill="#fff6b0"/>';
    }
    return s;
  }

  /* ------------------------------------------------------------------ */
  /* Blossom canopy that sweeps upward between sections                 */
  /* ------------------------------------------------------------------ */
  function wipeScene() {
    var r = rng(5), s = '', i, x, VBH = 1800;
    var dome = function (xx) { return 280 * Math.exp(-Math.pow((xx - 800) / 330, 2)); };
    var top = function (xx) { return 480 - dome(xx) + Math.sin(xx * 0.013) * 14; };
    var bot = function (xx) { return 1560 + Math.sin(xx * 0.01 + 1) * 40 + Math.cos(xx * 0.027) * 26; };
    s += '<defs><linearGradient id="wBase" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f6a5c8"/><stop offset=".5" stop-color="#f08fba"/><stop offset="1" stop-color="#e777a8"/></linearGradient></defs>';
    var pts = [], n = 60;
    for (i = 0; i <= n; i++) { x = -40 + (1680 * i) / n; pts.push([x, top(x) + 40]); }
    var bpts = [];
    for (i = n; i >= 0; i--) { x = -40 + (1680 * i) / n; bpts.push([x, bot(x) - 40]); }
    s += '<path d="' + smooth(pts) + 'L1640 ' + f(bpts[0][1]) + smooth(bpts).replace(/^M[^C]*/, '') + 'Z" fill="url(#wBase)"/>';
    // top edge circles (3 rows)
    var row, j;
    for (row = 0; row < 3; row++) {
      for (x = -40; x < 1660; x += 22 + r() * 12) {
        var ty = top(x) + row * 26 + r() * 14;
        var lit = (row === 0) ? SAKURA.light : (row === 1 ? SAKURA.mid : SAKURA.dark);
        s += '<circle cx="' + f(x) + '" cy="' + f(ty) + '" r="' + f(22 + r() * 22) + '" fill="' + pk(r, lit) + '"/>';
      }
    }
    // interior texture
    for (i = 0; i < 520; i++) {
      x = -40 + r() * 1680;
      var y = top(x) + 70 + r() * (bot(x) - top(x) - 140);
      var u = (y - 480) / 1100;
      var col = r() < 0.18 ? pk(r, SAKURA.light) : (r() < 0.5 ? pk(r, SAKURA.mid) : pk(r, SAKURA.dark));
      s += '<circle cx="' + f(x) + '" cy="' + f(y) + '" r="' + f(26 + r() * 50) + '" fill="' + col + '" opacity="' + f(0.55 + r() * 0.4) + '"/>';
    }
    // bottom edge circles (hanging blossoms)
    for (row = 0; row < 3; row++) {
      for (x = -40; x < 1660; x += 22 + r() * 12) {
        var by = bot(x) - row * 24 - r() * 12 + 20;
        var c2 = (row === 0) ? SAKURA.dark : (row === 1 ? SAKURA.mid : SAKURA.light);
        s += '<circle cx="' + f(x) + '" cy="' + f(by) + '" r="' + f(20 + r() * 22) + '" fill="' + pk(r, c2) + '"/>';
      }
    }
    for (i = 0; i < 30; i++) {
      x = r() * 1600;
      s += '<circle cx="' + f(x) + '" cy="' + f(bot(x) + 20 + r() * 80) + '" r="' + f(8 + r() * 12) + '" fill="' + pk(r, SAKURA.mid) + '"/>';
    }
    return s;
  }

  function mount() {
    var h = document.getElementById('heroScene'); if (h) h.innerHTML = heroScene();
    var d = document.getElementById('duskScene'); if (d) d.innerHTML = duskScene();
    var w = document.getElementById('wipeScene'); if (w) w.innerHTML = wipeScene();
    var cs = document.querySelectorAll('[data-cloud]');
    for (var i = 0; i < cs.length; i++) cs[i].innerHTML = cloud(parseInt(cs[i].getAttribute('data-cloud'), 10));
  }
  mount();
})();
