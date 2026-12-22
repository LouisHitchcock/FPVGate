// Presentation preferences belong to this browser. Race workflow lives in the
// shared Event document; changing a view must never change race progression.
const EventDirectorUI = (() => {
  const KEY = "fpvgate.eventDirector.ui.v1";
  const LAYOUTS = ["dashboard", "focused", "full-page"];
  const PRESETS = {
    guided: { layout: "dashboard", checklist: true, standings: true, tips: true, setupAll: false },
    club: { layout: "dashboard", checklist: false, standings: true, tips: false, setupAll: false },
  };
  const EXTRAS = {
    checklist: ["Timing checklist", "Tick off each pilot's detection before preparing a race."],
    standings: ["Standings on the Run page", "A short leaderboard under the current race."],
    tips: ["Tips and explanations", "Short notes that explain each step and what happens next."],
    setupAll: ["Pilots & setup on one page", "Show every setup section on one scrolling page instead of one at a time."],
  };
  let prefs = { preset: "guided", ...PRESETS.guided, details: false };
  try {
    const saved = JSON.parse(localStorage.getItem(KEY));
    if (saved && typeof saved === "object") {
      // Version 1 had a Custom preset, an Auto layout and eight toggles. Keep
      // what each director chose where it still has a meaning.
      if (["guided", "club", "node"].includes(saved.preset)) prefs = { ...prefs, preset: saved.preset, ...PRESETS[saved.preset] };
      else if (saved.preset === "custom") prefs = { ...prefs, preset: saved.wizard === false ? "club" : "guided" };
      if (LAYOUTS.includes(saved.layout)) prefs.layout = saved.layout;
      for (const key of Object.keys(EXTRAS)) if (typeof saved[key] === "boolean") prefs[key] = saved[key];
      if (typeof saved.tips !== "boolean" && typeof saved.prompts === "boolean") prefs.tips = saved.prompts;
      if (typeof saved.details === "boolean") prefs.details = saved.details;
      else if (typeof saved.statistics === "boolean") prefs.details = saved.statistics;
    }
  } catch (_) { /* Storage may be unavailable; keep usable defaults. */ }

  let current = null, view = "run", selectedStep = null, presentedActive = "";
  let section = null, resultsTab = "standings", resultsGroup = "", leaderSort = "best", resultsPilot = null, nodeView = "plan";
  let rounds = 3, orderKind = "rotate", rerun = null, buildOpen = true;
  const picked = new Set();
  let templates = null, templatesLoading = null, templatesError = "", saved = null, savedError = "", savedLoading = false;
  const savedPlans = new Map();
  const checks = new Set();
  const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  // An explicit class in attrs replaces the default button class.
  const button = (action, label, attrs = "") => `<button type="button"${/\bclass="/.test(attrs) ? "" : ' class="c5p-btn"'} data-ui-act="${action}" ${attrs}>${label}</button>`;
  const primary = (action, label, attrs = "") => `<button type="button" class="c5p-btn ev-primary" data-ui-act="${action}" ${attrs}>${label}</button>`;
  const hint = text => prefs.tips ? `<p class="c5p-hint">${text}</p>` : "";
  // "Heat 1 is" or "Heats 1-3 are": the start of every note about heats that can no longer move.
  const fixedHeats = n => n === 1 ? "Heat 1 is" : `Heats 1-${n} are`;
  const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

  function persist() {
    try { localStorage.setItem(KEY, JSON.stringify(prefs)); } catch (_) {}
    syncSettings();
    if (typeof RaceEvent !== "undefined") RaceEvent.show();
  }

  // ---- settings: experience, race-day screen and extras -----------------------------------

  const svg = body => `<svg class="ev-mode-svg" viewBox="0 0 120 56" aria-hidden="true">${body}</svg>`;
  const bar = (x, y, w, h, o, accent) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${Math.min(3, h / 2)}" fill="${accent ? "var(--cfg-accent)" : "currentColor"}" opacity="${o}"/>`;
  const MODE_CARDS = [
    { id: "guided", title: "Guided", desc: "Step-by-step setup with tips and a timing checklist before each race. Good for new race directors.",
      svg: svg(`${bar(8, 8, 104, 11, .14)}<circle cx="16" cy="13.5" r="3" fill="var(--cfg-accent)"/>${bar(24, 11.5, 46, 4, .55)}${bar(8, 23, 104, 11, .14)}<circle cx="16" cy="28.5" r="3" fill="var(--cfg-accent)"/>${bar(24, 26.5, 60, 4, .45)}${bar(8, 38, 104, 11, .09)}<circle cx="16" cy="43.5" r="3" fill="currentColor" opacity=".3"/>${bar(24, 41.5, 38, 4, .3)}`) },
    { id: "club", title: "Club", desc: "The same pages without the hand-holding, for regular club nights.",
      svg: svg(`${bar(8, 8, 54, 40, .12)}${bar(13, 14, 44, 6, .75, true)}${bar(13, 24, 38, 5, .32)}${bar(13, 32, 42, 5, .22)}${bar(13, 40, 30, 4, .18)}${bar(68, 8, 44, 40, .12)}${bar(74, 14, 22, 4, .45)}${bar(74, 23, 32, 5, .28)}${bar(74, 31, 26, 5, .24)}${bar(74, 39, 20, 4, .18)}`) },
    { id: "node", title: "Node Editor", desc: "Visual workspace for qualifiers, brackets and finals. Wire groups into stages.",
      svg: svg(`<path d="M36 17 C50 17, 50 28, 62 28 M36 39 C50 39, 50 28, 62 28 M84 28 L94 28" fill="none" stroke="var(--cfg-accent)" stroke-width="1.8" opacity="0.85"/>${bar(8, 10, 28, 14, .18)}${bar(13, 15, 18, 4, .5)}${bar(8, 32, 28, 14, .18)}${bar(13, 37, 18, 4, .5)}${bar(62, 21, 22, 14, .32, true)}${bar(66, 26, 14, 4, 1, true)}${bar(94, 21, 18, 14, .22)}${bar(98, 26, 10, 4, .55)}`) },
  ];
  const LAYOUT_CARDS = [
    { id: "dashboard", title: "Dashboard", desc: "Schedule down the side, the current race beside it.",
      svg: svg(`${bar(8, 8, 30, 40, .12)}${bar(12, 13, 22, 5, .4)}${bar(12, 21, 22, 5, .75, true)}${bar(12, 29, 22, 5, .3)}${bar(12, 37, 22, 5, .22)}${bar(44, 8, 68, 40, .12)}${bar(50, 14, 34, 6, .55)}${bar(50, 25, 26, 9, .3, true)}${bar(80, 25, 26, 9, .3, true)}${bar(50, 38, 22, 5, .25)}`) },
    { id: "focused", title: "One race at a time", desc: "The current race fills the screen. Heats sit in a strip below.",
      svg: svg(`${bar(8, 6, 104, 32, .12)}${bar(14, 11, 40, 6, .55)}${bar(14, 21, 28, 11, .3, true)}${bar(46, 21, 28, 11, .3, true)}${bar(78, 21, 28, 11, .3, true)}${[0, 1, 2, 3, 4].map(i => bar(8 + i * 21.2, 42, 18, 8, i === 1 ? .75 : .2, i === 1)).join("")}`) },
    { id: "full-page", title: "Classic", desc: "Every editor on one page, as in earlier versions.",
      svg: svg(`${bar(8, 8, 104, 6, .3)}${bar(8, 18, 68, 30, .12)}${[0, 1, 2, 3].map(i => bar(12, 22 + i * 6.5, 60, 4, .3)).join("")}${bar(80, 18, 32, 30, .12)}${[0, 1, 2, 3].map(i => bar(84, 22 + i * 6.5, 24, 4, .25)).join("")}`) },
  ];

  const presetName = id => ({ guided: "Guided", club: "Club", node: "Node Editor" }[id] || id);
  const differs = () => PRESETS[prefs.preset] && Object.entries(PRESETS[prefs.preset]).some(([k, v]) => prefs[k] !== v);

  function cards(list, active, act) {
    return list.map(m => {
      const on = active === m.id;
      return `<button type="button" class="ev-mode-card${on ? " is-active" : ""}" data-ui-act="${act}" data-value="${m.id}" role="radio" aria-checked="${on}">
        <div class="ev-mode-preview">${m.svg}</div>
        <div class="ev-mode-head"><strong>${m.title}</strong>${on ? '<span class="ev-mode-pill">Active</span>' : ""}</div>
        <small>${m.desc}</small></button>`;
    }).join("");
  }

  function syncSettings() {
    const host = document.getElementById("eventDirectorPreferences");
    if (!host) return;
    const option = (value, text, sel) => `<option value="${value}"${sel === value ? " selected" : ""}>${text}</option>`;
    host.innerHTML = `<p class="cfg-section-lead">These choices only change how the Event tab looks in this browser. Every style edits the same event, so you can switch at any time.</p>
      <select class="ev-pref-sr" data-ev-pref="preset" aria-label="Event director experience">${["guided", "club", "node"].map(p => option(p, presetName(p), prefs.preset)).join("")}</select>
      <h4 class="ev-pref-h">Style</h4>
      <div class="ev-mode-cards" role="radiogroup" aria-label="Event director style">${cards(MODE_CARDS, prefs.preset, "set-preset")}</div>
      ${prefs.preset === "node" ? "" : `
      <h4 class="ev-pref-h">Race-day screen</h4>
      <select class="ev-pref-sr" data-ev-pref="layout" aria-label="Race-day screen">${LAYOUT_CARDS.map(l => option(l.id, l.title, prefs.layout)).join("")}</select>
      <div class="ev-mode-cards" role="radiogroup" aria-label="Race-day screen">${cards(LAYOUT_CARDS, prefs.layout, "set-layout")}</div>
      <h4 class="ev-pref-h">Extras</h4>
      <div class="ev-extras">${Object.entries(EXTRAS).map(([key, [title, desc]]) => `<label class="ev-extra">
        <span><strong>${title}</strong><small>${desc}</small></span>
        <input type="checkbox" data-ev-pref="${key}"${prefs[key] ? " checked" : ""}></label>`).join("")}</div>
      <div class="ev-pref-foot">${differs() ? `<span>Changed from the ${presetName(prefs.preset)} defaults</span>${button("reset-preferences", "Reset to defaults")}` : ""}</div>`}
      <p class="c5p-hint" role="status" id="eventPreferenceStatus"></p>`;
  }

  function setPreset(value) {
    if (PRESETS[value]) prefs = { ...prefs, preset: value, ...PRESETS[value] };
    else if (value === "node") prefs.preset = "node";
  }

  function changePreference(t) {
    const key = t.dataset.evPref;
    if (!key) return false;
    if (key === "preset") setPreset(t.value);
    else if (key === "layout") {
      const value = t.value === "auto" ? "dashboard" : t.value;
      if (!LAYOUTS.includes(value)) return true;
      prefs.layout = value;
    } else if (key in EXTRAS) prefs[key] = t.checked;
    else return false;
    persist();
    return true;
  }

  // ---- shared helpers ------------------------------------------------------------------------

  // "Round 2 · Group B": the round is how many times the group has raced by then.
  function labelIn(seq, step) {
    const gid = seq[step], group = current.doc.groups.find(g => g.id === gid);
    if (!group) return "Event complete";
    return `Round ${seq.slice(0, step + 1).filter(id => id === gid).length} · ${group.name}`;
  }
  const label = step => labelIn(current.sequence(), step);
  const groupOf = id => current.doc.groups.find(g => g.id === id);
  const pilotOf = id => current.doc.pilots.find(p => p.id === id);
  const skipped = step => !!current.doc.schedule.skipped?.includes(step);

  function checkKey(group, p) {
    return JSON.stringify([current.doc.name, group.id, p.id, current.frequency(group, p.id), p.enter, p.exit]);
  }

  function warnings(group) {
    if (!group) return [];
    const messages = [], used = new Map();
    const format = current.format(group);
    if (!(format.maxLaps > 0 || format.timeLimitS > 0)) messages.push("Set a lap target or heat duration under Pilots & setup → Race rules.");
    if (!group.pilotIds.length) messages.push("This group has no pilots. Add pilots under Pilots & setup.");
    if (group.pilotIds.length > 8) messages.push("This group has more than eight pilots. Move pilots to another group.");
    for (const id of group.pilotIds) {
      const p = pilotOf(id);
      if (!p) { messages.push("A pilot in this group was removed. Update the group before racing."); continue; }
      const f = current.frequency(group, id);
      if (!p.name.trim()) messages.push("A pilot needs a name under Pilots & setup.");
      if (!(f >= 5180 && f <= 5917)) messages.push(`${p.name || "Pilot"} needs a supported channel.`);
      if (used.has(f)) messages.push(`${used.get(f)} and ${p.name || "Pilot"} share ${current.channel(f)}. Change a channel under Pilots & setup.`);
      used.set(f, p.name || "Pilot");
    }
    return messages;
  }

  function formatChips(format) {
    const chips = [format.name, current.winLabel(format.win)], named = String(format.name || "").toLowerCase();
    // Formats are often named after their limit ("3 laps"); do not repeat it.
    if (format.maxLaps > 0 && !named.includes(`${format.maxLaps} lap`)) chips.push(plural(format.maxLaps, "lap"));
    if (format.timeLimitS > 0) chips.push(`${format.timeLimitS}s limit`);
    return `<div class="ev-chips">${chips.map(text => `<span>${esc(text)}</span>`).join("")}</div>`;
  }

  // State of heat `step` in the schedule, for its badge.
  function heatState(step) {
    const d = current.doc, live = d.active?.step === step;
    if (live) return current.running ? ["live", "Racing"] : ["live", "Currently loaded"];
    if (current.raceOfStep(step)) return ["done", "✓"];
    if (skipped(step)) return ["skipped", "Skipped"];
    if (step === d.schedule.pos) return ["next", "Next"];
    return ["upcoming", ""];
  }

  function winnerOf(race) {
    const top = race && current.raceStandings(race)[0];
    return top ? current.pilotName(top.pilotId) : "";
  }

  // ---- run event ------------------------------------------------------------------------------

  function renderReview() {
    const race = current.doc.races.find(r => r.id === current.doc.schedule.reviewRaceId);
    if (!race) return "";
    return `<section class="ev-director-card ev-review" aria-label="Results awaiting confirmation"><span class="ev-eyebrow">Review results</span>
      <h3>${race.step == null ? "Unscheduled race" : esc(label(race.step))}</h3>
      <p>The race is saved. Check the results before preparing another race.</p>
      <div class="ev-table-scroll">${current.resultsTable(race)}</div>
      <div class="ev-actions">${primary("confirm-results", "Confirm results", current.running ? "disabled" : "")}${button("refresh-review", "Refresh corrected results")}${button("history", "Open Race History / Marshal")}</div>
      <p class="c5p-hint">Make corrections in Race History / Marshal, then refresh here. Confirmation checks the saved race again before continuing.</p></section>`;
  }

  // Inline form for "Re-run from here". The picker is for the finished event,
  // where there is no single heat on screen to start from.
  function renderRerun(picker) {
    const seq = current.sequence();
    if (!rerun || rerun.step >= seq.length) return "";
    const ids = current.rerunGroups(rerun.step, rerun.count), future = seq.concat(ids);
    return `<div class="ev-rerun" role="group" aria-labelledby="evRerunTitle">
      <h4 id="evRerunTitle">Re-run from Heat ${rerun.step + 1}</h4>
      <p>Adds heats to the end of the schedule, starting with ${esc(label(rerun.step))}. Results already recorded are kept and the new heats get new numbers.</p>
      <div class="ev-setup-fields">
        ${picker ? `<label>Start from<select class="c5p-mini" data-ui-rerun-step>${seq.map((_, i) => `<option value="${i}"${i === rerun.step ? " selected" : ""}>Heat ${i + 1} · ${esc(label(i))}</option>`).join("")}</select></label>` : ""}
        <label>Heats to add<input type="number" class="c5p-mini" min="1" max="50" data-ui-rerun-count value="${rerun.count}"></label>
      </div>
      <div class="ev-heat-chips">${ids.map((_, i) => `<span><b>${seq.length + i + 1}</b> ${esc(labelIn(future, seq.length + i))}</span>`).join("")}</div>
      <div class="ev-actions">${primary("rerun-confirm", `Add ${plural(ids.length, "heat")}`)}${button("rerun-cancel", "Cancel")}</div></div>`;
  }

  function openRerun(step) {
    const seq = current.sequence();
    rerun = { step, count: Math.max(1, Math.min(50, seq.length - step)) };
  }

  function renderComplete() {
    const seq = current.sequence(), d = current.doc;
    if (!seq.length) return `<section class="ev-director-card ev-race-card"><span class="ev-state-pill">Not set up</span><h3>Let’s set up your event</h3>
      <p>Add your pilots, pick a preset or choose the race rules, then build the groups.</p>${primary("setup", "Set up event")}</section>`;
    const done = seq.filter((_, i) => current.raceOfStep(i)).length, skips = seq.filter((_, i) => skipped(i) && !current.raceOfStep(i)).length;
    return `<section class="ev-director-card ev-race-card is-done"><span class="ev-state-pill is-done">Schedule complete</span>
      <h3>All ${plural(seq.length, "heat")} are finished</h3>
      <p>${plural(done, "heat")} raced${skips ? `, ${skips} skipped` : ""}. Time left over? Re-run from any heat to add more racing to the end of the schedule.</p>
      <div class="ev-actions">${primary("results", "View results")}${rerun ? "" : button("rerun-open", "Re-run heats…", `data-ui-step="${lastRoundStart(seq)}"${d.schedule.reviewRaceId || current.running ? " disabled" : ""}`)}</div>
      ${renderRerun(true)}</section>`;
  }

  // The first heat of the last round: where "do it all again" usually starts.
  function lastRoundStart(seq) {
    const blocks = current.doc.schedule.blocks, last = blocks[blocks.length - 1];
    const width = last && last.kind === "rotate" ? last.groupIds.filter(id => groupOf(id)).length : 1;
    return Math.max(0, seq.length - Math.max(1, width));
  }

  function renderRaceCard() {
    const d = current.doc, seq = current.sequence();
    const active = d.active?.step;
    const step = selectedStep != null && selectedStep < seq.length ? selectedStep :
      (active != null && !(current.raceOfStep(active) && d.schedule.pos > active) ? active : d.schedule.pos);
    const group = groupOf(seq[step]);
    if (!group) return renderComplete();
    const loaded = active === step && d.active?.groupId === group.id;
    const issues = warnings(group), race = current.raceOfStep(step);
    const [state] = heatState(step);
    const pill = current.running && loaded ? "Racing" : loaded ? "Currently loaded" : race ? "Completed" : skipped(step) ? "Skipped" : step === d.schedule.pos ? "Up next" : "Upcoming";
    const tiles = group.pilotIds.map(id => {
      const p = pilotOf(id);
      if (!p) return "";
      const f = current.frequency(group, id);
      return `<div class="ev-pilot-tile" style="--c:${esc(p.color || "#888")}">
        <span class="ev-pilot-name">${esc(p.name || "Unnamed pilot")}</span>
        <span class="ev-pilot-ch">${esc(current.channel(f))}</span><small>${f ? `${f} MHz` : "No channel"}</small>
        ${prefs.checklist ? `<label class="c5p-check"><input type="checkbox" data-ui-check="${id}" data-ui-group="${group.id}"${checks.has(checkKey(group, p)) ? " checked" : ""}> Timing checked</label>` : ""}</div>`;
    }).join("");
    const blocked = issues.length || current.running || d.schedule.reviewRaceId;
    const main = loaded ? primary("live-race", current.running ? "Open live race" : "Go to Race screen")
      : primary("prepare", race ? "Prepare race again" : "Prepare this race", `data-ui-step="${step}"${blocked ? " disabled" : ""}`);
    const next = groupOf(seq[step + 1]);
    return `<section class="ev-director-card ev-race-card is-${state}">
      <div class="ev-race-top"><span class="ev-state-pill is-${state}">${pill}</span><span>Heat ${step + 1} of ${seq.length}</span></div>
      <h3>${esc(label(step))}</h3>
      ${formatChips(current.format(group))}
      ${hint(race ? "This heat has a result. Preparing it again records a second result for the same heat; Re-run from here adds new heats instead." : "Check the pilots and channels, prepare this race, then start it from the Race screen.")}
      <div class="ev-pilot-tiles">${tiles}</div>
      ${prefs.checklist ? hint("Tick Timing checked after testing each pilot’s detection. Checks are kept in this browser and reset when a channel or threshold changes.") : ""}
      ${issues.map(text => `<p class="ev-director-warning" role="alert">${esc(text)}</p>`).join("")}
      <div class="ev-actions ev-race-actions">${main}
        ${!race && !current.running && !skipped(step) ? button("skip", "Skip race…", `data-ui-step="${step}"${d.schedule.reviewRaceId ? " disabled" : ""}`) : ""}
        ${current.running || rerun?.step === step ? "" : button("rerun-open", "Re-run from here…", `data-ui-step="${step}" title="Add this heat and the ones after it to the end of the schedule"`)}
        ${prefs.checklist ? button("calibration", "Check timing in Calibration") : ""}</div>
      ${rerun?.step === step ? renderRerun(false) : ""}
      ${race ? `<div class="ev-race-result"><h4>Result</h4><div class="ev-table-scroll">${current.resultsTable(race)}</div></div>` : ""}
      ${next ? `<div class="ev-next"><span class="ev-eyebrow">After this · Heat ${step + 2}</span><b>${esc(label(step + 1))}</b>
        <p>${next.pilotIds.map(id => `<span class="ev-next-pilot"><span class="ev-dot" style="--c:${esc(pilotOf(id)?.color || "#888")}"></span>${esc(current.pilotName(id))} <b>${esc(current.channel(current.frequency(next, id)))}</b></span>`).join("")}</p></div>` : ""}
    </section>`;
  }

  function scheduleItem(step, compact) {
    const seq = current.sequence(), group = groupOf(seq[step]);
    const [state, text] = heatState(step), race = current.raceOfStep(step);
    const selected = selectedStep === step || (selectedStep == null && current.doc.active?.step === step);
    const winner = race ? winnerOf(race) : "";
    if (compact) return `<button type="button" class="ev-strip-item is-${state}${selected ? " ev-selected" : ""}" data-ui-act="select-race" data-ui-step="${step}" title="${esc(label(step))}">
      <b>${step + 1}</b><span>${esc(group?.name || "?")}</span></button>`;
    // The line under the name already says the state; only a finished heat adds its tick on the right.
    return `<li><button type="button" class="ev-schedule-item is-${state}${selected ? " ev-selected" : ""}" data-ui-act="select-race" data-ui-step="${step}">
      <span class="ev-sched-n">${step + 1}</span>
      <span class="ev-sched-main"><span>${esc(label(step))}</span><small>${winner ? `Winner ${esc(winner)}` : text || "Upcoming"}</small></span>
      ${state === "done" ? `<span class="ev-sched-state">${text}</span>` : ""}</button></li>`;
  }

  function renderSchedule() {
    const seq = current.sequence(), done = seq.filter((_, i) => current.raceOfStep(i)).length;
    return `<aside class="ev-director-card ev-director-schedule" aria-label="Race schedule">
      <div class="ev-card-head"><h3>Schedule</h3><span>${done} of ${seq.length} done</span></div>
      <ol class="ev-schedule-list">${seq.map((_, step) => scheduleItem(step, false)).join("") || `<li class="c5p-hint">No heats yet.</li>`}</ol>
      ${hint("Select a heat to see it here. Preparing it on the gate is a separate step.")}</aside>`;
  }

  function renderStrip() {
    const seq = current.sequence();
    if (!seq.length) return "";
    return `<nav class="ev-director-card ev-strip" aria-label="Race schedule"><div class="ev-card-head"><h3>Heats</h3><span>${seq.filter((_, i) => current.raceOfStep(i)).length} of ${seq.length} done</span></div>
      <div class="ev-strip-list">${seq.map((_, step) => scheduleItem(step, true)).join("")}</div></nav>`;
  }

  function renderMiniStandings() {
    if (!current.doc.races.length) return "";
    const rows = [...current.stats().values()].filter(s => s.races).sort(SORTS.best3).slice(0, 5);
    return `<section class="ev-director-card ev-mini-standings"><div class="ev-card-head"><h3>Standings</h3>${button("results", "Full results")}</div>
      <ol>${rows.map(r => `<li><span class="ev-dot" style="--c:${esc(pilotOf(r.pilotId)?.color || "#888")}"></span><span>${esc(current.pilotName(r.pilotId))}</span><b>${current.fmt(r.best3 ?? r.best)}</b><small>${r.best3 != null ? `best ${current.consecutive}` : "best lap"}</small></li>`).join("")}</ol></section>`;
  }

  function renderRun() {
    const review = renderReview(), main = review || renderRaceCard(), standings = prefs.standings ? renderMiniStandings() : "";
    if (prefs.layout === "focused") return `<div class="ev-director-layout ev-layout-focused"><div class="ev-director-current">${main}</div>${renderStrip()}${standings}</div>`;
    return `<div class="ev-director-layout ev-layout-dashboard">${renderSchedule()}<div class="ev-director-current">${main}${standings}</div></div>`;
  }

  // ---- pilots & setup -----------------------------------------------------------------------

  const SECTIONS = {
    presets: ["Presets", "Start from a ready-made plan, or reuse one you saved."],
    pilots: ["Pilots", "Who is flying today. Channels can be assigned for you when groups are built."],
    rules: ["Race rules", "How a heat finishes and how results are ranked. Each group uses one format."],
    groups: ["Groups & heats", "Split pilots into groups and choose how often each group flies."],
    event: ["Event", "Race workflow, files and starting over."],
  };

  function sectionSummary(key) {
    const c = current, d = c.doc, seq = c.sequence();
    if (key === "presets") return "Ready-made plans";
    if (key === "pilots") return plural(d.pilots.length, "pilot");
    if (key === "rules") return d.formats.length === 1 ? d.formats[0].name : plural(d.formats.length, "format");
    if (key === "groups") return d.groups.length ? `${plural(d.groups.length, "group")} · ${plural(seq.length, "heat")}` : "Not built yet";
    return d.schedule.requireReview ? "Results reviewed" : "Results saved automatically";
  }

  function sectionWarns(key) {
    const d = current.doc;
    if (key === "pilots") return d.pilots.some(p => !p.name.trim());
    if (key === "groups") return d.groups.some(g => warnings(g).length);
    return false;
  }

  function renderWorkflow() {
    const s = current.doc.schedule;
    return `<section class="ev-director-card"><h4>Race workflow</h4><p class="c5p-hint">Saved with this event and shared by every connected device. Display styles do not change these rules.</p>
      <label class="c5p-check"><input type="checkbox" data-f="requireReview"${s.requireReview ? " checked" : ""}${current.running ? " disabled" : ""}> Require result confirmation before another race</label>
      ${s.requireReview ? `<label class="c5p-check"><input type="checkbox" data-f="auto"${s.auto ? " checked" : ""}${current.running ? " disabled" : ""}> Load the next heat when results are confirmed</label>` : ""}
      <label class="c5p-check"><input type="checkbox" data-f="autoChannels"${s.autoChannels !== false ? " checked" : ""}${current.running ? " disabled" : ""}> Assign channels automatically when building groups</label>
      <p class="c5p-hint">After a race the Race tab keeps that heat's pilots and times until you press Next Heat. The next race always needs an explicit Start.</p></section>`;
  }

  const LOCK = on => `<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="3" y="7" width="10" height="7" rx="1.5" fill="currentColor"/><path d="${on ? "M5 7V5a3 3 0 0 1 6 0v2" : "M5 7V5a3 3 0 0 1 5.6-1.5"}" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>`;

  function renderPilotsSection() {
    const c = current, d = c.doc;
    for (const id of [...picked]) if (!pilotOf(id)) picked.delete(id);
    const all = d.pilots.length > 0 && d.pilots.every(p => picked.has(p.id));
    const rows = d.pilots.map(p => `<div class="ev-pilot-row${picked.has(p.id) ? " is-picked" : ""}" data-coll="pilots" data-id="${p.id}">
        <input type="checkbox" data-ui-pick="${p.id}"${picked.has(p.id) ? " checked" : ""} aria-label="Select ${esc(p.name || "pilot")}">
        <input type="color" class="ev-color" data-f="color" value="${esc(p.color)}" title="Colour">
        <input type="text" class="c5p-mini" data-f="name" maxlength="20" value="${esc(p.name)}" placeholder="Name" aria-label="Name">
        <input type="text" class="c5p-mini" data-f="phonetic" maxlength="20" value="${esc(p.phonetic)}" placeholder="Optional" aria-label="Spoken as">
        <select class="c5p-mini" data-f="freq" aria-label="Channel">${c.channelOptions(p.freq)}</select>
        <button type="button" class="ev-lock${p.lockFreq ? " is-on" : ""}" data-ui-act="pilot-lock" data-id="${p.id}" aria-pressed="${!!p.lockFreq}"
          title="${p.lockFreq ? "Channel locked: automatic assignment keeps it" : "Lock this channel so automatic assignment keeps it"}">${LOCK(!!p.lockFreq)}</button>
        <span class="ev-levels" title="Enter / Exit levels, set on the Calibration tab while the pilot's heat is loaded">${p.enter ? `${p.enter} / ${p.exit}` : "Not set"}</span>
        <button type="button" class="ev-x" data-act="del" title="Remove pilot" aria-label="Remove ${esc(p.name || "pilot")}">✕</button></div>`).join("");
    return `<section class="ev-director-card ev-pilot-list">
        <div class="ev-pilot-tools">
          <button type="button" class="c5p-btn ev-primary" data-act="add-pilot">Add pilot</button>
          <button type="button" class="c5p-btn" data-act="import-pilots" title="Add or update pilots from a CSV or JSON file">Import…</button>
          <button type="button" class="c5p-btn" data-act="export-pilots"${d.pilots.length ? "" : " disabled"} title="Download the pilots as a CSV">Export</button>
          <span class="ev-tools-gap"></span>
          ${picked.size ? button("pilots-delete", `Remove ${picked.size} selected…`, 'class="c5p-btn ev-danger"') : ""}
          ${button("pilots-clear", "Clear all pilots…", `class="c5p-btn ev-danger"${d.pilots.length ? "" : " disabled"}`)}
        </div>
        ${d.pilots.length ? `<div class="ev-pilot-head"><label class="ev-pick-all"><input type="checkbox" data-ui-pick-all${all ? " checked" : ""} aria-label="Select all pilots"></label><span></span><span>Name</span><span>Spoken as</span><span>Channel</span><span>Lock</span><span>Enter / Exit</span><span></span></div>
        <div class="ev-pilot-rows">${rows}</div>` : `<p class="c5p-hint">No pilots yet. Add them one at a time, paste a list below, or import a file.</p>`}
        ${hint("Lock a pilot's channel to keep it when channels are assigned automatically, for example a pilot whose VTX can't change band.")}
        <details class="ev-bulk"${d.pilots.length ? "" : " open"}><summary>Add several pilots at once</summary>
          <label class="ev-bulk-label">One name per line<textarea id="evBulkPilots" rows="4" placeholder="Alex&#10;Jamie&#10;Sam"></textarea></label>${button("bulk-pilots", "Add these pilots")}</details>
      </section>`;
  }

  // A number field with its unit inside the box. Changes go through the
  // event's own change handler via data-f, like every other format field.
  const numberField = (f, key, text, unit, attrs, note = "") => `<label class="ev-field"><span>${text}</span>
    <span class="ev-unit"><input type="number" class="c5p-mini" data-f="${key}" value="${f[key] ?? (key === "finishGraceS" ? 30 : "")}" ${attrs}><i>${unit}</i></span>${note ? `<small>${note}</small>` : ""}</label>`;

  function renderRulesSection() {
    const c = current, d = c.doc;
    const choices = [["first_to", "First to the laps", "Race to a lap target"], ["most_laps", "Most laps", "Most laps before time runs out"],
      ["fastest_lap", "Fastest lap", "Best single lap counts"], ["fastest_consecutive", `Best ${c.consecutive} in a row`, `Fastest ${c.consecutive} consecutive laps`]];
    const cards = d.formats.map(f => {
      const win = f.win || "first_to", groups = d.groups.filter(g => g.formatId === f.id).map(g => g.name);
      const limit = win === "first_to"
        ? numberField(f, "maxLaps", "Lap target", "laps", 'min="1" max="50"') + numberField(f, "timeLimitS", "Time limit", "s", 'min="0" max="1800" step="30"', "0 for none")
        : numberField(f, "timeLimitS", "Heat length", "s", 'min="30" max="1800" step="30"') + numberField(f, "maxLaps", "Stop after", "laps", 'min="0" max="50"', "0 for no lap limit");
      const grace = f.timeLimitS > 0 ? numberField(f, "finishGraceS", "Finish lap grace", "s", 'min="0" max="120" step="5"', "To finish the lap after the horn") : "";
      const start = (value, text) => `<button type="button" class="ev-seg${String(f.countdown) === value ? " is-on" : ""}" data-ui-act="format-countdown" data-id="${f.id}" data-value="${value}" aria-pressed="${String(f.countdown) === value}">${text}</button>`;
      return `<section class="ev-format" data-coll="formats" data-id="${f.id}">
        <div class="ev-format-head"><input type="text" class="c5p-mini ev-format-name" data-f="name" maxlength="24" value="${esc(f.name)}" aria-label="Format name">
          <button type="button" class="c5p-btn c5p-small" data-act="del"${d.formats.length < 2 ? ' disabled title="An event needs one format"' : ""}>Remove</button></div>
        <p class="ev-format-used">${groups.length ? `Used by ${esc(groups.join(", "))}` : "Not used by a group yet"}</p>
        <div class="ev-field-label">How a heat is won</div>
        <div class="ev-win-choices" role="radiogroup" aria-label="How a heat is won">${choices.map(([key, title, sub]) => `<button type="button" class="ev-win${key === win ? " is-on" : ""}" role="radio" aria-checked="${key === win}" data-ui-act="format-win" data-id="${f.id}" data-win="${key}"><strong>${title}</strong><small>${sub}</small></button>`).join("")}</div>
        <div class="ev-format-fields">${limit}${grace}${numberField(f, "minLapS", "Ignore laps under", "s", 'min="1" max="20" step="0.5"', "Stops false laps")}
          <div class="ev-field"><span>Start</span><div class="ev-segs">${start("0", "Less than 5")}${start("1", "10 s countdown")}</div></div></div>
      </section>`;
    }).join("");
    return `<div class="ev-formats-grid">${cards}</div>
      <div class="ev-actions"><button type="button" class="c5p-btn" data-act="add-format">Add format</button></div>
      ${hint("Each group races with one format, chosen on its card under Groups & heats. A group's format is sent to the gate when its heat loads.")}`;
  }

  function renderGroupsSection() {
    const c = current, d = c.doc, seq = c.sequence(), fixed = c.fixedCount();
    const option = (value, text, sel) => `<option value="${value}"${sel === value ? " selected" : ""}>${text}</option>`;
    // The same split buildGroups makes: even groups rather than one short group at the end.
    const n = d.pilots.length, size = Math.min(8, Math.max(1, d.groupSize || 4));
    const count = n ? Math.ceil(n / size) : 0, per = count ? Math.ceil(n / count) : 0;
    const sizes = Array.from({ length: count }, (_, i) => Math.max(0, Math.min(per, n - i * per)));
    const summary = count ? `${plural(n, "pilot")} into ${plural(count, "group")} of ${[...new Set(sizes)].join(" or ")} · ${plural(count * rounds + fixed, "heat")}` : "Add pilots first";
    // A heat list in the style of the display settings cards: accent rows are
    // group A, plain rows group B.
    const orderArt = pattern => `<svg class="ev-preset-art" viewBox="0 0 120 56" aria-hidden="true">${pattern.map((g, i) => {
      const y = 6 + i * 11.5, a = g === "A";
      return `${pbar(8, y, 104, 9.5, .12)}<circle cx="16" cy="${y + 4.75}" r="2.6" fill="${a ? "var(--primary-color)" : "currentColor"}" opacity="${a ? 1 : .4}"/>${pbar(24, y + 3, a ? 46 : 38, 3.5, a ? .55 : .3)}`;
    }).join("")}</svg>`;
    const pick = (kind, title, sub, pattern) => `<button type="button" class="ev-order-pick${orderKind === kind ? " is-on" : ""}" data-ui-act="set-order" data-kind="${kind}" aria-pressed="${orderKind === kind}">
      ${orderArt(pattern)}<strong>${title}</strong><small>${sub}</small></button>`;
    const seated = new Set(d.groups.flatMap(g => g.pilotIds)), free = d.pilots.filter(p => !seated.has(p.id));
    const bench = `<div class="ev-bench" data-drop="bench"><span class="ev-bench-label">Not in a group</span>
      ${free.map(p => `<span class="ev-bench-pilot" data-drag="seat" data-pid="${p.id}" data-from=""><span class="ev-dot" style="--c:${esc(p.color)}"></span>${esc(p.name || "Pilot")}</span>`).join("") || `<span class="c5p-hint">Everyone is in a group. Drag a pilot here to take them out.</span>`}</div>`;
    return `<details class="ev-director-card ev-build"${buildOpen ? " open" : ""}><summary data-ui-act="toggle-build"><h4>${d.groups.length ? "Rebuild groups and heats" : "Build groups and heats"}</h4><span class="ev-build-sum">${esc(summary)}</span></summary>
        <div class="ev-build-grid">
          <div class="ev-build-col"><h5>Groups</h5>
            <div class="ev-field"><span>Pilots per group</span><div class="ev-segs ev-size-segs" role="group" aria-label="Pilots per group">${[2, 3, 4, 5, 6, 7, 8].map(k => `<button type="button" class="ev-seg${k === size ? " is-on" : ""}" data-ui-act="group-size" data-size="${k}" aria-pressed="${k === size}">${k}</button>`).join("")}</div></div>
            <label class="ev-field"><span>Grouping</span><select class="c5p-mini" data-f="seed">${Object.entries(c.seeds).map(([k, v]) => option(k, v, d.seed)).join("")}</select></label>
            <label class="ev-field"><span>Channel band</span><select class="c5p-mini" data-f="band">${c.bands().map(b => option(esc(b.value), esc(b.label), d.band)).join("")}</select></label></div>
          <div class="ev-build-col"><h5>Heats</h5>
            <div class="ev-field"><span>Rounds per group</span><span class="ev-stepper">${button("rounds-step", "−", `class="" data-d="-1" aria-label="Fewer rounds"${rounds <= 1 ? " disabled" : ""}`)}<input type="number" min="1" max="50" data-ui-rounds value="${rounds}" aria-label="Rounds per group">${button("rounds-step", "+", 'class="" data-d="1" aria-label="More rounds"')}</span></div>
            <div class="ev-field"><span>Order</span><div class="ev-order-picks">${pick("rotate", "Take turns", "A, B, A, B", ["A", "B", "A", "B"])}${pick("each", "Back-to-back", "A, A, B, B", ["A", "A", "B", "B"])}</div></div></div>
        </div>
        ${fixed ? `<p class="c5p-hint">${fixedHeats(fixed)} finished or loaded. Rebuilding keeps them, with their groups and results, and adds the new heats after them.</p>` : ""}
        <div class="ev-actions">${primary("build-schedule", d.groups.length ? "Rebuild groups and heats…" : "Build groups and heats", c.running || !d.pilots.length ? "disabled" : "")}
          <button type="button" class="c5p-btn" data-act="channels"${d.groups.length ? "" : " disabled"}>Reassign channels</button></div>
      </details>
      ${d.groups.length ? `<section class="ev-director-card ev-groups-card"><div class="ev-card-head"><h4>Groups</h4><span>${plural(d.groups.length, "group")}</span></div>
        ${hint("Drag pilots between groups, or out to Not in a group. Each card sets the group's race format and channels.")}
        ${c.renderGroups()}${bench}</section>` : ""}
      <section class="ev-director-card"><div class="ev-card-head"><h4>Heat order</h4><span>${plural(seq.length, "heat")}</span>
          <button type="button" class="c5p-btn" data-act="edit-order"${d.groups.length ? "" : " disabled"}>Edit heat order</button></div>
        ${seq.length ? `<p class="c5p-hint">${esc(c.describeOrder())}</p><div class="ev-heat-chips">${seq.map((_, i) => `<span class="is-${heatState(i)[0]}"><b>${i + 1}</b> ${esc(label(i))}</span>`).join("")}</div>`
          : `<p class="c5p-hint">No heats yet. Build groups above, or open the heat order editor.</p>`}
      </section>`;
  }

  function renderEventSection() {
    const c = current, d = c.doc, seq = c.sequence();
    const issues = [...new Set(d.groups.flatMap(g => warnings(g)))];
    const row = (title, text, control) => `<div class="ev-action-row"><span><strong>${title}</strong><small>${text}</small></span>${control}</div>`;
    return `<div class="ev-event-grid">
      <section class="ev-director-card ev-ready"><div class="ev-card-head"><h4>Ready to race?</h4>${primary("run", "Go to Run event", seq.length ? "" : "disabled")}</div>
        <div class="ev-stat-row"><span><b>${d.pilots.length}</b>pilots</span><span><b>${d.groups.length}</b>groups</span><span><b>${seq.length}</b>heats</span><span><b>${d.formats.length}</b>formats</span></div>
        ${issues.map(text => `<p class="ev-director-warning" role="alert">${esc(text)}</p>`).join("") || (seq.length ? `<p class="c5p-hint">No problems found.</p>` : `<p class="c5p-hint">Build groups and heats to start racing.</p>`)}</section>
      ${renderWorkflow()}
      <section class="ev-director-card"><h4>Event file</h4>
        ${row("Export event", "Pilots, race plan and results in one file.", '<button type="button" class="c5p-btn" data-act="export-event">Export</button>')}
        ${row("Import event", "Replaces this event with one from a file.", '<button type="button" class="c5p-btn" data-act="import-event">Import…</button>')}
        ${row("Reload from gate", "Discards edits that have not saved yet.", '<button type="button" class="c5p-btn" data-act="reload-event">Reload</button>')}</section>
      <section class="ev-director-card"><h4>Start over</h4>
        ${row("Restart event", "Clears results and goes back to Heat 1. Pilots, groups and heat order stay.", button("restart-event", "Restart…", `class="c5p-btn ev-danger"${c.running ? " disabled" : ""}`))}
        ${row("New event", "Removes every pilot, group, heat and result.", '<button type="button" class="c5p-btn ev-danger" data-act="new-event">New event…</button>')}
        <p class="c5p-hint">Race History keeps every saved race either way.</p></section>
    </div>`;
  }

  // ---- event presets ------------------------------------------------------------------------

  // event-templates.js is an ES module shared with the Node Editor. Loaded on
  // first use so the Event tab does not pay for it until presets are opened.
  function loadTemplates() {
    if (templates) return Promise.resolve(templates);
    if (!templatesLoading) {
      templatesLoading = (globalThis.EventTemplates ? Promise.resolve(globalThis.EventTemplates) : import("./event-templates.js"))
        .then(lib => { templates = lib; templatesError = ""; return lib; })
        .catch(error => { templatesLoading = null; templatesError = "Could not load presets. Check the connection to the gate, then try again."; throw error; });
    }
    return templatesLoading;
  }

  // Built-in presets get a small mock-up of the plan, drawn in the same style
  // as the display settings cards. Saved presets have no picture.
  const pbar = (x, y, w, h, o, accent) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${Math.min(3, h / 2)}" fill="${accent ? "var(--primary-color)" : "currentColor"}" opacity="${o}"/>`;
  const PRESET_ART = {
    // Groups take turns: a heat list alternating A and B.
    rotate: () => [0, 1, 2, 3].map(i => {
      const y = 6 + i * 11.5, a = i % 2 === 0;
      return `${pbar(8, y, 104, 9.5, .12)}<circle cx="16" cy="${y + 4.75}" r="2.6" fill="${a ? "var(--primary-color)" : "currentColor"}" opacity="${a ? 1 : .4}"/>${pbar(24, y + 3, [46, 40, 52, 36][i], 3.5, a ? .55 : .35)}${pbar(94, y + 2.5, 12, 4.5, i === 0 ? .9 : .2, i === 0)}`;
    }).join(""),
    // Timed heats ranked by fastest lap: a heat clock and the best lap picked out.
    timer: () => `${pbar(8, 7, 104, 6, .12)}${pbar(8, 7, 68, 6, .75, true)}` + [0, 1, 2].map(i => {
      const y = 19 + i * 11, best = i === 1;
      return `${pbar(8, y, 104, 9, best ? .22 : .1, best)}${pbar(14, y + 3, [30, 26, 34][i], 3, .45)}${pbar(86, y + 2.5, 20, 4, best ? 1 : .3, best)}`;
    }).join(""),
    // Best consecutive laps: a lap list with a run of three bracketed.
    podium: () => `${pbar(8, 15, 104, 27, .2, true)}` + [0, 1, 2, 3, 4].map(i => pbar(14, 6.5 + i * 9, [40, 46, 42, 44, 36][i], 3.5, i > 0 && i < 4 ? .65 : .3)
      + pbar(88, 6 + i * 9, 18, 4.5, i > 0 && i < 4 ? .9 : .25, i > 0 && i < 4)).join(""),
    // Most laps: a row of lap ticks with the count beside it.
    laps: () => `${pbar(8, 8, 104, 26, .1)}` + Array.from({ length: 10 }, (_, i) => pbar(14 + i * 7, 13, 3.5, 16, .8, true)).join("")
      + `${pbar(88, 15, 18, 12, .3)}${pbar(8, 40, 104, 6, .12)}${pbar(8, 40, 92, 6, .5)}`,
    // Back-to-back: group A three times, then group B.
    repeat: () => `${pbar(8, 7, 50, 42, .12)}${pbar(62, 7, 50, 42, .12)}` + [0, 1, 2].map(i => pbar(13, 13 + i * 11, 40, 7, .75, true) + pbar(67, 13 + i * 11, 40, 7, .3)).join(""),
  };
  const presetArt = t => PRESET_ART[t.art] ? `<svg class="ev-preset-art" viewBox="0 0 120 56" aria-hidden="true">${PRESET_ART[t.art]()}</svg>` : "";

  function planFacts(t) {
    const f = t.formats?.[0] || {};
    const facts = [f.maxLaps ? plural(f.maxLaps, "lap") : f.timeLimitS ? `${Math.round(f.timeLimitS / 6) / 10} min` : f.name || "No limit"];
    if (t.club) facts.push(`${t.groupSize || 4} per group`, plural(t.club.rounds, "round"));
    else facts.push(plural((t.groups || []).length, "group"), plural((t.schedule?.blocks || []).length, "stage"));
    return facts;
  }

  function presetCard(t, attrs, disabled, extra = "") {
    return `<div class="ev-preset-card${extra ? " ev-preset-saved" : ""}">
      <button type="button" class="ev-preset-use" ${attrs}${disabled ? " disabled" : ""}>${presetArt(t)}
        <strong>${esc(t.name)}</strong><small>${esc(t.summary || (t.club ? `${current.winLabel(t.formats?.[0]?.win)}. ${t.club.kind === "each" ? "Back-to-back heats" : "Groups take turns"}.` : "Bracket plan from the Node Editor."))}</small>
        <span class="ev-chips">${planFacts(t).map(x => `<span>${esc(x)}</span>`).join("")}</span></button>${extra}</div>`;
  }

  async function loadSaved() {
    if (savedLoading) return;
    savedLoading = true;
    try {
      const response = await fetch("/api/event-templates", { cache: "no-store" });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || "Saved presets need the gate's SD card.");
      saved = (Array.isArray(body.templates) ? body.templates : []).slice().sort((a, b) => a.localeCompare(b));
      savedError = "";
      // Read each saved plan once, for its picture and summary.
      for (const name of saved) {
        if (savedPlans.has(name)) continue;
        try {
          const r = await fetch(`/api/event-templates?name=${encodeURIComponent(name)}`, { cache: "no-store" });
          savedPlans.set(name, r.ok ? templates.readTemplate(await r.json()) : null);
        } catch (_) { savedPlans.set(name, null); }
      }
    } catch (error) {
      saved = [];
      savedError = error.message || "Could not read saved presets.";
    } finally {
      savedLoading = false;
    }
    current?.render();
  }

  function renderPresetsSection() {
    const d = current.doc, busy = current.running || !!d.schedule.reviewRaceId, fixed = current.fixedCount();
    if (!templates) {
      // A failed load waits for Try again; retrying on every render would loop.
      if (templatesError) return `<p class="ev-director-warning">${esc(templatesError)}</p>${button("preset-retry", "Try again")}`;
      if (!templatesLoading) loadTemplates().then(() => current?.render(), () => current?.render());
      return `<p class="c5p-hint">Loading presets…</p>`;
    }
    if (saved === null && !savedLoading) loadSaved();
    const mine = saved === null ? `<p class="c5p-hint">Loading saved presets…</p>`
      : (saved || []).map(name => presetCard({ fpvgateTemplate: 1, formats: [], ...(savedPlans.get(name) || {}), name },
          `data-ui-act="preset-saved" data-name="${esc(name)}"`, busy || !savedPlans.get(name),
          button("preset-delete", "Delete", `class="ev-preset-delete" data-name="${esc(name)}" aria-label="Delete preset ${esc(name)}"`))).join("");
    return `${busy ? `<p class="ev-director-warning">Stop the race and confirm its results before changing the race plan.</p>`
        : fixed ? `<p class="c5p-hint ev-lead">This event has ${plural(fixed, "finished heat")}. A preset keeps them, with their results, and replaces only the heats after them. To start over with a preset, use Restart event first.</p>`
        : hint("A preset sets the race rules, group size and heat order, then builds groups from the pilots already here. Your pilots are never removed.")}
      <h4 class="ev-group-title">Built-in</h4>
      <div class="ev-preset-grid">${templates.BUILTIN_PRESETS.map((t, i) => presetCard(t, `data-ui-act="preset-builtin" data-index="${i}"`, busy)).join("")}</div>
      <div class="ev-title-row"><h4 class="ev-group-title">Saved on this gate</h4>
        <div class="ev-actions">${button("preset-save", "Save this setup…", d.formats.length && !savedError ? "" : "disabled")}
          ${button("preset-import", "Use a preset file…", busy ? "disabled" : "")}
          ${button("preset-export", "Export as file", 'title="Download this setup as a preset file. Pilots and results are not included."')}</div></div>
      ${savedError ? `<p class="c5p-hint">${esc(savedError)} Preset files still work.</p>` : ""}
      ${saved && !saved.length && !savedError ? `<p class="c5p-hint">Nothing saved yet. Save this setup to reuse its race rules, groups and heat order at another event.</p>` : ""}
      ${mine ? `<div class="ev-preset-grid">${mine}</div>` : ""}
      <p class="c5p-hint">Saved presets also appear as Custom templates in the Node Editor.</p>`;
  }

  async function usePreset(template) {
    const c = current;
    const fixed = c.fixedCount();
    const ask = fixed ? `Use "${template.name}" for the rest of the event? ${fixedHeats(fixed)} kept with groups and results; only the heats after are replaced. Pilots stay.`
      : `Use "${template.name}"? It replaces the race rules, groups and heat order. Pilots stay.`;
    if ((c.doc.groups.length || c.doc.schedule.blocks.length) && !confirm(ask)) return;
    const problem = c.applyPreset(template, templates);
    if (problem) { c.setNote(problem); c.render(); return; }
    if (template.club) { rounds = template.club.rounds; orderKind = template.club.kind; }
    section = "groups";
    c.render();
  }

  async function presetAction(action, btn) {
    const c = current;
    try {
      const lib = await loadTemplates();
      if (action === "preset-builtin") return usePreset(lib.BUILTIN_PRESETS[+btn.dataset.index]);
      if (action === "preset-saved") {
        const response = await fetch(`/api/event-templates?name=${encodeURIComponent(btn.dataset.name)}`, { cache: "no-store" });
        if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || `HTTP ${response.status}`);
        return usePreset({ ...lib.readTemplate(await response.json()), name: btn.dataset.name });
      }
      if (action === "preset-import") {
        const file = await c.pickFile(".json,application/json");
        if (!file) return;
        const template = lib.readTemplate(JSON.parse(file.text));
        return usePreset({ ...template, name: template.name || file.name });
      }
      const suggestion = (c.doc.name || "My preset").replace(/[^A-Za-z0-9 _-]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 40).trim() || "My preset";
      if (action === "preset-export") {
        c.download(`${c.fileStamp()}-preset.json`, "application/json", JSON.stringify(lib.makeTemplate(c.doc, suggestion), null, 2));
        c.setNote("Exported the race plan as a preset file. Pilots and results are not included.");
      } else if (action === "preset-save") {
        const name = prompt("Preset name (letters, numbers, spaces, - and _):", suggestion);
        if (name == null) return;
        const problem = lib.templateNameError(name);
        if (problem) { c.setNote(problem); return; }
        if (saved?.some(s => s.toLowerCase() === name.toLowerCase()) && !confirm(`Replace the saved preset "${name}"?`)) return;
        const response = await fetch(`/api/event-templates?name=${encodeURIComponent(name)}`, {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(lib.makeTemplate(c.doc, name)) });
        if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || `HTTP ${response.status}`);
        c.setNote(`Saved "${name}" to the SD card.`);
        savedPlans.delete(name);
        await loadSaved();
      } else if (action === "preset-delete") {
        if (!confirm(`Delete the preset "${btn.dataset.name}" from the SD card?`)) return;
        const response = await fetch(`/api/event-templates?name=${encodeURIComponent(btn.dataset.name)}`, { method: "DELETE" });
        if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || `HTTP ${response.status}`);
        savedPlans.delete(btn.dataset.name);
        await loadSaved();
      }
    } catch (error) {
      c.setNote(`Preset: ${error.message}`);
    } finally {
      c.render();
    }
  }

  function renderSetup() {
    const keys = Object.keys(SECTIONS);
    const render = key => ({ presets: renderPresetsSection, pilots: renderPilotsSection, rules: renderRulesSection, groups: renderGroupsSection, event: renderEventSection }[key]());
    const choice = (value, text) => `<button type="button" class="ev-seg${!!prefs.setupAll === (value === "all") ? " is-on" : ""}" data-ui-act="setup-view" data-view="${value}" aria-pressed="${!!prefs.setupAll === (value === "all")}">${text}</button>`;
    const toggle = `<div class="ev-segs ev-view-switch" role="group" aria-label="Setup layout">${choice("steps", "Step by step")}${choice("all", "One page")}</div>`;
    if (prefs.setupAll) {
      return `<div class="ev-setup ev-setup-all"><div class="ev-setup-body"><div class="ev-setup-jump">${keys.map(key => `<a href="#evSetup-${key}">${SECTIONS[key][0]}${sectionWarns(key) ? ' <span class="ev-setup-warn" title="Needs attention">!</span>' : ""}</a>`).join("")}${toggle}</div>
        ${keys.map(key => `<section class="ev-setup-part" id="evSetup-${key}"><div class="ev-setup-head"><div><h3>${SECTIONS[key][0]}</h3><p>${SECTIONS[key][1]}</p></div></div>${render(key)}</section>`).join("")}</div></div>`;
    }
    if (!SECTIONS[section]) section = current.doc.pilots.length || current.doc.groups.length ? "pilots" : "presets";
    const index = keys.indexOf(section), [title, lead] = SECTIONS[section];
    const guided = prefs.preset === "guided";
    return `<div class="ev-setup">
      <nav class="ev-setup-nav" aria-label="Event setup">${keys.map((key, i) => `<button type="button" data-ui-act="setup-section" data-ui-section="${key}" aria-current="${key === section ? "step" : "false"}">
        <span class="ev-setup-n">${i + 1}</span><span class="ev-setup-label"><b>${SECTIONS[key][0]}</b><small>${esc(sectionSummary(key))}</small></span>${sectionWarns(key) ? '<span class="ev-setup-warn" title="Needs attention">!</span>' : ""}</button>`).join("")}</nav>
      <div class="ev-setup-body"><div class="ev-setup-head"><div><h3>${title}</h3><p>${lead}</p></div>${toggle}</div>${render(section)}
        ${guided ? `<div class="ev-actions ev-setup-steps">${index ? button("setup-section", `Back: ${SECTIONS[keys[index - 1]][0]}`, `data-ui-section="${keys[index - 1]}"`) : ""}
          ${index < keys.length - 1 ? primary("setup-section", `Next: ${SECTIONS[keys[index + 1]][0]}`, `data-ui-section="${keys[index + 1]}"`) : ""}</div>` : ""}</div></div>`;
  }

  // ---- results ------------------------------------------------------------------------------

  const asc = (a, b) => a == null ? (b == null ? 0 : 1) : b == null ? -1 : a - b;
  const SORTS = {
    best3: (a, b) => asc(a.best3, b.best3) || asc(a.best, b.best),
    best: (a, b) => asc(a.best, b.best) || asc(a.best3, b.best3),
    elo: (a, b) => b.elo - a.elo,
    laps: (a, b) => b.lapCount - a.lapCount || asc(a.best, b.best),
  };

  const ordinal = n => n + (["th", "st", "nd", "rd"][(n % 100 - 20) % 10] || ["th", "st", "nd", "rd"][n % 100] || "th");
  // A whole row opens the pilot's page; the name stays a button for keyboards.
  const rowLink = id => `class="ev-row-link" data-ui-act="pilot-view" data-id="${id}"`;
  const pilotLink = id => `<button type="button" class="ev-pilot-link" data-ui-act="pilot-view" data-id="${id}"><span class="ev-dot" style="--c:${esc(pilotOf(id)?.color || "#888")}"></span>${esc(current.pilotName(id))}</button>`;

  function eloText(r) {
    const d = current.elo.change(r.pilotId);
    const change = d == null || Math.round(d) === 0 ? "" : ` <span class="${d > 0 ? "ev-up" : "ev-down"}">${d > 0 ? "▲" : "▼"}${Math.abs(Math.round(d))}</span>`;
    return `${Math.round(r.elo)}${change}`;
  }

  function sortValue(r) {
    if (leaderSort === "elo") return eloText(r);
    if (leaderSort === "laps") return plural(r.lapCount, "lap");
    return current.fmt(leaderSort === "best" ? r.best : r.best3);
  }

  function renderStandings() {
    const c = current, rows = [...c.stats().values()].filter(s => s.races).sort(SORTS[leaderSort]);
    const metric = { best3: `Best ${c.consecutive} consecutive`, best: "Best lap", elo: "Elo rating", laps: "Total laps" }[leaderSort];
    const sortButton = (key, text) => `<button type="button" class="ev-seg${leaderSort === key ? " is-on" : ""}" data-ui-act="results-sort" data-key="${key}" aria-pressed="${leaderSort === key}">${text}</button>`;
    const podium = rows.slice(0, 3).map((r, i) => `<button type="button" class="ev-podium-place ev-place-${i + 1}" data-ui-act="pilot-view" data-id="${r.pilotId}">
      <span class="ev-rank">${ordinal(i + 1)}</span><strong><span class="ev-dot" style="--c:${esc(pilotOf(r.pilotId)?.color || "#888")}"></span>${esc(c.pilotName(r.pilotId))}</strong>
      <b>${sortValue(r)}</b><small>${plural(r.races, "race")} · ${plural(r.lapCount, "lap")}</small></button>`).join("");
    const th = text => `<th>${text}</th>`;
    return `<div class="ev-results-bar"><div class="ev-segs" role="group" aria-label="Rank by">${sortButton("best", "Best lap")}${sortButton("best3", `Best ${c.consecutive}`)}${sortButton("laps", "Laps")}${sortButton("elo", "Elo")}</div>
        <span class="c5p-hint">Ranked by ${metric.toLowerCase()} across every race.</span></div>
      <div class="ev-podium">${podium}</div>
      <div class="ev-table-scroll ev-results-panel"><table class="ev-table ev-results-table"><tr>${th("#")}${th("Pilot")}${th(`Best ${c.consecutive}`)}${th("Best lap")}${th("Laps")}${th("Races")}${th("Elo")}</tr>
        ${rows.map((r, i) => `<tr ${rowLink(r.pilotId)}><td>${i + 1}</td><td>${pilotLink(r.pilotId)}</td>
          <td>${c.fmt(r.best3)}</td><td>${c.fmt(r.best)}</td><td>${r.lapCount}</td><td>${r.races}</td><td>${eloText(r)}</td></tr>`).join("")}</table></div>
      <p class="c5p-hint">Select a pilot for every lap they flew, heat by heat.</p>
      <details class="ev-info-box"><summary>How Elo works</summary><p>Elo rates pilots by who they beat, not how fast they are, so pilots from different groups and formats can be compared.
        Everyone starts at ${c.elo.start}. After each race, every pair of pilots in it counts as a match won by whoever finished higher (by that group's win condition).
        Beating a higher-rated pilot gains more than beating a lower-rated one. The points a pilot can win or lose in one race are capped at ${c.elo.k}, shared across their opponents.
        ▲/▼ is the change from their latest race. Elo is worked out again from every race whenever results change.</p></details>`;
  }

  function resultRows(rows, win) {
    const c = current;
    return `<table class="ev-table ev-results-table"><tr><th>#</th><th>Pilot</th><th>Result</th><th>Laps</th><th>Best lap</th><th>Best ${c.consecutive}</th></tr>
      ${rows.map((r, i) => `<tr ${rowLink(r.pilotId)}><td>${i + 1}</td><td>${pilotLink(r.pilotId)}</td><td>${esc(c.resultText(r, win))}</td>
        <td>${r.lapCount}</td><td>${c.fmt(r.best)}</td><td>${c.fmt(r.best3)}</td></tr>`).join("")}</table>`;
  }

  function renderGroupResults() {
    const c = current;
    const cards = c.doc.groups.map(g => {
      const rows = c.groupStandings(g), format = c.format(g), raced = c.doc.races.filter(r => r.groupId === g.id).length;
      if (!raced) return "";
      return `<section class="ev-director-card ev-group-result"><div class="ev-card-head"><h4>${esc(g.name)}</h4><span>${plural(raced, "race")}</span></div>
        ${formatChips(format)}<p class="c5p-hint">Each pilot's best race in this group.</p><div class="ev-table-scroll">${resultRows(rows, format.win)}</div></section>`;
    }).join("");
    return cards ? `<div class="ev-group-results">${cards}</div>` : `<p class="c5p-hint">No group has a result yet.</p>`;
  }

  function raceTitle(race, seq = current.sequence()) {
    return race.step != null && seq[race.step] === race.groupId ? `Heat ${race.step + 1} · ${label(race.step)}` : `${groupOf(race.groupId)?.name || "Race"} (outside the schedule)`;
  }
  const raceOrder = (a, b) => (a.step ?? Infinity) - (b.step ?? Infinity) || a.timestamp - b.timestamp;

  // Every race a pilot flew, in schedule order, with their place in it.
  function pilotHistory(id) {
    const c = current;
    return c.doc.races.slice().sort(raceOrder).map(race => {
      const rows = c.raceStandings(race), i = rows.findIndex(r => r.pilotId === id);
      return i < 0 ? null : { race, row: rows[i], place: i + 1, of: rows.length, format: c.raceFormat(race), laps: rows[i].laps.slice(1) };
    }).filter(Boolean);
  }

  // ---- pilot charts ---------------------------------------------------------------------------
  // Lines and grid are an SVG stretched to the plot box; text, dots and bars
  // are HTML placed by percentage on top. Text keeps the page's font size at
  // any width, which a scaled SVG cannot do. Every mark has a hover title, and
  // the heat table below is the table view.

  const pct = v => `${Math.max(0, Math.min(100, v)).toFixed(2)}%`;

  // A y scale over [lo, hi] lap times, padded so marks never touch the edges.
  function lapScale(values) {
    let lo = Math.min(...values), hi = Math.max(...values);
    if (hi - lo < 1000) { const mid = (hi + lo) / 2; lo = mid - 500; hi = mid + 500; }
    const pad = (hi - lo) * .1;
    return { ticks: [lo, (lo + hi) / 2, hi], y: t => (1 - (t - lo + pad) / (hi - lo + 2 * pad)) * 100 };
  }

  // A small label above a point, kept inside the box near either edge.
  const flag = (x, y, text, cls = "") => `<span class="ev-plot-flag${cls}${x > 85 ? " is-end" : x < 15 ? " is-start" : ""}" style="left:${pct(x)};top:${pct(y)}">${esc(text)}</span>`;

  function plot({ ticks, y, lines = "", marks = "", xLabels = [], aria, tall, tickText = t => current.fmt(t) }) {
    const grid = ticks.map(t => `<line x1="0" x2="100" y1="${y(t).toFixed(2)}" y2="${y(t).toFixed(2)}"/>`).join("");
    return `<div class="ev-plot${tall ? " is-tall" : ""}" role="img" aria-label="${esc(aria)}">
      <div class="ev-plot-y">${ticks.map(t => `<span style="top:${pct(y(t))}">${tickText(t)}</span>`).join("")}</div>
      <div class="ev-plot-area"><svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><g class="ev-plot-grid">${grid}</g>${lines}</svg>${marks}</div>
      <div class="ev-plot-x">${xLabels.map(l => `<span style="left:${pct(l.x)}">${esc(l.text)}</span>`).join("")}</div></div>`;
  }

  const polyline = (pts, cls) => pts.length > 1 ? `<polyline class="${cls}" vector-effect="non-scaling-stroke" points="${pts.map(p => `${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(" ")}"/>` : "";
  const dot = (p, cls, title) => `<span class="ev-plot-dot${cls}" style="left:${pct(p.x)};top:${pct(p.y)}" title="${esc(title)}"></span>`;
  const heatName = h => h.race.step != null ? `H${h.race.step + 1}` : "Extra";

  // Every lap across the event, one run of points per heat, best lap marked.
  function lapChart(history) {
    const laps = history.flatMap((h, heat) => h.laps.map((t, lap) => ({ t, heat, lap })));
    if (laps.length < 2) return `<p class="c5p-hint">Not enough laps for a chart yet.</p>`;
    const GAP = 1.5;
    let slot = 0;
    const xs = laps.map((p, i) => { if (i && p.heat !== laps[i - 1].heat) slot += GAP; return slot++; });
    const span = Math.max(1, slot - 1), inset = 2, x = i => inset + xs[i] / span * (100 - 2 * inset);
    const { ticks, y } = lapScale(laps.map(p => p.t));
    const best = laps.reduce((m, p, i) => p.t < laps[m].t ? i : m, 0);
    const at = i => ({ x: x(i), y: y(laps[i].t) });
    const lines = history.map((_, heat) => polyline(laps.map((p, i) => p.heat === heat ? at(i) : null).filter(Boolean), "ev-plot-line")).join("");
    const xLabels = history.map((h, heat) => {
      const idx = laps.map((p, i) => p.heat === heat ? i : -1).filter(i => i >= 0);
      return idx.length ? { x: (x(idx[0]) + x(idx[idx.length - 1])) / 2, text: heatName(h) } : null;
    }).filter(Boolean);
    const marks = laps.map((p, i) => dot(at(i), i === best ? " is-best" : "", `${raceTitle(history[p.heat].race)}, lap ${p.lap + 1}: ${current.fmt(p.t)}`)).join("")
      + flag(at(best).x, at(best).y, `Best ${current.fmt(laps[best].t)}`);
    return plot({ ticks, y, lines, marks, xLabels, tall: true, aria: `Lap times for every heat, best ${current.fmt(laps[best].t)}` });
  }

  // Best and average lap per heat: is the pilot getting quicker? The average
  // is context, so it is the neutral dashed line; both are named in the key.
  function progressChart(history) {
    const heats = history.filter(h => h.laps.length);
    if (heats.length < 2) return "";
    const avg = h => h.laps.reduce((a, t) => a + t, 0) / h.laps.length, bestOf = h => Math.min(...h.laps);
    const { ticks, y } = lapScale(heats.flatMap(h => [avg(h), bestOf(h)]));
    const x = i => 6 + i / (heats.length - 1) * 88;
    const best = heats.map((h, i) => ({ x: x(i), y: y(bestOf(h)) })), mean = heats.map((h, i) => ({ x: x(i), y: y(avg(h)) }));
    const marks = heats.map((h, i) => dot(mean[i], " is-context", `${raceTitle(h.race)}: average ${current.fmt(avg(h))}`)
      + dot(best[i], "", `${raceTitle(h.race)}: best ${current.fmt(bestOf(h))}`)).join("");
    const change = bestOf(heats[heats.length - 1]) - bestOf(heats[0]);
    return `<section class="ev-director-card ev-chart-card"><div class="ev-card-head"><h4>Heat to heat</h4>
        <span class="ev-plot-key"><span class="ev-key-best">Best lap</span><span class="ev-key-context">Average lap</span></span></div>
      ${plot({ ticks, y, lines: polyline(mean, "ev-plot-line is-context") + polyline(best, "ev-plot-line"), marks, xLabels: heats.map((h, i) => ({ x: x(i), text: heatName(h) })), aria: "Best and average lap in each heat" })}
      <p class="c5p-hint">Best lap ${Math.abs(change) < 5 ? "unchanged" : `${change < 0 ? "down" : "up"} ${(Math.abs(change) / 1000).toFixed(2)}s`} from the first heat to the last.</p></section>`;
  }

  // How the laps spread: a histogram of lap times. A tight, tall stack is a
  // consistent pilot; a long tail is laps lost to mistakes.
  function spreadChart(laps) {
    if (laps.length < 4) return "";
    const lo = Math.min(...laps), hi = Math.max(...laps);
    const bins = Math.max(4, Math.min(12, Math.round(Math.sqrt(laps.length) * 1.5)));
    const width = Math.max(1, (hi - lo) / bins), counts = Array(bins).fill(0);
    laps.forEach(t => counts[Math.min(bins - 1, Math.floor((t - lo) / width))]++);
    const top = Math.max(...counts);
    const bars = counts.map((n, i) => `<span class="ev-bar${n === top ? " is-peak" : ""}" style="height:${pct(n / top * 100)}" title="${current.fmt(lo + i * width)} to ${current.fmt(lo + (i + 1) * width)}: ${plural(n, "lap")}">${n === top ? `<b>${n}</b>` : ""}</span>`).join("");
    return `<section class="ev-director-card ev-chart-card"><div class="ev-card-head"><h4>Lap time spread</h4><span>${plural(laps.length, "lap")}</span></div>
      <div class="ev-bars" role="img" aria-label="Histogram of ${laps.length} lap times from ${current.fmt(lo)} to ${current.fmt(hi)}">${bars}</div>
      <div class="ev-bars-x"><span>${current.fmt(lo)}</span><span>${current.fmt(hi)}</span></div>
      <p class="c5p-hint">Faster laps on the left. Most laps fell between ${current.fmt(lo + counts.indexOf(top) * width)} and ${current.fmt(lo + (counts.indexOf(top) + 1) * width)}.</p></section>`;
  }

  // Every pilot's best lap on one line, this pilot picked out in colour and by name.
  function fieldChart(id) {
    const rows = [...current.stats().values()].filter(s => s.races && s.best != null).sort((a, b) => a.best - b.best);
    const me = rows.findIndex(r => r.pilotId === id);
    if (rows.length < 2 || me < 0) return "";
    const lo = rows[0].best, hi = rows[rows.length - 1].best, span = Math.max(1, hi - lo);
    const x = t => 4 + (t - lo) / span * 92;
    const dots = rows.map((r, i) => i === me ? "" : `<span class="ev-strip-dot" style="left:${pct(x(r.best))}" title="${esc(current.pilotName(r.pilotId))}: ${current.fmt(r.best)}"></span>`).join("")
      + `<span class="ev-strip-dot is-me" style="left:${pct(x(rows[me].best))}" title="${esc(current.pilotName(id))}: ${current.fmt(rows[me].best)}"></span>`;
    const gap = rows[me].best - lo;
    return `<section class="ev-director-card ev-chart-card"><div class="ev-card-head"><h4>Against the field</h4><span>Best lap, ${ordinal(me + 1)} of ${rows.length}</span></div>
      <div class="ev-strip-plot" role="img" aria-label="${esc(current.pilotName(id))} has the ${ordinal(me + 1)} best lap of ${rows.length} pilots">
        <div class="ev-strip-line"></div>${dots}${flag(x(rows[me].best), 62, current.pilotName(id), " is-me")}</div>
      <div class="ev-bars-x"><span>${current.fmt(lo)} fastest</span><span>${current.fmt(hi)}</span></div>
      <p class="c5p-hint">${me === 0 ? "The fastest lap of the event." : `${(gap / 1000).toFixed(2)}s off the fastest lap (${esc(current.pilotName(rows[0].pilotId))}).`}</p></section>`;
  }

  // Race flow: each pilot's gap to the leader at every lap of one heat, as in
  // Race History. The leader at a lap is the lowest elapsed time among the
  // pilots who reached it. Pilot colours identify the lines, named in the key
  // and at each line's end.
  function flowChart(race) {
    const rows = current.raceStandings(race).filter(r => r.laps.length);
    const n = Math.max(0, ...rows.map(r => r.laps.length)) - 1;
    if (rows.length < 2 || n < 1) return "";
    const elapsed = rows.map(r => r.laps.reduce((acc, t) => (acc.push((acc[acc.length - 1] || 0) + t), acc), []));
    const lead = Array.from({ length: n + 1 }, (_, i) => Math.min(...elapsed.map(e => e[i] ?? Infinity)));
    const gaps = elapsed.map(e => e.map((t, i) => t - lead[i]));
    const max = Math.max(1000, ...gaps.flat()) * 1.08;
    const y = g => 4 + g / max * 92, x = i => 3 + i / n * 88;
    const color = id => esc(pilotOf(id)?.color || "#888");
    const lines = rows.map((r, k) => `<polyline class="ev-plot-line" style="stroke:${color(r.pilotId)}" vector-effect="non-scaling-stroke" points="${gaps[k].map((g, i) => `${x(i).toFixed(2)},${y(g).toFixed(2)}`).join(" ")}"/>`).join("");
    const marks = rows.map((r, k) => gaps[k].map((g, i) => `<span class="ev-plot-dot is-small" style="left:${pct(x(i))};top:${pct(y(g))};background:${color(r.pilotId)}" title="${esc(current.pilotName(r.pilotId))}, ${i ? `lap ${i}` : "Gate 1"}: ${g < 5 ? "leading" : `+${(g / 1000).toFixed(2)}s`}"></span>`).join("")).join("");
    // End labels, nudged apart so close finishes stay readable.
    const ends = rows.map((r, k) => ({ id: r.pilotId, x: x(gaps[k].length - 1), y: y(gaps[k][gaps[k].length - 1]) })).sort((a, b) => a.y - b.y);
    ends.forEach((e, i) => { if (i && e.y - ends[i - 1].y < 11) e.y = ends[i - 1].y + 11; });
    const labels = ends.map(e => `<span class="ev-plot-end" style="left:${pct(e.x)};top:${pct(e.y)}">${esc(current.pilotName(e.id))}</span>`).join("");
    const ticks = [0, max / 2 / 1.08, max / 1.08];
    return `<div class="ev-flow"><div class="ev-card-head"><h4>Race flow</h4><span class="ev-plot-key">${rows.map(r => `<span class="ev-key-pilot" style="--c:${color(r.pilotId)}">${esc(current.pilotName(r.pilotId))}</span>`).join("")}</span></div>
      ${plot({ ticks, y, lines, marks: marks + labels, tickText: t => t < 5 ? "Leader" : `+${(t / 1000).toFixed(1)}s`, xLabels: Array.from({ length: n + 1 }, (_, i) => ({ x: x(i), text: i ? `Lap ${i}` : "Gate 1" })), aria: "Gap to the leader at each lap" })}
      <p class="c5p-hint">Time behind the leader at each lap, Gate 1 included. Lower down is further behind.</p></div>`;
  }

  // Every lap of the event, one row per pilot, most consistent first. Each
  // dot is a lap, the white dot their best, the tick their median. Laps far
  // slower than the field sit at the right edge as rings, so one crash does
  // not squash everyone else's laps.
  function renderConsistency() {
    const c = current;
    const pilots = [...c.stats().values()].filter(s => s.races).map(s => {
      const laps = pilotHistory(s.pilotId).flatMap(h => h.laps).filter(t => t > 0);
      if (laps.length < 2) return null;
      const sorted = [...laps].sort((a, b) => a - b), mean = laps.reduce((a, t) => a + t, 0) / laps.length;
      const sd = Math.sqrt(laps.reduce((a, t) => a + (t - mean) ** 2, 0) / (laps.length - 1));
      return { id: s.pilotId, laps, best: sorted[0], median: sorted[Math.floor(sorted.length / 2)], sd };
    }).filter(Boolean).sort((a, b) => a.sd - b.sd);
    if (!pilots.length) return `<p class="c5p-hint">Not enough laps yet.</p>`;
    const all = pilots.flatMap(p => p.laps).sort((a, b) => a - b);
    const lo = all[0], hi = Math.max(lo + 1000, all[Math.floor((all.length - 1) * .95)]);
    const x = t => 2 + Math.min(1, (t - lo) / (hi - lo)) * 96;
    const ticks = [0, .25, .5, .75, 1].map(f => lo + (hi - lo) * f);
    const rows = pilots.map(p => `<div class="ev-cons-row">
        <span class="ev-cons-name">${pilotLink(p.id)}</span>
        <span class="ev-cons-track">${ticks.map(t => `<i class="ev-cons-grid" style="left:${pct(x(t))}"></i>`).join("")}
          <i class="ev-cons-range" style="left:${pct(x(p.best))};width:${pct(x(Math.min(hi, Math.max(...p.laps))) - x(p.best))}"></i>
          ${p.laps.map(t => `<span class="ev-plot-dot is-small${t === p.best ? " is-best" : ""}${t > hi ? " is-out" : ""}" style="left:${pct(x(t))};top:50%" title="${esc(c.pilotName(p.id))}: ${c.fmt(t)}"></span>`).join("")}
          <i class="ev-cons-median" style="left:${pct(x(p.median))}" title="Median ${c.fmt(p.median)}"></i></span>
        <span class="ev-cons-sd">±${(p.sd / 1000).toFixed(2)}s</span></div>`).join("");
    return `<section class="ev-director-card ev-chart-card"><div class="ev-card-head"><h4>Consistency</h4><span>Every lap, most consistent first</span></div>
      <div class="ev-cons">${rows}<div class="ev-cons-row ev-cons-axis"><span></span><span class="ev-cons-track">${ticks.map(t => `<span style="left:${pct(x(t))}">${c.fmt(t)}</span>`).join("")}</span><span>Spread</span></div></div>
      <p class="c5p-hint">Each dot is a lap; the white dot is the pilot’s best and the tick their median. Spread is the standard deviation of their laps: smaller is more consistent. Rings at the right edge are laps slower than ${c.fmt(hi)}.</p></section>`;
  }

  function renderPilotResults(id) {
    const c = current, p = pilotOf(id);
    if (!p) { resultsPilot = null; return renderStandings(); }
    const history = pilotHistory(id), all = history.flatMap(h => h.laps), stat = c.stats().get(id) || {};
    const mean = all.length ? all.reduce((a, t) => a + t, 0) / all.length : null;
    const spread = all.length > 1 ? Math.sqrt(all.reduce((a, t) => a + (t - mean) ** 2, 0) / all.length) : null;
    const ranked = [...c.stats().values()].filter(s => s.races).sort(SORTS.best3), rank = ranked.findIndex(s => s.pilotId === id) + 1;
    const wins = history.filter(h => h.place === 1 && h.of > 1).length, podiums = history.filter(h => h.place <= 3 && h.of > 1).length;
    const groups = c.doc.groups.filter(g => g.pilotIds.includes(id)).map(g => g.name);
    const tile = (value, text, note = "") => `<div class="ev-stat-tile"><b>${value}</b><span>${text}</span>${note ? `<small>${note}</small>` : ""}</div>`;
    const heatRows = history.map(h => {
      const fastest = h.laps.length ? Math.min(...h.laps) : null;
      return `<tr><td>${esc(raceTitle(h.race))}</td><td>${ordinal(h.place)} of ${h.of}</td><td>${esc(c.resultText(h.row, h.format.win))}</td><td>${h.row.lapCount}</td><td>${c.fmt(h.row.best)}</td><td>${c.fmt(h.row.best3)}</td>
        <td class="ev-lap-list">${h.laps.map(t => `<span${t === fastest ? ' class="is-best"' : ""}>${c.fmt(t)}</span>`).join("") || "None"}</td></tr>`;
    }).join("");
    const others = [...c.stats().values()].filter(s => s.races).map(s => s.pilotId);
    return `<div class="ev-pilot-view">
      <div class="ev-pilot-view-head">${button("pilot-back", "← All results", 'class="c5p-btn c5p-small"')}
        <span class="ev-dot ev-dot-big" style="--c:${esc(p.color)}"></span><h3>${esc(p.name || "Pilot")}</h3>
        <span class="c5p-hint">${esc([groups.join(", "), rank ? `${ordinal(rank)} overall by best ${c.consecutive}` : ""].filter(Boolean).join(" · "))}</span>
        <label class="ev-inline-field ev-pilot-pick">Pilot<select class="c5p-mini" data-ui-results-pilot>${others.map(pid => `<option value="${pid}"${pid === id ? " selected" : ""}>${esc(c.pilotName(pid))}</option>`).join("")}</select></label></div>
      ${history.length ? `<div class="ev-stat-tiles">
        ${tile(c.fmt(stat.best), "Best lap")}${tile(c.fmt(stat.best3), `Best ${c.consecutive} in a row`)}${tile(c.fmt(mean), "Average lap")}
        ${tile(spread == null ? "–" : `±${(spread / 1000).toFixed(2)}s`, "Consistency", "Spread of lap times")}
        ${tile(history.length, history.length === 1 ? "Heat" : "Heats", plural(all.length, "lap"))}${tile(`${wins} / ${podiums}`, "Wins / podiums")}
        ${tile(eloText(stat.elo != null ? stat : { pilotId: id, elo: c.elo.start }), "Elo rating")}</div>
      <section class="ev-director-card ev-chart-card"><div class="ev-card-head"><h4>Lap times</h4><span>Every lap, heat by heat</span></div>${lapChart(history)}</section>
      <div class="ev-chart-grid">${progressChart(history)}${spreadChart(all)}${fieldChart(id)}</div>
      <section class="ev-director-card"><h4>Heat by heat</h4><div class="ev-table-scroll"><table class="ev-table ev-results-table ev-pilot-heats">
        <tr><th>Heat</th><th>Place</th><th>Result</th><th>Laps</th><th>Best lap</th><th>Best ${c.consecutive}</th><th>Lap times</th></tr>${heatRows}</table></div></section>`
        : `<section class="ev-director-card"><p>${esc(p.name || "This pilot")} has no results yet.</p></section>`}
    </div>`;
  }

  function renderHeatResults() {
    const c = current, d = c.doc, seq = c.sequence();
    const races = d.races.slice().sort(raceOrder)
      .filter(r => !resultsGroup || String(r.groupId) === resultsGroup);
    const filter = `<label class="ev-inline-field">Group<select class="c5p-mini" data-ui-results-group><option value="">All groups</option>${d.groups.filter(g => d.races.some(r => r.groupId === g.id)).map(g => `<option value="${g.id}"${String(g.id) === resultsGroup ? " selected" : ""}>${esc(g.name)}</option>`).join("")}</select></label>`;
    const items = races.map(race => {
      const format = c.raceFormat(race), rows = c.raceStandings(race);
      const title = raceTitle(race, seq);
      const when = race.timestamp ? new Date(race.timestamp * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "";
      return `<article class="ev-heat-result">
        <div class="ev-heat-result-head"><div><strong>${esc(title)}</strong><small>${esc([when, format.name, c.winLabel(format.win)].filter(Boolean).join(" · "))}</small></div>
          <ol class="ev-podium-mini">${rows.slice(0, 3).map((r, i) => `<li class="ev-place-${i + 1}"><span class="ev-rank">${ordinal(i + 1)}</span>${pilotLink(r.pilotId)} <small>${esc(c.resultText(r, format.win))}</small></li>`).join("")}</ol></div>
        <details><summary>Full result and race flow</summary><div class="ev-table-scroll">${resultRows(rows, format.win)}</div>${flowChart(race)}
          <button type="button" class="c5p-btn ev-danger" data-act="del-race" data-race="${race.id}"${current.running ? " disabled" : ""}>Remove this result…</button></details></article>`;
    }).join("");
    return `<div class="ev-results-bar">${filter}<span class="c5p-hint">${plural(races.length, "result")}, in schedule order.</span></div>${items || `<p class="c5p-hint">No results for this group yet.</p>`}`;
  }

  function renderResults() {
    const c = current, d = c.doc, none = !d.races.length;
    const on = key => resultsPilot == null && resultsTab === key;
    const tab = (key, text) => `<button type="button" class="ev-seg${on(key) ? " is-on" : ""}" data-ui-act="results-tab" data-tab="${key}" aria-pressed="${on(key)}">${text}</button>`;
    const body = none ? `<section class="ev-director-card"><h3>No results yet</h3><p>Finished heats appear here with standings for the whole event, each group and every heat.</p>${primary("run", "Go to Run event")}</section>`
      : resultsPilot != null ? renderPilotResults(resultsPilot) : resultsTab === "groups" ? renderGroupResults() : resultsTab === "heats" ? renderHeatResults() : resultsTab === "consistency" ? renderConsistency() : renderStandings();
    return `<div class="ev-results-head"><div class="ev-segs ev-results-tabs" role="group" aria-label="Results view">${tab("standings", "Standings")}${tab("groups", "By group")}${tab("heats", "By heat")}${tab("consistency", "Consistency")}</div>
        <div class="ev-actions"><button type="button" class="c5p-btn" data-act="export-results-report"${none ? " disabled" : ""} title="A page to print or share: leaderboard, groups and every heat">Printable report</button>
          <button type="button" class="c5p-btn" data-act="export-results-csv"${none ? " disabled" : ""} title="Every heat's result, one row per pilot">CSV</button></div></div>
      ${body}`;
  }

  // ---- page -----------------------------------------------------------------------------------

  function render(c) {
    current = c;
    const d = c.doc;
    const activeKey = JSON.stringify([d.active?.groupId, d.active?.step]);
    if (presentedActive !== activeKey) selectedStep = null;
    presentedActive = activeKey;
    if (rerun && (c.running || rerun.step >= c.sequence().length)) rerun = null;
    if (prefs.layout === "full-page") {
      return `${renderReview()}<div class="c5p-main ev-main ev-full-page">
        <div class="c5p-left">${c.renderHeats()}${c.renderGroups()}${prefs.standings ? c.renderLeaderboard() : ""}</div>
        <div class="ev-side">${c.renderPilots()}</div>
      </div>${c.renderFormats()}${renderWorkflow()}`;
    }
    if (!d.pilots.length && !d.races.length && view === "run") view = "setup";
    const navigation = `<div class="ev-director-top"><nav class="ev-director-tabs" aria-label="Event pages">${Object.entries({ run: "Run event", setup: "Pilots & setup", results: "Results" }).map(([key, text]) => button(key, text, `aria-pressed="${view === key}"`)).join("")}</nav>
      ${topRight(c)}</div>`;
    const review = view !== "run" ? renderReview() : "";
    const content = view === "setup" ? renderSetup() : view === "results" ? renderResults() : renderRun();
    if (typeof setTimeout === "function") setTimeout(revealSelected, 0);
    return `${navigation}${review}${content}`;
  }

  // Progress and the Event menu, shared by the Club pages and the Node Editor.
  // The Node Editor has no race card, so its menu also opens Re-run.
  function topRight(c, node) {
    const d = c.doc, seq = c.sequence(), completed = seq.filter((_, i) => c.raceOfStep(i)).length;
    const pct = seq.length ? Math.round(completed / seq.length * 100) : 0;
    const item = (attrs, text) => `<button type="button" role="menuitem" ${attrs}>${text}</button>`;
    return `<div class="ev-top-right">${seq.length ? `<div class="ev-progress" role="img" aria-label="${completed} of ${seq.length} heats raced"><span><b>${completed}</b> of ${seq.length} heats raced</span><span class="ev-progress-bar"><span style="width:${pct}%"></span></span></div>` : ""}
        <details class="ev-menu"><summary class="c5p-btn" aria-haspopup="menu">Event <svg viewBox="0 0 10 6" aria-hidden="true"><path d="M1 1l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.6"/></svg></summary>
          <div class="ev-menu-list" role="menu">
            ${node ? item(`data-ui-act="rerun-open" data-ui-step="${lastRoundStart(seq)}"${c.running || d.schedule.reviewRaceId || !seq.length ? " disabled" : ""}`, "Re-run heats…<small>Add heats to the end of the schedule</small>") : ""}
            ${item(`data-ui-act="restart-event"${c.running || !(d.races.length || d.schedule.pos) ? " disabled" : ""}`, "Restart event…<small>Clear results, back to Heat 1</small>")}
            ${item('data-act="export-event"', "Export event<small>Pilots, plan and results as a file</small>")}
            ${item('data-act="import-event"', "Import event…<small>Replaces this event</small>")}
            ${item('data-act="reload-event"', "Reload from gate")}
            ${item('data-act="new-event" class="ev-menu-danger"', "New event…<small>Remove everything</small>")}
          </div></details></div>`;
  }

  // The Node Editor page: Plan (the canvas), Run and Results tabs. Run and
  // Results are the same pages the Club style shows.
  function renderNode(c) {
    current = c;
    const d = c.doc, activeKey = JSON.stringify([d.active?.groupId, d.active?.step]);
    if (presentedActive !== activeKey) selectedStep = null;
    presentedActive = activeKey;
    if (rerun && (c.running || rerun.step >= c.sequence().length)) rerun = null;
    const tab = (key, text) => `<button type="button" class="c5p-btn" data-ui-act="node-view" data-view="${key}" aria-pressed="${nodeView === key}">${text}</button>`;
    // The Run page shows review and re-run in its own race card.
    const run = nodeView === "run";
    const top = `<div class="ev-director-top ev-node-top"><nav class="ev-director-tabs" aria-label="Event pages">${tab("plan", "Plan")}${tab("run", "Run")}${tab("results", "Results")}</nav>${topRight(c, true)}</div>
      ${run ? "" : renderReview()}${rerun && !run ? `<section class="ev-director-card ev-node-rerun">${renderRerun(true)}</section>` : ""}`;
    if (run && typeof setTimeout === "function") setTimeout(revealSelected, 0);
    return { top, page: run ? renderRun() : nodeView === "results" ? renderResults() : "" };
  }

  // Keep the selected heat in view inside the scrolling schedule.
  function revealSelected() {
    const list = document.querySelector("#eventPanel .ev-schedule-list, #eventPanel .ev-strip-list");
    const item = list?.querySelector(".ev-selected") || list?.querySelector(".is-live, .is-next");
    if (!list || !item || typeof item.offsetTop !== "number") return;
    const vertical = list.classList.contains("ev-schedule-list");
    const start = vertical ? item.offsetTop - list.offsetTop : item.offsetLeft - list.offsetLeft;
    const size = vertical ? list.clientHeight : list.clientWidth, span = vertical ? item.offsetHeight : item.offsetWidth;
    const pos = vertical ? list.scrollTop : list.scrollLeft;
    if (start < pos || start + span > pos + size) list[vertical ? "scrollTop" : "scrollLeft"] = Math.max(0, start - size / 3);
  }

  function handleChange(t) {
    const d = t.dataset;
    if (d.uiRounds != null) { rounds = Math.max(1, Math.min(50, Math.floor(+t.value) || 3)); t.value = rounds; return true; }
    if (d.uiOrder != null) { orderKind = t.value === "each" ? "each" : "rotate"; return true; }
    if (d.uiRerunCount != null && rerun) { rerun.count = Math.max(1, Math.min(50, Math.floor(+t.value) || 1)); current.render(); return true; }
    if (d.uiRerunStep != null && rerun) { rerun.step = Math.max(0, +t.value || 0); current.render(); return true; }
    if (d.uiResultsGroup != null) { resultsGroup = t.value; current.render(); return true; }
    if (d.uiResultsPilot != null) { resultsPilot = +t.value; current.render(); return true; }
    if (d.uiPick != null) { if (t.checked) picked.add(+d.uiPick); else picked.delete(+d.uiPick); current.render(); return true; }
    if (d.uiPickAll != null) { picked.clear(); if (t.checked) current.doc.pilots.forEach(p => picked.add(p.id)); current.render(); return true; }
    if (d.uiCheck != null) {
      const group = groupOf(+d.uiGroup), p = pilotOf(+d.uiCheck);
      if (group && p) { const key = checkKey(group, p); if (t.checked) checks.add(key); else checks.delete(key); }
      return true;
    }
    return false;
  }

  function handleClick(btn) {
    if (!btn?.dataset.uiAct || !current) return false;
    const c = current, action = btn.dataset.uiAct;
    if (btn.disabled) return true;
    // The Node Editor has Plan in place of Pilots & setup.
    if (["run", "setup", "results"].includes(action) && prefs.preset === "node") { nodeView = action === "setup" ? "plan" : action; if (action === "run") selectedStep = null; }
    else if (["run", "setup", "results"].includes(action)) { view = action; if (action === "run") selectedStep = null; }
    else if (action === "setup-section") section = btn.dataset.uiSection;
    else if (action === "select-race") { selectedStep = +btn.dataset.uiStep; if (rerun && rerun.step !== selectedStep) rerun = null; }
    else if (action === "prepare") {
      const step = +btn.dataset.uiStep;
      if (c.raceOfStep(step) && !confirm("Prepare this completed race again? Its saved results will be kept, and the new result is recorded for the same heat. To add heats instead, use Re-run from here.")) return true;
      c.loadStep(step); return true;
    }
    else if (action === "skip") { c.skipStep(+btn.dataset.uiStep); selectedStep = null; }
    else if (action === "rerun-open") {
      openRerun(+btn.dataset.uiStep);
      // On the Run page the form opens in that heat's race card.
      if (prefs.preset === "node" && nodeView === "run") selectedStep = +btn.dataset.uiStep;
    }
    else if (action === "rerun-cancel") rerun = null;
    else if (action === "rerun-confirm") {
      const first = rerun ? c.rerunFrom(rerun.step, rerun.count) : null;
      rerun = null;
      if (first != null) selectedStep = first;
    }
    else if (action === "confirm-results") { c.confirmResults(); return true; }
    else if (action === "refresh-review") { c.refreshReviewRace().catch(error => alert(error.message)); return true; }
    else if (action === "live-race") { document.getElementById("nav-link-race")?.click(); return true; }
    else if (action === "calibration") { document.getElementById("nav-link-calib")?.click(); return true; }
    else if (action === "history") { document.getElementById("nav-link-history")?.click(); return true; }
    else if (action === "bulk-pilots") {
      if (c.doc.schedule.reviewRaceId) return true;
      const input = document.getElementById("evBulkPilots");
      const names = (input?.value || "").split(/\r?\n/).map(n => n.trim().slice(0, 20)).filter(Boolean);
      if (!names.length) return true;
      c.addPilots(names); c.save();
    }
    else if (action === "build-schedule") c.buildSchedule(rounds, orderKind);
    else if (action === "rounds-step") rounds = Math.max(1, Math.min(50, rounds + +btn.dataset.d));
    else if (action === "set-order") orderKind = btn.dataset.kind === "each" ? "each" : "rotate";
    else if (action === "group-size") { c.doc.groupSize = Math.max(2, Math.min(8, +btn.dataset.size || 4)); c.save(); }
    else if (action === "format-win" || action === "format-countdown") {
      const f = c.doc.formats.find(x => x.id === +btn.dataset.id);
      if (!f) return true;
      if (action === "format-countdown") f.countdown = +btn.dataset.value ? 1 : 0;
      else {
        f.win = btn.dataset.win;
        // A sensible limit for the new kind of race, so it can finish.
        if (f.win === "first_to" && !(f.maxLaps > 0)) f.maxLaps = 3;
        if (f.win !== "first_to" && !(f.timeLimitS > 0)) f.timeLimitS = 120;
      }
      c.save();
    }
    else if (action === "results-tab") { resultsTab = btn.dataset.tab; resultsPilot = null; }
    else if (action === "pilot-view") { resultsPilot = +btn.dataset.id; view = "results"; nodeView = "results"; }
    else if (action === "node-view") { nodeView = ["run", "results"].includes(btn.dataset.view) ? btn.dataset.view : "plan"; if (nodeView !== "results") resultsPilot = null; if (nodeView === "run") selectedStep = null; }
    else if (action === "pilot-back") resultsPilot = null;
    else if (action === "results-sort") leaderSort = SORTS[btn.dataset.key] ? btn.dataset.key : "best";
    else if (action === "preset-retry") { templatesError = ""; saved = null; }
    else if (action === "toggle-build") { buildOpen = !btn.closest("details")?.open; return true; }
    else if (action === "setup-view") { prefs.setupAll = btn.dataset.view === "all"; persist(); return true; }
    else if (action === "pilot-lock") {
      const p = pilotOf(+btn.dataset.id);
      if (!p) return true;
      p.lockFreq = !p.lockFreq;
      if (!p.lockFreq) delete p.lockFreq;
      c.save();
    }
    else if (action === "pilots-delete" || action === "pilots-clear") {
      const ids = action === "pilots-clear" ? c.doc.pilots.map(p => p.id) : [...picked];
      const raced = ids.filter(id => c.doc.races.some(r => r.results.some(x => x.pilotId === id))).length;
      if (!ids.length || !confirm(`Remove ${action === "pilots-clear" ? "all " : ""}${plural(ids.length, "pilot")} from the event and its groups?${raced ? ` ${raced} of them ${raced === 1 ? "has" : "have"} results, which stay in the results.` : ""}`)) return true;
      const problem = c.deletePilots(ids);
      if (problem) c.setNote(problem); else picked.clear();
    }
    else if (action === "restart-event") {
      if (!confirm(`Restart the event? ${plural(c.doc.races.length, "result")} will be cleared and the schedule goes back to Heat 1. Pilots, groups and the heat order stay, and Race History keeps every saved race. Export the event first if you want to keep its results.`)) return true;
      const problem = c.restartEvent();
      if (problem) c.setNote(problem);
      selectedStep = null; rerun = null;
    }
    else if (action.startsWith("preset-")) { presetAction(action, btn); return true; }
    else return false;
    c.render(); return true;
  }

  const settings = document.getElementById("eventDirectorPreferences");
  if (settings) {
    settings.addEventListener("change", e => changePreference(e.target));
    settings.addEventListener("click", e => {
      const card = e.target.closest('[data-ui-act="set-preset"], [data-ui-act="set-layout"]');
      if (card) {
        if (card.dataset.uiAct === "set-preset") setPreset(card.dataset.value);
        else prefs.layout = card.dataset.value;
        persist();
        return;
      }
      if (e.target.closest('[data-ui-act="reset-preferences"]') && PRESETS[prefs.preset]) {
        prefs = { ...prefs, ...PRESETS[prefs.preset] }; persist();
      }
    });
    syncSettings();
  }
  return { render, renderNode, nodePage: () => nodeView !== "plan",
    openRerun: step => { if (current) openRerun(step); }, handleChange, handleClick, statistics: () => prefs.details, fullPage: () => prefs.layout === "full-page", nodeEditor: () => prefs.preset === "node",
    select: step => { selectedStep = step; }, resetEvent: () => { view = "run"; nodeView = "plan"; section = null; selectedStep = null; rerun = null; resultsPilot = null; checks.clear(); picked.clear(); } };
})();
