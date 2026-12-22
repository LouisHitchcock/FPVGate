const fs = require('fs');
const path = require('path');
const vm = require('vm');
const uiSource = fs.readFileSync(path.join(__dirname, '../data/event-director-ui.js'), 'utf8');
const eventSource = fs.readFileSync(path.join(__dirname, '../data/event.js'), 'utf8');
// The ES module the preset pages import, as a global the vm context can reach.
const templatesSource = fs.readFileSync(path.join(__dirname, '../data/event-templates.js'), 'utf8').replace(/^export /gm, '');
const templatesGlobal = `globalThis.EventTemplates = (() => { ${templatesSource}\n return { makeTemplate, readTemplate, applyTemplateTo, templateNameError, simplePlan, BUILTIN_PRESETS }; })();`;
const initial = () => ({ version: 3, name: 'Club', nextId: 10, gateRevision: 3,
  pilots: [{ id: 1, name: 'Ann', freq: 5658, enter: 120, exit: 100 }, { id: 2, name: 'Bea', freq: 5732, enter: 120, exit: 100 }],
  groups: [{ id: 3, name: 'Group A', formatId: 5, pilotIds: [1] }, { id: 4, name: 'Group B', formatId: 5, pilotIds: [2] }],
  formats: [{ id: 5, name: 'One lap', maxLaps: 1, minLapS: 2, timeLimitS: 30, countdown: 1, win: 'first_to' }],
  active: { groupId: 3, seats: [1], step: 0 }, schedule: { blocks: [{ kind: 'rotate', groupIds: [3, 4], times: 2 }], pos: 0, auto: true }, races: [] });

async function page(server = initial(), preference) {
  document.body.innerHTML = '<div id="eventDirectorPreferences"></div><div id="eventPanel"></div><div id="eventRaceBanner"></div><button id="nextHeatButton"></button>';
  localStorage.clear();
  if (preference) localStorage.setItem('fpvgate.eventDirector.ui.v1', preference);
  const response = (body, status = 200) => ({ ok: status === 200, status, text: async () => JSON.stringify(body), json: async () => body });
  let history = { races: [] }, templates = {};
  const context = { document, localStorage, console: { error: jest.fn(), warn: jest.fn() }, c5EventManaged: true, raceRunning: false,
    setTimeout, clearTimeout, alert: jest.fn(), confirm: jest.fn(() => true), c5ReceiverSelected: () => true,
    C5UI: { getProfilesForSave: () => [], applyHeat: jest.fn(() => []) },
    bandDefinitions: [{ value: 'R', label: 'Raceband', system: 'analog', index: 0 }], freqLookup: [[5658,5695,5732,5769,5806,5843,5880,5917]],
    renderUnifiedRaceView: jest.fn(), updateMaxLaps: jest.fn(), updateMaxHeatTime: jest.fn(), updateMinLap: jest.fn(),
    fetch: jest.fn(async (url, options) => {
      if (url.startsWith('/races/downloadOne')) return response(history);
      if (url.startsWith('/api/event-templates')) {
        const name = new URL(url, 'http://gate').searchParams.get('name');
        if (options?.method === 'POST') { templates[name] = JSON.parse(options.body); return response({ status: 'OK' }); }
        if (options?.method === 'DELETE') { delete templates[name]; return response({ status: 'OK' }); }
        return response(name ? templates[name] : { templates: Object.keys(templates) });
      }
      if (!options || !options.method || options.method === 'GET') return response(server);
      const body = JSON.parse(options.body);
      if (body.gateRevision !== server.gateRevision) return response({ error: 'Event changed on the gate' }, 409);
      server = { ...body, gateRevision: server.gateRevision + 1 };
      return response({ revision: server.gateRevision });
    }),
  };
  vm.createContext(context);
  context.prompt = jest.fn();
  vm.runInContext(`${templatesGlobal}\n${uiSource}\n${eventSource}\nglobalThis.event = RaceEvent;`, context);
  context.event.setEnabled(true); await context.event.reload();
  return { ...context, getServer: () => server, setServer: value => { server = value; }, setHistory: value => { history = value; }, templates: () => templates, context };
}
function click(selector) { const el = document.querySelector(selector); expect(el).not.toBeNull(); el.click(); }
function change(selector, value) {
  const el = document.querySelector(selector); expect(el).not.toBeNull();
  if (el.type === 'checkbox') el.checked = value; else el.value = value;
  el.dispatchEvent(new Event('change', { bubbles: true })); jest.advanceTimersByTime(0);
}
beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

test('presets and individual display toggles never write shared race workflow', async () => {
  const p = await page();
  change('[data-ev-pref="preset"]', 'club');
  expect(document.querySelector('.ev-layout-dashboard')).not.toBeNull();
  change('[data-ev-pref="layout"]', 'focused');
  expect(document.querySelector('.ev-director-schedule')).toBeNull();
  expect(document.querySelector('.ev-strip')).not.toBeNull();
  // Extras no longer turn the style into an anonymous Custom preset.
  change('[data-ev-pref="checklist"]', true);
  expect(document.querySelector('[data-ev-pref="preset"]').value).toBe('club');
  expect(document.querySelector('[data-ui-act="reset-preferences"]')).not.toBeNull();
  expect(p.fetch.mock.calls.filter(([, o]) => o?.method === 'POST')).toHaveLength(0);
  expect(p.getServer().schedule.auto).toBe(true);
  expect(p.getServer().schedule.requireReview).toBeUndefined();
});

test('a schedule click previews without retuning the gate; Prepare loads explicitly', async () => {
  const p = await page();
  click('[data-ui-act="select-race"][data-ui-step="1"]');
  expect(p.C5UI.applyHeat).not.toHaveBeenCalled();
  expect(document.querySelector('.ev-director-current h3').textContent).toBe('Round 1 · Group B');
  click('[data-ui-act="prepare"]'); await p.event.flush();
  expect(p.C5UI.applyHeat).toHaveBeenCalledTimes(1);
  expect(p.getServer().active).toMatchObject({ groupId: 4, step: 1 });
});

test('the original full-page layout restores the editor without changing event workflow', async () => {
  const p = await page();
  change('[data-ev-pref="layout"]', 'full-page');
  expect(document.querySelector('.ev-full-page .ev-side [data-coll="pilots"]')).not.toBeNull();
  expect(document.querySelector('.ev-full-page [data-coll="groups"]')).not.toBeNull();
  expect(document.querySelector('.ev-formats')).not.toBeNull();
  expect(document.querySelector('.ev-director-tabs')).toBeNull();
  expect(document.querySelector('.c5p-headctl').style.display).toBe('');
  expect(p.fetch.mock.calls.filter(([, o]) => o?.method === 'POST')).toHaveLength(0);
  expect(JSON.parse(localStorage.getItem('fpvgate.eventDirector.ui.v1')).layout).toBe('full-page');
  click('.ev-full-page [data-step="1"]'); await p.event.flush();
  expect(p.getServer().active).toMatchObject({ groupId: 4, step: 1 });
  change('[data-ev-pref="layout"]', 'dashboard');
  expect(document.querySelector('.ev-director-tabs')).not.toBeNull();
  expect(document.querySelector('.ev-full-page')).toBeNull();
  expect(p.getServer().pilots).toHaveLength(2);
});

test('full-page preference survives reload and keeps pending review visible', async () => {
  const p = await page(withReview(), JSON.stringify({ layout: 'full-page' }));
  expect(document.querySelector('[data-ev-pref="layout"]').value).toBe('full-page');
  expect(document.querySelector('.ev-review')).not.toBeNull();
  click('.ev-full-page [data-step="1"]');
  expect(p.C5UI.applyHeat).not.toHaveBeenCalled();
  expect(p.event.pendingReview()).toBe(true);
});

test('shared workflow switches persist independently of browser preferences', async () => {
  const p = await page(); click('[data-ui-act="setup"]');
  click('.ev-setup-nav [data-ui-section="event"]');
  change('[data-f="requireReview"]', true); change('[data-f="autoChannels"]', false);
  await p.event.flush();
  expect(p.getServer().schedule).toMatchObject({ requireReview: true, autoChannels: false, auto: true });
  expect(JSON.parse(localStorage.getItem('fpvgate.eventDirector.ui.v1') || '{}').requireReview).toBeUndefined();
});

test('setup adds a roster and previews the generated schedule', async () => {
  const empty = { ...initial(), pilots: [], groups: [], active: null, schedule: { blocks: [], pos: 0, auto: true, requireReview: true }, races: [] };
  const p = await page(empty);
  // A new event opens on the presets; the side list walks through the sections.
  expect(document.querySelector('.ev-setup-nav [aria-current="step"]').dataset.uiSection).toBe('presets');
  expect(document.querySelector('.ev-setup-steps')).toBeNull();
  click('.ev-setup-nav [data-ui-section="pilots"]');
  document.querySelector('#evBulkPilots').value = 'Alex\nJamie\nSam'; click('[data-ui-act="bulk-pilots"]');
  click('.ev-setup-nav [data-ui-section="groups"]');
  change('[data-ui-rounds]', 2); click('[data-ui-act="build-schedule"]'); await p.event.flush();
  expect(p.getServer().pilots.map(p => p.name)).toEqual(['Alex', 'Jamie', 'Sam']);
  expect(p.getServer().groups).toHaveLength(1);
  expect(p.getServer().schedule.blocks[0].times).toBe(2);
  expect(p.getServer().schedule.requireReview).toBe(true);
  expect(new Set(p.getServer().pilots.map(p => p.freq)).size).toBe(3);
});

const withReview = () => {
  const d = initial();
  d.races = [{ id: 10, timestamp: 42, step: 0, groupId: 3, formatId: 5, results: [{ pilotId: 1, slot: 0, freq: 5658, laps: [1000, 5000] }] }];
  d.nextId = 11; Object.assign(d.schedule, { requireReview: true, reviewRaceId: 10, pos: 1 }); return d;
};
test('pending results stay visible when schedule, guidance and standings are hidden', async () => {
  const p = await page(withReview());
  change('[data-ev-pref="layout"]', 'focused'); change('[data-ev-pref="tips"]', false); change('[data-ev-pref="standings"]', false);
  expect(document.querySelector('.ev-review')).not.toBeNull();
  const next = document.querySelector('#nextHeatButton');
  expect(next.disabled).toBe(false);
  expect(next.textContent).toBe('Confirm & Next Heat');
  // Declining the confirmation leaves the result pending and the heat alone.
  p.confirm.mockReturnValueOnce(false);
  await p.event.nextHeat(); expect(p.C5UI.applyHeat).not.toHaveBeenCalled();
  expect(p.event.pendingReview()).toBe(true);
});

test('Confirm & Next Heat on the Race tab confirms results and loads the next group', async () => {
  const p = await page(withReview());
  p.setHistory({ races: [{ timestamp: 42, pilots: [{ slot: 0, lapTimes: [1000,5000] }] }] });
  await p.event.nextHeat(); await p.event.flush();
  expect(p.confirm).toHaveBeenCalledWith(expect.stringContaining('1. Ann: 1 lap'));
  expect(p.confirm.mock.calls[0][0]).toContain('Then load Heat 2 (Group B)');
  expect(p.getServer().schedule.reviewRaceId).toBeNull();
  expect(p.getServer().active).toMatchObject({ groupId: 4, step: 1 });
  expect(p.C5UI.applyHeat).toHaveBeenCalledTimes(1);
  expect(document.querySelector('#nextHeatButton').textContent).toBe('Next Heat');
});

test('new events advance without result review by default', async () => {
  const p = await page();
  expect(p.event.pendingReview()).toBe(false);
  expect(eventSource).toMatch(/requireReview: false/);
});

test('confirmation checks saved laps, acknowledges once and prepares the next group', async () => {
  const p = await page(withReview());
  p.setHistory({ races: [{ timestamp: 42, pilots: [{ slot: 0, lapTimes: [1000,5000] }] }] });
  await Promise.all([p.event.confirmResults(), p.event.confirmResults()]); await p.event.flush();
  expect(p.getServer().schedule.reviewRaceId).toBeNull();
  expect(p.getServer().active).toMatchObject({ groupId: 4, step: 1 });
  expect(p.getServer().races).toHaveLength(1);
  expect(p.C5UI.applyHeat).toHaveBeenCalledTimes(1);
});

test('a next heat that fails to load after confirmation is reported and retried by Next Heat', async () => {
  const p = await page(withReview());
  p.setHistory({ races: [{ timestamp: 42, pilots: [{ slot: 0, lapTimes: [1000,5000] }] }] });
  p.C5UI.applyHeat.mockReturnValueOnce(null);   // e.g. a race started from another tab
  await p.event.confirmResults(); await p.event.flush();
  expect(p.getServer().schedule.reviewRaceId).toBeNull();
  expect(p.alert).toHaveBeenCalledWith('Stop the race before loading another heat.');
  expect(document.body.textContent).toContain('Heat 2 could not be loaded. Press Next Heat to retry.');
  expect(document.body.textContent).not.toContain('Start the next race when the pilots are ready');
  await p.event.nextHeat(); await p.event.flush();
  expect(p.C5UI.applyHeat).toHaveBeenCalledTimes(2);
  expect(p.getServer().active).toMatchObject({ groupId: 4, step: 1 });
});

test('Marshal corrections are shown for review before confirmation is accepted', async () => {
  const p = await page(withReview());
  p.setHistory({ races: [{ timestamp: 42, pilots: [{ slot: 0, lapTimes: [1000,4500] }] }] });
  await p.event.confirmResults();
  expect(p.getServer().races[0].results[0].laps).toEqual([1000,4500]);
  expect(p.getServer().schedule.reviewRaceId).toBe(10);
  expect(document.querySelector('.ev-review').textContent).toContain('4.50s');
  await p.event.confirmResults(); expect(p.getServer().schedule.reviewRaceId).toBeNull();
});

test('missing saved history and stale tabs cannot confirm or advance a heat', async () => {
  const p = await page(withReview());
  await p.event.confirmResults(); expect(p.event.pendingReview()).toBe(true);
  p.setHistory({ races: [{ timestamp: 42, pilots: [{ slot: 0, lapTimes: [1000,5000] }] }] });
  p.setServer({ ...withReview(), gateRevision: 4 });
  await p.event.confirmResults();
  expect(p.event.pendingReview()).toBe(true);
  expect(p.getServer().active.groupId).toBe(3);
  expect(p.C5UI.applyHeat).not.toHaveBeenCalled();
});

test('manual progression presents the next group without silently preparing it', async () => {
  const d = withReview(); d.schedule.auto = false;
  const p = await page(d); p.setHistory({ races: [{ timestamp: 42, pilots: [{ slot: 0, lapTimes: [1000,5000] }] }] });
  click('[data-ui-act="select-race"][data-ui-step="0"]');
  await p.event.confirmResults();
  expect(p.C5UI.applyHeat).not.toHaveBeenCalled();
  expect(document.querySelector('.ev-director-current h3').textContent).toBe('Round 1 · Group B');
  expect(document.querySelector('[data-ui-act="prepare"]')).not.toBeNull();
});

test('gate-side progression moves the dashboard away from the previously selected heat', async () => {
  const p = await page();
  click('[data-ui-act="select-race"][data-ui-step="0"]');
  const advanced = initial(); advanced.active = { groupId: 4, seats: [2], step: 1 }; advanced.schedule.pos = 1;
  p.setServer(advanced); await p.event.reload();
  expect(document.querySelector('.ev-director-current h3').textContent).toBe('Round 1 · Group B');
});

test('channel clashes stay visible with explanations disabled', async () => {
  const d = initial(); d.groups[0].pilotIds = [1,2]; d.pilots[1].freq = 5658;
  await page(d); change('[data-ev-pref="tips"]', false);
  expect(document.querySelector('[role="alert"]').textContent).toContain('Ann and Bea share R1');
});

test('invalid stored preferences fall back to Club with tips and the checklist off', async () => {
  await page(initial(), '{broken');
  expect(document.querySelector('.ev-layout-dashboard')).not.toBeNull();
  expect(document.querySelector('[data-ev-pref="preset"]').value).toBe('club');
  expect([...document.querySelectorAll('[data-ev-pref="preset"] option')].map(o => o.value)).toEqual(['club', 'node']);
  expect(document.querySelector('[data-ev-pref="tips"]').checked).toBe(false);
  expect(document.querySelector('[data-ev-pref="checklist"]').checked).toBe(false);
});

test('a saved Guided style becomes Club and keeps its tips and checklist', async () => {
  await page(initial(), JSON.stringify({ preset: 'guided', layout: 'dashboard', checklist: true, standings: true, tips: true, setupAll: false }));
  expect(document.querySelector('[data-ev-pref="preset"]').value).toBe('club');
  expect(document.querySelector('[data-ev-pref="tips"]').checked).toBe(true);
  expect(document.querySelector('[data-ev-pref="checklist"]').checked).toBe(true);
});

test('a temporary storage lease conflict retries without declaring the tab stale', async () => {
  const p = await page(withReview());
  p.setHistory({ races: [{ timestamp: 42, pilots: [{ slot: 0, lapTimes: [1000,5000] }] }] });
  const actual = p.fetch.getMockImplementation(); let refused = false;
  p.fetch.mockImplementation(async (url, options) => {
    if (options?.method === 'POST' && !refused) {
      refused = true;
      return { ok: false, status: 409, json: async () => ({ error: 'event busy or race not saved; retry after Stop' }) };
    }
    return actual(url, options);
  });
  const confirming = p.event.confirmResults();
  await jest.runAllTimersAsync(); await confirming; await p.event.flush();
  expect(refused).toBe(true);
  expect(p.getServer().schedule.reviewRaceId).toBeNull();
  expect(p.getServer().active.groupId).toBe(4);
});

// ---- Re-run heats ------------------------------------------------------------------------------

const finished = () => {
  const d = initial();
  d.active = null; d.nextId = 20; d.schedule.pos = 4;
  d.races = [0, 1, 2, 3].map(step => ({ id: 10 + step, timestamp: 100 + step, step, groupId: step % 2 ? 4 : 3, formatId: 5,
    results: [{ pilotId: step % 2 ? 2 : 1, slot: 0, freq: 5658, laps: [1000, 5000 + step] }] }));
  return d;
};

test('re-run from a heat appends new heats and never touches recorded results', async () => {
  const p = await page(finished());
  click('[data-ui-act="select-race"][data-ui-step="2"]');
  click('[data-ui-act="rerun-open"][data-ui-step="2"]');
  expect(document.querySelector('.ev-rerun').textContent).toContain('Round 3 · Group A');
  click('[data-ui-act="rerun-confirm"]'); await p.event.flush();
  const server = p.getServer();
  expect(server.races).toEqual(finished().races);
  // The cycle A, B is one rotate block after the original.
  expect(server.schedule.blocks).toHaveLength(2);
  expect(server.schedule.blocks[1]).toMatchObject({ kind: 'rotate', groupIds: [3, 4], times: 1 });
  expect(server.schedule.pos).toBe(4);
  expect(document.querySelector('.ev-director-current h3').textContent).toBe('Round 3 · Group A');
  expect(document.querySelectorAll('.ev-schedule-item')).toHaveLength(6);
  await p.event.nextHeat(); await p.event.flush();
  expect(p.getServer().active).toMatchObject({ groupId: 3, step: 4 });
  expect(p.getServer().races).toHaveLength(4);
});

test('a finished schedule offers Re-run heats with a chosen start and length', async () => {
  const p = await page(finished());
  expect(document.querySelector('.ev-race-card').textContent).toContain('All 4 heats are finished');
  click('[data-ui-act="rerun-open"]');
  change('[data-ui-rerun-step]', '1'); change('[data-ui-rerun-count]', '3');
  expect([...document.querySelectorAll('.ev-rerun .ev-heat-chips span')].map(x => x.textContent)).toEqual(['5 Round 3 · Group B', '6 Round 3 · Group A', '7 Round 4 · Group B']);
  click('[data-ui-act="rerun-confirm"]'); await p.event.flush();
  const seq = p.getServer().schedule.blocks.slice(1);
  // B, A, B has no repeating cycle, so it becomes runs of one group.
  expect(seq.map(b => [b.kind, b.groupIds, b.times])).toEqual([['each', [4], 1], ['each', [3], 1], ['each', [4], 1]]);
});

test('re-run waits for the race to stop', async () => {
  const p = await page(finished());
  p.context.raceRunning = true; p.event.show();
  expect(document.querySelector('[data-ui-act="rerun-open"]').disabled).toBe(true);
});

// ---- Event presets ----------------------------------------------------------------------------

const roster = () => ({ ...initial(), active: null, groups: [], schedule: { blocks: [], pos: 0, auto: true, autoChannels: true }, races: [],
  pilots: Array.from({ length: 10 }, (_, i) => ({ id: 100 + i, name: `P${i}`, freq: 0, enter: 0, exit: 0 })) , nextId: 200 });

test('a built-in preset regroups the roster, keeps pilots and applies its race rules', async () => {
  const p = await page(roster());
  click('[data-ui-act="setup"]'); click('.ev-setup-nav [data-ui-section="presets"]'); await jest.runAllTimersAsync();
  const timed = [...document.querySelectorAll('[data-ui-act="preset-builtin"]')].find(b => b.textContent.includes('Back-to-back'));
  timed.click(); await jest.runAllTimersAsync(); await p.event.flush();
  const server = p.getServer();
  expect(server.pilots).toHaveLength(10);
  expect(server.groups.map(g => g.pilotIds.length)).toEqual([4, 4, 2]);
  expect(server.schedule.blocks).toEqual([expect.objectContaining({ kind: 'each', times: 3, groupIds: server.groups.map(g => g.id) })]);
  expect(server.formats[0]).toMatchObject({ maxLaps: 3, win: 'first_to' });
  expect(new Set(server.groups[0].pilotIds.map(id => server.pilots.find(p => p.id === id).freq)).size).toBe(4);
  // The groups page opens with the preset's rounds and order ready for a rebuild.
  expect(document.querySelector('[data-ui-rounds]').value).toBe('3');
  expect(document.querySelector('.ev-order-pick.is-on').dataset.kind).toBe('each');
});

test('a preset mid-event keeps finished heats and replaces only the rest', async () => {
  const d = finished(); d.schedule.pos = 2; d.races = d.races.slice(0, 2); d.active = null;
  d.pilots = roster().pilots.concat(d.pilots);
  const p = await page(d);
  click('[data-ui-act="setup"]'); click('.ev-setup-nav [data-ui-section="presets"]'); await jest.runAllTimersAsync();
  expect(document.body.textContent).toContain('2 finished heats');
  [...document.querySelectorAll('[data-ui-act="preset-builtin"]')].find(b => b.textContent.includes('Back-to-back')).click();
  await jest.runAllTimersAsync(); await p.event.flush();
  const server = p.getServer();
  expect(server.races).toEqual(d.races);
  // Heats 1 and 2 keep their groups, in order, ahead of the new plan.
  expect(server.schedule.blocks[0]).toMatchObject({ kind: 'rotate', groupIds: [3, 4], times: 1 });
  expect(server.schedule.blocks[1]).toMatchObject({ kind: 'each', times: 3 });
  expect(server.groups.slice(0, 2).map(g => g.id)).toEqual([3, 4]);
  expect(server.schedule.pos).toBe(2);
});

test('rebuilding groups after racing starts never moves finished heats', async () => {
  const d = finished(); d.schedule.pos = 1; d.races = d.races.slice(0, 1);
  const p = await page(d);
  click('[data-ui-act="setup"]'); click('.ev-setup-nav [data-ui-section="groups"]');
  expect(document.body.textContent).toContain('Heat 1 is finished or loaded');
  change('[data-ui-rounds]', 3); click('[data-ui-act="build-schedule"]'); await p.event.flush();
  const server = p.getServer();
  expect(server.races).toEqual(d.races);
  expect(server.schedule.blocks[0]).toMatchObject({ kind: 'each', groupIds: [3], times: 1 });
  expect(server.groups[0].id).toBe(3);
});

test('a locked pilot keeps their channel when channels are reassigned', async () => {
  const d = roster(); d.pilots[1].freq = 5917; d.pilots[1].lockFreq = true;
  const p = await page(d);
  click('[data-ui-act="setup"]'); click('.ev-setup-nav [data-ui-section="groups"]');
  click('[data-ui-act="build-schedule"]'); await p.event.flush();
  let server = p.getServer();
  expect(server.pilots[1].freq).toBe(5917);
  const group = server.groups.find(g => g.pilotIds.includes(101));
  expect(group.pilotIds.filter(id => server.pilots.find(x => x.id === id).freq === 5917)).toEqual([101]);
  click('.ev-setup-nav [data-ui-section="pilots"]');
  click('.ev-pilot-row[data-id="102"] [data-ui-act="pilot-lock"]'); await p.event.flush();
  expect(p.getServer().pilots[2].lockFreq).toBe(true);
  expect(document.querySelector('.ev-pilot-row[data-id="102"] .ev-lock').classList.contains('is-on')).toBe(true);
});

test('pilots can be selected for a bulk delete or cleared together', async () => {
  const p = await page(roster());
  click('[data-ui-act="setup"]'); click('.ev-setup-nav [data-ui-section="pilots"]');
  change('.ev-pilot-row[data-id="100"] [data-ui-pick]', true);
  change('.ev-pilot-row[data-id="103"] [data-ui-pick]', true);
  expect(document.querySelector('[data-ui-act="pilots-delete"]').textContent).toContain('2');
  click('[data-ui-act="pilots-delete"]'); await p.event.flush();
  expect(p.getServer().pilots.map(x => x.id)).not.toContain(100);
  expect(p.getServer().pilots).toHaveLength(8);
  change('[data-ui-pick-all]', true);
  expect(document.querySelectorAll('.ev-pilot-row.is-picked')).toHaveLength(8);
  click('[data-ui-act="pilots-clear"]'); await p.event.flush();
  expect(p.getServer().pilots).toHaveLength(0);
});

test('restart event clears results and returns to heat 1, keeping pilots and groups', async () => {
  const p = await page(finished());
  click('.ev-top-right [data-ui-act="restart-event"]'); await p.event.flush();
  const server = p.getServer();
  expect(server.races).toEqual([]);
  expect(server.schedule.pos).toBe(0);
  expect(server.pilots).toHaveLength(2);
  expect(server.groups).toHaveLength(2);
});

test('setup can show every section on one page', async () => {
  await page(roster());
  click('[data-ui-act="setup"]');
  click('[data-ui-act="setup-view"][data-view="all"]');
  expect(document.querySelectorAll('.ev-setup-part')).toHaveLength(5);
  expect(document.querySelector('.ev-setup-nav')).toBeNull();
  expect(JSON.parse(localStorage.getItem('fpvgate.eventDirector.ui.v1')).setupAll).toBe(true);
});

test('the heat on the gate is labelled Currently loaded', async () => {
  await page();
  click('[data-ui-act="select-race"][data-ui-step="0"]');
  expect(document.querySelector('.ev-race-card').textContent).toContain('Currently loaded');
  expect(document.body.textContent).not.toContain('On the gate');
});

test('a saved preset round-trips through the SD card API with workflow and rounds', async () => {
  const d = roster(); d.schedule.requireReview = true;
  const p = await page(d);
  click('[data-ui-act="setup"]'); click('.ev-setup-nav [data-ui-section="groups"]');
  change('[data-ui-rounds]', 5); click('[data-ui-act="build-schedule"]'); await p.event.flush();
  click('.ev-setup-nav [data-ui-section="presets"]'); await jest.runAllTimersAsync();
  p.prompt.mockReturnValueOnce('Thursday');
  click('[data-ui-act="preset-save"]'); await jest.runAllTimersAsync();
  const saved = p.templates().Thursday;
  expect(saved).toMatchObject({ club: { rounds: 5, kind: 'rotate' }, workflow: { requireReview: true } });
  expect(saved).not.toHaveProperty('pilots');
  expect(document.querySelector('[data-ui-act="preset-saved"][data-name="Thursday"]').textContent).toContain('Thursday');
});

test('version 1 preferences keep their meaning', async () => {
  await page(initial(), JSON.stringify({ preset: 'custom', wizard: false, layout: 'auto', standings: false, prompts: true, statistics: true }));
  expect(document.querySelector('[data-ev-pref="preset"]').value).toBe('club');
  expect(document.querySelector('[data-ev-pref="layout"]').value).toBe('dashboard');
  expect(document.querySelector('[data-ev-pref="standings"]').checked).toBe(false);
  expect(document.querySelector('[data-ev-pref="tips"]').checked).toBe(true);
});

// ---- Results ----------------------------------------------------------------------------------

test('results offer standings, groups and heats, with exports on the page', async () => {
  const p = await page(finished());
  click('[data-ui-act="results"]');
  expect(document.querySelectorAll('.ev-podium-place')).toHaveLength(2);
  expect(document.querySelector('[data-act="export-results-csv"]').disabled).toBe(false);
  click('[data-ui-act="results-tab"][data-tab="groups"]');
  expect(document.querySelectorAll('.ev-group-result')).toHaveLength(2);
  click('[data-ui-act="results-tab"][data-tab="heats"]');
  expect(document.querySelectorAll('.ev-heat-result')).toHaveLength(4);
  change('[data-ui-results-group]', '4');
  expect(document.querySelectorAll('.ev-heat-result')).toHaveLength(2);
  expect(document.querySelector('.ev-heat-result strong').textContent).toBe('Heat 2 · Round 1 · Group B');
  click('.ev-heat-result [data-act="del-race"]'); await p.event.flush();
  expect(p.getServer().races.map(r => r.id)).toEqual([10, 12, 13]);
});

// ---- Round 4: setup editors, header menu and pilot results ------------------------------------

test('race rules pick how a heat is won with one tap and give it a limit it can finish on', async () => {
  const d = initial(); d.formats[0].timeLimitS = 0;
  const p = await page(d);
  click('[data-ui-act="setup"]'); click('.ev-setup-nav [data-ui-section="rules"]');
  click('[data-ui-act="format-win"][data-win="most_laps"]'); await p.event.flush();
  expect(p.getServer().formats[0]).toMatchObject({ win: 'most_laps', timeLimitS: 120 });
  expect(document.querySelector('.ev-win.is-on').dataset.win).toBe('most_laps');
  expect(document.querySelector('.ev-format [data-f="timeLimitS"]').closest('label').textContent).toContain('Heat length');
  click('[data-ui-act="format-countdown"][data-value="0"]'); await p.event.flush();
  expect(p.getServer().formats[0].countdown).toBe(0);
});

test('the build panel sets group size, rounds and order with buttons', async () => {
  const p = await page(roster());
  click('[data-ui-act="setup"]'); click('.ev-setup-nav [data-ui-section="groups"]');
  click('[data-ui-act="group-size"][data-size="5"]'); await p.event.flush();
  expect(p.getServer().groupSize).toBe(5);
  expect(document.querySelector('.ev-build-sum').textContent).toBe('10 pilots into 2 groups of 5 · 6 heats');
  click('[data-ui-act="rounds-step"][data-d="1"]');
  click('[data-ui-act="set-order"][data-kind="each"]');
  click('[data-ui-act="build-schedule"]'); await p.event.flush();
  expect(p.getServer().schedule.blocks).toEqual([expect.objectContaining({ kind: 'each', times: 4 })]);
  expect(p.getServer().groups.map(g => g.pilotIds.length)).toEqual([5, 5]);
});

test('the heat order pop-out adds, steps and removes blocks', async () => {
  const d = initial(); d.active = null; d.schedule.blocks = [];
  const p = await page(d);
  click('[data-ui-act="setup"]'); click('.ev-setup-nav [data-ui-section="groups"]');
  click('[data-act="edit-order"]');
  click('#evOrderModal .ev-palette [data-drag="group"][data-id="4"]'); await p.event.flush();
  expect(p.getServer().schedule.blocks).toEqual([expect.objectContaining({ kind: 'each', groupIds: [4], times: 1 })]);
  click('#evOrderModal .ev-pblock [data-act="times"][data-d="1"]'); await p.event.flush();
  expect(p.getServer().schedule.blocks[0].times).toBe(2);
  expect(document.querySelectorAll('#evOrderModal .ev-run-rounds .ev-run-heat')).toHaveLength(2);
  click('#evOrderModal .ev-pblock [data-act="block-x"]'); await p.event.flush();
  expect(p.getServer().schedule.blocks).toEqual([]);
  click('#evOrderModal [data-act="close"]');
  expect(document.querySelector('#evOrderModal').classList.contains('active')).toBe(false);
});

test('the heat order pop-out never moves a finished heat', async () => {
  const d = finished(); d.schedule.pos = 2; d.races = d.races.slice(0, 2);
  const p = await page(d);
  click('[data-ui-act="setup"]'); click('.ev-setup-nav [data-ui-section="groups"]');
  click('[data-act="edit-order"]');
  // Removing the only block would drop heats 1 and 2: refused, with the reason.
  click('#evOrderModal .ev-pblock [data-act="block-x"]');
  expect(p.getServer().schedule.blocks).toEqual(d.schedule.blocks);
  expect(document.querySelector('#evOrderModal .ev-director-warning').textContent).toContain('Heats 1-2 are finished or loaded');
  click('#evOrderModal [data-act="clear"]'); await p.event.flush();
  expect(p.getServer().schedule.blocks).toEqual([expect.objectContaining({ kind: 'rotate', groupIds: [3, 4], times: 1 })]);
});

test('pilots outside every group wait in a tray that groups can be filled from', async () => {
  const d = initial(); d.pilots.push({ id: 9, name: 'Cy', freq: 5769, enter: 0, exit: 0 });
  await page(d);
  click('[data-ui-act="setup"]'); click('.ev-setup-nav [data-ui-section="groups"]');
  const tray = document.querySelector('.ev-bench[data-drop="bench"]');
  expect([...tray.querySelectorAll('[data-drag="seat"]')].map(x => x.textContent.trim())).toEqual(['Cy']);
  expect(document.querySelectorAll('.ev-group[data-drop="group"] .ev-seat[data-drag="seat"]')).toHaveLength(2);
});

test('the Event menu holds restart and the event file actions', async () => {
  const p = await page(finished());
  const menu = document.querySelector('.ev-top-right .ev-menu');
  expect([...menu.querySelectorAll('[role="menuitem"]')].map(b => b.dataset.uiAct || b.dataset.act))
    .toEqual(['restart-event', 'export-event', 'import-event', 'reload-event', 'new-event']);
  click('.ev-menu [data-ui-act="restart-event"]'); await p.event.flush();
  expect(p.getServer().races).toEqual([]);
});

test('selecting a pilot in the results opens every lap they flew', async () => {
  const d = finished();
  d.races[0].results[0].laps = [1000, 5200, 4900, 5100];
  d.races[2].results[0].laps = [1000, 4800, 5000];
  await page(d);
  click('[data-ui-act="results"]');
  expect(document.querySelector('[data-act="export-fpvscores"]')).toBeNull();
  expect(document.querySelector('[data-ui-act="results-details"]')).toBeNull();
  click('.ev-results-table tr[data-ui-act="pilot-view"][data-id="1"] td:nth-child(3)');
  const view = document.querySelector('.ev-pilot-view');
  expect(view.querySelector('h3').textContent).toBe('Ann');
  expect([...view.querySelectorAll('.ev-stat-tile')].find(t => t.textContent.includes('Best lap')).querySelector('b').textContent).toBe('4.80s');
  // Ann flew heats 1 and 3; heat 1 has three laps and heat 3 two.
  expect(view.querySelectorAll('.ev-pilot-heats tr')).toHaveLength(3);
  const lapPlot = view.querySelector('.ev-plot.is-tall');
  expect(lapPlot.querySelectorAll('.ev-plot-dot')).toHaveLength(5);
  expect(lapPlot.querySelector('.ev-plot-dot.is-best').title).toContain('4.80s');
  expect(lapPlot.querySelector('.ev-plot-flag').textContent).toBe('Best 4.80s');
  // Heat to heat: best and average for each of the two heats, both named in the key.
  expect(view.querySelectorAll('.ev-chart-grid .ev-plot .ev-plot-dot')).toHaveLength(4);
  expect([...view.querySelectorAll('.ev-plot-key span')].map(s => s.textContent)).toEqual(['Best lap', 'Average lap']);
  // Five laps make a histogram; two pilots make the field comparison.
  expect(view.querySelectorAll('.ev-bars .ev-bar').length).toBeGreaterThanOrEqual(4);
  expect(view.querySelector('.ev-strip-dot.is-me').title).toContain('Ann');
  change('[data-ui-results-pilot]', '2');
  expect(document.querySelector('.ev-pilot-view h3').textContent).toBe('Bea');
  click('[data-ui-act="pilot-back"]');
  expect(document.querySelector('.ev-pilot-view')).toBeNull();
  // The podium cards open a pilot too, and show the place in words.
  expect(document.querySelector('.ev-podium-place .ev-rank').textContent).toBe('1st');
  click('.ev-podium-place.ev-place-2 small');
  expect(document.querySelector('.ev-pilot-view h3')).not.toBeNull();
});

test('quick fill builds a snake order for the chosen rounds and the running order boxes each round', async () => {
  const d = initial(); d.active = null;
  const p = await page(d);
  click('[data-ui-act="setup"]'); click('.ev-setup-nav [data-ui-section="groups"]');
  click('[data-act="edit-order"]');
  click('#evOrderModal [data-act="fill-rounds"][data-d="-1"]');
  expect(document.querySelector('#evOrderModal [data-f="fill-rounds"]').value).toBe('2');
  click('#evOrderModal [data-act="fill"][data-kind="snake"]'); await p.event.flush();
  expect(p.getServer().schedule.blocks).toEqual([
    expect.objectContaining({ kind: 'rotate', groupIds: [3, 4], times: 1 }),
    expect.objectContaining({ kind: 'rotate', groupIds: [4, 3], times: 1 })]);
  const rounds = [...document.querySelectorAll('#evOrderModal .ev-run-round')];
  expect(rounds.map(r => r.querySelector('span').textContent)).toEqual(['Round 1', 'Round 2']);
  expect(rounds.map(r => [...r.querySelectorAll('.ev-run-heat b')].map(b => b.textContent).join(''))).toEqual(['AB', 'BA']);
  expect(document.querySelector('#evOrderModal .ev-run-rounds .ev-run-heat.is-next small').textContent).toBe('1');
  click('#evOrderModal [data-act="fill"][data-kind="each"]'); await p.event.flush();
  expect(p.getServer().schedule.blocks).toEqual([
    expect.objectContaining({ kind: 'each', groupIds: [3], times: 2 }), expect.objectContaining({ kind: 'each', groupIds: [4], times: 2 })]);
  expect([...document.querySelectorAll('#evOrderModal .ev-run-round > span')].map(s => s.textContent)).toEqual(['Group A', 'Group B']);
});

test('the Node Editor page has Results, and an Event menu with Re-run and Restart', async () => {
  const p = await page(finished(), JSON.stringify({ preset: 'node' }));
  await jest.runAllTimersAsync();
  const tabs = [...document.querySelectorAll('.ev-node-top [data-ui-act="node-view"]')].map(b => b.textContent);
  expect(tabs).toEqual(['Plan', 'Run', 'Results']);
  expect(document.querySelector('.ev-node-page').hidden).toBe(true);
  click('.ev-node-top [data-ui-act="node-view"][data-view="results"]');
  expect(document.querySelector('.ev-node-page').hidden).toBe(false);
  expect(document.querySelector('.ev-node-graph').hidden).toBe(true);
  expect(document.querySelector('.ev-node-page .ev-podium .ev-rank').textContent).toBe('1st');
  // Pilot pages open from the Node Editor results too.
  document.querySelector('.ev-node-page .ev-row-link td').click();
  expect(document.querySelector('.ev-node-page .ev-stat-tile')).not.toBeNull();
  click('.ev-node-top [data-ui-act="node-view"][data-view="plan"]');
  expect(document.querySelector('.ev-node-page').hidden).toBe(true);
  const items = [...document.querySelectorAll('.ev-node-top .ev-menu-list [role="menuitem"]')].map(b => b.firstChild.textContent);
  expect(items).toEqual(['Re-run heats…', 'Restart event…', 'Export event', 'Import event…', 'Reload from gate', 'New event…']);
  click('.ev-node-top [data-ui-act="rerun-open"]');
  expect(document.querySelector('.ev-node-rerun select[data-ui-rerun-step]').value).toBe('2');
  click('.ev-node-rerun [data-ui-act="rerun-confirm"]'); await p.event.flush();
  expect(p.getServer().schedule.blocks).toHaveLength(2);
  expect(document.querySelector('.ev-node-rerun')).toBeNull();
  click('.ev-node-top [data-ui-act="restart-event"]'); await p.event.flush();
  expect(p.getServer().races).toEqual([]);
  expect(p.getServer().schedule.pos).toBe(0);
});

test('results rank by fastest lap and a new event starts with Less than 5', async () => {
  const p = await page(finished());
  click('[data-ui-act="results"]');
  expect(document.querySelector('[data-ui-act="results-sort"].is-on').dataset.key).toBe('best');
  click('[data-act="new-event"]'); await p.event.flush();
  expect(p.getServer().formats.map(f => f.countdown)).toEqual([0]);
});

test('the Node Editor Run page prepares heats with the Club race card', async () => {
  const d = initial(); d.active = null;
  const p = await page(d, JSON.stringify({ preset: 'node' }));
  await jest.runAllTimersAsync();
  click('.ev-node-top [data-ui-act="node-view"][data-view="run"]');
  expect(document.querySelector('.ev-node-page').hidden).toBe(false);
  expect(document.querySelector('.ev-node-graph').hidden).toBe(true);
  expect(document.querySelectorAll('.ev-node-page .ev-schedule-item')).toHaveLength(4);
  expect(document.querySelector('.ev-node-page .ev-race-card h3').textContent).toBe('Round 1 · Group A');
  click('.ev-node-page [data-ui-act="prepare"]'); await p.event.flush();
  expect(p.getServer().active).toEqual(expect.objectContaining({ groupId: 3, step: 0 }));
  expect(document.querySelector('.ev-node-page [data-ui-act="live-race"]')).not.toBeNull();
  // Re-run opens in the selected heat's card, not above the page.
  click('.ev-node-page [data-ui-act="select-race"][data-ui-step="1"]');
  click('.ev-node-page [data-ui-act="rerun-open"]');
  expect(document.querySelector('.ev-node-page .ev-rerun')).not.toBeNull();
  expect(document.querySelector('.ev-node-rerun')).toBeNull();
  click('.ev-node-top [data-ui-act="node-view"][data-view="plan"]');
  expect(document.querySelector('.ev-node-page').hidden).toBe(true);
  expect(document.querySelector('.ev-node-rerun')).not.toBeNull();
});

test('results have a consistency tab and every heat has a race flow', async () => {
  await page(finished());
  click('[data-ui-act="results"]');
  click('[data-ui-act="results-tab"][data-tab="consistency"]');
  // Ann and Bea each flew two heats; both rows link to their pilot pages.
  const rows = [...document.querySelectorAll('.ev-cons-row:not(.ev-cons-axis)')];
  expect(rows).toHaveLength(2);
  expect(rows.every(r => r.querySelector('.ev-cons-median') && r.querySelector('.ev-plot-dot.is-best'))).toBe(true);
  expect(rows[0].querySelector('.ev-cons-sd').textContent).toMatch(/^±\d+\.\d\ds$/);
  click('[data-ui-act="results-tab"][data-tab="heats"]');
  expect(document.querySelector('.ev-heat-result details summary').textContent).toBe('Full result and race flow');
  // One pilot per heat in this fixture: no flow to draw, and nothing breaks.
  expect(document.querySelector('.ev-heat-result .ev-flow')).toBeNull();
});

test('race flow draws one line per pilot with the leader at the top', async () => {
  const d = finished();
  d.races[0].results.push({ pilotId: 2, slot: 1, freq: 5732, laps: [1500, 6000] });
  await page(d);
  click('[data-ui-act="results"]'); click('[data-ui-act="results-tab"][data-tab="heats"]');
  const flow = document.querySelector('.ev-heat-result .ev-flow');
  expect(flow.querySelectorAll('polyline')).toHaveLength(2);
  expect([...flow.querySelectorAll('.ev-plot-end')].map(e => e.textContent).sort()).toEqual(['Ann', 'Bea']);
  expect(flow.querySelector('.ev-plot-y span').textContent).toBe('Leader');
  expect([...flow.querySelectorAll('.ev-plot-dot')].some(d => /Bea, lap 1: \+1\.\d\ds/.test(d.title))).toBe(true);
});
