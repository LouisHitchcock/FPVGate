// ELRS settings form: the goggle OSD fields added to the shared backpack form.
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const root = path.join(__dirname, '..');
const script = fs.readFileSync(path.join(root, 'data/script.js'), 'utf8');
const html = fs.readFileSync(path.join(root, 'data/index.html'), 'utf8');
const english = JSON.parse(fs.readFileSync(path.join(root, 'data/locales/en.json'), 'utf8'));

function extract(name) {
  const start = script.search(new RegExp(`(async )?function ${name}\\(`));
  if (start < 0) throw new Error(name);
  let depth = 0;
  for (let i = script.indexOf('{', start); i < script.length; ++i) {
    if (script[i] === '{') ++depth;
    if (script[i] === '}' && --depth === 0) return script.slice(start, i + 1);
  }
  throw new Error(name);
}

const source = ['elrsOutcome', 'elrsRequest', 'elrsStatusText', 'loadElrsSettings', 'saveElrsSettings',
  'clampElrsOsdPosition', 'testElrsOsd', 'elrsPilotsRequest', 'loadElrsPilots', 'saveElrsPilots', 'addElrsPilot',
  'testElrsPilot', 'elrsPilotKey'].map(extract).join('\n');

function lookup(key, vars = {}) {
  let value = key.split('.').reduce((node, part) => (node ? node[part] : undefined), english);
  if (typeof value !== 'string') return key;
  for (const [k, v] of Object.entries(vars)) value = value.replace(`{${k}}`, v);
  return value;
}

function page(response = {}, ok = true) {
  document.body.innerHTML = html.match(/<form id="elrsForm"[\s\S]*?<\/form>/)[0];
  const fetch = jest.fn(async () => ({ ok, status: ok ? 200 : 409, json: async () => response }));
  const context = { document, window, fetch, URLSearchParams, console, i18n: { t: lookup } };
  vm.createContext(context);
  vm.runInContext(source, context);
  return { context, fetch, el: (id) => document.getElementById(id) };
}

const status = {
  enabled: true, raceControl: true, invert: false, configured: true, active: true, apMode: true,
  switchMessages: 0, switchState: -1, lastCommand: '', foreign: 0, restartPending: false,
  osd: { enabled: true, pilot: 8, layout: 1, row: 11, col: 36, idle: false, clearOnStop: true,
    ackOk: 4, ackFail: 1, sendErrors: 0, laps: 3, lastMs: 10000, best3Ms: 32000 },
};

test('loads the OSD settings and reports delivery counts', async () => {
  const p = page(status);
  await p.context.loadElrsSettings();
  expect(p.el('elrsOsd').checked).toBe(true);
  expect(p.el('elrsOsdPilot').value).toBe('8');
  expect(p.el('elrsOsdLayout').value).toBe('1');
  expect(p.el('elrsOsdRow').value).toBe('11');
  expect(p.el('elrsOsdCol').value).toBe('36');
  expect(p.el('elrsOsdIdle').checked).toBe(false);
  expect(p.el('elrsOsdClearOnStop').checked).toBe(true);
  expect(p.el('elrsOsdTest').disabled).toBe(false);
  expect(p.el('elrsStatus').textContent).toContain('4 delivered, 1 not acknowledged, 0 send errors');
  expect(p.el('elrsStatus').textContent).toContain('last 10.00s, best 3 32.00s');
});

test('a link stopped by a missing callback says it restarts between races', async () => {
  const p = page({ ...status, active: false,
    osd: { ...status.osd, sendErrors: 1, linkStopped: true, linkStoppedAgoMs: 12400, linkRestarts: 2 } });
  await p.context.loadElrsSettings();
  const text = p.el('elrsStatus').textContent;
  expect(text).toContain('Paused 12s ago');
  expect(text).toContain('restarts by itself when no race is running');
  expect(text).not.toContain('could not start');
  expect(text).toContain('restarted 2 times');
});

test('a paused OSD says the radio switch still works', async () => {
  const p = page({ ...status, osd: { ...status.osd, linkStopped: true, linkStoppedAgoMs: 100 } });
  await p.context.loadElrsSettings();
  const text = p.el('elrsStatus').textContent;
  expect(text).toContain("Listening for the radio's backpack");
  expect(text).toContain('Goggle OSD paused');
});

test('shows when ELRS was turned off to keep the hotspot, and when a backpack was last heard', async () => {
  let p = page({ ...status, active: false, suspended: 'hotspot' });
  await p.context.loadElrsSettings();
  expect(p.el('elrsStatus').textContent).toContain('hotspot could not run with the backpack on');
  p = page({ ...status, active: false, suspended: 'crashes' });
  await p.context.loadElrsSettings();
  expect(p.el('elrsStatus').textContent).toContain('restarted unexpectedly');
  p = page({ ...status, lastHeardAgoMs: 4100 });
  await p.context.loadElrsSettings();
  expect(p.el('elrsStatus').textContent).toContain('last heard 4s ago');
  p = page(status);
  await p.context.loadElrsSettings();
  expect(p.el('elrsStatus').textContent).toContain('No backpack heard yet');
});

test('the display test needs an active link with the OSD on', async () => {
  const p = page({ ...status, active: false });
  await p.context.loadElrsSettings();
  expect(p.el('elrsOsdTest').disabled).toBe(true);
});

test('saving sends the OSD fields with the shared phrase', async () => {
  const p = page({ ok: true, restart: true });
  p.el('elrsOsd').checked = true;
  p.el('elrsOsdPilot').value = '3';
  p.el('elrsPhrase').value = 'public-test-vector';
  await p.context.saveElrsSettings({ preventDefault() {} });
  const body = p.fetch.mock.calls[0][1].body;
  expect(body.get('osd')).toBe('1');
  expect(body.get('osdPilot')).toBe('3');
  expect(body.get('osdLayout')).toBe('0');
  expect(body.get('osdRow')).toBe('3');
  expect(body.get('osdCol')).toBe('1');
  expect(body.get('osdIdle')).toBe('1');
  expect(body.get('osdClearOnStop')).toBe('0');
  expect(body.get('phrase')).toBe('public-test-vector');
  expect(p.el('elrsPhrase').value).toBe('');
});

test('positions outside the layout are clamped before saving', async () => {
  const p = page({ ok: true });
  p.el('elrsOsdRow').value = '17';
  p.el('elrsOsdCol').value = '40';
  await p.context.saveElrsSettings({ preventDefault() {} });
  const body = p.fetch.mock.calls[0][1].body;
  expect(body.get('osdRow')).toBe('13');
  expect(body.get('osdCol')).toBe('18');
});

test('a refused display test shows the gate error', async () => {
  const p = page({ error: 'Enable the goggle OSD in hotspot mode first' }, false);
  await p.context.testElrsOsd();
  expect(p.fetch.mock.calls[0][0]).toBe('/api/elrs/osdtest');
  expect(p.el('elrsStatus').textContent).toBe('Enable the goggle OSD in hotspot mode first');
});

const pilots = { enabled: true, direct: false, active: true, c5: true, max: 32, frames: 12, errors: 0,
  pilots: [{ name: '<b>Ann</b>', slot: 2 }, { name: 'Bob', slot: 0 }] };

test('lists pilots as text, with their slot, and never submits the restart form', async () => {
  const p = page(pilots);
  await p.context.loadElrsPilots();
  const list = p.el('elrsPilotList');
  expect(list.querySelector('b')).toBeNull();
  expect(list.textContent).toContain('<b>Ann</b> (slot 2)');
  expect([...list.querySelectorAll('button')].map((b) => b.type)).toEqual(['button', 'button', 'button', 'button']);
  expect(p.el('elrsPilotsOn').checked).toBe(true);
  expect(p.el('elrsPilotStatus').textContent).toContain('12 screens sent');
});

test('adding, removing and testing a pilot post only that change', async () => {
  const p = page(pilots);
  p.el('elrsPilotName').value = 'Cat';
  p.el('elrsPilotPhrase').value = 'public-test-vector';
  await p.context.addElrsPilot();
  expect(p.fetch.mock.calls[0][0]).toBe('/api/elrs/pilots');
  expect(p.fetch.mock.calls[0][1].body.toString()).toBe('name=Cat&phrase=public-test-vector');
  expect(p.el('elrsPilotPhrase').value).toBe('');
  const [test, remove] = p.el('elrsPilotList').querySelectorAll('button');
  p.fetch.mockClear();
  await test.onclick();
  expect(p.fetch.mock.calls[0][0]).toBe('/api/elrs/pilots/test');
  await remove.onclick();
  expect(p.fetch.mock.calls[1][1].body.get('remove')).toBe('<b>Ann</b>');
});

test('Enter in a pilot field adds the pilot instead of restarting the gate', () => {
  const p = page(pilots);
  for (const id of ['elrsPilotName', 'elrsPilotPhrase']) {
    expect(p.el(id).getAttribute('onkeydown')).toBe('elrsPilotKey(event)');
  }
  const event = { key: 'Enter', preventDefault: jest.fn() };
  p.context.elrsPilotKey(event);
  expect(event.preventDefault).toHaveBeenCalled();
  expect(p.fetch.mock.calls[0][0]).toBe('/api/elrs/pilots');
  p.context.elrsPilotKey({ key: 'a', preventDefault() { throw new Error('typing blocked'); } });
});

test('a refused pilot keeps what was typed and shows why', async () => {
  const p = page(pilots);
  const ok = p.fetch.getMockImplementation();
  p.fetch.mockImplementation(async (url, options) => (options.method === 'POST'
    ? { ok: false, status: 400, json: async () => ({ error: 'The pilot list is full' }) } : ok()));
  p.el('elrsPilotName').value = 'Cat';
  p.el('elrsPilotPhrase').value = 'x';
  await p.context.addElrsPilot();
  expect(p.el('elrsPilotName').value).toBe('Cat');
  expect(p.el('elrsPilotStatus').textContent).toBe('The pilot list is full');
});

test('the pilot routes come before the route that would swallow them', () => {
  const cpp = fs.readFileSync(path.join(root, 'lib/ELRSBACKPACK/elrs_backpack.cpp'), 'utf8');
  const routes = cpp.slice(cpp.indexOf('void ElrsBackpack::registerRoutes('));
  expect(routes.indexOf('registerPilotRoutes(server)')).toBeGreaterThan(0);
  expect(routes.indexOf('registerPilotRoutes(server)')).toBeLessThan(routes.indexOf('server.on('));
});

test('every OSD translation key has an English fallback', () => {
  const form = html.match(/<form id="elrsForm"[\s\S]*?<\/form>/)[0];
  const keys = [...form.matchAll(/data-i18n="settings\.elrs\.([^"]+)"/g)].map((m) => m[1]);
  expect(keys).toContain('osd_title');
  for (const key of keys) expect(typeof english.settings.elrs[key]).toBe('string');
});
