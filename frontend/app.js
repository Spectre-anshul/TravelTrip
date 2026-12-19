/* TravelTrip frontend: trip form, generating screen, trip page with alerts, changes, map and history.
   Every piece of text that comes from the API (model output, news titles) is inserted with
   textContent through el(), never as HTML. */
(() => {
  "use strict";

  const API = (window.TRAVELTRIP_API || "").replace(/\/$/, "");
  const params = new URLSearchParams(location.search);
  const SIMULATE = (params.get("simulate") || "").toLowerCase(); // hidden demo switch
  const INTERESTS = ["museums", "food", "outdoors", "history", "architecture", "winter sports", "art", "nightlife", "shopping"];
  const CAT_ICON = { landmark: "🏛️", food: "🍲", nature: "🌲", culture: "🎭", shopping: "🛍️", adventure: "⛷️", nightlife: "🌙" };
  const SEV = ["info", "minor", "disruptive", "severe"];
  const STAGES = ["planning", "geocoding", "photos", "ready"];

  const $ = (id) => document.getElementById(id);

  function el(tag, attrs, ...children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === null || v === undefined || v === false) continue;
      if (k === "class") node.className = v;
      else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
      else node.setAttribute(k, v === true ? "" : v);
    }
    for (const c of children.flat(Infinity)) {
      if (c === null || c === undefined || c === false) continue;
      node.append(c instanceof Node ? c : document.createTextNode(String(c)));
    }
    return node;
  }

  function link(href, text) {
    // only http(s) links from the API are rendered as links
    return /^https?:\/\//i.test(href || "") ? el("a", { href, target: "_blank", rel: "noopener noreferrer" }, text || href) : el("span", {}, text || "");
  }

  async function api(method, path, body) {
    const res = await fetch(API + path, {
      method,
      headers: body ? { "Content-Type": "application/json" } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
    let data = {};
    try { data = await res.json(); } catch (_) { /* empty body */ }
    if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
    return data;
  }

  function show(view) {
    for (const v of ["form", "generating", "trip"]) $("view-" + v).hidden = v !== view;
  }

  const fmtDate = (iso, opts) => new Date(iso + "T12:00:00").toLocaleDateString(undefined, opts || { weekday: "short", day: "numeric", month: "short" });
  function ago(ts) {
    if (!ts) return "never";
    const s = Math.max(0, Math.round(Date.now() / 1000 - ts));
    if (s < 60) return "just now";
    if (s < 3600) return `${Math.round(s / 60)} min ago`;
    if (s < 86400) return `${Math.round(s / 3600)} h ago`;
    return `${Math.round(s / 86400)} d ago`;
  }

  function toast(msg, bad) {
    const t = $("toast");
    t.textContent = msg;
    t.className = "toast" + (bad ? " bad" : "");
    t.hidden = false;
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => { t.hidden = true; }, 7000);
  }

  /* ---------------------------------------------------------------- form */

  function initForm() {
    const form = $("trip-form");
    const today = new Date();
    const iso = (d) => d.toISOString().slice(0, 10);
    const tomorrow = new Date(today.getTime() + 86400000);
    form.startDate.value = iso(tomorrow);
    form.startDate.min = iso(today);
    const box = $("interests");
    INTERESTS.forEach((name, i) => {
      box.append(el("label", { class: "chip" }, el("input", { type: "checkbox", value: name, checked: i < 3 }), el("span", {}, name)));
    });
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const err = $("form-error");
      err.hidden = true;
      const fd = new FormData(form);
      const body = {
        city: fd.get("city").trim(),
        country: fd.get("country").trim(),
        startDate: fd.get("startDate"),
        days: Number(fd.get("days")),
        budgetUsd: Number(fd.get("budgetUsd")),
        interests: [...box.querySelectorAll("input:checked")].map((i) => i.value),
        email: fd.get("email").trim(),
      };
      if (!body.city || !body.country || !body.startDate || !(body.budgetUsd > 0)) {
        err.textContent = "Please fill in city, country, start date and a budget.";
        err.hidden = false;
        return;
      }
      const btn = form.querySelector("button[type=submit]");
      btn.disabled = true;
      btn.textContent = "Starting…";
      try {
        const { tripId } = await api("POST", "/trips", body);
        const q = new URLSearchParams({ trip: tripId });
        if (SIMULATE) q.set("simulate", SIMULATE);
        history.pushState(null, "", "?" + q.toString());
        startTrip(tripId);
      } catch (ex) {
        err.textContent = ex.message;
        err.hidden = false;
      } finally {
        btn.disabled = false;
        btn.textContent = "Plan my trip";
      }
    });
  }

  /* ---------------------------------------------------------------- trip state + polling */

  const state = { id: null, trip: null, hist: null, day: 0, sig: "", histSig: "", timer: null, lastEmailAt: null, map: null, layer: null };

  function startTrip(id) {
    state.id = id;
    renderGenerating({ stage: "planning" });
    show("generating");
    poll();
  }

  async function poll() {
    clearTimeout(state.timer);
    let trip;
    try {
      trip = await api("GET", `/trips/${encodeURIComponent(state.id)}`);
    } catch (ex) {
      if (!state.trip) {
        show("generating");
        renderGenerating({}, ex.message);
        return;
      }
      state.timer = setTimeout(poll, 10000);
      return;
    }
    state.trip = trip;
    const meta = trip.meta;
    if (meta.status === "error") {
      show("generating");
      renderGenerating(meta, meta.errorMessage || "Something went wrong while planning.");
      return;
    }
    if (meta.status !== "ready" || !trip.plan) {
      show("generating");
      renderGenerating(meta);
      state.timer = setTimeout(poll, 3000);
      return;
    }
    show("trip");
    reportEmail(meta.lastEmail);
    const sig = JSON.stringify([trip.plan.version, trip.alerts.length, trip.checks.length && trip.checks[0].sk, trip.refreshing]);
    if (sig !== state.sig) {
      state.sig = sig;
      renderTrip();
      loadHistory();
    } else {
      renderChecked();
    }
    state.timer = setTimeout(poll, trip.refreshing ? 3000 : 60000);
  }

  async function loadHistory() {
    try {
      state.hist = await api("GET", `/trips/${encodeURIComponent(state.id)}/history`);
      renderHistory();
    } catch (_) { /* history is optional */ }
  }

  function reportEmail(last) {
    if (!last || !last.at) return;
    if (state.lastEmailAt === null) { state.lastEmailAt = last.at; return; }
    if (last.at === state.lastEmailAt) return;
    state.lastEmailAt = last.at;
    if (last.ok) toast("Email sent. Check your inbox.");
    else toast("Email not sent: " + (last.error || "unknown error"), true);
  }

  /* ---------------------------------------------------------------- generating screen */

  function renderGenerating(meta, error) {
    const idx = Math.max(0, STAGES.indexOf(meta.stage || "planning"));
    document.querySelectorAll("#stages li").forEach((li, i) => {
      li.className = error ? (i < idx ? "done" : "") : i < idx ? "done" : i === idx ? "active" : "";
    });
    $("gen-title").textContent = meta.city ? `Planning ${meta.city}, ${meta.country}` : "Planning your trip";
    $("gen-error").hidden = !error;
    $("gen-retry").hidden = !error;
    if (error) $("gen-error").textContent = error;
  }

  /* ---------------------------------------------------------------- trip page */

  function renderChecked() {
    const t = state.trip;
    const box = $("last-checked");
    box.className = "checked" + (t.refreshing ? " busy" : "");
    box.replaceChildren(el("span", { class: "dot" }), t.refreshing ? "Checking weather and news…" : `Last checked ${ago(t.meta.lastCheckAt)}`);
    $("btn-recheck").disabled = !!t.refreshing;
  }

  function renderTrip() {
    const { meta, plan, alerts } = state.trip;
    const days = plan.plan.days;
    state.day = Math.min(state.day, days.length - 1);
    document.title = `${meta.city} · TravelTrip`;
    $("trip-title").textContent = `${meta.city}, ${meta.country}`;
    const last = days[days.length - 1];
    $("trip-meta").replaceChildren(
      `${fmtDate(days[0].date)} – ${fmtDate(last.date)} · ${days.length} day${days.length > 1 ? "s" : ""} · budget $${meta.budgetUsd}`,
      (meta.interests || []).length ? ` · ${meta.interests.join(", ")}` : "",
      " ",
      el("span", { class: "badge" }, `plan v${plan.version}`),
    );
    $("btn-email").hidden = !meta.hasEmail;
    renderChecked();
    renderBanner(alerts);
    renderChanges(plan);
    renderDays();
  }

  function alertNode(a) {
    const sev = Number(a.severity) || 0;
    const sim = a.type === "simulated" || a.simulated;
    return el("div", { class: `alert s${sev}${sim ? " sim" : ""}` },
      el("span", { class: "sev" }, SEV[sev]),
      el("div", { class: "title" }, a.impact || a.title, sim ? el("span", { class: "sim-tag" }, "simulated for demo") : null),
      el("div", { class: "src" },
        a.type === "weather" ? "Weather · " : a.type === "news" ? "News · " : "",
        a.sourceUrl ? link(a.sourceUrl, a.title || "source") : "No real source: this alert was injected for the demo.",
        a.sourceName && a.sourceUrl ? ` (${a.sourceName})` : "",
      ),
    );
  }

  function renderBanner(alerts) {
    const box = $("banner");
    const shown = alerts.filter((a) => Number(a.severity) >= 1)
      .sort((a, b) => b.severity - a.severity || (b.createdAt || 0) - (a.createdAt || 0));
    if (!shown.length) { box.replaceChildren(); return; }
    const top = shown.slice(0, 3);
    box.replaceChildren(el("div", { class: "alerts", role: "region", "aria-label": "Alerts" },
      top.map(alertNode),
      shown.length > 3 ? el("a", { class: "more-alerts", href: "#versions" }, `${shown.length - 3} more alert(s) in the history below`) : null,
    ));
  }

  function changeNode(c) {
    const kind = { removed: "removed", added: "added", moved: "moved" }[c.type] || c.type;
    return el("li", { class: `chg ${kind}` },
      el("span", { class: "kind" }, kind),
      el("span", { class: "name" }, c.place),
      el("span", { class: "why" },
        fmtDate(c.date),
        c.type === "moved" ? ` · ${c.from} → ${c.to}` : "",
        c.reason ? ` · ${c.reason}` : "",
        c.sourceUrl ? [" · ", link(c.sourceUrl, "source")] : "",
      ),
    );
  }

  function renderChanges(plan) {
    const box = $("changes");
    const log = plan.changeLog || [];
    if (plan.version <= 1 || !log.length) { box.replaceChildren(); return; }
    box.replaceChildren(el("section", { class: "card changes" },
      el("h2", {}, `What changed in v${plan.version}`),
      el("ul", {}, log.map(changeNode)),
    ));
  }

  function renderDays() {
    const { plan, alerts } = state.trip;
    const days = plan.plan.days;
    const weatherDates = new Set(alerts.filter((a) => a.type === "weather").map((a) => a.date));
    $("day-tabs").replaceChildren(...days.map((d, i) => el("button", {
      class: "day-tab", type: "button", role: "tab", "aria-selected": String(i === state.day),
      onclick: () => { state.day = i; renderDays(); },
    }, `Day ${i + 1} · ${fmtDate(d.date, { day: "numeric", month: "short" })}`, weatherDates.has(d.date) ? el("span", { class: "wx", title: "Weather alert" }, "▲") : null)));

    const day = days[state.day];
    const added = new Set((plan.changeLog || []).filter((c) => c.type === "added").map((c) => c.placeId));
    const affected = new Set(alerts.flatMap((a) => a.affectedPlaceIds || []));
    $("days").replaceChildren(
      el("div", { class: "day-head" }, el("h2", {}, day.theme || `Day ${state.day + 1}`), el("p", {}, fmtDate(day.date, { weekday: "long", day: "numeric", month: "long" }))),
      el("div", { class: "places" }, day.places.map((p, i) => placeNode(p, i, added.has(p.id), affected.has(p.id)))),
    );
    renderMap(day, added);
  }

  function placeNode(p, i, isNew, isAffected) {
    const icon = CAT_ICON[p.category] || "📍";
    const photo = p.photoUrl
      ? el("img", { src: p.photoUrl, alt: p.name, loading: "lazy", onerror: (e) => e.target.replaceWith(el("div", { class: "fallback", "aria-hidden": "true" }, icon)) })
      : el("div", { class: "fallback", "aria-hidden": "true" }, icon);
    return el("article", { class: `card place${isNew ? " new" : ""}${isAffected && !isNew ? " affected" : ""}` },
      el("div", { class: "ph" }, photo, el("span", { class: "num" }, i + 1)),
      el("div", { class: "pbody" },
        el("div", { class: "ptop" }, el("h3", {}, p.name), isNew ? el("span", { class: "badge" }, "new in this version") : null),
        el("div", { class: "facts" },
          el("span", {}, `${p.startTime || ""}${p.durationMin ? ` · ${p.durationMin} min` : ""}`),
          p.costUsd !== undefined ? el("span", {}, Number(p.costUsd) ? `$${p.costUsd}` : "free") : null,
          el("span", { class: p.indoor ? "tag-in" : "tag-out" }, p.indoor ? "indoor" : "outdoor"),
          p.category ? el("span", {}, p.category) : null,
          p.verified === false ? el("span", { class: "tag-unv", title: "The geocoder could not confirm this place" }, "location unverified") : null,
        ),
        p.why ? el("p", {}, p.why) : null,
        p.winterNote ? el("p", { class: "note" }, el("b", {}, "Winter: "), p.winterNote) : null,
        p.localTip ? el("p", { class: "note" }, el("b", {}, "Local tip: "), p.localTip) : null,
        p.photoCredit ? el("p", { class: "credit" }, p.photoPage ? link(p.photoPage, p.photoCredit) : p.photoCredit) : null,
      ),
    );
  }

  function renderMap(day, added) {
    if (!window.L) return;
    if (!state.map) {
      state.map = L.map("map", { scrollWheelZoom: false });
      L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
        maxZoom: 19,
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
      }).addTo(state.map);
      state.layer = L.layerGroup().addTo(state.map);
    }
    state.layer.clearLayers();
    const pts = [];
    day.places.forEach((p, i) => {
      if (p.verified !== true || p.lat === undefined) return; // never plot an unconfirmed point
      const ll = [Number(p.lat), Number(p.lon)];
      pts.push(ll);
      const icon = L.divIcon({ className: "", html: `<div class="leaflet-num${added.has(p.id) ? " new" : ""}" style="width:26px;height:26px;line-height:22px">${i + 1}</div>`, iconSize: [26, 26], iconAnchor: [13, 13] });
      const m = L.marker(ll, { icon, title: p.name, alt: p.name }).addTo(state.layer);
      m.bindPopup(el("div", {}, el("b", {}, p.name), el("br"), `${p.startTime || ""} · ${p.indoor ? "indoor" : "outdoor"}`));
    });
    if (pts.length > 1) L.polyline(pts, { color: "#132640", weight: 2, opacity: .5, dashArray: "4 6" }).addTo(state.layer);
    const dest = state.trip.plan.plan.destination;
    if (pts.length) state.map.fitBounds(pts, { padding: [36, 36], maxZoom: 15 });
    else if (dest) state.map.setView([Number(dest.lat), Number(dest.lon)], 12);
    setTimeout(() => state.map.invalidateSize(), 50);
  }

  /* ---------------------------------------------------------------- history */

  function stepText(s) {
    switch (s.step) {
      case "load": return s.skipped ? `Skipped: ${s.skipped}` : `Loaded plan v${s.version} (${s.places} places)`;
      case "weather":
        if (s.error) return `Weather check failed: ${s.error}`;
        if (!s.window) return "Trip is beyond the 16-day forecast; weather not checked yet";
        return [`Open-Meteo forecast ${s.window[0]} to ${s.window[1]}: `,
          s.flaggedDays && s.flaggedDays.length ? s.flaggedDays.map((d) => d.impact).join("; ") : "no day flagged",
          s.source ? [" (", link(s.source, "data"), ")"] : ""];
      case "news":
        return [`GDELT news (${s.status}): ${s.articles} article(s)`,
          (s.headlines || []).length ? el("ul", {}, s.headlines.map((h) => el("li", {}, link(h.url, h.title)))) : ""];
      case "classify":
        if (s.error) return `Classification failed: ${s.error}`;
        return s.sent ? `${s.sent} headline(s) classified by ${s.model}: ${s.relevant} relevant` : "No headlines to classify";
      case "simulate": return `Demo simulation injected: ${s.title}`;
      case "alerts": return `${s.new} new alert(s), ${s.newSevere} of severity 2 or more`;
      case "replan":
        if (s.error) return `Re-plan failed: ${s.error}`;
        if (s.skipped) return `No re-plan: ${s.skipped}`;
        return `Re-planned ${(s.allowedDays || []).join(", ")}: ${s.changes} change(s)` + ((s.droppedUnverified || []).length ? `; dropped unverifiable: ${s.droppedUnverified.join(", ")}` : "");
      case "notify":
        if (s.skipped) return `No email: ${s.skipped}`;
        return s.sent ? "Email sent through Amazon SES" : `Email not sent: ${s.error}`;
      case "ended": return s.note;
      case "error": return `Error: ${s.error}`;
      default: return JSON.stringify(s);
    }
  }

  function renderHistory() {
    const h = state.hist;
    if (!h) return;
    const sig = JSON.stringify([h.versions.length, h.checks.length && h.checks[0].sk]);
    if (sig === state.histSig) return;
    state.histSig = sig;

    $("versions").replaceChildren(...(h.versions.length ? [...h.versions].reverse().map((v, i) => el("details", { open: i === 0 && v.version > 1 },
      el("summary", {}, `v${v.version}`, el("small", {}, `${v.createdAt ? new Date(v.createdAt * 1000).toLocaleString() : ""} · ${v.version === 1 ? "first plan" : `${v.changeLog.length} change(s)`}`)),
      v.changeLog.length ? el("ul", {}, v.changeLog.map(changeNode)) : el("p", { class: "empty" }, "Generated from the trip form."),
    )) : [el("p", { class: "empty" }, "No versions yet.")]));

    const alertsBox = h.alerts.length ? el("details", {}, el("summary", {}, `All alerts`, el("small", {}, String(h.alerts.length))), el("div", { class: "alerts" }, h.alerts.map(alertNode))) : null;
    if (alertsBox) $("versions").append(alertsBox);

    $("checks").replaceChildren(...(h.checks.length ? h.checks.map((c, i) => el("details", { open: i === 0 && !!c.steps },
      el("summary", {}, c.summary, el("small", {}, `${new Date(Number(c.sk.split("#")[1]) * 1000).toLocaleString()}${c.simulated ? " · simulated" : ""}`)),
      c.steps ? el("ul", {}, c.steps.map((s) => el("li", {}, el("span", { class: "step-name" }, s.step + ": "), stepText(s)))) : null,
    )) : [el("p", { class: "empty" }, "No checks yet.")]));
  }

  /* ---------------------------------------------------------------- buttons */

  $("btn-recheck").addEventListener("click", async () => {
    const btn = $("btn-recheck");
    btn.disabled = true;
    try {
      const q = SIMULATE ? `?simulate=${encodeURIComponent(SIMULATE)}` : "";
      const r = await api("POST", `/trips/${encodeURIComponent(state.id)}/recheck${q}`);
      toast(r.status === "already-checking" ? "A check is already running." : r.simulated ? "Re-checking, with a simulated alert for the demo…" : "Re-checking weather and local news…");
      state.trip.refreshing = true;
      renderChecked();
      state.timer = setTimeout(poll, 2500);
    } catch (ex) {
      toast(ex.message, true);
      btn.disabled = false;
    }
  });

  $("btn-email").addEventListener("click", async () => {
    const btn = $("btn-email");
    btn.disabled = true;
    try {
      await api("POST", `/trips/${encodeURIComponent(state.id)}/email`);
      toast("Sending the plan to your email…");
      setTimeout(poll, 4000);
    } catch (ex) {
      toast(ex.message, true);
    } finally {
      setTimeout(() => { btn.disabled = false; }, 4000);
    }
  });

  window.addEventListener("popstate", () => location.reload());

  /* ---------------------------------------------------------------- start */

  initForm();
  const tripId = params.get("trip");
  if (tripId) startTrip(tripId);
  else show("form");
})();
