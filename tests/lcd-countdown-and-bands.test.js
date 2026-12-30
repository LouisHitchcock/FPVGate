/** @jest-environment node */
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const root = path.resolve(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'data/script.js'), 'utf8').replace(/\r\n/g, '\n');

function extract(name) {
  const start = source.search(new RegExp(`^(async )?function ${name}\\(`, 'm'));
  return source.slice(start, source.indexOf('\n}\n', start) + 2);
}

function page(mode) {
  const element = () => ({ style: {}, textContent: '', disabled: false,
    classList: { set: new Set(), add(c) { this.set.add(c); }, remove(c) { this.set.delete(c); } } });
  const elements = { raceCountdownOverlay: element(), raceCountdownNumber: element() };
  const p = {
    console: { log() {}, warn() {}, error() {} }, Promise, Date, Math, setTimeout, clearTimeout, setInterval, clearInterval,
    window: {}, document: { getElementById: (id) => elements[id] || null }, navigator: {},
    i18n: { t: (k) => k }, audioAnnouncer: null, audioEnabled: false, beepAudioContext: null,
    c5CompletionPromise: null, c5GateManaged: true, raceSyncMode: 0, raceCountdownMode: mode, raceRunning: false,
    c5ReceiverSelected: () => true, c5RacePilotsNow: () => [{}], C5UI: { saveState: () => 'saved' },
    c5RaceResync: async () => ({ busy: false, running: false }), c5RaceReset() {}, c5MultiMode: () => true,
    renderUnifiedRaceView() {}, updateLapCounter() {}, updateRaceButtons: jest.fn(), queueSpeak() {}, beep: jest.fn(),
    startRaceButton: element(), stopRaceButton: element(), addLapButton: element(),
    startTimer: jest.fn(async () => {}), startDistancePolling() {}, armHeatLimit() {}, fetch: jest.fn(async () => ({})),
    alert: jest.fn(), elements,
  };
  vm.createContext(p);
  vm.runInContext(`var raceCountdownCancel = null;\n${extract('startRace')}\n${extract('handleRaceStateEvent')}`, p);
  return p;
}

describe('a countdown started on this page and cancelled on the touchscreen', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  test.each([[1, 'visible 10 second'], [0, 'less than 5']])('mode %i (%s) never starts the race', async (mode) => {
    const p = page(mode);
    const starting = p.startRace();
    await jest.advanceTimersByTimeAsync(700);
    expect(p.startRaceButton.disabled).toBe(true);
    if (mode) expect(p.elements.raceCountdownOverlay.style.display).toBe('flex');
    p.handleRaceStateEvent('cancelled');
    await starting;   // returns at once, without waiting out the countdown
    await jest.advanceTimersByTimeAsync(20000);
    expect(p.startTimer).not.toHaveBeenCalled();
    expect(p.beep).not.toHaveBeenCalled();
    expect(p.startRaceButton.disabled).toBe(false);
    if (mode) expect(p.elements.raceCountdownOverlay.style.display).toBe('none');

    // The next race is unaffected.
    const next = p.startRace();
    await jest.advanceTimersByTimeAsync(20000);
    await next;
    expect(p.startTimer).toHaveBeenCalledTimes(1);
  });

  test('a cancel after GO is ignored', async () => {
    const p = page(1);
    const race = p.startRace();
    await jest.advanceTimersByTimeAsync(20000);
    await race;
    p.handleRaceStateEvent('cancelled');
    expect(p.startTimer).toHaveBeenCalledTimes(1);
    expect(p.alert).not.toHaveBeenCalled();
  });
});

test('touchscreen band stepping passes native assertions', () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'fpvgate-lcd-bands-'));
  const executable = path.join(temp, process.platform === 'win32' ? 'test.exe' : 'test');
  const compiler = process.env.CXX || (process.platform === 'win32' && fs.existsSync('C:/Strawberry/c/bin/g++.exe')
    ? 'C:/Strawberry/c/bin/g++.exe' : 'g++');
  try {
    // Use the firmware's own frequency table and C5 limits.
    const table = fs.readFileSync(path.join(root, 'lib/CONFIG/config.cpp'), 'utf8').match(/const uint16_t freqLookup\[\]\[8\] = \{[\s\S]*?\n\};/)[0];
    const limits = fs.readFileSync(path.join(root, 'lib/CONFIG/config.h'), 'utf8').match(/#define C5_M(IN|AX)_MHZ \d+/g).join('\n');
    fs.writeFileSync(path.join(temp, 'freq_table.inc'), table);
    fs.writeFileSync(path.join(temp, 'config.h'),
      `#pragma once\n#include <cstdint>\n${limits}\nstruct Config { static uint16_t getFrequencyForBandChannel(uint8_t, uint8_t); };\n`);
    execFileSync(compiler, ['-std=c++11', '-Wall', '-Wextra', '-Werror', `-I${temp}`, '-Ilib/LCD_UI',
      'tests/native/lcd_bands_test.cpp', '-o', executable], { cwd: root });
    expect(execFileSync(executable, { encoding: 'utf8' })).toContain('LCD band tests passed');
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
}, 30000);
