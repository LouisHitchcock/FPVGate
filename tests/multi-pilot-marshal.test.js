const fs = require('fs');
const path = require('path');
const { decodeRaceTrace, nearestTraceSample } = require('../data/race-trace');

function trace(times) {
  const buffer = new ArrayBuffer(12 + times.length * 12);
  const bytes = new Uint8Array(buffer), view = new DataView(buffer);
  bytes.set([70, 71, 82, 72, 2, 20, 0]);
  view.setUint32(7, times.length, true);
  times.forEach((t, i) => {
    view.setUint32(12 + i * 12, t, true);
    bytes.set(Array.from({length: 8}, (_, s) => s * 25 + i), 16 + i * 12);
  });
  return buffer;
}

test('eight independent traces retain timestamps across a dropped frame', () => {
  const result = decodeRaceTrace(trace([20, 40, 100]));
  expect(result.times).toEqual([20, 40, 100]);
  expect(result.channels[0]).toEqual([0, 1, 2]);
  expect(result.channels[7]).toEqual([175, 176, 177]);
  expect(nearestTraceSample(result.times, 90)).toBe(2);
  expect(nearestTraceSample(result.times, -1)).toBe(0);
  expect(nearestTraceSample(result.times, 9999)).toBe(2);
});

test('partial and out-of-order traces are rejected rather than misaligned', () => {
  expect(() => decodeRaceTrace(trace([20, 40]).slice(0, -1))).toThrow('Incomplete');
  expect(() => decodeRaceTrace(trace([40, 20]))).toThrow('timestamps');
  expect(() => decodeRaceTrace(new ArrayBuffer(0))).toThrow('Unsupported');
});

const source = fs.readFileSync(path.join(__dirname, '../data/script.js'), 'utf8');
function extract(name) {
  const start = source.indexOf(`function ${name}(`);
  if (start < 0) throw new Error(name);
  let depth = 0;
  for (let i = source.indexOf('{', start); i < source.length; i++) {
    if (source[i] === '{') depth++;
    if (source[i] === '}' && --depth === 0) return source.slice(start, i + 1);
  }
}

function editor(state) {
  document.body.innerHTML = '<input id="marshalEnter"><input id="marshalExit"><span id="marshalEnterSpan"></span><span id="marshalExitSpan"></span>';
  const functions = ['marshalStorePilot', 'marshalSwitchPilot', 'segmentsToAbsPasses', 'absPassesToSegments', 'marshalTimeAt', 'marshalRaceDurationMs'];
  return new Function('document', 'marshalState', `
    const setMarshalGraphVisible = () => {}, renderMarshalLapsList = () => {}, drawMarshalChart = () => {}, renderLapEditList = () => {};
    const readLapEditInputs = () => marshalState.editLaps.map(ms => ({ ms, valid: ms > 0, input: { classList: { toggle() {} } } }));
    ${functions.map(extract).join('\n')}
    return { marshalSwitchPilot, marshalStorePilot };
  `)(document, state);
}

test('switching sparse slots retains each pilot edits and selects physical slot 8', () => {
  const pilots = [{slot: 2, lapTimes: [1000, 3000], enter: 80, exit: 60}, {slot: 7, lapTimes: [1200, 4000], enter: 90, exit: 70}];
  const state = { pilots: JSON.parse(JSON.stringify(pilots)), pilotIndex: 0, channels: Array.from({length: 8}, (_, s) => [s, s + 10]), times: [20, 40], intervalMs: 20 };
  const api = editor(state);
  api.marshalSwitchPilot(0, true);
  state.absPasses = [1000, 4500];
  api.marshalSwitchPilot(1);
  expect(state.samples).toEqual([7, 17]);
  expect(state.enter).toBe(90);
  expect(state.pilots[0].lapTimes).toEqual([1000, 3500]);
  state.absPasses = [1200, 6000];
  api.marshalSwitchPilot(0);
  expect(state.absPasses).toEqual([1000, 4500]);
  expect(state.pilots[1].lapTimes).toEqual([1200, 4800]);
  expect(pilots[0].lapTimes).toEqual([1000, 3000]);
});

test('legacy remote pilots use typed entry and never inherit the local trace', () => {
  const state = { pilots: [{ isLocal: true, lapTimes: [1000, 2000] }, {isLocal: false, lapTimes: []}], pilotIndex: 0, legacySamples: [10, 20], intervalMs: 20 };
  const api = editor(state);
  api.marshalSwitchPilot(0, true);
  expect(state.hasHistory).toBe(true);
  api.marshalSwitchPilot(1);
  expect(state.hasHistory).toBe(false);
  state.editLaps = [1234, 4567];
  api.marshalSwitchPilot(0);
  expect(state.pilots[1].lapTimes).toEqual([1234, 4567]);
});

test('saving graph edits posts all eight pilots and leaves other results intact', async () => {
  document.body.innerHTML = ['raceName', 'raceTag', 'raceDistance', 'raceEditNotes'].map(id => `<input id="${id}" value="">`).join('');
  const state = {
    raceTimestamp: 42, race: { timestamp: 42 }, pilotIndex: 7, hasHistory: true,
    absPasses: [1000, 5000], enter: 80, exit: 60,
    pilots: Array.from({length: 8}, (_, slot) => ({slot, lapTimes: [1000, 2000 + slot]}))
  };
  const fetch = jest.fn().mockResolvedValue({ json: async () => ({status:'OK'}) });
  const functions = ['saveRaceChanges', 'marshalStorePilot', 'absPassesToSegments', 'segmentsToAbsPasses', 'countedLapTimes', 'assertSaved'];
  const save = new Function('document', 'marshalState', 'fetch', 'URLSearchParams', `
    const alert = () => {}, i18n = {t: k => k}, closeMarshalModal = () => {},
      loadRaceHistory = () => Promise.resolve(), refreshRaceHistoryViews = () => {};
    ${functions.map(extract).join('\n')}
    return saveRaceChanges;
  `)(document, state, fetch, URLSearchParams);
  await save();
  const request = fetch.mock.calls.find(([url]) => url === '/races/updateLaps');
  expect(request).toBeDefined();
  const saved = JSON.parse(request[1].body);
  expect(saved.timestamp).toBe(42);
  expect(saved.pilots).toHaveLength(8);
  expect(saved.pilots[7].lapTimes).toEqual([1000, 4000]);
  expect(saved.pilots[0].lapTimes).toEqual([1000, 2000]);
  expect(saved).not.toHaveProperty('lapTimes');
});

test('live Marshal sends its lap revision and preserves discard marks on conflict', async () => {
  document.body.innerHTML = '<button id="marshalSaveBtn"></button><span id="marshalMeta"></span>';
  const state = {
    isLive: true, lapRevision: 17, pilotIndex: 0, hasHistory: true,
    absPasses: [1000, 3000, 6000], discarded: new Set([3000]), enter: 80, exit: 60,
    pilots: [{ slot: 2, lapTimes: [1000, 2000, 3000] }],
  };
  const close = jest.fn();
  const fetch = jest.fn().mockResolvedValue({
    ok: false, status: 409, json: async () => ({ error: 'Live laps changed' }),
  });
  const functions = ['saveRaceChanges', 'marshalStorePilot', 'absPassesToSegments', 'segmentsToAbsPasses'];
  const save = new Function('document', 'marshalState', 'fetch', 'closeMarshalModal', `
    const console = {error() {}};
    ${functions.map(extract).join('\n')}
    return saveRaceChanges;
  `)(document, state, fetch, close);

  await save();
  const [route, request] = fetch.mock.calls[0];
  expect(route).toBe('/api/c5/race/setLaps');
  expect(JSON.parse(request.body)).toEqual({
    lapRevision: 17,
    pilots: [{ slot: 2, lapTimes: [1000, 2000, 3000], discarded: [1] }],
  });
  expect(close).not.toHaveBeenCalled();
  expect(document.getElementById('marshalSaveBtn').disabled).toBe(false);
  expect(document.getElementById('marshalMeta').textContent).toContain('Live laps changed');
});

test('a pilot name opens the live editor while racing and the saved race once stopped', async () => {
  const calls = [];
  const make = (env) => new Function('env', `
    let { raceRunning, currentRaceSessionTimestamp, c5CompletedTimestamp, raceHistoryData } = env;
    const pendingRaceSavePromise = null, c5CompletionPromise = null, alert = env.alert;
    let marshalState = null;
    const openLiveMarshalEditor = slot => env.calls.push(['live', slot]);
    const loadRaceHistory = async () => { raceHistoryData = env.later || raceHistoryData; return raceHistoryData; };
    const openRaceEditor = index => { env.calls.push(['saved', index]); marshalState = { pilots: raceHistoryData[index].pilots }; };
    const marshalSwitchPilot = index => env.calls.push(['pilot', index]);
    async ${extract('openMarshalForSlot')}
    return openMarshalForSlot;
  `)(env);
  await make({ calls, raceRunning: true, raceHistoryData: [] })(3);
  expect(calls).toEqual([['live', 3]]);
  calls.length = 0;
  // Stopped and saved, but Race History not loaded yet: it loads, then opens on slot 5's pilot.
  const race = { timestamp: 500, pilots: [{ slot: 1 }, { slot: 5 }] };
  await make({ calls, raceRunning: false, currentRaceSessionTimestamp: 500, raceHistoryData: [], later: [{ timestamp: 9 }, race] })(5);
  expect(calls).toEqual([['saved', 1], ['pilot', 1]]);
  calls.length = 0;
  const alert = jest.fn();
  await make({ calls, raceRunning: false, currentRaceSessionTimestamp: null, c5CompletedTimestamp: 0, raceHistoryData: [], alert })(0);
  expect(alert).toHaveBeenCalled();
  expect(calls).toEqual([]);
});

test('the marshal chart marks where the heat time ran out and where the grace ends', () => {
  const draw = (race, view) => {
    const texts = [], lines = [];
    const ctx = { fillRect() {}, beginPath() {}, stroke() {}, setLineDash() {}, measureText: t => ({ width: t.length * 6 }),
      fillText: t => texts.push(t), moveTo: x => lines.push(Math.round(x)), lineTo() {} };
    const marshalState = { race, viewStartMs: view[0], viewSpanMs: view[1] - view[0] };
    new Function('marshalState', 'ctx', `
      ${extract('marshalMsToX')} ${extract('formatMarshalClock')} ${extract('drawMarshalOvertime')}
      drawMarshalOvertime(ctx, { padL: 0, padT: 0, plotW: 1000, plotH: 100 }, ${view[0]}, ${view[1]});
    `)(marshalState, ctx);
    return { texts, lines };
  };
  // A 2:00 heat with 30 s grace, viewed over 0-200 s: line at 120 s, dashed line at 150 s.
  expect(draw({ heatMs: 120000, graceMs: 30000 }, [0, 200000])).toEqual({ texts: ['Time up 2:00', 'Grace ends'], lines: [600, 750] });
  // Zoomed in after the horn, the shading still says so.
  expect(draw({ heatMs: 120000, graceMs: 30000 }, [130000, 140000]).texts).toEqual(['Overtime']);
  // Unlimited heats and races saved before rc.3 show nothing.
  expect(draw({ heatMs: 0 }, [0, 200000]).texts).toEqual([]);
  expect(draw({}, [0, 200000]).texts).toEqual([]);
});
