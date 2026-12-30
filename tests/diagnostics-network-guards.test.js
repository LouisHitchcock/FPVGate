// Source contracts for race-time guards: active diagnostics are refused while
// timing runs, and Ethernet reconfiguration waits until the race is idle.
const fs = require('fs');
const path = require('path');

const source = fs.readFileSync(path.join(__dirname, '../lib/WEBSERVER/webserver.cpp'), 'utf8');
const script = fs.readFileSync(path.join(__dirname, '../data/script.js'), 'utf8');

function route(url) {
  const start = source.indexOf(`server.on("${url}"`);
  expect(start).toBeGreaterThan(-1);
  return source.slice(start, source.indexOf('\n    });', start));
}

test.each(['/api/selftest', '/api/spitest'])('%s refuses to run during a race before touching hardware', (url) => {
  const body = route(url);
  const guard = body.indexOf('if (networkLocked())');
  expect(guard).toBeGreaterThan(-1);
  expect(body.indexOf('409', guard)).toBeGreaterThan(guard);
  // The guard precedes every self-test or receiver call.
  for (const call of ['selftest->', 'rx->']) {
    const first = body.indexOf(call);
    if (first >= 0) expect(guard).toBeLessThan(first);
  }
});

test('the diagnostics UI shows the refusal message instead of parsing missing results', () => {
  expect(script).toMatch(/fetch\("\/api\/selftest"\)\s*\.then\(diagnosticsJson\)/);
  expect(script).toMatch(/fetch\("\/api\/spitest"\)\s*\.then\(diagnosticsJson\)/);
  expect(script).toMatch(/if \(!response\.ok\) throw new Error\(body\.error/);
});

test('Ethernet settings saved during a race are applied only once timing is idle', () => {
  const start = source.indexOf('new AsyncCallbackJsonWebHandler("/config"');
  expect(start).toBeGreaterThan(-1);
  const config = source.slice(start, source.indexOf('triggerConfigUpdated();', start));
  expect(config).toContain('pendingEthConfigure_ = true;');
  expect(config).not.toContain('ethnet_configure(');
  const update = source.slice(source.indexOf('void Webserver::handleWebUpdate('));
  expect(update).toMatch(/pendingEthConfigure_ && !networkLocked\(\) && pendingEthConfigure_\.exchange\(false\)\)\s*\{[^}]*ethnet_configure\(/);
});
