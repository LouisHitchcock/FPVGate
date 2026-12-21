const fs = require('fs');
const path = require('path');
const vm = require('vm');

const script = fs.readFileSync(path.join(__dirname, '../data/script.js'), 'utf8');
const source = script.slice(script.indexOf('let sdSetupPoll'), script.indexOf('function startOtaUpdate()'));

function page(fetch, xhr = {}) {
  const elements = {
    sdSetupSection: { hidden: true },
    sdSetupButton: { disabled: true },
    sdSetupStatus: {},
    sdSetupProgress: { removeAttribute: jest.fn() },
    otaStartBtn: { disabled: false },
    c5FwStartBtn: { disabled: false },
  };
  const context = vm.createContext({
    fetch,
    XMLHttpRequest: function () { return xhr; },
    document: { getElementById: id => elements[id] },
    i18n: { t: (key, values) => values ? [key, values.percent, values.error].join(' ') : key },
    clearTimeout: jest.fn(),
    setTimeout: jest.fn(),
  });
  vm.runInContext(source, context);
  return { ...elements, ...context };
}

const response = data => ({ ok: true, json: async () => data });

test('opening Settings resumes progress for a setup already running on the gate', async () => {
  const fetch = jest.fn()
    .mockResolvedValueOnce(response({ supported: true, mounted: true, state: 'installing', progress: 72 }))
    .mockResolvedValueOnce(response({ supported: true, mounted: true, state: 'complete', progress: 100 }));
  const ui = page(fetch);
  await ui.loadSdSetupStatus();
  expect(ui.sdSetupButton.disabled).toBe(true);
  expect(ui.sdSetupProgress.value).toBe(72);
  expect(ui.setTimeout).toHaveBeenCalledWith(ui.loadSdSetupStatus, 1500);
  await ui.loadSdSetupStatus();
  expect(ui.sdSetupButton.disabled).toBe(false);
  expect(ui.sdSetupStatus.textContent).toContain('complete');
});

test('setup downloads from the flashing API and streams the archive to the gate', async () => {
  const archive = { size: 28259018 };
  const fetch = jest.fn().mockResolvedValue({ ok: true, blob: async () => archive });
  const xhr = {
    open: jest.fn(), setRequestHeader: jest.fn(), upload: {}, status: 409,
    response: { error: 'Stop the race first.' },
    send: jest.fn(() => xhr.onload()),
  };
  const ui = page(fetch, xhr);
  await ui.startSdSetup();
  expect(fetch).toHaveBeenCalledWith('https://api.fpvgate.xyz/v1/sd-card/v1.8.3/SD_Card.zip');
  expect(xhr.open).toHaveBeenCalledWith('POST', '/api/storage/sd-setup');
  expect(xhr.setRequestHeader).toHaveBeenCalledWith('Content-Type', 'application/octet-stream');
  expect(xhr.send).toHaveBeenCalledWith(archive);
  expect(ui.sdSetupStatus.textContent).toContain('Stop the race first.');
  expect(ui.sdSetupButton.disabled).toBe(false);
});

test('a partial archive is rejected before touching the gate', async () => {
  const fetch = jest.fn().mockResolvedValue({ ok: true, blob: async () => ({ size: 15 }) });
  const open = jest.fn();
  const ui = page(fetch, { open });
  await ui.startSdSetup();
  expect(open).not.toHaveBeenCalled();
  expect(ui.sdSetupStatus.textContent).toContain('settings.sd_setup.bad_archive');
});
