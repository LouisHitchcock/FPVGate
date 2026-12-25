// Two pages open on one gate: saving on one must never undo the other's change,
// and names must reach the page as text.
// Run: PLAYWRIGHT_PATH=<playwright> node tests/browser/settings-two-pages.cjs
const { chromium } = require(process.env.PLAYWRIGHT_PATH || "playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(process.env.FPVGATE_UI_DATA || path.join(__dirname, "../../data"));
const executablePath = process.env.FPVGATE_BROWSER || "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const HTML = "<img src=x onerror=window.__ran=1>";

const freshConfig = () => ({
  freq: 5658, bandIndex: 4, channelIndex: 0, minLap: 41, enterRssi: 120, exitRssi: 100, maxLaps: 5, maxHeatTime30s: 0, finishGraceS: 30,
  receiverRadio: 0, raceSyncMode: 0, syncedTimers: [], masterHostname: "", timerNumber: 1, eventMode: 0, practiceMode: 0,
  anType: 2, anRate: 10, beepVolume: 70, name: "Ana", pilotCallsign: "ANA", pilotPhonetic: "Ana", pilotColor: 33023,
  theme: "oceanic", selectedVoice: "default", lapFormat: "laptime", lapPrefix: 1, ssid: "Club", pwd: "secret123", gateName: "Gate A",
  ledCount: 12, ledBrightness: 80, ledPreset: 2, ledSpeed: 5, batteryType: 0, batteryCells: 6, batteryVoltageDivider: 3, lowBatteryAlarmPerCell: 3.4,
  batteryAlarmEnabled: 1, tracksEnabled: 1, selectedTrackId: 1, speakerEnabled: 0, raceCountdownMode: 1,
});
const race = {
  timestamp: 1700000000, name: HTML, tag: HTML, pilotName: HTML, pilotCallsign: HTML, trackName: HTML, notes: HTML,
  band: "R", channel: 1, frequency: 5658, fastestLap: 9000, medianLap: 9000, best3LapsTotal: 0, totalDistance: 0, lapTimes: [1000, 9000, 9500],
  pilots: [{ name: HTML, lapTimes: [1000, 9000, 9500], color: 255, fastestLap: 9000 }, { name: HTML, lapTimes: [1200, 9100, 9400], color: 65280, fastestLap: 9100 }],
};

(async () => {
  const browser = await chromium.launch({ executablePath, headless: true });
  const errors = [];
  let config = freshConfig(), writes = [], pages = [], configFails = false;

  const notify = () => Promise.all(pages.map((p) => p.evaluate(() => window.__emit && window.__emit("configUpdated", "1")).catch(() => {})));
  async function open(name) {
    const page = await (await browser.newContext()).newPage();
    page.on("pageerror", (e) => errors.push(`${name}: ${e.message}`));
    page.on("dialog", (d) => d.accept());
    await page.addInitScript(() => {
      const streams = [];
      window.EventSource = class { constructor() { this.on = {}; streams.push(this); } addEventListener(t, f) { (this.on[t] = this.on[t] || []).push(f); } close() {} };
      window.__emit = (type, data) => streams.forEach((s) => (s.on[type] || []).forEach((f) => f({ data })));
    });
    await page.route("**/*", async (route) => {
      const req = route.request(), url = new URL(req.url());
      if (url.hostname !== "fpvgate.test") return route.abort();
      if (url.pathname === "/config") {
        if (req.method() === "POST") {
          const body = req.postDataJSON();
          writes.push({ page: name, body });
          Object.assign(config, body);
          await route.fulfill({ json: { status: "OK" } });
          return notify();
        }
        return configFails ? route.abort() : route.fulfill({ json: config });
      }
      if (url.pathname.startsWith("/races")) return route.fulfill({ json: { races: [race], total: 1 } });
      if (url.pathname === "/tracks") return route.fulfill({ json: { tracks: [{ trackId: 1, name: HTML, distance: 120, tags: HTML, notes: HTML }] } });
      const file = path.join(root, url.pathname === "/" ? "index.html" : url.pathname);
      if (fs.existsSync(file) && fs.statSync(file).isFile()) return route.fulfill({ path: file });
      return route.fulfill({ json: { status: "OK", running: false, hostname: HTML } });
    });
    await page.goto("http://fpvgate.test/", { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => typeof configLoaded !== "undefined" && configLoaded, null, { timeout: 20000 });
    pages.push(page);
    return page;
  }
  const save = (page) => page.evaluate(() => saveConfig().then(() => true, (e) => e.message));
  const setField = (page, id, value) => page.evaluate(([id, value]) => {
    const el = document.getElementById(id);
    el.value = value;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }, [id, value]);
  const settle = (page) => page.waitForTimeout(1600);

  try {
    const a = await open("A"), b = await open("B");
    await settle(a);
    assert.deepEqual(writes, [], "Opening a page must not write settings");
    assert.equal(await save(a), true);
    assert.deepEqual(writes, [], "Saving an unchanged form sends nothing");

    // B changes the pilot name; A, loaded before that, changes the lap limit.
    await setField(b, "pname", "Bea");
    await settle(b);
    assert.equal(config.name, "Bea");
    await setField(a, "maxLaps", "7");
    await settle(a);
    assert.equal(config.maxLaps, 7);
    assert.equal(config.name, "Bea", "A's save put the old pilot name back");
    assert.deepEqual(Object.keys(writes.at(-1).body), ["maxLaps"]);

    // Opening Settings within a second of an edit keeps the edit.
    await setField(a, "pname", "Cy");
    await a.evaluate(() => openSettingsModal());
    await settle(a);
    assert.equal(config.name, "Cy", "Opening Settings dropped an unsaved edit");
    assert.equal(await a.inputValue("#pname"), "Cy");
    assert.deepEqual(writes.filter((w) => Object.keys(w.body).length > 3), [], "A save carried settings nobody changed");
    assert.deepEqual(await a.evaluate(() => [...document.querySelectorAll("#settingsModal :invalid")].map((n) => `${n.id}=${n.value}`)), []);
    const before = writes.length;
    assert.equal(await save(a), true);
    assert.equal(writes.length, before, "Loading Settings left fields marked as changed");

    // Thresholds go together, and a 4.1 s minimum lap is not rounded down.
    await a.evaluate(() => { enterRssiInput.value = 130; updateEnterRssi(enterRssiInput, 130); });
    await setField(a, "minLap", "4.6");
    await settle(a);
    assert.equal(config.minLap, 46);
    assert.equal(config.enterRssi, 130);
    assert.equal(config.exitRssi, 100);

    // Names are text, wherever they are listed.
    await a.evaluate(async () => {
      allTracks = [{ trackId: 1, name: "<img src=x onerror=window.__ran=1>", distance: 1, tags: "<img src=x onerror=window.__ran=1>", notes: "<img src=x onerror=window.__ran=1>" }];
      displayTracks();
      await Promise.resolve(loadRaceHistory());
    });
    await a.waitForSelector(".race-item", { state: "attached" });
    await a.evaluate((r) => {
      currentDetailRace = r;
      renderMultiPilotDetailHistory();
      renderHistoryLapTimesChart();
      renderHistoryConsistencyChart();
      const pilots = r.pilots.map((p) => ({ ...p, color: "#ff0000", lapTimes: p.lapTimes.map((t) => t / 1000) }));
      renderLapTimesChart(pilots, "raceAnalysisContent");
      renderConsistencyChart(pilots, "raceAnalysisContent");
    }, race);
    await a.waitForTimeout(300);
    assert.equal(await a.evaluate(() => window.__ran), undefined, "A name ran as HTML");
    assert.equal(await a.locator("img[src=x]").count(), 0);

    // Settings could not be read: the form shows defaults, which are not sent.
    config = freshConfig();
    writes = [];
    pages = [];
    configFails = true;
    const c = await open("C");
    configFails = false;
    await setField(c, "maxLaps", "9");
    await settle(c);
    assert.deepEqual(writes.map((w) => w.body), [{ maxLaps: 9 }]);
    assert.equal(config.ssid, "Club");

    assert.deepEqual(errors, []);
    console.log("Two-page settings, pending edits, failed load and name escaping passed.");
  } finally {
    await browser.close();
  }
})().catch((e) => { console.error(e); process.exitCode = 1; });
