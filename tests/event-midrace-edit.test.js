/**
 * Event edits during a race. Pilots, groups and seeding can change at any
 * time; the gate writes no flash mid-race, so the browser holds the save and,
 * once the gate has recorded the heat, rebases the edits onto its copy.
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const source = fs.readFileSync(path.join(__dirname, '../data/event.js'), 'utf8');
const initial = () => ({ version: 3, name: 'Club', nextId: 10, gateRevision: 3,
  pilots: [{ id: 1, name: 'Ann', freq: 5658 }, { id: 2, name: 'Bea', freq: 5695 }],
  groups: [{ id: 3, name: 'A', formatId: 5, pilotIds: [1] }, { id: 4, name: 'B', formatId: 5, pilotIds: [2] }],
  formats: [{ id: 5, name: 'One lap', maxLaps: 1, minLapS: 2, timeLimitS: 30, countdown: 1, win: 'first_to' }],
  active: { groupId: 3, seats: [1], step: 0 }, schedule: { blocks: [{ kind: 'rotate', groupIds: [3, 4], times: 2 }], pos: 0, auto: true }, races: [] });

async function page() {
  const handlers = {};
  const host = { innerHTML: '', addEventListener: (type, fn) => { handlers[type] = fn; } };
  const response = (body, status = 200) => ({ ok: status === 200, status,
    text: async () => JSON.stringify(body), json: async () => body });
  let server = initial();
  const context = { console, c5EventManaged: true, raceRunning: false,
    c5ReceiverSelected: () => true, alert: jest.fn(), confirm: () => true,
    C5UI: { getProfilesForSave: () => [], applyHeat: jest.fn(() => []) },
    setTimeout: jest.fn(() => 1), clearTimeout: jest.fn(),
    setInterval: jest.fn(() => 2), clearInterval: jest.fn(),
    document: { getElementById: (id) => id === 'eventPanel' ? host : null, querySelector: () => null },
    renderUnifiedRaceView: jest.fn(),
    updateMaxLaps: jest.fn(), updateMaxHeatTime: jest.fn(), updateMinLap: jest.fn(),
    fetch: jest.fn(async (url, options) => {
      expect(url).toBe('/api/event');
      if (!options || !options.method || options.method === 'GET') return response(server);
      const body = JSON.parse(options.body);
      if (body.gateRevision !== server.gateRevision) return response({ error: 'Event changed on the gate; reload before editing' }, 409);
      server = { ...body, gateRevision: server.gateRevision + 1 };
      return response({ status: 'OK', revision: server.gateRevision });
    }),
  };
  vm.createContext(context);
  vm.runInContext(source + '\nglobalThis.event = RaceEvent;', context);
  context.event.setEnabled(true);
  await context.event.reload();
  const click = (act, holder) => handlers.click({
    target: { closest: (sel) => (sel === '[data-act]' ? { dataset: { act } } : sel === '[data-coll]' ? holder || null : null) },
  });
  const posts = () => context.fetch.mock.calls.filter(([, options]) => options?.method === 'POST');
  return { ...context, click, posts, setRunning: (on) => { context.raceRunning = on; },
    getServer: () => server, setServer: (doc) => { server = doc; } };
}

test('a pilot added mid-race is held, then saved on top of the recorded heat', async () => {
  const p = await page();
  p.setRunning(true);
  p.click('add-pilot');
  await p.event.flush();
  expect(p.posts()).toHaveLength(0);

  // The gate records the heat at the stop and gives the result id 10, the
  // same id the browser gave the new pilot.
  const gate = p.getServer();
  p.setServer({ ...gate, gateRevision: 4, nextId: 11, schedule: { ...gate.schedule, pos: 1 },
    active: { groupId: 4, seats: [2], step: 1 },
    races: [{ id: 10, timestamp: 42, groupId: 3, step: 0, formatId: 5, results: [] }] });
  p.setRunning(false);
  await p.event.recordRace({ timestamp: 42, pilots: [{ slot: 0, lapTimes: [1000, 5000] }] });

  const saved = p.getServer();
  expect(saved.gateRevision).toBe(5);
  expect(saved.pilots.map((x) => x.id)).toEqual([1, 2, 10]);
  expect(saved.races).toHaveLength(1);
  expect(saved.races[0].timestamp).toBe(42);
  expect(saved.races[0].id).not.toBe(10);
  expect(saved.nextId).toBeGreaterThan(saved.races[0].id);
  expect(saved.schedule.pos).toBe(1);
  expect(saved.active).toMatchObject({ groupId: 4, step: 1 });
});

test('the pilot on the track cannot be removed mid-race', async () => {
  const p = await page();
  p.setRunning(true);
  p.click('del', { dataset: { coll: 'pilots', id: '1' } });
  p.setRunning(false);
  await p.event.flush();
  expect(p.posts()).toHaveLength(0);
  expect(p.getServer().pilots).toHaveLength(2);
});

test('whole-event actions still wait for the stop', async () => {
  const p = await page();
  p.setRunning(true);
  p.click('new-event');
  p.setRunning(false);
  await p.event.flush();
  expect(p.posts()).toHaveLength(0);
});
