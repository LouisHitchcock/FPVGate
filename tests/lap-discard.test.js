/**
 * Discarding a lap, as RotorHazard does: the pass stays recorded and can be
 * restored, but stops counting and its time folds into the next lap.
 *
 * Saved races keep counted lapTimes (so results, analytics and exports are
 * unchanged) plus discardedPasses, each a time from the race start. Runs the
 * real functions from script.js.
 */
const fs = require("fs");
const path = require("path");

const SRC = fs.readFileSync(path.join(__dirname, "..", "data", "script.js"), "utf8");

function extractBody(name) {
  const head = `function ${name}(`;
  const at = SRC.indexOf(head);
  if (at < 0) throw new Error(`function ${name} not found in script.js`);
  let depth = 0;
  for (let j = SRC.indexOf("{", at); j < SRC.length; j++) {
    if (SRC[j] === "{") depth++;
    else if (SRC[j] === "}" && --depth === 0) return SRC.slice(at, j + 1);
  }
  throw new Error(`unbalanced braces in ${name}`);
}

const names = ["segmentsToAbsPasses", "absPassesToSegments", "withDiscardedPasses", "countedLapTimes", "discardedByLap"];
const api = new Function(`${names.map(extractBody).join("\n")}\nreturn { ${names.join(", ")} };`)();

test("a discarded pass folds into the next counted lap", () => {
  // Passes at 3 s (Gate 1), 13 s, 15 s (a double pass), 26 s.
  const raw = [3000, 10000, 2000, 11000];
  expect(api.countedLapTimes(raw, [15000])).toEqual([3000, 10000, 13000]);
});

test("saved counted laps and discarded passes give back every pass", () => {
  const saved = { lapTimes: [3000, 10000, 13000], discardedPasses: [15000] };
  expect(api.withDiscardedPasses(saved.lapTimes, saved.discardedPasses))
    .toEqual({ lapTimes: [3000, 10000, 2000, 11000], discardedPasses: [15000] });
});

test("restoring a pass is lossless", () => {
  const { lapTimes, discardedPasses } = api.withDiscardedPasses([3000, 10000, 13000], [15000]);
  expect(api.countedLapTimes(lapTimes, [])).toEqual([3000, 10000, 2000, 11000]);
  expect(api.countedLapTimes(lapTimes, discardedPasses)).toEqual([3000, 10000, 13000]);
});

test("a discarded Gate 1 makes the next pass Gate 1", () => {
  expect(api.countedLapTimes([1500, 2500, 10000], [1500])).toEqual([4000, 10000]);
});

test("a discarded last pass drops its time from the counted laps", () => {
  expect(api.countedLapTimes([3000, 10000, 4000], [17000])).toEqual([3000, 10000]);
});

test("old races without discards are unchanged", () => {
  expect(api.withDiscardedPasses([3000, 10000], undefined)).toEqual({ lapTimes: [3000, 10000], discardedPasses: [] });
  expect(api.countedLapTimes([3000, 10000], undefined)).toEqual([3000, 10000]);
});

test("discards that sit on a counted pass, or are invalid, are ignored", () => {
  expect(api.withDiscardedPasses([3000, 10000], [3000, 0, -5, "x"]).discardedPasses).toEqual([]);
});

test("the lap table places each discarded split under the lap it folded into", () => {
  const d = api.discardedByLap([3000, 10000, 13000], [15000, 30000]);
  expect(d.folded(0)).toEqual([]);
  expect(d.folded(1)).toEqual([]);
  expect(d.folded(2)).toEqual([2000]);
  expect(d.trailing).toEqual([4000]);
  expect(d.count).toBe(2);
});
