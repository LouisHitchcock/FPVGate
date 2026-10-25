const fs = require('fs');
const path = require('path');
const vm = require('vm');
const root = path.join(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'data/elrs-osd.js'), 'utf8');
const html = fs.readFileSync(path.join(root, 'data/index.html'), 'utf8');
const english = JSON.parse(fs.readFileSync(path.join(root, 'data/locales/en.json'), 'utf8'));

function page(response = {}, ok = true) {
  document.body.innerHTML = html.match(/<form id="elrs-osd"[\s\S]*?<\/form>/)[0];
  const fetch = jest.fn(async () => ({ ok, status: ok ? 200 : 409, json: async () => response }));
  const context = { document, window, fetch, URLSearchParams, console };
  vm.createContext(context); vm.runInContext(source, context);
  return { context, fetch, el: id => document.getElementById(`elrs-${id}`) };
}

test('loads settings without exposing a phrase and enables controls', async () => {
  const p = page({ enabled: true, configured: true, row: 4, col: 2, layout: 1, pilot: 8,
    idle: true, clearOnStop: false, active: true, apMode: true, ackOk: 4, ackFail: 1,
    sendErrors: 0, laps: 3, lastMs: 10000, best3Ms: 32000 });
  await p.context.loadElrsOsd();
  expect(p.el('phrase').value).toBe('');
  expect(p.el('pilot').value).toBe('8');
  expect(p.el('row').max).toBe('11');
  expect(p.el('col').max).toBe('36');
  expect(p.el('save').disabled).toBe(false);
  expect(p.el('test').disabled).toBe(false);
  expect(p.el('status').textContent).toContain('4 / 1 / 0');
});
test('blank binding input is omitted, not sent as an accidental erase', async () => {
  const p = page({ ok: true, restart: true });
  await p.context.saveElrsOsd({ preventDefault() {} });
  expect(p.fetch).toHaveBeenCalledTimes(1);
  const body = p.fetch.mock.calls[0][1].body;
  expect(body.has('phrase')).toBe(false);
  expect(body.get('pilot')).toBe('1');
  expect(p.el('save').disabled).toBe(true);
});
test('binding replacement is write-only and cleared from the form after saving', async () => {
  const p = page({ ok: true });
  p.el('phrase').value = 'public-test-vector';
  await p.context.saveElrsOsd({ preventDefault() {} });
  expect(p.fetch.mock.calls[0][1].body.get('phrase')).toBe('public-test-vector');
  expect(p.el('phrase').value).toBe('');
});
test('API errors are displayed and allow retry', async () => {
  const p = page({ error: 'Stop the race first' }, false);
  await p.context.saveElrsOsd({ preventDefault() {} });
  expect(p.el('status').textContent).toBe('Stop the race first');
  expect(p.el('save').disabled).toBe(false);
});
test('invalid layout position never reaches the API', async () => {
  const p = page();
  p.el('row').value = '17';
  await p.context.saveElrsOsd({ preventDefault() {} });
  expect(p.fetch).not.toHaveBeenCalled();
});
test('status refresh preserves unsaved edits', async () => {
  const p = page({ row: 3, col: 1, layout: 0, pilot: 1 });
  p.el('row').value = '7'; p.el('phrase').value = 'unsaved';
  await p.context.loadElrsOsd(false);
  expect(p.el('row').value).toBe('7');
  expect(p.el('phrase').value).toBe('unsaved');
});
test('display test is queued, not labelled proven', async () => {
  const p = page({ queued: true });
  await p.context.testElrsOsd();
  expect(p.fetch.mock.calls[0][0]).toBe('/api/elrsosd/test');
  expect(p.el('status').textContent).toContain('does not confirm rendering');
});
test('all new translation keys have an English fallback', () => {
  const keys = [...html.matchAll(/data-i18n="settings\.osd\.(elrs_[^"]+)"/g)].map(m => m[1]);
  for (const key of keys) expect(typeof english.settings.osd[key]).toBe('string');
});
