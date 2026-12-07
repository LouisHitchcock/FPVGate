// Node Editor Experience: real pointer and touch wiring against the real
// Event scripts and an in-memory gate.
//   PLAYWRIGHT_PATH=<playwright> node tests/browser/event-graph.cjs
//   FPVGATE_UI_EVIDENCE=<dir> also writes screenshots and a short recording.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { chromium } = require(process.env.PLAYWRIGHT_PATH || "playwright");

const root = path.resolve(process.env.FPVGATE_UI_DATA || path.join(__dirname, "../../data"));
const evidence = process.env.FPVGATE_UI_EVIDENCE;
const browserPath = process.env.FPVGATE_BROWSER || "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";

const empty = () => ({
  version: 3, name: "Sunday Club Race", nextId: 2, gateRevision: 1, pilots: [], groups: [], races: [], active: null,
  seed: "roster", groupSize: 4, band: "R",
  formats: [{ id: 1, name: "Open practice", maxLaps: 0, timeLimitS: 120, minLapS: 3, countdown: 1, win: "first_to" }],
  schedule: { blocks: [], pos: 0, auto: true, requireReview: true, autoChannels: true },
});
// An event as the Guided experience leaves it: no layout information at all.
const guided = () => ({
  version: 3, name: "Guided League", nextId: 40, gateRevision: 7, seed: "roster", groupSize: 3, band: "R", active: null, races: [],
  pilots: ["Ana", "Ben", "Cy", "Dee", "Eli", "Fay", "Gus", "Hal", "Ivy"].map((name, i) => ({ id: i + 1, name, freq: [5658, 5732, 5806][i % 3], enter: 120, exit: 100 })),
  formats: [{ id: 20, name: "3 laps", maxLaps: 3, timeLimitS: 0, minLapS: 3, countdown: 1, win: "first_to" },
    { id: 21, name: "Final · 5 laps", maxLaps: 5, timeLimitS: 0, minLapS: 3, countdown: 1, win: "first_to" }],
  groups: [{ id: 10, name: "Group A", formatId: 20, pilotIds: [1, 2, 3], overrides: {} }, { id: 11, name: "Group B", formatId: 20, pilotIds: [4, 5, 6], overrides: {} },
    { id: 12, name: "Group C", formatId: 20, pilotIds: [7, 8, 9], overrides: {} }, { id: 13, name: "Final", formatId: 21, pilotIds: [1, 4, 7], overrides: {} }],
  schedule: { blocks: [{ id: 30, kind: "rotate", groupIds: [10, 11, 12], times: 2 }, { id: 31, kind: "each", groupIds: [13], times: 1 }],
    pos: 0, auto: true, requireReview: true, autoChannels: true },
});

async function run() {
  const browser = await chromium.launch({ executablePath: browserPath, headless: true });
  const errors = [], writes = [], graphRequests = [];
  let event = empty();
  if (evidence) fs.mkdirSync(evidence, { recursive: true });
  const shot = async (page, name) => { if (evidence) await page.screenshot({ path: path.join(evidence, name) }); };

  async function newPage(options = {}) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, ...options });
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    page.on("pageerror", error => errors.push(error.message));
    page.on("dialog", dialog => dialog.accept());
    await page.addInitScript(() => { window.EventSource = class { addEventListener() {} close() {} }; });
    const config = { freq: 5658, bandIndex: 4, channelIndex: 0, minLap: 30, maxLaps: 3, receiverRadio: 2, raceSyncMode: 3,
      eventMode: 1, theme: "oceanic", anType: 2, anRate: 10, selectedVoice: "default", c5Pilots: [] };
    await page.route("**/*", async route => {
      const request = route.request(), url = new URL(request.url());
      if (url.hostname !== "fpvgate.test") return route.abort();
      if (url.pathname === "/api/event") {
        if (request.method() === "GET") return route.fulfill({ json: event });
        const update = request.postDataJSON();
        writes.push(update);
        if (update.gateRevision !== event.gateRevision) return route.fulfill({ status: 409, json: { error: "Event changed on the gate; reload before editing" } });
        event = { ...update, gateRevision: event.gateRevision + 1 };
        return route.fulfill({ json: { status: "OK", revision: event.gateRevision } });
      }
      if (url.pathname === "/config") return route.fulfill({ json: config });
      if (url.pathname === "/races") return route.fulfill({ json: { races: [] } });
      if (url.pathname === "/tracks") return route.fulfill({ json: { tracks: [] } });
      if (url.pathname === "/api/c5/race") return route.fulfill({ json: { gateManaged: true, running: false, pilots: [] } });
      const name = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
      if (name.startsWith("event-graph.")) graphRequests.push(name);
      const file = path.join(root, name);
      const mime = { ".js": "text/javascript", ".html": "text/html", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml" }[path.extname(file)];
      if (fs.existsSync(file) && fs.statSync(file).isFile()) return route.fulfill({ path: file, contentType: mime });
      return route.fulfill({ json: { running: false, enabled: false, checks: [], c5: { online: true, firmware: 3 } } });
    });
    return { context, page };
  }

  async function openApp(page) {
    await page.goto("http://fpvgate.test/");
    await page.locator("#settingsModal[data-redesigned]").waitFor({ state: "attached" });
  }
  async function setExperience(page, value) {
    await page.locator("#nav-link-config").click();
    await page.locator('#settingsModal .settings-nav-item[data-settings-section="ui"]').click();
    await page.getByRole("combobox", { name: "Event director experience" }).selectOption(value);
    await page.locator("#settingsModal .settings-close-button").click();
  }
  async function openEvent(page) {
    await page.locator("#nav-link-event").click();
  }

  const ui = page => {
    const work = page.locator("#eventPanel .ng-work");
    return {
      work,
      node: key => work.locator(`[data-ng-node="${key}"]`),
      out: key => work.locator(`[data-ng-out="${key}"]`),
      input: (key, i) => work.locator(`[data-ng-in="${key}"][data-index="${i}"]`),
      act: name => work.locator(`[data-ng-act="${name}"]`).first(),
      field: name => work.locator(`.ng-inspector [data-ng-field="${name}"]`),
      preview: async () => (await work.locator(".ng-chip").allTextContents()).map(t => t.replace(/^\d+/, "")),
      state: () => page.evaluate(() => window.__ngState?.()),
      keyOf: async name => work.locator(".ng-card", { has: page.locator(`.ng-title b:text-is("${name}")`) }).getAttribute("data-ng-node"),
    };
  };
  // Drag with a real mouse: press on one element, move in steps, release on another.
  async function drag(page, from, to, { steps = 12 } = {}) {
    const a = await from.boundingBox(), b = await to.boundingBox();
    await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
    await page.mouse.down();
    await page.mouse.move(a.x + a.width / 2 + 10, a.y + a.height / 2 + 4, { steps: 2 });
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps });
    await page.mouse.up();
  }
  async function dragBy(page, locator, dx, dy) {
    const a = await locator.boundingBox();
    await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
    await page.mouse.down();
    await page.mouse.move(a.x + a.width / 2 + dx, a.y + a.height / 2 + dy, { steps: 10 });
    await page.mouse.up();
  }
  // Drag with a finger through Chromium's touch pipeline, which raises touch pointer events.
  async function touchDrag(page, cdp, from, to) {
    const a = await from.boundingBox(), b = await to.boundingBox();
    const p = (x, y) => [{ x, y, id: 1, radiusX: 4, radiusY: 4, force: 1 }];
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: p(a.x + a.width / 2, a.y + a.height / 2) });
    for (let i = 1; i <= 12; i++) {
      const t = i / 12;
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: p(a.x + a.width / 2 + (b.x - a.x + (b.width - a.width) / 2) * t, a.y + a.height / 2 + (b.y - a.y + (b.height - a.height) / 2) * t) });
    }
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  }

  try {
    // ---- 1. Select Node Editor and build an event from an empty one -------------------------------
    const { context, page } = await newPage(evidence ? { recordVideo: { dir: path.join(evidence, "video-raw"), size: { width: 1440, height: 900 } } } : {});
    await openApp(page);
    await openEvent(page);
    await page.locator("#eventPanel .ev-panel, #eventPanel .calib-card").first().waitFor();
    assert.equal(graphRequests.length, 0, "Node Editor code loaded before it was selected");
    await setExperience(page, "node");
    assert.equal(await page.getByRole("switch", { name: /Node editor for heat order/ }).count(), 0, "Prototype toggle still present");
    await openEvent(page);
    const g = ui(page);
    await g.work.waitFor();
    assert.deepEqual(graphRequests.sort(), ["event-graph.css", "event-graph.js"]);
    assert.equal(await page.locator("#eventPanel .ev-panel").count(), 0, "Event tab still shows the classic panel");
    assert.equal(await page.locator("#nav-link-event").isVisible(), true, "Gate navigation hidden");

    await g.act("add-pilots-node").click();
    await page.locator("#eventPanel [data-ng-names]").fill("Alex\nJamie\nSam\nTaylor\nMorgan\nChris\nLee\nPat");
    await page.locator('#eventPanel .ng-inspector [data-ng-act="add-pilots"]').click();
    await g.field("size").fill("4");
    await g.field("size").dispatchEvent("change");
    await page.locator('#eventPanel .ng-inspector [data-ng-act="build-groups"]').click();
    const groupA = await g.keyOf("Group A"), groupB = await g.keyOf("Group B");
    assert(groupA && groupB, "Groups A and B were not formed");
    assert.match(await g.node(groupA).textContent(), /4 pilots: Alex, Jamie, Sam, Taylor/);
    assert.match(await g.node(groupB).textContent(), /4 pilots: Morgan, Chris, Lee, Pat/);

    // ---- 2. A three-lap format and a three-round rotation, wired by dragging -------------------
    await g.act("add-format").click();
    await g.field("name").fill("3 laps");
    await g.field("name").dispatchEvent("change");
    await g.field("maxLaps").fill("3");
    await g.field("maxLaps").dispatchEvent("change");
    const fmt = await g.keyOf("3 laps");
    await drag(page, g.out(fmt), g.input(groupA, 1));
    await drag(page, g.out(fmt), g.input(groupB, 1));
    assert.equal(await g.input(groupA, 1).getAttribute("data-from"), fmt, "Format wire to Group A missing");
    assert.equal(await g.input(groupB, 1).getAttribute("data-from"), fmt, "Format wire to Group B missing");

    await g.act("add-rotate").click();
    const block = await g.work.locator(".ng-card.ng-block").getAttribute("data-ng-node");
    assert.equal(await g.field("times").inputValue(), "3");
    await g.act("fit").click();
    assert.match(await g.work.locator(".ng-status").textContent(), /Fix before Apply: .*no group connected/);
    assert.equal(await g.act("apply").isDisabled(), true, "Apply allowed with incomplete wiring");
    await drag(page, g.out(groupA), g.input(block, 0));
    await drag(page, g.out(groupB), g.input(block, 1));
    assert.deepEqual(await g.preview(), ["Group A", "Group B", "Group A", "Group B", "Group A", "Group B"]);
    await page.waitForTimeout(evidence ? 600 : 0);
    await shot(page, "node-editor-desktop-ab.png");

    // ---- 3. Swap the inputs, then move nodes without changing order -----------------------------
    await drag(page, g.out(groupB), g.input(block, 0));
    assert.deepEqual(await g.preview(), ["Group B", "Group A", "Group B", "Group A", "Group B", "Group A"]);
    assert.match(await g.input(block, 0).locator("xpath=..").textContent(), /1 · Group B/);
    await page.waitForTimeout(evidence ? 600 : 0);
    const before = { a: await g.node(groupA).boundingBox(), b: await g.node(groupB).boundingBox() };
    await dragBy(page, g.node(groupA).locator(".ng-title"), 40, 330);
    await dragBy(page, g.node(groupB).locator(".ng-title"), -30, -40);
    const after = { a: await g.node(groupA).boundingBox(), b: await g.node(groupB).boundingBox() };
    assert(Math.abs(after.a.y - before.a.y) > 100 && Math.abs(after.b.x - before.b.x) > 10, "Nodes did not move");
    assert.deepEqual(await g.preview(), ["Group B", "Group A", "Group B", "Group A", "Group B", "Group A"], "Moving nodes changed race order");
    // Picking up a wire by its input end and dropping it on empty canvas disconnects it; dropping back restores order.
    await drag(page, g.input(block, 1), g.work.locator(".ng-view"));
    assert.deepEqual(await g.preview(), ["Group B", "Group B", "Group B"]);
    await drag(page, g.out(groupA), g.input(block, 1));
    assert.deepEqual(await g.preview(), ["Group B", "Group A", "Group B", "Group A", "Group B", "Group A"]);
    // Following a connection: tapping Block input 1 selects Group B and lights its wires.
    await g.input(block, 0).click();
    assert.equal(await g.node(groupB).getAttribute("aria-selected"), "true");
    assert(await g.work.locator(`.ng-wire.lit[data-wire="${groupB}>${block}"]`).count(), "Wire from Group B is not highlighted");
    assert.equal(writes.length, 0, "Editing the draft wrote to the gate");
    await shot(page, "node-editor-desktop-swapped.png");

    // ---- 3b. Ctrl+Z undo & Ctrl+Y / Ctrl+Shift+Z redo (adds, deletes, drags) --------------------
    const beforeAddCount = await g.work.locator(".ng-card.ng-group").count();
    await g.act("add-group").click();
    assert.equal(await g.work.locator(".ng-card.ng-group").count(), beforeAddCount + 1, "Add group did not create node");
    await page.keyboard.press("Control+z");
    assert.equal(await g.work.locator(".ng-card.ng-group").count(), beforeAddCount, "Ctrl+Z did not undo added group");
    await page.keyboard.press("Control+y");
    assert.equal(await g.work.locator(".ng-card.ng-group").count(), beforeAddCount + 1, "Ctrl+Y did not redo added group");
    await page.keyboard.press("Delete");
    assert.equal(await g.work.locator(".ng-card.ng-group").count(), beforeAddCount, "Delete key did not remove added group");
    await page.keyboard.press("Control+z");
    assert.equal(await g.work.locator(".ng-card.ng-group").count(), beforeAddCount + 1, "Ctrl+Z did not undo Delete key");
    await page.keyboard.press("Control+z");
    assert.equal(await g.work.locator(".ng-card.ng-group").count(), beforeAddCount, "Second Ctrl+Z did not restore group count");
    const movedBefore = await g.node(groupB).evaluate(el => ({ x: el.offsetLeft, y: el.offsetTop }));
    await dragBy(page, g.node(groupB).locator(".ng-title"), 40, 20);
    const movedAfter = await g.node(groupB).evaluate(el => ({ x: el.offsetLeft, y: el.offsetTop }));
    assert(movedAfter.x !== movedBefore.x || movedAfter.y !== movedBefore.y, "Node drag did not move node");
    await page.keyboard.press("Control+z");
    assert.deepEqual(await g.node(groupB).evaluate(el => ({ x: el.offsetLeft, y: el.offsetTop })), movedBefore, "Ctrl+Z did not undo node move");
    await page.keyboard.press("Control+Shift+Z");
    assert.deepEqual(await g.node(groupB).evaluate(el => ({ x: el.offsetLeft, y: el.offsetTop })), movedAfter, "Ctrl+Shift+Z did not redo node move");
    await page.keyboard.press("Control+z");

    // ---- 4. Apply, reload, verify, prepare the first heat and inspect results -------------------
    await g.act("apply").click();
    await page.waitForFunction(() => /Plan applied/.test(document.querySelector("#eventPanel .ng-status")?.textContent || ""));
    assert.equal(writes.length, 1);
    const saved = writes[0];
    assert.equal(saved.gateRevision, 1);
    assert.equal(saved.pilots.length, 8);
    assert.deepEqual(saved.groups.map(x => [x.name, x.pilotIds.length]), [["Group A", 4], ["Group B", 4]]);
    const savedFmt = saved.formats.find(f => f.name === "3 laps");
    assert.equal(savedFmt.maxLaps, 3);
    assert(saved.groups.every(x => x.formatId === savedFmt.id), "Groups not on the three-lap format");
    assert.deepEqual(saved.schedule.blocks.map(b => [b.kind, b.times, b.groupIds]), [["rotate", 3, [idOf(groupB), idOf(groupA)]]]);
    assert(saved.graphLayout?.[groupA] && saved.graphLayout?.[groupB], "Layout not saved");
    const layout = saved.graphLayout;

    await page.reload();
    await page.locator("#settingsModal[data-redesigned]").waitFor({ state: "attached" });
    await openEvent(page);
    await g.work.waitFor();
    assert.deepEqual(await g.preview(), ["Group B", "Group A", "Group B", "Group A", "Group B", "Group A"]);
    for (const key of [groupA, groupB, fmt]) {
      const style = await g.node(key).getAttribute("style");
      assert.match(style, new RegExp(`left:${layout[key].x}px;top:${layout[key].y}px`), `${key} position not restored`);
    }
    assert.equal(await g.input(groupA, 1).getAttribute("data-from"), fmt);
    assert.equal(await g.work.locator(".ng-badge").textContent(), "Saved");

    await g.work.locator('.ng-chip[data-ng-heat="0"]').click();
    assert.match(await g.node("heat").textContent(), /Heat 1 · Group B[\s\S]*Next/);
    await g.work.locator('.ng-inspector [data-ng-act="prepare"]').click();
    await page.waitForFunction(() => /Heat 1 prepared/.test(document.querySelector("#eventPanel .ng-status")?.textContent || ""));
    assert.deepEqual(event.active, { groupId: idOf(groupB), seats: [...saved.groups[1].pilotIds, null, null, null, null], step: 0 });
    assert.match(await g.node("heat").textContent(), /Prepared/);
    assert.match(await g.work.locator(".ng-live-now").textContent(), /ON DECK · Heat 1 · Group B/, "Schedule preview live indicator missing ON DECK");
    assert.equal(await g.work.locator('.ng-chip[data-ng-heat="0"]').getAttribute("aria-current"), "step", "Prepared chip missing aria-current");
    assert.equal(await g.work.locator(".ng-badge").textContent(), "Read only");
    assert.equal(await g.act("apply").isDisabled(), true);
    // The prepared heat locks the plan: dragging a wire changes nothing.
    await drag(page, g.out(groupA), g.input(block, 0));
    assert.deepEqual(await g.preview(), ["Group B", "Group A", "Group B", "Group A", "Group B", "Group A"]);
    await shot(page, "node-editor-prepared.png");

    // The gate records the race; the canvas shows it and opens the results.
    const seats = saved.groups[1].pilotIds;
    event = { ...event, gateRevision: event.gateRevision + 1, active: null, schedule: { ...event.schedule, pos: 1 },
      races: [{ id: 99, groupId: idOf(groupB), step: 0, timestamp: 1765000000, formatId: savedFmt.id,
        results: seats.map((pilotId, i) => ({ pilotId, slot: i, freq: 0, laps: [1500, 21000 + i * 700, 20500 + i * 800, 20800 + i * 600] })) }] };
    await page.evaluate(() => RaceEvent.reload({ force: true }));
    await page.waitForFunction(() => /Results recorded/.test(document.querySelector('#eventPanel [data-ng-node="heat"]')?.textContent || ""));
    assert.match(await g.node("heat").textContent(), /Morgan[\s\S]*Chris[\s\S]*Lee/);
    await g.node("heat").locator('[data-ng-act="results"]').click();
    assert.equal(await g.work.locator(".ng-inspector .ng-results table tr").count(), 5);
    assert.match(await g.work.locator('.ng-chip[data-ng-heat="0"]').getAttribute("class"), /ng-recorded/);
    assert.match(await g.work.locator(".ng-live-now").textContent(), /NEXT · Heat 2 · Group A/, "Schedule preview live indicator did not advance to Heat 2");
    assert.equal(await g.work.locator('.ng-chip[data-ng-heat="1"]').getAttribute("aria-current"), "step", "Next chip missing aria-current");
    assert(await g.work.locator(".ng-arrow.ng-arrow-done").count() >= 1, "Completed arrow trail missing");

    // Pressing Next Heat on the Race tab immediately populates Heat 2 pilots on the Race screen.
    await page.locator("#nav-link-race").click();
    await page.locator("#nextHeatButton").waitFor({ state: "visible" });
    await page.locator("#nextHeatButton").click();
    await page.waitForFunction(() => {
      const txt = document.getElementById("multiPilotRaceSummary")?.textContent || "";
      return txt.includes("Alex") && txt.includes("Jamie") && txt.includes("Sam") && txt.includes("Taylor");
    });
    const headTxt = await page.locator("#lapTableHead").textContent();
    assert(headTxt.includes("Alex") && headTxt.includes("Jamie"), "Lap table header did not populate Next Heat pilots");
    await openEvent(page);
    await g.work.waitFor();
    assert.match(await g.work.locator(".ng-live-now").textContent(), /ON DECK · Heat 2 · Group A/, "Live indicator did not update after Next Heat");
    await shot(page, "node-editor-results.png");

    // ---- 5. Guided and Club see the same event --------------------------------------------------
    await setExperience(page, "guided");
    await openEvent(page);
    await page.getByRole("button", { name: "Pilots & setup" }).click();
    await page.getByRole("button", { name: "4. Review" }).click();
    assert.match(await page.locator("#eventPanel").textContent(), /8 pilots · 2 groups · 6 races/);
    await shot(page, "guided-same-event.png");
    await setExperience(page, "club");
    await openEvent(page);
    assert.equal(await g.work.count(), 0, "Node workspace left behind in Club");
    assert.match(await page.locator("#eventPanel").textContent(), /1 of 6 races complete[^]*Pilots · 8/);
    await shot(page, "club-same-event.png");
    await context.close();

    // ---- A Guided-created event opens as a readable graph; a stale draft is caught ---------------
    event = guided();
    writes.length = 0;
    const second = await newPage();
    const p2 = second.page, g2 = ui(p2);
    // Experience is browser-local: a fresh browser starts in Guided and is switched here.
    await openApp(p2);
    await setExperience(p2, "node");
    await openEvent(p2);
    await g2.work.waitFor();
    assert.equal(await g2.work.locator(".ng-card").count(), 1 + 2 + 4 + 2 + 1 + 1, "Unexpected node count for the Guided event");
    assert.equal(await g2.work.locator(".ng-wire").count(), 4 + 4 + 4 + 2 + 1, "Unexpected wire count for the Guided event");
    const boxes = await g2.work.locator(".ng-card").evaluateAll(cards => cards.map(c => c.getBoundingClientRect()).map(r => [r.left, r.top, r.right, r.bottom]));
    for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
      const [a, b] = [boxes[i], boxes[j]];
      assert(a[2] <= b[0] || b[2] <= a[0] || a[3] <= b[1] || b[3] <= a[1], "Generated layout overlaps nodes");
    }
    assert.deepEqual(await g2.preview(), ["Group A", "Group B", "Group C", "Group A", "Group B", "Group C", "Final"]);
    await shot(p2, "node-editor-guided-event.png");

    await g2.node("block-30").locator(".ng-title").click();
    await g2.field("times").fill("1");
    await g2.field("times").dispatchEvent("change");
    assert.equal(await g2.work.locator(".ng-badge").textContent(), "Draft");
    event = { ...event, gateRevision: event.gateRevision + 1, schedule: { ...event.schedule, blocks: [event.schedule.blocks[1], event.schedule.blocks[0]] } };
    await p2.evaluate(() => RaceEvent.reload());
    await p2.waitForFunction(() => document.querySelector("#eventPanel .ng-badge")?.textContent === "Out of date");
    assert.equal(await g2.act("apply").isDisabled(), true, "A stale draft can be applied");
    assert.match(await g2.work.locator(".ng-status").textContent(), /changed while you had a draft/);
    await g2.act("reload").click();
    await p2.waitForFunction(() => document.querySelector("#eventPanel .ng-badge")?.textContent === "Saved");
    assert.deepEqual((await g2.preview())[0], "Final");
    assert.equal(writes.length, 0, "Stale draft reached the gate");

    // ---- Narrow screen with touch: the same rewire by finger -----------------------------------
    await second.context.close();
    event = guided();
    const phone = await newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
    const p3 = phone.page, g3 = ui(p3);
    await p3.addInitScript(() => localStorage.setItem("fpvgate.eventDirector.ui.v1", JSON.stringify({ preset: "node" })));
    await openApp(p3);
    await p3.evaluate(() => document.querySelector("#nav-link-event").click());
    await g3.work.waitFor();
    assert(await g3.work.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= innerWidth + 1), "Workspace overflows the phone");
    assert.equal(await g3.work.locator(".ng-library").isVisible(), false, "Library should start collapsed on a phone");
    assert.equal(await g3.work.locator(".ng-zoom-fab").isVisible(), true, "Mobile zoom FAB should be visible");
    await shot(p3, "node-editor-phone.png");
    // Mobile Library sheet opens and closes via dimmed backdrop tap
    await g3.act("library").tap();
    assert.equal(await g3.work.locator(".ng-library").isVisible(), true, "Library sheet did not open");
    assert.equal(await g3.work.locator(".ng-backdrop").isVisible(), true, "Sheet backdrop should be visible");
    await g3.work.locator(".ng-backdrop").click({ position: { x: 20, y: 20 } });
    assert.equal(await g3.work.locator(".ng-library").isVisible(), false, "Backdrop tap did not close library");
    // Mobile zoom FAB adjusts canvas scale
    const scaleBefore = await g3.work.locator(".ng-world").evaluate(el => parseFloat((el.style.transform.match(/scale\(([^)]+)\)/) || [])[1] || "1"));
    assert(scaleBefore >= 0.55, "Initial phone scale should stay legible, got " + scaleBefore);
    await g3.work.locator('.ng-zoom-fab [data-ng-act="in"]').tap();
    const scaleAfter = await g3.work.locator(".ng-world").evaluate(el => parseFloat((el.style.transform.match(/scale\(([^)]+)\)/) || [])[1] || "1"));
    assert(scaleAfter > scaleBefore, "Mobile zoom FAB + did not zoom in");
    const cdp = await phone.context.newCDPSession(p3);
    // Zoom in on Group B and the rotation so the ports are finger sized, then swap B to the front.
    await p3.evaluate(() => { const v = document.querySelector(".ng-view"); v.dispatchEvent(new WheelEvent("wheel", { deltaY: -300, clientX: 200, clientY: 200, bubbles: true, cancelable: true })); });
    await g3.out("group-11").scrollIntoViewIfNeeded();
    await touchDrag(p3, cdp, g3.out("group-11"), g3.input("block-30", 0));
    assert.deepEqual((await g3.preview()).slice(0, 3), ["Group B", "Group A", "Group C"], "Touch rewire did not change the order");
    await g3.node("group-11").locator(".ng-title").tap();
    assert.equal(await g3.work.locator(".ng-inspector").isVisible(), true, "Inspector did not open on tap");
    await shot(p3, "node-editor-phone-inspector.png");
    await g3.work.locator('.ng-inspector [data-ng-act="close-sheets"]').click();
    assert.equal(await g3.work.locator(".ng-inspector").isVisible(), false, "Done button did not close inspector");
    await phone.context.close();


    // ---- 6. SlapRF-inspired Node Editor options: Templates, Snake Seeder, Cutline, Ace, Ladder, ZippyQ, Wire-Drop ----
    event = empty();
    event.pilots = ["P1", "P2", "P3", "P4", "P5", "P6", "P7", "P8"].map((name, i) => ({
      id: i + 10, name, phonetic: "", color: "#4cc9f0", freq: 0, enter: 120, exit: 100,
    }));
    event.nextId = 30;
    writes.length = 0;
    const slap = await newPage();
    const ps = slap.page, gs = ui(ps);
    await ps.addInitScript(() => localStorage.setItem("fpvgate.eventDirector.ui.v1", JSON.stringify({ preset: "node" })));
    await openApp(ps);
    await openEvent(ps);
    await gs.work.waitFor();

    // 6a. Load Qualifying -> Finals template: Snake Seeder + Qualifier + Top 4 Cut + Chase the Ace
    await gs.act("tpl-qual-finals").click();
    await ps.waitForTimeout(150);
    const tBoxes = await gs.work.locator(".ng-card").evaluateAll(cards => cards.map(c => c.getBoundingClientRect()).map(r => [r.left, r.top, r.right, r.bottom]));
    for (let i = 0; i < tBoxes.length; i++) for (let j = i + 1; j < tBoxes.length; j++) {
      const [a, b] = [tBoxes[i], tBoxes[j]];
      assert(a[2] <= b[0] || b[2] <= a[0] || a[3] <= b[1] || b[3] <= a[1], "Template layout overlaps nodes");
    }
    const qualA = await gs.keyOf("Qual A"), qualB = await gs.keyOf("Qual B"), aMain = await gs.keyOf("A-Main Finals");
    assert(qualA && qualB && aMain, "Template did not create Qual A, Qual B, A-Main Finals");
    assert.match(await gs.node(qualA).textContent(), /4 pilots: P1, P4, P5, P8/, "Snake seeding Qual A mismatch");
    assert.match(await gs.node(qualB).textContent(), /4 pilots: P2, P3, P6, P7/, "Snake seeding Qual B mismatch");
    assert.equal(await gs.act("apply").isDisabled(), false, "Qualifying -> Finals template blocked from Apply");
    await gs.act("apply").click();
    await ps.waitForFunction(() => document.querySelector("#eventPanel .ng-badge")?.textContent === "Saved");
    assert(event.graphFlow?.seeders?.length === 1 && event.graphFlow?.cutlines?.length === 1, "graphFlow did not persist on Apply");
    const gQualA = event.groups.find(x => x.name === "Qual A");
    const gQualB = event.groups.find(x => x.name === "Qual B");
    const nameOf = pid => event.pilots.find(x => x.id === pid)?.name;
    assert.deepEqual(gQualA.pilotIds.map(nameOf), ["P1", "P4", "P5", "P8"], "Applied Snake seeding Qual A mismatch");
    assert.deepEqual(gQualB.pilotIds.map(nameOf), ["P2", "P3", "P6", "P7"], "Applied Snake seeding Qual B mismatch");
    await shot(ps, "node-editor-template-qual-finals.png");

    // 6b. Record qualifying results where P8, P7, P5, P6 are fastest (Best 3) -> Cutline seeds A-Main accurately!
    const fastLaps = ms => [1200, ms, ms + 100, ms + 200];
    const qFmtId = event.formats[0].id;
    event = {
      ...event, gateRevision: event.gateRevision + 1,
      races: [
        { id: 201, groupId: gQualA.id, step: 0, timestamp: 1765001000, formatId: qFmtId,
          results: [
            { pilotId: 17, slot: 0, freq: 5658, laps: fastLaps(15000) },
            { pilotId: 14, slot: 1, freq: 5732, laps: fastLaps(16000) },
            { pilotId: 13, slot: 2, freq: 5806, laps: fastLaps(22000) },
            { pilotId: 10, slot: 3, freq: 5880, laps: fastLaps(25000) },
          ] },
        { id: 202, groupId: gQualB.id, step: 1, timestamp: 1765001200, formatId: qFmtId,
          results: [
            { pilotId: 16, slot: 0, freq: 5658, laps: fastLaps(15500) },
            { pilotId: 15, slot: 1, freq: 5732, laps: fastLaps(16500) },
            { pilotId: 12, slot: 2, freq: 5806, laps: fastLaps(21000) },
            { pilotId: 11, slot: 3, freq: 5880, laps: fastLaps(24000) },
          ] },
      ],
    };
    await ps.evaluate(() => RaceEvent.reload({ force: true }));
    await ps.waitForFunction(() => document.querySelector('#eventPanel .ng-cutline [data-ng-act="run-cutline"]')?.textContent.includes("Seed from results"));
    await gs.work.locator('.ng-cutline [data-ng-act="run-cutline"]').click();
    await ps.waitForFunction(k => /4 pilots: P8, P7, P5, P6/.test(document.querySelector(`#eventPanel [data-ng-node="${k}"]`)?.textContent || ""), aMain);

    // 6c. Chase the Ace: + Add Ace heat increments rounds, and 2 Ace wins clinches championship!
    const aceCard = gs.work.locator(".ng-stage-ace");
    assert.match(await aceCard.locator(".ng-title b").textContent(), /Chase the Ace × 3/);
    await aceCard.locator('[data-ng-act="add-ace-heat"]').click();
    await ps.waitForFunction(() => /Chase the Ace × 4/.test(document.querySelector("#eventPanel .ng-stage-ace .ng-title b")?.textContent || ""));
    const seededFinals = event.groups.find(x => x.name === "A-Main Finals");
    assert.deepEqual(seededFinals.pilotIds.map(nameOf), ["P8", "P7", "P5", "P6"], "Applied A-Main pilots mismatch");
    const finFmtId = event.formats[1].id;
    event = {
      ...event, gateRevision: event.gateRevision + 1,
      races: [
        ...event.races,
        { id: 203, groupId: seededFinals.id, step: 6, timestamp: 1765002000, formatId: finFmtId,
          results: [{ pilotId: 17, slot: 0, freq: 5658, laps: [1000, 14000, 14100, 14200, 14300, 14400] }, { pilotId: 16, slot: 1, freq: 5732, laps: [1000, 16000, 16100, 16200, 16300, 16400] }] },
        { id: 204, groupId: seededFinals.id, step: 7, timestamp: 1765002300, formatId: finFmtId,
          results: [{ pilotId: 17, slot: 0, freq: 5658, laps: [1000, 13900, 14000, 14100, 14200, 14300] }, { pilotId: 16, slot: 1, freq: 5732, laps: [1000, 15900, 16000, 16100, 16200, 16300] }] },
      ],
    };
    await ps.evaluate(() => RaceEvent.reload({ force: true }));
    await ps.waitForFunction(() => /P8 \(2\/2 Aces\)/.test(document.querySelector("#eventPanel .ng-stage-ace")?.textContent || ""));
    assert.equal(await aceCard.locator('[data-ng-act="add-ace-heat"]').count(), 0, "Add Ace heat button should hide once clinched");

    // 6d. Format win condition & countdown + Wire-Drop Quick-Add Menu + Open Qual (pre-race editing)
    event = empty();
    event.pilots = ["P1", "P2", "P3", "P4", "P5", "P6", "P7", "P8"].map((name, i) => ({
      id: i + 10, name, phonetic: "", color: "#4cc9f0", freq: 0, enter: 120, exit: 100,
    }));
    event.nextId = 30;
    await ps.evaluate(() => RaceEvent.reload({ force: true }));
    await gs.act("tpl-qual-finals").click();
    await ps.waitForTimeout(100);
    const qualA2 = await gs.keyOf("Qual A");
    const fNode = gs.work.locator(".ng-card.ng-format").first();
    await fNode.locator(".ng-title").click();
    await gs.work.locator('.ng-inspector [data-ng-act="fmt-preset"][data-preset="practice"]').click();
    assert.equal(await gs.field("win").inputValue(), "fastest_lap");
    assert.equal(await gs.field("countdown").inputValue(), "0");

    const blocksBeforeDrop = await gs.work.locator(".ng-card.ng-block").count();
    const outBox = await gs.out(qualA2).boundingBox();
    const viewBox = await gs.work.locator(".ng-view").boundingBox();
    await ps.mouse.move(outBox.x + outBox.width / 2, outBox.y + outBox.height / 2);
    await ps.mouse.down();
    await ps.mouse.move(viewBox.x + viewBox.width - 60, viewBox.y + viewBox.height - 60, { steps: 10 });
    await ps.mouse.up();
    await gs.work.locator(".ng-drop-menu").waitFor();
    await gs.work.locator('.ng-drop-menu button', { hasText: "Open Qual (ZippyQ)" }).click();
    assert.equal(await gs.work.locator(".ng-card.ng-block").count(), blocksBeforeDrop + 1, "Wire-drop menu did not spawn block");
    const oqCard = gs.work.locator(".ng-stage-openqual").last();
    assert.match(await oqCard.textContent(), /1 · Qual A/, "Wire-drop menu did not auto-connect source group");
    await oqCard.locator('[data-ng-act="queue-heat"]').click();
    assert.match(await oqCard.locator(".ng-title b").textContent(), /Open Qualifier × 4/, "Queue heat did not increment Open Qualifier rounds");

    // 6e. Ladder Mains bump-up & Double Elim / Single Elim / Open Qual templates sanity check
    event = empty();
    event.pilots = ["P1", "P2", "P3", "P4", "P5", "P6", "P7", "P8"].map((name, i) => ({
      id: i + 10, name, phonetic: "", color: "#4cc9f0", freq: 0, enter: 120, exit: 100,
    }));
    event.nextId = 30;
    await ps.evaluate(() => RaceEvent.reload({ force: true }));
    await gs.act("tpl-double-elim").click();
    assert.equal(await gs.work.locator(".ng-stage-elim").count(), 1, "Double Elim template missing stage");
    await gs.act("tpl-single-elim").click();
    assert.equal(await gs.work.locator(".ng-stage-elim").count(), 2, "Single Elim template missing stages");
    await gs.act("tpl-open-qual").click();
    assert.equal(await gs.work.locator(".ng-stage-openqual").count(), 1, "Open Qual template missing stage");
    await gs.act("tpl-ladder-mains").click();
    await gs.work.locator('.ng-cutline [data-ng-act="run-cutline"]').click();
    await gs.act("apply").click();
    await ps.waitForFunction(() => document.querySelector("#eventPanel .ng-badge")?.textContent === "Saved");
    const cMainG = event.groups.find(x => x.name === "C-Main");
    const bMainG = event.groups.find(x => x.name === "B-Main");
    const cWinnerId = cMainG.pilotIds[0];
    const cWinnerName = event.pilots.find(x => x.id === cWinnerId)?.name;
    assert(cWinnerId && !bMainG.pilotIds.includes(cWinnerId), "C-Main should have a distinct pilot to bump");
    event = {
      ...event, gateRevision: event.gateRevision + 1,
      races: [{ id: 301, groupId: cMainG.id, step: 6, timestamp: 1765003000, formatId: cMainG.formatId,
        results: cMainG.pilotIds.map((pid, idx) => ({ pilotId: pid, slot: idx, freq: 5658, laps: [1000, 15000 + idx * 1000, 15000 + idx * 1000, 15000 + idx * 1000] })) }],
    };
    await ps.evaluate(() => RaceEvent.reload({ force: true }));
    const bMainKey = await gs.keyOf("B-Main");
    await gs.work.locator('.ng-stage-ladder [data-ng-act="bump-ladder"]').click();
    await ps.waitForFunction(({ k, n }) => (document.querySelector(`#eventPanel [data-ng-node="${k}"]`)?.textContent || "").includes(n), { k: bMainKey, n: cWinnerName });
    await shot(ps, "node-editor-ladder-mains.png");
    // ---- 10. Layout auto-saves to gate across reload, new client, locked state, and Tidy ----
    // Drag a node while the plan is locked (completed race already recorded) — must auto-save without Apply.
    const writesBeforeLockedDrag = writes.length;
    await dragBy(ps, gs.node(bMainKey).locator(".ng-title"), 70, 50);
    await ps.waitForFunction(() => /Layout saved/.test(document.querySelector("#eventPanel .ng-status")?.textContent || ""));
    assert.equal(writes.length, writesBeforeLockedDrag + 1, "Locked layout drag did not auto-save");
    const movedPos = event.graphLayout?.[bMainKey];
    assert(movedPos && Number.isFinite(movedPos.x) && Number.isFinite(movedPos.y), "Moved node position not persisted on gate");

    // Brand-new client connection sees the exact saved layout immediately.
    const client2 = await newPage();
    const pClient2 = client2.page, gClient2 = ui(pClient2);
    await pClient2.addInitScript(() => localStorage.setItem("fpvgate.eventDirector.ui.v1", JSON.stringify({ preset: "node" })));
    await openApp(pClient2);
    await openEvent(pClient2);
    await gClient2.work.waitFor();
    const c2Style = await gClient2.node(bMainKey).getAttribute("style");
    assert.match(c2Style, new RegExp(`left:${movedPos.x}px;top:${movedPos.y}px`), "New client did not receive saved layout");

    // Tidy also persists cleared layout to gate and survives reload.
    const writesBeforeTidy = writes.length;
    await gClient2.act("arrange").click();
    await pClient2.waitForFunction(() => /Layout saved/.test(document.querySelector("#eventPanel .ng-status")?.textContent || ""));
    assert.equal(writes.length, writesBeforeTidy + 1, "Tidy did not auto-save");
    assert.deepEqual(event.graphLayout, {}, "Tidy did not persist empty graphLayout");
    await pClient2.reload();
    await pClient2.locator("#settingsModal[data-redesigned]").waitFor({ state: "attached" });
    await openEvent(pClient2);
    await gClient2.work.waitFor();
    assert.deepEqual(event.graphLayout, {}, "Tidied layout not preserved after reload");
    await client2.context.close();

    await slap.context.close();

    assert.deepEqual(errors, []);

    if (evidence) {
      const raw = path.join(evidence, "video-raw");
      const webm = fs.readdirSync(raw).filter(f => f.endsWith(".webm")).map(f => path.join(raw, f))[0];
      if (webm) {
        fs.copyFileSync(webm, path.join(evidence, "node-editor-walkthrough.webm"));
        try {
          execFileSync(process.env.FFMPEG || "ffmpeg", ["-y", "-loglevel", "error", "-i", webm, "-vf", "scale=1280:-2", "-c:v", "libx264", "-pix_fmt", "yuv420p", path.join(evidence, "node-editor-walkthrough.mp4")]);
        } catch (error) { console.warn("ffmpeg conversion skipped:", error.message); }
      }
    }
    console.log("Node Editor passed: lazy load, 8 pilots → A/B, format and rotation wired by mouse, swap and move, apply/reload layout, prepare and results, Guided/Club parity, Guided graph, stale draft, phone touch rewire, SlapRF templates/seeder/cutline/ace/ladder/zippyq/wire-drop.");
  } finally {
    await browser.close();
  }
}
const idOf = key => Number(String(key).split("-")[1]);

run().catch(error => { console.error(error); process.exitCode = 1; });
