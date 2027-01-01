/** Stalled voice clips, history failures and pilot import limits. */
const fs = require("fs");
const path = require("path");
const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8").replace(/\r\n/g, "\n");
const script = read("data/script.js");
const pick = (name) => {
  const at = script.search(new RegExp(`(async )?function ${name}\\(`));
  return script.slice(at, script.indexOf("\n}\n", at) + 2);
};

describe("voice clips", () => {
  const source = read("data/audio-announcer.js");
  const at = source.indexOf("    async playPrerecorded(");
  const body = source.slice(at, source.indexOf("\n    }\n", at) + 6);
  const make = (audio) => new Function(`return new (class { constructor(a) { this.reusableAudio = a; this.rate = 1; this.volume = 1; }
    async loadAudioSource() { return "blob:x"; }\n${body} })(arguments[0]);`)(audio);
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  test("a clip that never starts or never ends is given up", async () => {
    for (const play of [() => new Promise(() => {}), async () => {}]) {
      const audio = { readyState: 4, duration: 2, currentTime: 0, play, pause: jest.fn() };
      const failed = make(audio).playPrerecorded("lap").then(() => null, (e) => e.message);
      await jest.advanceTimersByTimeAsync(9000);
      expect(await failed).toMatch(/stalled/);
      expect(audio.pause).toHaveBeenCalled();
    }
  });

  test("a clip that plays through is left alone", async () => {
    const audio = { readyState: 4, duration: 6, currentTime: 0, play: async () => {}, pause: jest.fn() };
    const done = make(audio).playPrerecorded("lap");
    await jest.advanceTimersByTimeAsync(6000);
    audio.onended();
    await done;
    await jest.advanceTimersByTimeAsync(20000);
    expect(audio.pause).not.toHaveBeenCalled();
  });
});

test("a refused history change is shown and the list is read again", async () => {
  const run = async (reply) => {
    const calls = { alert: jest.fn(), loadRaceHistory: jest.fn(), closeRaceDetails: jest.fn() };
    const fetch = async () => reply;
    new Function("fetch", "confirm", "alert", "i18n", "loadRaceHistory", "closeRaceDetails", "console",
      `${pick("gateResult")}\n${pick("clearAllRaces")}\nclearAllRaces();`)(
      fetch, () => true, calls.alert, { t: (k, p) => `${k} ${p ? p.msg : ""}` }, calls.loadRaceHistory, calls.closeRaceDetails, { error() {} });
    await new Promise((r) => setTimeout(r, 5));
    expect(calls.loadRaceHistory).toHaveBeenCalledTimes(1);
    return calls;
  };
  const refused = await run({ ok: true, status: 200, json: async () => ({ status: "ERROR", message: "storage busy" }) });
  expect(refused.alert.mock.calls[0][0]).toContain("storage busy");
  expect(refused.closeRaceDetails).not.toHaveBeenCalled();
  const fine = await run({ ok: true, status: 200, json: async () => ({ status: "OK" }) });
  expect(fine.alert).not.toHaveBeenCalled();
});

test("an imported pilot always has Exit below Enter", () => {
  const line = read("data/event.js").match(/const exitFor = (.*);/)[1];
  const exitFor = new Function(`return ${line}`)();
  expect(exitFor({ enter: 120, exit: 0 })).toBe(116);
  expect(exitFor({ enter: 120, exit: 100 })).toBe(100);
  expect(exitFor({ enter: 80, exit: 90 })).toBe(76);
});
