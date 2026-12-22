// After a race the Race tab keeps the finished heat's pilots and times until
// the director presses Next Heat; loading a heat then clears the old laps.
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const source = fs.readFileSync(path.join(__dirname, '../data/event.js'), 'utf8');

function extract(name, text = source) {
  const head = text.indexOf(`function ${name}(`);
  if (head < 0) throw new Error(name);
  let params = 0, end;
  for (let i = text.indexOf('(', head); i < text.length; i++) {
    if (text[i] === '(') params++;
    if (text[i] === ')' && --params === 0) { end = i; break; }
  }
  let depth = 0;
  for (let i = text.indexOf('{', end); i < text.length; i++) {
    if (text[i] === '{') depth++;
    if (text[i] === '}' && --depth === 0) return text.slice(head, i + 1);
  }
  throw new Error(`unbalanced ${name}`);
}

function event() {
  return {
    pilots: [{ id: 1, name: 'Ann' }, { id: 2, name: 'Bea' }],
    groups: [{ id: 10, name: 'A', pilotIds: [1] }, { id: 11, name: 'B', pilotIds: [2] }],
    races: [], nextId: 50,
    active: { groupId: 10, step: 0, seats: [1, null, null, null, null, null, null, null] },
    schedule: { blocks: [], pos: 0, auto: true, requireReview: false, skipped: [] },
  };
}

function page(doc, extra = {}) {
  const context = vm.createContext({
    doc, enabled: true, raceRunning: false, note: '', SLOTS: 8, COLORS: ['#111111'],
    byId: (list, id) => list.find(item => item.id === id),
    sequence: () => [10, 11, 10, 11],
    activeGroup: () => doc.active && doc.groups.find(g => g.id === doc.active.groupId),
    activeStep: () => doc.active?.step ?? null,
    nextAvailable: step => step,
    pendingReview: () => !!doc.schedule.reviewRaceId,
    formatOf: () => ({ id: 20 }),
    newId: () => doc.nextId++,
    syncFromSlots() {}, renderRaceTab() {}, save: jest.fn(), render() {}, applyFormat() {},
    seatFreq: () => 5658, pilotName: id => String(id), clashes: () => new Set(),
    c5ReceiverSelected: () => true,
    C5UI: { applyHeat: jest.fn(() => []) },
    loadStep: jest.fn(), alert: jest.fn(), setTimeout: jest.fn(),
    ...extra,
  });
  vm.runInContext(`let loadingHeat = false;\n${extract('recordRace')}\nasync ${extract('loadGroup')}`, context);
  return context;
}

test('a saved race keeps its pilots loaded on the Race tab until Next Heat', () => {
  const doc = event();
  const p = page(doc);
  p.recordRace({ timestamp: 42, pilots: [{ slot: 0, frequency: 5658, lapTimes: [1000, 9000] }] });
  expect(doc.races).toHaveLength(1);
  expect(doc.schedule.pos).toBe(1);
  expect(doc.active).toBeNull();
  expect(p.loadStep).not.toHaveBeenCalled();
  expect(p.setTimeout).not.toHaveBeenCalled();
  expect(p.C5UI.applyHeat).not.toHaveBeenCalled();
});

test('loading the next heat clears the previous heat from the race table first', async () => {
  const doc = event();
  const order = [];
  const clearLaps = jest.fn(async () => { order.push('clear'); return true; });
  const p = page(doc, { hasRaceLaps: () => true, clearLaps });
  p.C5UI.applyHeat.mockImplementation(() => { order.push('apply'); return []; });
  expect(await p.loadGroup(11, 1)).toBe(true);
  expect(order).toEqual(['clear', 'apply']);
  expect(doc.active).toMatchObject({ groupId: 11, step: 1 });
});

test('loading a heat with an empty race table does not clear anything', async () => {
  const doc = event();
  const clearLaps = jest.fn();
  const p = page(doc, { hasRaceLaps: () => false, clearLaps });
  expect(await p.loadGroup(11, 1)).toBe(true);
  expect(clearLaps).not.toHaveBeenCalled();
});

test('a heat waiting for result review is not cleared or replaced', async () => {
  const doc = event();
  doc.schedule.reviewRaceId = 7;
  const clearLaps = jest.fn();
  const p = page(doc, { hasRaceLaps: () => true, clearLaps });
  expect(await p.loadGroup(11, 1, true)).toBe(false);
  expect(clearLaps).not.toHaveBeenCalled();
  expect(p.C5UI.applyHeat).not.toHaveBeenCalled();
});

test('a rejected lap clear keeps the finished heat on the Race tab', async () => {
  const doc = event();
  doc.active = null;
  const p = page(doc, { hasRaceLaps: () => true, clearLaps: async () => false });
  expect(await p.loadGroup(11, 1)).toBe(false);
  expect(doc.active).toBeNull();
  expect(p.C5UI.applyHeat).not.toHaveBeenCalled();
});

test('gate rejection leaves the live lap table intact', async () => {
  const script = fs.readFileSync(path.join(__dirname, '../data/script.js'), 'utf8');
  const context = vm.createContext({
    c5ReceiverSelected: () => true,
    c5RaceResync: async () => ({ gateManaged: true, running: false }),
    raceSyncMode: 0,
    fetch: jest.fn(async () => ({ ok: false })),
    c5RaceReset: jest.fn(),
    alert: jest.fn(),
  });
  vm.runInContext(`async ${extract('clearLaps', script)}`, context);
  expect(await context.clearLaps({ beforeHeat: true })).toBe(false);
  expect(context.fetch).toHaveBeenCalledWith('/timer/clearLaps', expect.objectContaining({ method: 'POST' }));
  expect(context.c5RaceReset).not.toHaveBeenCalled();
});
