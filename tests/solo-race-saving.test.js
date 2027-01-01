/**
 * RX5808 races are held and saved by the browser. These run the real start,
 * stop, save and clear code from script.js against a pretend gate.
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const source = fs.readFileSync(path.join(__dirname, '../data/script.js'), 'utf8');

function extract(name) {
  const head = source.indexOf(`function ${name}(`);
  if (head < 0) throw new Error(name);
  let params = 0, end;
  for (let i = source.indexOf('(', head); i < source.length; i++) {
    if (source[i] === '(') params++;
    if (source[i] === ')' && --params === 0) { end = i; break; }
  }
  let depth = 0;
  for (let i = source.indexOf('{', end); i < source.length; i++) {
    if (source[i] === '{') depth++;
    if (source[i] === '}' && --depth === 0)
      return source.slice(source.slice(head - 6, head) === 'async ' ? head - 6 : head, i + 1);
  }
  throw new Error(`unbalanced ${name}`);
}

const FUNCTIONS = ['announceRaceStoppedOnce', 'handleRaceStateEvent', 'resetLapDisplay', 'hasRaceLaps', 'startRaceTimer',
  'stopRaceTimer', 'takePlaybackEcho', 'fetchJsonWithin', 'beginFreshLaps', 'syncSoloRace', 'catchUpSoloRace',
  'showSoloRaceStopped', 'readUnsavedRaces', 'writeUnsavedRaces', 'showUnsavedRaces', 'keepUnsavedRace', 'dropUnsavedRace',
  'postRace', 'retryRaceSave', 'retryUnsavedRaces', 'updateRaceButtons', 'lastLapsTotal', 'addLap', 'startTimer', 'startRace',
  'cancelHeatLimit', 'armHeatLimit', 'stopRace', 'requestStop', 'clearLaps', 'saveCurrentRace'];

// The gate as webserver.cpp behaves for an RX5808: laps outlive the stop, and
// the first save of a race key is the one that stays.
function makeGate() {
  const gate = { online: true, saveWorks: true, key: 0, running: false, laps: [], savedTimestamp: 0, history: new Map(), calls: [] };
  gate.start = () => { gate.key = gate.key ? gate.key + 1 : 100; gate.running = true; gate.laps = []; gate.savedTimestamp = 0; };
  gate.answer = (url, options = {}) => {
    gate.calls.push(url);
    if (!gate.online) throw new Error('offline');
    if (url.startsWith('/timer/start')) { gate.start(); return { status: 'OK' }; }
    if (url === '/timer/stop') { gate.running = false; return { status: 'OK' }; }
    if (url === '/timer/clearLaps') { gate.key++; gate.laps = []; gate.savedTimestamp = 0; return { status: 'OK' }; }
    if (url === '/timer/race') {
      return { gate: 'g1', key: gate.key, running: gate.running, elapsedMs: 0, lapElapsedMs: 0,
        total: gate.laps.length, laps: gate.laps.slice(), savedTimestamp: gate.savedTimestamp };
    }
    if (url === '/races/save') {
      if (!gate.saveWorks) return { status: 'ERROR' };
      const race = JSON.parse(options.body);
      if (race.raceKey && race.raceKey === gate.key) {
        if (gate.savedTimestamp) return { status: 'OK', timestamp: gate.savedTimestamp, duplicate: true };
        gate.savedTimestamp = race.timestamp;
      }
      gate.history.set(race.timestamp, race);
      return { status: 'OK', timestamp: race.timestamp };
    }
    return { status: 'OK' };
  };
  return gate;
}

function makePage(gate, { storage = new Map(), maxLaps = 0, heat30s = 0, grace = 0 } = {}) {
  const spoken = [], alerts = [], notices = {}, timers = [];
  const element = (extra) => ({ style: {}, classList: { add() {}, remove() {} }, disabled: false, value: '', options: [{ value: 'none' }], selectedIndex: 0, ...extra });
  const ctx = {
    console: { log() {}, warn() {}, error() {} }, window: {}, navigator: {}, AbortController, JSON, URLSearchParams,
    Date: class extends Date { static now() { return ctx.now; } }, now: 1_800_000_000_000,
    document: { getElementById: (id) => id === 'analysisContent' || /^stat/.test(id) ? element() : null, querySelectorAll: () => [] },
    localStorage: { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v), removeItem: (k) => storage.delete(k) },
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimeout: (id) => { if (timers[id - 1]) timers[id - 1].fn = null; },
    setInterval: () => 1, clearInterval() {},
    startRaceButton: element(), stopRaceButton: element({ disabled: true }), addLapButton: element(), timer: element(), lapTable: { rows: [] },
    announcerSelect: element(), bandSelect: element({ options: [{ value: 'R' }] }), channelSelect: element({ options: [{ value: '1' }] }),
    pilotNameInput: { value: 'Ann' }, minLapInput: { value: '5' }, raceNotesInput: { value: '' }, frequency: 5658,
    lapNo: -1, lapTimes: [], maxLaps, maxHeatTime30s: heat30s, finishGraceS: grace, heatGraceActive: false, heatTimeoutId: null, raceHeatMs: 0, raceGraceMs: 0,
    raceRunning: false, raceSyncMode: 0, raceCountdownMode: 1, practiceMode: true, remotePilots: {}, trackLapLength: 0,
    currentTrackId: 0, currentTrackName: '', timerInterval: null, currentLapStartMs: 0, currentRaceSessionTimestamp: null, pendingRaceSavePromise: null,
    raceStopAnnouncementQueued: false, openRaceNotesOnRaceEnd: false, c5CompletionPromise: null, c5GateManaged: false, c5Race: { active: false, laps: {} }, c5RaceLabel: {},
    beepAudioContext: null, audioEnabled: false, audioAnnouncer: null, lapFormat: 'laptime', lastLapsAt: 0,
    playbackEcho: false, soloRace: { gate: '', key: 0 }, stopRequest: null, unsavedRaceTimestamp: 0, unsavedRaceKept: true, lapSession: {},
    soloLapsFetchedAt: 0, soloRaceReady: true, UNSAVED_RACES_KEY: 'unsaved', retryingRaces: false,
    i18n: { t: (k) => k }, queueSpeak: (t) => spoken.push(t.replace(/<\/?p>/g, '')), alert: (m) => alerts.push(m), confirm: jest.fn(() => false),
    setRaceNotice: (id, text) => { notices[id] = text; }, announcerExtras: () => ({}),
    c5ReceiverSelected: () => false, c5MultiMode: () => false, c5RacePilotsNow: () => [], c5HasRaceLaps: () => false, c5RaceReset() {},
    updateLapCounter() {}, updateRaceNotesIndicator() {}, renderUnifiedRaceView() {}, updateAnalysisSectionVisibility() {}, clearRaceLeader() {},
    updateRaceLeader() {}, resetCurrentLapTimer() {}, stopDistancePolling() {}, startDistancePolling() {}, beep() {}, openRaceNotesModal() {},
    loadRaceHistory: jest.fn(), spoken, alerts, notices, storage,
    fetch: async (url, options) => { const body = gate.answer(url, options); return { ok: true, status: 200, json: async () => body }; },
  };
  vm.createContext(ctx);
  vm.runInContext(FUNCTIONS.map(extract).join('\n'), ctx);
  // Lap passes reach the gate first, then every page.
  ctx.lap = (ms) => { gate.laps.push(ms); ctx.addLap((ms / 1000).toFixed(2)); };
  ctx.runTimers = async (ms) => { for (const t of timers.slice()) if (t.fn && t.ms === ms) { const fn = t.fn; t.fn = null; await fn(); } };
  return ctx;
}

const settle = async () => { for (let i = 0; i < 60; i++) await Promise.resolve(); };
const only = (gate) => { expect(gate.history.size).toBe(1); return [...gate.history.values()][0]; };

test('the next race starts with an empty lap table and both races are saved', async () => {
  const gate = makeGate(), page = makePage(gate);
  await page.startRace(); page.handleRaceStateEvent('started'); await settle();
  [1000, 10000, 11000].forEach(page.lap);
  await page.stopRace();
  page.now += 60000;
  await page.startRace(); page.handleRaceStateEvent('started'); await settle();
  expect(page.lapTimes).toEqual([]);
  [2000, 12000].forEach(page.lap);
  await page.stopRace();
  expect([...gate.history.values()].map((r) => r.lapTimes)).toEqual([[1000, 10000, 11000], [2000, 12000]]);
});

test('max laps counts only the current race', async () => {
  const gate = makeGate(), page = makePage(gate, { maxLaps: 3 });
  page.practiceMode = false;
  page.lapTimes = [1, 10, 11]; page.lapNo = 2; page.currentRaceSessionTimestamp = 5;
  gate.start(); page.handleRaceStateEvent('started'); await settle();
  page.lap(2000);
  await page.runTimers(500);
  expect(gate.running).toBe(true);
});

test('notes typed before the first race stay with it; the next race starts without them', async () => {
  const gate = makeGate(), page = makePage(gate);
  page.raceNotesInput.value = 'new props';
  await page.startRace();
  page.lap(1000); page.lap(9000);
  await page.stopRace();
  expect(only(gate).notes).toBe('new props');
  await page.startRace();
  expect(page.raceNotesInput.value).toBe('');
});

test('a Stop the gate never got leaves the race running and Stop usable', async () => {
  const gate = makeGate(), page = makePage(gate);
  await page.startRace();
  page.lap(1000); page.lap(10000);
  gate.online = false;
  await page.stopRace();
  expect(page.raceRunning).toBe(true);
  expect(page.stopRaceButton.disabled).toBe(false);
  expect(page.startRaceButton.disabled).toBe(true);
  expect(page.notices.raceStopFailedBanner).toBe('race.stop_failed');
  expect(page.spoken).not.toContain('settings.tts.race_stopped');
  expect(page.storage.size).toBe(0);
  gate.online = true;
  await page.stopRace();
  expect(gate.running).toBe(false);
  expect(page.notices.raceStopFailedBanner).toBe('');
  expect(only(gate).lapTimes).toEqual([1000, 10000]);
});

test('an automatic stop keeps trying until the gate answers', async () => {
  const gate = makeGate(), page = makePage(gate, { maxLaps: 1 });
  page.practiceMode = false;
  gate.start(); page.handleRaceStateEvent('started'); await settle();
  page.lap(1000);
  gate.online = false;
  page.lap(10000);
  await page.runTimers(500); await settle();
  expect(gate.running).toBe(true);
  gate.online = true;
  await page.runTimers(2000); await settle();
  expect(gate.running).toBe(false);
  expect(page.spoken.filter((t) => t === 'settings.tts.race_complete')).toHaveLength(1);
  expect(only(gate).lapTimes).toEqual([1000, 10000]);
});

test('a lost reply to a Stop that worked still finishes and saves the race', async () => {
  const gate = makeGate(), page = makePage(gate);
  await page.startRace();
  page.lap(1000); page.lap(10000);
  const fetch = page.fetch;
  page.fetch = async (url, options) => {
    const reply = await fetch(url, options);
    if (url !== '/timer/stop') return reply;
    page.handleRaceStateEvent('stopped');
    throw new Error('connection lost');
  };
  await page.stopRace();
  expect(page.raceRunning).toBe(false);
  expect(only(gate).lapTimes).toEqual([1000, 10000]);
});

test('a refused save is shown, kept through a reload and saved once under the same time', async () => {
  const gate = makeGate(), page = makePage(gate);
  await page.startRace();
  page.lap(1000); page.lap(10000);
  gate.saveWorks = false;
  await page.stopRace();
  expect(page.notices.raceSaveFailedBanner).toBe('race.save_failed');
  expect(gate.history.size).toBe(0);
  const first = page.unsavedRaceTimestamp;
  page.now += 90000;
  await page.retryRaceSave();
  expect(page.readUnsavedRaces()).toHaveLength(1);
  expect(page.unsavedRaceTimestamp).toBe(first);

  gate.saveWorks = true;
  const reloaded = makePage(gate, { storage: page.storage });
  await reloaded.catchUpSoloRace();
  expect(only(gate).timestamp).toBe(gate.savedTimestamp);
  expect(only(gate).lapTimes).toEqual([1000, 10000]);
  expect(reloaded.readUnsavedRaces()).toEqual([]);
  expect(reloaded.notices.raceSaveFailedBanner).toBe('');
});

test('Clear Laps after a refused save keeps the race for later', async () => {
  const gate = makeGate(), page = makePage(gate);
  await page.startRace();
  page.lap(1000); page.lap(10000);
  gate.saveWorks = false;
  await page.stopRace();
  expect(await page.clearLaps()).toBe(true);
  expect(page.lapTimes).toEqual([]);
  expect(page.confirm).not.toHaveBeenCalled();
  gate.saveWorks = true;
  await page.retryRaceSave();
  expect(only(gate).lapTimes).toEqual([1000, 10000]);
});

test('laps that could be kept nowhere are not cleared or raced over without asking', async () => {
  const gate = makeGate(), page = makePage(gate);
  await page.startRace();
  page.lap(1000); page.lap(10000);
  gate.saveWorks = false;
  page.localStorage.setItem = () => { throw new Error('storage full'); };
  await page.stopRace();
  expect(page.notices.raceSaveFailedBanner).toBe('race.save_failed_not_kept');
  expect(await page.clearLaps()).toBe(false);
  await page.startRace();
  expect(page.confirm).toHaveBeenCalledTimes(2);
  expect(gate.running).toBe(false);
  expect(page.lapTimes).toHaveLength(2);
});

test('an unsaved race is not sent to a different gate', async () => {
  const gate = makeGate(), page = makePage(gate);
  page.keepUnsavedRace({ timestamp: 7, gate: 'another', lapTimes: [1] });
  await page.catchUpSoloRace();
  expect(gate.history.size).toBe(0);
  expect(page.readUnsavedRaces()).toHaveLength(1);
});

test('a race stopped from ELRS is saved once, however many pages are open', async () => {
  const gate = makeGate(), pages = [makePage(gate), makePage(gate)];
  pages[1].now += 2000;
  gate.start(); pages.forEach((p) => p.handleRaceStateEvent('started')); await settle();
  gate.laps.push(1000, 10000);
  pages.forEach((p) => { p.addLap('1.00'); p.addLap('10.00'); });
  gate.running = false;
  pages.forEach((p) => p.handleRaceStateEvent('stopped'));
  for (const p of pages) await p.runTimers(1500);
  await settle();
  expect(only(gate).lapTimes).toEqual([1000, 10000]);
  expect(pages.map((p) => p.currentRaceSessionTimestamp)).toEqual([gate.savedTimestamp, gate.savedTimestamp]);
});

test('a page that slept through the race fetches the laps it missed and saves them', async () => {
  const gate = makeGate(), page = makePage(gate);
  gate.start(); page.handleRaceStateEvent('started'); await settle();
  page.lap(1234);
  gate.laps.push(10001, 11002);   // asleep
  gate.running = false;
  await page.catchUpSoloRace();
  expect(page.raceRunning).toBe(false);
  expect(only(gate).lapTimes).toEqual([1234, 10001, 11002]);
});

test('opening a page during a race joins it without disturbing the gate', async () => {
  const gate = makeGate(), page = makePage(gate);
  gate.start(); gate.laps.push(1000, 10000);
  await page.catchUpSoloRace();
  expect(page.raceRunning).toBe(true);
  expect(page.lapNo).toBe(1);
  expect(page.stopRaceButton.disabled).toBe(false);
  expect(gate.calls).toEqual(['/timer/race']);
});

test('a slave page leaves saving to the master', async () => {
  const gate = makeGate(), page = makePage(gate);
  page.raceSyncMode = 2;
  gate.start(); page.handleRaceStateEvent('started'); await settle();
  page.lap(1000); page.lap(10000);
  gate.running = false;
  page.handleRaceStateEvent('stopped');
  await page.runTimers(1500); await settle();
  expect(gate.history.size).toBe(0);
});

test('a replayed race does not reach the race on the page', () => {
  const page = makePage(makeGate());
  page.playbackEcho = true;
  expect(page.takePlaybackEcho()).toBe(true);
  expect(page.takePlaybackEcho()).toBe(false);
});

test('clearing on the gate mid-race keeps Stop usable', async () => {
  const gate = makeGate(), page = makePage(gate);
  await page.startRace();
  page.lap(1000);
  page.handleRaceStateEvent('cleared');
  expect(page.raceRunning).toBe(true);
  expect(page.stopRaceButton.disabled).toBe(false);
  expect(page.lapTimes).toEqual([]);
  expect(await page.clearLaps()).toBe(false);
  expect(gate.calls).not.toContain('/timer/clearLaps');
});

test('the heat limit runs from the start of the race, also for a page that joins late', () => {
  const page = makePage(makeGate(), { heat30s: 2, grace: 30 });
  const waits = [];
  page.practiceMode = false;
  page.setTimeout = (fn, ms) => { waits.push(ms); return 1; };
  page.armHeatLimit(45000);
  expect(waits).toEqual([15000]);
});

test('the race clock follows real time, not timer ticks', () => {
  const page = makePage(makeGate());
  let tick;
  page.setInterval = (fn) => { tick = fn; return 1; };
  page.updateCurrentLapTimer = () => {};
  page.startRaceTimer();
  page.now += 65430;   // the browser slept and ticks once
  tick();
  expect(page.timer.innerHTML).toMatch(/^01:05:43/);
});
