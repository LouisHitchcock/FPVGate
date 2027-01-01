/* Gate LED controllers.
 *
 * Connections > LED controllers: the list of controllers (other gates' LED
 * boxes, WLED, ...), Find devices and a test Flash.
 * LEDs & gate control > Gate LED controllers: the master switch, which race
 * events each controller lights up for, and manual colour/effect control.
 *
 * Both views share one state loaded from GET /webhooks. Every send is queued
 * on the gate, so a missing controller never holds up this page. */
const GateLeds = (() => {
  const $ = (id) => document.getElementById(id);
  const EV = { start: 1, stop: 2, lap: 4, leader: 8 };
  const NAME_MAX = 11; // laptimer_config_t::webhookNames is 12 bytes
  const EFFECTS = ["off", "solid", "rainbow", "fade", "pulse", "sparkle"];

  let data = null; // last GET /webhooks
  let finder = null; // {state, devices, error}
  let lightOpen = null; // ip, or "all"
  let armed = null; // ip armed for removal
  let renaming = null; // ip being renamed
  let poll = null;
  let finderPoll = null;
  const lightValues = {}; // ip -> {effect,color,brightness,speed}

  const t = (key, fallback, vars) => {
    let s = fallback;
    if (typeof i18n !== "undefined") {
      const v = i18n.t("settings.controllers." + key, vars || {});
      if (v && v !== "settings.controllers." + key) s = v;
    }
    if (vars) for (const [k, v] of Object.entries(vars)) s = s.replace(new RegExp("\\{\\{?" + k + "\\}?\\}", "g"), v);
    return s;
  };
  const esc = (v) =>
    String(v == null ? "" : v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const label = (d) => (d.name ? d.name : d.ip);
  const ago = (ms) => {
    if (ms == null) return "";
    const s = Math.round(ms / 1000);
    if (s < 5) return t("just_now", "just now");
    if (s < 90) return t("secs_ago", "{n} s ago", { n: s });
    const m = Math.round(s / 60);
    if (m < 90) return t("mins_ago", "{n} min ago", { n: m });
    return t("hours_ago", "{n} h ago", { n: Math.round(m / 60) });
  };

  function toast(msg, bad) {
    let el = $("glToast");
    if (!el) {
      el = document.createElement("div");
      el.id = "glToast";
      el.className = "gl-toast";
      el.setAttribute("role", "status");
      (document.getElementById("settingsModal") || document.body).appendChild(el);
    }
    el.textContent = msg;
    el.classList.toggle("bad", !!bad);
    el.classList.add("on");
    clearTimeout(el._t);
    el._t = setTimeout(() => el.classList.remove("on"), 2200);
  }

  async function post(url, params) {
    const r = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(params || {}).toString(),
    });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(body.message || "HTTP " + r.status);
    return body;
  }

  async function refresh() {
    try {
      const r = await fetch("/webhooks", { cache: "no-store" });
      if (!r.ok) throw new Error("HTTP " + r.status);
      data = await r.json();
      if (!Array.isArray(data.devices)) {
        // Older firmware: only IPs
        data.devices = (data.webhooks || []).map((ip) => ({ ip, name: "", events: 15, state: "unknown" }));
      }
    } catch (e) {
      console.warn("[GateLeds] load failed:", e);
      if (!data) data = { enabled: false, devices: [], network: null, error: true };
    }
    render();
  }

  // ---------- network status ----------
  function networkLine() {
    const n = data && data.network;
    if (!n) return "";
    const parts = [];
    if (n.hotspot) {
      const c = n.hotspotClients || 0;
      parts.push(
        t("net_hotspot", "Gate hotspot <b>{ssid}</b> · {n} connected", { ssid: esc(n.hotspotSsid || ""), n: c })
      );
    }
    if (n.wifi) parts.push(t("net_wifi", "Wi-Fi <b>{ssid}</b> · gate is {ip}", { ssid: esc(n.wifiSsid || ""), ip: esc(n.wifiIp || "") }));
    if (n.ethernet) parts.push(t("net_eth", "Ethernet connected"));
    if (!n.ready) {
      const why = n.hotspot && !n.wifi
        ? t("net_none_hotspot", "Nothing is connected to the gate's hotspot. Controllers have to join <b>{ssid}</b> before the gate can reach them.", { ssid: esc(n.hotspotSsid || "") })
        : t("net_none", "The gate isn't on a network the controllers can reach yet.");
      return `<div class="gl-status warn"><i class="gl-dot warn"></i><span>${why}${parts.length ? "<br><small>" + parts.join(" · ") + "</small>" : ""}</span></div>`;
    }
    const hint = n.hotspot && !n.wifi
      ? t("net_hint_hotspot", "Controllers on the hotspot get addresses like 192.168.4.x.")
      : t("net_hint_wifi", "Controllers must be on the same network as the gate.");
    return `<div class="gl-status"><i class="gl-dot ok"></i><span>${parts.join(" · ")}<br><small>${hint}</small></span></div>`;
  }

  function stateText(d) {
    switch (d.state) {
      case "ok":
        return { dot: "ok", text: t("st_ok", "Answered {ago}", { ago: ago(d.okAgoMs) }) };
      case "backoff":
        return { dot: "bad", text: t("st_backoff", "Not answering. Race events skip it for 30 s, then try again.") };
      case "fail":
        return {
          dot: "bad",
          text: d.lastCode > 0
            ? t("st_fail_code", "Answered with an error (HTTP {code}) {ago}", { code: d.lastCode, ago: ago(d.failAgoMs) })
            : t("st_fail", "Didn't answer {ago}", { ago: ago(d.failAgoMs) }),
        };
      default:
        return { dot: "idle", text: t("st_unknown", "Not tried yet. Press Flash to check it.") };
    }
  }

  // ---------- Connections > LED controllers ----------
  function renderControllers() {
    const mount = $("ledControllersMount");
    if (!mount) return;
    const list = (data && data.devices) || [];
    const rows = list.length
      ? list
          .map((d) => {
            const st = stateText(d);
            const name = renaming === d.ip
              ? `<input type="text" class="gl-rename" maxlength="${NAME_MAX}" value="${esc(d.name)}" placeholder="${esc(t("name_placeholder", "Name, e.g. Start gate"))}" data-ip="${esc(d.ip)}" aria-label="${esc(t("rename", "Rename"))}">`
              : `<button type="button" class="gl-name" data-act="rename" data-ip="${esc(d.ip)}" title="${esc(t("rename", "Rename"))}"><b>${esc(label(d))}</b>${d.name ? `<code>${esc(d.ip)}</code>` : ""}</button>`;
            const remove = armed === d.ip
              ? `<button type="button" class="gl-sm gl-danger" data-act="remove" data-ip="${esc(d.ip)}">${esc(t("remove_confirm", "Remove?"))}</button>`
              : `<button type="button" class="gl-sm gl-ghost" data-act="arm" data-ip="${esc(d.ip)}" title="${esc(t("remove", "Remove"))}" aria-label="${esc(t("remove", "Remove"))} ${esc(label(d))}">✕</button>`;
            return `<li class="gl-ctl"><i class="gl-dot ${st.dot}" aria-hidden="true"></i>
              <div class="gl-ctl-main">${name}<small>${esc(st.text)}</small></div>
              <div class="gl-acts"><button type="button" class="gl-sm" data-act="flash" data-ip="${esc(d.ip)}">${esc(t("flash", "Flash"))}</button>${remove}</div></li>`;
          })
          .join("")
      : `<li class="gl-empty">${t("empty_list", "No LED controllers yet. Press <b>Find devices</b>, or type a controller's IP address.")}</li>`;

    mount.innerHTML = `
      <p class="gl-lead">${esc(t("lead_list", "Other gates' LED boxes, WLED strips and anything else that should light up on race events. What each one does is set under LEDs & gate control."))}</p>
      ${networkLine()}
      <ul class="gl-list">${rows}</ul>
      <div class="gl-add">
        <button type="button" class="cfg-primary" data-act="find">${esc(t("find", "Find devices"))}</button>
        <input type="text" id="glIp" inputmode="decimal" maxlength="15" placeholder="${esc(t("ip_placeholder", "or type an IP, e.g. 192.168.4.12"))}" aria-label="${esc(t("ip_label", "Controller IP address"))}">
        <button type="button" data-act="add">${esc(t("add", "Add"))}</button>
      </div>
      <div class="gl-finder" id="glFinder" ${finder ? "" : "hidden"}>${finderHtml()}</div>
      ${list.length > 1 ? `<div class="gl-foot"><button type="button" class="gl-sm" data-act="flash" data-ip="all">${esc(t("flash_all", "Flash all"))}</button><span>${esc(t("count", "{n} of 10", { n: list.length }))}</span></div>` : ""}`;
    const rn = mount.querySelector(".gl-rename");
    if (rn) {
      rn.focus();
      rn.select();
    }
  }

  function finderHtml() {
    if (!finder) return "";
    const close = `<button type="button" class="gl-sm gl-ghost" data-act="finder-close">${esc(t("close", "Close"))}</button>`;
    if (finder.error) {
      return `<div class="gl-finder-head"><b>${esc(t("find", "Find devices"))}</b>${close}</div><p class="gl-muted">${esc(finder.error)}</p>`;
    }
    if (finder.state !== "done") {
      return `<div class="gl-finder-head"><b><span class="gl-spin" aria-hidden="true"></span>${esc(t("searching", "Looking for devices…"))}</b>${close}</div>
        <p class="gl-muted">${esc(t("searching_help", "Checking the gate's hotspot and asking the network who's there. This takes a few seconds."))}</p>`;
    }
    const devs = finder.devices || [];
    const head = `<div class="gl-finder-head"><b>${esc(t("found", "{n} found", { n: devs.length }))}</b><span><button type="button" class="gl-sm gl-ghost" data-act="find">${esc(t("search_again", "Search again"))}</button>${close}</span></div>`;
    if (!devs.length) {
      return head + `<p class="gl-muted">${esc(t("found_none", "No devices found. Controllers on the gate's hotspot show up once they've joined it. On a router, only devices that advertise themselves (mDNS) appear, so type the IP for anything else."))}</p>`;
    }
    return head + `<ul class="gl-found">` + devs
      .map((d) => {
        const where = d.hotspot ? t("via_hotspot", "on the gate's hotspot") : t("via_network", "on the network");
        const tags = [
          d.service ? `<span class="gl-tag acc">${esc(d.service)}</span>` : "",
          d.web === false ? `<span class="gl-tag">${esc(t("no_web", "no web server"))}</span>` : "",
        ].join("");
        const action = d.added
          ? `<span class="gl-muted">${esc(t("added", "Added"))}</span>`
          : `<button type="button" class="gl-sm ${d.web === false ? "" : "cfg-primary"}" data-act="add-found" data-ip="${esc(d.ip)}" data-name="${esc((d.name || "").slice(0, NAME_MAX))}">${esc(t("add", "Add"))}</button>`;
        return `<li><i class="gl-dot ${d.web === false ? "idle" : "ok"}" aria-hidden="true"></i>
          <div><span class="gl-title"><b>${esc(d.name || t("unnamed", "Unnamed device"))}</b>${tags}</span><small>${esc(d.ip)}${d.mac ? " · " + esc(d.mac) : ""} · ${esc(where)}</small></div>${action}</li>`;
      })
      .join("") + `</ul>`;
  }

  // ---------- LEDs & gate control > Gate LED controllers ----------
  function lightPanel(key) {
    const v = lightValues[key] || (lightValues[key] = { effect: "solid", color: "#0a84ff", brightness: 200, speed: 50 });
    const opts = EFFECTS.map((e) => `<option value="${e}" ${v.effect === e ? "selected" : ""}>${esc(t("fx_" + e, { off: "Off", solid: "Solid", rainbow: "Rainbow", fade: "Colour fade", pulse: "Pulse", sparkle: "Sparkle" }[e]))}</option>`).join("");
    return `<div class="gl-light" data-key="${esc(key)}">
      <label>${esc(t("effect", "Effect"))}<select data-f="effect">${opts}</select></label>
      <label>${esc(t("colour", "Colour"))}<input type="color" data-f="color" value="${esc(v.color)}"></label>
      <label>${esc(t("brightness", "Brightness"))} <output>${v.brightness}</output><input type="range" min="0" max="255" data-f="brightness" value="${v.brightness}"></label>
      <label>${esc(t("speed", "Speed"))} <output>${v.speed}</output><input type="range" min="1" max="100" data-f="speed" value="${v.speed}"></label>
      <div class="gl-light-acts"><button type="button" class="cfg-primary" data-act="apply" data-ip="${esc(key)}">${esc(key === "all" ? t("apply_all", "Apply to all") : t("apply", "Apply"))}</button>
      <button type="button" data-act="off" data-ip="${esc(key)}">${esc(t("turn_off", "Turn off"))}</button></div></div>`;
  }

  function renderBehaviour() {
    const mount = $("gateLedBehaviourMount");
    if (!mount) return;
    const list = (data && data.devices) || [];
    const on = !!(data && data.enabled);
    const chip = (d, bit, title, sub, swatch) =>
      `<label class="gl-chip"><input type="checkbox" class="cfg-checkbox" data-act="event" data-ip="${esc(d.ip)}" data-bit="${bit}" ${d.events & bit ? "checked" : ""} ${on ? "" : "disabled"}>
        <span><b>${esc(title)}</b><small>${swatch ? `<i class="gl-sw" style="background:${swatch}"></i>` : ""}${esc(sub)}</small></span></label>`;
    const cards = list
      .map((d) => {
        const st = stateText(d);
        return `<li class="gl-dev">
          <div class="gl-dev-head"><i class="gl-dot ${st.dot}" title="${esc(st.text)}"></i><b>${esc(label(d))}</b>${d.name ? `<code>${esc(d.ip)}</code>` : ""}
            <span class="gl-acts"><button type="button" class="gl-sm" data-act="flash" data-ip="${esc(d.ip)}">${esc(t("flash", "Flash"))}</button>
            <button type="button" class="gl-sm" data-act="light" data-ip="${esc(d.ip)}" aria-expanded="${lightOpen === d.ip}">${esc(lightOpen === d.ip ? t("close", "Close") : t("light", "Light"))}</button></span></div>
          <div class="gl-chips">
            ${chip(d, EV.start, t("ev_start", "Race start"), t("ev_start_sub", "2× green"), "#30d158")}
            ${chip(d, EV.stop, t("ev_stop", "Race stop"), t("ev_stop_sub", "2× red"), "#ff453a")}
            ${chip(d, EV.lap, t("ev_lap", "Every lap"), t("ev_lap_sub", "white flash"), "#f5f5f5")}
            ${chip(d, EV.leader, t("ev_leader", "Leader colour"), t("ev_leader_sub", "when on below"), "")}
          </div>
          ${lightOpen === d.ip ? lightPanel(d.ip) : ""}</li>`;
      })
      .join("");
    const leaderMode = typeof getLeaderColorMode === "function" ? getLeaderColorMode() : 0;
    const leaderOpts = [
      ["0", t("leader_off", "Off")], ["1", t("leader_laps", "Most laps")], ["2", t("leader_fastest", "Fastest lap")],
      ["3", t("leader_3", "Fastest 3 consecutive")], ["4", t("leader_recent", "Most recent lap")], ["5", t("leader_avg", "Fastest average")],
    ].map(([v, l]) => `<option value="${v}" ${String(leaderMode) === v ? "selected" : ""}>${esc(l)}</option>`).join("");

    mount.innerHTML = `
      <div class="config-item cfg-row">
        <label for="glMaster">${esc(t("master", "Light gates on race events"))}</label>
        <div class="cfg-row-help">${esc(t("master_help", "Sends race start, stop and lap events to the LED controllers below. Flash and Light work either way."))}</div>
        <label class="switch"><input type="checkbox" id="glMaster" role="switch" data-act="master" ${on ? "checked" : ""}><span class="slider"></span></label>
      </div>
      ${data && data.network && !data.network.ready && list.length ? networkLine() : ""}
      ${list.length
        ? `<ul class="gl-devs">${cards}</ul>
           <div class="config-item cfg-row">
             <label for="leaderColorMode">${esc(t("leader", "Leader colour"))}</label>
             <div class="cfg-row-help">${esc(t("leader_help", "During a race, paint the controllers that have Leader colour ticked in the leading pilot's colour. Saved in this browser."))}</div>
             <select id="leaderColorMode" data-act="leader">${leaderOpts}</select>
           </div>
           <div class="gl-all">
             <div class="gl-all-head"><b>${esc(t("all", "All controllers"))}</b>
               <span class="gl-acts"><button type="button" class="gl-sm" data-act="flash" data-ip="all">${esc(t("flash_all", "Flash all"))}</button>
               <button type="button" class="gl-sm" data-act="light" data-ip="all" aria-expanded="${lightOpen === "all"}">${esc(lightOpen === "all" ? t("close", "Close") : t("set_all", "Set colour"))}</button></span></div>
             ${lightOpen === "all" ? lightPanel("all") : ""}
           </div>`
        : `<div class="gl-empty">${esc(t("empty_behaviour", "No LED controllers yet."))} <button type="button" class="gl-sm cfg-primary" data-act="goto-list">${esc(t("goto_list", "Add controllers in Connections"))}</button></div>`}
      <details class="gl-ref"><summary>${esc(t("ref_title", "What the gate sends (for building your own controller)"))}</summary>
        <table>
          <tr><td><code>POST /RaceStart</code></td><td>${esc(t("ref_start", "Race start: 2× green"))}</td></tr>
          <tr><td><code>POST /RaceStop</code></td><td>${esc(t("ref_stop", "Race stop: 2× red"))}</td></tr>
          <tr><td><code>POST /Lap</code></td><td>${esc(t("ref_lap", "Lap: white flash"))}</td></tr>
          <tr><td><code>POST /RaceColor?color=RRGGBB</code></td><td>${esc(t("ref_leader", "Leader colour"))}</td></tr>
          <tr><td><code>POST /flash</code> · <code>POST /off</code></td><td>${esc(t("ref_manual", "Test flash · LEDs off"))}</td></tr>
          <tr><td><code>POST /webhook</code></td><td>${esc(t("ref_json", "JSON {effect, color:[r,g,b], brightness, speed} from Light and Set colour"))}</td></tr>
        </table>
        <p class="gl-muted">${esc(t("ref_note", "Each is sent to http://<controller IP>. A controller that doesn't answer three times in a row is skipped for race events for 30 s."))}</p>
      </details>`;
  }

  function render() {
    // Keep a half-typed IP across redraws.
    const typed = $("glIp") ? $("glIp").value : "";
    renderControllers();
    if (typed && $("glIp")) $("glIp").value = typed;
    renderBehaviour();
  }

  // True while the user is in a field, slider or menu inside either view.
  function busy() {
    const a = document.activeElement;
    return !!(a && a.closest && a.closest(".gl-mount") && /^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName) && a.type !== "checkbox");
  }

  // ---------- actions ----------
  function setArmed(ip) {
    armed = ip;
    render();
    clearTimeout(setArmed._t);
    if (ip) setArmed._t = setTimeout(() => { if (armed === ip) { armed = null; render(); } }, 3500);
  }

  async function addController(ip, name) {
    ip = (ip || "").trim();
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(ip) || ip.split(".").some((p) => +p > 255)) {
      toast(t("bad_ip", "Enter an IP address like 192.168.4.12"), true);
      return false;
    }
    try {
      await post("/webhooks/add", { ip, name: (name || "").slice(0, NAME_MAX), events: 15 });
      toast(t("added_toast", "Added {name}", { name: name || ip }));
      await refresh();
      if (finder && finder.devices) {
        finder.devices.forEach((d) => { if (d.ip === ip) d.added = true; });
        renderControllers();
      }
      return true;
    } catch (e) {
      toast(e.message, true);
      return false;
    }
  }

  async function startFind() {
    clearInterval(finderPoll);
    finder = { state: "scanning" };
    renderControllers();
    try {
      await post("/api/network/devices/scan");
    } catch (e) {
      finder = { error: e.message };
      renderControllers();
      return;
    }
    const started = Date.now();
    finderPoll = setInterval(async () => {
      try {
        const r = await fetch("/api/network/devices", { cache: "no-store" });
        const body = await r.json();
        if (body.state === "done" || Date.now() - started > 15000) {
          clearInterval(finderPoll);
          finder = body.state === "done" ? body : { error: t("find_timeout", "The search didn't finish. Try again.") };
          renderControllers();
        }
      } catch (e) {
        clearInterval(finderPoll);
        finder = { error: e.message };
        renderControllers();
      }
    }, 700);
  }

  async function saveName(ip, name) {
    renaming = null;
    const d = data && data.devices.find((x) => x.ip === ip);
    if (!d || d.name === name) return render();
    try {
      await post("/webhooks/update", { ip, name });
      d.name = name;
    } catch (e) {
      toast(e.message, true);
    }
    render();
  }

  async function sendEffect(key) {
    const v = lightValues[key];
    if (!v) return;
    const hex = v.color.replace("#", "");
    const payload = {
      ip: key,
      effect: v.effect,
      brightness: +v.brightness,
      speed: +v.speed,
      color: [0, 2, 4].map((i) => parseInt(hex.substr(i, 2), 16)),
    };
    try {
      const r = await fetch("/webhooks/send", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(body.message || "HTTP " + r.status);
      toast(key === "all" ? t("sent_all", "Sent to {n} controllers", { n: body.queued || 0 }) : t("sent", "Sent"));
      setTimeout(refresh, 1200);
    } catch (e) {
      toast(e.message, true);
    }
  }

  async function onClick(e) {
    const btn = e.target.closest("[data-act]");
    if (!btn || btn.tagName === "INPUT" || btn.tagName === "SELECT") return;
    const ip = btn.dataset.ip;
    switch (btn.dataset.act) {
      case "find":
        return startFind();
      case "finder-close":
        clearInterval(finderPoll);
        finder = null;
        return renderControllers();
      case "add": {
        const input = $("glIp");
        if (input && (await addController(input.value, ""))) input.value = "";
        return;
      }
      case "add-found":
        return addController(ip, btn.dataset.name || "");
      case "arm":
        return setArmed(ip);
      case "remove":
        try {
          await post("/webhooks/remove", { ip });
          armed = null;
          if (lightOpen === ip) lightOpen = null;
          if (finder && finder.devices) finder.devices.forEach((d) => { if (d.ip === ip) d.added = false; });
          await refresh();
        } catch (err) {
          toast(err.message, true);
        }
        return;
      case "rename":
        renaming = ip;
        return renderControllers();
      case "flash":
        try {
          const body = await post("/webhooks/trigger/flash", { ip });
          toast(ip === "all" ? t("flashed_all", "Flash sent to {n}", { n: body.queued || 0 }) : t("flashed", "Flash sent"));
          setTimeout(refresh, 1200);
        } catch (err) {
          toast(err.message, true);
        }
        return;
      case "light":
        lightOpen = lightOpen === ip ? null : ip;
        return renderBehaviour();
      case "apply":
        return sendEffect(ip);
      case "off":
        try {
          await post("/webhooks/trigger/off", { ip });
          toast(t("turned_off", "Turned off"));
        } catch (err) {
          toast(err.message, true);
        }
        return;
      case "goto-list":
        if (typeof switchSettingsSection === "function") switchSettingsSection(null, "wifi");
        setTimeout(() => $("ledControllersMount")?.scrollIntoView({ block: "start", behavior: "smooth" }), 50);
        return;
    }
  }

  async function onChange(e) {
    const el = e.target;
    const act = el.dataset.act;
    if (act === "master") {
      try {
        await post("/webhooks/enable", { enabled: el.checked ? "1" : "0" });
        if (data) data.enabled = el.checked;
      } catch (err) {
        el.checked = !el.checked;
        toast(err.message, true);
      }
      return renderBehaviour();
    }
    if (act === "event") {
      const d = data && data.devices.find((x) => x.ip === el.dataset.ip);
      if (!d) return;
      const bit = +el.dataset.bit;
      const events = el.checked ? d.events | bit : d.events & ~bit;
      try {
        await post("/webhooks/update", { ip: d.ip, events });
        d.events = events;
      } catch (err) {
        el.checked = !el.checked;
        toast(err.message, true);
      }
      return;
    }
    if (act === "leader") {
      if (typeof saveLeaderColorMode === "function") saveLeaderColorMode();
      return;
    }
    const panel = el.closest(".gl-light");
    if (panel && el.dataset.f) {
      const v = lightValues[panel.dataset.key];
      v[el.dataset.f] = el.value;
    }
  }

  function onInput(e) {
    const el = e.target;
    const panel = el.closest(".gl-light");
    if (panel && el.dataset.f) {
      lightValues[panel.dataset.key][el.dataset.f] = el.value;
      const out = el.parentElement.querySelector("output");
      if (out && el.type === "range") out.textContent = el.value;
    }
  }

  function onKey(e) {
    const el = e.target;
    if (el.classList.contains("gl-rename")) {
      if (e.key === "Enter") { e.preventDefault(); saveName(el.dataset.ip, el.value.trim().slice(0, NAME_MAX)); }
      else if (e.key === "Escape") { e.preventDefault(); renaming = null; renderControllers(); }
    } else if (el.id === "glIp" && e.key === "Enter") {
      e.preventDefault();
      addController(el.value, "").then((ok) => { if (ok) el.value = ""; });
    }
  }

  function onBlur(e) {
    const el = e.target;
    if (el.classList && el.classList.contains("gl-rename") && renaming === el.dataset.ip) {
      saveName(el.dataset.ip, el.value.trim().slice(0, NAME_MAX));
    }
  }

  function visible() {
    return ["ledControllersMount", "gateLedBehaviourMount"].some((id) => {
      const el = $(id);
      return el && el.offsetParent !== null;
    });
  }

  function bind(mount) {
    if (!mount || mount.dataset.glBound) return;
    mount.dataset.glBound = "1";
    mount.addEventListener("click", onClick);
    mount.addEventListener("change", onChange);
    mount.addEventListener("input", onInput);
    mount.addEventListener("keydown", onKey);
    mount.addEventListener("focusout", onBlur);
  }

  function init() {
    bind($("ledControllersMount"));
    bind($("gateLedBehaviourMount"));
    render();
    refresh();
    clearInterval(poll);
    // Keep the answered/not-answering dots current while either view is open.
    poll = setInterval(() => {
      if (document.visibilityState === "visible" && visible() && !renaming && !busy()) refresh();
    }, 5000);
  }

  if (window.whenFPVGateReady) window.whenFPVGateReady(init);
  else if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();

  return { refresh, init };
})();
window.GateLeds = GateLeds;
