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
    await shot(p3, "node-editor-phone.png");
    const cdp = await phone.context.newCDPSession(p3);
    // Zoom in on Group B and the rotation so the ports are finger sized, then swap B to the front.
    await p3.evaluate(() => { const v = document.querySelector(".ng-view"); v.dispatchEvent(new WheelEvent("wheel", { deltaY: -300, clientX: 200, clientY: 200, bubbles: true, cancelable: true })); });
    await g3.out("group-11").scrollIntoViewIfNeeded();
    await touchDrag(p3, cdp, g3.out("group-11"), g3.input("block-30", 0));
    assert.deepEqual((await g3.preview()).slice(0, 3), ["Group B", "Group A", "Group C"], "Touch rewire did not change the order");
    await g3.node("group-11").locator(".ng-title").tap();
    assert.equal(await g3.work.locator(".ng-inspector").isVisible(), true, "Inspector did not open on tap");
    await shot(p3, "node-editor-phone-inspector.png");
    await phone.context.close();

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
    console.log("Node Editor passed: lazy load, 8 pilots → A/B, format and rotation wired by mouse, swap and move, apply/reload layout, prepare and results, Guided/Club parity, Guided graph, stale draft, phone touch rewire.");
  } finally {
    await browser.close();
  }
}
const idOf = key => Number(String(key).split("-")[1]);

run().catch(error => { console.error(error); process.exitCode = 1; });
