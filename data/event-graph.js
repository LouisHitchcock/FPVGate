// Node Editor: a node-based workspace for the Event Director document.
//
// The graph is a projection of the one event stored on the gate plus optional
// graph-flow helpers (Seeders, Cutlines, and stage metadata in event.graphFlow):
//   Pilot roster ─▶ [Seeder] ─▶ Group.pilots
//   Format       ─▶ Group.format             (group.formatId)
//   Group        ─▶ Block/Stage.input[i]     (block.groupIds[i], input order = race order)
//   Block/Stage  ─▶ [Cutline] ─▶ Next Groups / Seeders (Advance & Drop outputs)
//   Block/Stage  ─▶ Schedule.input[i]        (schedule.blocks[i])
//   Schedule     ─▶ Heat                     (the heat selected in the preview)
// Node positions live in event.graphLayout and extra flow helpers in event.graphFlow
// (both preserved verbatim by the gate with zero ESP32 Budget RAM overhead).

import { makeTemplate, readTemplate, applyTemplateTo, templateNameError } from "./event-templates.js";

const clone = value => JSON.parse(JSON.stringify(value));
const esc = value => String(value ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const baseKey = key => String(key || "").split(":")[0];
const branchOf = key => String(key || "").split(":")[1] || "";
const idOf = key => Number(baseKey(key).split("-")[1]);
const kindOf = key => baseKey(key).split("-")[0];
const MAX_HEATS = 240, SLOTS = 8, NARROW = 720, ELO_START = 1500, ELO_K = 32;
const COL = { roster: 0, format: 0, group: 260, block: 540, schedule: 820, heat: 1080 };
const POINTS = [10, 8, 6, 5, 4, 3, 2, 1];

const WIN_MODES = {
  first_to: "First to lap limit",
  most_laps: "Most laps, fastest time",
  fastest_consecutive: "Fastest 3 consecutive",
  fastest_lap: "Fastest single lap",
};
const WIN_SHORT = {
  first_to: "First to laps",
  most_laps: "Most laps",
  fastest_consecutive: "Best 3 consec",
  fastest_lap: "Fastest lap",
};
const METRICS = {
  best3: "Best 3 consecutive",
  best2: "Best 2 consecutive",
  best: "Fastest single lap",
  most_laps: "Most laps / total time",
  points: "Heat points (10-8-6…)",
  elo: "Elo rating",
};
const SEED_METHODS = {
  snake: "Snake seeding (balanced)",
  roster: "Roster order",
  random: "Random shuffle",
  best3: "Best 3 consecutive (tiered)",
  best: "Fastest lap (tiered)",
  elo: "Elo rating (tiered)",
};
const FORMAT_PRESETS = {
  qual:     { name: "Qualifier · 2m", maxLaps: 0, timeLimitS: 120, minLapS: 3, countdown: 0, win: "fastest_consecutive" },
  race:     { name: "Race · 3 laps",  maxLaps: 3, timeLimitS: 0,   minLapS: 3, countdown: 0, win: "first_to" },
  finals:   { name: "Finals · 5 laps", maxLaps: 5, timeLimitS: 0,  minLapS: 3, countdown: 0, win: "first_to" },
  practice: { name: "Practice · 2m",  maxLaps: 0, timeLimitS: 120, minLapS: 3, countdown: 0, win: "fastest_lap" },
};
const STAGES = {
  rotate:         { label: "Rotation",       badge: "ROTATION",      kind: "rotate", times: 3, css: "rotate",   accent: "var(--ng-block)" },
  each:           { label: "Repeat",         badge: "REPEAT",        kind: "each",   times: 3, css: "each",     accent: "var(--ng-block)" },
  qualifying:     { label: "Qualifier",      badge: "QUALIFIER",     kind: "rotate", times: 3, css: "qual",     accent: "var(--ng-qual)" },
  open_qualifier: { label: "Open Qualifier", badge: "OPEN QUAL",     kind: "each",   times: 3, css: "openqual", accent: "var(--ng-openqual)" },
  single_elim:    { label: "Single Elim",    badge: "SINGLE ELIM",   kind: "rotate", times: 1, css: "elim",     accent: "var(--ng-elim)" },
  double_elim:    { label: "Double Elim",    badge: "DOUBLE ELIM",   kind: "rotate", times: 1, css: "elim",     accent: "var(--ng-elim)" },
  ladder_mains:   { label: "Ladder Mains",   badge: "LADDER MAINS",  kind: "each",   times: 1, css: "ladder",   accent: "var(--ng-ladder)" },
  chase_the_ace:  { label: "Chase the Ace",  badge: "CHASE THE ACE", kind: "each",   times: 3, css: "ace",      accent: "var(--ng-ace)" },
};

const button = (act, text, extra = "") => `<button type="button" data-ng-act="${act}"${extra}>${text}</button>`;
const fmtMs = ms => ms == null ? "–" : (ms / 1000).toFixed(2) + "s";
const asc = (a, b) => a == null ? (b == null ? 0 : 1) : b == null ? -1 : a - b;

function bestLap(laps) {
  const valid = (laps || []).slice(1);
  return valid.length ? Math.min(...valid) : null;
}
function bestConsec(laps, n) {
  const valid = (laps || []).slice(1);
  if (valid.length < n) return null;
  let sum = valid.slice(0, n).reduce((s, t) => s + t, 0), best = sum;
  for (let i = n; i < valid.length; i++) {
    sum += valid[i] - valid[i - n];
    best = Math.min(best, sum);
  }
  return best;
}
function raceRow(pilotId, laps, fmt) {
  const lapCount = Math.max(0, (laps || []).length - 1);
  const target = fmt && fmt.maxLaps > 0 ? fmt.maxLaps : 0;
  return {
    pilotId, lapCount,
    total: (laps || []).reduce((s, t) => s + t, 0),
    toTarget: target && lapCount >= target ? laps.slice(0, target + 1).reduce((s, t) => s + t, 0) : null,
    best: bestLap(laps),
    best2: bestConsec(laps, 2),
    best3: bestConsec(laps, 3),
  };
}
function byLaps(a, b) { return b.lapCount - a.lapCount || a.total - b.total; }
function compareWin(win) {
  switch (win) {
    case "first_to": return (a, b) => asc(a.toTarget, b.toTarget) || byLaps(a, b);
    case "fastest_lap": return (a, b) => asc(a.best, b.best) || byLaps(a, b);
    case "fastest_consecutive": return (a, b) => asc(a.best3, b.best3) || byLaps(a, b);
    default: return byLaps;
  }
}


function parseRgb(val) {
  const c = document.createElement("canvas").getContext("2d");
  if (!c) return [38, 50, 56];
  c.fillStyle = "#263238";
  c.fillStyle = val || "#263238";
  const s = c.fillStyle;
  if (s[0] === "#") return s.slice(1).match(/../g).map(h => parseInt(h, 16));
  return (s.match(/[\d.]+/g) || [38, 50, 56]).slice(0, 3).map(Number);
}
function relLum(rgb) {
  const f = rgb.map(v => v / 255).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
  return f[0] * .2126 + f[1] * .7152 + f[2] * .0722;
}
function contrastRatio(a, b) {
  const x = relLum(a), y = relLum(b);
  return (Math.max(x, y) + .05) / (Math.min(x, y) + .05);
}
function readableColor(fg, bg, min = 4.5) {
  if (typeof SettingsUI !== "undefined" && typeof SettingsUI.accessible === "function") return SettingsUI.accessible(fg, bg, min);
  const f = parseRgb(fg), b = parseRgb(bg), t = contrastRatio([0, 0, 0], b) > contrastRatio([255, 255, 255], b) ? [0, 0, 0] : [255, 255, 255];
  for (let i = 0; i <= 100; i += 5) {
    const rgb = f.map((v, k) => Math.round(v + (t[k] - v) * i / 100));
    if (contrastRatio(rgb, b) >= min) return `rgb(${rgb.join(",")})`;
  }
  return `rgb(${t.join(",")})`;
}
function applyGraphTheme(root) {
  const css = getComputedStyle(document.documentElement);
  const get = (k, fb) => css.getPropertyValue(k).trim() || fb;
  const card = get("--background-color", "#263238");
  const cardRgb = parseRgb(card);
  const dark = relLum(cardRgb) < .35;
  let panel = get("--bg-secondary", dark ? "#37474f" : "#f1f1f1");
  // Guard against legacy themes where --bg-secondary stays light on a dark background.
  if (dark && relLum(parseRgb(panel)) >= .5) {
    panel = `rgb(${cardRgb.map(v => Math.round(v * .88 + 255 * .12)).join(",")})`;
  }
  let accent = get("--primary-color", "#009688");
  let accentDark = get("--primary-color-dark", accent);
  // Default :root uses #FAFAFA as --primary-color on #FFFFFF; fall back to FPVGate Lighter teal.
  if (contrastRatio(parseRgb(accent), cardRgb) < 1.8) { accent = "#00897b"; accentDark = "#00695c"; }
  const accRgb = parseRgb(accent);
  const accentInk = contrastRatio([255, 255, 255], accRgb) >= contrastRatio([23, 35, 41], accRgb) ? "#ffffff" : "#172329";
  const text = readableColor(readableColor(get("--text-color", dark ? "#eceff1" : "#212121"), card, 4.5), panel, 4.5);
  const dim = `color-mix(in srgb, ${text} ${dark ? "72%" : "68%"}, ${panel})`;
  const bg = dark ? `color-mix(in srgb, ${card} 82%, #000)` : `color-mix(in srgb, ${panel} 62%, ${card})`;
  const line = dark ? `color-mix(in srgb, ${text} 7%, ${panel})` : `color-mix(in srgb, ${text} 12%, ${panel})`;
  const lineSoft = dark ? `color-mix(in srgb, ${text} 5%, ${card})` : `color-mix(in srgb, ${text} 9%, ${card})`;
  const dot = `color-mix(in srgb, ${text} ${dark ? "14%" : "16%"}, transparent)`;
  root.dataset.ngTone = dark ? "dark" : "light";
  const vars = { bg, panel, card, btn: card, field: card, text, dim, line, "line-soft": lineSoft, dot, accent, "accent-dark": accentDark, "accent-ink": accentInk };
  for (const [k, v] of Object.entries(vars)) root.style.setProperty("--ng-" + k, v);
}

export function mountEventGraph(root, api) {
  if (!document.querySelector("link[data-node-graph]")) {
    const css = document.createElement("link");
    css.rel = "stylesheet";
    css.href = new URL("./event-graph.css", import.meta.url).href;
    css.dataset.nodeGraph = "";
    document.head.append(css);
  }

  const MAX_HISTORY = 60;
  const undoStack = [], redoStack = [];
  let baseline, draft, version;
  function reset(keep, clearHistory = true) {
    baseline = clone(api.event);
    version = api.version;
    draft = keep && keep.version === version ? clone(keep.draft) : clone(baseline);
    if (clearHistory) { undoStack.length = 0; redoStack.length = 0; }
  }
  reset(api.kept);

  let selected = "schedule", step = null, pending = false, message = "";
  let scale = 1, pan = { x: 24, y: 24 }, fitted = false, frame = 0;
  let gesture = null, pinch = null, dropMenu = null;
  const pointers = new Map();
  let sized = root.clientWidth > 0;
  let libraryOpen = root.clientWidth > NARROW, inspectorOpen = root.clientWidth > NARROW;

  root.classList.add("ng-root");
  applyGraphTheme(root);
  const themeObserver = new MutationObserver(() => applyGraphTheme(root));
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "style"] });
  root.innerHTML = `<section class="ng-work" aria-label="Node Editor">
    <div class="ng-toolbar" role="toolbar" aria-label="Node Editor">
      ${button("library", "Library", ' aria-controls="ngLibrary"')}
      <button type="button" class="ng-name" data-ng-act="rename-event" title="Click to rename event"></button>
      <span class="ng-badge" aria-live="polite"></span>
      <span class="ng-spacer"></span>
      ${button("out", "−", ' class="ng-tb-zoom" aria-label="Zoom out"')}${button("in", "+", ' class="ng-tb-zoom" aria-label="Zoom in"')}
      ${button("fit", "Fit")}${button("arrange", "Tidy")}${button("clear-plan", "Clear nodes", ' title="Remove every node except the pilot roster"')}
      ${button("inspector", "Inspector", ' aria-controls="ngInspector"')}
      ${button("reload", "Reload")}${button("apply", "Apply", ' class="ng-primary"')}
    </div>
    <div class="ng-body">
      <button type="button" class="ng-backdrop" data-ng-act="close-sheets" aria-label="Close panel"></button>
      <aside class="ng-library" id="ngLibrary" aria-label="Node library">
        <div class="ng-sheet-head"><span class="ng-sheet-pill" aria-hidden="true"></span><strong>Add to plan</strong>${button("close-sheets", "✕", ' class="ng-sheet-close" aria-label="Close library"')}</div>
        <div class="ng-lib-grid">
        <h3>Participants &amp; Flow</h3>
        ${button("add-pilots-node", "＋ Pilots", ' class="ng-lib-stage" style="--ng-lib-accent:var(--ng-pilots)"')}${button("import", "Import pilots…")}${button("build-groups", "Form groups")}${button("add-group", "＋ Group", ' class="ng-lib-stage" style="--ng-lib-accent:var(--ng-group)"')}
        ${button("add-seeder", "＋ Seeder", ' class="ng-lib-stage" style="--ng-lib-accent:var(--ng-seeder)"')}
        ${button("add-cutline", "＋ Cutline / Advance", ' class="ng-lib-stage" style="--ng-lib-accent:var(--ng-cutline)"')}
        <h3>Race plan</h3>
        ${button("add-format", "＋ Format", ' class="ng-lib-stage" style="--ng-lib-accent:var(--ng-format)"')}
        ${button("add-qualifying", "＋ Qualifier", ' class="ng-lib-stage" style="--ng-lib-accent:var(--ng-qual)"')}
        ${button("add-open_qualifier", "＋ Open Qual (ZippyQ)", ' class="ng-lib-stage" style="--ng-lib-accent:var(--ng-openqual)"')}
        ${button("add-single_elim", "＋ Single Elim", ' class="ng-lib-stage" style="--ng-lib-accent:var(--ng-elim)"')}
        ${button("add-double_elim", "＋ Double Elim", ' class="ng-lib-stage" style="--ng-lib-accent:var(--ng-elim)"')}
        ${button("add-ladder_mains", "＋ Ladder Mains", ' class="ng-lib-stage" style="--ng-lib-accent:var(--ng-ladder)"')}
        ${button("add-chase_the_ace", "＋ Chase the Ace", ' class="ng-lib-stage" style="--ng-lib-accent:var(--ng-ace)"')}
        ${button("add-rotate", "＋ Rotation", ' class="ng-lib-stage" style="--ng-lib-accent:var(--ng-block)"')}${button("add-each", "＋ Repeat", ' class="ng-lib-stage" style="--ng-lib-accent:var(--ng-block)"')}
        <h3>Templates</h3>
        ${button("tpl-qual-finals", "Qualifying → Finals", ' class="ng-lib-tpl"')}
        ${button("tpl-double-elim", "Qual → Double Elim", ' class="ng-lib-tpl"')}
        ${button("tpl-ladder-mains", "Ladder Mains (C→B→A)", ' class="ng-lib-tpl"')}
        ${button("tpl-single-elim", "Single Elimination", ' class="ng-lib-tpl"')}
        ${button("tpl-open-qual", "Open Qual (ZippyQ)", ' class="ng-lib-tpl"')}
        <h3>Custom templates</h3>
        <div class="ng-saved-tpls" aria-live="polite"><p class="ng-hint">Loading…</p></div>
        ${button("template-save", "Save plan as template…")}
        ${button("template-export", "Export plan as template file")}
        ${button("template-import", "Import template file…")}
        <h3>Event file</h3>
        ${button("event-export", "Export event")}${button("event-import", "Import event…")}
        <h3>Run</h3>
        ${button("pick-schedule", "Heat schedule")}${button("pick-heat", "Next heat")}
        <p class="ng-hint">Drag output (right) to input (left), or drop a wire on empty canvas to spawn &amp; connect a new node.</p>
        </div>
      </aside>
      <div class="ng-view" tabindex="0" role="application" aria-label="Race plan canvas">
        <div class="ng-world"><svg class="ng-wires" aria-hidden="true"></svg><div class="ng-nodes"></div></div>
        <div class="ng-zoom-fab" aria-label="Canvas zoom">${button("out", "−", ' aria-label="Zoom out"')}${button("in", "+", ' aria-label="Zoom in"')}</div>
      </div>
      <aside class="ng-inspector" id="ngInspector" aria-label="Inspector"></aside>
    </div>
    <div class="ng-foot">
      <div class="ng-preview-head"><h3>Schedule preview</h3><span class="ng-count"></span><span class="ng-live-now" aria-live="polite"></span><span class="ng-preview-acts"></span></div>
      <div class="ng-preview" aria-live="polite"></div>
      <p class="ng-status" role="status"></p>
    </div>
  </section>`;

  const find = sel => root.querySelector(sel);
  const shell = find(".ng-work"), view = find(".ng-view"), world = find(".ng-world");
  const nodes = find(".ng-nodes"), wires = find(".ng-wires"), inspector = find(".ng-inspector");

  // ---- read-only accessors (never mutate draft so dirty() stays accurate) -------------------

  const group = id => draft.groups.find(g => g.id === id);
  const format = id => draft.formats.find(f => f.id === id);
  const block = id => draft.schedule.blocks.find(b => b.id === id);
  const pilot = id => draft.pilots.find(p => p.id === id);
  const seeders = () => draft.graphFlow?.seeders || [];
  const cutlines = () => draft.graphFlow?.cutlines || [];
  const seeder = id => seeders().find(s => s.id === id);
  const cutline = id => cutlines().find(c => c.id === id);
  const stageMeta = b => draft.graphFlow?.stages?.[String(b?.id)] || null;
  const stageType = b => {
    const t = stageMeta(b)?.type;
    return t && STAGES[t] ? t : (b?.kind === "each" ? "each" : "rotate");
  };
  const stageDef = b => STAGES[stageType(b)] || STAGES.rotate;
  const blockLabel = b => {
    const m = stageMeta(b), t = stageType(b);
    const title = m?.label?.trim() || (t === "rotate" ? "Rotation" : t === "each" ? "Repeat" : STAGES[t].label);
    return `${title} × ${b.times}`;
  };

  function ensureFlow() {
    draft.graphFlow ||= { seeders: [], cutlines: [], stages: {} };
    draft.graphFlow.seeders ||= [];
    draft.graphFlow.cutlines ||= [];
    draft.graphFlow.stages ||= {};
    return draft.graphFlow;
  }
  function pruneFlow() {
    const f = draft.graphFlow;
    if (!f) return;
    if (!f.seeders?.length && !f.cutlines?.length && !Object.keys(f.stages || {}).length) delete draft.graphFlow;
  }
  function ensureStage(b) {
    const flow = ensureFlow();
    return (flow.stages[String(b.id)] ||= { type: stageType(b) });
  }

  let layoutSaving = false, layoutQueued = false;
  const stripLayout = ev => { const { graphLayout, ...rest } = ev || {}; return rest; };
  const dirty = () => !same(draft, baseline);
  const structuralDirty = () => !same(stripLayout(draft), stripLayout(baseline));
  const stale = () => !layoutSaving && api.version !== version;
  const canEdit = () => !pending && !layoutSaving && !stale() && !api.locked;
  const canArrange = () => !pending && !stale();
  const canProgress = () => !pending && !layoutSaving && !stale() && !dirty() && !!api.canProgress;
  const narrow = () => root.clientWidth <= NARROW;
  const heats = () => api.sequence(draft.schedule.blocks, draft);
  const keep = () => api.keep?.(dirty() && !layoutSaving ? { draft: clone(draft), version } : null);

  async function persistLayout() {
    if (!api.saveLayout || structuralDirty() || !canArrange()) return;
    if (layoutSaving) { layoutQueued = true; return; }
    layoutSaving = true;
    refresh();
    try {
      do {
        layoutQueued = false;
        if (structuralDirty() || !canArrange()) break;
        const snap = clone(draft.graphLayout || {});
        const error = await api.saveLayout(snap, version);
        if (error) {
          if (!stale()) message = error;
          break;
        }
        baseline = clone(api.event);
        version = api.version;
        if (!layoutQueued) {
          draft.graphLayout = clone(baseline.graphLayout || {});
          message = "Layout saved to gate.";
        }
      } while (layoutQueued);
    } finally {
      layoutSaving = false;
      refresh();
    }
  }

  function origins() {
    const out = [];
    for (const b of draft.schedule.blocks) {
      const ids = b.groupIds.filter(id => group(id)), times = Math.max(1, Math.min(50, b.times || 1));
      if (b.kind === "each") ids.forEach(id => { for (let t = 0; t < times; t++) out.push({ gid: id, block: b.id }); });
      else for (let t = 0; t < times; t++) ids.forEach(id => out.push({ gid: id, block: b.id }));
    }
    return out;
  }
  const raceOf = i => draft.races.filter(r => r.step === i).pop() || null;
  let lastLiveStep = null;
  function heatState(i) {
    if (api.running && draft.active?.step === i) return "live";
    if (raceOf(i)) return "recorded";
    if (draft.active?.step === i) return "prepared";
    if (draft.schedule.skipped?.includes(i)) return "skipped";
    return i === draft.schedule.pos ? "next" : "scheduled";
  }
  const STATE = { live: "Racing live", recorded: "Results recorded", prepared: "Prepared", skipped: "Skipped", next: "Next", scheduled: "Scheduled" };
  function focusStep() {
    const n = heats().length;
    if (step != null && step < n) return step;
    if (draft.active?.step != null && draft.active.step < n) return draft.active.step;
    return n ? Math.min(draft.schedule.pos || 0, n - 1) : null;
  }

  // ---- pilot-source wiring helpers ----------------------------------------------------------

  function groupPilotSource(gid) {
    for (const s of seeders()) if (s.targetGroupIds?.includes(gid)) return "seeder-" + s.id;
    for (const c of cutlines()) {
      if (c.advanceGroupIds?.includes(gid)) return `cutline-${c.id}:advance`;
      if (c.dropGroupIds?.includes(gid)) return `cutline-${c.id}:drop`;
    }
    return group(gid)?.pilotIds.length ? "roster" : "";
  }
  function isFedByCutline(gid) {
    const src = groupPilotSource(gid);
    if (kindOf(src) === "cutline") return cutline(idOf(src));
    if (kindOf(src) === "seeder") {
      const s = seeder(idOf(src));
      if (s && kindOf(s.source) === "cutline") return cutline(idOf(s.source));
    }
    return null;
  }
  function detachGroupPilotSource(gid) {
    if (!draft.graphFlow) return;
    for (const s of seeders()) s.targetGroupIds = (s.targetGroupIds || []).filter(id => id !== gid);
    for (const c of cutlines()) {
      c.advanceGroupIds = (c.advanceGroupIds || []).filter(id => id !== gid);
      c.dropGroupIds = (c.dropGroupIds || []).filter(id => id !== gid);
    }
  }
  function attachGroupPilotSource(from, gid) {
    detachGroupPilotSource(gid);
    const fk = kindOf(from), fid = idOf(from), br = branchOf(from);
    if (fk === "seeder" && seeder(fid)) {
      const s = seeder(fid);
      s.targetGroupIds ||= [];
      if (!s.targetGroupIds.includes(gid)) s.targetGroupIds.push(gid);
      return true;
    }
    if (fk === "cutline" && cutline(fid)) {
      const c = cutline(fid);
      const list = br === "drop" ? (c.dropGroupIds ||= []) : (c.advanceGroupIds ||= []);
      if (!list.includes(gid)) list.push(gid);
      return true;
    }
    return fk === "roster";
  }

  // ---- standings, seeding, cutlines, Ace, Ladder, ZippyQ ------------------------------------

  function raceOrder(race) {
    const fmt = race.format || format(race.formatId) || draft.formats[0];
    return (race.results || []).map(x => raceRow(x.pilotId, x.laps, fmt)).sort(compareWin(fmt?.win));
  }
  function computeElo(races) {
    const rating = new Map(draft.pilots.map(p => [p.id, ELO_START]));
    const sorted = [...races].sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));
    for (const race of sorted) {
      const order = raceOrder(race).map(r => r.pilotId).filter(id => rating.has(id));
      if (order.length < 2) continue;
      const delta = new Map(order.map(id => [id, 0]));
      for (let i = 0; i < order.length; i++) {
        for (let j = i + 1; j < order.length; j++) {
          const a = order[i], b = order[j];
          const expA = 1 / (1 + 10 ** ((rating.get(b) - rating.get(a)) / 400));
          const ch = ELO_K * (1 - expA) / (order.length - 1);
          delta.set(a, delta.get(a) + ch);
          delta.set(b, delta.get(b) - ch);
        }
      }
      delta.forEach((d, id) => rating.set(id, rating.get(id) + d));
    }
    return rating;
  }

  function sourceGroupIds(source) {
    const k = kindOf(source), id = idOf(source);
    if (k === "block") return block(id)?.groupIds.filter(gid => group(gid)) || [];
    if (k === "group") return group(id) ? [id] : [];
    return draft.groups.map(g => g.id);
  }
  function sourcePilotIds(source, visited = new Set()) {
    if (!source || visited.has(source)) return [];
    visited.add(source);
    const k = kindOf(source), id = idOf(source), br = branchOf(source);
    if (k === "roster") return draft.pilots.map(p => p.id);
    if (k === "group") return [...(group(id)?.pilotIds || [])];
    if (k === "block") {
      const ids = [], seen = new Set();
      const add = pid => { if (pilot(pid) && !seen.has(pid)) { seen.add(pid); ids.push(pid); } };
      for (const gid of sourceGroupIds(source)) {
        (group(gid)?.pilotIds || []).forEach(add);
        draft.races.filter(r => r.groupId === gid).forEach(r => (r.results || []).forEach(x => add(x.pilotId)));
      }
      return ids;
    }
    if (k === "cutline" && cutline(id)) {
      const split = cutlineSplit(cutline(id), visited);
      return (br === "drop" ? split.drop : split.advance).map(r => r.pilotId);
    }
    return [];
  }

  function rankSource(source, metric = "best3", visited = new Set()) {
    const gids = sourceGroupIds(source);
    const gset = new Set(gids);
    const races = source && source !== "roster" ? draft.races.filter(r => gset.has(r.groupId)) : draft.races;
    const baseIds = sourcePilotIds(source, new Set(visited));
    const pidSet = new Set(baseIds);
    for (const r of races) for (const x of (r.results || [])) if (pilot(x.pilotId)) pidSet.add(x.pilotId);
    const pids = [...pidSet];
    const eloMap = metric === "elo" ? computeElo(draft.races) : null;
    const stats = new Map(pids.map((pid, idx) => [pid, {
      pilotId: pid, idx, races: 0, laps: 0, total: 0, best: null, best2: null, best3: null, points: 0, elo: eloMap?.get(pid) ?? ELO_START,
    }]));

    for (const race of races) {
      const ordered = raceOrder(race);
      ordered.forEach((r, pos) => {
        const s = stats.get(r.pilotId);
        if (!s) return;
        s.races++;
        s.laps += r.lapCount;
        s.total += r.total;
        if (r.best != null) s.best = s.best == null ? r.best : Math.min(s.best, r.best);
        if (r.best2 != null) s.best2 = s.best2 == null ? r.best2 : Math.min(s.best2, r.best2);
        if (r.best3 != null) s.best3 = s.best3 == null ? r.best3 : Math.min(s.best3, r.best3);
        s.points += POINTS[pos] || 1;
      });
    }

    const rows = [...stats.values()];
    const hasResults = rows.some(r => r.races > 0);
    rows.sort((a, b) => {
      if (metric === "elo") return b.elo - a.elo || a.idx - b.idx;
      if (a.races === 0 && b.races === 0) return a.idx - b.idx;
      if (a.races === 0) return 1;
      if (b.races === 0) return -1;
      if (metric === "best3") return asc(a.best3, b.best3) || asc(a.best2, b.best2) || asc(a.best, b.best) || b.laps - a.laps;
      if (metric === "best2") return asc(a.best2, b.best2) || asc(a.best, b.best) || b.laps - a.laps;
      if (metric === "best") return asc(a.best, b.best) || b.laps - a.laps;
      if (metric === "points") return b.points - a.points || asc(a.best3, b.best3) || b.laps - a.laps;
      return b.laps - a.laps || a.total - b.total;
    });
    return { rows, hasResults };
  }

  function metricValue(row, metric) {
    if (metric === "elo") return Math.round(row.elo) + " Elo";
    if (!row.races) return "—";
    if (metric === "best3") return fmtMs(row.best3);
    if (metric === "best2") return fmtMs(row.best2);
    if (metric === "best") return fmtMs(row.best);
    if (metric === "points") return `${row.points} pts`;
    return `${row.laps}L · ${fmtMs(row.total)}`;
  }

  function cutlineSplit(c, visited = new Set()) {
    const { rows, hasResults } = rankSource(c.source || "", c.metric || "best3", visited);
    const mode = c.mode || "top_n";
    let advance = [], drop = [];
    if (mode === "seed_range") {
      const s = Math.max(1, c.startRank || 1), e = Math.max(s, c.endRank || s + 3);
      advance = rows.slice(s - 1, e);
      drop = rows.filter((_, i) => i < s - 1 || i >= e);
    } else if (mode === "bottom_n") {
      const n = Math.max(1, c.count || 4);
      const cut = Math.max(0, rows.length - n);
      advance = rows.slice(cut);
      drop = rows.slice(0, cut);
    } else {
      const n = Math.max(1, c.count || 4);
      advance = rows.slice(0, n);
      drop = rows.slice(n);
    }
    return { ranked: rows, advance, drop, hasResults };
  }

  function cutlineLabel(c) {
    if (c.mode === "seed_range") return `#${c.startRank || 1}–#${c.endRank || 4}`;
    if (c.mode === "bottom_n") return `Bottom ${c.count || 4}`;
    return `Top ${c.count || 4}`;
  }

  // Pilots that did not fit the connected groups must not vanish silently.
  const leftOutText = count => count > 0
    ? ` ${count} pilot${count === 1 ? " has" : "s have"} no seat: connect another group.` : "";

  function distributeIntoGroups(pilotIds, targetGroups, mode = "straight") {
    const groups = targetGroups.filter(Boolean);
    if (!groups.length) return 0;
    const buckets = groups.map(() => []);
    const cap = groups.length * SLOTS;
    const list = pilotIds.slice(0, cap);
    if (mode === "snake" && groups.length > 1) {
      list.forEach((pid, idx) => {
        const round = Math.floor(idx / groups.length);
        const slot = idx % groups.length;
        const gi = round % 2 === 0 ? slot : (groups.length - 1 - slot);
        if (buckets[gi].length < SLOTS) buckets[gi].push(pid);
      });
    } else {
      const per = Math.min(SLOTS, Math.ceil(list.length / groups.length) || 1);
      groups.forEach((_, gi) => { buckets[gi] = list.slice(gi * per, (gi + 1) * per); });
    }
    groups.forEach((g, gi) => { g.pilotIds = buckets[gi]; g.overrides = {}; });
    return list.length;
  }

  function runSeeder(s) {
    const srcIds = sourcePilotIds(s.source || "roster");
    if (!srcIds.length) { message = "No pilots available at this seeder's input."; return; }
    let order = srcIds.slice();
    const method = s.method || "snake";
    if (method === "random") {
      for (let i = order.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [order[i], order[j]] = [order[j], order[i]];
      }
    } else if (method === "best3" || method === "best" || method === "elo") {
      const { rows } = rankSource(s.source || "roster", method);
      order = rows.map(r => r.pilotId).filter(id => srcIds.includes(id));
    } else if (method === "snake") {
      const { rows, hasResults } = rankSource(s.source || "roster", "best3");
      if (hasResults) order = rows.map(r => r.pilotId).filter(id => srcIds.includes(id));
    }
    let targets = (s.targetGroupIds || []).map(id => group(id)).filter(Boolean);
    if (!targets.length) {
      const size = Math.max(1, Math.min(SLOTS, s.groupSize || draft.groupSize || 4));
      const needed = Math.max(1, Math.ceil(order.length / size));
      s.targetGroupIds = [];
      for (let i = 0; i < needed; i++) {
        const gid = draft.nextId++;
        const g = { id: gid, name: "Group " + String.fromCharCode(65 + (draft.groups.length % 26)), pilotIds: [], formatId: draft.formats[0]?.id, overrides: {} };
        draft.groups.push(g);
        s.targetGroupIds.push(gid);
        targets.push(g);
      }
    }
    const placed = distributeIntoGroups(order, targets, method === "snake" ? "snake" : "straight");
    if (s.autoChannels !== false) api.assignChannels?.(draft);
    message = `Seeded ${placed} pilot${placed === 1 ? "" : "s"} into ${targets.length} group${targets.length === 1 ? "" : "s"} (${method === "snake" ? "snake" : method}).${leftOutText(order.length - placed)}`;
  }

  function runCutline(c) {
    const split = cutlineSplit(c);
    const advGroups = (c.advanceGroupIds || []).map(id => group(id)).filter(Boolean);
    const dropGroups = (c.dropGroupIds || []).map(id => group(id)).filter(Boolean);
    if (!advGroups.length && !dropGroups.length) {
      message = "Wire the Advance or Drop output to a group first.";
      return;
    }
    const mode = c.seeding === "snake" ? "snake" : "straight";
    const advCount = advGroups.length ? distributeIntoGroups(split.advance.map(r => r.pilotId), advGroups, mode) : 0;
    const dropCount = dropGroups.length ? distributeIntoGroups(split.drop.map(r => r.pilotId), dropGroups, mode) : 0;
    api.assignChannels?.(draft);
    message = `${c.name}: seeded ${advCount} advancing${dropGroups.length ? ` and ${dropCount} lower` : ""} pilot${advCount === 1 ? "" : "s"}${split.hasResults ? " from results" : " (provisional order)"}.${leftOutText(
      (advGroups.length ? split.advance.length - advCount : 0) + (dropGroups.length ? split.drop.length - dropCount : 0))}`;
  }

  function aceSummary(b) {
    const m = stageMeta(b) || {};
    const target = Math.max(1, Math.min(5, m.aceWinsRequired || 2));
    const gset = new Set(b.groupIds);
    const races = draft.races.filter(r => gset.has(r.groupId)).sort((a, b2) => (a.step ?? 999) - (b2.step ?? 999) || (a.timestamp || 0) - (b2.timestamp || 0));
    const counts = new Map();
    const firstGroup = group(b.groupIds[0]);
    const advPilot = m.winnersAdvantageAce && firstGroup?.pilotIds[0] ? firstGroup.pilotIds[0] : null;
    if (advPilot) counts.set(advPilot, 1);
    for (const gid of b.groupIds) (group(gid)?.pilotIds || []).forEach(pid => { if (!counts.has(pid)) counts.set(pid, 0); });
    for (const r of races) {
      const winner = raceOrder(r)[0]?.pilotId;
      if (winner) counts.set(winner, (counts.get(winner) || 0) + 1);
    }
    const rows = [...counts.entries()].map(([pilotId, aces]) => ({
      pilotId, name: pilot(pilotId)?.name || "?", aces, advantage: pilotId === advPilot,
    })).sort((a, b2) => b2.aces - a.aces);
    const winner = rows.find(r => r.aces >= target) || null;
    return { target, rows, winner, heatsRun: races.length };
  }

  function openQualSummary(b) {
    const m = stageMeta(b) || {};
    const maxPacks = Math.max(1, Math.min(20, m.maxPacks || 3));
    const gset = new Set(b.groupIds);
    const packs = new Map();
    for (const gid of b.groupIds) (group(gid)?.pilotIds || []).forEach(pid => { if (!packs.has(pid)) packs.set(pid, 0); });
    for (const r of draft.races) {
      if (!gset.has(r.groupId)) continue;
      for (const x of (r.results || [])) packs.set(x.pilotId, (packs.get(x.pilotId) || 0) + 1);
    }
    const rows = [...packs.entries()].map(([pilotId, count]) => ({ pilotId, name: pilot(pilotId)?.name || "?", count }))
      .sort((a, b2) => b2.count - a.count);
    return { maxPacks, sticky: m.stickyChannels !== false, rows };
  }

  function bumpLadderMains(b) {
    const m = stageMeta(b) || {};
    const bump = Math.max(1, Math.min(4, m.bumpCount || 1));
    const moved = [];
    for (let i = 0; i < b.groupIds.length - 1; i++) {
      const gLow = group(b.groupIds[i]), gHigh = group(b.groupIds[i + 1]);
      if (!gLow || !gHigh) continue;
      const races = draft.races.filter(r => r.groupId === gLow.id);
      if (!races.length) continue;
      const top = raceOrder(races[races.length - 1]).slice(0, bump);
      for (const r of top) {
        if (!gHigh.pilotIds.includes(r.pilotId) && gHigh.pilotIds.length < SLOTS) {
          gHigh.pilotIds.push(r.pilotId);
          moved.push(`${pilot(r.pilotId)?.name || "?"} (${gLow.name} → ${gHigh.name})`);
        }
      }
    }
    if (!moved.length) {
      message = "No recorded lower-main winners ready to bump up yet.";
      return;
    }
    api.assignChannels?.(draft);
    message = `Bumped up: ${moved.join(", ")}.`;
  }

  // ---- validation ---------------------------------------------------------------------------

  function problems() {
    const errors = [], warnings = [], marks = new Map();
    const mark = (key, text, level) => { if (!marks.has(key)) marks.set(key, { text, level }); (level === "error" ? errors : warnings).push(text); };
    for (const b of draft.schedule.blocks) {
      const key = "block-" + b.id;
      if (!b.groupIds.length) mark(key, `${blockLabel(b)} has no group connected.`, "error");
      if (b.groupIds.some(id => !group(id))) mark(key, `${blockLabel(b)} is wired to a group that no longer exists.`, "error");
      if (!Number.isInteger(b.times) || b.times < 1 || b.times > 50) mark(key, "Set each block's rounds between 1 and 50.", "error");
      for (const id of b.groupIds) {
        const g = group(id);
        if (g && !g.pilotIds.length) {
          const cut = isFedByCutline(id);
          if (cut) mark("group-" + id, `${g.name} awaits results from ${cut.name}.`, "warn");
          else mark("group-" + id, `${g.name} is scheduled but has no pilots.`, "error");
        }
      }
    }
    for (const g of draft.groups) {
      if (!format(g.formatId)) mark("group-" + g.id, `${g.name} needs a race format.`, "error");
      if (g.pilotIds.length > SLOTS) mark("group-" + g.id, `${g.name} has more than ${SLOTS} pilots.`, "error");
      if (g.pilotIds.length && !draft.schedule.blocks.some(b => b.groupIds.includes(g.id))) mark("group-" + g.id, `${g.name} is not wired into the schedule.`, "warn");
    }
    for (const f of draft.formats) if (!draft.groups.some(g => g.formatId === f.id)) mark("format-" + f.id, `${f.name} is not used by any group.`, "warn");
    for (const s of seeders()) {
      if (!s.targetGroupIds?.some(gid => group(gid))) mark("seeder-" + s.id, `${s.name} is not connected to any group.`, "warn");
    }
    for (const c of cutlines()) {
      if (!c.source) mark("cutline-" + c.id, `${c.name} needs an upstream block or group.`, "warn");
      else if (!c.advanceGroupIds?.some(gid => group(gid)) && !c.dropGroupIds?.some(gid => group(gid)) && !seeders().some(s => baseKey(s.source) === "cutline-" + c.id)) {
        mark("cutline-" + c.id, `${c.name} has no output wired yet.`, "warn");
      }
    }
    if (!draft.pilots.length) mark("roster", "Add pilots to start.", "warn");
    if (heats().length > MAX_HEATS) errors.push(`Use up to ${MAX_HEATS} heats.`);
    return { errors, warnings, marks };
  }

  // ---- canvas & layout ----------------------------------------------------------------------

  function defaultLayout() {
    const at = {}, gap = 18;
    // Legacy / Club events with no flow nodes keep the exact classic column positions.
    if (!seeders().length && !cutlines().length) {
      let y = 0;
      at.roster = { x: COL.roster, y };
      y += 118;
      draft.formats.forEach(f => { at["format-" + f.id] = { x: COL.format, y }; y += 112; });
      y = 0;
      draft.groups.forEach(g => { at["group-" + g.id] = { x: COL.group, y }; y += 128 + gap; });
      y = 0;
      draft.schedule.blocks.forEach(b => { at["block-" + b.id] = { x: COL.block, y }; y += 108 + 30 * (b.groupIds.length + 1) + gap; });
      at.schedule = { x: COL.schedule, y: 0 };
      at.heat = { x: COL.heat, y: 0 };
      return at;
    }

    // Topological column layout for multi-stage graphs (Seeders, Cutlines, Finals).
    const colOf = new Map();
    const resolveCol = (key, seen = new Set()) => {
      if (colOf.has(key)) return colOf.get(key);
      if (seen.has(key)) return 1;
      seen.add(key);
      const k = kindOf(key), id = idOf(key);
      let c = 0;
      if (k === "roster" || k === "format") c = 0;
      else if (k === "seeder") {
        const s = seeder(id);
        c = s?.source ? resolveCol(baseKey(s.source), seen) + 1 : 1;
      } else if (k === "group") {
        const src = groupPilotSource(id);
        c = src && src !== "roster" ? resolveCol(baseKey(src), seen) + 1 : (seeders().length ? 2 : 1);
      } else if (k === "block") {
        const b = block(id);
        const gCols = (b?.groupIds || []).filter(gid => group(gid)).map(gid => resolveCol("group-" + gid, seen));
        c = gCols.length ? Math.max(...gCols) + 1 : (seeders().length ? 3 : 2);
      } else if (k === "cutline") {
        const cut = cutline(id);
        c = cut?.source ? resolveCol(baseKey(cut.source), seen) + 1 : 3;
      }
      colOf.set(key, c);
      return c;
    };

    const allKeys = [
      "roster",
      ...draft.formats.map(f => "format-" + f.id),
      ...seeders().map(s => "seeder-" + s.id),
      ...draft.groups.map(g => "group-" + g.id),
      ...draft.schedule.blocks.map(b => "block-" + b.id),
      ...cutlines().map(c => "cutline-" + c.id),
    ];
    allKeys.forEach(k => resolveCol(k));
    const maxCol = Math.max(2, ...colOf.values());
    colOf.set("schedule", maxCol + 1);
    colOf.set("heat", maxCol + 2);

    const estHeight = key => {
      const k = kindOf(key), id = idOf(key);
      if (k === "roster" || k === "format") return 112;
      if (k === "seeder") return 156;
      if (k === "cutline") return 196;
      if (k === "group") return 138;
      if (k === "block") {
        const b = block(id), t = stageType(b);
        return 118 + 30 * ((b?.groupIds.length || 0) + 1) + (t === "chase_the_ace" || t === "ladder_mains" || t === "open_qualifier" ? 64 : 20);
      }
      return 160;
    };

    const byCol = new Map();
    [...allKeys, "schedule", "heat"].forEach(k => {
      const c = colOf.get(k) || 0;
      if (!byCol.has(c)) byCol.set(c, []);
      byCol.get(c).push(k);
    });
    for (const [c, list] of byCol.entries()) {
      let y = 0;
      for (const k of list) {
        at[k] = { x: c * 265, y };
        y += estHeight(k) + gap;
      }
    }
    return at;
  }

  function position(key, fallback) {
    const p = draft.graphLayout?.[key];
    return p && Number.isFinite(p.x) && Number.isFinite(p.y) ? p : fallback[key] || { x: 0, y: 0 };
  }
  const outPort = (key, label, extraClass = "") => `<button type="button" class="ng-port ng-out${extraClass}" data-ng-out="${key}" aria-label="${esc(label)} output"></button>`;
  function inRow(key, i, from, label, kind) {
    return `<div class="ng-row" data-row="${key}:${i}"><button type="button" class="ng-port ng-in ng-${kind}" data-ng-in="${key}" data-index="${i}" data-from="${from}"
      aria-label="${esc(label)}${from ? " (connected; select to follow)" : ""}"></button><span>${esc(label)}</span></div>`;
  }
  function outRow(portKey, label, branchClass, portClass) {
    return `<div class="ng-row ng-row-out ${branchClass}"><span>${esc(label)}</span>${outPort(portKey, label, " " + portClass)}</div>`;
  }
  function card(key, layout, type, title, body, { out = true, mark, extraClass = "" } = {}) {
    const p = position(key, layout);
    return `<article class="ng-card ng-${kindOf(key)}${extraClass ? " " + extraClass : ""}${mark ? " ng-" + mark.level : ""}" data-ng-node="${key}" aria-selected="${selected === key}" style="left:${p.x}px;top:${p.y}px">
      <div class="ng-head"><button type="button" class="ng-title" data-pick="${key}"><small>${esc(type)}</small><b>${esc(title)}</b></button>${out ? outPort(key, title) : ""}</div>
      <div class="ng-card-body">${body}</div>${mark ? `<p class="ng-mark" title="${esc(mark.text)}">${mark.level === "error" ? "⚠ " : ""}${esc(mark.text)}</p>` : ""}</article>`;
  }

  function graph(marks) {
    const layout = defaultLayout();
    let html = card("roster", layout, "SOURCE", "Pilot roster", `<p>${draft.pilots.length} pilot${draft.pilots.length === 1 ? "" : "s"}</p>`, { mark: marks.get("roster") });

    for (const f of draft.formats) {
      const lim = f.maxLaps ? `${esc(f.maxLaps)} laps` : "No lap limit";
      const tm = f.timeLimitS ? ` · ${Math.round(f.timeLimitS / 60)} min` : "";
      const winText = WIN_SHORT[f.win] || WIN_SHORT.first_to;
      const startText = f.countdown === 1 ? " · 10 s countdown" : "";
      html += card("format-" + f.id, layout, "FORMAT", f.name,
        `<p>${lim}${tm}</p><p class="ng-meta">${esc(winText)}${startText}</p>`, { mark: marks.get("format-" + f.id) });
    }

    for (const s of seeders()) {
      const key = "seeder-" + s.id;
      const srcLabel = s.source === "roster" ? "Pilot roster" : kindOf(s.source) === "cutline"
        ? `${cutline(idOf(s.source))?.name || "Cutline"} (${branchOf(s.source) === "drop" ? "Lower" : "Advance"})`
        : "Connect pilot source";
      const tgtCount = (s.targetGroupIds || []).filter(gid => group(gid)).length;
      html += card(key, layout, "SEEDER", s.name || "Seeder",
        inRow(key, 0, s.source || "", srcLabel, "pilots") +
        `<p>${esc(s.method === "snake" ? "Snake" : (SEED_METHODS[s.method] || s.method).split(" ")[0])} · ${s.groupSize || draft.groupSize || 4}/grp · ${tgtCount} grp${tgtCount === 1 ? "" : "s"}</p>
        <div class="ng-card-acts">${button("run-seeder", "Seed groups", ` data-id="${s.id}"`)}</div>`,
        { mark: marks.get(key) });
    }

    for (const g of draft.groups) {
      const f = format(g.formatId), key = "group-" + g.id;
      const names = g.pilotIds.map(id => pilot(id)?.name).filter(Boolean);
      const src = groupPilotSource(g.id);
      const srcKind = kindOf(src) === "seeder" ? "seeder" : kindOf(src) === "cutline" ? "cutline" : "pilots";
      html += card(key, layout, "GROUP", g.name,
        inRow(key, 0, src, `${names.length} pilot${names.length === 1 ? "" : "s"}${names.length ? ": " + names.slice(0, 4).join(", ") + (names.length > 4 ? "…" : "") : ""}`, srcKind) +
        inRow(key, 1, f ? "format-" + f.id : "", f ? f.name : "Connect a format", "format"), { mark: marks.get(key) });
    }

    for (const c of cutlines()) {
      const key = "cutline-" + c.id;
      const srcObj = kindOf(c.source) === "block" ? block(idOf(c.source)) : kindOf(c.source) === "group" ? group(idOf(c.source)) : null;
      const srcLabel = c.source === "roster" ? "Pilot roster" : kindOf(c.source) === "block" ? (srcObj ? blockLabel(srcObj) : "Missing stage") : (srcObj ? srcObj.name : "Connect source stage");
      const srcKind = kindOf(c.source) === "block" ? "block" : kindOf(c.source) === "group" ? "group" : "pilots";
      const split = cutlineSplit(c);
      const advNames = split.advance.slice(0, 3).map(r => pilot(r.pilotId)?.name).filter(Boolean).join(", ");
      const advLabel = `Advance: ${cutlineLabel(c)} (${split.advance.length})`;
      const dropLabel = `Lower / Drop (${split.drop.length})`;
      html += card(key, layout, "CUTLINE · ADVANCE", c.name || "Cutline",
        inRow(key, 0, c.source || "", srcLabel, srcKind) +
        `<p class="ng-meta">${esc(METRICS[c.metric || "best3"])}${advNames ? ` · ${esc(advNames)}${split.advance.length > 3 ? "…" : ""}` : ""}</p>` +
        outRow(`${key}:advance`, advLabel, "ng-branch-adv", "ng-port-adv") +
        outRow(`${key}:drop`, dropLabel, "ng-branch-drop", "ng-port-drop") +
        `<div class="ng-card-acts">${button("run-cutline", split.hasResults ? "Seed from results" : "Seed provisional", ` data-id="${c.id}"`)}</div>`,
        { out: false, mark: marks.get(key) });
    }

    draft.schedule.blocks.forEach((b, i) => {
      const key = "block-" + b.id;
      const st = stageType(b), def = stageDef(b), m = stageMeta(b) || {};
      const rows = b.groupIds.map((gid, j) => inRow(key, j, "group-" + gid, `${j + 1} · ${group(gid)?.name || "Missing group"}`, "group")).join("") +
        inRow(key, b.groupIds.length, "", `${b.groupIds.length + 1} · Connect a group`, "group");
      let extra = "";
      if (st === "qualifying") {
        extra = `<p class="ng-meta">Ranked by ${esc(METRICS[m.rankingMetric || "best3"])}</p>`;
      } else if (st === "open_qualifier") {
        const oq = openQualSummary(b);
        extra = `<p class="ng-meta">Max ${oq.maxPacks} packs${oq.sticky ? " · Sticky VTX" : ""}</p>
          <div class="ng-card-acts">${button("queue-heat", "＋ Queue heat", ` data-id="${b.id}"`)}</div>`;
      } else if (st === "single_elim") {
        extra = `<p class="ng-meta">Top ${m.advancePerHeat || 2} per heat advance</p>`;
      } else if (st === "double_elim") {
        extra = `<p class="ng-meta">Top ${m.advancePerHeat || 2} Winners · ${m.dropToRedemption || 2} Redemption</p>`;
      } else if (st === "ladder_mains") {
        extra = `<p class="ng-meta">Top ${m.bumpCount || 1} bump up (C → B → A)</p>
          <div class="ng-card-acts">${button("bump-ladder", "Bump winners up", ` data-id="${b.id}"`)}</div>`;
      } else if (st === "chase_the_ace") {
        const ace = aceSummary(b);
        const stars = ace.rows.slice(0, 4).map(r => `${esc(r.name)} ${"★".repeat(r.aces) || "·"}`).join(" · ");
        extra = `<p class="ng-aces">${ace.winner ? `<b>🏆 ${esc(ace.winner.name)} (${ace.winner.aces}/${ace.target} Aces)</b>` : `Target: ${ace.target} Aces${stars ? `<br>${stars}` : ""}`}</p>
          ${ace.winner ? "" : `<div class="ng-card-acts">${button("add-ace-heat", "＋ Add Ace heat", ` data-id="${b.id}"`)}</div>`}`;
      }
      const prefix = st === "rotate" || st === "each" ? `BLOCK ${i + 1}` : `STAGE ${i + 1}`;
      html += card(key, layout, `${prefix} · ${def.badge}`, blockLabel(b), rows + extra, {
        mark: marks.get(key),
        extraClass: st !== "rotate" && st !== "each" ? "ng-stage-" + def.css : "",
      });
    });

    const sched = draft.schedule.blocks.map((b, i) => inRow("schedule", i, "block-" + b.id, `${i + 1} · ${blockLabel(b)}`, "block")).join("");
    html += card("schedule", layout, "OUTPUT", "Heat schedule", (sched || "<p>Wire a block here</p>") + `<p class="ng-sum">${heats().length} heats</p>`);
    const s = focusStep(), seq = heats();
    if (s != null) {
      const state = heatState(s), race = raceOf(s), g = group(seq[s]);
      const top = race ? api.podium?.(race) || [] : [];
      html += card("heat", layout, "HEAT", `Heat ${s + 1} · ${g?.name || "?"}`,
        inRow("heat", 0, "schedule", "From schedule", "heat") +
        `<p class="ng-state ng-${state}">${STATE[state]}</p>${top.length ? `<ol class="ng-podium">${top.map(t => `<li>${esc(t)}</li>`).join("")}</ol>` : ""}
        <div class="ng-heat-acts">${button("prepare", "Prepare heat", prepareBlocked(s) ? " disabled" : "")}${button("results", race ? "Open results" : "Results", race ? "" : " disabled")}</div>`, { out: false });
    }
    nodes.innerHTML = html;
    renderDropMenu();
    draw();
  }

  function renderDropMenu() {
    view.querySelector(".ng-drop-menu")?.remove();
    if (!dropMenu || !canEdit()) return;
    const el = document.createElement("div");
    el.className = "ng-drop-menu";
    el.setAttribute("role", "menu");
    el.style.left = dropMenu.x + "px";
    el.style.top = dropMenu.y + "px";
    el.innerHTML = `<h4>Connect new node</h4>` + dropMenu.items.map((it, i) =>
      `<button type="button" role="menuitem" data-ng-drop="${i}">${esc(it.label)}</button>`
    ).join("");
    view.append(el);
  }

  function trace() {
    const lit = new Set();
    const addSource = (src, target) => {
      if (!src) return;
      lit.add(`${src}>${target}`);
      const k = kindOf(src), id = idOf(src);
      if (k === "seeder" && seeder(id)?.source) addSource(seeder(id).source, "seeder-" + id);
      if (k === "cutline" && cutline(id)?.source) addSource(cutline(id).source, "cutline-" + id);
    };
    const addGroup = gid => {
      const g = group(gid);
      if (!g) return;
      const src = groupPilotSource(gid);
      if (src) addSource(src, "group-" + gid);
      if (format(g.formatId)) lit.add(`format-${g.formatId}>group-${gid}`);
    };
    const sk = kindOf(selected), sid = idOf(selected);
    if (selected === "heat") {
      const s = focusStep(), o = s != null ? origins()[s] : null;
      if (o) { lit.add("schedule>heat"); lit.add(`block-${o.block}>schedule`); lit.add(`group-${o.gid}>block-${o.block}`); addGroup(o.gid); }
    } else if (sk === "group") {
      addGroup(sid);
      for (const b of draft.schedule.blocks) if (b.groupIds.includes(sid)) lit.add(`${selected}>block-${b.id}`);
      for (const c of cutlines()) if (c.source === selected) lit.add(`${selected}>cutline-${c.id}`);
    } else if (sk === "block") {
      const b = block(sid);
      b?.groupIds.forEach(gid => { lit.add(`group-${gid}>${selected}`); addGroup(gid); });
      lit.add(`${selected}>schedule`);
      for (const c of cutlines()) if (c.source === selected) lit.add(`${selected}>cutline-${c.id}`);
    } else if (sk === "seeder") {
      const s = seeder(sid);
      if (s?.source) addSource(s.source, selected);
      (s?.targetGroupIds || []).forEach(gid => { if (group(gid)) lit.add(`${selected}>group-${gid}`); });
    } else if (sk === "cutline") {
      const c = cutline(sid);
      if (c?.source) addSource(c.source, selected);
      (c?.advanceGroupIds || []).forEach(gid => { if (group(gid)) lit.add(`${selected}:advance>group-${gid}`); });
      (c?.dropGroupIds || []).forEach(gid => { if (group(gid)) lit.add(`${selected}:drop>group-${gid}`); });
      for (const s of seeders()) if (baseKey(s.source) === selected) lit.add(`${s.source}>seeder-${s.id}`);
    } else if (selected === "schedule") {
      draft.schedule.blocks.forEach(b => lit.add(`block-${b.id}>schedule`));
    } else if (sk === "format") {
      draft.groups.filter(g => g.formatId === sid).forEach(g => lit.add(`${selected}>group-${g.id}`));
    } else if (selected === "roster") {
      draft.groups.filter(g => groupPilotSource(g.id) === "roster").forEach(g => lit.add("roster>group-" + g.id));
      seeders().filter(s => s.source === "roster").forEach(s => lit.add("roster>seeder-" + s.id));
      cutlines().filter(c => c.source === "roster").forEach(c => lit.add("roster>cutline-" + c.id));
    }
    return lit;
  }

  function centre(el) {
    const box = el.getBoundingClientRect(), w = world.getBoundingClientRect();
    return { x: (box.left + box.width / 2 - w.left) / scale, y: (box.top + box.height / 2 - w.top) / scale };
  }
  function curve(a, b, attrs) {
    const bend = Math.max(40, Math.abs(b.x - a.x) * 0.5);
    return `<path ${attrs} d="M ${a.x} ${a.y} C ${a.x + bend} ${a.y}, ${b.x - bend} ${b.y}, ${b.x} ${b.y}"/>`;
  }
  function draw() {
    const lit = trace();
    let html = "";
    for (const port of nodes.querySelectorAll(".ng-in[data-from]")) {
      const from = port.dataset.from, to = port.dataset.ngIn;
      const out = from && nodes.querySelector(`[data-ng-out="${from}"]`);
      if (!out || (gesture?.type === "wire" && gesture.port === port)) continue;
      const wClass = branchOf(from) === "drop" ? "drop" : kindOf(from);
      html += curve(centre(out), centre(port), `class="ng-wire ng-w-${wClass}${lit.has(from + ">" + to) ? " lit" : ""}" data-wire="${from}>${to}"`);
    }
    if (gesture?.type === "wire" && gesture.moved) {
      const anchor = gesture.reverse ? gesture.port : nodes.querySelector(`[data-ng-out="${gesture.source}"]`);
      const a = anchor ? centre(anchor) : toWorld(gesture.sx, gesture.sy), b = toWorld(gesture.x, gesture.y);
      html += gesture.reverse ? curve(b, a, 'class="ng-wire drawing"') : curve(a, b, 'class="ng-wire drawing"');
    }
    wires.innerHTML = html;
  }

  // ---- inspector ----------------------------------------------------------------------------

  const field = (label, html) => `<label class="ng-field"><span>${label}</span>${html}</label>`;
  function prepareBlocked(s) {
    return pending || dirty() || stale() || api.running || s == null || heatState(s) === "prepared" || !!raceOf(s);
  }
  function sourceOptions(selectedSrc, includeBlocks = true) {
    const opts = [`<option value="">None</option>`, `<option value="roster"${selectedSrc === "roster" ? " selected" : ""}>Pilot roster</option>`];
    if (includeBlocks) {
      for (const b of draft.schedule.blocks) opts.push(`<option value="block-${b.id}"${selectedSrc === "block-" + b.id ? " selected" : ""}>${esc(blockLabel(b))}</option>`);
    }
    for (const g of draft.groups) opts.push(`<option value="group-${g.id}"${selectedSrc === "group-" + g.id ? " selected" : ""}>${esc(g.name)}</option>`);
    if (!includeBlocks) {
      for (const c of cutlines()) {
        opts.push(`<option value="cutline-${c.id}:advance"${selectedSrc === `cutline-${c.id}:advance` ? " selected" : ""}>${esc(c.name)} (Advance)</option>`);
        opts.push(`<option value="cutline-${c.id}:drop"${selectedSrc === `cutline-${c.id}:drop` ? " selected" : ""}>${esc(c.name)} (Lower)</option>`);
      }
    }
    return opts.join("");
  }

  function settings() {
    const id = idOf(selected), kind = kindOf(selected);
    if (selected === "heat") {
      const s = focusStep();
      if (s == null) return "<h3>Heat</h3><p>Wire a block into the schedule to create heats.</p>";
      const seq = heats(), gid = seq[s], g = group(gid), race = raceOf(s), state = heatState(s);
      const why = dirty() ? "Apply or discard the draft before preparing." : stale() ? "Reload the event first." : api.running ? "A race is running." : "";
      return `<h3>Heat ${s + 1} of ${seq.length}</h3>
        <p class="ng-state ng-${state}">${STATE[state]}</p>
        <p>${esc(g?.name)} · ${esc(format(g?.formatId)?.name || "")}</p>
        <ol class="ng-seats">${(g?.pilotIds || []).map(pid => `<li>${esc(pilot(pid)?.name)} <small>${esc(api.channelName?.(g.overrides?.[pid] || pilot(pid)?.freq) || "")}</small></li>`).join("")}</ol>
        <div class="ng-acts">${button("prepare", "Prepare heat", prepareBlocked(s) ? " disabled" : "")}${button("rerun-from", "Re-run from here", ` data-step="${s}"${rerunBlocked() ? " disabled" : ""}`)}<button type="button" data-pick="group-${gid}">Follow group</button></div>
        ${why ? `<p class="ng-hint">${why}</p>` : ""}
        <p class="ng-hint">Preparing loads this group into the timer slots. Start the race from the Race tab.</p>
        <h4>Results</h4><div class="ng-results">${race ? api.resultsTable(race) : "<p>No recorded result yet.</p>"}</div>`;
    }
    if (selected === "roster") {
      return `<h3>Pilot roster</h3>
        ${field("Add pilots (one per line)", '<textarea rows="4" data-ng-names placeholder="Alex&#10;Jamie&#10;Sam"></textarea>')}
        <div class="ng-acts">${button("add-pilots", "Add pilots")}${button("import", "Import…")}</div>
        ${field("Pilots per group", `<input type="number" min="1" max="${SLOTS}" data-ng-field="size" value="${esc(draft.groupSize)}">`) }
        <div class="ng-acts">${button("build-groups", draft.groups.length ? "Re-form groups" : "Form groups")}</div>
        <h4>Pilots</h4>${draft.pilots.map(p => `<details><summary>${esc(p.name)} <small>${esc(api.channelName?.(p.freq) || "")}</small></summary>
          ${field("Name", `<input data-ng-field="pilot-name" data-id="${p.id}" maxlength="20" value="${esc(p.name)}">`) }
          ${field("Channel", `<select data-ng-field="pilot-channel" data-id="${p.id}">${api.channelOptions(p.freq)}</select>`) }
          ${button("remove-pilot", "Remove pilot", ` data-id="${p.id}"`)}</details>`).join("") || "<p>No pilots yet.</p>"}`;
    }
    if (kind === "seeder" && seeder(id)) {
      const s = seeder(id);
      const targets = (s.targetGroupIds || []).filter(gid => group(gid));
      return `<h3>Seeder</h3>
        ${field("Name", `<input data-ng-field="name" maxlength="32" value="${esc(s.name)}">`) }
        ${field("Pilot source", `<select data-ng-field="seeder-source">${sourceOptions(s.source || "roster", false)}</select>`) }
        ${field("Seeding method", `<select data-ng-field="seeder-method">${Object.entries(SEED_METHODS).map(([k, v]) => `<option value="${k}"${(s.method || "snake") === k ? " selected" : ""}>${esc(v)}</option>`).join("")}</select>`) }
        ${field("Target pilots per group", `<input type="number" min="1" max="${SLOTS}" data-ng-field="seeder-size" value="${esc(s.groupSize || draft.groupSize || 4)}">`) }
        <label class="ng-check"><input type="checkbox" data-ng-field="seeder-auto-ch"${s.autoChannels !== false ? " checked" : ""}>Auto-assign clean VTX channels</label>
        <div class="ng-acts">${button("run-seeder", "Seed groups now", ` class="ng-primary" data-id="${s.id}"`)}</div>
        <h4>Target groups</h4>${targets.map((gid, i) => `<div class="ng-seat"><button type="button" data-pick="group-${gid}">${i + 1} · ${esc(group(gid)?.name)}</button>
          <span></span><button type="button" data-unseed="${gid}" aria-label="Disconnect ${esc(group(gid)?.name)}">×</button></div>`).join("") || "<p>None connected (Seed now will auto-create groups).</p>"}
        ${field("Connect group", `<select data-ng-field="seeder-connect"><option value="">Choose group</option>${draft.groups.filter(g => !targets.includes(g.id)).map(g => `<option value="${g.id}">${esc(g.name)}</option>`).join("")}</select>`) }
        <div class="ng-acts">${button("remove-node", "Delete seeder")}</div>`;
    }
    if (kind === "cutline" && cutline(id)) {
      const c = cutline(id), split = cutlineSplit(c), mode = c.mode || "top_n";
      const advTargets = (c.advanceGroupIds || []).filter(gid => group(gid));
      const dropTargets = (c.dropGroupIds || []).filter(gid => group(gid));
      return `<h3>Cutline / Advancement</h3>
        ${field("Name", `<input data-ng-field="name" maxlength="32" value="${esc(c.name)}">`) }
        ${field("Rank pilots from", `<select data-ng-field="cut-source">${sourceOptions(c.source || "", true)}</select>`) }
        ${field("Ranking metric", `<select data-ng-field="cut-metric">${Object.entries(METRICS).map(([k, v]) => `<option value="${k}"${(c.metric || "best3") === k ? " selected" : ""}>${esc(v)}</option>`).join("")}</select>`) }
        <h4>Quick presets</h4>
        <div class="ng-presets">
          ${button("cut-preset", "Top 4", ' data-preset="top4"')}${button("cut-preset", "Top 8", ' data-preset="top8"')}
          ${button("cut-preset", "Top 12", ' data-preset="top12"')}${button("cut-preset", "Top 16", ' data-preset="top16"')}
          ${button("cut-preset", "#5–#8", ' data-preset="r58"')}${button("cut-preset", "#9–#12", ' data-preset="r912"')}
        </div>
        ${field("Slice mode", `<select data-ng-field="cut-mode">
          <option value="top_n"${mode === "top_n" ? " selected" : ""}>Top N advance</option>
          <option value="seed_range"${mode === "seed_range" ? " selected" : ""}>Seed range (#start – #end)</option>
          <option value="bottom_n"${mode === "bottom_n" ? " selected" : ""}>Bottom N</option></select>`) }
        ${mode === "seed_range"
          ? field("Start rank", `<input type="number" min="1" max="64" data-ng-field="cut-start" value="${esc(c.startRank || 1)}">`) +
            field("End rank", `<input type="number" min="1" max="64" data-ng-field="cut-end" value="${esc(c.endRank || 4)}">`)
          : field("Pilot count", `<input type="number" min="1" max="64" data-ng-field="cut-count" value="${esc(c.count || 4)}">`) }
        ${field("Distribution", `<select data-ng-field="cut-seeding"><option value="straight"${c.seeding !== "snake" ? " selected" : ""}>Straight (top seeds together)</option><option value="snake"${c.seeding === "snake" ? " selected" : ""}>Snake (balanced heats)</option></select>`) }
        <div class="ng-acts">${button("run-cutline", split.hasResults ? "Seed from results" : "Seed provisional", ` class="ng-primary" data-id="${c.id}"`)}</div>
        <h4>Live cut preview${split.hasResults ? "" : " (provisional)"}</h4>
        <ul class="ng-cut-list">${split.ranked.slice(0, 12).map((r, i) => {
          const isAdv = split.advance.some(a => a.pilotId === r.pilotId);
          return `<li class="${isAdv ? "ng-cut-adv" : "ng-cut-drop"}"><span>#${i + 1} ${esc(pilot(r.pilotId)?.name || "?")}</span><span>${esc(metricValue(r, c.metric || "best3"))}</span></li>`;
        }).join("") || "<li>No pilots in source yet.</li>"}</ul>
        <h4>Advance targets</h4>${advTargets.map(gid => `<div class="ng-seat"><button type="button" data-pick="group-${gid}">→ ${esc(group(gid)?.name)}</button><span></span><button type="button" data-uncut="advance:${gid}">×</button></div>`).join("") || "<p>Wire Advance port to a group.</p>"}
        ${field("Connect Advance group", `<select data-ng-field="cut-connect-adv"><option value="">Choose group</option>${draft.groups.filter(g => !advTargets.includes(g.id)).map(g => `<option value="${g.id}">${esc(g.name)}</option>`).join("")}</select>`) }
        <h4>Lower / Drop targets</h4>${dropTargets.map(gid => `<div class="ng-seat"><button type="button" data-pick="group-${gid}">↘ ${esc(group(gid)?.name)}</button><span></span><button type="button" data-uncut="drop:${gid}">×</button></div>`).join("") || "<p>Optional: wire Drop port to Redemption / B-Main.</p>"}
        ${field("Connect Lower group", `<select data-ng-field="cut-connect-drop"><option value="">Choose group</option>${draft.groups.filter(g => !dropTargets.includes(g.id)).map(g => `<option value="${g.id}">${esc(g.name)}</option>`).join("")}</select>`) }
        <div class="ng-acts">${button("remove-node", "Delete cutline")}</div>`;
    }
    if (kind === "group" && group(id)) {
      const g = group(id);
      return `<h3>Group</h3>${field("Name", `<input data-ng-field="name" maxlength="40" value="${esc(g.name)}">`) }
        ${field("Race format", `<select data-ng-field="format">${draft.formats.map(f => `<option value="${f.id}"${f.id === g.formatId ? " selected" : ""}>${esc(f.name)}</option>`).join("")}</select>`) }
        <h4>Seats</h4>${g.pilotIds.map((pid, i) => `<div class="ng-seat"><span>${i + 1} · ${esc(pilot(pid)?.name || "?")}</span>
          <select data-ng-field="seat" data-id="${pid}" aria-label="Channel for ${esc(pilot(pid)?.name)}">${api.channelOptions(g.overrides?.[pid] || pilot(pid)?.freq || 0)}</select>
          <button type="button" data-unseat="${pid}" aria-label="Remove ${esc(pilot(pid)?.name)} from ${esc(g.name)}">×</button></div>`).join("") || "<p>No pilots.</p>"}
        ${g.pilotIds.length < SLOTS ? field("Add pilot", `<select data-ng-field="member"><option value="">Choose pilot</option>${draft.pilots.filter(p => !g.pilotIds.includes(p.id)).map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join("")}</select>`) : ""}
        <div class="ng-acts">${button("remove-node", "Delete group", api.hasRaces?.(g.id) ? " disabled" : "")}</div>`;
    }
    if (kind === "format" && format(id)) {
      const f = format(id);
      return `<h3>Race format</h3>
        <div class="ng-presets">
          ${button("fmt-preset", "Qualifier 2m", ' data-preset="qual"')}${button("fmt-preset", "Race 3L", ' data-preset="race"')}
          ${button("fmt-preset", "Finals 5L", ' data-preset="finals"')}${button("fmt-preset", "Practice 2m", ' data-preset="practice"')}
        </div>
        ${field("Name", `<input data-ng-field="name" maxlength="30" value="${esc(f.name)}">`) }
        ${field("Win condition", `<select data-ng-field="win">${Object.entries(WIN_MODES).map(([k, v]) => `<option value="${k}"${(f.win || "first_to") === k ? " selected" : ""}>${esc(v)}</option>`).join("")}</select>`) }
        ${field("Start mode", `<select data-ng-field="countdown"><option value="0"${f.countdown === 0 ? " selected" : ""}>Less than 5</option><option value="1"${f.countdown !== 0 ? " selected" : ""}>10 s countdown</option></select>`) }
        ${field("Lap limit (0 = unlimited)", `<input type="number" min="0" max="63" data-ng-field="maxLaps" value="${esc(f.maxLaps)}">`) }
        ${field("Time limit (s, 0 = none)", `<input type="number" min="0" max="1800" step="30" data-ng-field="timeLimitS" value="${esc(f.timeLimitS || 0)}">`) }
        ${field("Finish lap grace (s, 0 = stop at the horn)", `<input type="number" min="0" max="120" step="5" data-ng-field="finishGraceS" value="${esc(f.finishGraceS ?? 30)}">`) }
        ${field("Minimum lap (s)", `<input type="number" min="0.5" max="20" step="0.5" data-ng-field="minLapS" value="${esc(f.minLapS ?? 3)}">`) }
        <div class="ng-acts">${button("remove-node", "Delete format", draft.groups.some(g => g.formatId === f.id) || draft.formats.length < 2 ? " disabled" : "")}</div>`;
    }
    if (kind === "block" && block(id)) {
      const b = block(id), st = stageType(b), m = stageMeta(b) || {};
      let stageHtml = "";
      if (st === "qualifying") {
        const { rows, hasResults } = rankSource("block-" + b.id, m.rankingMetric || "best3");
        stageHtml = field("Qualifying metric", `<select data-ng-field="stage-metric">${Object.entries(METRICS).map(([k, v]) => `<option value="${k}"${(m.rankingMetric || "best3") === k ? " selected" : ""}>${esc(v)}</option>`).join("")}</select>`) +
          `<h4>Qualifying standings${hasResults ? "" : " (pending)"}</h4><ul class="ng-cut-list">${rows.slice(0, 8).map((r, i) =>
            `<li><span>#${i + 1} ${esc(pilot(r.pilotId)?.name || "?")}</span><span>${esc(metricValue(r, m.rankingMetric || "best3"))}</span></li>`).join("") || "<li>No pilots yet.</li>"}</ul>`;
      } else if (st === "open_qualifier") {
        const oq = openQualSummary(b);
        stageHtml = field("Max packs per pilot", `<input type="number" min="1" max="20" data-ng-field="stage-max-packs" value="${esc(oq.maxPacks)}">`) +
          `<label class="ng-check"><input type="checkbox" data-ng-field="stage-sticky"${oq.sticky ? " checked" : ""}>Sticky VTX channels (ZippyQ)</label>
          <div class="ng-acts">${button("queue-heat", "＋ Queue heat", ` class="ng-primary" data-id="${b.id}"`)}</div>
          <h4>Packs flown</h4><ul class="ng-cut-list">${oq.rows.map(r => `<li><span>${esc(r.name)}</span><span>${r.count} / ${oq.maxPacks}</span></li>`).join("") || "<li>No pilots yet.</li>"}</ul>`;
      } else if (st === "single_elim") {
        stageHtml = field("Advance per heat", `<input type="number" min="1" max="4" data-ng-field="stage-advance" value="${esc(m.advancePerHeat || 2)}">`);
      } else if (st === "double_elim") {
        stageHtml = field("Advance to Winners", `<input type="number" min="1" max="4" data-ng-field="stage-advance" value="${esc(m.advancePerHeat || 2)}">`) +
          field("Drop to Redemption", `<input type="number" min="1" max="4" data-ng-field="stage-drop" value="${esc(m.dropToRedemption || 2)}">`);
      } else if (st === "ladder_mains") {
        stageHtml = field("Bump-ups per main", `<input type="number" min="1" max="4" data-ng-field="stage-bump" value="${esc(m.bumpCount || 1)}">`) +
          `<p class="ng-hint">Order inputs from lowest main to highest (e.g. 1: C-Main, 2: B-Main, 3: A-Main).</p>
          <div class="ng-acts">${button("bump-ladder", "Bump winners up", ` class="ng-primary" data-id="${b.id}"`)}</div>`;
      } else if (st === "chase_the_ace") {
        const ace = aceSummary(b);
        stageHtml = field("Aces required to win", `<input type="number" min="1" max="5" data-ng-field="stage-aces" value="${esc(ace.target)}">`) +
          `<label class="ng-check"><input type="checkbox" data-ng-field="stage-adv-ace"${m.winnersAdvantageAce ? " checked" : ""}>Winners bracket advantage (+1 starting Ace to #1 seed)</label>
          <h4>Ace standings (${ace.heatsRun} heat${ace.heatsRun === 1 ? "" : "s"} run)</h4>
          <ul class="ng-cut-list">${ace.rows.map(r => `<li class="${r.aces >= ace.target ? "ng-cut-adv" : ""}"><span>${esc(r.name)}${r.advantage ? " <small>(+1 adv)</small>" : ""}</span><span>${"★".repeat(r.aces) || "—"} (${r.aces}/${ace.target})</span></li>`).join("") || "<li>No pilots yet.</li>"}</ul>
          ${ace.winner ? `<p class="ng-hint">🏆 ${esc(ace.winner.name)} clinched Chase the Ace!</p>` : `<div class="ng-acts">${button("add-ace-heat", "＋ Add Ace heat", ` class="ng-primary" data-id="${b.id}"`)}</div>`}`;
      }
      return `<h3>${esc(STAGES[st].label)}</h3>
        ${field("Stage type", `<select data-ng-field="stage-type">${Object.entries(STAGES).map(([k, v]) => `<option value="${k}"${st === k ? " selected" : ""}>${esc(v.label)}</option>`).join("")}</select>`) }
        ${field("Stage title (optional)", `<input data-ng-field="stage-label" maxlength="32" placeholder="${esc(STAGES[st].label)}" value="${esc(m.label || "")}">`) }
        ${field("Run groups", `<select data-ng-field="kind"><option value="rotate"${b.kind !== "each" ? " selected" : ""}>Rotation: A → B → A → B</option><option value="each"${b.kind === "each" ? " selected" : ""}>Repeat: A → A → B → B</option></select>`) }
        ${field("Rounds", `<input type="number" min="1" max="50" data-ng-field="times" value="${esc(b.times)}">`) }
        ${stageHtml}
        <h4>Input order</h4>${b.groupIds.map((gid, i) => `<div class="ng-seat"><button type="button" data-pick="group-${gid}">${i + 1} · ${esc(group(gid)?.name || "Missing group")}</button>
          <button type="button" data-move="${i}" data-by="-1" aria-label="Move input ${i + 1} up"${i ? "" : " disabled"}>↑</button>
          <button type="button" data-unwire="${i}" aria-label="Disconnect input ${i + 1}">×</button></div>`).join("") || "<p>No inputs.</p>"}
        ${field("Connect group", `<select data-ng-field="connect"><option value="">Choose group</option>${draft.groups.filter(g => !b.groupIds.includes(g.id)).map(g => `<option value="${g.id}">${esc(g.name)}</option>`).join("")}</select>`) }
        <div class="ng-acts">${button("remove-node", "Delete block")}</div>`;
    }
    return `<h3>Heat schedule</h3>${field("Event name", `<input data-ng-field="event-name" maxlength="40" value="${esc(draft.name)}">`) }
      <p>${heats().length} heats from ${draft.schedule.blocks.length} block${draft.schedule.blocks.length === 1 ? "" : "s"}.</p>
      <h4>Block order</h4>${draft.schedule.blocks.map((b, i) => `<div class="ng-seat"><button type="button" data-pick="block-${b.id}">${i + 1} · ${esc(blockLabel(b))}</button>
        <button type="button" data-move-block="${i}" aria-label="Move block ${i + 1} earlier"${i ? "" : " disabled"}>↑</button></div>`).join("") || "<p>Add a stage or template from the library.</p>"}`;
  }

  // ---- refresh ------------------------------------------------------------------------------

  function refresh() {
    const sk = kindOf(selected), sid = idOf(selected);
    if (sk === "group" && !group(sid)) selected = "schedule";
    if (sk === "block" && !block(sid)) selected = "schedule";
    if (sk === "format" && !format(sid)) selected = "schedule";
    if (sk === "seeder" && !seeder(sid)) selected = "schedule";
    if (sk === "cutline" && !cutline(sid)) selected = "schedule";
    shell.classList.toggle("ng-library-open", libraryOpen);
    shell.classList.toggle("ng-inspector-open", inspectorOpen);
    shell.classList.toggle("ng-readonly", !canEdit());
    shell.classList.toggle("ng-no-arrange", !canArrange());
    root.querySelectorAll('[data-ng-act="library"]').forEach(el => el.setAttribute("aria-expanded", String(libraryOpen)));
    root.querySelectorAll('[data-ng-act="inspector"]').forEach(el => el.setAttribute("aria-expanded", String(inspectorOpen)));
    const check = problems();
    graph(check.marks);
    const focused = document.activeElement && inspector.contains(document.activeElement) ? document.activeElement.dataset.ngField : null;
    inspector.innerHTML = `<div class="ng-sheet-head"><span class="ng-sheet-pill" aria-hidden="true"></span><strong>Inspector</strong>${button("close-sheets", "Done", ' class="ng-sheet-close" aria-label="Close inspector"')}</div><div class="ng-inspector-inner">${settings()}</div>`;
    if (!canEdit()) inspector.querySelectorAll("input, textarea, select, button:not([data-pick]):not([data-ng-act=close-sheets]):not([data-ng-act=prepare]):not([data-ng-act=run-cutline]):not([data-ng-act=bump-ladder]):not([data-ng-act=add-ace-heat]):not([data-ng-act=queue-heat])").forEach(el => { el.disabled = true; });
    if (!canEdit() && !canProgress()) root.querySelectorAll('[data-ng-act="run-cutline"], [data-ng-act="bump-ladder"], [data-ng-act="add-ace-heat"], [data-ng-act="queue-heat"]').forEach(el => { el.disabled = true; });
    if (focused) inspector.querySelector(`[data-ng-field="${focused}"]`)?.focus();
    const seq = heats(), s = focusStep();
    const activeIdx = draft.active?.step != null && draft.active.step < seq.length ? draft.active.step : null;
    const nextIdx = activeIdx != null ? activeIdx : (seq.length && (draft.schedule.pos || 0) < seq.length ? (draft.schedule.pos || 0) : null);
    const doneCount = seq.reduce((n, _, i) => n + (raceOf(i) ? 1 : 0), 0);
    find(".ng-name").textContent = draft.name || "Event";
    find(".ng-count").textContent = doneCount ? `${doneCount} / ${seq.length} raced` : `${seq.length} heat${seq.length === 1 ? "" : "s"}`;
    const liveEl = find(".ng-live-now");
    if (liveEl) {
      if (!seq.length) {
        liveEl.className = "ng-live-now";
        liveEl.innerHTML = "";
      } else if (activeIdx != null && api.running) {
        liveEl.className = "ng-live-now ng-live-racing";
        liveEl.innerHTML = `<span class="ng-live-dot" aria-hidden="true"></span>LIVE · Heat ${activeIdx + 1} · ${esc(group(seq[activeIdx])?.name || "?")}`;
      } else if (activeIdx != null) {
        liveEl.className = "ng-live-now ng-live-loaded";
        liveEl.innerHTML = `<span class="ng-live-dot" aria-hidden="true"></span>ON DECK · Heat ${activeIdx + 1} · ${esc(group(seq[activeIdx])?.name || "?")}`;
      } else if (nextIdx != null) {
        liveEl.className = "ng-live-now ng-live-next";
        liveEl.innerHTML = `<span class="ng-live-dot" aria-hidden="true"></span>NEXT · Heat ${nextIdx + 1} · ${esc(group(seq[nextIdx])?.name || "?")}`;
      } else {
        liveEl.className = "ng-live-now ng-live-done";
        liveEl.textContent = `COMPLETE · ${doneCount} / ${seq.length} heats`;
      }
    }
    const previewEl = find(".ng-preview");
    const visible = seq.slice(0, MAX_HEATS);
    previewEl.innerHTML = visible.map((gid, i) => {
      const st = heatState(i);
      const isCurr = nextIdx === i;
      const chip = `<button type="button" class="ng-chip ng-${st}${isCurr ? " ng-current" : ""}" data-ng-heat="${i}" aria-pressed="${selected === "heat" && s === i}"${isCurr ? ' aria-current="step"' : ""} title="Heat ${i + 1}: ${esc(group(gid)?.name)} · ${STATE[st]}">${isCurr ? '<span class="ng-chip-dot" aria-hidden="true"></span>' : ""}<small>${i + 1}</small>${esc(group(gid)?.name)}</button>`;
      const arrow = i + 1 < visible.length ? `<span class="ng-arrow${nextIdx != null && i < nextIdx ? " ng-arrow-done" : ""}" aria-hidden="true">→</span>` : "";
      return chip + arrow;
    }).join("") || "<p>No heats yet. Wire groups into a stage or pick a template from the library.</p>";
    const acts = find(".ng-preview-acts");
    if (acts) {
      const picked = selected === "heat" && s != null && s < seq.length;
      acts.innerHTML = !seq.length ? "" : picked
        ? `<span>Heat ${s + 1} · ${esc(group(seq[s])?.name || "?")}</span>${button("rerun-from", "Re-run from here", ` data-step="${s}"${rerunBlocked() ? ` disabled title="${esc(rerunBlocked())}"` : ""}`)}`
        : `<span class="ng-hint">Pick a heat to prepare it or re-run from it.</span>`;
    }
    if (nextIdx != null && nextIdx !== lastLiveStep) {
      lastLiveStep = nextIdx;
      const currChip = previewEl.querySelector(".ng-chip.ng-current");
      if (currChip && typeof currChip.scrollIntoView === "function") {
        try { currChip.scrollIntoView({ inline: "nearest", block: "nearest" }); } catch (_) {}
      }
    } else if (nextIdx == null) {
      lastLiveStep = null;
    }
    const badge = find(".ng-badge");
    badge.textContent = stale() ? "Out of date" : api.running ? "Race running" : api.locked ? "Read only" : layoutSaving ? "Saving…" : dirty() ? "Draft" : "Saved";
    badge.className = "ng-badge ng-" + (stale() ? "stale" : api.locked ? "locked" : api.running ? "draft" : layoutSaving ? "saved" : dirty() ? "draft" : "saved");
    find(".ng-status").textContent = stale()
      ? `The event on the gate changed${dirty() ? " while you had a draft" : ""}. Reload to discard this draft and see the current plan.`
      : message || api.locked || (check.errors.length ? "Fix before Apply: " + check.errors[0] : api.running ? api.running : check.warnings[0] ? "Note: " + check.warnings[0] : dirty() ? "Draft changes. Apply to save them to the gate." : "Saved on the gate.");
    find(".ng-status").classList.toggle("ng-error", !stale() && !message && check.errors.length > 0);
    find('[data-ng-act="apply"]').disabled = !canEdit() || !dirty() || check.errors.length > 0;
    find('[data-ng-act="reload"]').disabled = pending || layoutSaving;
    find('[data-ng-act="arrange"]').disabled = !canArrange();
    for (const el of find(".ng-library").querySelectorAll("button")) el.disabled = !/^(pick-|close-sheets)/.test(el.dataset.ngAct) && !canEdit();
    keep();
  }

  // ---- view transform -----------------------------------------------------------------------

  function transform() { world.style.transform = `translate(${pan.x}px,${pan.y}px) scale(${scale})`; }
  function toWorld(x, y) { const r = view.getBoundingClientRect(); return { x: (x - r.left - pan.x) / scale, y: (y - r.top - pan.y) / scale }; }
  function focusNode(key, targetScale = 0.7) {
    const cards = [...nodes.children];
    const target = (key && nodes.querySelector(`[data-ng-node="${key}"]`)) || cards[0];
    if (!target || !view.clientWidth || !view.clientHeight) return false;
    scale = Math.max(0.55, Math.min(1.0, targetScale));
    const anchorY = Math.min(Math.round(view.clientHeight * 0.22), Math.round((view.clientHeight - target.offsetHeight * scale) / 2));
    pan = {
      x: Math.round(20 - target.offsetLeft * scale),
      y: Math.round(Math.max(16, anchorY) - target.offsetTop * scale),
    };
    transform(); draw();
    fitted = true;
    return true;
  }
  function fit(initial = false) {
    const cards = [...nodes.children];
    if (!view.clientWidth || !view.clientHeight || !cards.length) return;
    const minX = Math.min(...cards.map(c => c.offsetLeft)), minY = Math.min(...cards.map(c => c.offsetTop));
    const w = Math.max(...cards.map(c => c.offsetLeft + c.offsetWidth)) - minX, h = Math.max(...cards.map(c => c.offsetTop + c.offsetHeight)) - minY;
    const fullScale = Math.max(0.2, Math.min(1.1, (view.clientWidth - 40) / w, (view.clientHeight - 40) / h));
    if (narrow() && fullScale < 0.52 && (initial || scale <= fullScale + 0.06)) {
      const anchorKey = (draft.active?.groupId && "group-" + draft.active.groupId)
        || (draft.groups[0] && "group-" + draft.groups[0].id)
        || selected;
      if (focusNode(anchorKey, 0.7)) return;
    }
    scale = fullScale;
    pan = { x: (view.clientWidth - w * scale) / 2 - minX * scale, y: (view.clientHeight - h * scale) / 2 - minY * scale };
    transform(); draw();
    fitted = true;
  }
  function zoom(factor, x, y) {
    dropMenu = null;
    const p = toWorld(x, y), next = Math.min(2.5, Math.max(0.2, scale * factor));
    pan.x += p.x * (scale - next); pan.y += p.y * (scale - next); scale = next;
    transform();
    renderDropMenu();
  }
  function sizeToTab() {
    const top = root.getBoundingClientRect().top;
    const vh = window.visualViewport ? window.visualViewport.height : window.innerHeight;
    root.style.height = Math.max(380, Math.round(vh - Math.max(0, top) - 8)) + "px";
  }

  // ---- editing & wiring ---------------------------------------------------------------------

  function pick(key) {
    dropMenu = null;
    selected = baseKey(key);
    inspectorOpen = true;
    if (narrow()) libraryOpen = false;
    refresh();
  }
  function recordHistory(beforeJson, beforeSel) {
    const afterJson = JSON.stringify(draft);
    if (afterJson === beforeJson) return;
    undoStack.push({ draft: beforeJson, selected: beforeSel });
    if (undoStack.length > MAX_HISTORY) undoStack.shift();
    redoStack.length = 0;
  }
  function applyHistory(from, to, label) {
    if (pending || layoutSaving || !from.length) return false;
    const next = from[from.length - 1];
    const nextDraft = JSON.parse(next.draft);
    const nextStructural = !same(stripLayout(nextDraft), stripLayout(draft));
    if (nextStructural && !canEdit()) return false;
    if (!nextStructural && !canArrange()) return false;
    from.pop();
    to.push({ draft: JSON.stringify(draft), selected });
    if (to.length > MAX_HISTORY) to.shift();
    draft = nextDraft;
    selected = next.selected || "schedule";
    dropMenu = null;
    message = label;
    if (!nextStructural && !structuralDirty()) void persistLayout();
    refresh();
    return true;
  }
  function undo() { return applyHistory(undoStack, redoStack, "Undid last change."); }
  function redo() { return applyHistory(redoStack, undoStack, "Redid change."); }

  function edit(fn) {
    if (!canEdit()) return false;
    const before = JSON.stringify(draft), beforeSel = selected;
    message = "";
    dropMenu = null;
    fn();
    recordHistory(before, beforeSel);
    return true;
  }

  function connect(from, to, index) {
    const f = kindOf(from), t = kindOf(to);
    if (f === "group" && t === "block") {
      const ids = block(idOf(to)).groupIds, gid = idOf(from), old = ids.indexOf(gid);
      if (index >= ids.length) { if (old >= 0) ids.splice(old, 1); ids.push(gid); }
      else if (old >= 0) [ids[old], ids[index]] = [ids[index], ids[old]];
      else ids[index] = gid;
    } else if (f === "format" && t === "group" && index === 1) {
      group(idOf(to)).formatId = idOf(from);
    } else if ((f === "seeder" || f === "cutline") && t === "group" && index === 0) {
      attachGroupPilotSource(from, idOf(to));
    } else if ((f === "roster" || f === "cutline") && t === "seeder" && index === 0) {
      seeder(idOf(to)).source = from;
    } else if ((f === "block" || f === "group" || f === "roster") && t === "cutline" && index === 0) {
      cutline(idOf(to)).source = baseKey(from);
    } else if (f === "block" && to === "schedule") {
      const list = draft.schedule.blocks, old = list.findIndex(b => b.id === idOf(from));
      const target = Math.min(index, list.length - 1);
      [list[old], list[target]] = [list[target], list[old]];
    } else if (f === "roster" && t === "group" && index === 0) {
      detachGroupPilotSource(idOf(to));
      pick(to); message = "Choose pilots for this group in the inspector."; return true;
    } else if (f === "schedule" && to === "heat") {
      return true;
    } else {
      message = "Those ports don't fit together. Outputs go into inputs of the next stage.";
      return false;
    }
    message = ""; selected = baseKey(to);
    return true;
  }

  function disconnect(to, index) {
    const t = kindOf(to), id = idOf(to);
    if (t === "block") { block(id).groupIds.splice(index, 1); selected = to; return true; }
    if (t === "group" && index === 0) {
      const src = groupPilotSource(id);
      if (kindOf(src) === "seeder" || kindOf(src) === "cutline") { detachGroupPilotSource(id); selected = to; return true; }
    }
    if (t === "seeder" && index === 0) { seeder(id).source = ""; selected = to; return true; }
    if (t === "cutline" && index === 0) { cutline(id).source = ""; selected = to; return true; }
    message = t === "group" ? "A group always needs a format; connect a different one instead." : "This input can't be left empty.";
    return false;
  }

  function placeNode(key, pos) {
    if (pos) {
      (draft.graphLayout ||= {})[key] = { x: Math.round(pos.x), y: Math.round(pos.y) };
      return;
    }
    const x = COL[kindOf(key)] ?? (kindOf(key) === "seeder" ? 260 : 800);
    const below = [...nodes.children].filter(c => Math.abs(c.offsetLeft - x) < 130);
    (draft.graphLayout ||= {})[key] = { x, y: below.length ? Math.max(...below.map(c => c.offsetTop + c.offsetHeight)) + 24 : 0 };
  }

  function addNode(kind, pos = null) {
    const id = draft.nextId++;
    let key;
    if (kind === "group") {
      draft.groups.push({ id, name: "Group " + String.fromCharCode(65 + draft.groups.length % 26), pilotIds: [], formatId: draft.formats[0]?.id, overrides: {} });
      key = "group-" + id;
    } else if (kind === "format") {
      draft.formats.push({ ...(draft.formats[0] || { win: "first_to", countdown: 0, minLapS: 3, timeLimitS: 0 }), id, name: "New format", maxLaps: 3 });
      key = "format-" + id;
    } else if (kind === "seeder") {
      const flow = ensureFlow();
      flow.seeders.push({ id, name: "Snake Seeder", source: "roster", method: "snake", groupSize: draft.groupSize || 4, autoChannels: true, targetGroupIds: [] });
      key = "seeder-" + id;
    } else if (kind === "cutline") {
      const flow = ensureFlow();
      const lastBlock = draft.schedule.blocks[draft.schedule.blocks.length - 1];
      flow.cutlines.push({
        id, name: "Top 4 Cut", source: lastBlock ? "block-" + lastBlock.id : "", metric: "best3",
        mode: "top_n", count: 4, startRank: 1, endRank: 4, seeding: "straight", advanceGroupIds: [], dropGroupIds: [],
      });
      key = "cutline-" + id;
    } else {
      const def = STAGES[kind] || STAGES.rotate;
      draft.schedule.blocks.push({ id, kind: def.kind, times: def.times, groupIds: [] });
      if (kind !== "rotate" && kind !== "each") {
        const flow = ensureFlow();
        const meta = { type: kind };
        if (kind === "qualifying") meta.rankingMetric = "best3";
        if (kind === "open_qualifier") { meta.maxPacks = 3; meta.stickyChannels = true; }
        if (kind === "single_elim") meta.advancePerHeat = 2;
        if (kind === "double_elim") { meta.advancePerHeat = 2; meta.dropToRedemption = 2; }
        if (kind === "ladder_mains") meta.bumpCount = 1;
        if (kind === "chase_the_ace") { meta.aceWinsRequired = 2; meta.winnersAdvantageAce = false; }
        flow.stages[String(id)] = meta;
      }
      key = "block-" + id;
    }
    placeNode(key, pos);
    return key;
  }

  function removeNode(key) {
    const id = idOf(key), kind = kindOf(key);
    if (kind === "block") {
      draft.schedule.blocks = draft.schedule.blocks.filter(b => b.id !== id);
      if (draft.graphFlow?.stages) delete draft.graphFlow.stages[String(id)];
      for (const c of cutlines()) if (c.source === key) c.source = "";
    }
    if (kind === "group") {
      if (api.hasRaces?.(id)) { message = "This group has recorded races and stays in the event."; return; }
      draft.groups = draft.groups.filter(g => g.id !== id);
      draft.schedule.blocks.forEach(b => { b.groupIds = b.groupIds.filter(g => g !== id); });
      detachGroupPilotSource(id);
      for (const c of cutlines()) if (c.source === key) c.source = "";
    }
    if (kind === "format") draft.formats = draft.formats.filter(f => f.id !== id);
    if (kind === "seeder" && draft.graphFlow) {
      draft.graphFlow.seeders = seeders().filter(s => s.id !== id);
    }
    if (kind === "cutline" && draft.graphFlow) {
      draft.graphFlow.cutlines = cutlines().filter(c => c.id !== id);
      for (const s of seeders()) if (baseKey(s.source) === key) s.source = "roster";
    }
    if (draft.graphLayout) delete draft.graphLayout[key];
    pruneFlow();
    selected = "schedule";
  }

  // ---- SlapRF wire-drop menu options --------------------------------------------------------

  function dropOptionsFor(source) {
    const k = kindOf(source);
    if (k === "roster") {
      return [
        { label: "＋ Snake Seeder", kind: "seeder", index: 0 },
        { label: "＋ Group", kind: "group", index: 0 },
        { label: "＋ Cutline / Advance", kind: "cutline", index: 0 },
      ];
    }
    if (k === "format") return [{ label: "＋ Group (this format)", kind: "group", index: 1 }];
    if (k === "seeder") return [{ label: "＋ Group", kind: "group", index: 0 }];
    if (k === "cutline") {
      return [
        { label: "＋ Group (seeded here)", kind: "group", index: 0 },
        { label: "＋ Seeder (split heats)", kind: "seeder", index: 0 },
      ];
    }
    if (k === "group") {
      return [
        { label: "＋ Qualifier", kind: "qualifying", index: 0 },
        { label: "＋ Open Qual (ZippyQ)", kind: "open_qualifier", index: 0 },
        { label: "＋ Single Elim", kind: "single_elim", index: 0 },
        { label: "＋ Double Elim", kind: "double_elim", index: 0 },
        { label: "＋ Ladder Mains", kind: "ladder_mains", index: 0 },
        { label: "＋ Chase the Ace", kind: "chase_the_ace", index: 0 },
        { label: "＋ Rotation", kind: "rotate", index: 0 },
        { label: "＋ Repeat", kind: "each", index: 0 },
        { label: "＋ Cutline / Advance", kind: "cutline", index: 0 },
      ];
    }
    if (k === "block") return [{ label: "＋ Cutline / Advance", kind: "cutline", index: 0 }];
    return [];
  }

  // ---- saved templates and event files --------------------------------------------------------
  //
  // A template is the plan without pilots or results (event-templates.js). The
  // gate keeps them on its SD card; a file works on any gate.

  let savedTemplates = null, savedTemplatesError = "";
  const fileSlug = name => String(name || "event").replace(/[^\w-]+/g, "-").replace(/^-+|-+$/g, "").toLowerCase() || "event";
  const templateName = name => String(name || "").replace(/[^A-Za-z0-9 _-]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 40).trim();

  function downloadJson(name, value) {
    const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function gateError(response) {
    try { return (await response.json()).error || `HTTP ${response.status}`; } catch (_) { return `HTTP ${response.status}`; }
  }

  function renderSavedTemplates() {
    const host = find(".ng-saved-tpls");
    if (!host) return;
    if (savedTemplatesError) host.innerHTML = `<p class="ng-hint">${esc(savedTemplatesError)}</p>`;
    else if (!savedTemplates) host.innerHTML = `<p class="ng-hint">Loading…</p>`;
    else if (!savedTemplates.length) host.innerHTML = `<p class="ng-hint">None on the SD card yet. Save this plan to reuse it.</p>`;
    else host.innerHTML = savedTemplates.map(name => `<div class="ng-saved-tpl">${
      button("template-apply", esc(name), ` class="ng-lib-tpl" data-name="${esc(name)}" title="Replace the plan with ${esc(name)}"`)}${
      button("template-delete", "✕", ` class="ng-saved-del" data-name="${esc(name)}" aria-label="Delete template ${esc(name)}" title="Delete from the SD card"`)}</div>`).join("");
  }

  async function loadSavedTemplates() {
    try {
      const response = await fetch("/api/event-templates", { cache: "no-store" });
      if (!response.ok) throw new Error(await gateError(response));
      savedTemplates = ((await response.json()).templates || []).sort((a, b) => a.localeCompare(b));
      savedTemplatesError = "";
    } catch (error) {
      savedTemplates = null;
      savedTemplatesError = error.message || "Could not read saved templates.";
    }
    renderSavedTemplates();
  }

  // Re-run adds heats to the gate's event straight away, so it waits for a
  // draft to be applied or discarded first.
  const rerunBlocked = () => api.running ? "A race is running." : dirty() ? "Apply or discard the draft first." : stale() ? "Reload the event first." : "";

  // Replacing the plan of an event that has raced, skipped or loaded heats
  // would leave those heats pointing at groups that are gone, so the event is
  // restarted first. Resolves true when the plan may be replaced.
  async function readyForNewPlan(question, ask) {
    const used = draft.races.length || draft.active || draft.schedule.skipped?.length;
    if (!used) return !ask || confirm(`${question} The pilots stay, and you can undo this.`);
    if (api.running) { message = "Stop the race before replacing the plan."; return false; }
    if (!api.restart || !confirm(`${question} This event has results or a loaded heat, so it is restarted first: its results are cleared and the schedule goes back to Heat 1. Race History keeps every saved race, and the pilots stay.`)) return false;
    pending = true; message = "Restarting the event…"; refresh();
    const error = await api.restart();
    pending = false;
    if (error) { message = error; return false; }
    reset(null, true);
    return canEdit();
  }

  // Everything but the pilot roster. One format stays so new groups have rules.
  function clearPlan() {
    draft.groups = [];
    draft.formats = draft.formats.slice(0, 1);
    if (!draft.formats.length) draft.formats.push({ id: draft.nextId++, ...FORMAT_PRESETS.race });
    draft.schedule.blocks = [];
    draft.graphFlow = { seeders: [], cutlines: [], stages: {} };
    draft.graphLayout = {};
    selected = "schedule";
    message = "Cleared the plan. Apply to save it to the gate.";
    requestAnimationFrame(() => fit(true));
  }

  // Replace the plan with a template; the pilots stay. Run inside edit().
  function useTemplate(template, label) {
    const original = draft;
    draft = clone(draft);
    try {
      const seeds = applyTemplateTo(draft, template);
      if (draft.pilots.length) seeds.forEach(runSeeder);
    } catch (error) {
      draft = original;
      throw error;
    }
    selected = "schedule";
    message = `Loaded template "${label}". Apply to save it to the gate.`;
    requestAnimationFrame(() => fit(true));
  }

  async function templateCommand(action, el) {
    if (action === "template-export") {
      const name = templateName(draft.name) || "Event template";
      downloadJson(`${fileSlug(name)}-template.json`, makeTemplate(draft, name));
      message = "Exported the plan as a template file. Pilots and results are not included.";
      return;
    }
    if (action === "event-export") {
      downloadJson(`${fileSlug(draft.name)}-event.json`, { fpvgateEvent: 1, exported: new Date().toISOString(), ...clone(draft) });
      message = dirty() ? "Exported the event including changes not yet applied to the gate." : "Exported the event.";
      return;
    }
    if (action === "event-import") {
      await api.importEvent(() => {
        draft = clone(baseline);
        undoStack.length = 0;
        redoStack.length = 0;
      });
      return;
    }
    if (action === "template-save") {
      if (!draft.groups.length && !draft.schedule.blocks.length) { message = "Build a plan first: add groups and a stage, or load a template."; return; }
      const name = prompt("Template name (letters, numbers, spaces, - and _):", templateName(draft.name) || "My template");
      if (name == null) return;
      const problem = templateNameError(name);
      if (problem) { message = problem; return; }
      if (savedTemplates?.some(saved => saved.toLowerCase() === name.toLowerCase()) && !confirm(`Replace the saved template "${name}"?`)) return;
      pending = true; refresh();
      try {
        const response = await fetch(`/api/event-templates?name=${encodeURIComponent(name)}`, {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(makeTemplate(draft, name)),
        });
        if (!response.ok) throw new Error(await gateError(response));
        message = `Saved "${name}" to the SD card.`;
        await loadSavedTemplates();
      } catch (error) { message = `Couldn't save the template: ${error.message}`; }
      pending = false;
      return;
    }
    if (action === "template-delete") {
      const name = el?.dataset.name;
      if (!name || !confirm(`Delete the template "${name}" from the SD card?`)) return;
      try {
        const response = await fetch(`/api/event-templates?name=${encodeURIComponent(name)}`, { method: "DELETE" });
        if (!response.ok) throw new Error(await gateError(response));
        message = `Deleted "${name}".`;
      } catch (error) { message = `Couldn't delete the template: ${error.message}`; }
      await loadSavedTemplates();
      return;
    }
    // template-apply and template-import change the plan.
    if (!canEdit()) return;
    let template, label;
    try {
      if (action === "template-apply") {
        label = el?.dataset.name;
        const response = await fetch(`/api/event-templates?name=${encodeURIComponent(label)}`, { cache: "no-store" });
        if (!response.ok) throw new Error(await gateError(response));
        template = readTemplate(await response.json());
      } else {
        const file = await api.pickFile(".json,application/json");
        if (!file) return;
        template = readTemplate(JSON.parse(file.text));
        label = template.name || file.name;
      }
    } catch (error) {
      message = `Couldn't load the template: ${error.message}.`;
      return;
    }
    if (!canEdit()) return;
    // Importing always starts from an empty plan: nothing from the old one is kept.
    if (!(await readyForNewPlan(`Clear the current plan and load "${label}"?`, draft.groups.length || draft.schedule.blocks.length))) return;
    try {
      edit(() => useTemplate(template, label));
    } catch (error) {
      message = `Couldn't load the template: ${error.message}.`;
    }
  }

  // ---- SlapRF one-click event templates -----------------------------------------------------

  function applyTemplate(tpl) {
    if (draft.races.length) {
      message = "Templates only apply before races are recorded. Add individual nodes from the library instead.";
      return;
    }
    const next = () => draft.nextId++;
    const size = Math.max(2, Math.min(SLOTS, draft.groupSize || 4));
    const pilotCount = draft.pilots.length;
    const starterGroups = Math.max(2, Math.min(6, Math.ceil(Math.max(pilotCount, 8) / size)));
    const makeFmt = preset => ({ id: next(), ...FORMAT_PRESETS[preset] });
    const makeGroup = (name, formatId) => {
      const g = { id: next(), name, pilotIds: [], formatId, overrides: {} };
      draft.groups.push(g);
      return g;
    };

    draft.groups = [];
    draft.formats = [];
    draft.schedule.blocks = [];
    draft.graphLayout = {};
    draft.graphFlow = { seeders: [], cutlines: [], stages: {} };
    const flow = draft.graphFlow;

    if (tpl === "tpl-qual-finals") {
      const fQual = makeFmt("qual"), fFin = makeFmt("finals");
      draft.formats.push(fQual, fFin);
      const qGroups = Array.from({ length: starterGroups }, (_, i) => makeGroup(`Qual ${String.fromCharCode(65 + i)}`, fQual.id));
      const sObj = { id: next(), name: "Snake Seeder", source: "roster", method: "snake", groupSize: size, autoChannels: true, targetGroupIds: qGroups.map(g => g.id) };
      flow.seeders.push(sObj);
      const qBlk = { id: next(), kind: "rotate", times: 3, groupIds: qGroups.map(g => g.id) };
      flow.stages[String(qBlk.id)] = { type: "qualifying", label: "Qualifying", rankingMetric: "best3" };
      const gFin = makeGroup("A-Main Finals", fFin.id);
      flow.cutlines.push({
        id: next(), name: "Top 4 Cut", source: "block-" + qBlk.id, metric: "best3",
        mode: "top_n", count: Math.min(4, size), startRank: 1, endRank: 4, seeding: "straight",
        advanceGroupIds: [gFin.id], dropGroupIds: [],
      });
      const fBlk = { id: next(), kind: "each", times: 3, groupIds: [gFin.id] };
      flow.stages[String(fBlk.id)] = { type: "chase_the_ace", label: "Chase the Ace", aceWinsRequired: 2, winnersAdvantageAce: false };
      draft.schedule.blocks.push(qBlk, fBlk);
      if (pilotCount) runSeeder(sObj);
      selected = "block-" + fBlk.id;
      message = "Loaded Qualifying → Chase the Ace Finals template.";
    } else if (tpl === "tpl-double-elim") {
      const fQual = makeFmt("qual"), fRace = makeFmt("race");
      draft.formats.push(fQual, fRace);
      const qGroups = Array.from({ length: starterGroups }, (_, i) => makeGroup(`Qual ${String.fromCharCode(65 + i)}`, fQual.id));
      const sObj = { id: next(), name: "Snake Seeder", source: "roster", method: "snake", groupSize: size, autoChannels: true, targetGroupIds: qGroups.map(g => g.id) };
      flow.seeders.push(sObj);
      const qBlk = { id: next(), kind: "rotate", times: 2, groupIds: qGroups.map(g => g.id) };
      flow.stages[String(qBlk.id)] = { type: "qualifying", label: "Seeding", rankingMetric: "best3" };
      const gWin = makeGroup("Winners", fRace.id), gRed = makeGroup("Redemption", fRace.id);
      flow.cutlines.push({
        id: next(), name: "Bracket Split", source: "block-" + qBlk.id, metric: "best3",
        mode: "top_n", count: Math.min(4, size), startRank: 1, endRank: 4, seeding: "snake",
        advanceGroupIds: [gWin.id], dropGroupIds: [gRed.id],
      });
      const dBlk = { id: next(), kind: "rotate", times: 2, groupIds: [gWin.id, gRed.id] };
      flow.stages[String(dBlk.id)] = { type: "double_elim", label: "Double Elim", advancePerHeat: 2, dropToRedemption: 2 };
      draft.schedule.blocks.push(qBlk, dBlk);
      if (pilotCount) runSeeder(sObj);
      selected = "block-" + dBlk.id;
      message = "Loaded Qualifying → Double Elimination template.";
    } else if (tpl === "tpl-ladder-mains") {
      const fQual = makeFmt("qual"), fMain = makeFmt("race");
      draft.formats.push(fQual, fMain);
      const qGroups = Array.from({ length: starterGroups }, (_, i) => makeGroup(`Qual ${String.fromCharCode(65 + i)}`, fQual.id));
      const sObj = { id: next(), name: "Snake Seeder", source: "roster", method: "snake", groupSize: size, autoChannels: true, targetGroupIds: qGroups.map(g => g.id) };
      flow.seeders.push(sObj);
      const qBlk = { id: next(), kind: "rotate", times: 3, groupIds: qGroups.map(g => g.id) };
      flow.stages[String(qBlk.id)] = { type: "qualifying", label: "Qualifying", rankingMetric: "best3" };
      const gC = makeGroup("C-Main", fMain.id), gB = makeGroup("B-Main", fMain.id), gA = makeGroup("A-Main", fMain.id);
      flow.cutlines.push({
        id: next(), name: "A / Lower Split", source: "block-" + qBlk.id, metric: "best3",
        mode: "top_n", count: Math.min(4, size), startRank: 1, endRank: 4, seeding: "straight",
        advanceGroupIds: [gA.id], dropGroupIds: [gB.id, gC.id],
      });
      const lBlk = { id: next(), kind: "each", times: 1, groupIds: [gC.id, gB.id, gA.id] };
      flow.stages[String(lBlk.id)] = { type: "ladder_mains", label: "Ladder Mains", bumpCount: 1 };
      draft.schedule.blocks.push(qBlk, lBlk);
      if (pilotCount) runSeeder(sObj);
      selected = "block-" + lBlk.id;
      message = "Loaded Qualifying → C/B/A Ladder Mains template.";
    } else if (tpl === "tpl-single-elim") {
      const fRace = makeFmt("race"), fFin = makeFmt("finals");
      draft.formats.push(fRace, fFin);
      const heatsG = Array.from({ length: starterGroups }, (_, i) => makeGroup(`Heat ${i + 1}`, fRace.id));
      const sObj = { id: next(), name: "Bracket Seeder", source: "roster", method: "snake", groupSize: size, autoChannels: true, targetGroupIds: heatsG.map(g => g.id) };
      flow.seeders.push(sObj);
      const eBlk = { id: next(), kind: "rotate", times: 1, groupIds: heatsG.map(g => g.id) };
      flow.stages[String(eBlk.id)] = { type: "single_elim", label: "Single Elim", advancePerHeat: 2 };
      const gFin = makeGroup("Final", fFin.id);
      flow.cutlines.push({
        id: next(), name: "Finalists", source: "block-" + eBlk.id, metric: "points",
        mode: "top_n", count: Math.min(4, size), startRank: 1, endRank: 4, seeding: "straight",
        advanceGroupIds: [gFin.id], dropGroupIds: [],
      });
      const fBlk = { id: next(), kind: "each", times: 1, groupIds: [gFin.id] };
      flow.stages[String(fBlk.id)] = { type: "single_elim", label: "Grand Final", advancePerHeat: 1 };
      draft.schedule.blocks.push(eBlk, fBlk);
      if (pilotCount) runSeeder(sObj);
      selected = "block-" + eBlk.id;
      message = "Loaded Single Elimination template.";
    } else if (tpl === "tpl-open-qual") {
      const fQual = makeFmt("qual"), fFin = makeFmt("race");
      draft.formats.push(fQual, fFin);
      const qGroups = Array.from({ length: starterGroups }, (_, i) => makeGroup(`Flight ${i + 1}`, fQual.id));
      const sObj = { id: next(), name: "Queue Seeder", source: "roster", method: "roster", groupSize: size, autoChannels: true, targetGroupIds: qGroups.map(g => g.id) };
      flow.seeders.push(sObj);
      const oqBlk = { id: next(), kind: "each", times: 3, groupIds: qGroups.map(g => g.id) };
      flow.stages[String(oqBlk.id)] = { type: "open_qualifier", label: "Open Qual (ZippyQ)", maxPacks: 3, stickyChannels: true };
      const gFin = makeGroup("Finals", fFin.id);
      flow.cutlines.push({
        id: next(), name: "Top 4 Cut", source: "block-" + oqBlk.id, metric: "best3",
        mode: "top_n", count: Math.min(4, size), startRank: 1, endRank: 4, seeding: "straight",
        advanceGroupIds: [gFin.id], dropGroupIds: [],
      });
      const fBlk = { id: next(), kind: "each", times: 2, groupIds: [gFin.id] };
      flow.stages[String(fBlk.id)] = { type: "chase_the_ace", label: "Finals", aceWinsRequired: 2, winnersAdvantageAce: false };
      draft.schedule.blocks.push(oqBlk, fBlk);
      if (pilotCount) runSeeder(sObj);
      selected = "block-" + oqBlk.id;
      message = "Loaded Open Qualifier (ZippyQ) template.";
    }
    requestAnimationFrame(() => fit(true));
  }

  // ---- pointer and touch --------------------------------------------------------------------

  function portAt(x, y) {
    const el = document.elementFromPoint(x, y);
    if (!el || !nodes.contains(el)) return null;
    return el.closest(".ng-port") || el.closest(".ng-row")?.querySelector(".ng-in") || null;
  }
  function onDown(e) {
    if (e.target.closest(".ng-drop-menu")) return;
    if (dropMenu) { dropMenu = null; renderDropMenu(); }
    if (e.button !== undefined && e.button !== 0 && e.button !== 1) return;
    if (e.target.closest("button:not(.ng-port):not(.ng-title), input, select, textarea")) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    try { view.setPointerCapture(e.pointerId); } catch (_) { /* synthetic pointers */ }
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      pinch = { d: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)), x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      gesture = null; draw(); return;
    }
    e.preventDefault();
    view.focus({ preventScroll: true });
    const port = e.target.closest(".ng-port"), cardEl = e.target.closest("[data-ng-node]");
    const type = port ? "wire" : cardEl && e.button !== 1 ? "move" : "pan";
    gesture = { type, port, card: cardEl, x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, moved: false,
      left: cardEl?.offsetLeft || 0, top: cardEl?.offsetTop || 0, px: pan.x, py: pan.y,
      source: port?.dataset.ngOut || port?.dataset.from || null, detach: port?.dataset.ngIn && port.dataset.from ? port : null };
    if (port && !gesture.source) gesture.reverse = true;
  }
  function onMove(e) {
    if (!pointers.has(e.pointerId)) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch && pointers.size === 2) {
      const [a, b] = [...pointers.values()], x = (a.x + b.x) / 2, y = (a.y + b.y) / 2, d = Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
      pan.x += x - pinch.x; pan.y += y - pinch.y; zoom(d / pinch.d, x, y); pinch = { d, x, y }; draw();
      return;
    }
    const g = gesture;
    if (!g) return;
    const dx = e.clientX - g.sx, dy = e.clientY - g.sy;
    g.x = e.clientX; g.y = e.clientY;
    if (!g.moved && Math.hypot(dx, dy) < (e.pointerType === "touch" ? 8 : 4)) return;
    g.moved = true;
    if (g.type === "pan") { pan = { x: g.px + dx, y: g.py + dy }; transform(); }
    else if (g.type === "move" && canArrange()) { g.card.style.left = Math.round(g.left + dx / scale) + "px"; g.card.style.top = Math.round(g.top + dy / scale) + "px"; draw(); }
    else if (g.type === "wire" && canEdit()) {
      for (const el of nodes.querySelectorAll(".ng-target")) el.classList.remove("ng-target");
      portAt(e.clientX, e.clientY)?.classList.add("ng-target");
      draw();
    }
  }
  function onUp(e) {
    if (!pointers.delete(e.pointerId)) return;
    if (pinch) { if (pointers.size < 2) pinch = null; return; }
    const g = gesture;
    gesture = null;
    if (!g) return;
    if (e.type === "pointercancel") { refresh(); return; }
    if (!g.moved) {
      if (g.port) pick(g.port.dataset.from || g.card?.dataset.ngNode);
      else if (g.card) pick(g.card.dataset.ngNode);
      else {
        const wire = e.target.closest?.("[data-wire]");
        if (wire) pick(wire.dataset.wire.split(">")[1]);
      }
      return;
    }
    if (g.type === "move" && canArrange()) {
      const before = JSON.stringify(draft), beforeSel = selected;
      (draft.graphLayout ||= {})[g.card.dataset.ngNode] = { x: g.card.offsetLeft, y: g.card.offsetTop };
      recordHistory(before, beforeSel);
      if (!structuralDirty()) void persistLayout();
    } else if (g.type === "wire" && canEdit()) {
      const before = JSON.stringify(draft), beforeSel = selected;
      const dest = portAt(e.clientX, e.clientY);
      const input = dest?.dataset.ngIn ? dest : null;
      if (g.detach) {
        const from = g.source, to = g.detach.dataset.ngIn, i = +g.detach.dataset.index;
        if (!input) disconnect(to, i);
        else if (input === g.detach) { /* dropped back */ }
        else if (input.dataset.ngIn === to) connect(from, to, +input.dataset.index);
        else if (connect(from, input.dataset.ngIn, +input.dataset.index) && kindOf(to) === "block" && kindOf(input.dataset.ngIn) === "block") {
          const ids = block(idOf(to)).groupIds, at = ids.indexOf(idOf(from));
          if (at >= 0) ids.splice(at, 1);
        }
      } else if (input && g.port.dataset.ngOut) {
        if (baseKey(input.dataset.ngIn) === baseKey(g.port.dataset.ngOut)) message = "A node can't feed itself.";
        else connect(g.source, input.dataset.ngIn, +input.dataset.index);
      } else if (dest?.dataset.ngOut && g.port.dataset.ngIn) {
        if (baseKey(dest.dataset.ngOut) === baseKey(g.port.dataset.ngIn)) message = "A node can't feed itself.";
        else connect(dest.dataset.ngOut, g.port.dataset.ngIn, +g.port.dataset.index);
      } else if (!dest && g.port.dataset.ngOut) {
        const items = dropOptionsFor(g.source);
        if (items.length) {
          const vr = view.getBoundingClientRect();
          const x = Math.max(8, Math.min(vr.width - 230, e.clientX - vr.left));
          const y = Math.max(8, Math.min(vr.height - Math.min(300, items.length * 34 + 34), e.clientY - vr.top));
          dropMenu = { source: g.source, x, y, world: toWorld(e.clientX, e.clientY), items };
        }
      }
      recordHistory(before, beforeSel);
    }
    refresh();
  }

  // ---- commands -----------------------------------------------------------------------------

  async function command(action, el) {
    if (action === "undo") { undo(); return; }
    if (action === "redo") { redo(); return; }
    if (action === "close-sheets") { libraryOpen = false; inspectorOpen = false; refresh(); return; }
    if (action === "library") { libraryOpen = !libraryOpen; if (libraryOpen && narrow()) inspectorOpen = false; refresh(); return; }
    if (action === "inspector") { inspectorOpen = !inspectorOpen; if (inspectorOpen && narrow()) libraryOpen = false; refresh(); return; }
    if (action === "fit") { fit(false); return; }
    if (action === "in" || action === "out") { const r = view.getBoundingClientRect(); zoom(action === "in" ? 1.25 : 0.8, r.left + r.width / 2, r.top + r.height / 2); draw(); return; }
    if (action === "pick-schedule") { pick("schedule"); return; }
    if (action === "pick-heat" || action === "results") { step = action === "pick-heat" ? null : focusStep(); inspectorOpen = true; pick("heat"); if (action === "results") inspector.querySelector(".ng-results")?.scrollIntoView({ block: "nearest" }); return; }
    if (action === "arrange") {
      if (!canArrange()) return;
      const before = JSON.stringify(draft), beforeSel = selected;
      draft.graphLayout = {};
      recordHistory(before, beforeSel);
      requestAnimationFrame(() => fit(true));
      if (!structuralDirty()) void persistLayout();
      refresh();
      return;
    }
    if (action === "reload" || action === "apply" || action === "prepare") {
      if (pending || layoutSaving) return;
      if (action === "apply" && (!canEdit() || !dirty() || problems().errors.length)) return;
      if (action === "prepare" && prepareBlocked(focusStep())) return;
      if (action === "reload" && dirty() && !stale() && !confirm("Discard the Node Editor draft and reload the event from the gate?")) return;
      const s = focusStep();
      pending = true; message = action === "apply" ? "Applying…" : action === "prepare" ? "Preparing heat…" : "Reloading…"; refresh();
      try {
        const error = action === "apply" ? await api.apply(clone(draft), version) : action === "prepare" ? await api.prepare(s, version) : await api.reload();
        if (error) throw new Error(error);
        reset(null, action !== "apply");
        if (action === "prepare") { step = s; selected = "heat"; }
        message = action === "apply" ? "Plan applied to the gate." : action === "prepare" ? `Heat ${s + 1} prepared. Start it from the Race tab.` : "Event reloaded from the gate.";
      } catch (error) { message = error.message; }
      pending = false;
      refresh();
      return;
    }
    let ok = true;
    if (!canEdit() && canProgress() && /^(run-cutline|bump-ladder|add-ace-heat|queue-heat)$/.test(action)) {
      const savedDraft = clone(draft);
      message = "";
      if (action === "run-cutline") { const c = cutline(Number(el?.dataset.id) || idOf(selected)); if (c) runCutline(c); }
      else if (action === "bump-ladder") { const b = block(Number(el?.dataset.id) || idOf(selected)); if (b) bumpLadderMains(b); }
      else if (action === "queue-heat" || action === "add-ace-heat") {
        const b = block(Number(el?.dataset.id) || idOf(selected));
        if (b && b.times < 50) {
          b.times++;
          message = action === "add-ace-heat" ? `Added Ace heat (${b.times} heats total).` : `Queued flight heat (${b.times} rounds).`;
        }
      }
      if (!same(draft, savedDraft)) {
        const noteMsg = message;
        pending = true; refresh();
        try {
          const error = await api.progress(clone(draft), version);
          if (error) throw new Error(error);
          reset(null);
          message = noteMsg || "Bracket updated on the gate.";
        } catch (error) { draft = savedDraft; message = error.message; }
        pending = false;
      }
      refresh();
      return;
    }
    if (action === "rename-event") { pick("schedule"); inspectorOpen = true; refresh(); const inp = find('[data-ng-field="event-name"]'); inp?.focus(); inp?.select?.(); return; }
    if (/^(template|event)-(save|export|import|apply|delete)$/.test(action)) {
      await templateCommand(action, el);
      if (narrow() && /^(template-apply|template-import)$/.test(action)) libraryOpen = false;
      refresh();
      return;
    }
    if (action === "rerun-from") {
      const s = el?.dataset.step != null ? +el.dataset.step : focusStep();
      const why = rerunBlocked();
      if (s == null) return;
      message = why || api.rerunFrom?.(s) || "";
      refresh();
      return;
    }
    if (action === "clear-plan" || action.startsWith("tpl-")) {
      if (!canEdit()) return;
      const empty = !draft.groups.length && !draft.schedule.blocks.length && !seeders().length && !cutlines().length;
      const used = draft.races.length || draft.active || draft.schedule.skipped?.length;
      if (action === "clear-plan" && empty && !used) { message = "The plan is already empty."; refresh(); return; }
      const question = action === "clear-plan" ? "Clear every node except the pilot roster?" : `Clear the current plan and load the "${el?.textContent.trim() || "selected"}" template?`;
      if (!(await readyForNewPlan(question, !empty))) { refresh(); return; }
      edit(() => action === "clear-plan" ? clearPlan() : applyTemplate(action));
      if (narrow()) libraryOpen = false;
      refresh();
      if (narrow() && action !== "clear-plan") fit(true);
      return;
    }
    if (action === "add-pilots-node") { pick("roster"); inspectorOpen = true; refresh(); find("[data-ng-names]")?.focus(); return; }
    if (action === "import") {
      if (!canEdit()) return;
      const before = JSON.stringify(draft), beforeSel = selected;
      try { await api.importPilots(draft); message = ""; recordHistory(before, beforeSel); } catch (error) { message = "Couldn't read that file: " + error.message; }
      selected = "roster";
    } else ok = edit(() => {
      if (action === "add-pilots") {
        const names = (find("[data-ng-names]")?.value || "").split(/[\n,]+/).map(n => n.trim().slice(0, 20)).filter(Boolean);
        if (names.length) api.addPilots(draft, names);
        else message = "Type one or more names first.";
      } else if (action === "build-groups") {
        if (!draft.pilots.length) { selected = "roster"; message = "Add pilots first."; return; }
        if (api.buildGroups(draft) === false) return;
        selected = "group-" + draft.groups[0]?.id;
      } else if (action.startsWith("add-")) {
        selected = addNode(action.slice(4));
      } else if (action === "run-seeder") {
        const s = seeder(Number(el?.dataset.id) || idOf(selected));
        if (s) runSeeder(s);
      } else if (action === "run-cutline") {
        const c = cutline(Number(el?.dataset.id) || idOf(selected));
        if (c) runCutline(c);
      } else if (action === "queue-heat" || action === "add-ace-heat") {
        const b = block(Number(el?.dataset.id) || idOf(selected));
        if (b && b.times < 50) {
          b.times++;
          message = action === "add-ace-heat" ? `Added Ace heat (${b.times} heats total).` : `Queued flight heat (${b.times} rounds).`;
        }
      } else if (action === "bump-ladder") {
        const b = block(Number(el?.dataset.id) || idOf(selected));
        if (b) bumpLadderMains(b);
      } else if (action === "fmt-preset") {
        const f = format(idOf(selected)), p = FORMAT_PRESETS[el?.dataset.preset];
        if (f && p) Object.assign(f, p);
      } else if (action === "cut-preset") {
        const c = cutline(idOf(selected)), p = el?.dataset.preset;
        if (c && p) {
          if (p === "top4") Object.assign(c, { mode: "top_n", count: 4, name: "Top 4 Cut" });
          else if (p === "top8") Object.assign(c, { mode: "top_n", count: 8, name: "Top 8 Cut" });
          else if (p === "top12") Object.assign(c, { mode: "top_n", count: 12, name: "Top 12 Cut" });
          else if (p === "top16") Object.assign(c, { mode: "top_n", count: 16, name: "Top 16 Cut" });
          else if (p === "r58") Object.assign(c, { mode: "seed_range", startRank: 5, endRank: 8, name: "Seeds #5–#8" });
          else if (p === "r912") Object.assign(c, { mode: "seed_range", startRank: 9, endRank: 12, name: "Seeds #9–#12" });
        }
      } else if (action === "remove-node") removeNode(selected);
      else if (action === "remove-pilot") {
        const pid = Number(el?.dataset.id);
        if (!pid) return;
        if (draft.races.some(r => r.results?.some(x => x.pilotId === pid))) { message = "This pilot has recorded results and stays in the event."; return; }
        draft.pilots = draft.pilots.filter(p => p.id !== pid);
        draft.groups.forEach(g => { g.pilotIds = g.pilotIds.filter(id => id !== pid); delete g.overrides?.[pid]; });
      }
    });
    if (ok !== false) {
      if (narrow() && (/^(add|tpl)-/.test(action) || action === "import" || action === "build-groups")) libraryOpen = false;
      refresh();
      if (narrow() && /^add-/.test(action) && selected) focusNode(selected, Math.max(scale, 0.7));
      if (narrow() && /^tpl-/.test(action)) fit(true);
    }
  }

  // ---- DOM events ---------------------------------------------------------------------------

  root.addEventListener("pointerdown", e => {
    if (e.target.closest(".ng-backdrop")) {
      e.preventDefault();
      libraryOpen = false;
      inspectorOpen = false;
      refresh();
    }
  });

  root.addEventListener("click", e => {
    const el = e.target.closest("button");
    if (!el || el.disabled) return;
    if (el.classList.contains("ng-backdrop")) {
      if (e.detail === 0) void command("close-sheets", el);
      return;
    }
    if (el.dataset.ngDrop !== undefined && dropMenu) {
      const idx = +el.dataset.ngDrop, item = dropMenu.items[idx], src = dropMenu.source, pos = dropMenu.world;
      if (item && edit(() => {
        const newKey = addNode(item.kind, pos);
        connect(src, newKey, item.index);
        selected = newKey;
      })) refresh();
      return;
    }
    if (el.closest(".ng-nodes")) {
      if (el.dataset.ngAct) { void command(el.dataset.ngAct, el); return; }
      if (e.detail !== 0) return;
      if (el.dataset.pick) { pick(el.dataset.pick); return; }
      if (el.classList.contains("ng-port")) { pick(el.dataset.from || el.closest("[data-ng-node]").dataset.ngNode); return; }
      return;
    }
    if (el.dataset.ngAct) { void command(el.dataset.ngAct, el); return; }
    if (el.dataset.ngHeat !== undefined) { step = +el.dataset.ngHeat; pick("heat"); return; }
    if (el.dataset.pick) { pick(el.dataset.pick); return; }
    const done = edit(() => {
      const id = idOf(selected), b = block(id), g = group(id), s = seeder(id), c = cutline(id);
      if (el.dataset.unwire !== undefined && b) b.groupIds.splice(+el.dataset.unwire, 1);
      else if (el.dataset.move !== undefined && b) { const i = +el.dataset.move; [b.groupIds[i - 1], b.groupIds[i]] = [b.groupIds[i], b.groupIds[i - 1]]; }
      else if (el.dataset.moveBlock !== undefined) { const l = draft.schedule.blocks, i = +el.dataset.moveBlock; [l[i - 1], l[i]] = [l[i], l[i - 1]]; }
      else if (el.dataset.unseat !== undefined && g) { const pid = +el.dataset.unseat; g.pilotIds = g.pilotIds.filter(x => x !== pid); delete g.overrides?.[pid]; }
      else if (el.dataset.unseed !== undefined && s) { const gid = +el.dataset.unseed; s.targetGroupIds = (s.targetGroupIds || []).filter(x => x !== gid); }
      else if (el.dataset.uncut !== undefined && c) {
        const [br, gidStr] = el.dataset.uncut.split(":"), gid = +gidStr;
        if (br === "drop") c.dropGroupIds = (c.dropGroupIds || []).filter(x => x !== gid);
        else c.advanceGroupIds = (c.advanceGroupIds || []).filter(x => x !== gid);
      }
    });
    if (done) refresh();
  });

  root.addEventListener("change", e => {
    const el = e.target, k = el.dataset.ngField;
    if (!k) return;
    const ok = edit(() => {
      const id = idOf(selected), kind = kindOf(selected), value = el.value, num = Number(value);
      const g = group(id), f = format(id), b = block(id), s = seeder(id), c = cutline(id);
      const int = (lo, hi) => Math.min(hi, Math.max(lo, Math.round(num) || 0));
      const flt = (lo, hi) => Math.min(hi, Math.max(lo, Number.isFinite(num) ? num : lo));
      if (k === "size") draft.groupSize = int(1, SLOTS);
      else if (k === "event-name") draft.name = value.trim().slice(0, 40);
      else if (k === "name" && value.trim()) {
        const target = kind === "format" ? f : kind === "group" ? g : kind === "seeder" ? s : kind === "cutline" ? c : null;
        if (target) target.name = value.trim().slice(0, 40);
      }
      else if (k === "pilot-name" && value.trim()) pilot(+el.dataset.id).name = value.trim().slice(0, 20);
      else if (k === "pilot-channel") pilot(+el.dataset.id).freq = num;
      else if (k === "seat" && g) { const pid = +el.dataset.id; g.overrides ||= {}; if (num === pilot(pid)?.freq) delete g.overrides[pid]; else g.overrides[pid] = num; }
      else if (k === "member" && g && num && !g.pilotIds.includes(num) && g.pilotIds.length < SLOTS) g.pilotIds.push(num);
      else if (k === "format" && g) g.formatId = num;
      else if (k === "maxLaps" && f) f.maxLaps = int(0, 63);
      else if (k === "timeLimitS" && f) f.timeLimitS = int(0, 1800);
      else if (k === "finishGraceS" && f) f.finishGraceS = int(0, 120);
      else if (k === "minLapS" && f) f.minLapS = Math.round(flt(0.5, 20) * 10) / 10;
      else if (k === "win" && f && WIN_MODES[value]) f.win = value;
      else if (k === "countdown" && f) f.countdown = num === 0 ? 0 : 1;
      else if (k === "times" && b) b.times = int(1, 50);
      else if (k === "kind" && b) b.kind = value === "each" ? "each" : "rotate";
      else if (k === "connect" && b && num) connect("group-" + num, selected, b.groupIds.length);
      else if (k === "stage-type" && b && STAGES[value]) {
        const def = STAGES[value];
        b.kind = def.kind;
        if (value === "rotate" || value === "each") {
          if (draft.graphFlow?.stages) { delete draft.graphFlow.stages[String(b.id)]; pruneFlow(); }
        } else {
          const st = ensureStage(b);
          st.type = value;
          if (value === "qualifying") st.rankingMetric ||= "best3";
          if (value === "open_qualifier") { st.maxPacks ||= 3; if (st.stickyChannels == null) st.stickyChannels = true; }
          if (value === "single_elim") st.advancePerHeat ||= 2;
          if (value === "double_elim") { st.advancePerHeat ||= 2; st.dropToRedemption ||= 2; }
          if (value === "ladder_mains") st.bumpCount ||= 1;
          if (value === "chase_the_ace") st.aceWinsRequired ||= 2;
        }
      }
      else if (k === "stage-label" && b) { const st = ensureStage(b); st.label = value.trim().slice(0, 32); }
      else if (k === "stage-metric" && b && METRICS[value]) ensureStage(b).rankingMetric = value;
      else if (k === "stage-max-packs" && b) ensureStage(b).maxPacks = int(1, 20);
      else if (k === "stage-sticky" && b) ensureStage(b).stickyChannels = !!el.checked;
      else if (k === "stage-advance" && b) ensureStage(b).advancePerHeat = int(1, 4);
      else if (k === "stage-drop" && b) ensureStage(b).dropToRedemption = int(1, 4);
      else if (k === "stage-bump" && b) ensureStage(b).bumpCount = int(1, 4);
      else if (k === "stage-aces" && b) ensureStage(b).aceWinsRequired = int(1, 5);
      else if (k === "stage-adv-ace" && b) ensureStage(b).winnersAdvantageAce = !!el.checked;
      else if (k === "seeder-source" && s) s.source = value;
      else if (k === "seeder-method" && s && SEED_METHODS[value]) s.method = value;
      else if (k === "seeder-size" && s) s.groupSize = int(1, SLOTS);
      else if (k === "seeder-auto-ch" && s) s.autoChannels = !!el.checked;
      else if (k === "seeder-connect" && s && num) attachGroupPilotSource(selected, num);
      else if (k === "cut-source" && c) c.source = value;
      else if (k === "cut-metric" && c && METRICS[value]) c.metric = value;
      else if (k === "cut-mode" && c) c.mode = value;
      else if (k === "cut-count" && c) c.count = int(1, 64);
      else if (k === "cut-start" && c) c.startRank = int(1, 64);
      else if (k === "cut-end" && c) c.endRank = int(1, 64);
      else if (k === "cut-seeding" && c) c.seeding = value === "snake" ? "snake" : "straight";
      else if (k === "cut-connect-adv" && c && num) attachGroupPilotSource(`${selected}:advance`, num);
      else if (k === "cut-connect-drop" && c && num) attachGroupPilotSource(`${selected}:drop`, num);
    });
    if (ok) refresh();
  });

  function onKeyDown(e) {
    if (!root.isConnected || root.offsetParent === null) return;
    const modal = document.getElementById("settingsModal");
    if (modal && getComputedStyle(modal).display !== "none" && modal.getAttribute("aria-hidden") !== "true") return;
    const mod = (e.ctrlKey || e.metaKey) && !e.altKey;
    const key = (e.key || "").toLowerCase();
    const editingField = Boolean(e.target?.closest?.("input, textarea, select, [contenteditable]"));
    const typingText = Boolean(e.target?.closest?.("input:not([type=checkbox]):not([type=radio]):not([type=button]), textarea, [contenteditable]"));
    if (mod && !typingText) {
      if (key === "z" && !e.shiftKey) { undo(); e.preventDefault(); return; }
      if (key === "y" || (key === "z" && e.shiftKey)) { redo(); e.preventDefault(); return; }
    }
    if (!root.contains(e.target)) return;
    if (e.key === "Escape" && dropMenu) { dropMenu = null; renderDropMenu(); e.preventDefault(); return; }
    if (editingField) return;
    if (e.key === "f" || e.key === "F") { fit(); e.preventDefault(); }
    else if ((e.key === "Delete" || e.key === "Backspace") && /^(group|format|block|seeder|cutline)-/.test(selected) && canEdit()) {
      if (edit(() => removeNode(selected))) refresh();
      e.preventDefault();
    }
    else if (e.key === "+" || e.key === "=") void command("in");
    else if (e.key === "-") void command("out");
  }
  window.addEventListener("keydown", onKeyDown);

  view.addEventListener("pointerdown", onDown);
  view.addEventListener("pointermove", onMove);
  // An update from the gate replaces every card, so it waits for a drag to end.
  let updateWaiting = false;
  const endPointer = e => {
    onUp(e);
    if (updateWaiting && !pointers.size) applyUpdate();
  };
  view.addEventListener("pointerup", endPointer);
  view.addEventListener("pointercancel", endPointer);
  view.addEventListener("wheel", e => { e.preventDefault(); zoom(Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)), e.clientX, e.clientY); draw(); }, { passive: false });
  const observer = new ResizeObserver(() => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      if (!sized && root.clientWidth > 0) { sized = true; libraryOpen = root.clientWidth > NARROW; inspectorOpen = root.clientWidth > NARROW; refresh(); }
      sizeToTab(); if (!fitted) fit(true); else draw();
    });
  });
  observer.observe(view);
  window.addEventListener("resize", sizeToTab);
  window.visualViewport?.addEventListener("resize", sizeToTab);
  sizeToTab();
  refresh();
  transform();
  void loadSavedTemplates();

  // Text typed but not committed yet survives a redraw caused by the gate.
  function typedText() {
    const el = document.activeElement;
    if (!el || !inspector.contains(el) || !el.matches("input:not([type=checkbox]), textarea") || el.value === el.defaultValue) return null;
    const id = el.dataset.id ? `[data-id="${el.dataset.id}"]` : "";
    const name = el.dataset.ngField ? `[data-ng-field="${el.dataset.ngField}"]${id}` : "[data-ng-names]";
    return { name, node: selected, value: el.value };
  }
  function restoreTyped(typed) {
    if (!typed || typed.node !== selected) return;
    const el = inspector.querySelector(typed.name);
    if (!el || el.disabled) return;
    const details = el.closest("details");
    if (details) details.open = true;
    el.focus({ preventScroll: true });
    // Not `value =`: only typing raises the change event that saves the field.
    el.select();
    if (!document.execCommand("insertText", false, typed.value)) el.value = typed.value;
  }

  function applyUpdate() {
    updateWaiting = false;
    const typed = typedText();
    if (!pending && !layoutSaving && version !== api.version) message = "";
    if (!pending && !layoutSaving && !dirty() && version !== api.version) reset(null);
    // The Event page header above the canvas can grow or shrink between renders.
    sizeToTab();
    refresh();
    restoreTyped(typed);
  }

  return {
    update(next) {
      api = next;
      // A hidden canvas can miss the end of a drag.
      if (!view.clientWidth) { pointers.clear(); gesture = null; pinch = null; }
      if (pointers.size) updateWaiting = true;
      else applyUpdate();
    },
    destroy() {
      keep();
      observer.disconnect();
      themeObserver.disconnect();
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", sizeToTab);
      window.visualViewport?.removeEventListener("resize", sizeToTab);
      cancelAnimationFrame(frame);
      root.replaceChildren();
    },
    state: () => ({ draft: clone(draft), version, dirty: dirty(), stale: stale(), selected, scale }),
  };
}
