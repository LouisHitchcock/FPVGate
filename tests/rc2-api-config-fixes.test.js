const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

describe('v1.9.1-rc.2 API & config audit fixes', () => {
  test('Timing API v1 race-control routes do not rewrite to legacy /timer/* and return v1 envelopes', () => {
    const ws = read('lib/WEBSERVER/webserver.cpp');
    expect(ws).not.toMatch(/server\.rewrite\(\s*"\/api\/v1\/race\//);
    for (const route of [
      '/api/v1/race/countdown',
      '/api/v1/race/start',
      '/api/v1/race/stop',
      '/api/v1/race/clear',
    ]) {
      expect(ws).toContain(`server.on("${route}", HTTP_POST`);
    }
    expect(ws).toContain('{\\"ok\\":true,\\"queued\\":true,\\"gateManaged\\":true}');
    expect(ws).toContain('{\\"ok\\":false,\\"error\\":\\"Race busy, unsaved, no racers, or lap limit exceeds 63\\"}');
    expect(ws).toContain('{\\"ok\\":false,\\"error\\":\\"Stop and save the race before clearing laps\\"}');
    expect(ws).toContain('{\\"ok\\":false,\\"error\\":\\"SD mount in progress\\"}');
  });

  test('api_v1.cpp never sends bare status-only HTTP errors', () => {
    const api = read('lib/WEBSERVER/api_v1.cpp');
    // Match ->send(400) / ->send(404) / ->send(503) with no JSON body
    const bareErrors = api.match(/->send\(\s*[45]\d\d\s*\)/g);
    expect(bareErrors).toBeNull();
    expect(api).toContain('{\\"error\\":\\"no event\\"}');
    expect(api).toContain('{\\"error\\":\\"event storage busy or recovery required\\"}');
    expect(api).toContain('{\\"error\\":\\"invalid since parameter\\"}');
    expect(api).toContain('{\\"error\\":\\"pass replay unavailable\\"}');
    expect(api).toContain('{\\"error\\":\\"invalid slot or peak\\"}');
  });

  test('/api/selftest and SelfTest::getResultsJSON emit passed: null and skipped: true for skipped checks', () => {
    const header = read('lib/SELFTEST/selftest.h');
    const impl = read('lib/SELFTEST/selftest.cpp');
    const ws = read('lib/WEBSERVER/webserver.cpp');

    expect(header).toContain('bool passed() const { return status == TestStatus::Pass; }');
    expect(header).toContain('bool skipped() const { return status == TestStatus::Skip; }');

    expect(impl).toContain('if (result.skipped()) {');
    expect(impl).toContain('test["passed"] = nullptr;');
    expect(impl).toContain('test["skipped"]  = result.skipped();');

    expect(ws).toContain('t.skipped() ? "null" : (t.passed() ? "true" : "false")');
    expect(ws).toContain('json += ",\\"skipped\\":"   + String(t.skipped() ? "true" : "false");');
  });

  test('C5 Gain controls are removed from all 3 UI screens while kept in Timing API v1', () => {
    const c5ui = read('data/c5-multipilot.js');
    const settingsUi = read('data/settings-ui.js');
    const tuningUi = read('data/receiver-tuning.js');
    const api = read('lib/WEBSERVER/api_v1.cpp');

    expect(c5ui).not.toContain('id="c5pGain"');
    expect(c5ui).not.toContain('data-gain=');
    expect(settingsUi).not.toContain('id="c5bGain"');
    expect(settingsUi).not.toContain('data-c5b-gain');
    expect(tuningUi).not.toContain('id="rtGainWrap"');
    expect(tuningUi).not.toContain('id="rtGainInput"');
    expect(tuningUi).not.toContain('data-rt-gain');

    // Still present in Timing API v1 as advanced/internal parameter
    expect(api).toContain('r["gain"]["value"] = conf->getC5Gain();');
    expect(api).toContain('body["gain"].is<JsonVariant>()');
  });

  test('buildConfigImportPayload preserves all v1.9.x fields and normalizes hex colors', () => {
    const script = read('data/script.js');
    const start = script.indexOf('function normalizeRgbColorInt(');
    const end = script.indexOf('// Config Download/Import Functions', start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);

    const ctx = vm.createContext({});
    vm.runInContext(script.slice(start, end), ctx);

    const exported = {
      freq: 5658,
      bandIndex: 4,
      channelIndex: 0,
      minLap: 45,
      maxLaps: 5,
      maxHeatTime30s: 4,
      raceCountdownMode: 1,
      receiverRadio: 2,
      c5Pilots: [{ id: 0, frequency: 5658, enterRssi: 80, exitRssi: 70, name: 'Pilot 1', phonetic: 'One', color: 0x0080ff, race: 1 }],
      c5Gain: 30,
      eventMode: 1,
      practiceMode: 0,
      ethStaticEnabled: 1,
      ethIp: '192.168.8.10',
      ethSubnet: '255.255.255.0',
      ethGateway: '192.168.8.1',
      ethDns: '1.1.1.1',
      ethDhcpTimeoutSec: 30,
      gateName: 'Start Gate',
      novaFilterKalman: 1,
      novaFilterMedian: 0,
      novaFilterMA: 0,
      novaFilterEMA: 1,
      novaFilterStepLimiter: 1,
      novaKalmanQ: 250,
      novaEmaAlpha: 20,
      novaStepMax: 25,
      batteryType: 1,
      batteryCells: 4,
      lowBatteryAlarmPerCell: 3.6,
      batteryAlarmEnabled: 1,
      batteryVoltageDivider: 2.1,
      timerNumber: 2,
      raceSyncMode: 3,
      syncedTimers: ['fpvgate2.local'],
      masterHostname: 'fpvgate.local',
      theme: 'dark',
      selectedVoice: 'rachel',
      lapFormat: 'timeonly',
      lapPrefix: 2,
      beepVolume: 75,
      speakerEnabled: 1,
      pilotCallsign: 'VIPER',
      pilotPhonetic: 'Viper',
      pilotColor: '#0080FF',
      ledFadeColor: '#112233',
      ledStrobeColor: 0xabcdef,
      ledCount: 12,
      webhookEvents: [15],
      webhookNames: ['Gate 1'],
      // Non-EEPROM fields should not leak into POST /config
      timestamp: '2026-12-16T00:00:00Z',
      customThemeColors: { '--custom-primary': '#ff0000' },
      hasEthernet: 1,
      board: 'FPVGateC5MKAIO',
    };

    const payload = ctx.buildConfigImportPayload(exported);
    expect(payload.receiverRadio).toBe(2);
    expect(payload.c5Pilots).toEqual(exported.c5Pilots);
    expect(payload.c5Gain).toBe(30);
    expect(payload.eventMode).toBe(1);
    expect(payload.practiceMode).toBe(0);
    expect(payload.maxHeatTime30s).toBe(4);
    expect(payload.raceCountdownMode).toBe(1);
    expect(payload.ethStaticEnabled).toBe(1);
    expect(payload.ethIp).toBe('192.168.8.10');
    expect(payload.ethDhcpTimeoutSec).toBe(30);
    expect(payload.gateName).toBe('Start Gate');
    expect(payload.novaKalmanQ).toBe(250);
    expect(payload.batteryVoltageDivider).toBe(2.1);
    expect(payload.raceSyncMode).toBe(3);
    expect(payload.syncedTimers).toEqual(['fpvgate2.local']);
    expect(payload.masterHostname).toBe('fpvgate.local');
    expect(payload.bandIndex).toBe(4);
    expect(payload.channelIndex).toBe(0);
    expect(payload.theme).toBe('dark');
    expect(payload.selectedVoice).toBe('rachel');
    expect(payload.lapFormat).toBe('timeonly');
    expect(payload.lapPrefix).toBe(2);
    expect(payload.beepVolume).toBe(75);
    expect(payload.pilotCallsign).toBe('VIPER');
    expect(payload.pilotPhonetic).toBe('Viper');
    expect(payload.pilotColor).toBe(0x0080ff);
    expect(payload.ledFadeColor).toBe(0x112233);
    expect(payload.ledStrobeColor).toBe(0xabcdef);
    expect(payload.timestamp).toBeUndefined();
    expect(payload.customThemeColors).toBeUndefined();
    expect(payload.board).toBeUndefined();
  });

  test('Vertical OSD size is 1080x1440 in the overlay picker and all locale files', () => {
    const picker = read('data/broadcast-settings.js');
    expect(picker).toMatch(/title: "Vertical OSD", path: "\/vert-osd\.html", size: "1080 x 1440"/);
    expect(picker).not.toMatch(/1080 x 1920/);
    for (const file of ['en.json', 'de.json', 'es.json', 'fr.json', 'zh-CN.json']) {
      const locale = JSON.parse(read(`data/locales/${file}`));
      const step4 = locale.settings.osd.obs_step4;
      expect(step4).toMatch(/1080[x×]1440/);
      expect(step4).not.toMatch(/1080[x×]1920/);
    }
  });

  test('saveConfiguration posts beepVolume and omits dead custom*Color keys', () => {
    const script = read('data/script.js');
    const saveStart = script.indexOf('const configData = {');
    const saveEnd = script.indexOf('return fetch("/config"', saveStart);
    expect(saveStart).toBeGreaterThan(-1);
    expect(saveEnd).toBeGreaterThan(saveStart);
    const saveBlock = script.slice(saveStart, saveEnd);

    expect(saveBlock).toContain('beepVolume:');
    expect(saveBlock).not.toContain('customBgColor:');
    expect(saveBlock).not.toContain('customPrimaryColor:');
    expect(saveBlock).not.toContain('customTextColor:');
    expect(saveBlock).not.toContain('customMenuColor:');
    expect(saveBlock).not.toContain('customSecondaryColor:');
  });
});
