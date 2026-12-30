/**
 * Multi-pilot broadcast overlay (data/broadcast.js) against a mocked gate,
 * and the Streaming & overlays builder (data/broadcast-settings.js).
 */

const names = ["Viper", "Nova", "Blaze", "Echo", "Rook", "Kite", "Flux", "Juno"];
const raceband = [5658, 5695, 5732, 5769, 5806, 5843, 5880, 5917];

function gate({ running = true, racers = 0b111, laps = {}, maxLaps = 3, state = "running" } = {}) {
  return {
    "/api/v1/info": {
      slots: names.map((name, slot) => ({ slot, name, color: "#ff0000", frequencyMhz: raceband[slot], enabled: true, racing: slot < 3 })),
      race: { state, groupName: "Heat 1" },
    },
    "/api/c5/race": {
      running,
      timestamp: 1234,
      racers,
      finished: 0,
      pilots: names.map((name, slot) => ({ slot, name, color: 0x00ff00, frequency: raceband[slot], laps: laps[slot] || [] })),
    },
    "/api/v1/race": { state, elapsedMs: 30000, maxLaps, timeLimitS: 0, groupName: "Heat 1", slots: [] },
  };
}

// jsdom's postMessage leaves origin empty, so send what a browser would.
const send = (query) => window.dispatchEvent(new MessageEvent("message", { origin: location.origin, data: { type: "fpvgate-broadcast", query } }));

let streams;
let responses;

function boot(query, snapshot) {
  responses = snapshot;
  streams = [];
  document.body.innerHTML = '<div id="stage"></div>';
  document.body.className = "";
  window.history.replaceState({}, "", "/broadcast.html?" + query);
  global.fetch = jest.fn(async (url) => {
    const image = /sponsor-image\?name=(\w+)/.exec(url);
    if (image) return { ok: true, blob: async () => ({ name: image[1] }) };
    const body = responses[url];
    return body ? { ok: true, json: async () => JSON.parse(JSON.stringify(body)) } : { ok: false, json: async () => ({}) };
  });
  global.EventSource = class {
    constructor(url) { this.url = url; this.listeners = {}; this.readyState = 1; streams.push(this); }
    addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
    emit(type, data) { (this.listeners[type] || []).forEach((fn) => fn({ data: typeof data === "string" ? data : JSON.stringify(data) })); }
  };
  global.EventSource.CLOSED = 2;
  jest.isolateModules(() => require("../data/broadcast.js"));
}

const visibleTags = () => [...document.querySelectorAll(".bc-tag")].filter((t) => !t.classList.contains("is-off"));
const towerOrder = () => [...document.querySelectorAll(".bc-row")]
  .sort((a, b) => parseFloat(a.style.transform.match(/-?[\d.]+/)[0]) - parseFloat(b.style.transform.match(/-?[\d.]+/)[0]))
  .map((r) => r.querySelector(".bc-row-name").textContent);

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

describe("broadcast overlay", () => {
  test("shows a tag for each racing pilot and orders the tower by laps, then time", async () => {
    // Nova has more crossings; Viper and Blaze are level, Blaze faster.
    boot("layers=tags,tower,clock", gate({ laps: { 0: [3000, 20000], 1: [2500, 19000, 19000], 2: [2800, 19500] } }));
    await jest.advanceTimersByTimeAsync(300);
    expect(visibleTags().map((t) => t.querySelector(".bc-name").textContent)).toEqual(["Viper", "Nova", "Blaze"]);
    expect(towerOrder()).toEqual(["Nova", "Blaze", "Viper"]);
    // Viper trails Blaze by 0.70 s at the same crossing count (23.00 vs 22.30), and
    // is behind the leader Nova (21.50 after two crossings) by 1.50 s.
    const viper = [...document.querySelectorAll(".bc-row")].find((r) => r.textContent.includes("Viper"));
    expect(viper.querySelector(".bc-row-gap").textContent).toBe("+1.50");
    expect(document.querySelector(".bc-clock-info small").textContent).toBe("Heat 1");
  });

  test("tile order can follow the racing pilots instead of the slot", async () => {
    boot("layers=tags&grid=2x2&fill=racers", gate({ racers: 0b10100000 }));
    await jest.advanceTimersByTimeAsync(300);
    const tags = [...document.querySelectorAll(".bc-tag")];
    expect(tags).toHaveLength(4);
    expect(tags.slice(0, 2).map((t) => t.querySelector(".bc-name").textContent)).toEqual(["Kite", "Juno"]);
    expect(tags[2].classList.contains("is-off")).toBe(true);
  });

  test("a live lap updates the tag, reorders the tower and calls the new leader", async () => {
    boot("layers=tags,tower,toast", gate({ laps: { 0: [3000, 22000], 1: [2500, 21000], 2: [2800, 22000] } }));
    await jest.advanceTimersByTimeAsync(300);
    expect(towerOrder()[0]).toBe("Nova");
    streams[0].emit("c5Lap", { pilot: 0, lap: 2, countedLap: 2, countedMs: 18000, lapTimeMs: 18000 });
    expect(towerOrder()[0]).toBe("Viper");
    const tag = visibleTags()[0];
    expect(tag.querySelector(".bc-last").textContent).toBe("18.00");
    expect(tag.querySelector(".bc-last").classList.contains("is-fastest")).toBe(true);
    expect(tag.querySelector(".bc-laps").textContent).toBe("LAP3/3");
    const toasts = [...document.querySelectorAll(".bc-toast")].map((t) => t.textContent);
    expect(toasts.join(" ")).toMatch(/FASTEST LAP\s*Viper\s*18\.00/);
    expect(toasts.join(" ")).toMatch(/NEW LEADER\s*Viper/);
  });

  test("a lap out of sequence refetches the race instead of guessing", async () => {
    boot("layers=tags", gate({ laps: { 0: [3000] } }));
    await jest.advanceTimersByTimeAsync(300);
    const calls = global.fetch.mock.calls.length;
    streams[0].emit("c5Lap", { pilot: 0, lap: 4, countedLap: 4, countedMs: 20000 });
    await jest.advanceTimersByTimeAsync(300);
    expect(global.fetch.mock.calls.length).toBeGreaterThan(calls);
    expect(global.fetch.mock.calls.map((c) => c[0])).toContain("/api/c5/race");
  });

  test("finishing at the lap limit marks the pilot and shows the results card", async () => {
    boot("layers=tags,results,toast&hold=0", gate({ laps: { 0: [3000, 20000, 20000], 1: [2500, 21000] } }));
    await jest.advanceTimersByTimeAsync(300);
    streams[0].emit("c5Lap", { pilot: 0, lap: 3, countedLap: 3, countedMs: 19000 });
    expect(visibleTags()[0].classList.contains("is-finished")).toBe(true);
    expect([...document.querySelectorAll(".bc-toast")].map((t) => t.textContent).join(" ")).toMatch(/WINNER\s*Viper/);
    responses = gate({ running: false, state: "idle", laps: { 0: [3000, 20000, 20000, 19000], 1: [2500, 21000] } });
    streams[0].emit("raceState", "stopped");
    await jest.advanceTimersByTimeAsync(2000);
    const card = document.querySelector(".bc-results");
    expect(card.classList.contains("show")).toBe(true);
    expect([...card.querySelectorAll(".bc-line-name")].map((n) => n.textContent)).toEqual(["Viper", "Nova"]);
    streams[0].emit("raceState", "cleared");
    expect(card.classList.contains("show")).toBe(false);
  });

  test("before the start the lineup card lists the heat's pilots", async () => {
    boot("layers=lineup", gate({ running: false, state: "idle" }));
    global.fetch.mockImplementation(async (url) => {
      const body = { ...gate({ running: false, state: "idle" })[url] };
      if (url === "/api/c5/race") { body.timestamp = 0; body.racers = 0; }
      return { ok: true, json: async () => body };
    });
    await jest.advanceTimersByTimeAsync(300);
    const card = document.querySelector(".bc-lineup");
    expect(card.classList.contains("show")).toBe(true);
    expect([...card.querySelectorAll(".bc-line-name")].map((n) => n.textContent)).toEqual(["Viper", "Nova", "Blaze"]);
    expect(card.querySelector(".bc-line-ch").textContent).toBe("R1");
  });

  test("auto-hide folds tag stats and slides the tower away until something changes", async () => {
    boot("layers=tags,tower", gate({ laps: { 0: [3000, 22000], 1: [2500, 21000], 2: [2800, 22000] } }));
    await jest.advanceTimersByTimeAsync(11000);
    const tower = document.querySelector(".bc-tower");
    expect(tower.classList.contains("is-hidden")).toBe(true);
    expect(visibleTags()[0].classList.contains("is-compact")).toBe(true);
    // A pass that takes the lead brings both back.
    streams[0].emit("c5Lap", { pilot: 0, lap: 2, countedLap: 2, countedMs: 18000 });
    jest.advanceTimersByTime(200);
    expect(tower.classList.contains("is-hidden")).toBe(false);
    expect(visibleTags()[0].classList.contains("is-compact")).toBe(false);
    await jest.advanceTimersByTimeAsync(9000);
    expect(tower.classList.contains("is-hidden")).toBe(true);
  });

  test("auto=0 keeps everything on screen", async () => {
    boot("layers=tags,tower&auto=0", gate({ laps: { 0: [3000, 22000] } }));
    await jest.advanceTimersByTimeAsync(11000);
    expect(document.querySelector(".bc-tower").classList.contains("is-hidden")).toBe(false);
    expect(visibleTags()[0].classList.contains("is-compact")).toBe(false);
  });

  test("a side panel shrinks the feed grid and docks the clock and tower beside it", async () => {
    boot("layers=tags,clock,tower&area=right&theme=neon", gate({ laps: { 0: [3000, 22000] } }));
    await jest.advanceTimersByTimeAsync(11000);
    expect(document.body.className).toContain("theme-neon");
    expect(document.querySelector(".bc-tiles").style.width).toBe("1520px");
    const side = document.querySelector(".bc-side");
    expect(side.querySelector(".bc-clock")).not.toBeNull();
    const tower = side.querySelector(".bc-tower");
    expect(tower.classList.contains("is-docked")).toBe(true);
    // Docked parts cover no feeds, so they never auto-hide.
    expect(tower.classList.contains("is-hidden")).toBe(false);
  });

  test("a bottom band holds the standings strip", async () => {
    boot("layers=strip&area=bottom", gate({ laps: { 0: [3000, 22000] } }));
    await jest.advanceTimersByTimeAsync(300);
    expect(document.querySelector(".bc-band .bc-strip.is-docked")).not.toBeNull();
  });

  test("sponsor logos load once and rotate through the clock slot", async () => {
    const snap = gate({ laps: { 0: [3000, 22000] } });
    snap["/api/sponsors"] = { sd: true, sponsors: [{ name: "Acme", bytes: 100 }, { name: "Zed", bytes: 200 }] };
    global.URL.createObjectURL = jest.fn((b) => "blob:" + b.name);
    boot("layers=clock&sp=clock&spin=5", snap);
    await jest.advanceTimersByTimeAsync(300);
    const on = () => document.querySelector(".bc-clock-logo img.on").getAttribute("src");
    expect(on()).toBe("blob:Acme");
    await jest.advanceTimersByTimeAsync(5000);
    expect(on()).toBe("blob:Zed");
    const imageFetches = global.fetch.mock.calls.filter((c) => String(c[0]).includes("sponsor-image"));
    expect(imageFetches).toHaveLength(2);
  });

  test("the preview can change options without a reload", async () => {
    boot("layers=tags", gate({ laps: { 0: [3000, 22000] } }));
    await jest.advanceTimersByTimeAsync(300);
    send("layers=clock&theme=arcade");
    await jest.advanceTimersByTimeAsync(50);
    expect(document.body.className).toContain("theme-arcade");
    expect(document.querySelector(".bc-tag")).toBeNull();
    expect(document.querySelector(".bc-clock")).not.toBeNull();
  });
});

describe("On Screen Displays builder", () => {
  function builder() {
    localStorage.clear();
    global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ sd: false, sponsors: [] }) }));
    document.body.innerHTML = '<div id="osdBroadcastHost"></div><div id="osdSingleHost"></div>';
    jest.isolateModules(() => require("../data/broadcast-settings.js"));
    return () => document.querySelector("[data-osd-url]").value;
  }
  const change = (el, checked) => { el.checked = checked; el.dispatchEvent(new Event("change", { bubbles: true })); };

  test("the default preset builds a short pilot-grid URL with the preview first", () => {
    const url = builder();
    expect(url()).toBe(location.origin + "/broadcast.html?layers=tags,clock,toast,results");
    const host = document.getElementById("osdBroadcastHost");
    expect(host.firstElementChild.querySelector(".osd-preview")).not.toBeNull();
    expect(document.querySelectorAll("[data-osd-preset]")).toHaveLength(5);
    expect(document.querySelectorAll("[data-osd-theme]")).toHaveLength(4);
    expect(document.querySelectorAll(".osd-single-card")).toHaveLength(3);
  });

  test("presets, elements and layout change the URL in place and are remembered", () => {
    const url = builder();
    const preview = document.querySelector(".osd-preview iframe");
    document.querySelector('[data-osd-preset="panel"]').click();
    expect(url()).toContain("layers=tags,clock,tower,toast,lineup,results");
    expect(url()).toContain("area=right");
    // Updated in place: the same preview frame survives every change.
    expect(document.querySelector(".osd-preview iframe")).toBe(preview);
    // Clock and tower positions do not apply in a side panel.
    expect(document.querySelector('[data-osd-field="clock"]').hidden).toBe(true);
    change(document.querySelector('[data-osd-layer="strip"]'), true);
    expect(document.querySelector('[data-osd-preset="custom"]').getAttribute("aria-checked")).toBe("true");
    document.querySelector('[data-osd-set="grid"][data-value="2x2"]').click();
    document.querySelector('[data-osd-theme="clean"]').click();
    expect(url()).toContain("grid=2x2");
    expect(url()).toContain("theme=clean");
    expect(JSON.parse(localStorage.getItem("fpvgateBroadcastOverlay")).preset).toBe("custom");
  });

  test("demo, guides, auto-hide and sponsor spots go in the OBS URL", () => {
    const url = builder();
    change(document.querySelector('[data-osd-flag="demo"]'), true);
    change(document.querySelector('[data-osd-flag="guides"]'), true);
    change(document.querySelector('[data-osd-flag="auto"]'), false);
    change(document.querySelector('[data-osd-spot="corner"]'), true);
    expect(url()).toContain("demo=1");
    expect(url()).toContain("bg=1");
    expect(url()).toContain("auto=0");
    expect(url()).toContain("sp=clock,break,corner");
  });

  test("without an SD card the sponsor list says so", async () => {
    builder();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(document.querySelector("[data-osd-logos]").textContent).toMatch(/Insert an SD card/);
  });
});
