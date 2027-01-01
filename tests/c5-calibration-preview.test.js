const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const source = fs.readFileSync(path.join(__dirname, "../data/c5-multipilot.js"), "utf8");

function calibrationPage() {
  document.body.innerHTML = '<div id="c5Panel"></div>';
  const saveConfig = jest.fn();
  const context = vm.createContext({ document, console, performance, setTimeout, clearTimeout, saveConfig,
    requestAnimationFrame: () => 0 });
  const c5 = vm.runInContext(source + "\nC5UI;", context);
  c5.load([{ id: 0, frequency: 5658, enterRssi: 100, exitRssi: 80 }], 30);
  const get = id => document.getElementById(id);
  const deliver = level => c5.onRssi({ on: true, freq: [5658], rssi: level == null ? [] : [level * 4] });
  function capture(trace) {
    deliver(40);
    get("c5pCalStart").click();
    for (let i = 0; i < 20; i++) { deliver(40); jest.advanceTimersByTime(200); }
    jest.advanceTimersByTime(1000);
    trace.forEach(deliver);
  }
  return { c5, get, capture, saveConfig };
}

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());


test("only complete excursions count toward a threshold suggestion", () => {
  const { c5, get, capture, saveConfig } = calibrationPage();
  capture([120, 40, 120, 40, 120, null, 40, 120, 40, 120]);
  get("c5pCalStop").click();
  expect(get("c5pCalPreview").textContent).toContain("2 passes");
  expect(get("c5pCalApply").hidden).toBe(true);
  expect(c5.getProfilesForSave()[0]).toMatchObject({ enterRssi: 100, exitRssi: 80 });
  expect(saveConfig).not.toHaveBeenCalled();
});

test("three complete passes preview thresholds until explicitly applied", () => {
  const { c5, get, capture, saveConfig } = calibrationPage();
  capture([40, 120, 40, 120, 40, 120, 40]);
  get("c5pCalStop").click();
  expect(get("c5pCalPreview").textContent).toContain("3 passes");
  expect(c5.getProfilesForSave()[0]).toMatchObject({ enterRssi: 100, exitRssi: 80 });
  expect(saveConfig).not.toHaveBeenCalled();
  get("c5pCalApply").click();
  jest.advanceTimersByTime(1000);
  expect(c5.getProfilesForSave()[0]).toMatchObject({ enterRssi: 84, exitRssi: 60 });
  expect(saveConfig).toHaveBeenCalledTimes(1);
});
