/**
 * Race leader colour and the lap order it is based on (data/script.js), and the
 * Gate 1 pass in the single-pilot broadcast overlay (data/broadcast.js).
 * tests/browser/settings-two-pages.cjs covers saving and name escaping.
 */
const fs = require("fs");
const path = require("path");
const script = fs.readFileSync(path.join(__dirname, "../data/script.js"), "utf8").replace(/\r\n/g, "\n");

function pick(name) {
  const at = script.indexOf(`function ${name}(`);
  if (at < 0) throw new Error(name);
  return script.slice(at, script.indexOf("\n}\n", at) + 2);
}

describe("race leader", () => {
  const { findRaceLeader } = new Function(
    `${["fastest3Consecutive", "leaderScore", "findRaceLeader"].map(pick).join("\n")}; return { findRaceLeader };`)();
  const pilot = (name, ...lapTimes) => ({ name, lapTimes });

  test("Gate 1 is not a lap time", () => {
    // Ana is two seconds from the gate at the start but slower on every lap.
    const ana = pilot("Ana", 2, 12, 12, 12);
    const bea = pilot("Bea", 5, 10, 11, 10);
    for (const mode of [2, 3, 5]) expect(findRaceLeader([ana, bea], mode).name).toBe("Bea");
  });

  test("equal laps: whoever completed them first leads", () => {
    expect(findRaceLeader([pilot("Ana", 3, 12), pilot("Bea", 2, 11)], 1).name).toBe("Bea");
    expect(findRaceLeader([pilot("Ana", 3, 12, 12), pilot("Bea", 2, 11)], 1).name).toBe("Ana");
  });

  test("nobody leads on lap time before a lap is complete", () => {
    for (const mode of [2, 3, 5]) expect(findRaceLeader([pilot("Ana", 2), pilot("Bea", 3)], mode)).toBeNull();
    expect(findRaceLeader([], 1)).toBeNull();
  });

  test("C5 racers are compared", () => {
    const collect = new Function("c5ReceiverSelected", "c5RaceRacers", "c5Race", `${pick("collectAllPilots")}; return collectAllPilots;`)(
      () => true, () => [{ slot: 0, label: "Ana", color: "#ff0000" }, { slot: 3, label: "Bea", color: "#00ff00" }], { laps: { 3: [2, 9] } });
    expect(collect()).toEqual([{ name: "Bea", color: "#00ff00", lapTimes: [2, 9] }]);
  });
});

describe("single-pilot overlay", () => {
  let stream, laps;
  const reply = () => ({
    "/api/v1/info": { slots: [{ slot: 0, name: "Ana", color: "#ff0000", frequencyMhz: 5658 }], race: { state: "running" } },
    "/api/v1/race": { state: "running", elapsedMs: 3000, maxLaps: 5, timeLimitS: 0, slots: [{ slot: 0, laps }] },
  });

  beforeEach(async () => {
    jest.useFakeTimers();
    laps = [];
    document.body.innerHTML = '<div id="stage"></div>';
    window.history.replaceState({}, "", "/broadcast.html?layers=tags,tower");
    global.fetch = jest.fn(async (url) => (reply()[url] ? { ok: true, json: async () => reply()[url] } : { ok: false }));
    global.EventSource = class {
      constructor() { this.on = {}; this.readyState = 1; stream = this; }
      addEventListener(type, fn) { this.on[type] = fn; }
    };
    jest.isolateModules(() => require("../data/broadcast.js"));
    stream.on.open && stream.on.open({});
    await jest.advanceTimersByTimeAsync(400);
  });
  afterEach(() => jest.useRealTimers());

  const lapsShown = () => document.querySelector(".bc-row-laps").textContent;
  const lap = async (ms) => { stream.on.lap({ data: String(ms) }); await jest.advanceTimersByTimeAsync(400); };

  test("the first crossing is Gate 1, not lap 1", async () => {
    await lap(2500);
    const afterGate1 = lapsShown();
    laps = [10000];
    await lap(10000);
    expect(afterGate1).toBe("L0");
    expect(lapsShown()).toBe("L1");
  });

  test("an overlay opened after Gate 1 catches up from the gate", async () => {
    laps = [10000];
    await lap(10000);
    expect(lapsShown()).toBe("L1");
    laps = [10000, 9000];
    await lap(9000);
    expect(lapsShown()).toBe("L2");
  });
});
