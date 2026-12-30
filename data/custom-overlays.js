// Configuration > Streaming & overlays > Custom overlays.
//
// The user's own OBS pages, stored on the gate's SD card in
// /overlays/<name>/ and served at /custom/<name>/. An overlay is an
// index.html plus any CSS, scripts, images or fonts it uses, uploaded one
// file at a time (POST /api/overlays?name=&file=, raw body). Styles are the
// osd-* rules in settings-ui.css.
(function () {
  "use strict";

  // Must match overlayMime() in webserver.cpp.
  const TYPES = ["html", "htm", "css", "js", "mjs", "json", "png", "jpg", "jpeg", "gif", "webp", "svg",
    "woff", "woff2", "ttf", "otf", "mp3", "wav", "ogg", "mp4", "webm", "txt"];
  const NAME_RE = /^[A-Za-z0-9_-][A-Za-z0-9 _-]{0,38}[A-Za-z0-9_-]$|^[A-Za-z0-9_-]$/;
  const FILE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

  let state = { sd: true, maxFileBytes: 1048576, maxFiles: 40, maxCount: 16, overlays: [] };
  let busy = false;

  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const urlOf = (name) => location.origin + "/custom/" + encodeURIComponent(name) + "/";
  const kb = (n) => (n >= 1048576 ? (n / 1048576).toFixed(1) + " MB" : Math.max(1, Math.ceil(n / 1024)) + " KB");
  const copy = (text, button) => (window.BroadcastSettings && window.BroadcastSettings.copy ? window.BroadcastSettings.copy(text, button) : null);

  const icon = `<svg class="osd-svg" viewBox="0 0 120 56" aria-hidden="true"><rect x="8" y="6" width="104" height="44" rx="2" fill="currentColor" opacity="0.1"/>
    <path d="M44 20l-9 8 9 8M76 20l9 8-9 8" fill="none" stroke="var(--cfg-accent)" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>
    <path d="M64 17l-8 22" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" opacity="0.7"/></svg>`;

  function render(host) {
    host.innerHTML = `<p class="osd-note">Your own overlay pages, stored on the gate's SD card. An overlay is a folder with an <b>index.html</b> and any CSS, scripts, images or fonts it uses. It can read the race from the gate's API without any setup. Start from the <a href="/overlay-starter.html" download="index.html">starter overlay</a>, which lists pilots, laps and best laps.</p>
      <div class="osd-cards osd-cards-3" data-co-list><span class="osd-note">Loading overlays...</span></div>
      <div class="osd-panel osd-co-add">
        <div class="osd-panel-h">Add or update an overlay</div>
        <div class="osd-co-form">
          <label class="osd-co-name"><span>Name</span><input type="text" maxlength="40" placeholder="My overlay" data-co-name></label>
          <label class="osd-upload-btn"><input type="file" webkitdirectory multiple hidden data-co-pick="folder"><span>Choose folder</span></label>
          <label class="osd-upload-btn osd-upload-alt"><input type="file" multiple hidden data-co-pick="files"><span>Choose files</span></label>
        </div>
        <p class="osd-note">Choosing a folder fills in its name. Files with the same name replace the ones already there. Up to ${state.maxFiles} files of 1 MB each; subfolders are flattened.</p>
        <span class="osd-upload-msg" data-co-msg role="status"></span>
        <p class="osd-note osd-co-trust">Overlays run on the gate like its own pages, so they can do anything the web interface can, including starting races and changing settings. Only upload overlays you trust.</p>
      </div>`;
    load(host);
  }

  async function load(host) {
    const list = host.querySelector("[data-co-list]");
    try {
      const r = await fetch("/api/overlays", { cache: "no-store" });
      if (!r.ok) throw new Error("HTTP " + r.status);
      state = await r.json();
    } catch (e) {
      list.innerHTML = '<span class="osd-note">Custom overlays need firmware 1.9.1 or later.</span>';
      setEnabled(host, false);
      return;
    }
    setEnabled(host, !!state.sd);
    if (!state.sd) {
      list.innerHTML = '<span class="osd-warn">Insert an SD card to add custom overlays.</span>';
      return;
    }
    if (!state.overlays.length) {
      list.innerHTML = '<span class="osd-note">No custom overlays yet.</span>';
      return;
    }
    list.innerHTML = state.overlays.map((o) => `<div class="osd-card osd-single-card" data-co="${esc(o.name)}">
      <div class="osd-card-art">${icon}</div>
      <div class="osd-card-head"><strong>${esc(o.name)}</strong><span class="osd-pill">${o.files.length} file${o.files.length === 1 ? "" : "s"}, ${kb(o.bytes)}</span></div>
      <small>${o.index ? esc(o.files.join(", ")) : '<span class="osd-warn">No index.html, so this overlay has no page to open.</span>'}</small>
      <div class="osd-single-actions osd-co-actions">
        <button type="button" class="cfg-primary" data-co-act="copy"${o.index ? "" : " disabled"}>Copy URL</button>
        <button type="button" data-co-act="open"${o.index ? "" : " disabled"}>Open</button>
        <button type="button" data-co-act="update">Update</button>
        <button type="button" data-co-act="delete" class="osd-co-del">Delete</button>
      </div></div>`).join("");
  }

  function setEnabled(host, on) {
    host.querySelectorAll(".osd-co-add .osd-upload-btn").forEach((b) => b.classList.toggle("is-disabled", !on));
    const name = host.querySelector("[data-co-name]");
    if (name) name.disabled = !on;
  }

  function say(host, text, bad) {
    const msg = host.querySelector("[data-co-msg]");
    if (!msg) return;
    msg.textContent = text;
    msg.classList.toggle("is-bad", !!bad);
  }

  // Folder names from the browser often hold characters the gate refuses.
  const cleanName = (s) => s.replace(/[^A-Za-z0-9 _-]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 40).trim();

  // Picks what will be uploaded: supported types only, flattened to their
  // base name, index.html first so a half-finished upload is already usable.
  function plan(files) {
    const keep = new Map();
    const skipped = [];
    for (const f of files) {
      const base = f.name;
      const ext = (base.split(".").pop() || "").toLowerCase();
      if (base.startsWith(".")) continue;  // .DS_Store and friends
      if (!TYPES.includes(ext) || !FILE_RE.test(base) || base.includes("..")) { skipped.push(base); continue; }
      if (f.size > state.maxFileBytes) { skipped.push(base + " (over 1 MB)"); continue; }
      // In a folder upload, a file in the top folder wins over a nested one.
      const depth = (f.webkitRelativePath || base).split("/").length;
      const prev = keep.get(base);
      if (!prev || depth < prev.depth) keep.set(base, { file: f, depth });
    }
    const list = [...keep.values()].map((v) => v.file);
    list.sort((a, b) => (b.name === "index.html") - (a.name === "index.html"));
    return { list, skipped };
  }

  async function upload(host, name, files) {
    if (busy) return;
    if (!NAME_RE.test(name)) { say(host, "Use a name of 1 to 40 letters, numbers, spaces, - or _.", true); return; }
    const { list, skipped } = plan(files);
    if (!list.length) { say(host, "No supported files found" + (skipped.length ? ": skipped " + skipped.join(", ") : "."), true); return; }
    const existing = state.overlays.find((o) => o.name === name);
    if (!existing && !list.some((f) => f.name === "index.html")) {
      say(host, "A new overlay needs an index.html.", true);
      return;
    }
    busy = true;
    let failed = "";
    for (let i = 0; i < list.length; ++i) {
      const f = list[i];
      say(host, `Uploading ${i + 1} of ${list.length}: ${f.name}`);
      try {
        const r = await fetch("/api/overlays?name=" + encodeURIComponent(name) + "&file=" + encodeURIComponent(f.name),
          { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: f });
        if (!r.ok) {
          let error = "HTTP " + r.status;
          try { error = (await r.json()).error || error; } catch (e) { /* plain text */ }
          failed = f.name + ": " + error;
          break;
        }
      } catch (e) {
        failed = f.name + ": upload failed";
        break;
      }
    }
    busy = false;
    if (failed) say(host, failed, true);
    else say(host, `Saved ${list.length} file${list.length === 1 ? "" : "s"} to "${name}".` + (skipped.length ? " Skipped: " + skipped.join(", ") : ""), !!skipped.length);
    await load(host);
  }

  async function remove(host, name) {
    if (!window.confirm(`Delete the overlay "${name}" and all its files from the SD card?`)) return;
    try {
      const r = await fetch("/api/overlays?name=" + encodeURIComponent(name), { method: "DELETE" });
      if (!r.ok) {
        let error = "HTTP " + r.status;
        try { error = (await r.json()).error || error; } catch (e) { /* plain text */ }
        say(host, error, true);
      } else say(host, `Deleted "${name}".`);
    } catch (e) {
      say(host, "Could not reach the gate.", true);
    }
    await load(host);
  }

  function onClick(host, e) {
    const act = e.target.closest && e.target.closest("[data-co-act]");
    if (!act) return;
    const name = act.closest("[data-co]").dataset.co;
    const what = act.dataset.coAct;
    if (what === "copy") copy(urlOf(name), act);
    else if (what === "open") window.open(urlOf(name), "_blank");
    else if (what === "delete") remove(host, name);
    else if (what === "update") {
      const input = host.querySelector("[data-co-name]");
      input.value = name;
      input.focus();
      say(host, `Choose a folder or files to update "${name}".`);
    }
  }

  function onChange(host, e) {
    const pick = e.target.dataset && e.target.dataset.coPick;
    if (!pick) return;
    const files = Array.from(e.target.files || []);
    e.target.value = "";
    if (!files.length) return;
    const input = host.querySelector("[data-co-name]");
    if (pick === "folder" && !input.value.trim()) {
      const top = (files[0].webkitRelativePath || "").split("/")[0];
      input.value = cleanName(top);
    }
    upload(host, input.value.trim(), files);
  }

  function init() {
    const host = document.getElementById("osdCustomHost");
    if (!host || host.dataset.ready) return;
    host.dataset.ready = "1";
    render(host);
    host.addEventListener("click", (e) => onClick(host, e));
    host.addEventListener("change", (e) => onChange(host, e));
  }

  window.CustomOverlays = { init, plan: (files) => plan(files) };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
