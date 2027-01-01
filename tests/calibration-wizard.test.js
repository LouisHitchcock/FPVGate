/** The RX5808 calibration wizard, from data/script.js, and the RSSI Debug page. */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const source = fs.readFileSync(path.join(__dirname, '../data/script.js'), 'utf8');

function extract(name) {
  const at = source.indexOf(`function ${name}(`);
  if (at < 0) throw new Error(name);
  let params = 0, end, depth = 0;
  for (let i = source.indexOf('(', at); ; i++) {
    if (source[i] === '(') params++;
    if (source[i] === ')' && --params === 0) { end = i; break; }
  }
  for (let i = source.indexOf('{', end); i < source.length; i++) {
    if (source[i] === '{') depth++;
    if (source[i] === '}' && --depth === 0) return source.slice(source.slice(at - 6, at) === 'async ' ? at - 6 : at, i + 1);
  }
  throw new Error(`unbalanced ${name}`);
}

const thresholds = new Function(`${extract('calibrationThresholds')}; return calibrationThresholds;`)();

test('normal signals keep the documented 60% and 30% points', () => {
  expect(thresholds(60, 160)).toEqual({ enter: 120, exit: 90, weak: false });
});

test('Enter is always above Exit, and undetectable passes are flagged', () => {
  for (let noise = 0; noise <= 250; noise += 5) {
    for (let peak = noise + 1; peak <= 255; peak += 3) {
      const t = thresholds(noise, peak);
      expect(t.exit).toBeGreaterThanOrEqual(50);
      expect(t.enter).toBeGreaterThanOrEqual(t.exit + 5);
      expect(t.enter).toBeLessThanOrEqual(255);
      expect(t.weak).toBe(t.enter >= peak);
    }
  }
  expect(thresholds(30, 52)).toEqual({ enter: 55, exit: 50, weak: true });
});

function page(fetch) {
  const elements = {}, timers = [];
  const ctx = {
    console: { log() {}, warn() {}, error() {} }, fetch, alerts: [],
    document: { getElementById: (id) => (elements[id] ||= { style: {}, textContent: '' }) },
    setTimeout: (fn) => timers.push(fn), i18n: { t: (k, v) => k + (v ? JSON.stringify(v) : '') },
    wizardState: { phase: 'idle' }, autoDetectAndShow: jest.fn(),
  };
  ctx.alert = (m) => ctx.alerts.push(m);
  vm.createContext(ctx);
  vm.runInContext(['startCalibrationWizard', 'fetchCalibrationCount', 'runAmbientCountdown', 'wizardRecordingLoop',
    'stopCalibrationWizard', 'cancelCalibrationWizard', 'closeCalibrationWizard', 'setWizardThresholds', 'calibrationThresholds']
    .map(extract).join('\n'), ctx);
  ctx.elements = elements;
  ctx.tick = async () => { for (const fn of timers.splice(0)) await fn(); await settle(); };
  return ctx;
}
const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
const reply = (body, ok = true, status = 200) => ({ ok, status, json: async () => body });

async function recording(gate) {
  const p = page(async (url, options) => gate(url, options));
  p.startCalibrationWizard();
  await settle();
  for (let i = 0; i < 6; i++) await p.tick();
  return p;
}

test('the minimum lap is not taken from passes flown far apart', () => {
  const p = page();
  const passes = (gap) => [0, 1, 2].map((i) => ({ rssi: 150, timeMs: i * gap }));
  p.wizardState = { noiseCeiling: 50 };
  p.setWizardThresholds(passes(28000));
  expect(p.wizardState.calculatedMinLap).toBe(5000);
  p.setWizardThresholds(passes(4000));
  expect(p.wizardState.calculatedMinLap).toBe(2800);
});

test('a refused start explains why and closes the wizard', async () => {
  const p = page(async () => reply({ error: 'Stop the race before calibrating' }, false, 409));
  p.startCalibrationWizard();
  await settle();
  expect(p.alerts[0]).toContain('Stop the race before calibrating');
  expect(p.elements.calibrationWizardModal.style.display).toBe('none');
});

test('the counter survives a lost poll and asks only for the count', async () => {
  let count = 100, online = true;
  const urls = [];
  const p = await recording((url) => {
    urls.push(url);
    if (!online) throw new Error('offline');
    return reply({ count: (count += 50), max: 5000, data: [] });
  });
  expect(p.wizardState.phase).toBe('recording');
  online = false; await p.tick();
  online = true; await p.tick();
  expect(p.elements.wizardSampleCount.textContent).toMatch(/"n":(1\d\d|[5-9]\d)/);
  expect(urls).not.toContain('/calibration/data');
});

test('a full recording stops by itself', async () => {
  const p = await recording((url) => reply({ count: 5000, max: 5000, data: Array(60).fill({ rssi: 60, time: 1 }) }));
  await settle();
  expect(p.autoDetectAndShow).toHaveBeenCalledTimes(1);
});

test('cancelling during the countdown ends it', async () => {
  const urls = [];
  const p = page(async (url) => { urls.push(url); return reply({ count: 1, max: 5000, data: [] }); });
  p.startCalibrationWizard();
  await settle();
  await p.tick();
  p.cancelCalibrationWizard();
  await settle();
  for (let i = 0; i < 10; i++) await p.tick();
  expect(p.wizardState.phase).toBe('idle');
  expect(urls).toEqual(['/calibration/start', '/calibration/stop']);
});

test('a failed Stop Recording can be tried again', async () => {
  let online = true;
  const p = await recording((url) => {
    if (!online) throw new Error('offline');
    return reply({ count: 300, max: 5000, data: Array(300).fill({ rssi: 60, time: 1 }) });
  });
  online = false;
  p.stopCalibrationWizard(); await settle();
  expect(p.wizardState.phase).toBe('recording');
  online = true;
  p.stopCalibrationWizard(); await settle();
  expect(p.autoDetectAndShow).toHaveBeenCalledTimes(1);
});

test('the gate refuses to start during a race and ignores a late stop', () => {
  const cpp = fs.readFileSync(path.join(__dirname, '../lib/LAPTIMER/laptimer.cpp'), 'utf8');
  expect(cpp).toMatch(/bool LapTimer::startCalibrationWizard\(\) \{\s+if \(isRaceRunning\(\)\) return false;/);
  expect(cpp).toMatch(/void LapTimer::stopCalibrationWizard\(\) \{[^}]*?if \(state != CALIBRATION_WIZARD\) return;/);
});

test.each([
  ['RX5808', { receiverRadio: 0, enterRssi: 87, exitRssi: 71 }, 87],
  ['C5', { receiverRadio: 2, c5Pilots: [{ id: 0, frequency: 5658, enterRssi: 90, exitRssi: 80, race: 1 }] }, 90],
])('RSSI Debug shows %s thresholds and connects', async (_, config, enter) => {
  const elements = {}, stream = {}, onWindow = {}, warnings = [];
  const element = () => {
    const classes = new Set();
    return { textContent: '', innerHTML: '', style: { setProperty() {} }, dataset: {}, children: [], classes,
      classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), toggle() {} },
      addEventListener() {}, appendChild() {}, removeAttribute() {}, querySelector: () => element() };
  };
  class EventSource { addEventListener(name, fn) { stream[name] = fn; } }
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../data/rssi-debug.js'), 'utf8'), {
    window: { EventSource, addEventListener: (name, fn) => (onWindow[name] ||= []).push(fn) }, EventSource,
    document: { getElementById: (id) => (elements[id] ||= element()), createElement: element, body: element() },
    TimeSeries: class { append() {} clear() {} },
    SmoothieChart: class { constructor() { this.options = {}; this.seriesSet = []; } streamTo() {} addTimeSeries() {} removeTimeSeries() {} },
    i18n: { t: (k) => k, ready: Promise.resolve() }, console: { warn: (...a) => warnings.push(a.map(String).join(' ')) },
    setInterval() {}, fetch: async () => reply(config),
  });
  onWindow.load.forEach((fn) => fn());
  await new Promise((resolve) => setTimeout(resolve, 20));
  stream.open();
  expect(elements.enterValue.textContent).toBe(enter);
  expect(warnings).toEqual([]);
});
