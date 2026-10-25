/** @jest-environment node */
// Execute the production render/scheduler methods with deterministic radio,
// clock and receiver stubs. This does not claim to simulate ESP-NOW hardware.
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');
const root = path.resolve(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'lib/WEBSERVER/elrs_osd.cpp'), 'utf8');
const header = fs.readFileSync(path.join(root, 'lib/WEBSERVER/elrs_osd.h'), 'utf8')
  .replace(/^#pragma once.*$/gm, '').replace(/^#include.*$/gm, '').replace('private:', 'public:');
function method(name) {
  const start = source.indexOf(`void ElrsOsd::${name}(`);
  if (start < 0) throw new Error(name);
  let depth = 0;
  for (let i = source.indexOf('{', start); i < source.length; ++i) {
    if (source[i] === '{') ++depth;
    if (source[i] === '}' && --depth === 0) return source.slice(start, i + 1);
  }
  throw new Error(name);
}

test('production race integration, renderer and serialized scheduler', () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'fpvgate-elrs-runtime-'));
  const executable = path.join(temp, process.platform === 'win32' ? 'test.exe' : 'test');
  const compiler = process.env.CXX || (process.platform === 'win32' && fs.existsSync('C:/Strawberry/c/bin/g++.exe')
    ? 'C:/Strawberry/c/bin/g++.exe' : 'g++');
  const cpp = `
#include <atomic>
#include <cassert>
#include <cstdio>
#include <cstring>
#include <string>
#include <vector>
#include "elrs_osd_core.h"
using SemaphoreHandle_t = void*;
using portMUX_TYPE = int;
#define portMUX_INITIALIZER_UNLOCKED 0
#define portMAX_DELAY 999
#define pdTRUE 1
#define portENTER_CRITICAL(x) ((void)(x))
#define portEXIT_CRITICAL(x) ((void)(x))
int xSemaphoreTake(void*, int) { return 1; }
void xSemaphoreGive(void*) {}
struct { void restart() { assert(false && "unexpected restart"); } } ESP;
const int ESP_OK = 0;
std::atomic<uint32_t> ackOk{0}, ackFail{0}, sendErrors{0};
std::atomic<bool> inFlight{false}, failed{false};
int submitted = 0, deinitialized = 0;
bool sendFails = false;
std::vector<std::vector<uint8_t>> wire;
int esp_now_send(const uint8_t*, const uint8_t* bytes, size_t length) {
    ++submitted; wire.emplace_back(bytes, bytes + length); return sendFails ? -1 : 0;
}
void esp_now_unregister_send_cb() {}
void esp_now_deinit() { ++deinitialized; }
bool due(uint32_t now, uint32_t deadline) { return int32_t(now - deadline) >= 0; }
void seconds(uint64_t ms, char* out, size_t size) {
    snprintf(out, size, "%llu.%02u", (unsigned long long)(ms / 1000), unsigned(ms % 1000 / 10));
}
class Config {
public:
    int radio = 0;
    int getReceiverRadio() { return radio; }
    unsigned getC5RaceMask() { return 0x81; }
    unsigned getC5Frequency(unsigned) { return 5800; }
    unsigned getC5EnterRssi(unsigned) { return 72; }
    unsigned getEnterRssi() { return 72; }
};
class LapTimer {
public:
    bool running = true;
    uint32_t generation = 100;
    bool isRaceRunning() { return running; }
    uint32_t getRaceStartMs() { return generation; }
    unsigned getRssi() { return 51; }
};
class C5Link { public: bool online(uint32_t) { return true; } };
class C5MultiPilot {
public:
    static constexpr uint8_t MAX_RACE_LAPS = 64;
    uint8_t selected = 255, mask = 0x81;
    std::vector<uint32_t> laps{200, 10000, 11000, 12000, 9000, 8000};
    uint8_t copyLaps(uint8_t pilot, uint32_t* out, uint8_t) {
        selected = pilot; memcpy(out, laps.data(), laps.size() * sizeof(uint32_t)); return laps.size();
    }
    uint8_t racerMask() { return mask; }
    uint16_t rssi(unsigned) { return 205; }
};
class C5RaceControl {
public:
    struct Status { bool running = false, busy = false; uint32_t timestamp = 0; };
    Status state;
    Status status() { return state; }
};
${header}
${['onSoloLap', 'clearSolo', 'sub', 'line', 'frame', 'stopLocked', 'stop', 'service'].map(method).join('\n')}

std::string screen(const ElrsOsd& osd) {
    std::string text;
    assert(osd.count_ >= 2 && osd.count_ <= 8);
    assert(osd.packets_[0][8] == 2);
    assert(osd.packets_[osd.count_ - 1][8] == 4);
    for (unsigned i = 1; i + 1 < osd.count_; ++i) {
        assert(osd.packets_[i][8] == 3);
        assert(osd.packets_[i][9] < 18);
        text.append((const char*)&osd.packets_[i][12], osd.lengths_[i] - 13); text += '\\n';
    }
    return text;
}
int main() {
    Config config; LapTimer timer; C5Link link; C5MultiPilot detector; C5RaceControl race;
    ElrsOsd osd;
    osd.config_ = &config; osd.timer_ = &timer; osd.link_ = &link;
    osd.detector_ = &detector; osd.race_ = &race; osd.networkMutex_ = &config;
    osd.settings_.enabled = osd.settings_.hasUid = 1; osd.ready_ = true;
    // A crossing arriving before the first polling pass must survive start.
    osd.onSoloLap(100, 500); osd.service(0);
    assert(osd.stats_.crossings == 1 && osd.stats_.laps() == 0);
    assert(submitted == 1 && inFlight.load());
    osd.service(40); assert(submitted == 1); // must wait for callback
    inFlight = false; osd.service(50); assert(submitted == 2);
    // Failed ACK abandons the remaining frame, then backs off.
    failed = true; inFlight = false; osd.service(60);
    assert(osd.count_ == 0 && osd.nextFrame_ == 5060);
    osd.service(1000); assert(submitted == 2);
    osd.service(5060); assert(submitted == 3 && wire.back()[8] == 2);
    // Missing callback disables the transport rather than issuing another send.
    osd.service(6070); assert(!osd.ready_ && deinitialized == 1);
    osd.onSoloLap(100, 10000); osd.onSoloLap(100, 11000); osd.onSoloLap(100, 12000);
    assert(osd.stats_.best3 == 33000);
    osd.onSoloLap(200, 250); assert(osd.stats_.crossings == 1 && osd.stats_.best3 == 0);
    osd.clearSolo(); assert(osd.stats_.crossings == 0);

    // C5 multi-pilot snapshot selects slot 8 and keeps final results after stop.
    config.radio = 2; race.state.timestamp = 123; race.state.running = true;
    osd.settings_.pilot = 7; osd.service(7000);
    assert(detector.selected == 7 && osd.stats_.laps() == 5 && osd.stats_.best3 == 29000);
    assert(osd.rssi_ == 205 && osd.enter_ == 288);
    race.state.running = false; timer.running = false; osd.service(7010);
    osd.settings_.idle = 0; osd.frame(false);
    assert(screen(osd).find("LAP 5  8.00") != std::string::npos);
    assert(screen(osd).find("BEST 3  29.00") != std::string::npos);
    osd.settings_.clearOnStop = 1; osd.frame(false); assert(osd.count_ == 2);
    osd.settings_.clearOnStop = 0; osd.settings_.idle = 1;
    osd.settings_.layout = 1; osd.settings_.row = 11; osd.settings_.col = 36;
    osd.frame(false); assert(osd.count_ == 8); assert(screen(osd).find("29.00") != std::string::npos);
    // A monitored, non-racing slot must not leak into the displayed results.
    detector.mask = 1; osd.service(7020); assert(osd.stats_.crossings == 0 && !osd.pilotOk_);
    race.state.timestamp = 0; detector.laps.clear(); osd.service(7030);
    assert(osd.stats_.crossings == 0);
    osd.settings_.enabled = 0; const int before = submitted; osd.service(8000); assert(submitted == before);
    assert(due(20, UINT32_MAX - 5) && !due(UINT32_MAX - 5, 20));
    puts("production OSD runtime assertions passed");
}
`;
  try {
    const file = path.join(temp, 'runtime.cpp');
    fs.writeFileSync(file, cpp);
    execFileSync(compiler, ['-std=c++11', '-Wall', '-Wextra', '-Werror', '-Ilib/WEBSERVER', file, '-o', executable], { cwd: root });
    expect(execFileSync(executable, { encoding: 'utf8' })).toContain('runtime assertions passed');
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
}, 30000);
