// Node Editor: a node-based workspace for the Event Director document.
//
// The graph is a projection of the one event stored on the gate:
//   Pilot roster ─▶ Group.pilots          (membership is edited in the inspector)
//   Format       ─▶ Group.format          group.formatId
//   Group        ─▶ Block.input[i]        block.groupIds[i]  (input order = race order)
//   Block        ─▶ Schedule.input[i]     schedule.blocks[i] (input order = block order)
//   Schedule     ─▶ Heat                  the heat selected in the preview
// Node positions are stored in event.graphLayout and never affect race order.
// Every edit changes a private draft; Apply writes it with the gate revision
// check, and a draft whose base revision has moved on can only be reloaded.

const clone = value => JSON.parse(JSON.stringify(value));
const esc = value => String(value ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const idOf = key => Number(String(key).split("-")[1]);
const kindOf = key => String(key).split("-")[0];
const MAX_HEATS = 240, SLOTS = 8, NARROW = 720;
const COL = { roster: 0, format: 0, group: 260, block: 540, schedule: 820, heat: 1080 };

const button = (act, text, extra = "") => `<button type="button" data-ng-act="${act}"${extra}>${text}</button>`;
const blockLabel = b => `${b.kind === "each" ? "Repeat" : "Rotation"} × ${b.times}`;

export function mountEventGraph(root, api) {
  if (!document.querySelector("link[data-node-graph]")) {
    const css = document.createElement("link");
    css.rel = "stylesheet";
    css.href = new URL("./event-graph.css", import.meta.url).href;
    css.dataset.nodeGraph = "";
    document.head.append(css);
  }

  let baseline, draft, version;
  function reset(keep) {
    baseline = clone(api.event);
    version = api.version;
    // A draft kept from an earlier visit survives an Experience switch as
    // long as the gate event it was based on has not changed.
    draft = keep && keep.version === version ? clone(keep.draft) : clone(baseline);
  }
  reset(api.kept);

  let selected = "schedule", step = null, pending = false, message = "";
  let scale = 1, pan = { x: 24, y: 24 }, fitted = false, frame = 0;
  let gesture = null, pinch = null;
  const pointers = new Map();
  let libraryOpen = root.clientWidth > NARROW, inspectorOpen = root.clientWidth > NARROW;

  root.classList.add("ng-root");
  root.innerHTML = `<section class="ng-work" aria-label="Node Editor">
    <div class="ng-toolbar" role="toolbar" aria-label="Node Editor">
      ${button("library", "Library", ' aria-controls="ngLibrary"')}
      <strong class="ng-name"></strong>
      <span class="ng-badge" aria-live="polite"></span>
      <span class="ng-spacer"></span>
      ${button("out", "−", ' aria-label="Zoom out"')}${button("in", "+", ' aria-label="Zoom in"')}${button("fit", "Fit")}
      ${button("arrange", "Tidy")}
      ${button("reload", "Reload")}${button("apply", "Apply", ' class="ng-primary"')}
      ${button("inspector", "Inspector", ' aria-controls="ngInspector"')}
    </div>
    <div class="ng-body">
      <aside class="ng-library" id="ngLibrary" aria-label="Node library">
        <h3>Participants</h3>
        ${button("add-pilots-node", "＋ Pilots")}${button("import", "Import pilots…")}${button("build-groups", "Form groups")}${button("add-group", "＋ Group")}
        <h3>Race plan</h3>
        ${button("add-format", "＋ Format")}${button("add-rotate", "＋ Rotation")}${button("add-each", "＋ Repeat")}
        <h3>Run</h3>
        ${button("pick-schedule", "Heat schedule")}${button("pick-heat", "Next heat")}
        <p class="ng-hint">Drag from an output (right) to an input (left). Drag a connected input away to rewire or disconnect it. Input numbers set race order.</p>
      </aside>
      <div class="ng-view" tabindex="0" role="application" aria-label="Race plan canvas">
        <div class="ng-world"><svg class="ng-wires" aria-hidden="true"></svg><div class="ng-nodes"></div></div>
      </div>
      <aside class="ng-inspector" id="ngInspector" aria-label="Inspector"></aside>
    </div>
    <div class="ng-foot">
      <div class="ng-preview-head"><h3>Schedule preview</h3><span class="ng-count"></span></div>
      <div class="ng-preview" aria-live="polite"></div>
      <p class="ng-status" role="status"></p>
    </div>
  </section>`;

  const find = sel => root.querySelector(sel);
  const shell = find(".ng-work"), view = find(".ng-view"), world = find(".ng-world");
  const nodes = find(".ng-nodes"), wires = find(".ng-wires"), inspector = find(".ng-inspector");

  const group = id => draft.groups.find(g => g.id === id);
  const format = id => draft.formats.find(f => f.id === id);
  const block = id => draft.schedule.blocks.find(b => b.id === id);
  const pilot = id => draft.pilots.find(p => p.id === id);
  const dirty = () => !same(draft, baseline);
  const stale = () => api.version !== version;
  const canEdit = () => !pending && !stale() && !api.locked && !api.running;
  const narrow = () => root.clientWidth <= NARROW;
  const heats = () => api.sequence(draft.schedule.blocks, draft);
  const keep = () => api.keep?.(dirty() ? { draft: clone(draft), version } : null);

  // Which block and which input produced each heat, mirroring sequence().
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
  function heatState(i) {
    if (raceOf(i)) return "recorded";
    if (draft.active?.step === i) return "prepared";
    if (draft.schedule.skipped?.includes(i)) return "skipped";
    return i === draft.schedule.pos ? "next" : "scheduled";
  }
  const STATE = { recorded: "Results recorded", prepared: "Prepared", skipped: "Skipped", next: "Next", scheduled: "Scheduled" };
  function focusStep() {
    const n = heats().length;
    if (step != null && step < n) return step;
    if (draft.active?.step != null && draft.active.step < n) return draft.active.step;
    return n ? Math.min(draft.schedule.pos || 0, n - 1) : null;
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
      for (const id of b.groupIds) if (group(id) && !group(id).pilotIds.length) mark("group-" + id, `${group(id).name} is scheduled but has no pilots.`, "error");
    }
    for (const g of draft.groups) {
      if (!format(g.formatId)) mark("group-" + g.id, `${g.name} needs a race format.`, "error");
      if (g.pilotIds.length > SLOTS) mark("group-" + g.id, `${g.name} has more than ${SLOTS} pilots.`, "error");
      if (g.pilotIds.length && !draft.schedule.blocks.some(b => b.groupIds.includes(g.id))) mark("group-" + g.id, `${g.name} is not wired into the schedule.`, "warn");
    }
    for (const f of draft.formats) if (!draft.groups.some(g => g.formatId === f.id)) mark("format-" + f.id, `${f.name} is not used by any group.`, "warn");
    if (!draft.pilots.length) mark("roster", "Add pilots to start.", "warn");
    if (heats().length > MAX_HEATS) errors.push(`Use up to ${MAX_HEATS} heats.`);
    return { errors, warnings, marks };
  }

  // ---- canvas -------------------------------------------------------------------------------

  function defaultLayout() {
    const at = {}, gap = 18;
    let y = 0;
    at.roster = { x: COL.roster, y };
    y += 118;
    draft.formats.forEach(f => { at["format-" + f.id] = { x: COL.format, y }; y += 104; });
    y = 0;
    draft.groups.forEach(g => { at["group-" + g.id] = { x: COL.group, y }; y += 128 + gap; });
    y = 0;
    draft.schedule.blocks.forEach(b => { at["block-" + b.id] = { x: COL.block, y }; y += 96 + 30 * (b.groupIds.length + 1) + gap; });
    at.schedule = { x: COL.schedule, y: 0 };
    at.heat = { x: COL.heat, y: 0 };
    return at;
  }
  function position(key, fallback) {
    const p = draft.graphLayout?.[key];
    return p && Number.isFinite(p.x) && Number.isFinite(p.y) ? p : fallback[key] || { x: 0, y: 0 };
  }
  const outPort = (key, label) => `<button type="button" class="ng-port ng-out" data-ng-out="${key}" aria-label="${esc(label)} output"></button>`;
  function inRow(key, i, from, label, kind) {
    return `<div class="ng-row" data-row="${key}:${i}"><button type="button" class="ng-port ng-in ng-${kind}" data-ng-in="${key}" data-index="${i}" data-from="${from}"
      aria-label="${esc(label)}${from ? " (connected; select to follow)" : ""}"></button><span>${esc(label)}</span></div>`;
  }
  function card(key, layout, type, title, body, { out = true, mark } = {}) {
    const p = position(key, layout);
    return `<article class="ng-card ng-${kindOf(key)}${mark ? " ng-" + mark.level : ""}" data-ng-node="${key}" aria-selected="${selected === key}" style="left:${p.x}px;top:${p.y}px">
      <div class="ng-head"><button type="button" class="ng-title" data-pick="${key}"><small>${esc(type)}</small><b>${esc(title)}</b></button>${out ? outPort(key, title) : ""}</div>
      <div class="ng-card-body">${body}</div>${mark ? `<p class="ng-mark" title="${esc(mark.text)}">${mark.level === "error" ? "⚠ " : ""}${esc(mark.text)}</p>` : ""}</article>`;
  }

  function graph(marks) {
    const layout = defaultLayout();
    let html = card("roster", layout, "SOURCE", "Pilot roster", `<p>${draft.pilots.length} pilot${draft.pilots.length === 1 ? "" : "s"}</p>`, { mark: marks.get("roster") });
    for (const f of draft.formats) {
      html += card("format-" + f.id, layout, "FORMAT", f.name, `<p>${f.maxLaps ? `${esc(f.maxLaps)} laps` : "No lap limit"}${f.timeLimitS ? ` · ${Math.round(f.timeLimitS / 60)} min` : ""}</p>`, { mark: marks.get("format-" + f.id) });
    }
    for (const g of draft.groups) {
      const f = format(g.formatId), key = "group-" + g.id;
      const names = g.pilotIds.map(id => pilot(id)?.name).filter(Boolean);
      html += card(key, layout, "GROUP", g.name,
        inRow(key, 0, g.pilotIds.length ? "roster" : "", `${names.length} pilot${names.length === 1 ? "" : "s"}${names.length ? ": " + names.slice(0, 4).join(", ") + (names.length > 4 ? "…" : "") : ""}`, "pilots") +
        inRow(key, 1, f ? "format-" + f.id : "", f ? f.name : "Connect a format", "format"), { mark: marks.get(key) });
    }
    draft.schedule.blocks.forEach((b, i) => {
      const key = "block-" + b.id;
      const rows = b.groupIds.map((gid, j) => inRow(key, j, "group-" + gid, `${j + 1} · ${group(gid)?.name || "Missing group"}`, "group")).join("") +
        inRow(key, b.groupIds.length, "", `${b.groupIds.length + 1} · Connect a group`, "group");
      html += card(key, layout, `BLOCK ${i + 1} · ${b.kind === "each" ? "REPEAT" : "ROTATION"}`, blockLabel(b), rows, { mark: marks.get(key) });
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
    draw();
  }

  function trace() {
    // Wires that feed the selection: what feeds a group, or what determines a heat.
    const lit = new Set();
    const addGroup = gid => { const g = group(gid); if (!g) return; if (g.pilotIds.length) lit.add("roster>group-" + gid); if (format(g.formatId)) lit.add(`format-${g.formatId}>group-${gid}`); };
    if (selected === "heat") {
      const s = focusStep(), o = s != null ? origins()[s] : null;
      if (o) { lit.add("schedule>heat"); lit.add(`block-${o.block}>schedule`); lit.add(`group-${o.gid}>block-${o.block}`); addGroup(o.gid); }
    } else if (kindOf(selected) === "group") {
      addGroup(idOf(selected));
      for (const b of draft.schedule.blocks) if (b.groupIds.includes(idOf(selected))) lit.add(`${selected}>block-${b.id}`);
    } else if (kindOf(selected) === "block") {
      const b = block(idOf(selected));
      b?.groupIds.forEach(gid => { lit.add(`group-${gid}>${selected}`); addGroup(gid); });
      lit.add(`${selected}>schedule`);
    } else if (selected === "schedule") {
      draft.schedule.blocks.forEach(b => lit.add(`block-${b.id}>schedule`));
    } else if (kindOf(selected) === "format") {
      draft.groups.filter(g => g.formatId === idOf(selected)).forEach(g => lit.add(`${selected}>group-${g.id}`));
    } else if (selected === "roster") {
      draft.groups.filter(g => g.pilotIds.length).forEach(g => lit.add("roster>group-" + g.id));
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
      html += curve(centre(out), centre(port), `class="ng-wire ng-w-${kindOf(from)}${lit.has(from + ">" + to) ? " lit" : ""}" data-wire="${from}>${to}"`);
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
        <div class="ng-acts">${button("prepare", "Prepare heat", prepareBlocked(s) ? " disabled" : "")}<button type="button" data-pick="group-${gid}">Follow group</button></div>
        ${why ? `<p class="ng-hint">${why}</p>` : ""}
        <p class="ng-hint">Preparing loads this group into the timer slots. Start the race from the Race tab.</p>
        <h4>Results</h4><div class="ng-results">${race ? api.resultsTable(race) : "<p>No recorded result yet.</p>"}</div>`;
    }
    if (selected === "roster") {
      return `<h3>Pilot roster</h3>
        ${field("Add pilots (one per line)", '<textarea rows="4" data-ng-names placeholder="Alex&#10;Jamie&#10;Sam"></textarea>')}
        <div class="ng-acts">${button("add-pilots", "Add pilots")}${button("import", "Import…")}</div>
        ${field("Pilots per group", `<input type="number" min="1" max="${SLOTS}" data-ng-field="size" value="${esc(draft.groupSize)}">`)}
        <div class="ng-acts">${button("build-groups", draft.groups.length ? "Re-form groups" : "Form groups")}</div>
        <h4>Pilots</h4>${draft.pilots.map(p => `<details><summary>${esc(p.name)} <small>${esc(api.channelName?.(p.freq) || "")}</small></summary>
          ${field("Name", `<input data-ng-field="pilot-name" data-id="${p.id}" maxlength="20" value="${esc(p.name)}">`)}
          ${field("Channel", `<select data-ng-field="pilot-channel" data-id="${p.id}">${api.channelOptions(p.freq)}</select>`)}
          ${button("remove-pilot", "Remove pilot", ` data-id="${p.id}"`)}</details>`).join("") || "<p>No pilots yet.</p>"}`;
    }
    if (kind === "group" && group(id)) {
      const g = group(id);
      return `<h3>Group</h3>${field("Name", `<input data-ng-field="name" maxlength="40" value="${esc(g.name)}">`)}
        ${field("Race format", `<select data-ng-field="format">${draft.formats.map(f => `<option value="${f.id}"${f.id === g.formatId ? " selected" : ""}>${esc(f.name)}</option>`).join("")}</select>`)}
        <h4>Seats</h4>${g.pilotIds.map((pid, i) => `<div class="ng-seat"><span>${i + 1} · ${esc(pilot(pid)?.name || "?")}</span>
          <select data-ng-field="seat" data-id="${pid}" aria-label="Channel for ${esc(pilot(pid)?.name)}">${api.channelOptions(g.overrides?.[pid] || pilot(pid)?.freq || 0)}</select>
          <button type="button" data-unseat="${pid}" aria-label="Remove ${esc(pilot(pid)?.name)} from ${esc(g.name)}">×</button></div>`).join("") || "<p>No pilots.</p>"}
        ${g.pilotIds.length < SLOTS ? field("Add pilot", `<select data-ng-field="member"><option value="">Choose pilot</option>${draft.pilots.filter(p => !g.pilotIds.includes(p.id)).map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join("")}</select>`) : ""}
        <div class="ng-acts">${button("remove-node", "Delete group", api.hasRaces?.(g.id) ? " disabled" : "")}</div>`;
    }
    if (kind === "format" && format(id)) {
      const f = format(id);
      return `<h3>Race format</h3>${field("Name", `<input data-ng-field="name" maxlength="30" value="${esc(f.name)}">`)}
        ${field("Lap limit", `<input type="number" min="0" max="999" data-ng-field="maxLaps" value="${esc(f.maxLaps)}">`)}
        ${field("Time limit (s, 0 = none)", `<input type="number" min="0" max="3600" step="30" data-ng-field="timeLimitS" value="${esc(f.timeLimitS || 0)}">`)}
        ${field("Minimum lap (s)", `<input type="number" min="0" max="60" data-ng-field="minLapS" value="${esc(f.minLapS ?? 3)}">`)}
        <div class="ng-acts">${button("remove-node", "Delete format", draft.groups.some(g => g.formatId === f.id) || draft.formats.length < 2 ? " disabled" : "")}</div>`;
    }
    if (kind === "block" && block(id)) {
      const b = block(id);
      return `<h3>Schedule block</h3>
        ${field("Run groups", `<select data-ng-field="kind"><option value="rotate"${b.kind !== "each" ? " selected" : ""}>Rotation: A → B → A → B</option><option value="each"${b.kind === "each" ? " selected" : ""}>Repeat: A → A → B → B</option></select>`)}
        ${field("Rounds", `<input type="number" min="1" max="50" data-ng-field="times" value="${esc(b.times)}">`)}
        <h4>Input order</h4>${b.groupIds.map((gid, i) => `<div class="ng-seat"><button type="button" data-pick="group-${gid}">${i + 1} · ${esc(group(gid)?.name || "Missing group")}</button>
          <button type="button" data-move="${i}" data-by="-1" aria-label="Move input ${i + 1} up"${i ? "" : " disabled"}>↑</button>
          <button type="button" data-unwire="${i}" aria-label="Disconnect input ${i + 1}">×</button></div>`).join("") || "<p>No inputs.</p>"}
        ${field("Connect group", `<select data-ng-field="connect"><option value="">Choose group</option>${draft.groups.filter(g => !b.groupIds.includes(g.id)).map(g => `<option value="${g.id}">${esc(g.name)}</option>`).join("")}</select>`)}
        <div class="ng-acts">${button("remove-node", "Delete block")}</div>`;
    }
    return `<h3>Heat schedule</h3>${field("Event name", `<input data-ng-field="event-name" maxlength="40" value="${esc(draft.name)}">`)}
      <p>${heats().length} heats from ${draft.schedule.blocks.length} block${draft.schedule.blocks.length === 1 ? "" : "s"}.</p>
      <h4>Block order</h4>${draft.schedule.blocks.map((b, i) => `<div class="ng-seat"><button type="button" data-pick="block-${b.id}">${i + 1} · ${esc(blockLabel(b))}</button>
        <button type="button" data-move-block="${i}" aria-label="Move block ${i + 1} earlier"${i ? "" : " disabled"}>↑</button></div>`).join("") || "<p>Add a rotation from the library.</p>"}`;
  }

  // ---- refresh ------------------------------------------------------------------------------

  function refresh() {
    if (!group(idOf(selected)) && kindOf(selected) === "group") selected = "schedule";
    if (!block(idOf(selected)) && kindOf(selected) === "block") selected = "schedule";
    if (!format(idOf(selected)) && kindOf(selected) === "format") selected = "schedule";
    shell.classList.toggle("ng-library-open", libraryOpen);
    shell.classList.toggle("ng-inspector-open", inspectorOpen);
    shell.classList.toggle("ng-readonly", !canEdit());
    find('[data-ng-act="library"]').setAttribute("aria-expanded", String(libraryOpen));
    find('[data-ng-act="inspector"]').setAttribute("aria-expanded", String(inspectorOpen));
    const check = problems();
    graph(check.marks);
    const focused = document.activeElement && inspector.contains(document.activeElement) ? document.activeElement.dataset.ngField : null;
    inspector.innerHTML = settings();
    if (!canEdit()) inspector.querySelectorAll("input, textarea, select, button:not([data-pick]):not([data-ng-act=prepare])").forEach(el => { el.disabled = true; });
    if (focused) inspector.querySelector(`[data-ng-field="${focused}"]`)?.focus();
    const seq = heats(), s = focusStep();
    find(".ng-name").textContent = draft.name || "Event";
    find(".ng-count").textContent = `${seq.length} heat${seq.length === 1 ? "" : "s"}`;
    find(".ng-preview").innerHTML = seq.slice(0, MAX_HEATS).map((gid, i) =>
      `<button type="button" class="ng-chip ng-${heatState(i)}" data-ng-heat="${i}" aria-pressed="${selected === "heat" && s === i}" title="Heat ${i + 1}: ${esc(group(gid)?.name)} · ${STATE[heatState(i)]}"><small>${i + 1}</small>${esc(group(gid)?.name)}</button>`
    ).join('<span class="ng-arrow" aria-hidden="true">→</span>') || "<p>No heats yet. Wire groups into a block and the block into the schedule.</p>";
    const badge = find(".ng-badge");
    badge.textContent = stale() ? "Out of date" : api.running ? "Race running" : api.locked ? "Read only" : dirty() ? "Draft" : "Saved";
    badge.className = "ng-badge ng-" + (stale() ? "stale" : api.running || api.locked ? "locked" : dirty() ? "draft" : "saved");
    find(".ng-status").textContent = stale()
      ? `The event on the gate changed${dirty() ? " while you had a draft" : ""}. Reload to discard this draft and see the current plan.`
      : message || api.running || api.locked || (check.errors.length ? "Fix before Apply: " + check.errors[0] : check.warnings[0] ? "Note: " + check.warnings[0] : dirty() ? "Draft changes. Apply to save them to the gate." : "Saved on the gate.");
    find(".ng-status").classList.toggle("ng-error", !stale() && !message && check.errors.length > 0);
    find('[data-ng-act="apply"]').disabled = !canEdit() || !dirty() || check.errors.length > 0;
    find('[data-ng-act="reload"]').disabled = pending;
    find('[data-ng-act="arrange"]').disabled = !canEdit();
    for (const el of find(".ng-library").querySelectorAll("button")) el.disabled = !/^pick-/.test(el.dataset.ngAct) && !canEdit();
    keep();
  }

  // ---- view transform -----------------------------------------------------------------------

  function transform() { world.style.transform = `translate(${pan.x}px,${pan.y}px) scale(${scale})`; }
  function toWorld(x, y) { const r = view.getBoundingClientRect(); return { x: (x - r.left - pan.x) / scale, y: (y - r.top - pan.y) / scale }; }
  function fit() {
    const cards = [...nodes.children];
    if (!view.clientWidth || !view.clientHeight || !cards.length) return;
    const minX = Math.min(...cards.map(c => c.offsetLeft)), minY = Math.min(...cards.map(c => c.offsetTop));
    const w = Math.max(...cards.map(c => c.offsetLeft + c.offsetWidth)) - minX, h = Math.max(...cards.map(c => c.offsetTop + c.offsetHeight)) - minY;
    scale = Math.max(0.2, Math.min(1.1, (view.clientWidth - 40) / w, (view.clientHeight - 40) / h));
    pan = { x: (view.clientWidth - w * scale) / 2 - minX * scale, y: (view.clientHeight - h * scale) / 2 - minY * scale };
    transform(); draw();
    fitted = true;
  }
  function zoom(factor, x, y) {
    const p = toWorld(x, y), next = Math.min(2.5, Math.max(0.2, scale * factor));
    pan.x += p.x * (scale - next); pan.y += p.y * (scale - next); scale = next;
    transform();
  }
  function sizeToTab() {
    const top = root.getBoundingClientRect().top;
    root.style.height = Math.max(420, window.innerHeight - Math.max(0, top) - 8) + "px";
  }

  // ---- editing ------------------------------------------------------------------------------

  function pick(key) {
    selected = key;
    inspectorOpen = true;
    if (narrow()) libraryOpen = false;
    refresh();
  }
  function edit(fn) {
    if (!canEdit()) return false;
    message = "";
    fn();
    return true;
  }

  // Connect an output to an input. Group → block inputs are ordered: dropping
  // a group already in the block on another input swaps the two, which is
  // how swapping wires changes race order.
  function connect(from, to, index) {
    const f = kindOf(from), t = kindOf(to);
    if (f === "group" && t === "block") {
      const ids = block(idOf(to)).groupIds, gid = idOf(from), old = ids.indexOf(gid);
      if (index >= ids.length) { if (old >= 0) ids.splice(old, 1); ids.push(gid); }
      else if (old >= 0) [ids[old], ids[index]] = [ids[index], ids[old]];
      else ids[index] = gid;
    } else if (f === "format" && t === "group" && index === 1) {
      group(idOf(to)).formatId = idOf(from);
    } else if (f === "block" && to === "schedule") {
      const list = draft.schedule.blocks, old = list.findIndex(b => b.id === idOf(from));
      const target = Math.min(index, list.length - 1);
      [list[old], list[target]] = [list[target], list[old]];
    } else if (f === "roster" && t === "group" && index === 0) {
      pick(to); message = "Choose pilots for this group in the inspector."; return true;
    } else if (f === "schedule" && to === "heat") {
      return true;
    } else {
      message = "Those ports don't fit together. Outputs go into inputs of the next stage.";
      return false;
    }
    message = ""; selected = to;
    return true;
  }
  // Dropping a dragged wire end on empty canvas disconnects it.
  function disconnect(to, index) {
    if (kindOf(to) === "block") { block(idOf(to)).groupIds.splice(index, 1); selected = to; return true; }
    message = kindOf(to) === "group" ? "A group always needs a format; connect a different one instead." : "This input can't be left empty.";
    return false;
  }

  function addNode(kind) {
    const id = draft.nextId++;
    if (kind === "group") draft.groups.push({ id, name: "Group " + String.fromCharCode(65 + draft.groups.length % 26), pilotIds: [], formatId: draft.formats[0]?.id, overrides: {} });
    else if (kind === "format") draft.formats.push({ ...(draft.formats[0] || { win: "first_to", countdown: 1, minLapS: 3, timeLimitS: 0 }), id, name: "New format", maxLaps: 3 });
    else draft.schedule.blocks.push({ id, kind, times: 3, groupIds: [] });
    const key = (kind === "rotate" || kind === "each" ? "block" : kind) + "-" + id;
    // New nodes go to the foot of their column so they never cover existing work.
    const x = COL[kindOf(key)], below = [...nodes.children].filter(c => Math.abs(c.offsetLeft - x) < 130);
    (draft.graphLayout ||= {})[key] = { x, y: below.length ? Math.max(...below.map(c => c.offsetTop + c.offsetHeight)) + 24 : 0 };
    return key;
  }
  function removeNode(key) {
    const id = idOf(key), kind = kindOf(key);
    if (kind === "block") draft.schedule.blocks = draft.schedule.blocks.filter(b => b.id !== id);
    if (kind === "group") {
      if (api.hasRaces?.(id)) { message = "This group has recorded races and stays in the event."; return; }
      draft.groups = draft.groups.filter(g => g.id !== id);
      draft.schedule.blocks.forEach(b => { b.groupIds = b.groupIds.filter(g => g !== id); });
    }
    if (kind === "format") draft.formats = draft.formats.filter(f => f.id !== id);
    if (draft.graphLayout) delete draft.graphLayout[key];
    selected = "schedule";
  }

  // ---- pointer and touch --------------------------------------------------------------------

  function portAt(x, y) {
    const el = document.elementFromPoint(x, y);
    if (!el || !nodes.contains(el)) return null;
    return el.closest(".ng-port") || el.closest(".ng-row")?.querySelector(".ng-in") || null;
  }
  function onDown(e) {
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
      // From an output: a new wire. From a connected input: pick that wire up
      // by its end. From an empty input: draw a wire back to an output.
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
    else if (g.type === "move" && canEdit()) { g.card.style.left = Math.round(g.left + dx / scale) + "px"; g.card.style.top = Math.round(g.top + dy / scale) + "px"; draw(); }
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
      // A tap follows a connection: tapping a connected input selects its source.
      if (g.port) pick(g.port.dataset.from || g.card?.dataset.ngNode);
      else if (g.card) pick(g.card.dataset.ngNode);
      else {
        const wire = e.target.closest?.("[data-wire]");
        if (wire) pick(wire.dataset.wire.split(">")[1]);
      }
      return;
    }
    if (g.type === "move" && canEdit()) {
      (draft.graphLayout ||= {})[g.card.dataset.ngNode] = { x: g.card.offsetLeft, y: g.card.offsetTop };
    } else if (g.type === "wire" && canEdit()) {
      const dest = portAt(e.clientX, e.clientY);
      const input = dest?.dataset.ngIn ? dest : null;
      if (g.detach) {
        // Picked up the end of an existing wire.
        const from = g.source, to = g.detach.dataset.ngIn, i = +g.detach.dataset.index;
        if (!input) disconnect(to, i);
        else if (input === g.detach) { /* dropped back where it was */ }
        else if (input.dataset.ngIn === to) connect(from, to, +input.dataset.index);
        else if (connect(from, input.dataset.ngIn, +input.dataset.index) && kindOf(to) === "block" && kindOf(input.dataset.ngIn) === "block") {
          const ids = block(idOf(to)).groupIds, at = ids.indexOf(idOf(from));
          if (at >= 0) ids.splice(at, 1);
        }
      } else if (input && g.port.dataset.ngOut) {
        if (input.dataset.ngIn === g.port.dataset.ngOut) message = "A node can't feed itself.";
        else
        connect(g.source, input.dataset.ngIn, +input.dataset.index);
      } else if (dest?.dataset.ngOut && g.port.dataset.ngIn) {
        connect(dest.dataset.ngOut, g.port.dataset.ngIn, +g.port.dataset.index);
      }
    }
    refresh();
  }

  // ---- commands -----------------------------------------------------------------------------

  async function command(action, el) {
    if (action === "library") { libraryOpen = !libraryOpen; if (libraryOpen && narrow()) inspectorOpen = false; refresh(); return; }
    if (action === "inspector") { inspectorOpen = !inspectorOpen; if (inspectorOpen && narrow()) libraryOpen = false; refresh(); return; }
    if (action === "fit") { fit(); return; }
    if (action === "in" || action === "out") { const r = view.getBoundingClientRect(); zoom(action === "in" ? 1.25 : 0.8, r.left + r.width / 2, r.top + r.height / 2); draw(); return; }
    if (action === "pick-schedule") { pick("schedule"); return; }
    if (action === "pick-heat" || action === "results") { step = action === "pick-heat" ? null : focusStep(); inspectorOpen = true; pick("heat"); if (action === "results") inspector.querySelector(".ng-results")?.scrollIntoView({ block: "nearest" }); return; }
    if (action === "reload" || action === "apply" || action === "prepare") {
      if (pending) return;
      if (action === "apply" && (!canEdit() || !dirty() || problems().errors.length)) return;
      if (action === "prepare" && prepareBlocked(focusStep())) return;
      if (action === "reload" && dirty() && !stale() && !confirm("Discard the Node Editor draft and reload the event from the gate?")) return;
      const s = focusStep();
      pending = true; message = action === "apply" ? "Applying…" : action === "prepare" ? "Preparing heat…" : "Reloading…"; refresh();
      try {
        const error = action === "apply" ? await api.apply(clone(draft), version) : action === "prepare" ? await api.prepare(s, version) : await api.reload();
        if (error) throw new Error(error);
        reset(null);
        if (action === "prepare") { step = s; selected = "heat"; }
        message = action === "apply" ? "Plan applied to the gate." : action === "prepare" ? `Heat ${s + 1} prepared. Start it from the Race tab.` : "Event reloaded from the gate.";
      } catch (error) { message = error.message; }
      pending = false;
      refresh();
      return;
    }
    let ok = true;
    if (action === "add-pilots-node") { pick("roster"); inspectorOpen = true; refresh(); find("[data-ng-names]")?.focus(); return; }
    if (action === "import") {
      if (!canEdit()) return;
      try { await api.importPilots(draft); message = ""; } catch (error) { message = "Couldn't read that file: " + error.message; }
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
      } else if (action === "add-group") selected = addNode("group");
      else if (action === "add-format") selected = addNode("format");
      else if (action === "add-rotate" || action === "add-each") selected = addNode(action.slice(4));
      else if (action === "remove-node") removeNode(selected);
      else if (action === "remove-pilot") {
        const pid = Number(el?.dataset.id);
        if (!pid) return;
        if (draft.races.some(r => r.results?.some(x => x.pilotId === pid))) { message = "This pilot has recorded results and stays in the event."; return; }
        draft.pilots = draft.pilots.filter(p => p.id !== pid);
        draft.groups.forEach(g => { g.pilotIds = g.pilotIds.filter(id => id !== pid); delete g.overrides?.[pid]; });
      } else if (action === "arrange") {
        draft.graphLayout = {};
        requestAnimationFrame(fit);
      }
    });
    if (ok !== false) { if (narrow() && /^add-(group|format|rotate|each)$/.test(action)) libraryOpen = false; refresh(); }
  }

  // ---- DOM events ---------------------------------------------------------------------------

  root.addEventListener("click", e => {
    const el = e.target.closest("button");
    if (!el || el.disabled) return;
    if (el.closest(".ng-nodes")) {
      // Buttons inside a node run their action. Ports and titles take part in
      // pointer gestures, so only their keyboard activation (detail 0) lands here.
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
      const b = block(idOf(selected)), g = group(idOf(selected));
      if (el.dataset.unwire !== undefined && b) b.groupIds.splice(+el.dataset.unwire, 1);
      else if (el.dataset.move !== undefined && b) { const i = +el.dataset.move; [b.groupIds[i - 1], b.groupIds[i]] = [b.groupIds[i], b.groupIds[i - 1]]; }
      else if (el.dataset.moveBlock !== undefined) { const l = draft.schedule.blocks, i = +el.dataset.moveBlock; [l[i - 1], l[i]] = [l[i], l[i - 1]]; }
      else if (el.dataset.unseat !== undefined && g) { const pid = +el.dataset.unseat; g.pilotIds = g.pilotIds.filter(id => id !== pid); delete g.overrides?.[pid]; }
    });
    if (done) refresh();
  });
  root.addEventListener("change", e => {
    const el = e.target, k = el.dataset.ngField;
    if (!k) return;
    const ok = edit(() => {
      const id = idOf(selected), value = el.value, num = Number(value), g = group(id), f = format(id), b = block(id);
      const int = (lo, hi) => Math.min(hi, Math.max(lo, Math.round(num) || 0));
      if (k === "size") draft.groupSize = int(1, SLOTS);
      else if (k === "event-name") draft.name = value.trim().slice(0, 40);
      else if (k === "name" && value.trim()) (kindOf(selected) === "format" ? f : g).name = value.trim().slice(0, 40);
      else if (k === "pilot-name" && value.trim()) pilot(+el.dataset.id).name = value.trim().slice(0, 20);
      else if (k === "pilot-channel") pilot(+el.dataset.id).freq = num;
      else if (k === "seat" && g) { const pid = +el.dataset.id; g.overrides ||= {}; if (num === pilot(pid)?.freq) delete g.overrides[pid]; else g.overrides[pid] = num; }
      else if (k === "member" && g && num && !g.pilotIds.includes(num) && g.pilotIds.length < SLOTS) g.pilotIds.push(num);
      else if (k === "format" && g) g.formatId = num;
      else if (k === "maxLaps" && f) f.maxLaps = int(0, 999);
      else if (k === "timeLimitS" && f) f.timeLimitS = int(0, 3600);
      else if (k === "minLapS" && f) f.minLapS = int(0, 60);
      else if (k === "times" && b) b.times = int(1, 50);
      else if (k === "kind" && b) b.kind = value === "each" ? "each" : "rotate";
      else if (k === "connect" && b && num) connect("group-" + num, selected, b.groupIds.length);
    });
    if (ok) refresh();
  });
  root.addEventListener("keydown", e => {
    if (e.target.closest("input, textarea, select")) return;
    if (e.key === "f" || e.key === "F") { fit(); e.preventDefault(); }
    else if ((e.key === "Delete" || e.key === "Backspace") && /^(group|format|block)-/.test(selected) && canEdit()) { removeNode(selected); refresh(); e.preventDefault(); }
    else if (e.key === "+" || e.key === "=") void command("in");
    else if (e.key === "-") void command("out");
  });
  view.addEventListener("pointerdown", onDown);
  view.addEventListener("pointermove", onMove);
  view.addEventListener("pointerup", onUp);
  view.addEventListener("pointercancel", onUp);
  view.addEventListener("wheel", e => { e.preventDefault(); zoom(Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)), e.clientX, e.clientY); draw(); }, { passive: false });
  const observer = new ResizeObserver(() => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => { sizeToTab(); if (!fitted) fit(); else draw(); });
  });
  observer.observe(view);
  window.addEventListener("resize", sizeToTab);
  sizeToTab();
  refresh();
  transform();

  return {
    update(next) {
      api = next;
      // A clean draft follows the gate. A dirty one stays put and is shown as
      // out of date so the director decides when to discard it.
      if (!pending && version !== api.version) message = "";
      if (!pending && !dirty() && version !== api.version) reset(null);
      refresh();
    },
    destroy() {
      keep();
      observer.disconnect();
      window.removeEventListener("resize", sizeToTab);
      cancelAnimationFrame(frame);
      root.replaceChildren();
    },
    // For tests and diagnostics.
    state: () => ({ draft: clone(draft), version, dirty: dirty(), stale: stale(), selected, scale }),
  };
}
