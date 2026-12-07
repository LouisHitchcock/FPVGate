const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require(process.env.PLAYWRIGHT_PATH || "playwright");

const root = path.resolve(process.env.FPVGATE_UI_DATA || path.join(__dirname, "../../data"));
const evidence = process.env.FPVGATE_UI_EVIDENCE;
const fixture = {
  version: 3, name: "Club race", nextId: 10, gateRevision: 1,
  pilots: [{ id: 2, name: "Sam", freq: 5658, enter: 120, exit: 90 }, { id: 3, name: "Jo", freq: 5732, enter: 120, exit: 90 }],
  formats: [{ id: 1, name: "3 laps", maxLaps: 3, minLapS: 3, timeLimitS: 0, countdown: 1, win: "first_to" }],
  groups: [{ id: 4, name: "Alpha", formatId: 1, pilotIds: [2], overrides: {} },
    { id: 5, name: "Bravo & <Club>", formatId: 1, pilotIds: [3], overrides: {} }],
  schedule: { blocks: [{ id: 6, kind: "each", groupIds: [4], times: 1 }], pos: 0, auto: true, requireReview: true },
  active: null, races: [],
};

async function run() {
  const browser = await chromium.launch({
    executablePath: process.env.FPVGATE_BROWSER || "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    headless: true,
  });
  try {
    const page = await browser.newPage({ viewport: { width: 1260, height: 900 } });
    page.setDefaultTimeout(10000);
    const errors = [], writes = [], graphRequests = [];
    let event = structuredClone(fixture);
    page.on("pageerror", error => errors.push(error.message));
    await page.addInitScript(() => { window.EventSource = class { addEventListener() {} close() {} }; });
    const config = {
      freq: 5658, bandIndex: 4, channelIndex: 0, minLap: 30, maxLaps: 3, receiverRadio: 2, raceSyncMode: 3,
      eventMode: 1, theme: "oceanic", anType: 2, anRate: 10, selectedVoice: "default", c5Pilots: [],
    };
    await page.route("**/*", async route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.hostname !== "fpvgate.test") return route.abort();
      if (url.pathname === "/api/event") {
        if (request.method() === "GET") return route.fulfill({ json: event });
        const update = request.postDataJSON();
        writes.push(update);
        if (update.gateRevision !== event.gateRevision) return route.fulfill({ status: 409, json: {} });
        event = { ...update, gateRevision: event.gateRevision + 1 };
        return route.fulfill({ json: { revision: event.gateRevision } });
      }
      if (url.pathname === "/config") return route.fulfill({ json: config });
      if (url.pathname === "/races") return route.fulfill({ json: { races: [] } });
      if (url.pathname === "/tracks") return route.fulfill({ json: { tracks: [] } });
      if (url.pathname === "/api/c5/race") return route.fulfill({ json: { gateManaged: true, running: false, pilots: [] } });
      const name = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
      const file = path.join(root, name);
      if (name === "event-graph.js") graphRequests.push(name);
      const mime = { ".js": "text/javascript", ".html": "text/html", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml" }[path.extname(file)];
      if (fs.existsSync(file) && fs.statSync(file).isFile()) return route.fulfill({ path: file, contentType: mime });
      if (fs.existsSync(file + ".gz")) {
        return route.fulfill({ path: file + ".gz", contentType: mime, headers: { "Content-Encoding": "gzip" } });
      }
      return route.fulfill({ json: { running: false, enabled: false, checks: [], c5: { online: true, firmware: 3 } } });
    });

    async function openPage() {
      await page.goto("http://fpvgate.test/");
      await page.locator("#settingsModal[data-redesigned]").waitFor({ state: "attached" });
      await page.locator("#nav-link-event").click();
      await page.getByRole("button", { name: "Pilots & setup" }).click();
    }
    await openPage();
    await page.getByRole("button", { name: "4. Review" }).click();
    await page.locator("#eventPanel [data-act=edit-order]").click();
    await page.locator("#evOrderModal.active").waitFor();
    await page.locator("#evOrderModal [data-act=close]").first().click();
    assert.equal(graphRequests.length, 0);

    await page.locator("#nav-link-config").click();
    await page.locator('#settingsModal .settings-nav-item[data-settings-section="ui"]').click();
    const preference = page.getByRole("switch", { name: "Node editor for heat order (prototype)" });
    assert.equal(await preference.isChecked(), false);
    await preference.check();
    await page.locator("#settingsModal .settings-close-button").click();
    await openPage();
    await page.getByRole("button", { name: "3. Groups" }).click();
    const openGraph = page.locator("#eventPanel [data-act=edit-order]").first();
    const dialog = page.getByRole("dialog", { name: "Heat order" });
    const control = name => dialog.locator(`[data-graph="${name}"]`);
    assert.equal(graphRequests.length, 0);
    await openGraph.click();
    await dialog.waitFor();
    assert.equal(graphRequests.length, 1);
    await control("add-rotate").click();
    assert.equal(await control("apply").isDisabled(), true, "Empty node can be saved");
    await control("group").selectOption("4");
    await control("group").selectOption("5");
    await control("times").fill("2");
    await control("earlier").click();
    assert.match(await dialog.locator(".ev-graph-preview").textContent(), /5 heats · Alpha → Bravo & <Club> → Alpha → Bravo & <Club> → Alpha/);
    if (evidence) {
      fs.mkdirSync(evidence, { recursive: true });
      await page.screenshot({ path: path.join(evidence, "heat-order-desktop.png") });
    }
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    assert.equal(await openGraph.evaluate(el => el === document.activeElement), true);
    assert.equal(writes.length, 0, "Closing a draft wrote the event");

    await page.setViewportSize({ width: 390, height: 844 });
    await openGraph.click();
    await dialog.waitFor();
    await control("add-each").click();
    await control("group").selectOption("5");
    await control("times").fill("4");
    assert(await dialog.evaluate(el => {
      const box = el.getBoundingClientRect();
      return Math.abs(box.left - (innerWidth - box.right)) <= 1 && el.scrollWidth <= el.clientWidth + 1;
    }));
    if (evidence) await page.screenshot({ path: path.join(evidence, "heat-order-phone.png") });
    await control("apply").click();
    await dialog.waitFor({ state: "hidden" });
    await page.waitForFunction(() => document.querySelector("#evSave")?.textContent.includes("Saved"));
    assert.equal(writes.length, 1);
    assert.deepEqual(writes[0].schedule, { ...fixture.schedule, blocks: [...fixture.schedule.blocks,
      { id: 10, kind: "each", groupIds: [5], times: 4 }] });
    assert.deepEqual(writes[0].groups, fixture.groups);
    assert.equal(writes[0].gateRevision, 1);

    await openGraph.click();
    await dialog.waitFor();
    await control("times").fill("3");
    event.active = { groupId: 4, seats: [2], step: 0 };
    await page.evaluate(() => RaceEvent.reload({ force: true }));
    await control("apply").click();
    assert.match(await dialog.getByRole("status").textContent(), /event changed/);
    await control("close").click();
    await dialog.waitFor({ state: "hidden" });
    await openGraph.click();
    await dialog.waitFor();
    assert.match(await dialog.getByRole("status").textContent(), /locked.*prepared/);
    assert.equal(await control("apply").isDisabled(), true);
    await control("close").click();
    assert.equal(writes.length, 1);
    assert.deepEqual(errors, []);
    console.log("Heat order passed in Edge at 1260 and 390 px, including opt-in, draft, save and prepared-heat lock.");
  } finally {
    await browser.close();
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
