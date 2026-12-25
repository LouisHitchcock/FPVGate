const fs = require('fs');
const path = require('path');

const source = fs.readFileSync(process.env.FPVGATE_SCRIPT || path.join(__dirname, '../data/script.js'), 'utf8');
function extract(name) {
  const start = source.indexOf(`function ${name}(`);
  if (start < 0) return '';   // Not in the version under test.
  let depth = 0;
  for (let i = source.indexOf('{', start); i < source.length; i++) {
    if (source[i] === '{') depth++;
    if (source[i] === '}' && --depth === 0) return source.slice(start, i + 1);
  }
}

const NAMES = ['refreshLiveMarshalTrace', 'marshalStorePilot', 'marshalSwitchPilot', 'segmentsToAbsPasses', 'absPassesToSegments',
  'marshalTimeAt', 'marshalRaceDurationMs', 'marshalClampView', 'marshalNormalizeSelection', 'marshalSampleIndexAtMs', 'marshalXToMs',
  'marshalFindNearestMarker', 'marshalFreeTime', 'handleMarshalClickAtX', 'onMarshalPointerMove'];

function editor(state, answer) {
  document.body.innerHTML = '<input id="marshalEnter"><input id="marshalExit"><span id="marshalEnterSpan"></span>' +
    '<span id="marshalExitSpan"></span><span id="marshalMeta"></span><span id="marshalTruncated"></span>';
  return new Function('document', 'marshalState', 'fetch', 'decodeRaceTrace', 'nearestTraceSample', `
    let typed = marshalState.editLaps;
    const setMarshalGraphVisible = () => {}, renderMarshalLapsList = () => {}, renderMarshalPilotList = () => {}, drawMarshalChart = () => {};
    // Like the page: drawing the list replaces whatever was typed in it.
    const renderLapEditList = () => { typed = marshalState.editLaps.slice(); };
    const readLapEditInputs = () => typed.map(ms => ({ ms, valid: ms > 0, input: { classList: { toggle() {} } } }));
    ${NAMES.map(extract).join('\n')}
    return { refresh: refreshLiveMarshalTrace, start: () => marshalSwitchPilot(0, true), store: marshalStorePilot,
      type: laps => { typed = laps; }, click: handleMarshalClickAtX, move: onMarshalPointerMove };
  `)(document, state, answer, x => x, require('../data/race-trace').nearestTraceSample);
}

const times = Array.from({ length: 500 }, (_, i) => i * 20 + 20);
const trace = () => ({ times, channels: Array.from({ length: 8 }, () => times.map(t => (t === 5000 ? 200 : 50))), intervalMs: 20 });
const ok = () => Promise.resolve({ ok: true, arrayBuffer: () => Promise.resolve(trace()) });
const state = () => ({ isLive: true, pilots: [{ slot: 1, lapTimes: [1000, 3000], discardedPasses: [], enter: 90, exit: 70 }], pilotIndex: 0,
  editLaps: [1000, 3000], samples: [], absPasses: [], selected: [], intervalMs: 20, race: {} });
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

test('laps typed while the live trace loads are kept when it arrives', async () => {
  const s = state(), api = editor(s, ok);
  api.start();
  api.type([1000, 3500]);
  api.refresh();
  await settle();
  expect(s.hasHistory).toBe(true);
  expect(s.absPasses).toEqual([1000, 4500]);
});

test('laps typed before the live trace fails to load are kept', async () => {
  const s = state(), api = editor(s, () => Promise.resolve({ ok: false, status: 503 }));
  api.start();
  api.type([1000, 3500]);
  api.refresh();
  await settle();
  api.store();
  expect(s.pilots[0].lapTimes).toEqual([1000, 3500]);
  expect(document.getElementById('marshalMeta').textContent).toContain('503');
});

test('graph edits survive a refresh, and a refresh that fails', async () => {
  let answer = ok;
  const s = state(), api = editor(s, () => answer());
  api.start();
  api.refresh();
  await settle();
  s.absPasses = [1000, 4500, 8000];
  s.discarded.add(4500);
  api.refresh();
  await settle();
  expect(s.absPasses).toEqual([1000, 4500, 8000]);
  expect([...s.discarded]).toEqual([4500]);
  answer = () => Promise.reject(new Error('offline'));
  api.refresh();
  await settle();
  expect(s.hasHistory).toBe(true);
  api.store();
  expect(s.pilots[0].lapTimes).toEqual([1000, 3500, 3500]);
  expect(document.getElementById('marshalMeta').textContent).toContain('edits are kept');
});

describe('two passes never share an instant', () => {
  const chart = { padL: 0, plotW: 1000 };
  const loaded = passes => {
    const s = { ...state(), samples: trace().channels[0], times, hasHistory: true, absPasses: passes, discarded: new Set(),
      viewStartMs: 0, viewSpanMs: 10000, _chart: chart };
    return [s, editor(s, ok)];
  };

  test('a click whose peak already has a pass selects it', () => {
    const [s, api] = loaded([1000, 5000]);
    s._chart = { padL: 0, plotW: 10000 };   // Zoomed in: 100 ms away is a miss.
    api.click(5100, false);
    expect(s.absPasses).toEqual([1000, 5000]);
    expect(s.selected).toEqual([1]);
  });

  test('a counted pass dragged across a discarded one leaves its mark alone', () => {
    const [s, api] = loaded([4000, 5000]);
    s.discarded.add(5000);
    s.drag = { pointerId: 1, mode: 'marker', markerIndex: 0, startX: 400 };
    const canvas = { width: 1000, getBoundingClientRect: () => ({ left: 0, width: 1000 }) };
    for (const x of [500, 600]) api.move({ pointerId: 1, clientX: x, currentTarget: canvas, preventDefault() {} });
    expect(s.absPasses).toEqual([5000, 6000]);
    expect([...s.discarded]).toEqual([5000]);
  });
});
