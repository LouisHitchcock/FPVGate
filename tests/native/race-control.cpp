#include "c5racecontrol.h"
#include <cassert>
#include <iostream>

uint64_t g_nowUs = 1000000;
bool failSave = false;
int writes = 0;
RaceHistory::RaceHistory() : storage(nullptr), rssiRecorder(nullptr) {}
const std::vector<RaceSession>& RaceHistory::getRaces() { return races; }
uint32_t RaceHistory::latestTimestamp() const {
    uint32_t latest = 0;
    for (const auto& race : races) if (race.timestamp > latest) latest = race.timestamp;
    return latest;
}
bool RaceHistory::saveRace(const RaceSession& race) {
    ++writes;
    if (failSave) return false;
    races.insert(races.begin(), race);
    return true;
}

struct Fixture {
    Config config;
    C5Link link;
    C5MultiPilot detector;
    LapTimer timer;
    RaceHistory history;
    C5RaceControl control;
    Fixture(uint8_t maxLaps = 0, uint8_t heat = 0, uint8_t mask = 3) {
        failSave = false;
        writes = 0;
        config.maxLaps = maxLaps;
        config.heat = heat;
        config.raceMask = mask;
        detector.begin(&config, &link);
        control.begin(&config, &timer, &detector, &history);
    }
    void start() {
        assert(control.requestStart(1792840000));
        control.update();
        assert(control.status().running);
        assert(!control.requestStart());
    }
    void pass(uint8_t slot, uint32_t afterMs = 10000) {
        g_nowUs += (uint64_t)afterMs * 1000;
        assert(detector.requestManualLap(slot));
        detector.update(millis());
        control.update();
    }
    void rfPass(uint8_t slot, uint32_t afterMs) {
        g_nowUs += (uint64_t)afterMs * 1000;
        for (int i = 0; i < 360; ++i) {
            g_nowUs += 1000;
            link.samples[slot].push_back({(uint16_t)(i < 20 ? 1023 : 0), micros()});
            detector.update(millis());
        }
        control.update();
    }
};

int main() {
    {
        Fixture f;
        f.detector.setPassStream(true);
        for (int i = 0; i < 20; ++i) {
            g_nowUs += 1000;
            f.link.samples[0].push_back({120, micros()});
            f.detector.update(millis());
        }
        f.rfPass(0, 10);
        C5EdgeEvent enter, exit;
        C5Pass pass;
        assert(f.detector.takeEdge(enter) && enter.entering);
        assert(f.detector.takeEdge(exit) && !exit.entering);
        assert(enter.raw >= 4 * enter.threshold && exit.raw <= 4 * exit.threshold);
        assert(f.detector.takePass(pass) && pass.frequency == enter.frequency);
        assert(pass.enterUs == enter.us && pass.exitUs == exit.us);
        assert(pass.floorRaw > 0 && pass.floorRaw < pass.peak);
        assert(pass.crossingUs >= enter.us && pass.crossingUs <= exit.us);
        assert(f.detector.takePeakHold(0) == exit.peak);
        assert(f.detector.takeRhPeak(0).value == exit.peak);
        assert(f.detector.takeV1Peak(0).value == exit.peak);
        assert(!f.detector.takeV1Peak(0).lastUs);
    }
    {
        Fixture f(2);
        f.start();
        f.pass(0, 1000); // Gate 1
        f.pass(1, 1000);
        assert(f.detector.finishedMask() == 0);
        f.pass(0);
        f.pass(0);
        assert(f.control.status().running); // slower pilot still racing
        uint32_t laps[64];
        assert(f.detector.copyLaps(0, laps, 64) == 3);
        assert(!f.detector.requestManualLap(0)); // already finished
        assert(f.detector.copyLaps(0, laps, 64) == 3);
        f.pass(1);
        f.pass(1);
        const auto s = f.control.status();
        assert(!s.running && !s.busy && s.savedTimestamp && !s.saveFailed);
        assert(std::string(s.reason) == "maxLaps");
        assert(f.timer.stops == 1 && writes == 1);
        const auto& saved = f.history.getRaces().front();
        assert(saved.pilots.size() == 2 && saved.pilots[0].lapTimes.size() == 3);
        assert(saved.pilots[1].lapTimes.size() == 3);
        assert(saved.lapTimes == saved.pilots[0].lapTimes);
        assert(saved.fastestLap == 10000 && saved.medianLap == 10500);
        assert(saved.trackId == 42 && saved.totalDistance == 200);
        f.control.requestStop(); f.control.update();
        f.control.update();
        assert(writes == 1 && f.timer.stops == 1);
    }
    {
        Fixture f(1, 0, 1);
        f.start();
        f.pass(0, 1000);
        assert(f.control.status().running);
        f.pass(0);
        assert(!f.control.status().running && writes == 1);
    }
    {
        Fixture f(0, 1);
        f.start();
        f.pass(0, 1000);
        f.config.heat = 0; // changing settings doesn't extend this heat
        g_nowUs = (uint64_t)(f.timer.startMs + 29999) * 1000;
        f.control.update(); assert(f.control.status().running);
        g_nowUs += 1000;
        f.control.update();
        assert(!f.control.status().running && writes == 1);
        assert(std::string(f.control.status().reason) == "heatTime");
        assert(f.history.getRaces().front().pilots[1].lapTimes.empty());
    }
    {
        Fixture f;
        f.start();
        f.pass(0);
        f.config.names[0] = "Changed";
        g_nowUs += 3600000000ULL;
        f.control.update(); assert(f.control.status().running); // unlimited
        failSave = true;
        f.control.requestStop(); f.control.update();
        assert(f.control.status().saveFailed && !f.control.status().savedTimestamp);
        assert(!f.control.requestStart()); // protect unsaved race
        assert(!f.control.requestClear());
        failSave = false;
        f.control.requestStop(); f.control.update();
        assert(!f.control.status().saveFailed && writes == 2 && f.timer.stops == 1);
        assert(f.history.getRaces().front().pilots[0].name == "Ann");
        const auto previous = f.control.status().savedTimestamp;
        f.start();
        assert(f.control.status().timestamp > previous); // same supplied second
        f.control.requestStop(); f.control.update();
        assert(f.control.requestClear()); f.control.update();
        assert(f.detector.racerMask() == 0 && f.control.status().timestamp == 0);
    }
    {
        Fixture f;
        f.start();
        f.control.requestStop(); f.control.update();
        assert(writes == 0 && !f.control.status().savedTimestamp); // no passes
    }
    {
        Fixture f;
        assert(f.control.requestStart());
        f.control.requestStop(); // stop while start is still queued
        f.control.update();
        assert(!f.control.status().running && f.timer.starts == 1 && f.timer.stops == 1);
    }
    {
        Fixture f(64);
        assert(!f.control.requestStart()); // cannot silently truncate target laps
        f.config.maxLaps = 0; f.config.raceMask = 0;
        assert(!f.control.requestStart());
    }
    {
        Fixture f(1, 0, 255);
        for (uint8_t slot = 0; slot < 8; ++slot) f.config.frequencies[slot] = 5658 + slot * 20;
        f.start();
        for (uint8_t slot = 0; slot < 8; ++slot) f.pass(slot, 1000);
        f.config.maxLaps = 50; // this race retains its starting limit
        for (uint8_t slot = 0; slot < 7; ++slot) {
            f.pass(slot);
            assert(f.control.status().running);
        }
        f.pass(7);
        assert(!f.control.status().running && writes == 1);
        assert(f.history.getRaces().front().pilots.size() == 8);
    }
    {
        Fixture f(1);
        f.config.frequencies[2] = 5732; // observer, not a racer
        f.start();
        f.rfPass(0, 1000);
        uint32_t laps[64];
        assert(f.detector.copyLaps(0, laps, 64) == 1);
        f.rfPass(0, 500); // rejected by minimum lap
        assert(f.detector.copyLaps(0, laps, 64) == 1);
        f.config.minLap = 5000; // frozen at the starting 2000 ms
        f.rfPass(0, 3000);
        assert(f.detector.copyLaps(0, laps, 64) == 2);
        f.rfPass(0, 3000); // finished racers cannot gain extra RF laps either
        assert(f.detector.copyLaps(0, laps, 64) == 2);
        f.rfPass(2, 3000);
        assert(f.control.status().running); // observer never completes roster
        f.rfPass(1, 3000);
        f.rfPass(1, 3000);
        assert(!f.control.status().running && writes == 1);
        assert(f.history.getRaces().front().pilots.size() == 2);
    }
    {
        g_nowUs = ((uint64_t)UINT32_MAX - 15000) * 1000;
        Fixture f(0, 1);
        f.start();
        f.pass(0, 1000);
        g_nowUs += 29000000;
        f.control.update();
        assert(!f.control.status().running && writes == 1); // millis rollover
        g_nowUs = 1000000;
    }
    {
        Fixture f(1, 0, 1);
        f.detector.setPassStream(true); // RH owns its own race/limits.
        f.start();
        f.rfPass(0, 1000); // Gate 1
        f.rfPass(0, 5000); // completes the local gate race
        assert(!f.control.status().running && writes == 1);
        f.rfPass(0, 5000); // RH must still get passes after local completion
        C5Pass pass;
        unsigned count = 0;
        while (f.detector.takePass(pass)) { assert(pass.pilot == 0); ++count; }
        assert(count == 3);
        assert(writes == 1); // no extra local history record
    }
    {
        Fixture f(1, 0, 1);
        f.config.persistOk = false;
        assert(f.control.requestStart());
        f.control.update();
        assert(!f.control.status().running);
        assert(f.config.persistCalls == 1);
        assert(f.control.status().error != nullptr);
        assert(writes == 0);
    }
    {
        Fixture f(0, 0, 1);
        f.config.minLap = 60000;
        f.start();
        f.pass(0, 1); // Manual Gate 1 is allowed 1 ms after start as well.
        uint32_t laps[64];
        assert(f.detector.copyLaps(0, laps, 64) == 1 && laps[0] == 1);
    }
    // Gate 1 must accept an RF pass immediately after GO even with a very
    // large minimum lap. Only subsequent completed laps are time-filtered.
    for (uint8_t mask : {uint8_t(1), uint8_t(255)}) {
        Fixture f(0, 0, mask);
        f.config.minLap = 60000;
        f.start();
        f.rfPass(0, 1);
        uint32_t laps[64];
        assert(f.detector.copyLaps(0, laps, 64) == 1);
        assert(laps[0] > 0 && laps[0] < 100);
        f.rfPass(0, 1000);
        assert(f.detector.copyLaps(0, laps, 64) == 1);
        f.rfPass(0, 61000);
        assert(f.detector.copyLaps(0, laps, 64) == 2);
    }
    {
        // Explicit discard escapes a saveFailed lockout without reboot.
        Fixture f;
        f.start();
        f.pass(0);
        failSave = true;
        f.control.requestStop(); f.control.update();
        assert(f.control.status().saveFailed && !f.control.requestStart() && !f.control.requestClear());
        assert(f.control.requestDiscard());
        f.control.update();
        assert(!f.control.status().saveFailed && !f.control.status().busy && f.control.status().timestamp == 0);
        assert(f.control.requestStart());
    }
    {
        // Mid-race lap deletion (merge middle, trailing drop, Gate 1 drop) and un-finish.
        Fixture f(2, 0, 3);
        f.start();
        f.pass(0, 1000);   // G1 = 1000
        f.pass(0, 10000);  // L1 = 10000
        f.pass(0, 12000);  // L2 = 12000 -> finished (2 laps)
        uint32_t laps[64];
        assert(f.detector.copyLaps(0, laps, 64) == 3);
        assert(f.detector.finishedMask() == 1);
        // Merge L1 into L2 -> G1=1000, L1=22000, pilot no longer finished!
        assert(f.detector.deleteLap(0, 1, true));
        assert(f.detector.copyLaps(0, laps, 64) == 2);
        assert(laps[0] == 1000 && laps[1] == 22000);
        assert(!f.detector.allFinished());
        // Drop trailing lap
        assert(f.detector.deleteLap(0, 1, false));
        assert(f.detector.copyLaps(0, laps, 64) == 1 && laps[0] == 1000);
        // Drop Gate 1
        assert(f.detector.deleteLap(0, 0, false));
        assert(f.detector.copyLaps(0, laps, 64) == 0);
        assert(!f.detector.deleteLap(0, 0, false));
    }
    {
        // Mid-race roster join + minLap change + streaming RSSI recalculation.
        Fixture f(0, 0, 1);
        f.config.minLap = 2000;
        f.start();
        // Enable pilot 1 mid-race
        f.config.frequencies[1] = 5695;
        f.config.raceMask = 3;
        f.config.minLap = 5000;
        f.detector.setMinLapMs(5000);
        f.detector.updateLiveRoster();
        assert(f.control.requestSyncRoster());
        f.control.update();
        assert(f.control.consumeSyncNotice());
        assert(f.control.status().roster[1].frequency == 5695);

        // Stream synthetic 20ms RSSI frames for slot 0:
        // Pass 1 peak @ 1000ms, Pass 2 peak @ 4000ms (delta 3s < 5s minLap -> filtered!),
        // Pass 3 peak @ 9000ms (delta 8s > 5s minLap -> kept!).
        struct SyntheticStream {
            static bool stream(bool (*onFrame)(uint32_t, const uint8_t[8], void*), void* ctx, void*) {
                for (uint32_t ms = 20; ms <= 10000; ms += 20) {
                    uint8_t vals[8] = {30, 30, 30, 30, 30, 30, 30, 30};
                    if (ms >= 940 && ms <= 1060) vals[0] = (ms == 1000) ? 140 : 100;
                    else if (ms >= 3940 && ms <= 4060) vals[0] = (ms == 4000) ? 140 : 100;
                    else if (ms >= 8940 && ms <= 9060) vals[0] = (ms == 9000) ? 140 : 100;
                    if (!onFrame(ms, vals, ctx)) return false;
                }
                return true;
            }
        };
        assert(f.detector.applyRecalculatedFrames(SyntheticStream::stream, nullptr, 0));
        uint32_t laps[64];
        const uint8_t n = f.detector.copyLaps(0, laps, 64);
        assert(n == 2);
        assert(laps[0] == 1000);
        assert(laps[1] == 8000);

        // Lower minLap to 2000ms and recalculate again -> now all 3 passes count!
        f.detector.setMinLapMs(2000);
        assert(f.detector.applyRecalculatedFrames(SyntheticStream::stream, nullptr, 0));
        assert(f.detector.copyLaps(0, laps, 64) == 3);
        assert(laps[0] == 1000 && laps[1] == 3000 && laps[2] == 5000);
    }
    {
        // Practice Mode: skips countdown, ignores maxLaps/heat limit, rolls past 64 laps
        // with zero RAM growth while keeping Gate 1 + bestLap/best3, does not auto-save
        // on Stop, and supports optional Save Practice Session or immediate next Start.
        Fixture f(3, 1, 1); // maxLaps=3, heat=30s — Practice Mode must ignore both!
        f.config.practiceMode = 1;
        writes = 0;
        // requestStartAfterCountdown starts immediately without countdown delay!
        assert(f.control.requestStartAfterCountdown(5000));
        f.control.update();
        assert(f.control.status().running && f.control.status().practiceMode);
        assert(!f.control.consumeCountdownRequest());
        // Fly Gate 1 + 70 laps (> MAX_RACE_LAPS = 64) and well past 30s heat limit!
        f.pass(0, 1200); // Gate 1 = 1200ms
        for (int lap = 1; lap <= 70; ++lap) {
            const uint32_t ms = (lap == 10) ? 4500u : (lap >= 20 && lap <= 22) ? 5000u : 8000u;
            f.pass(0, ms);
        }
        assert(f.control.status().running); // never auto-stopped on maxLaps or heatTime
        assert(f.detector.totalLaps(0) == 71); // Gate 1 + 70 laps
        assert(f.detector.bestLapMs(0) == 4500);
        assert(f.detector.best3ConsecMs(0) == 15000); // laps 20,21,22 = 3 * 5000ms
        uint32_t laps[64];
        assert(f.detector.copyLaps(0, laps, 64) == 64);
        assert(laps[0] == 1200); // Gate 1 preserved!
        assert(laps[63] == 8000); // Latest lap in slot 63

        // Stop does NOT auto-save to history, sets practiceUnsaved=true
        f.control.requestStop(); f.control.update();
        assert(!f.control.status().running && !f.control.status().busy);
        assert(!f.control.status().saveFailed && f.control.status().practiceUnsaved);
        assert(writes == 0);

        // Optional Save Practice Session persists history and clears practiceUnsaved
        assert(f.control.requestSavePractice());
        f.control.update();
        assert(!f.control.status().busy && !f.control.status().saveFailed && !f.control.status().practiceUnsaved);
        assert(writes == 1 && f.history.getRaces()[0].fastestLap == 4500);
    }
    std::cout << "PASS: C5 gate completion, heat limits, history, retries, idempotency and continued RH passes\n";
}
