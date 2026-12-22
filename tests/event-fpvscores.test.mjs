// Event Director > FPVScores preview: a reviewed, local-only export joined to
// saved races by timestamp and slot and ranked with the Event tab's ranking.
// Runs with Node's built-in runner (no dependencies): node --test tests/event-fpvscores.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../data/event.js', import.meta.url), 'utf8');

const eventDoc = () => ({
  version: 3, name: 'FPVScores bench', nextId: 30, gateRevision: 7,
  pilots: [{ id: 1, name: 'Ann', freq: 5658 }, { id: 2, name: 'Bea', freq: 5695 }, { id: 3, name: 'Cy', freq: 5732 }],
  groups: [{ id: 3, name: 'Group A', formatId: 5, pilotIds: [1, 2] }, { id: 4, name: 'Group B', formatId: 6, pilotIds: [3] }],
  formats: [{ id: 5, name: '3 laps', maxLaps: 3, minLapS: 2, timeLimitS: 0, countdown: 1, win: 'first_to' },
            { id: 6, name: 'Fastest', maxLaps: 0, minLapS: 2, timeLimitS: 60, countdown: 1, win: 'fastest_lap' }],
  active: null,
  schedule: { blocks: [{ kind: 'rotate', groupIds: [3, 4], times: 1 }], pos: 2, auto: true, requireReview: true },
  races: [
    // Saved second, so the export must sort by timestamp, not array order.
    { id: 21, groupId: 4, step: 1, timestamp: 1796170000, formatId: 6,
      results: [{ pilotId: 3, slot: 2, freq: 5732, laps: [900, 7000, 6500] }] },
    { id: 20, groupId: 3, step: 0, timestamp: 1796169600, formatId: 5,
      results: [{ pilotId: 1, slot: 0, freq: 5658, laps: [1400, 9000, 9000] },
                { pilotId: 2, slot: 1, freq: 5695, laps: [1200, 8000, 8000, 8000] }] },
  ],
});

const run = (slot, laps, name) => ({ name, callsign: name, slot, frequencyMhz: [5658, 5695, 5732][slot],
  gate1Ms: laps.length ? laps[0] : null, lapTimesMs: laps.slice(1) });
const historyOf = () => [
  { timestamp: 1796170000, name: 'Heat 2', runs: [run(2, [900, 7000, 6500], 'Cy')] },
  { timestamp: 1796169600, name: 'Heat 1', runs: [run(0, [1400, 9000, 9000], 'Ann'), run(1, [1200, 8000, 8000, 8000], 'Bea')] },
];

async function page({ doc = eventDoc(), history = historyOf(), pageSize = 4, historyStatus = 200, onHistory } = {}) {
  const handlers = {};
  const host = { innerHTML: '', addEventListener: (type, fn) => { handlers[type] = fn; } };
  const response = (body, status = 200) => ({ ok: status === 200, status,
    text: async () => JSON.stringify(body), json: async () => body });
  const downloads = [];
  const confirms = [];
  const urls = [];
  let answer = true;
  const context = {
    console, c5EventManaged: true, raceRunning: false,
    c5ReceiverSelected: () => true, alert: () => {}, confirm: (text) => { confirms.push(text); return answer; },
    C5UI: { getProfilesForSave: () => [], applyHeat: () => [] },
    setTimeout: () => 1, clearTimeout: () => {}, setInterval: () => 2, clearInterval: () => {},
    Blob: class { constructor(parts, opts) { this.text = parts.join(''); this.type = opts.type; } },
    URL: { createObjectURL: (blob) => { downloads.push(blob); return 'blob:x'; }, revokeObjectURL: () => {} },
    document: {
      getElementById: (id) => (id === 'eventPanel' ? host : null), querySelector: () => null,
      createElement: () => ({ click() {}, remove() {} }), body: { appendChild: (a) => { downloads.at(-1).name = a.download; } },
    },
    renderUnifiedRaceView: () => {}, updateMaxLaps: () => {}, updateMaxHeatTime: () => {}, updateMinLap: () => {},
    fetch: async (url, options) => {
      urls.push(url);
      if (url === '/api/event') return response(doc);
      if (url === '/api/v1/info') return response({ schemaVersion: 1, gateId: 'a1b2c3' });
      const m = /^\/api\/v1\/race-results\?before=(\d+)$/.exec(url);
      if (m) {
        if (onHistory) onHistory(context);
        if (historyStatus !== 200) return response({ error: 'busy' }, historyStatus);
        const before = +m[1];
        const all = history.filter((r) => r.timestamp < before).sort((a, b) => b.timestamp - a.timestamp);
        const races = all.slice(0, pageSize);
        const hasMore = all.length > pageSize;
        return response({ schemaVersion: 1, races, hasMore, nextBefore: hasMore ? races.at(-1).timestamp : 0, total: all.length });
      }
      throw new Error(`unexpected fetch ${url} ${options?.method || ''}`);
    },
  };
  vm.createContext(context);
  vm.runInContext(source + '\nglobalThis.event = RaceEvent;', context);
  context.event.setEnabled(true);
  await context.event.reload();
  const click = (act) => handlers.click({ target: { closest: (sel) => (sel === '[data-act]' ? { dataset: { act } } : null) } });
  const exportNow = async () => { click('export-fpvscores'); for (let i = 0; i < 50; i++) await new Promise((r) => setImmediate(r)); };
  return { context, host, downloads, confirms, urls, click, exportNow, decline: () => { answer = false; } };
}

const parsed = (p) => JSON.parse(p.downloads[0].text);

test('the reviewed export joins saved races by timestamp and slot and keeps the Event ranking', async () => {
  const p = await page();
  // The page no longer offers FPVScores; the export itself is kept for the uploader.
  assert.doesNotMatch(p.host.innerHTML, /data-act="export-fpvscores"/);
  await p.exportNow();
  assert.equal(p.downloads.length, 1);
  assert.match(p.downloads[0].name, /^fpvscores-bench-\d{4}-\d\d-\d\d-fpvscores-review\.json$/);
  const out = parsed(p);
  assert.equal(out.format, 'fpvgate-fpvscores-review');
  assert.equal(out.schemaVersion, 1);
  assert.equal(out.gateId, 'a1b2c3');
  assert.equal(out.eventRevision, 7);
  assert.deepEqual(out.pilots, [{ eventPilotId: 1, name: 'Ann' }, { eventPilotId: 2, name: 'Bea' }, { eventPilotId: 3, name: 'Cy' }]);
  assert.deepEqual(out.heats.map((h) => [h.timestamp, h.eventRaceId, h.label, h.group]),
    [[1796169600, 20, 'Heat 1', 'Group A'], [1796170000, 21, 'Heat 2', 'Group B']]);
  const [h1, h2] = out.heats;
  // first_to 3 laps: Bea reached the target; Ann did not.
  assert.deepEqual(h1.pilots.map((x) => [x.position, x.eventPilotId, x.slot, x.frequencyMhz, x.result]),
    [[1, 2, 1, 5695, '25.20s'], [2, 1, 0, 5658, '2 laps']]);
  assert.deepEqual(h1.pilots[0].lapsMs, [1200, 8000, 8000, 8000]);
  assert.equal(h1.pilots[0].toTargetMs, 25200);
  assert.equal(h1.pilots[1].toTargetMs, null);
  assert.equal(h1.changedSinceConfirm, false);
  assert.deepEqual(h2.format, { name: 'Fastest', win: 'fastest_lap', maxLaps: 0, timeLimitS: 60 });
  assert.equal(h2.pilots[0].bestLapMs, 6500);
  // The operator saw every heat and position before the download.
  assert.equal(p.confirms.length, 1);
  assert.match(p.confirms[0], /Heat 1 - Group A - 3 laps\n {2}1\. Bea \(slot 2\) - 25\.20s\n {2}2\. Ann \(slot 1\) - 2 laps/);
  assert.match(p.confirms[0], /Nothing is sent from the gate/);
  // Only the gate's own API was read.
  assert.ok(p.urls.every((u) => u.startsWith('/')));
  assert.ok(!p.urls.some((u) => /fpvscores/i.test(u)));
});

test('a Race History correction after confirmation is ranked from the saved race and flagged', async () => {
  const history = historyOf();
  history[1].runs[0] = run(0, [1400, 7000, 7000, 7000], 'Ann');   // Ann marshalled to 3 fast laps
  const p = await page({ history });
  await p.exportNow();
  const h1 = parsed(p).heats[0];
  assert.equal(h1.changedSinceConfirm, true);
  assert.deepEqual(h1.pilots.map((x) => x.eventPilotId), [1, 2]);
  assert.match(p.confirms[0], /changed in Race History since confirmation/);
});

test('history pages are walked once with the before cursor', async () => {
  const history = [...historyOf(), { timestamp: 1796169000, name: 'Practice', runs: [] }];
  const p = await page({ history, pageSize: 1 });
  await p.exportNow();
  assert.equal(p.downloads.length, 1);
  assert.deepEqual(p.urls.filter((u) => u.includes('race-results')),
    ['/api/v1/race-results?before=1796170001', '/api/v1/race-results?before=1796170000']);
});

test('a pending review or running race blocks the export before any history read', async () => {
  const doc = eventDoc();
  doc.schedule.reviewRaceId = 21;
  let p = await page({ doc });
  await p.exportNow();
  assert.equal(p.downloads.length, 0);
  assert.ok(!p.urls.some((u) => u.includes('race-results')));
  assert.match(p.host.innerHTML, /confirm its results before preparing an FPVScores export/);

  p = await page();
  p.context.raceRunning = true;
  await p.exportNow();
  assert.equal(p.downloads.length, 0);
  assert.ok(!p.urls.some((u) => u.includes('race-results')));
});

test('a missing saved race, ambiguous slot or bad lap fails closed', async () => {
  const cases = {
    missing: (h) => h.splice(0, 1),
    ambiguous: (h) => h[1].runs.push(run(1, [1000, 5000], 'Dup')),
    unknownSlot: (h) => { h[1].runs[0].slot = null; },
    badLap: (h) => { h[0].runs[0].lapTimesMs = [7000, -1]; },
  };
  for (const [name, mutate] of Object.entries(cases)) {
    const history = historyOf();
    mutate(history);
    const p = await page({ history });
    await p.exportNow();
    assert.equal(p.downloads.length, 0, name);
    assert.equal(p.confirms.length, 0, name);
    assert.match(p.host.innerHTML, /FPVScores preview failed/, name);
  }
});

test('a busy history is reported once with no automatic retry', async () => {
  const p = await page({ historyStatus: 503 });
  await p.exportNow();
  assert.equal(p.downloads.length, 0);
  assert.equal(p.urls.filter((u) => u.includes('race-results')).length, 1);
  assert.match(p.host.innerHTML, /Try again when storage is idle/);
});

test('an edit during preparation discards the export', async () => {
  let edited = false;
  const p = await page({ onHistory: (ctx) => { if (!edited) { edited = true; ctx.raceRunning = true; } } });
  await p.exportNow();
  assert.equal(p.downloads.length, 0);
  assert.match(p.host.innerHTML, /The event changed during preparation/);
});

test('declining the review downloads nothing', async () => {
  const p = await page();
  p.decline();
  await p.exportNow();
  assert.equal(p.confirms.length, 1);
  assert.equal(p.downloads.length, 0);
  assert.match(p.host.innerHTML, /FPVScores export cancelled/);
});

test('duplicate saved-race timestamps in the event are refused', async () => {
  const doc = eventDoc();
  doc.races[0].timestamp = doc.races[1].timestamp;
  const p = await page({ doc });
  await p.exportNow();
  assert.equal(p.downloads.length, 0);
  assert.match(p.host.innerHTML, /missing or duplicate saved-race timestamps/);
});
