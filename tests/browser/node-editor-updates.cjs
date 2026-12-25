// Node Editor: an update from the gate must not disturb a drag or typing, and
// seeding must say when pilots do not fit the connected groups.
//   PLAYWRIGHT_PATH=<playwright> node tests/browser/node-editor-updates.cjs
//   FPVGATE_UI_DATA=<dir> checks another copy of data/.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require(process.env.PLAYWRIGHT_PATH || "playwright");

const root = path.resolve(process.env.FPVGATE_UI_DATA || path.join(__dirname, "../../data"));
const browserPath = process.env.FPVGATE_BROWSER || "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const page0 = `<!doctype html><link rel="stylesheet" href="/event-graph.css" data-node-graph>
<body style="margin:0"><section id="host" style="width:1400px;height:800px"></section><script type="module">
import { mountEventGraph } from "/event-graph.js";
const pilots = Array.from({ length: 10 }, (_, i) => ({ id: i + 1, name: "Pilot " + (i + 1), freq: 5658 }));
const event = { version: 3, name: "Test", nextId: 50, pilots, races: [], active: null, seed: "roster", groupSize: 4, band: "R",
  formats: [{ id: 20, name: "3 laps", maxLaps: 3, timeLimitS: 0, minLapS: 3, countdown: 1, win: "first_to" }],
  groups: [{ id: 30, name: "Group A", formatId: 20, pilotIds: [], overrides: {} }],
  graphFlow: { seeders: [{ id: 40, name: "Seeder", source: "roster", method: "roster", groupSize: 4, targetGroupIds: [30] }], cutlines: [], stages: {} },
  schedule: { blocks: [{ id: 41, kind: "rotate", groupIds: [30], times: 1 }], pos: 0 } };
let version = 1;
window.saved = [];
const api = () => ({ event: structuredClone(event), version: String(version), locked: "", running: "", channelOptions: () => "",
  sequence: blocks => blocks.flatMap(b => Array.from({ length: b.times }, () => b.groupIds).flat()), hasRaces: () => false, keep() {},
  assignChannels() {}, podium: () => [], resultsTable: () => "",
  async saveLayout(layout) { window.saved.push(layout); event.graphLayout = layout; version++; window.redraw(); return ""; } });
const editor = mountEventGraph(document.getElementById("host"), api());
window.redraw = () => editor.update(api());
window.gateChanged = () => { version++; editor.update(api()); };
window.draft = () => editor.state().draft;
window.ready = true;
</script>`;

(async () => {
  const browser = await chromium.launch({ executablePath: browserPath, headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 850 } });
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.route("**/*", route => {
      const url = new URL(route.request().url());
      if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: page0 });
      if (url.pathname === "/api/event-templates") return route.fulfill({ json: { templates: [] } });
      const file = path.join(root, url.pathname.slice(1));
      if (!fs.existsSync(file)) return route.fulfill({ status: 404, body: "" });
      return route.fulfill({ path: file, contentType: file.endsWith(".js") ? "text/javascript" : "text/css" });
    });
    const failed = [];
    const check = async (name, fn) => {
      await page.goto("http://fpvgate.test/");
      await page.waitForFunction(() => window.ready);
      await page.waitForTimeout(100);
      try { await fn(); console.log("ok   " + name); } catch (error) { failed.push(name); console.log("FAIL " + name + ": " + error.message.split("\n")[0]); }
    };

    for (const redraw of ["redraw", "gateChanged"]) {
      await check(`a card dragged through ${redraw} is not thrown into the corner`, async () => {
        const title = page.locator('[data-ng-node="group-30"] .ng-title');
        const before = await page.locator('[data-ng-node="group-30"]').evaluate(el => [el.offsetLeft, el.offsetTop]);
        const box = await title.boundingBox();
        await page.mouse.move(box.x + 10, box.y + 10);
        await page.mouse.down();
        await page.mouse.move(box.x + 50, box.y + 50, { steps: 4 });
        await page.evaluate(name => window[name](), redraw);
        await page.mouse.move(box.x + 90, box.y + 90, { steps: 4 });
        await page.mouse.up();
        await page.waitForTimeout(100);
        const after = await page.locator('[data-ng-node="group-30"]').evaluate(el => [el.offsetLeft, el.offsetTop]);
        const saved = await page.evaluate(() => window.saved.at(-1)?.["group-30"] ?? null);
        if (redraw === "redraw") {
          assert.ok(after[0] > before[0] && after[1] > before[1], `card moved from ${before} to ${after}`);
          assert.deepEqual(saved, { x: after[0], y: after[1] });
        } else {
          // The plan changed underneath, so the card returns to the gate's place.
          assert.deepEqual(after, before);
          assert.equal(saved, null);
        }
      });
      await check(`names being typed survive ${redraw}`, async () => {
        await page.locator('.ng-library [data-ng-act="add-pilots-node"]').click();
        const names = page.locator("[data-ng-names]");
        await names.click();
        await page.keyboard.type("Alex\nJam");
        await page.evaluate(name => window[name](), redraw);
        await page.keyboard.type("ie");
        assert.equal(await names.inputValue(), "Alex\nJamie");
      });
      await check(`a name edited through ${redraw} is still saved to the draft`, async () => {
        await page.locator('[data-ng-node="group-30"] .ng-title').click();
        const field = page.locator('.ng-inspector [data-ng-field="name"]');
        await field.fill("Fin");
        await page.evaluate(name => window[name](), redraw);
        await page.keyboard.type("al");
        await page.keyboard.press("Tab");
        assert.equal(await page.evaluate(() => window.draft().groups[0].name), "Final");
      });
    }
    await check("a committed value is still tidied on screen", async () => {
      await page.locator('[data-ng-node="format-20"] .ng-title').click();
      const laps = page.locator('.ng-inspector [data-ng-field="maxLaps"]');
      await laps.fill("99");
      await page.keyboard.press("Enter");
      await page.evaluate(() => window.redraw());
      assert.equal(await laps.inputValue(), "63");
    });
    await check("seeding ten pilots into one group says two are left out", async () => {
      await page.locator('[data-ng-node="seeder-40"] [data-ng-act="run-seeder"]').click();
      assert.match(await page.locator(".ng-status").textContent(), /2 pilots have no seat/);
    });
    assert.deepEqual(errors, []);
    if (failed.length) throw new Error(`${failed.length} failed`);
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error.message); process.exitCode = 1; });
