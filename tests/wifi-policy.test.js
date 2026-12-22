const fs = require("fs");
const path = require("path");
const vm = require("vm");
const script = fs.readFileSync(path.join(__dirname, "../data/script.js"), "utf8");

function wifiContext() {
  const controls = {};
  const ctx = vm.createContext({
    document: { getElementById(id) { return controls[id] ||= { dataset: {} }; } },
    Option: function(label, value) { this.label = label; this.value = value; }
  });
  controls.wifiRegion = {
    dataset: {},
    replaceChildren() { this.options = []; },
    add(option) { this.options.push(option); }
  };
  vm.runInContext(script.slice(script.indexOf("function showWifiProfile"), script.indexOf("async function applyWiFiSettings")), ctx);
  return { ctx, controls };
}

test("performance settings round trip and keep the legacy 11 dBm index", () => {
  const { ctx, controls } = wifiContext();
  expect(ctx.readWifiProfile()).toBeUndefined();
  for (const wifiPolicy of [0, 1, 2 | 256, 2 | 44 | 64 | 256 | 2048]) {
    ctx.loadWifiProfile({ wifiPolicy, wifiLimit: 44, wifiRegion: "worldwide" });
    expect(ctx.readWifiProfile()).toBe(wifiPolicy);
    expect(ctx.changedWifiProfile()).toBeUndefined();
    if (wifiPolicy === 0) {
      controls.wifiProfile.value = "1";
      expect(ctx.changedWifiProfile()).toBe(1);
      controls.wifiProfile.value = "0";
    }
    expect(controls.wifiCustom.hidden).toBe((wifiPolicy & 3) !== 2);
  }
  // A Custom word saved by the old power selector is rewritten with index 2.
  ctx.loadWifiProfile({ wifiPolicy: 2 | (8 << 7), wifiLimit: 80, wifiRegion: "us" });
  expect(ctx.readWifiProfile()).toBe(2 | 256);
});

test("region selector shows board-limited power and only sends changes", () => {
  const { ctx, controls } = wifiContext();
  const region = controls.wifiRegion;
  expect(ctx.changedWifiRegion()).toBeUndefined();

  ctx.loadWifiProfile({ wifiPolicy: 0, wifiLimit: 80, wifiRegion: "uk-eu" });
  expect(region.options.map(o => o.value)).toEqual(["worldwide", "uk-eu", "us", "au-nz"]);
  expect(region.options.map(o => o.label)).toEqual(
    ["Worldwide (16 dBm)", "UK / EU (18 dBm)", "US (20 dBm)", "AU / NZ (20 dBm)"]);
  expect(region.value).toBe("uk-eu");
  expect(controls.wifiRegionPower.textContent).toContain("18 dBm");
  expect(ctx.changedWifiRegion()).toBeUndefined();
  region.value = "us";
  expect(ctx.changedWifiRegion()).toBe("us");

  ctx.loadWifiProfile({ wifiPolicy: 0, wifiLimit: 44, wifiRegion: "us" });
  expect(region.options.map(o => o.label)).toEqual(
    ["Worldwide (11 dBm)", "UK / EU (11 dBm)", "US (11 dBm)", "AU / NZ (11 dBm)"]);
  ctx.showWifiRegion();
  expect(controls.wifiRegionPower.textContent).toContain("11 dBm");

  ctx.loadWifiProfile({ wifiPolicy: 0, wifiLimit: 80, wifiRegion: "mars" });
  expect(region.value).toBe("worldwide");
});

test("an SSE outage beyond ten attempts schedules one capped retry per failed stream", () => {
  const delays = [];
  const ctx = vm.createContext({
    eventSource: { close: jest.fn() }, EventSource: {OPEN: 1},
    updateConnectionStatus: jest.fn(), setupWiFiEvents: jest.fn(),
    eventSourceReconnectTimer: null, eventSourceReconnectAttempts: 0,
    RECONNECT_DELAY_MS: 2000, MAX_RECONNECT_DELAY_MS: 30000,
    setTimeout(fn, delay) { delays.push(delay); return delays.length; }
  });
  const start = script.indexOf("function (e)", script.indexOf('"error",', script.indexOf("function setupWiFiEvents")));
  const handler = vm.runInContext("(" + script.slice(start, script.indexOf("},", start) + 1) + ")", ctx);
  for (let attempt = 0; attempt < 15; attempt++) {
    ctx.eventSourceReconnectTimer = null;
    handler({target:ctx.eventSource});
    handler({target:ctx.eventSource});
  }
  expect(delays).toEqual([2000, 4000, 8000, 16000, ...Array(11).fill(30000)]);
});
