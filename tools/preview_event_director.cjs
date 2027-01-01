// Local-only UI sandbox. Runs the real Event scripts against an in-memory
// gate, never a physical timer. Restarting discards the demo event.
// node tools/preview_event_director.cjs [port] [--results]
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', 'data');
const port = Number(process.argv.slice(2).find(a => /^\d+$/.test(a)) || 8099);
let event = { version: 3, gateRevision: 1, name: 'Sunday Club Race', nextId: 30,
  pilots: ['Alex','Jamie','Sam','Taylor','Morgan','Chris','Lee','Pat'].map((name, i) => ({ id: i + 1, name, freq: [5658,5732,5806,5917][i % 4], enter: 120, exit: 100, color: ['#ff6b6b','#f7b32b','#06d6a0','#4cc9f0'][i % 4] })),
  groups: [{ id: 10, name: 'Group A', pilotIds: [1,2,3,4], formatId: 20 }, { id: 11, name: 'Group B', pilotIds: [5,6,7,8], formatId: 20 }],
  formats: [{ id: 20, name: '3 laps', win: 'first_to', maxLaps: 3, timeLimitS: 120, minLapS: 3, countdown: 1 }],
  active: { groupId: 10, seats: [1,2,3,4], step: 0 }, schedule: { blocks: [{ id: 21, kind: 'rotate', groupIds: [10,11], times: 3 }], pos: 0, auto: true, requireReview: true, autoChannels: true }, races: [] };
// --results starts part-way through the day, so Run event and Results have
// finished heats to show.
if (process.argv.includes('--results')) {
  const lapsFor = (seed, n) => Array.from({ length: n + 1 }, (_, i) => i ? 14000 + ((seed * 7919 + i * 104729) % 3500) : 2100 + seed * 90);
  const now = Math.floor(Date.now() / 1000) - 3600;
  event.races = [0, 1, 2].map(step => {
    const group = event.groups[step % 2];
    return { id: 40 + step, groupId: group.id, step, timestamp: now + step * 600, formatId: 20, format: event.formats[0], gateManaged: true,
      results: group.pilotIds.map((pilotId, slot) => ({ pilotId, slot, freq: event.pilots[pilotId - 1].freq, laps: lapsFor(pilotId + step * 3, slot === 3 && step === 1 ? 2 : 3) })) };
  });
  event.nextId = 50; event.active = { groupId: 11, seats: [5,6,7,8], step: 3 }; event.schedule.pos = 3; event.schedule.requireReview = false;
}
const page = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>FPVGate Event Director preview</title>
<link rel="stylesheet" href="/style.css"><link rel="stylesheet" href="/calib-styles.css"><link rel="stylesheet" href="/settings-ui.css"><style>
body{--background-color:#13191e;--bg-secondary:#1d272f;--text-color:#e7edf1;--secondary-color:#aab8c2;--border-color:#34434e;--primary-color:#48d4bd;--table-even-bg:#1a2329;background:var(--background-color);color:var(--text-color);font-family:system-ui;margin:0;padding:24px}main{width:100%;min-width:0;max-width:1160px;margin:auto}.demo{border-bottom:1px solid var(--border-color);padding-bottom:16px;margin-bottom:20px}.demo small{color:var(--secondary-color)}#eventDirectorPreferences{padding:18px}summary{cursor:pointer}button,select,input{font:inherit}input,select{background:var(--bg-secondary);color:var(--text-color);border:1px solid var(--border-color);border-radius:6px;padding:8px}button{cursor:pointer}button:disabled{opacity:.5;cursor:default}.ev-panel{margin:0}.ev-title{font-size:24px;width:100%}
</style></head><body><main><div class="demo"><b>FPVGate · Event Director preview</b><p><small>Demo event in memory. No physical gate is connected.</small></p><details><summary>UI/UX → Event Director preferences</summary><div id="settingsModal" style="--cfg-panel:#13191e;--cfg-side:#1d272f;--cfg-field:#17252c;--cfg-strong:#f1f5f7;--cfg-body:#e7edf1;--cfg-muted:#aab8c2;--cfg-accent:#48d4bd;--cfg-accent-fill:#009688;--cfg-action:#009688;--cfg-action-ink:#fff;--cfg-line:#718995;--cfg-divider:#435861;--cfg-button:#40545e;padding:0"><div id="eventDirectorPreferences"></div></div></details></div>
<div id="eventPanel"></div><div id="eventRaceBanner" hidden></div><button id="nextHeatButton" hidden></button>
<script>var raceRunning=false,c5EventManaged=true;var bandDefinitions=[{value:'R',label:'Raceband',system:'analog',index:0}];var freqLookup=[[5658,5695,5732,5769,5806,5843,5880,5917]];
function c5ReceiverSelected(){return true}var C5UI={getProfilesForSave:()=>[],applyHeat:()=>[]};function updateMaxLaps(){}function updateMinLap(){}function updateMaxHeatTime(){}function renderUnifiedRaceView(){}
</script><script src="/event-director-ui.js"></script><script src="/event.js"></script><script>RaceEvent.setEnabled(true);</script></main></body></html>`;
http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${port}`);
  const send = (status, type, body) => { res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' }); res.end(body); };
  if (url.pathname === '/api/event') {
    if (req.method === 'POST') {
      let body = ''; for await (const chunk of req) { body += chunk; if (body.length > 524288) return send(413,'application/json','{}'); }
      try {
        const incoming = JSON.parse(body);
        if (incoming.gateRevision !== event.gateRevision) return send(409,'application/json',JSON.stringify({error:'Event changed; reload from gate'}));
        event = { ...incoming, gateRevision: event.gateRevision + 1 };
      } catch (_) { return send(400,'application/json','{}'); }
      return send(200,'application/json',JSON.stringify({ revision: event.gateRevision }));
    }
    return send(200, 'application/json', JSON.stringify(event));
  }
  if (url.pathname === '/') return send(200,'text/html',page);
  const files = { '/event-director-ui.js': 'text/javascript', '/event.js': 'text/javascript', '/style.css': 'text/css', '/calib-styles.css': 'text/css', '/settings-ui.css': 'text/css', '/event-templates.js': 'text/javascript', '/event-graph.js': 'text/javascript', '/event-graph.css': 'text/css' };
  if (files[url.pathname]) return send(200,files[url.pathname],fs.readFileSync(path.join(root,url.pathname.slice(1))));
  send(404,'text/plain','Not available in this UI preview.');
}).listen(port, '127.0.0.1', () => console.log(`Event Director preview: http://127.0.0.1:${port}`));
