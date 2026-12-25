// FPVGate multi-pilot broadcast overlay.
//
// One page with several layers, for an OBS Browser Source (1920 x 1080,
// transparent) placed over a grid of pilot video feeds. Every option is in
// the URL, so each OBS scene can use its own source; Configuration >
// Streaming & overlays builds the URL. Its preview sends new options with
// postMessage and the page rebuilds in place, so the demo race keeps going.
//
// Laps come from the gate's own race (GET /api/c5/race and the c5Lap event),
// not from raw passes, so discarded laps, Min Lap and Gate 1 match the Race
// screen. A gate without a C5 shows its single pilot.
(function () {
  "use strict";

  const LAYERS = ["tags", "clock", "tower", "strip", "toast", "lineup", "results"];
  const THEMES = ["pitlane", "neon", "clean", "arcade"];
  const SPONSOR_SPOTS = ["clock", "break", "corner"];
  // Width of the reserved side panel and height of the reserved bottom band.
  const SIDE_W = 400;
  const BAND_H = 150;

  function parseOptions(query) {
    const params = new URLSearchParams(query);
    const num = (key, def, min, max) => {
      const v = parseFloat(params.get(key));
      return Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : def;
    };
    const pick = (key, list, def) => (list.includes(params.get(key)) ? params.get(key) : def);
    const list = (key, all, def) => new Set((params.has(key) ? params.get(key) : def).split(",").filter((v) => all.includes(v)));
    const grid = /^([1-4])x([1-4])$/.exec(params.get("grid") || "") || [0, "4", "2"];
    return {
      layers: list("layers", LAYERS, "tags,clock,toast,results"),
      cols: +grid[1],
      rows: +grid[2],
      fill: pick("fill", ["slot", "racers"], "slot"),
      // edge: tags hug the outer edge of the screen (top row at the top,
      // bottom row at the bottom), leaving the seam between rows free.
      tag: pick("tag", ["edge", "bottom", "top"], "edge"),
      clock: pick("clock", ["center", "top", "bottom"], "center"),
      tower: pick("tower", ["left", "right"], "left"),
      // full: feeds fill the screen. right / bottom: the feeds leave room for
      // the clock, tower or strip and sponsors, so nothing covers a pilot.
      area: pick("area", ["full", "right", "bottom"], "full"),
      theme: pick("theme", THEMES, "pitlane"),
      auto: params.get("auto") !== "0",
      sponsors: list("sp", SPONSOR_SPOTS, "clock,break"),
      spin: num("spin", 8, 3, 120),
      scale: num("scale", 1, 0.6, 1.6),
      inset: num("inset", 0, 0, 200),
      gap: num("gap", 0, 0, 100),
      hold: num("hold", 30, 0, 600),
      anim: params.get("anim") !== "0",
      demo: params.get("demo") === "1",
      speed: num("speed", 1, 0.25, 10),
      bg: params.get("bg") === "1",
      accent: /^[0-9a-fA-F]{6}$/.test(params.get("accent") || "") ? "#" + params.get("accent") : "",
    };
  }

  let opt = parseOptions(location.search);

  // ------------------------------------------------------------ helpers

  const $ = (tag, cls, html) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (html !== undefined) n.innerHTML = html;
    return n;
  };
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  // Restart a CSS animation that may already have run on this element.
  const replay = (el, cls) => {
    if (!el) return;
    el.classList.remove(cls);
    void el.offsetWidth;
    el.classList.add(cls);
  };

  function fmtLap(ms) {
    if (!(ms > 0)) return "--";
    if (ms < 60000) return (ms / 1000).toFixed(2);
    const m = Math.floor(ms / 60000);
    return m + ":" + ((ms % 60000) / 1000).toFixed(2).padStart(5, "0");
  }

  function fmtClock(ms) {
    ms = Math.max(0, ms);
    const m = Math.floor(ms / 60000);
    const s = Math.floor((ms % 60000) / 1000);
    const t = Math.floor((ms % 1000) / 100);
    return m + ":" + String(s).padStart(2, "0") + "." + t;
  }

  const BANDS = [
    ["R", [5658, 5695, 5732, 5769, 5806, 5843, 5880, 5917]],
    ["F", [5740, 5760, 5780, 5800, 5820, 5840, 5860, 5880]],
    ["E", [5705, 5685, 5665, 5645, 5885, 5905, 5925, 5945]],
    ["A", [5865, 5845, 5825, 5805, 5785, 5765, 5745, 5725]],
    ["B", [5733, 5752, 5771, 5790, 5809, 5828, 5847, 5866]],
    ["L", [5362, 5399, 5436, 5473, 5510, 5547, 5584, 5621]],
  ];
  function channelName(mhz) {
    for (const [band, list] of BANDS) {
      const i = list.indexOf(mhz);
      if (i >= 0) return band + (i + 1);
    }
    return mhz ? String(mhz) : "";
  }

  function colorOf(c) {
    if (typeof c === "number") return "#" + (c >>> 0).toString(16).padStart(6, "0").slice(-6);
    return /^#[0-9a-fA-F]{6}$/.test(c || "") ? c : "#8899aa";
  }

  // ------------------------------------------------------------ race state

  const S = {
    pilots: new Map(), // slot -> { slot, name, color, mhz, laps: [ms, Gate 1 first], best, finished, lapAt }
    racers: [], // slots in slot order
    order: [], // slots in race position
    phase: "idle", // idle | countdown | running | finished
    phaseAt: Date.now(),
    startAt: 0, // Date.now() at elapsed 0
    endMs: 0, // frozen elapsed once the race stops
    maxLaps: 0,
    timeLimitS: 0,
    group: "",
    fastest: null, // { slot, ms, lap }
    finishers: 0,
    // Auto-hide: when the standings last changed in a way worth showing.
    newsAt: 0,
  };

  const lapsDone = (p) => Math.max(0, p.laps.length - 1);
  const crossings = (p) => p.laps.length;
  const cum = (p, n) => {
    let t = 0;
    for (let i = 0; i < n && i < p.laps.length; ++i) t += p.laps[i];
    return t;
  };

  function standings() {
    return S.racers
      .map((s) => S.pilots.get(s))
      .filter(Boolean)
      .sort((a, b) => crossings(b) - crossings(a) || cum(a, crossings(a)) - cum(b, crossings(b)) || a.slot - b.slot)
      .map((p) => p.slot);
  }

  // Gap to the leader when both had crossed the gate the same number of times.
  function gapText(p) {
    const leader = S.pilots.get(S.order[0]);
    const n = crossings(p);
    if (!leader || !n) return "";
    if (leader === p) return S.maxLaps && lapsDone(p) >= S.maxLaps ? fmtClock(cum(p, n)) : "LEADER";
    const gap = cum(p, n) - cum(leader, n);
    return gap > 0 ? "+" + fmtLap(gap) : "+0.00";
  }

  const elapsedNow = () => (S.phase === "running" ? Date.now() - S.startAt : S.endMs);
  const leaderLaps = () => (S.order.length ? lapsDone(S.pilots.get(S.order[0])) : 0);
  const anyLaps = () => S.racers.some((s) => (S.pilots.get(s) || { laps: [] }).laps.length);
  const racingView = () => S.phase !== "idle" || anyLaps();
  const lapLabel = () => S.maxLaps ? `LAP ${Math.min(leaderLaps() + (S.phase === "running" ? 1 : 0), S.maxLaps)}/${S.maxLaps}` : `LAP ${leaderLaps()}`;

  // Auto-hide rules for parts drawn over the feeds. A part in the reserved
  // side panel or bottom band never needs to hide.
  const NEWS_MS = 8000;
  const PHASE_MS = 10000;
  function standingsWanted() {
    if (!opt.auto) return true;
    const now = Date.now();
    if (S.phase === "running") return now - S.newsAt < NEWS_MS || now - S.phaseAt < PHASE_MS;
    if (S.phase === "finished") return now - S.phaseAt < PHASE_MS;
    return false;
  }
  function clockWanted() {
    if (!opt.auto || opt.area !== "full") return true;
    if (S.phase === "running" || S.phase === "countdown") return true;
    return S.phase === "finished" && Date.now() - S.phaseAt < PHASE_MS;
  }

  // ------------------------------------------------------------ sponsors

  const sponsor = {
    list: [], // [{ name, url }]
    index: 0,
    listeners: new Set(),
    current() { return this.list.length ? this.list[this.index % this.list.length] : null; },
  };
  const blobs = new Map(); // "name|bytes" -> object URL
  let spinTimer = 0;

  function placeholderLogo(text) {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="160" viewBox="0 0 480 160"><rect x="4" y="4" width="472" height="152" rx="18" fill="none" stroke="white" stroke-width="6" stroke-dasharray="18 12" opacity="0.7"/><text x="240" y="98" font-family="Segoe UI, Arial" font-size="54" font-weight="800" fill="white" text-anchor="middle" opacity="0.85">${text}</text></svg>`;
    return "data:image/svg+xml," + encodeURIComponent(svg);
  }

  async function loadSponsors() {
    let data = null;
    try {
      const r = await fetch("/api/sponsors", { cache: "no-store" });
      data = r.ok ? await r.json() : null;
    } catch (e) { data = null; }
    const items = (data && Array.isArray(data.sponsors)) ? data.sponsors : [];
    const next = [];
    for (const item of items) {
      const key = item.name + "|" + item.bytes;
      if (!blobs.has(key)) {
        // One fetch per logo per page: the overlay never reads the card for
        // a logo again, including during a race.
        try {
          const r = await fetch("/api/sponsor-image?name=" + encodeURIComponent(item.name) + "&v=" + item.bytes);
          if (r.ok) blobs.set(key, URL.createObjectURL(await r.blob()));
        } catch (e) { /* skip this logo */ }
      }
      if (blobs.has(key)) next.push({ name: item.name, url: blobs.get(key) });
    }
    if (!next.length && opt.demo) {
      next.push({ name: "Your logo", url: placeholderLogo("YOUR LOGO") }, { name: "Sponsor", url: placeholderLogo("SPONSOR") });
    }
    const changed = JSON.stringify(next.map((s) => s.url)) !== JSON.stringify(sponsor.list.map((s) => s.url));
    sponsor.list = next;
    if (changed) sponsor.listeners.forEach((fn) => fn(true));
  }

  function startSpin() {
    clearInterval(spinTimer);
    spinTimer = setInterval(() => {
      if (sponsor.list.length < 2) return;
      sponsor.index = (sponsor.index + 1) % sponsor.list.length;
      sponsor.listeners.forEach((fn) => fn(false));
    }, opt.spin * 1000);
  }

  // A logo slot that cross-fades between sponsors.
  function logoSlot(cls) {
    const el = $("div", "bc-logo " + cls, '<img alt=""><img alt="">');
    const imgs = el.querySelectorAll("img");
    let front = 0;
    const show = (instant) => {
      const s = sponsor.current();
      el.classList.toggle("is-empty", !s);
      if (!s) return;
      const next = imgs[1 - front];
      if (instant) {
        imgs[front].src = s.url;
        imgs[front].classList.add("on");
        imgs[1 - front].classList.remove("on");
        return;
      }
      next.src = s.url;
      next.alt = s.name;
      next.classList.add("on");
      imgs[front].classList.remove("on");
      front = 1 - front;
    };
    sponsor.listeners.add(show);
    show(true);
    el.dispose = () => sponsor.listeners.delete(show);
    return el;
  }

  // ------------------------------------------------------------ layout

  const stage = document.getElementById("stage");
  let layers = [];
  let toastFn = () => {};
  let offline = null;

  function feedArea() {
    if (opt.area === "right") return { x: 0, y: 0, w: 1920 - SIDE_W, h: 1080 };
    if (opt.area === "bottom") return { x: 0, y: 0, w: 1920, h: 1080 - BAND_H };
    return { x: 0, y: 0, w: 1920, h: 1080 };
  }

  function tileRect() {
    const a = feedArea();
    return {
      left: a.x + opt.inset + "px",
      top: a.y + opt.inset + "px",
      width: a.w - 2 * opt.inset + "px",
      height: a.h - 2 * opt.inset + "px",
      gridTemplateColumns: `repeat(${opt.cols}, 1fr)`,
      gridTemplateRows: `repeat(${opt.rows}, 1fr)`,
      gap: opt.gap + "px",
    };
  }

  // Which pilot sits in tile i.
  function tileSlot(i) {
    if (opt.fill === "racers") return S.racers[i];
    return i < 8 ? i : undefined;
  }

  function mount() {
    layers.forEach((l) => l.dispose && l.dispose());
    layers = [];
    sponsor.listeners.clear();
    stage.innerHTML = "";
    const body = document.body;
    body.className = `theme-${opt.theme} area-${opt.area} clock-${opt.clock}`;
    if (!opt.anim || (window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches)) body.classList.add("no-anim");
    document.documentElement.style.setProperty("--scale", opt.scale);
    if (opt.accent) document.documentElement.style.setProperty("--accent", opt.accent);
    else document.documentElement.style.removeProperty("--accent");

    // Reserved regions (guides only; the feeds themselves come from OBS).
    const side = $("div", "bc-side");
    const band = $("div", "bc-band");
    if (opt.bg) {
      const feeds = $("div", "bc-feeds");
      Object.assign(feeds.style, tileRect());
      for (let i = 0; i < opt.cols * opt.rows; ++i) feeds.append($("div", "bc-feed", `<span>FEED ${i + 1}</span>`));
      stage.append(feeds);
      if (opt.area !== "full") stage.append($("div", "bc-reserved bc-reserved-" + opt.area));
    }
    if (opt.area === "right") stage.append(side);
    if (opt.area === "bottom") stage.append(band);
    // Where the clock, standings and corner logo go.
    const home = { clock: opt.area === "right" ? side : opt.area === "bottom" ? band : stage,
      standings: opt.area === "right" ? side : stage, strip: opt.area === "bottom" ? band : stage };

    if (opt.layers.has("tags")) layers.push(tagsLayer());
    if (opt.layers.has("clock")) layers.push(clockLayer(home.clock));
    if (opt.layers.has("tower")) layers.push(towerLayer(home.standings));
    if (opt.layers.has("strip")) layers.push(stripLayer(home.strip));
    toastFn = () => {};
    if (opt.layers.has("toast")) layers.push(toastLayer(opt.area === "right" ? side : stage));
    if (opt.layers.has("lineup")) layers.push(lineupLayer());
    if (opt.layers.has("results")) layers.push(resultsLayer());
    if (opt.sponsors.has("break")) layers.push(breakLayer());
    if (opt.sponsors.has("corner")) {
      const corner = logoSlot("bc-corner");
      (opt.area === "right" ? side : opt.area === "bottom" ? band : stage).append(corner);
      layers.push({ dispose: corner.dispose });
    }
    body.classList.toggle("has-strip", opt.layers.has("strip"));
    body.classList.toggle("has-tower", opt.layers.has("tower"));
    offline = $("div", "bc-offline", "CONNECTING TO GATE");
    if (!opt.demo) stage.append(offline);
    startSpin();
    each("roster");
    refresh();
  }

  // ------------------------------------------------------------ layers

  function tagsLayer() {
    const root = $("div", "bc-tiles");
    Object.assign(root.style, tileRect());
    const tiles = [];
    for (let i = 0; i < opt.cols * opt.rows; ++i) {
      const row = Math.floor(i / opt.cols);
      const at = opt.tag !== "edge" ? opt.tag : opt.rows > 1 && row < opt.rows / 2 ? "top" : "bottom";
      const tile = $("div", "bc-tile" + (row === opt.rows - 1 ? " last-row" : ""));
      const tag = $("div", `bc-tag at-${at} is-off`);
      tag.innerHTML = `<div class="bc-pos"><span></span></div>
        <div class="bc-id"><div class="bc-name"></div><div class="bc-ch"></div></div>
        <div class="bc-stats"><div class="bc-laps"></div><div class="bc-last"></div></div>
        <div class="bc-flag"></div>`;
      const pop = $("div", `bc-pop at-${at}`);
      tile.append(tag, pop);
      root.append(tile);
      tiles.push({ tile, tag, pop, slot: undefined, pos: 0,
        posEl: tag.querySelector(".bc-pos"), posText: tag.querySelector(".bc-pos span"),
        name: tag.querySelector(".bc-name"), ch: tag.querySelector(".bc-ch"),
        laps: tag.querySelector(".bc-laps"), last: tag.querySelector(".bc-last") });
    }
    stage.append(root);
    const bySlot = (slot) => tiles.find((t) => t.slot === slot);
    return {
      roster() {
        tiles.forEach((t, i) => {
          t.slot = tileSlot(i);
          const p = S.pilots.get(t.slot);
          const show = !!p && S.racers.includes(t.slot);
          t.tag.classList.toggle("is-off", !show);
          if (!p) return;
          t.tag.style.setProperty("--pc", p.color);
          t.pop.style.setProperty("--pc", p.color);
          t.name.textContent = p.name;
          t.ch.innerHTML = `<b>${esc(channelName(p.mhz))}</b>${p.mhz ? p.mhz + " MHz" : ""}`;
          t.pos = 0;
        });
      },
      update() {
        const racing = racingView();
        for (const t of tiles) {
          const p = S.pilots.get(t.slot);
          if (!p) continue;
          const pos = S.order.indexOf(t.slot) + 1;
          t.posText.textContent = racing && pos ? pos : t.slot + 1;
          t.posEl.classList.toggle("p1", racing && pos === 1 && crossings(p) > 0);
          if (t.pos && pos && pos !== t.pos && racing) {
            t.posEl.classList.remove("is-up", "is-down");
            void t.posEl.offsetWidth;
            t.posEl.classList.add(pos < t.pos ? "is-up" : "is-down");
          }
          t.pos = pos;
          const done = lapsDone(p);
          // The lap in progress, like the clock; completed laps once stopped.
          const lapNo = S.phase === "running" ? (S.maxLaps ? Math.min(done + 1, S.maxLaps) : done + 1) : done;
          t.laps.innerHTML = !racing ? "READY" : p.finished ? "<b>FINISHED</b>" :
            S.phase === "running" && !crossings(p) ? "<b>START</b>" : `LAP<b>${lapNo}${S.maxLaps ? "/" + S.maxLaps : ""}</b>`;
          const last = done ? p.laps[p.laps.length - 1] : 0;
          t.last.textContent = racing && done ? fmtLap(last) : "";
          t.last.classList.toggle("is-fastest", !!S.fastest && S.fastest.slot === p.slot && S.fastest.ms === last && done > 0);
          t.last.classList.toggle("is-pb", !t.last.classList.contains("is-fastest") && done > 1 && last === p.best);
          t.tag.classList.toggle("is-finished", !!p.finished);
        }
        this.tick();
      },
      // Auto-hide: a tag shows its lap and time for a few seconds after each
      // crossing, then shrinks to position and name.
      tick() {
        const now = Date.now();
        for (const t of tiles) {
          const p = S.pilots.get(t.slot);
          if (!p) continue;
          const fresh = p.lapAt && now - p.lapAt < 6000;
          const compact = opt.auto && !fresh && !(S.phase === "finished" && now - S.phaseAt < PHASE_MS);
          t.tag.classList.toggle("is-compact", compact);
        }
      },
      lap(p, info) {
        const t = bySlot(p.slot);
        if (!t) return;
        t.tag.classList.remove("is-compact");
        t.tag.classList.toggle("is-fastest-flash", info.fastest);
        replay(t.tag, "flash");
        if (!info.gate) {
          t.pop.textContent = fmtLap(info.ms);
          t.pop.classList.toggle("is-fastest", info.fastest);
          t.pop.classList.toggle("is-pb", !info.fastest && info.pb);
          replay(t.pop, "go");
        }
        if (info.finished) replay(t.tag, "just-finished");
      },
      reset() {
        tiles.forEach((t) => t.tag.classList.remove("is-finished", "just-finished", "flash"));
      },
    };
  }

  function clockLayer(host) {
    const el = $("div", `bc-clock at-${opt.clock}`);
    el.innerHTML = `<div class="bc-chip"><i></i><span>READY</span></div>
      <div class="bc-time">0:00.0</div>
      <div class="bc-clock-info"><b></b><small></small></div>
      <div class="bc-go">GO</div>`;
    const chip = el.querySelector(".bc-chip span");
    const time = el.querySelector(".bc-time");
    const lap = el.querySelector(".bc-clock-info b");
    const group = el.querySelector(".bc-clock-info small");
    const go = el.querySelector(".bc-go");
    let logo = null;
    if (opt.sponsors.has("clock")) {
      logo = logoSlot("bc-clock-logo");
      el.append(logo);
    }
    host.append(el);
    return {
      dispose() { if (logo) logo.dispose(); },
      tick() {
        const e = elapsedNow();
        const limit = S.timeLimitS * 1000;
        if (S.phase === "running" && limit) {
          const left = limit - e;
          time.textContent = left > 0 ? fmtClock(left) : "FINAL LAP";
          time.classList.toggle("is-low", left <= 10000);
        } else {
          time.textContent = S.phase === "countdown" ? "--:--" : fmtClock(e);
          time.classList.remove("is-low");
        }
        el.classList.toggle("is-hidden", !clockWanted());
      },
      update() {
        el.classList.toggle("is-running", S.phase === "running");
        el.classList.toggle("is-finished", S.phase === "finished");
        el.classList.toggle("is-countdown", S.phase === "countdown");
        chip.textContent = { idle: "READY", countdown: "ARMED", running: "LIVE", finished: "FINISH" }[S.phase];
        lap.textContent = lapLabel();
        group.textContent = S.group || `${S.racers.length} PILOTS`;
      },
      phase(prev) {
        if (S.phase === "running" && prev !== "running") replay(go, "go");
      },
    };
  }

  function towerLayer(host) {
    // Over the feeds, top tags would sit under the tower, so it moves to the
    // middle of its side, between the top and bottom rows of tags.
    const docked = host.classList.contains("bc-side");
    const mid = !docked && opt.layers.has("tags") && opt.tag !== "bottom" && opt.rows > 1;
    const el = $("div", `bc-tower at-${opt.tower}${mid ? " at-mid" : ""}${docked ? " is-docked" : ""}`);
    el.innerHTML = `<div class="bc-tower-head"><b></b><span></span></div><div class="bc-tower-body"></div>`;
    const head = el.querySelector(".bc-tower-head b");
    const lapsEl = el.querySelector(".bc-tower-head span");
    const body = el.querySelector(".bc-tower-body");
    host.append(el);
    let rows = new Map();
    const rowH = () => 2.5 * 16 * opt.scale;
    return {
      roster() {
        body.innerHTML = "";
        rows = new Map();
        for (const slot of S.racers) {
          const p = S.pilots.get(slot);
          const r = $("div", "bc-row");
          r.style.setProperty("--pc", p.color);
          r.innerHTML = `<div class="bc-row-pos"></div><div class="bc-row-bar"></div><div class="bc-row-name">${esc(p.name)}</div><div class="bc-row-laps"></div><div class="bc-row-gap"></div>`;
          body.append(r);
          rows.set(slot, { r, pos: r.children[0], laps: r.children[3], gap: r.children[4] });
        }
        body.style.height = S.racers.length * rowH() + "px";
      },
      tick() {
        el.classList.toggle("is-hidden", !docked && !standingsWanted());
      },
      update() {
        head.textContent = (S.group || "STANDINGS").toUpperCase();
        lapsEl.textContent = S.maxLaps ? lapLabel() : "";
        const racing = racingView();
        const order = racing ? S.order : S.racers;
        order.forEach((slot, i) => {
          const row = rows.get(slot);
          const p = S.pilots.get(slot);
          if (!row || !p) return;
          row.r.style.transform = `translateY(${i * rowH()}px)`;
          row.r.className = "bc-row" + (racing && i < 3 && crossings(p) ? " p" + (i + 1) : "") +
            (p.finished ? " is-finished" : "") + (S.fastest && S.fastest.slot === slot ? " has-fastest" : "") +
            (row.r.classList.contains("flash") ? " flash" : "");
          row.pos.textContent = racing ? i + 1 : slot + 1;
          row.laps.textContent = racing ? "L" + lapsDone(p) : channelName(p.mhz);
          const last = lapsDone(p) ? p.laps[p.laps.length - 1] : 0;
          row.gap.textContent = !racing ? "" : i === 0 ? (lapsDone(p) ? fmtLap(last) : "") : gapText(p);
          row.gap.classList.toggle("is-fastest", i === 0 && !!S.fastest && S.fastest.ms === last && S.fastest.slot === slot);
        });
        this.tick();
      },
      lap(p) {
        const row = rows.get(p.slot);
        if (row) replay(row.r, "flash");
      },
    };
  }

  function stripLayer(host) {
    const docked = host.classList.contains("bc-band");
    const el = $("div", "bc-strip" + (docked ? " is-docked" : ""));
    host.append(el);
    let cells = new Map();
    // Cells are 1/n of the strip and move by whole cell widths, so in the band
    // the strip can shrink to the room left by the clock and logo (CSS flex)
    // without measuring anything here.
    return {
      roster() {
        el.innerHTML = "";
        cells = new Map();
        for (const slot of S.racers) {
          const p = S.pilots.get(slot);
          const c = $("div", "bc-cell");
          c.style.setProperty("--pc", p.color);
          c.innerHTML = `<div class="bc-cell-pos"></div><div class="bc-cell-bar"></div><div class="bc-cell-id"><div class="bc-cell-name">${esc(p.name)}</div><div class="bc-cell-gap"></div></div>`;
          el.append(c);
          cells.set(slot, { c, pos: c.children[0], gap: c.querySelector(".bc-cell-gap") });
        }
        const n = Math.max(1, S.racers.length);
        cells.forEach(({ c }) => { c.style.width = 100 / n + "%"; });
        el.style.width = n * 13.5 + "rem";
        el.classList.toggle("bc-hidden", !S.racers.length);
      },
      tick() {
        el.classList.toggle("is-hidden", !docked && !standingsWanted());
      },
      update() {
        const racing = racingView();
        const order = racing ? S.order : S.racers;
        order.forEach((slot, i) => {
          const cell = cells.get(slot);
          const p = S.pilots.get(slot);
          if (!cell || !p) return;
          cell.c.style.transform = `translateX(${i * 100}%)`;
          cell.c.classList.toggle("p1", racing && i === 0 && crossings(p) > 0);
          cell.c.classList.toggle("is-finished", !!p.finished);
          cell.pos.textContent = racing ? i + 1 : slot + 1;
          cell.gap.textContent = !racing ? channelName(p.mhz) : i === 0 ? `LAP ${lapsDone(p)}` : gapText(p);
        });
        this.tick();
      },
      lap(p) {
        const cell = cells.get(p.slot);
        if (cell) replay(cell.c, "flash");
      },
    };
  }

  // Callouts: holeshot, fastest lap, new leader, finishes.
  function toastLayer(host) {
    const el = $("div", "bc-toasts");
    host.append(el);
    const queue = [];
    let showing = 0;
    let alive = true;
    const MAX = 2;
    function pump() {
      while (alive && showing < MAX && queue.length) {
        const t = queue.shift();
        const n = $("div", `bc-toast k-${t.kind}`);
        n.style.setProperty("--pc", t.color);
        n.innerHTML = `<div class="bc-toast-kind">${esc(t.label)}</div><div class="bc-toast-body"><b>${esc(t.name)}</b>${t.value ? `<span>${esc(t.value)}</span>` : ""}</div>`;
        el.append(n);
        showing++;
        setTimeout(() => {
          n.classList.add("out");
          setTimeout(() => { n.remove(); showing--; pump(); }, opt.anim ? 450 : 0);
        }, 3200);
      }
    }
    toastFn = (kind, label, p, value) => {
      // A burst (several laps in one batch) should not pile up stale callouts.
      if (queue.length > 3) queue.shift();
      queue.push({ kind, label, name: p.name, color: p.color, value });
      pump();
    };
    return { dispose() { alive = false; } };
  }
  const toast = (...a) => toastFn(...a);

  function cardFooterLogo() {
    return opt.sponsors.has("break") ? logoSlot("bc-card-logo") : null;
  }

  // Up next: the heat's pilots and channels before the start.
  function lineupLayer() {
    const el = $("div", "bc-card bc-lineup");
    stage.append(el);
    let key = "";
    let logo = null;
    return {
      dispose() { if (logo) logo.dispose(); document.body.classList.remove("card-lineup"); },
      roster() { key = ""; this.update(); },
      update() {
        const show = S.phase === "idle" && !anyLaps() && S.racers.length > 0;
        const k = S.group + "|" + S.racers.map((s) => S.pilots.get(s).name + S.pilots.get(s).mhz).join(",");
        if (show && k !== key) {
          key = k;
          if (logo) logo.dispose();
          el.innerHTML = `<div class="bc-card-head"><div><small>UP NEXT</small><b>${esc(S.group || "Next heat")}</b></div><span>${S.racers.length} PILOTS${S.maxLaps ? " / " + S.maxLaps + " LAPS" : ""}</span></div>
            <div class="bc-card-list">${S.racers.map((slot, i) => {
              const p = S.pilots.get(slot);
              return `<div class="bc-line" style="--pc:${p.color};--i:${i}"><div class="bc-line-bar"></div><div class="bc-line-name">${esc(p.name)}</div><div class="bc-line-ch">${esc(channelName(p.mhz))}</div><div class="bc-line-mhz">${p.mhz || ""}</div></div>`;
            }).join("")}</div>`;
          logo = cardFooterLogo();
          if (logo) {
            const foot = $("div", "bc-card-foot bc-card-sponsor", "<span>PRESENTED BY</span>");
            foot.append(logo);
            el.append(foot);
          }
          el.classList.remove("show");
          void el.offsetWidth;
        }
        el.classList.toggle("show", show);
        document.body.classList.toggle("card-lineup", show);
        if (!show) key = "";
      },
    };
  }

  // Results card when the race stops.
  function resultsLayer() {
    const el = $("div", "bc-card bc-results");
    stage.append(el);
    let hideTimer = 0;
    let showTimer = 0;
    let logo = null;
    const hide = () => { clearTimeout(hideTimer); el.classList.remove("show"); document.body.classList.remove("card-results"); };
    const render = () => {
      const order = S.order.filter((s) => crossings(S.pilots.get(s)) > 0);
      if (!order.length) return false;
      if (logo) logo.dispose();
      el.innerHTML = `<div class="bc-card-head"><div><small>RESULTS</small><b>${esc(S.group || "Race")}</b></div><span>${fmtClock(S.endMs)}</span></div>
        <div class="bc-card-list">${order.map((slot, i) => {
          const p = S.pilots.get(slot);
          const fastest = S.fastest && S.fastest.slot === slot;
          return `<div class="bc-line${i < 3 ? " p" + (i + 1) : ""}" style="--pc:${p.color};--i:${order.length - 1 - i}">
            <div class="bc-line-pos">${i + 1}</div><div class="bc-line-bar"></div><div class="bc-line-name">${esc(p.name)}</div>
            <div class="bc-line-num"><b>${lapsDone(p)}</b> L</div>
            <div class="bc-line-num"><b>${fmtClock(cum(p, crossings(p)))}</b></div>
            <div class="bc-line-num${fastest ? " is-fastest" : ""}"><b>${fmtLap(p.best)}</b></div></div>`;
        }).join("")}</div>
        <div class="bc-card-foot"><span>LAPS / TOTAL / BEST LAP</span>${S.fastest ? `<span>FASTEST LAP <b>${esc(S.pilots.get(S.fastest.slot).name.toUpperCase())} ${fmtLap(S.fastest.ms)}</b></span>` : ""}</div>`;
      logo = cardFooterLogo();
      if (logo) {
        const foot = $("div", "bc-card-foot bc-card-sponsor", "<span>PRESENTED BY</span>");
        foot.append(logo);
        el.append(foot);
      }
      return true;
    };
    const show = () => {
      if (S.phase !== "finished" || !render()) return;
      el.classList.remove("show");
      void el.offsetWidth;
      el.classList.add("show");
      document.body.classList.add("card-results");
      clearTimeout(hideTimer);
      if (opt.hold > 0) hideTimer = setTimeout(hide, opt.hold * 1000);
    };
    return {
      dispose() { clearTimeout(hideTimer); clearTimeout(showTimer); if (logo) logo.dispose(); document.body.classList.remove("card-results"); },
      phase(prev) {
        clearTimeout(showTimer);
        // Let the last callouts land before the card covers the feeds.
        if (S.phase === "finished" && prev === "running") showTimer = setTimeout(show, 1500);
        else if (S.phase !== "finished") hide();
      },
    };
  }

  // Between races, when no card is up: the sponsors, large.
  function breakLayer() {
    const el = $("div", "bc-break", '<small>PRESENTED BY</small>');
    const logo = logoSlot("bc-break-logo");
    el.append(logo);
    stage.append(el);
    return {
      dispose() { logo.dispose(); },
      tick() {
        const body = document.body;
        const idle = S.phase === "idle" || (S.phase === "finished" && Date.now() - S.phaseAt > PHASE_MS && !body.classList.contains("card-results"));
        const show = idle && sponsor.list.length > 0 && !body.classList.contains("card-lineup") && !body.classList.contains("card-results");
        el.classList.toggle("show", show);
      },
    };
  }

  const each = (fn, ...a) => layers.forEach((l) => l[fn] && l[fn](...a));
  const refresh = () => { S.order = standings(); each("update"); each("tick"); };
  setInterval(() => each("tick"), 100);

  // ------------------------------------------------------------ state changes

  function setRoster(list) {
    const sig = JSON.stringify(list.map((p) => [p.slot, p.name, p.color, p.mhz]));
    const changed = sig !== S.rosterSig;
    S.rosterSig = sig;
    const old = S.pilots;
    S.pilots = new Map();
    for (const p of list) {
      const prev = old.get(p.slot);
      S.pilots.set(p.slot, { ...p, laps: prev ? prev.laps : [], best: prev ? prev.best : 0, finished: prev ? prev.finished : false, lapAt: prev ? prev.lapAt : 0 });
    }
    S.racers = list.map((p) => p.slot).sort((a, b) => a - b);
    if (changed) each("roster");
  }

  function setPhase(next) {
    if (next === S.phase) return;
    const prev = S.phase;
    if (next === "running" && prev !== "running" && !S.startAt) S.startAt = Date.now();
    if (prev === "running" && next !== "running") S.endMs = Date.now() - S.startAt;
    S.phase = next;
    S.phaseAt = Date.now();
    each("phase", prev);
  }

  function clearLaps() {
    for (const p of S.pilots.values()) { p.laps = []; p.best = 0; p.finished = false; p.lapAt = 0; }
    S.fastest = null;
    S.finishers = 0;
    S.endMs = 0;
    S.newsAt = 0;
    each("reset");
  }

  // Recompute bests and finishes from the laps without callouts (after a sync).
  function rebuildStats(finishedMask) {
    S.fastest = null;
    S.finishers = 0;
    for (const p of S.pilots.values()) {
      p.best = 0;
      for (let i = 1; i < p.laps.length; ++i) {
        const ms = p.laps[i];
        if (!p.best || ms < p.best) p.best = ms;
        if (!S.fastest || ms < S.fastest.ms) S.fastest = { slot: p.slot, ms, lap: i };
      }
      p.finished = finishedMask !== undefined ? !!((finishedMask >> p.slot) & 1) : !!(S.maxLaps && lapsDone(p) >= S.maxLaps);
      if (p.finished) S.finishers++;
    }
  }

  function onLap(slot, index, ms) {
    const p = S.pilots.get(slot);
    if (!p || index !== p.laps.length) return false;
    const before = S.order.slice();
    const leaderBefore = before.length ? lapsDone(S.pilots.get(before[0])) : 0;
    const firstCrossing = !anyLaps();
    p.laps.push(ms);
    p.lapAt = Date.now();
    const info = { gate: index === 0, ms, pb: false, fastest: false, finished: false };
    const hadFastest = !!S.fastest;
    if (index >= 1) {
      info.pb = !p.best || ms < p.best;
      if (info.pb) p.best = ms;
      info.fastest = !S.fastest || ms < S.fastest.ms;
      if (info.fastest) S.fastest = { slot, ms, lap: index };
    }
    if (S.maxLaps && !p.finished && lapsDone(p) >= S.maxLaps) {
      p.finished = true;
      info.finished = true;
      S.finishers++;
    }
    S.order = standings();
    // Standings come in on a change of position, a new lap for the leader
    // or a finish; ordinary laps further back leave them hidden.
    if (S.order.join() !== before.join() || leaderLaps() !== leaderBefore || info.finished) S.newsAt = Date.now();
    each("lap", p, info);
    if (firstCrossing && index === 0) toast("hole", "HOLESHOT", p, "");
    if (info.fastest && hadFastest) toast("fastest", "FASTEST LAP", p, fmtLap(ms));
    // From lap 2: the order after Gate 1 alone is not a lead change worth calling.
    if (index >= 2 && before[0] !== undefined && S.order[0] === slot && before[0] !== slot && !info.finished) toast("leader", "NEW LEADER", p, "LAP " + lapsDone(p));
    if (info.finished) {
      const pos = S.order.indexOf(slot) + 1;
      if (S.finishers === 1) toast("winner", "WINNER", p, fmtClock(cum(p, crossings(p))));
      else toast("finish", "FINISHED", p, "P" + pos);
    }
    refresh();
    return true;
  }

  // ------------------------------------------------------------ gate feed

  async function getJson(url) {
    try {
      const r = await fetch(url, { cache: "no-store" });
      return r.ok ? await r.json() : null;
    } catch (e) {
      return null;
    }
  }

  let info = null;
  let syncing = false;
  let syncAgain = false;
  let syncTimer = 0;
  let mode = "c5";

  function scheduleSync(withInfo) {
    if (withInfo) info = null;
    clearTimeout(syncTimer);
    syncTimer = setTimeout(sync, 150);
  }

  async function sync() {
    if (syncing) { syncAgain = true; return; }
    syncing = true;
    try {
      const t0 = Date.now();
      const [c5, v1, i] = await Promise.all([getJson("/api/c5/race"), getJson("/api/v1/race"), info ? null : getJson("/api/v1/info")]);
      const rtt = Date.now() - t0;
      if (i) info = i;
      if (!v1 && !c5) { if (offline) offline.classList.add("show"); return; }
      if (offline) offline.classList.remove("show");
      apply(c5, v1, info, rtt);
    } finally {
      syncing = false;
      if (syncAgain) { syncAgain = false; sync(); }
    }
  }

  function apply(c5, v1, i, rtt) {
    const slots = (i && i.slots) || [];
    S.maxLaps = (v1 && v1.maxLaps) || 0;
    S.timeLimitS = (v1 && v1.timeLimitS) || 0;
    S.group = (v1 && v1.groupName) || (i && i.race && i.race.groupName) || "";
    let roster = [];
    let laps = {};
    let running = false;
    let finishedMask;
    if (c5 && Array.isArray(c5.pilots)) {
      mode = "c5";
      const session = !!(c5.running || c5.timestamp);
      const inMask = (s) => ((c5.racers || 0) >> s) & 1;
      if (session && c5.pilots.some((p) => typeof p.name === "string")) {
        // During and after a race its frozen roster wins: the gate may already
        // have loaded the next heat into the configuration.
        roster = c5.pilots.filter((p) => inMask(p.slot)).map((p) => ({ slot: p.slot, name: p.name || "Pilot " + (p.slot + 1), color: colorOf(p.color), mhz: p.frequency }));
      } else {
        roster = slots.filter((s) => (session ? inMask(s.slot) : s.enabled && s.racing)).map((s) => ({ slot: s.slot, name: s.name || "Pilot " + (s.slot + 1), color: colorOf(s.color), mhz: s.frequencyMhz }));
      }
      if (session) for (const p of c5.pilots) if (inMask(p.slot)) laps[p.slot] = (p.laps || []).map(Number);
      running = !!c5.running;
      if (session) finishedMask = c5.finished || 0;
    } else if (i) {
      mode = "single";
      const s = slots[0] || { slot: 0 };
      roster = [{ slot: 0, name: s.name || "Pilot", color: colorOf(s.color), mhz: s.frequencyMhz }];
      const v1laps = (v1 && v1.slots && v1.slots[0] && v1.slots[0].laps) || [];
      // The single-pilot list has no Gate 1 entry; a zero keeps lap numbering.
      // The time this overlay saw live is kept, so the race total stays right.
      const seen = S.pilots.get(0);
      const gate1 = seen && seen.laps.length ? seen.laps[0] : undefined;
      running = !!v1 && v1.state === "running";
      laps[0] = v1laps.length ? [gate1 || 0, ...v1laps.map(Number)] : running && gate1 !== undefined ? [gate1] : [];
    }
    setRoster(roster);
    for (const p of S.pilots.values()) p.laps = laps[p.slot] || [];
    rebuildStats(finishedMask);
    const countdown = v1 && v1.state === "countdown";
    const elapsed = (v1 && v1.elapsedMs) || 0;
    if (running && elapsed > 0) S.startAt = Date.now() - elapsed - rtt / 2;
    else if (running && S.phase !== "running") S.startAt = Date.now();
    const next = running ? "running" : countdown ? "countdown" : anyLaps() ? "finished" : "idle";
    if (next === "finished" && S.phase !== "running") {
      // Opened after the race: show the leader's total as the final time.
      const order = standings();
      const lead = S.pilots.get(order[0]);
      S.endMs = lead ? cum(lead, crossings(lead)) : 0;
    }
    setPhase(next);
    refresh();
  }

  function connect() {
    if (!window.EventSource) return;
    const es = new EventSource("/events");
    es.addEventListener("open", () => scheduleSync(true));
    es.addEventListener("error", () => {
      if (offline) offline.classList.add("show");
      if (es.readyState === EventSource.CLOSED) setTimeout(connect, 3000);
    });
    es.addEventListener("c5Lap", (e) => {
      let d;
      try { d = JSON.parse(e.data); } catch (err) { return; }
      const index = d.countedLap !== undefined ? +d.countedLap : +d.lap;
      const ms = d.countedMs !== undefined ? +d.countedMs : +d.lapTimeMs;
      if (S.phase !== "running") setPhase("running");
      if (!onLap(+d.pilot, index, ms)) scheduleSync(false);
    });
    es.addEventListener("lap", (e) => {
      if (mode !== "single") return;
      const p = S.pilots.get(0);
      if (!p) return;
      // The first crossing after the start is Gate 1. An overlay opened after
      // Gate 1 cannot tell, so every lap is checked against the gate's list.
      onLap(0, p.laps.length, parseFloat(e.data));
      scheduleSync(false);
    });
    es.addEventListener("raceState", (e) => {
      if (e.data === "started") {
        clearLaps();
        S.startAt = Date.now();
        setPhase("running");
        refresh();
        scheduleSync(true);
      } else if (e.data === "stopped") {
        setPhase("finished");
        refresh();
        scheduleSync(false);
      } else if (e.data === "cleared") {
        clearLaps();
        S.startAt = 0;
        setPhase("idle");
        refresh();
        scheduleSync(true);
      }
    });
    es.addEventListener("c5RaceSync", () => scheduleSync(false));
    es.addEventListener("configUpdated", () => scheduleSync(true));
    // c5Rssi arrives several times a second; only its race flag matters here.
    es.addEventListener("c5Rssi", (e) => {
      const m = /"race":(true|false)/.exec(e.data);
      if (m && (m[1] === "true") !== (S.phase === "running")) scheduleSync(false);
    });
  }

  // ------------------------------------------------------------ demo race

  let demoRunning = false;
  function demo() {
    if (demoRunning) return;
    demoRunning = true;
    const names = ["Viper", "Nova", "Blaze", "Echo", "Rook", "Kite", "Flux", "Juno"];
    const colors = ["#ff3b3b", "#2f8bff", "#2ee07a", "#ffcc00", "#c45cff", "#ff8a1f", "#19d3e6", "#ff5ab4"];
    const mhz = BANDS[0][1];
    const groups = ["Qualifying / Group A", "Qualifying / Group B", "Semi-final 1", "Final"];
    let round = 0;
    let t = 0; // simulated race time in ms
    const next = {};
    const skill = {};
    const pending = {};
    S.maxLaps = 5;
    S.timeLimitS = 0;
    const roster = names.map((name, slot) => ({ slot, name, color: colors[slot], mhz: mhz[slot] }));

    function lineup() {
      S.group = groups[round++ % groups.length];
      setRoster(roster);
      clearLaps();
      S.startAt = 0;
      setPhase("idle");
      refresh();
      setTimeout(start, 6000 / Math.min(opt.speed, 2));
    }
    function start() {
      t = 0;
      for (const p of roster) {
        skill[p.slot] = 17500 + Math.random() * 5500;
        // Gate 1, then each lap: the next crossing is always the last one
        // plus the lap that will be reported, so laps add up to the clock.
        pending[p.slot] = Math.round(1800 + Math.random() * 1600);
        next[p.slot] = pending[p.slot];
      }
      S.startAt = Date.now();
      setPhase("running");
      refresh();
      const step = 50;
      const timer = setInterval(() => {
        t += step * opt.speed;
        S.startAt = Date.now() - t;
        let racing = 0;
        for (const p of roster) {
          const pilot = S.pilots.get(p.slot);
          if (pilot.finished) continue;
          racing++;
          if (t >= next[p.slot]) {
            onLap(p.slot, pilot.laps.length, pending[p.slot]);
            pending[p.slot] = Math.round(skill[p.slot] + (Math.random() - 0.5) * 2600);
            next[p.slot] += pending[p.slot];
          }
        }
        if (!racing || t > 200000) {
          clearInterval(timer);
          setPhase("finished");
          refresh();
          setTimeout(lineup, Math.max(opt.hold > 0 ? Math.min(opt.hold, 14) : 14, 4) * 1000);
        }
      }, step);
    }
    lineup();
  }

  // The Configuration preview sends new options without reloading.
  window.addEventListener("message", (e) => {
    if (!stage.isConnected || e.origin !== location.origin || !e.data || e.data.type !== "fpvgate-broadcast" || typeof e.data.query !== "string") return;
    const wasDemo = opt.demo;
    opt = parseOptions(e.data.query);
    opt.demo = wasDemo || opt.demo;
    mount();
    loadSponsors();
  });

  mount();
  loadSponsors();
  if (opt.demo) demo();
  else {
    connect();
    scheduleSync(true);
    // Catch heat, pilot and logo changes made while no race runs.
    setInterval(() => {
      if (S.phase !== "running") { scheduleSync(true); loadSponsors(); }
    }, 20000);
  }
})();
