/* Winter specials on the hero: one Open-Meteo request for a list of winter towns, then show the ones
   where it is snowing right now (or, failing that, with snow on the ground). If the request fails the
   static list in index.html stays, labelled only "Winter specials", so nothing claims snow it didn't see. */
(function () {
  const PLACES = [
    ['Tromsø', 'Norway', 69.65, 18.96], ['Rovaniemi', 'Finland', 66.50, 25.73], ['Kiruna', 'Sweden', 67.86, 20.23],
    ['Reykjavik', 'Iceland', 64.15, -21.94], ['Oslo', 'Norway', 59.91, 10.75], ['Sapporo', 'Japan', 43.06, 141.35],
    ['Hakuba', 'Japan', 36.70, 137.86], ['Harbin', 'China', 45.80, 126.53], ['Zermatt', 'Switzerland', 46.02, 7.75],
    ['Chamonix', 'France', 45.92, 6.87], ['Innsbruck', 'Austria', 47.27, 11.39], ['Hallstatt', 'Austria', 47.56, 13.65],
    ['Quebec City', 'Canada', 46.81, -71.21], ['Montreal', 'Canada', 45.50, -73.57], ['Banff', 'Canada', 51.18, -115.57],
    ['Aspen', 'United States', 39.19, -106.82], ['Gulmarg', 'India', 34.05, 74.38], ['Manali', 'India', 32.24, 77.19],
    ['Shimla', 'India', 31.10, 77.17],
  ];
  const SNOW_CODES = new Set([71, 73, 75, 77, 85, 86]);
  const names = document.getElementById('snowNames'), lab = document.getElementById('snowLab');
  if (!names || !lab || !window.fetch) return;

  const url = 'https://api.open-meteo.com/v1/forecast?latitude=' + PLACES.map(p => p[2]).join(',') +
    '&longitude=' + PLACES.map(p => p[3]).join(',') + '&current=temperature_2m,snowfall,weather_code,snow_depth';

  fetch(url).then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); }).then(data => {
    const rows = (Array.isArray(data) ? data : [data]).map((d, i) => {
      const c = d && d.current || {};
      const snowing = (c.snowfall || 0) > 0 || SNOW_CODES.has(c.weather_code);
      return { p: PLACES[i], snowing, depth: c.snow_depth || 0, temp: c.temperature_2m };
    }).filter(r => r.p);
    const pick = rows.filter(r => r.snowing).sort((a, b) => b.depth - a.depth)
      .concat(rows.filter(r => !r.snowing && r.depth >= 0.05).sort((a, b) => b.depth - a.depth)).slice(0, 5);
    if (!pick.length) return;
    const n = pick.filter(r => r.snowing).length;
    lab.textContent = n ? 'Winter specials · snowing right now' : 'Winter specials · snow on the ground now';
    names.replaceChildren(...pick.map(r => {
      const b = document.createElement('button');
      b.type = 'button'; b.dataset.dest = r.p[0] + '|' + r.p[1];
      const note = (r.snowing ? 'snowing' : Math.round(r.depth * 100) + ' cm snow') +
        (typeof r.temp === 'number' ? ' · ' + Math.round(r.temp) + '°C' : '');
      b.title = r.p[0] + ', ' + r.p[1] + ': ' + note + ' (Open-Meteo, now)';
      const s = document.createElement('small'); s.textContent = '❄ ' + note;
      b.append(r.p[0], s);
      return b;
    }));
  }).catch(() => { /* keep the static list */ });
})();
