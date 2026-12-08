// Run on an idle gate with Phase 1 firmware: node tests/api-v1-live.mjs http://192.168.7.1
import assert from 'node:assert/strict';

const base = new URL(process.argv[2]);
const api = async (path, body) => {
  const response = await fetch(new URL(path, base), {
    method: body ? 'POST' : 'GET',
    headers: body ? {'Content-Type': 'application/json'} : {},
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(5000)
  });
  assert.equal(response.status, 200, path);
  return response.json();
};

const info = await api('/api/v1/info');
assert.ok(['idle', 'finished'].includes(info.race.state), 'Run on an idle gate');
if (process.argv.includes('--phase2')) {
  const race = await api('/api/v1/race');
  assert.equal(race.state, info.race.state);
  assert.equal(race.slots.length, info.radio.nodesMax);
  const diagnostics = await api('/api/v1/diagnostics');
  assert.equal(typeof diagnostics.scanRateHz, 'number');
  assert.ok(diagnostics.heapFree > 0);
  const index = await api('/api/v1/traces');
  assert.equal(index.gateId, info.gateId);
  const eventResponse = await fetch(new URL('/api/v1/event', base), {signal:AbortSignal.timeout(5000)});
  assert.ok([200,404].includes(eventResponse.status));
  if (eventResponse.ok) {
    const event = await eventResponse.json();
    assert.equal(event.gateId, info.gateId);
    assert.equal(event.schemaVersion, 1);
    assert.ok(event.event);
  }
}
const original = info.slots.at(-1);
const savedProfile = async () => {
  const config = await api('/config');
  return [config.c5Pilots, config.c5Gain, config.freq, config.enterRssi, config.exitRssi];
};
const saved = await savedProfile();
const ws = new WebSocket(new URL('/api/v1/ws', base.href.replace(/^http/, 'ws')));
const frames = [];
ws.onmessage = event => frames.push(JSON.parse(event.data));
async function frame(type) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const index = frames.findIndex(frame => frame.type === type);
    if (index >= 0) return frames.splice(index, 1)[0];
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error('Timed out waiting for ' + type);
}
// Read named SSE events from the real transport. A single read can split
// an event or carry several complete events.
const abortSse = new AbortController();
const response = await fetch(new URL('/api/v1/events', base), {
  headers: {Accept:'text/event-stream'},
  signal: AbortSignal.any([abortSse.signal, AbortSignal.timeout(30000)])
});
assert.equal(response.status, 200);
const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
let pending = '';
async function sseEvent(type) {
  for (;;) {
    const separator = /\r?\n\r?\n/.exec(pending);
    if (!separator) {
      const {value, done} = await reader.read();
      assert.equal(done, false);
      pending += value;
      continue;
    }
    const lines = pending.slice(0, separator.index).split(/\r?\n/);
    pending = pending.slice(separator.index + separator[0].length);
    const data = lines.find(line => line.startsWith('data:'));
    if (!data) continue;
    const payload = JSON.parse(data.slice(5));
    if (payload.type === type) return payload;
  }
}
let changed = false;
try {
  assert.equal((await frame('hello')).bootId, info.bootId);
  assert.equal((await sseEvent('hello')).bootId, info.bootId);
  const rssi = await frame('rssi');
  assert.equal(rssi.raw.length, info.radio.nodesMax);
  assert.equal(rssi.peakAge.length, rssi.raw.length);
  ws.send(JSON.stringify({op:'subscribe', rssiHz:0, events:['pass','enter','exit','slot']}));
  ws.send(JSON.stringify({op:'ping', t:9876543210123}));
  const pong = await frame('pong');
  assert.equal(pong.t, 9876543210123);
  assert.equal(pong.bootId, (await api('/api/v1/clock')).bootId);
  const rh = await api('/api/rh/info');
  assert.equal(rh.api, 2);
  assert.equal(rh.nodes.length, info.radio.nodesMax);
  const frequencyMhz = original.frequencyMhz ? 0 : 5658;
  const invalid = await fetch(new URL('/api/v1/slots', base), {
    method: 'POST', headers: {'Content-Type':'application/json'},
    body: JSON.stringify({slots:[{slot:original.slot, frequencyMhz}, {slot:99}]}),
    signal: AbortSignal.timeout(5000)
  });
  assert.equal(invalid.status, 400);
  assert.equal((await api('/api/v1/info')).slots[original.slot].frequencyMhz, original.frequencyMhz);
  await api('/api/v1/slots', {slots:[{slot:original.slot, frequencyMhz}]});
  changed = true;
  const slot = await frame('slot');
  assert.equal(slot.persisted, false);
  assert.equal((await api('/api/v1/info')).slots[original.slot].frequencyMhz, frequencyMhz);
  assert.deepEqual(await savedProfile(), saved);
  const since = (await api('/api/v1/clock')).latestPassSeq;
  await api('/api/v1/passes/test', {slot:original.slot, peak:120});
  assert.equal((await frame('enter')).slot, original.slot);
  const pass = await frame('pass');
  assert.equal(pass.peak, 120);
  assert.deepEqual(await sseEvent('pass'), pass);
  assert.equal((await frame('exit')).slot, original.slot);
  assert.ok(pass.seq > since);
  const replay = await api('/api/v1/passes?since=' + since);
  assert.deepEqual(replay.passes.find(p => p.seq === pass.seq), pass);
  ws.send(JSON.stringify({op:'replay', since}));
  assert.deepEqual(await frame('pass'), pass);
  assert.equal((await frame('replayEnd')).truncated, false);
  assert.equal((await api('/api/v1/info')).race.state, info.race.state);
  console.log('Passed HTTP, SSE, WebSocket, volatile tuning, replay and RotorHazard checks');
} finally {
  try {
    if (changed) await api('/api/v1/slots/' + original.slot, {frequencyMhz:original.frequencyMhz});
  } finally { abortSse.abort(); ws.close(); }
}
