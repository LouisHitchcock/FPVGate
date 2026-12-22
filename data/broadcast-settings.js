// Configuration > On Screen Displays.
//
// Builds the URL for the multi-pilot broadcast overlay (broadcast.html):
// a live preview first, then presets, themes, elements, layout and sponsor
// logos. Choices are kept in this browser; the overlay itself only reads
// its URL, so OBS needs nothing stored. The preview receives new options
// with postMessage, so the demo race keeps running while options change.
// Styles are the self-contained osd-* rules in settings-ui.css.
(function () {
  "use strict";

  const STORE = "fpvgateBroadcastOverlay";

  const ELEMENTS = [
    { group: "During the race", items: [
      { id: "tags", title: "Pilot tags", desc: "Name, channel and position on each pilot's feed. After a lap it shows the lap number and time for a few seconds." },
      { id: "clock", title: "Race clock", desc: "Elapsed or remaining time, the leader's lap and the heat name." },
      { id: "tower", title: "Timing tower", desc: "Live standings with gaps to the leader. Best in the side panel, where it covers no feeds." },
      { id: "strip", title: "Standings strip", desc: "Positions and gaps in one row. Best in the bottom band." },
      { id: "toast", title: "Callouts", desc: "Short banners for the holeshot, fastest lap, new leader and finishes." },
    ] },
    { group: "Between races", items: [
      { id: "lineup", title: "Up next card", desc: "The heat's pilots and channels before the start." },
      { id: "results", title: "Results card", desc: "Final positions, total times and best laps when the race stops." },
    ] },
  ];
  const LAYER_IDS = ELEMENTS.flatMap((g) => g.items.map((i) => i.id));

  // Icons share one frame: eight feed tiles, with the overlay's parts drawn
  // over them in the accent colour. Side panel and band presets shrink the
  // feeds to show the reserved space.
  const A = 'fill="var(--cfg-accent)"';
  const W = 'fill="var(--rf-well, #000)" opacity="0.7"';
  function feeds(area, opacity) {
    const w = area === "right" ? 84 : 104;
    const h = area === "bottom" ? 36 : 44;
    let s = "";
    for (let r = 0; r < 2; ++r)
      for (let c = 0; c < 4; ++c)
        s += `<rect x="${8 + (c * w) / 4}" y="${6 + (r * h) / 2}" width="${w / 4 - 1.2}" height="${h / 2 - 1.2}" rx="1.5" fill="currentColor" opacity="${opacity || 0.13}"/>`;
    return s;
  }
  const icon = (area, body, dim) => `<svg class="osd-svg" viewBox="0 0 120 56" aria-hidden="true">${feeds(area, dim)}${body}</svg>`;
  const tagsSvg = (() => {
    let s = "";
    for (let c = 0; c < 4; ++c) s += `<rect x="${9.5 + c * 26}" y="7.5" width="13" height="4" rx="1" ${A} opacity="0.85"/><rect x="${9.5 + c * 26}" y="44" width="13" height="4" rx="1" ${A} opacity="0.85"/>`;
    return s;
  })();
  const clockMid = `<rect x="47" y="24.5" width="26" height="7" rx="1.5" fill="currentColor" opacity="0.9"/><circle cx="51" cy="28" r="1.3" fill="#ff3b3b"/><rect x="55" y="26.8" width="14" height="2.4" rx="1" ${A}/>`;
  const sidePanel = (() => {
    let s = `<rect x="94" y="6" width="19" height="7" rx="1.5" fill="currentColor" opacity="0.9"/><rect x="94" y="15" width="19" height="27" rx="1.5" fill="currentColor" opacity="0.8"/><rect x="94" y="15" width="19" height="3" rx="1" ${A}/>`;
    for (let i = 0; i < 4; ++i) s += `<rect x="96" y="${20.5 + i * 5}" width="${14 - (i % 2) * 4}" height="2.2" rx="1" ${W}/>`;
    return s + `<rect x="94" y="44" width="19" height="6" rx="1.5" fill="none" stroke="currentColor" stroke-dasharray="2 1.5" opacity="0.6"/>`;
  })();
  const bandStrip = (() => {
    let s = `<rect x="8" y="44" width="24" height="7" rx="1.5" fill="currentColor" opacity="0.9"/><rect x="34" y="44" width="62" height="7" rx="1.5" fill="currentColor" opacity="0.8"/>`;
    for (let i = 0; i < 5; ++i) s += `<rect x="${36 + i * 12}" y="46.3" width="9" height="2.4" rx="1" ${i ? W : A}/>`;
    return s + `<rect x="98" y="44" width="15" height="7" rx="1.5" fill="none" stroke="currentColor" stroke-dasharray="2 1.5" opacity="0.6"/>`;
  })();
  const cardSvg = (() => {
    let s = `<rect x="36" y="9" width="48" height="38" rx="2" fill="currentColor" opacity="0.9"/><rect x="36" y="9" width="48" height="7" rx="2" ${A}/>`;
    for (let i = 0; i < 5; ++i) s += `<rect x="40" y="${19.5 + i * 5.3}" width="${34 - i * 3}" height="2.4" rx="1" ${W}/>`;
    return s;
  })();
  const toastSvg = `<rect x="44" y="8" width="32" height="6" rx="1.5" fill="currentColor" opacity="0.9"/><rect x="44" y="8" width="10" height="6" rx="1.5" fill="#b45cff"/>`;
  const slidersSvg = `<g stroke="var(--cfg-accent)" stroke-width="1.6" stroke-linecap="round"><line x1="40" y1="18" x2="80" y2="18"/><line x1="40" y1="28" x2="80" y2="28"/><line x1="40" y1="38" x2="80" y2="38"/></g><circle cx="52" cy="18" r="3" fill="currentColor"/><circle cx="70" cy="28" r="3" fill="currentColor"/><circle cx="58" cy="38" r="3" fill="currentColor"/>`;

  const PRESETS = [
    { id: "grid", title: "Pilot grid", layers: ["tags", "clock", "toast", "results"], area: "full",
      desc: "Small tags on each feed and the clock in the centre seam. Feeds fill the screen.",
      svg: icon("full", tagsSvg + clockMid + toastSvg) },
    { id: "panel", title: "Side panel", layers: ["tags", "clock", "tower", "toast", "lineup", "results"], area: "right",
      desc: "Feeds on the left, with the clock, timing tower and sponsors in a panel on the right.",
      svg: icon("right", sidePanel) },
    { id: "band", title: "Bottom band", layers: ["tags", "clock", "strip", "toast", "results"], area: "bottom",
      desc: "Feeds above a band with the clock, a standings strip and sponsors.",
      svg: icon("bottom", bandStrip) },
    { id: "cards", title: "Cards only", layers: ["lineup", "results"], area: "full",
      desc: "Up next before the start and results at the finish. Nothing during the race.",
      svg: icon("full", cardSvg) },
    { id: "custom", title: "Custom", layers: null, area: null,
      desc: "Your own mix of elements and layout, set below.",
      svg: icon("full", slidersSvg, 0.08) },
  ];

  const THEMES = [
    { id: "pitlane", title: "Pitlane", desc: "Dark motorsport panels with angled edges.",
      look: { bg: "#0b1018", panel: "#121a26", ink: "#fff", accent: "#ffcc00", radius: 0, font: "inherit" } },
    { id: "neon", title: "Neon", desc: "Violet glass with glowing outlines.",
      look: { bg: "#08041a", panel: "#1a0c3a", ink: "#e9fdff", accent: "#22e5ff", radius: 6, font: "inherit", glow: true } },
    { id: "clean", title: "Studio", desc: "Light, rounded cards for a polished look.",
      look: { bg: "#c9d2dd", panel: "#ffffff", ink: "#111827", accent: "#e11d48", radius: 5, font: "inherit" } },
    { id: "arcade", title: "Arcade", desc: "Chunky blocks, hard shadows and a scoreboard font.",
      look: { bg: "#0d0d22", panel: "#26265a", ink: "#ffe600", accent: "#ffe600", radius: 0, font: "Consolas, monospace", hard: true } },
  ];
  function themeSvg(t) {
    const l = t.look;
    const fx = l.glow ? ` stroke="${l.accent}" stroke-width="0.8"` : l.hard ? ` stroke="#000" stroke-width="1.2"` : "";
    const shadow = l.hard ? `<rect x="15.5" y="15.5" width="58" height="13" fill="#000"/><rect x="49.5" y="35.5" width="58" height="13" fill="#000"/>` : "";
    return `<svg class="osd-svg" viewBox="0 0 120 56" aria-hidden="true"><rect width="120" height="56" rx="4" fill="${l.bg}"/>${shadow}
      <rect x="14" y="14" width="58" height="13" rx="${l.radius}" fill="${l.panel}"${fx}/><rect x="14" y="14" width="10" height="13" rx="${l.radius}" fill="${l.accent}"/>
      <text x="28" y="23.5" font-size="7" font-weight="800" font-family="${l.font}" fill="${l.ink}">VIPER</text>
      <rect x="48" y="34" width="58" height="13" rx="${l.radius}" fill="${l.panel}"${fx}/>
      <text x="54" y="43.5" font-size="7" font-weight="800" font-family="${l.font}" fill="${l.ink}">1:24.6</text><circle cx="98" cy="40.5" r="2" fill="#ff3b3b"/></svg>`;
  }

  // Layout controls. "show" hides a control that cannot matter for the
  // current choices, rather than leaving a disabled one in the way.
  const LAYOUT = [
    { id: "area", title: "Feed area", desc: "Where your feed grid sits in OBS. A side panel or bottom band keeps the clock, standings and sponsors off the feeds.",
      options: [["full", "Full screen"], ["right", "Side panel"], ["bottom", "Bottom band"]] },
    { id: "grid", title: "Feed grid", desc: "Columns x rows of your video feeds, so tags line up with them.",
      options: [["4x2", "4 x 2"], ["2x2", "2 x 2"], ["3x2", "3 x 2"], ["3x3", "3 x 3"], ["4x1", "4 x 1"], ["2x4", "2 x 4"]], show: (p) => p.layers.includes("tags") },
    { id: "fill", title: "Tile order", desc: "Which pilot goes on which feed. By slot: feed 1 is always slot 1. Racing pilots: only pilots in this heat, packed from feed 1.",
      options: [["slot", "By slot"], ["racers", "Racing pilots"]], show: (p) => p.layers.includes("tags") },
    { id: "tag", title: "Tag position", desc: "Outer edges puts top-row tags at the top and bottom-row tags at the bottom, leaving the middle clear.",
      options: [["edge", "Outer edges"], ["bottom", "Bottom"], ["top", "Top"]], show: (p) => p.layers.includes("tags") },
    { id: "clock", title: "Clock position", desc: "Where the clock sits over the feeds.",
      options: [["center", "Centre"], ["top", "Top"], ["bottom", "Bottom"]], show: (p) => p.layers.includes("clock") && p.area === "full" },
    { id: "tower", title: "Tower side", desc: "Which side the timing tower sits on over the feeds.",
      options: [["left", "Left"], ["right", "Right"]], show: (p) => p.layers.includes("tower") && p.area === "full" },
    { id: "scale", title: "Size", desc: "Scales every panel. Feeds stay the same size.",
      options: [["0.85", "Small"], ["1", "Standard"], ["1.2", "Large"], ["1.4", "Extra large"]] },
    { id: "hold", title: "Results time", desc: "How long the results card stays up after the finish.",
      options: [["10", "10 s"], ["20", "20 s"], ["30", "30 s"], ["60", "1 min"], ["0", "Until next heat"]], show: (p) => p.layers.includes("results") },
  ];

  const SPOTS = [
    { id: "clock", title: "On the clock", desc: "A small logo beside the race clock, always on screen." },
    { id: "break", title: "Between races", desc: "A large logo when no race or card is up, and on the lineup and results cards." },
    { id: "corner", title: "Corner bug", desc: "A logo in the corner, or at the bottom of the side panel or band." },
  ];
  const SPIN = [["5", "5 s"], ["8", "8 s"], ["15", "15 s"], ["30", "30 s"]];

  const SINGLE = [
    { id: "horizontal", title: "Horizontal OSD", path: "/osd.html", size: "1920 x 1080",
      desc: "One pilot's timer, lap counter, stats and recent laps for 16:9 streams.",
      svg: `<svg class="osd-svg" viewBox="0 0 120 56" aria-hidden="true"><rect x="8" y="6" width="104" height="44" rx="2" fill="currentColor" opacity="0.1"/><rect x="14" y="11" width="34" height="10" rx="1.5" ${A}/><rect x="14" y="24" width="22" height="4" rx="1" fill="currentColor" opacity="0.5"/><rect x="14" y="33" width="15" height="11" rx="1.5" fill="currentColor" opacity="0.3"/><rect x="31" y="33" width="15" height="11" rx="1.5" fill="currentColor" opacity="0.3"/><rect x="80" y="11" width="26" height="33" rx="1.5" fill="currentColor" opacity="0.22"/></svg>` },
    { id: "vertical", title: "Vertical OSD", path: "/vert-osd.html", size: "1080 x 1440",
      desc: "The same information in a portrait layout for vertical streams or a side panel.",
      svg: `<svg class="osd-svg" viewBox="0 0 120 56" aria-hidden="true"><rect x="44" y="4" width="32" height="48" rx="2" fill="currentColor" opacity="0.1"/><rect x="48" y="8" width="24" height="8" rx="1.5" ${A}/><rect x="48" y="19" width="16" height="3" rx="1" fill="currentColor" opacity="0.5"/><rect x="48" y="26" width="11" height="8" rx="1.5" fill="currentColor" opacity="0.3"/><rect x="61" y="26" width="11" height="8" rx="1.5" fill="currentColor" opacity="0.3"/><rect x="48" y="37" width="24" height="11" rx="1.5" fill="currentColor" opacity="0.22"/></svg>` },
    { id: "handcam", title: "Handcam overlay", path: "/handcamOverlay", size: "1920 x 1080",
      desc: "A compact lap panel for a handcam shot, with an optional live RSSI graph.",
      svg: `<svg class="osd-svg" viewBox="0 0 120 56" aria-hidden="true"><rect x="8" y="6" width="104" height="44" rx="2" fill="currentColor" opacity="0.1"/><rect x="74" y="30" width="34" height="16" rx="1.5" fill="currentColor" opacity="0.8"/><rect x="77" y="33" width="14" height="4" rx="1" ${A}/><polyline points="12,40 20,38 26,30 30,41 38,36 46,39" fill="none" stroke="var(--cfg-accent)" stroke-width="1.6"/></svg>` },
  ];

  const DEFAULTS = { preset: "grid", layers: PRESETS[0].layers.slice(), area: "full", theme: "pitlane", grid: "4x2", fill: "slot",
    tag: "edge", clock: "center", tower: "left", scale: "1", hold: "30", anim: true, auto: true, demo: false, guides: false,
    sp: ["clock", "break"], spin: "8" };
  // URL parameter name for each layout option (all the same today).
  const URL_KEYS = ["area", "grid", "fill", "tag", "clock", "tower", "scale", "hold"];

  let prefs = load();

  function load() {
    const fresh = () => JSON.parse(JSON.stringify(DEFAULTS));
    try {
      const saved = JSON.parse(localStorage.getItem(STORE) || "null");
      if (!saved || typeof saved !== "object") return fresh();
      const p = { ...fresh(), ...saved };
      p.layers = Array.isArray(saved.layers) ? saved.layers.filter((l) => LAYER_IDS.includes(l)) : DEFAULTS.layers.slice();
      p.sp = Array.isArray(saved.sp) ? saved.sp.filter((s) => SPOTS.some((x) => x.id === s)) : DEFAULTS.sp.slice();
      for (const c of LAYOUT) if (!c.options.some(([v]) => v === p[c.id])) p[c.id] = DEFAULTS[c.id];
      if (!THEMES.some((t) => t.id === p.theme)) p.theme = DEFAULTS.theme;
      if (!PRESETS.some((x) => x.id === p.preset)) p.preset = "custom";
      if (!SPIN.some(([v]) => v === p.spin)) p.spin = DEFAULTS.spin;
      return p;
    } catch (e) {
      return fresh();
    }
  }
  function save() {
    try { localStorage.setItem(STORE, JSON.stringify(prefs)); } catch (e) { /* private mode */ }
  }

  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

  // Only non-default options go in the URL, so a copied link stays short.
  function query(extra) {
    const q = new URLSearchParams();
    q.set("layers", prefs.layers.join(","));
    for (const key of URL_KEYS) if (prefs[key] !== DEFAULTS[key]) q.set(key, prefs[key]);
    if (prefs.theme !== DEFAULTS.theme) q.set("theme", prefs.theme);
    if (!prefs.auto) q.set("auto", "0");
    if (!prefs.anim) q.set("anim", "0");
    if (prefs.sp.join(",") !== DEFAULTS.sp.join(",")) q.set("sp", prefs.sp.join(","));
    if (prefs.spin !== DEFAULTS.spin) q.set("spin", prefs.spin);
    if (prefs.demo) q.set("demo", "1");
    if (prefs.guides) q.set("bg", "1");
    for (const [k, v] of Object.entries(extra || {})) q.set(k, v);
    return q.toString().replace(/%2C/g, ",");
  }
  const overlayUrl = () => location.origin + "/broadcast.html?" + query();
  const previewQuery = () => query({ demo: "1", bg: "1", speed: "3" });

  function copy(text, button) {
    const done = (ok) => {
      if (!button) return;
      const label = button.textContent;
      button.textContent = ok ? "Copied" : "Copy failed";
      setTimeout(() => { button.textContent = label; }, 1500);
    };
    // The gate is served over plain HTTP, where the Clipboard API is missing.
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(text).then(() => done(true), () => done(fallback(text)));
    } else done(fallback(text));
  }
  function fallback(text) {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.cssText = "position:fixed;left:-9999px;top:0";
    document.body.appendChild(area);
    area.select();
    let ok = false;
    try { ok = document.execCommand("copy"); } catch (e) { ok = false; }
    area.remove();
    return ok;
  }

  // ------------------------------------------------------------ markup

  const toggle = (attr, id, on, title, desc) => `<label class="osd-toggle">
      <span class="osd-toggle-copy"><b>${title}</b><small>${desc}</small></span>
      <input type="checkbox" ${attr}="${id}"${on ? " checked" : ""}></label>`;

  const segmented = (c) => `<div class="osd-field" data-osd-field="${c.id}">
      <div class="osd-field-copy"><b id="osdLbl-${c.id}">${c.title}</b><small>${c.desc}</small></div>
      <div class="osd-seg" role="radiogroup" aria-labelledby="osdLbl-${c.id}">${c.options.map(([v, t]) =>
        `<button type="button" role="radio" data-osd-set="${c.id}" data-value="${v}">${t}</button>`).join("")}</div></div>`;

  const card = (attr, item, extra) => `<button type="button" class="osd-card" ${attr}="${item.id}" role="radio">
      <div class="osd-card-art">${item.svg}</div>
      <div class="osd-card-head"><strong>${item.title}</strong>${extra || ""}</div>
      <small>${item.desc}</small></button>`;

  function renderBroadcast(host) {
    host.innerHTML = `
      <div class="osd-hero">
        <div class="osd-preview" aria-label="Overlay preview with a simulated race">
          <iframe title="Broadcast overlay preview" tabindex="-1"></iframe>
          <span class="osd-preview-tag">Preview: simulated race</span>
        </div>
        <div class="osd-url">
          <input type="text" readonly aria-label="Overlay URL for OBS" data-osd-url>
          <button type="button" class="cfg-primary" data-osd-act="copy">Copy URL</button>
          <button type="button" data-osd-act="open">Open</button>
        </div>
        <p class="osd-note">Add this URL to OBS as a Browser Source, 1920 x 1080, above your feed grid. Changes here update the URL, so copy it again after changing anything.</p>
        <div class="osd-panel osd-panel-tight">
          ${toggle("data-osd-flag", "demo", prefs.demo, "Demo race in OBS", "The overlay runs a simulated race instead of reading the gate, so you can set up scenes without flying. Turn off before going live.")}
          ${toggle("data-osd-flag", "guides", prefs.guides, "Feed guides in OBS", "Draws placeholder feeds and reserved areas behind the overlay, to line it up with your video sources.")}
        </div>
      </div>

      <h3 class="osd-h">Preset</h3>
      <div class="osd-cards osd-cards-5" role="radiogroup" aria-label="Overlay preset">${PRESETS.map((p) => card("data-osd-preset", p)).join("")}</div>

      <h3 class="osd-h">Theme</h3>
      <div class="osd-cards osd-cards-4" role="radiogroup" aria-label="Overlay theme">${THEMES.map((t) => card("data-osd-theme", { ...t, svg: themeSvg(t) })).join("")}</div>

      <h3 class="osd-h">Elements</h3>
      <div class="osd-elements">${ELEMENTS.map((g) => `<div class="osd-panel">
        <div class="osd-panel-h">${g.group}</div>
        ${g.items.map((i) => toggle("data-osd-layer", i.id, prefs.layers.includes(i.id), i.title, i.desc)).join("")}</div>`).join("")}
        <div class="osd-panel">
          <div class="osd-panel-h">Behaviour</div>
          ${toggle("data-osd-flag", "auto", prefs.auto, "Hide when nothing changes", "Tags fold to name and position, and the tower, strip and clock slide away until the order changes, a lap is set or the race starts or ends. Parts in a side panel or band stay put.")}
          ${toggle("data-osd-flag", "anim", prefs.anim, "Animations", "Lap sweeps, position changes and card transitions. Turn off for a still look or a slow streaming PC.")}
        </div>
      </div>

      <h3 class="osd-h">Layout</h3>
      <div class="osd-panel osd-layout">${LAYOUT.map(segmented).join("")}</div>

      <h3 class="osd-h">Sponsors</h3>
      <div class="osd-panel osd-sponsors">
        <p class="osd-note">Transparent PNG logos, up to 512 KB each, stored on the gate's SD card. Several logos take turns in each spot, so no other part has to make room.</p>
        <div class="osd-logos" data-osd-logos><span class="osd-note">Loading logos...</span></div>
        <div class="osd-upload">
          <label class="osd-upload-btn"><input type="file" accept="image/png" multiple data-osd-upload hidden><span>Add PNG logos</span></label>
          <span class="osd-upload-msg" data-osd-upload-msg role="status"></span>
        </div>
        <div class="osd-spots">${SPOTS.map((s) => toggle("data-osd-spot", s.id, prefs.sp.includes(s.id), s.title, s.desc)).join("")}</div>
        <div class="osd-field" data-osd-field="spin">
          <div class="osd-field-copy"><b id="osdLbl-spin">Change logo every</b><small>With more than one logo, each spot moves to the next one at this interval.</small></div>
          <div class="osd-seg" role="radiogroup" aria-labelledby="osdLbl-spin">${SPIN.map(([v, t]) => `<button type="button" role="radio" data-osd-set="spin" data-value="${v}">${t}</button>`).join("")}</div>
        </div>
      </div>`;
    sync(host);
    preview(host);
    loadLogos(host);
  }

  // Brings every control in line with prefs without rebuilding the markup,
  // so focus and scroll position stay where they are.
  function sync(host) {
    host.querySelectorAll("[data-osd-preset]").forEach((b) => setActive(b, b.dataset.osdPreset === prefs.preset));
    host.querySelectorAll("[data-osd-theme]").forEach((b) => setActive(b, b.dataset.osdTheme === prefs.theme));
    host.querySelectorAll("[data-osd-layer]").forEach((i) => { i.checked = prefs.layers.includes(i.dataset.osdLayer); });
    host.querySelectorAll("[data-osd-spot]").forEach((i) => { i.checked = prefs.sp.includes(i.dataset.osdSpot); });
    host.querySelectorAll("[data-osd-flag]").forEach((i) => { i.checked = !!prefs[i.dataset.osdFlag]; });
    host.querySelectorAll("[data-osd-set]").forEach((b) => setActive(b, prefs[b.dataset.osdSet] === b.dataset.value));
    for (const c of LAYOUT) {
      const row = host.querySelector(`[data-osd-field="${c.id}"]`);
      if (row) row.hidden = !!c.show && !c.show(prefs);
    }
    const spin = host.querySelector('[data-osd-field="spin"]');
    if (spin) spin.hidden = !prefs.sp.length;
    const url = host.querySelector("[data-osd-url]");
    if (url) url.value = overlayUrl();
  }
  function setActive(el, on) {
    el.classList.toggle("is-active", on);
    el.setAttribute("aria-checked", on ? "true" : "false");
  }

  // ------------------------------------------------------------ preview

  // The overlay's demo race over placeholder feeds, at triple speed. It
  // loads only while on screen; later changes go in by postMessage.
  let observer = null;
  let resizer = null;
  let previewFrame = null;
  function preview(host) {
    const box = host.querySelector(".osd-preview");
    const frame = box && box.querySelector("iframe");
    if (!frame) return;
    previewFrame = frame;
    const fit = () => { if (box.clientWidth) frame.style.transform = `scale(${box.clientWidth / 1920})`; };
    fit();
    if (resizer) resizer.disconnect();
    if (window.ResizeObserver) { resizer = new ResizeObserver(fit); resizer.observe(box); }
    const load = () => { if (!frame.getAttribute("src")) frame.setAttribute("src", "/broadcast.html?" + previewQuery()); };
    if (observer) observer.disconnect();
    if (window.IntersectionObserver) {
      observer = new IntersectionObserver((entries) => {
        if (entries.some((e) => e.isIntersecting)) { fit(); load(); } else frame.removeAttribute("src");
      });
      observer.observe(box);
    } else load();
  }
  function pushPreview() {
    const frame = previewFrame;
    if (!frame || !frame.getAttribute("src")) return;
    try {
      frame.contentWindow.postMessage({ type: "fpvgate-broadcast", query: previewQuery() }, location.origin);
    } catch (e) {
      frame.setAttribute("src", "/broadcast.html?" + previewQuery());
    }
  }

  // ------------------------------------------------------------ sponsors

  let logoState = { sd: true, maxBytes: 524288, maxCount: 12, sponsors: [] };

  async function loadLogos(host) {
    const box = host.querySelector("[data-osd-logos]");
    if (!box) return;
    try {
      const r = await fetch("/api/sponsors", { cache: "no-store" });
      if (!r.ok) throw new Error("HTTP " + r.status);
      logoState = await r.json();
    } catch (e) {
      box.innerHTML = '<span class="osd-note">Sponsor logos need firmware 1.9.1 or later.</span>';
      const btn = host.querySelector(".osd-upload-btn");
      if (btn) btn.classList.add("is-disabled");
      return;
    }
    const list = logoState.sponsors || [];
    if (!logoState.sd) {
      box.innerHTML = '<span class="osd-warn">Insert an SD card to add sponsor logos.</span>';
    } else if (!list.length) {
      box.innerHTML = '<span class="osd-note">No logos yet. The preview shows placeholders where they will go.</span>';
    } else {
      box.innerHTML = list.map((s) => `<figure class="osd-logo">
        <img alt="${esc(s.name)}" src="/api/sponsor-image?name=${encodeURIComponent(s.name)}&v=${s.bytes}">
        <figcaption><span>${esc(s.name)}</span><small>${Math.ceil(s.bytes / 1024)} KB</small></figcaption>
        <button type="button" class="osd-logo-del" data-osd-del="${esc(s.name)}" aria-label="Remove ${esc(s.name)}" title="Remove">&times;</button></figure>`).join("");
    }
    const btn = host.querySelector(".osd-upload-btn");
    if (btn) btn.classList.toggle("is-disabled", !logoState.sd || list.length >= logoState.maxCount);
  }

  // Logo names follow the gate's template name rules.
  function logoName(file) {
    const base = file.name.replace(/\.png$/i, "").replace(/[^A-Za-z0-9 _-]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 40).trim();
    return base || "Logo " + ((logoState.sponsors || []).length + 1);
  }

  async function upload(host, files) {
    const msg = host.querySelector("[data-osd-upload-msg]");
    const say = (text, bad) => { if (msg) { msg.textContent = text; msg.classList.toggle("is-bad", !!bad); } };
    const max = logoState.maxBytes || 524288;
    let done = 0;
    for (const file of files) {
      if (file.type && file.type !== "image/png") { say(file.name + " is not a PNG.", true); continue; }
      if (file.size > max) { say(`${file.name} is larger than ${Math.round(max / 1024)} KB.`, true); continue; }
      say("Uploading " + file.name + "...");
      try {
        const r = await fetch("/api/sponsors?name=" + encodeURIComponent(logoName(file)), {
          method: "POST", headers: { "Content-Type": "image/png" }, body: file });
        if (!r.ok) {
          let error = "HTTP " + r.status;
          try { error = (await r.json()).error || error; } catch (e) { /* plain text */ }
          say(file.name + ": " + error, true);
          continue;
        }
        done++;
      } catch (e) {
        say(file.name + ": upload failed.", true);
      }
    }
    if (done) say(done === 1 ? "Logo added." : done + " logos added.");
    await loadLogos(host);
    pushPreview();
  }

  async function removeLogo(host, name) {
    const msg = host.querySelector("[data-osd-upload-msg]");
    try {
      const r = await fetch("/api/sponsors?name=" + encodeURIComponent(name), { method: "DELETE" });
      if (!r.ok) {
        let error = "HTTP " + r.status;
        try { error = (await r.json()).error || error; } catch (e) { /* plain text */ }
        if (msg) { msg.textContent = error; msg.classList.add("is-bad"); }
      }
    } catch (e) { /* the list reload shows what is left */ }
    await loadLogos(host);
    pushPreview();
  }

  // ------------------------------------------------------------ events

  function matchPreset() {
    const key = prefs.layers.join(",");
    const hit = PRESETS.find((p) => p.layers && p.layers.join(",") === key && p.area === prefs.area);
    return hit ? hit.id : "custom";
  }

  function changed(host, previewToo) {
    save();
    sync(host);
    if (previewToo !== false) pushPreview();
  }

  function onBroadcastEvent(host, e) {
    const t = e.target;
    const near = (sel) => (t.closest ? t.closest(sel) : null);
    if (e.type === "click") {
      const preset = near("[data-osd-preset]");
      if (preset) {
        const p = PRESETS.find((x) => x.id === preset.dataset.osdPreset);
        prefs.preset = p.id;
        if (p.layers) prefs.layers = p.layers.slice();
        if (p.area) prefs.area = p.area;
        return changed(host);
      }
      const theme = near("[data-osd-theme]");
      if (theme) { prefs.theme = theme.dataset.osdTheme; return changed(host); }
      const set = near("[data-osd-set]");
      if (set) {
        prefs[set.dataset.osdSet] = set.dataset.value;
        if (set.dataset.osdSet === "area") prefs.preset = matchPreset();
        return changed(host);
      }
      const act = near("[data-osd-act]");
      if (act) {
        if (act.dataset.osdAct === "open") window.open(overlayUrl(), "_blank");
        else copy(overlayUrl(), act);
        return;
      }
      const del = near("[data-osd-del]");
      if (del) { removeLogo(host, del.dataset.osdDel); return; }
      return;
    }
    if (e.type !== "change") return;
    if (t.dataset.osdLayer) {
      const on = new Set(prefs.layers);
      if (t.checked) on.add(t.dataset.osdLayer); else on.delete(t.dataset.osdLayer);
      prefs.layers = LAYER_IDS.filter((l) => on.has(l));
      prefs.preset = matchPreset();
      changed(host);
    } else if (t.dataset.osdSpot) {
      const on = new Set(prefs.sp);
      if (t.checked) on.add(t.dataset.osdSpot); else on.delete(t.dataset.osdSpot);
      prefs.sp = SPOTS.map((s) => s.id).filter((s) => on.has(s));
      changed(host);
    } else if (t.dataset.osdFlag) {
      prefs[t.dataset.osdFlag] = t.checked;
      // Demo and guides only change the OBS URL; the preview always has both.
      changed(host, t.dataset.osdFlag !== "demo" && t.dataset.osdFlag !== "guides");
    } else if (t.hasAttribute && t.hasAttribute("data-osd-upload")) {
      const files = Array.from(t.files || []);
      t.value = "";
      if (files.length) upload(host, files);
    }
  }

  // ------------------------------------------------------------ single-pilot overlays

  function renderSingle(host) {
    host.innerHTML = `<p class="osd-note">One pilot's laps and stats, for single-pilot gates or a featured pilot.</p>
      <div class="osd-cards osd-cards-3">${SINGLE.map((o) => `<div class="osd-card osd-single-card">
        <div class="osd-card-art">${o.svg}</div>
        <div class="osd-card-head"><strong>${o.title}</strong><span class="osd-pill">${o.size}</span></div>
        <small>${o.desc}</small>
        <div class="osd-single-actions"><button type="button" class="cfg-primary" data-osd-copy="${o.path}">Copy URL</button><button type="button" data-osd-open="${o.path}">Open</button></div>
      </div>`).join("")}</div>`;
  }

  function onSingleClick(e) {
    const open = e.target.closest && e.target.closest("[data-osd-open]");
    const copyBtn = e.target.closest && e.target.closest("[data-osd-copy]");
    if (open) window.open(location.origin + open.dataset.osdOpen, "_blank");
    else if (copyBtn) copy(location.origin + copyBtn.dataset.osdCopy, copyBtn);
  }

  function init() {
    const broadcast = document.getElementById("osdBroadcastHost");
    const single = document.getElementById("osdSingleHost");
    if (broadcast && !broadcast.dataset.ready) {
      broadcast.dataset.ready = "1";
      renderBroadcast(broadcast);
      broadcast.addEventListener("click", (e) => onBroadcastEvent(broadcast, e));
      broadcast.addEventListener("change", (e) => onBroadcastEvent(broadcast, e));
    }
    if (single && !single.dataset.ready) {
      single.dataset.ready = "1";
      renderSingle(single);
      single.addEventListener("click", onSingleClick);
    }
  }

  window.BroadcastSettings = { init, copy, query: () => query(), presets: PRESETS.map((p) => p.id), themes: THEMES.map((t) => t.id) };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
