/** @jest-environment node */
// Execute the production render/scheduler methods with deterministic radio,
// clock and receiver stubs. This does not claim to simulate ESP-NOW hardware.
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');
const root = path.resolve(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'lib/ELRSBACKPACK/elrs_backpack.cpp'), 'utf8');
const header = fs.readFileSync(path.join(root, 'lib/ELRSBACKPACK/elrs_backpack.h'), 'utf8')
  .replace(/^#pragma once.*$/gm, '').replace(/^#include.*$/gm, '').replace('private:', 'public:');
function method(name) {
  const found = source.match(new RegExp(`\\n(?:void|bool|ElrsOsdCore::Layout|ElrsOsdCore::Stats) ElrsBackpack::${name}\\(`));
  const start = found ? found.index + 1 : -1;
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
#include "elrs_backpack_core.h"
#include "elrs_osd_core.h"
#include "elrs_pilot_osd.h"
using SemaphoreHandle_t = void*;
using portMUX_TYPE = int;
#define portMUX_INITIALIZER_UNLOCKED 0
#define portMAX_DELAY 999
#define pdTRUE 1
#define portENTER_CRITICAL(x) ((void)(x))
#define portEXIT_CRITICAL(x) ((void)(x))
int xSemaphoreTake(void*, int) { return 1; }
void xSemaphoreGive(void*) {}
const int ESP_OK = 0;
std::atomic<uint32_t> ackOk{0}, ackFail{0}, sendErrors{0};
std::atomic<bool> inFlight{false}, failed{false};
int submitted = 0, deinitialized = 0, starts = 0;
bool sendFails = false, startOk = true;
std::vector<std::vector<uint8_t>> wire;
int esp_now_send(const uint8_t*, const uint8_t* bytes, size_t length) {
    ++submitted; wire.emplace_back(bytes, bytes + length); return sendFails ? -1 : 0;
}
void esp_now_unregister_send_cb() {}
void esp_now_unregister_recv_cb() {}
void esp_now_deinit() { ++deinitialized; }
bool due(uint32_t now, uint32_t deadline) { return int32_t(now - deadline) >= 0; }
const int WIFI_IF_STA = 0;
std::vector<std::string> raw;
uint32_t esp_random() { return 4; }
int esp_wifi_80211_tx(int, const void* bytes, int length, bool sequence) {
    assert(sequence); raw.emplace_back((const char*)bytes, length); return 0;
}
class Config {
public:
    int radio = 0;
    int getReceiverRadio() { return radio; }
    std::string names[8] = {"Ann", "", "", "", "", "", "", "Bob"};
    const char* getC5PilotName(uint8_t i) { return names[i].c_str(); }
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
    bool practice = false;
    bool practiceMode() { return practice; }
    uint16_t totalLaps(uint8_t) { return 90; }
    uint32_t best3ConsecMs(uint8_t) { return 25000; }
};
class C5RaceControl {
public:
    struct Status { bool running = false, busy = false; uint32_t timestamp = 0; struct { char name[21] = {}; } roster[8]; };
    Status state;
    Status status() { return state; }
};
${header}
${['racing', 'osdLayout', 'onSoloLap', 'clearSolo', 'sub', 'line', 'frame', 'slotName', 'c5Stats', 'samplePilots', 'sendPilots', 'faultLocked', 'recoverLocked', 'stopLocked', 'stop', 'serviceOsd'].map(method).join('\n')}
// ESP-NOW start is hardware; count attempts instead.
bool ElrsBackpack::startLocked() { ++starts; ready_ = startOk; return ready_; }

std::string screen(const ElrsBackpack& osd) {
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
    ElrsBackpack osd;
    osd.config_ = &config; osd.timer_ = &timer; osd.link_ = &link;
    osd.detector_ = &detector; osd.race_ = &race; osd.networkMutex_ = &config;
    osd.settings_.enabled = osd.settings_.hasUid = osd.settings_.osd = 1; osd.ready_ = true;
    // A crossing arriving before the first polling pass must survive start.
    osd.onSoloLap(100, 500); osd.serviceOsd(0);
    assert(osd.stats_.crossings == 1 && osd.stats_.laps() == 0);
    assert(submitted == 1 && inFlight.load());
    osd.serviceOsd(40); assert(submitted == 1); // must wait for callback
    inFlight = false; osd.serviceOsd(50); assert(submitted == 2);
    // A failed ACK sends the same packet again, a little later each time.
    const std::vector<uint8_t> second = wire.back();
    uint32_t now = 60;
    for (unsigned retry = 1; retry <= 4; ++retry) {
        failed = true; inFlight = false; osd.serviceOsd(now);
        assert(submitted == int(1 + retry) && osd.nextPacket_ == now + 35 * retry);
        now = osd.nextPacket_; osd.serviceOsd(now);
        assert(submitted == int(2 + retry) && wire.back() == second); now += 10;
    }
    // The fifth failure abandons the frame. The wait grows while nothing gets
    // through: 1 s, 2 s, then 5 s.
    for (uint32_t wait : {1000u, 2000u, 5000u, 5000u}) {
        failed = true; inFlight = false; osd.serviceOsd(now);
        assert(osd.count_ == 0 && osd.nextFrame_ == now + wait);
        const int before = submitted;
        osd.serviceOsd(now + wait - 10); assert(submitted == before);
        now += wait; osd.serviceOsd(now);
        assert(submitted == before + 1 && wire.back()[8] == 2);       // from the start: clear
        for (unsigned retry = 1; retry <= 4; ++retry) {
            now += 10; failed = true; inFlight = false; osd.serviceOsd(now);
            now = osd.nextPacket_; osd.serviceOsd(now);
        }
        now += 10;
    }
    // One delivery resets the wait and moves on to the next packet.
    inFlight = false; osd.serviceOsd(now);
    assert(osd.cursor_ == 1 && osd.misses_ == 0 && osd.attempts_ == 0);
    now += 200; osd.serviceOsd(now); assert(inFlight.load());
    // Missing callback: no more sends, but the radio switch is still received.
    const uint32_t stoppedAt = now + 1010;
    const int sent = submitted;
    osd.serviceOsd(stoppedAt); assert(osd.ready_ && osd.sendHeld_ && deinitialized == 0);
    inFlight = false; osd.serviceOsd(stoppedAt + 100); assert(submitted == sent);  // a late callback changes nothing
    osd.onSoloLap(100, 10000); osd.onSoloLap(100, 11000); osd.onSoloLap(100, 12000);
    assert(osd.stats_.best3 == 33000);
    osd.onSoloLap(200, 250); assert(osd.stats_.crossings == 1 && osd.stats_.best3 == 0);
    osd.clearSolo(); assert(osd.stats_.crossings == 0);

    // C5 multi-pilot snapshot selects slot 8 and keeps final results after stop.
    config.radio = 2; race.state.timestamp = 123; race.state.running = true;
    osd.settings_.osdPilot = 7; osd.serviceOsd(stoppedAt + 1000);
    assert(detector.selected == 7 && osd.stats_.laps() == 5 && osd.stats_.best3 == 29000);
    assert(osd.osdRssi_ == 205 && osd.osdEnter_ == 288);
    race.state.running = false; timer.running = false; osd.serviceOsd(stoppedAt + 1010);
    osd.settings_.osdIdle = 0; osd.frame(false);
    assert(screen(osd).find("LAP 5  8.00") != std::string::npos);
    assert(screen(osd).find("BEST 3  29.00") != std::string::npos);
    osd.settings_.osdClearOnStop = 1; osd.frame(false); assert(osd.count_ == 2);
    osd.settings_.osdClearOnStop = 0; osd.settings_.osdIdle = 1;
    osd.settings_.osdLayout = 1; osd.settings_.osdRow = 11; osd.settings_.osdCol = 36;
    osd.frame(false); assert(osd.count_ == 8); assert(screen(osd).find("29.00") != std::string::npos);
    // A monitored, non-racing slot must not leak into the displayed results.
    detector.mask = 1; osd.serviceOsd(stoppedAt + 1020); assert(osd.stats_.crossings == 0 && !osd.osdPilotOk_);
    race.state.timestamp = 0; detector.laps.clear(); osd.serviceOsd(stoppedAt + 1030);
    assert(osd.stats_.crossings == 0);
    osd.settings_.enabled = 0; const int before = submitted; osd.serviceOsd(stoppedAt + 2000); assert(submitted == before);
    assert(due(20, UINT32_MAX - 5) && !due(UINT32_MAX - 5, 20));

    // The link the missing callback stopped restarts after its backoff, never
    // during a race, and reports itself stopped until then.
    osd.settings_.enabled = 1;
    assert(osd.recovery_.stopped && osd.recovery_.stoppedAt == stoppedAt && starts == 0);
    race.state.running = true; osd.serviceOsd(stoppedAt + 5000); assert(starts == 0 && osd.ready_);
    race.state.running = false; race.state.busy = true; osd.serviceOsd(stoppedAt + 5010); assert(starts == 0);
    race.state.busy = false; startOk = false; osd.serviceOsd(stoppedAt + 5020);
    assert(starts == 1 && !osd.ready_ && osd.recovery_.stopped);   // retried in a minute
    osd.serviceOsd(stoppedAt + 34000); assert(starts == 1);
    startOk = true; osd.settings_.osd = 0; osd.apUp_ = true;           // also with the OSD off
    osd.serviceOsd(stoppedAt + 65020);
    assert(starts == 2 && osd.ready_ && !osd.recovery_.stopped && osd.recovery_.restarts == 1 && !osd.sendHeld_);

    // ---- Every pilot's goggles: Ann in slot 1, Bob in slot 8.
    const uint8_t ann[6] = {2, 0, 0, 0, 0, 1}, bob[6] = {2, 0, 0, 0, 0, 2};
    assert(osd.pilots_.set("ann", ann) && osd.pilots_.set("Bob", bob));
    osd.settings_.osdLayout = 0; osd.settings_.osdRow = 3; osd.settings_.osdCol = 1;
    osd.pilots_.enabled = 1; osd.pilotsOn_ = true;
    race.state = C5RaceControl::Status(); detector.mask = 0x81; detector.laps = {200, 10000};
    uint32_t t = stoppedAt + 100000;
    auto run = [&](uint32_t ms) { raw.clear(); for (uint32_t end = t + ms; t < end; t += 10) osd.serviceOsd(t); };
    auto seen = [&](const uint8_t* uid, const char* text) {
        int n = 0;
        for (const std::string& f : raw)
            n += !memcmp(f.data() + 10, uid, 6) && f.find(text) != std::string::npos;
        return n;
    };
    const int single = submitted;
    run(1000);
    assert(seen(ann, "FPVGATE READY") >= 3 && seen(bob, "FPVGATE READY") >= 3 && submitted == single);
    // A queued start has an empty roster: nobody's screen may be cleared.
    race.state.busy = true; run(1000);
    assert(raw.empty());
    race.state.busy = false; race.state.running = true; race.state.timestamp = 500;
    strcpy(race.state.roster[0].name, "Ann"); strcpy(race.state.roster[7].name, "Bob");
    run(1000); assert(seen(ann, "LAP 1  10.00") >= 3 && seen(bob, "LAP 1  10.00") >= 3 && raw.size() <= 10);
    detector.laps.push_back(11000);
    run(120); assert(seen(ann, "LAP 2  11.00") >= 1 && seen(bob, "LAP 2  11.00") >= 1);
    // Kept out of the way of the radio switch: the link itself is never touched.
    assert(submitted == single && osd.ready_ && starts == 2);
    // Finished: the result stays with its pilot. The next heat puts Bob in
    // slot 1 and must not show him Ann's laps; Ann's goggles are cleared.
    race.state.running = false; run(1000); assert(seen(ann, "LAP 2") >= 3);
    // Whatever tick the heat changes on, nobody may see another pilot's laps.
    for (int phase = 0; phase < 8; ++phase) {
        config.names[0] = "Bob"; config.names[7] = "Ann"; run(1010); assert(!seen(bob, "LAP") && !seen(ann, "LAP"));
        config.names[0] = "Ann"; config.names[7] = "Bob"; run(1000); assert(seen(ann, "LAP 2") == 3 && seen(bob, "LAP 2") == 3);
    }
    config.names[0] = "Bob"; config.names[7] = "Cat"; run(1000);
    assert(seen(bob, "FPVGATE READY") >= 3 && !seen(bob, "LAP"));
    int clears = 0;
    for (const std::string& f : raw) if (!memcmp(f.data() + 10, ann, 6)) { ++clears; assert(f.size() == 39 + 20); }
    assert(clears == 3);
    run(3000); assert(raw.empty());          // quiet between races
    // Turning it off blanks the goggles, then stops.
    osd.pilotsOn_ = false; run(1000); assert(seen(bob, "") == 3 && !seen(bob, "FPV") && raw.size() == 3);
    run(1000); assert(raw.empty()); osd.pilotsOn_ = true; run(1000); assert(raw.size() == 3);
    // Practice past 63 laps: the gate's own totals.
    detector.laps.assign(64, 9000); detector.practice = true;
    assert(osd.c5Stats(0).laps() == 89 && osd.c5Stats(0).best3 == 25000);
    // The built-in receiver has one pilot: back to the single display.
    config.radio = 0; osd.settings_.osd = 1; run(1000); run(100); assert(raw.empty() && submitted > single);
    config.radio = 2; osd.settings_.enabled = 0; run(1000); assert(raw.empty());
    puts("production OSD runtime assertions passed");
}
`;
  try {
    const file = path.join(temp, 'runtime.cpp');
    fs.writeFileSync(file, cpp);
    execFileSync(compiler, ['-std=c++11', '-Wall', '-Wextra', '-Werror', '-Ilib/ELRSBACKPACK', file, '-o', executable], { cwd: root });
    expect(execFileSync(executable, { encoding: 'utf8' })).toContain('runtime assertions passed');
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
}, 30000);
