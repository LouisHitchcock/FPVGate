#include "c5racecontrol.h"
#include <cassert>
#include <iostream>
#include <map>

uint64_t g_nowUs = 1000000;
bool failSave = false;
int writes = 0;
static std::map<const RaceHistory*, std::vector<RaceSession>> savedRaces;
RaceHistory::RaceHistory() : storage(nullptr), rssiRecorder(nullptr) { savedRaces[this].clear(); }
uint32_t RaceHistory::latestTimestamp() const {
    uint32_t latest = 0;
    for (const auto& race : savedRaces[this]) if (race.timestamp > latest) latest = race.timestamp;
    return latest;
}
bool RaceHistory::saveRace(const RaceSession& race) {
    ++writes;
    if (failSave) return false;
    savedRaces[this].insert(savedRaces[this].begin(), race);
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
        const auto& saved = savedRaces[&f.history].front();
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
        assert(f.control.status().running); // Wait for pending in-window peaks to close.
        g_nowUs += 500000;
        f.control.update();
        assert(!f.control.status().running && writes == 1);
        assert(std::string(f.control.status().reason) == "heatTime");
        assert(savedRaces[&f.history].front().pilots[1].lapTimes.empty());
    }
    {
        // Finish lap grace: each pilot's first lap after the horn counts and
        // ends their race; the race stops once both have finished.
        Fixture f(0, 1);
        f.config.grace = 20;
        f.start();
        f.pass(0, 1000);
        f.pass(1, 1000);
        g_nowUs = (uint64_t)(f.timer.startMs + 30500) * 1000;
        // The controller has not observed the horn. The detector already
        // knows that this sample-time crossing finishes pilot 0.
        assert(f.detector.requestManualLap(0));
        f.detector.update(millis());
        assert(f.control.status().running && f.detector.finishedMask() == 1);
        g_nowUs += 2000000;
        f.detector.requestManualLap(0);
        f.detector.update(millis());
        f.control.update();
        assert(f.detector.finishedMask() == 1); // later crossings are ignored
        f.pass(1, 3000);                       // pilot 1 finishes, race ends
        assert(!f.control.status().running && writes == 1);
        assert(std::string(f.control.status().reason) == "heatTime");
        const auto& race = savedRaces[&f.history].front();
        assert(race.pilots[0].lapTimes.size() == 2 && race.pilots[1].lapTimes.size() == 2);
    }
    {
        // A pilot who has flown their finish lap is locked out: flying past
        // the gate to a landing spot near it must not add laps while the
        // other pilot is still finishing.
        Fixture f(0, 1);
        f.config.grace = 30;
        f.start();
        f.rfPass(0, 1000); f.rfPass(1, 1000);
        f.rfPass(0, 12000); f.rfPass(1, 1000);
        g_nowUs = (uint64_t)(f.timer.startMs + 33000) * 1000;
        f.rfPass(0, 0);
        assert(f.detector.totalLaps(0) == 3 && f.detector.finishedMask() == 1 && f.control.status().running);
        for (int i = 0; i < 4; ++i) f.rfPass(0, 3000);
        assert(f.detector.totalLaps(0) == 3);
        f.rfPass(1, 2000);
        assert(!f.control.status().running && f.detector.totalLaps(1) == 3);
        assert(savedRaces[&f.history].front().pilots[0].lapTimes.size() == 3);
    }
    {
        // A pilot who never crosses again: the grace limit ends the race.
        Fixture f(0, 1);
        f.config.grace = 20;
        f.start();
        f.pass(0, 1000);
        g_nowUs = (uint64_t)(f.timer.startMs + 31000) * 1000;
        f.control.update();
        f.pass(0, 1000);
        assert(f.control.status().running);
        g_nowUs = (uint64_t)(f.timer.startMs + 49999) * 1000;
        f.control.update(); assert(f.control.status().running);
        g_nowUs = (uint64_t)(f.timer.startMs + 50000) * 1000;
        assert(!f.detector.requestManualLap(1));
        f.rfPass(1, 0);
        assert(f.detector.totalLaps(1) == 0); // Cutoff is exclusive.
        g_nowUs += 500000;
        f.control.update();
        assert(!f.control.status().running && std::string(f.control.status().reason) == "heatTime");
    }
    {
        // A high RSSI peak just before the cutoff can close after it.
        Fixture f(0, 1);
        f.config.grace = 20;
        f.start();
        f.pass(0, 1000);
        g_nowUs = (uint64_t)(f.timer.startMs + 49950) * 1000;
        for (int i = 0; i < 350; ++i) {
            g_nowUs += 1000;
            f.link.samples[0].push_back({(uint16_t)(i < 20 ? 1023 : 0), micros()});
            f.detector.update(millis());
            f.control.update();
        }
        assert(f.control.status().running);
        g_nowUs += 500000;
        f.control.update();
        assert(!f.control.status().running);
        assert(savedRaces[&f.history].front().pilots[0].lapTimes.size() == 2);
    }
    {
        // A lap just before the horn does not end the pilot's race; their
        // next crossing after it does.
        Fixture f(0, 1, 1);
        f.config.grace = 20;
        f.start();
        g_nowUs = (uint64_t)(f.timer.startMs + 29000) * 1000;
        f.pass(0, 0);
        g_nowUs = (uint64_t)(f.timer.startMs + 30100) * 1000;
        f.control.update();
        assert(f.control.status().running && f.detector.finishedMask() == 0);
        f.pass(0, 8000);
        assert(!f.control.status().running);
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
        assert(savedRaces[&f.history].front().pilots[0].name == "Ann");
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
        assert(savedRaces[&f.history].front().pilots.size() == 8);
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
        assert(savedRaces[&f.history].front().pilots.size() == 2);
    }
    {
        g_nowUs = ((uint64_t)UINT32_MAX - 15000) * 1000;
        Fixture f(0, 1);
        f.start();
        f.pass(0, 1000);
        g_nowUs += 29500000;
        f.control.update();
        assert(!f.control.status().running && writes == 1); // millis rollover
        g_nowUs = 1000000;
    }
    {
        Fixture f(0, 0, 1);
        f.config.practiceMode = 1;
        f.start();
        f.pass(0, 1000);
        f.pass(0, 2150000); // Beyond 2^31 microseconds from the start.
        f.pass(0, 2200000); // Beyond the 32-bit micros rollover.
        uint32_t laps[64];
        assert(f.detector.copyLaps(0, laps, 64) == 3);
        assert(laps[0] == 1000 && laps[1] == 2150000 && laps[2] == 2200000);
    }
    {
        Fixture f;
        assert(f.control.requestStartAfterCountdown(1792840000));
        assert(std::string(f.control.takeStateEvent()) == "starting");
        assert(f.control.consumeCountdownRequest());
        f.control.update();
        assert(!f.control.status().running);
        assert(f.control.completeCountdownStart());
        f.control.update();
        assert(f.control.status().running && f.timer.starts == 1);
        assert(!f.control.completeCountdownStart());
        assert(std::string(f.control.takeStateEvent()) == "started");
        // Stop during a later countdown counts too, and the finished race's
        // roster is not taken for the coming one.
        f.pass(0, 1000);
        f.control.requestStop(); f.control.update();
        assert(!f.control.status().running && f.control.status().timestamp);
        assert(f.control.requestStartAfterCountdown(1792840100));
        assert(f.control.status().busy && !f.control.status().timestamp && !f.control.status().roster[0].name[0]);
        f.control.requestStop();
        assert(f.control.completeCountdownStart());
        f.control.update();
        assert(!f.control.status().running);
    }
    {
        // Cancelling from the LCD stops an ELRS countdown on the gate itself.
        Fixture f;
        assert(!f.control.cancelCountdown());
        assert(f.control.requestStartAfterCountdown());
        f.control.takeStateEvent();
        assert(f.control.cancelCountdown());
        assert(std::string(f.control.takeStateEvent()) == "cancelled");
        assert(!f.control.consumeCountdownRequest() && !f.control.status().busy);
        g_nowUs += 20000000;
        f.control.update();
        assert(!f.control.completeCountdownStart()); // a late GO starts nothing
        f.control.update();
        assert(!f.control.status().running && f.timer.starts == 0);
        // A Stop sent before the cancel must not end the next race.
        assert(f.control.requestStartAfterCountdown());
        f.control.requestStop();
        assert(f.control.cancelCountdown());
        f.start();
        assert(!f.control.cancelCountdown() && f.control.status().running);
    }
    {
        // LCD countdown: GO starts it; cancelled or past the ceiling it cannot.
        Fixture f;
        assert(f.control.requestLcdCountdownStart());
        assert(!f.control.consumeCountdownRequest()); // LCD already shows it
        g_nowUs += 10600000;
        f.control.update();
        assert(!f.control.status().running);
        assert(f.control.completeCountdownStart());
        f.control.update();
        assert(f.control.status().running && f.timer.starts == 1);
        f.control.requestStop(); f.control.update();
        assert(f.control.requestLcdCountdownStart());
        assert(f.control.cancelCountdown() && !f.control.completeCountdownStart());
        assert(f.control.requestLcdCountdownStart());
        f.control.takeStateEvent();
        g_nowUs += 13000000;
        f.control.update();
        assert(std::string(f.control.takeStateEvent()) == "startFailed");
        assert(!f.control.status().busy && f.control.status().error[0]);
        assert(!f.control.completeCountdownStart());
        f.control.update();
        assert(!f.control.status().running && f.timer.starts == 1);
    }
    {
        // ELRS reaches its deadline first: the LCD's GO is refused, and the
        // race it would have started is already running.
        Fixture f;
        assert(f.control.requestStartAfterCountdown());
        g_nowUs += 10600000;
        f.control.update();
        assert(f.control.status().running);
        assert(!f.control.completeCountdownStart());
        assert(f.control.status().running && f.timer.starts == 1);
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
        // Mid-race roster join and minimum lap change.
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

    }
    {
        // The detector can keep running ahead of the race controller. It
        // must never count a 65th crossing it cannot include in history.
        Fixture f(0, 0, 3);
        f.start();
        f.pass(1, 1000);
        for (unsigned i = 0; i < 63; ++i) f.pass(0, 1000);
        assert(f.control.status().running && f.detector.totalLaps(0) == 63);
        g_nowUs += 1000000;
        assert(f.detector.requestManualLap(0));
        f.detector.update(millis());
        assert(!f.detector.requestManualLap(0));
        assert(f.detector.totalLaps(0) == 64);
        f.control.update();
        const auto status = f.control.status();
        assert(!status.running && std::string(status.reason) == "lapCapacity");
        assert(writes == 1 && savedRaces[&f.history].size() == 1);
        const auto& saved = savedRaces[&f.history].front();
        assert(saved.pilots[0].lapTimes.size() == 64);
        assert(saved.pilots[1].lapTimes.size() == 1);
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
        assert(writes == 1 && savedRaces[&f.history][0].fastestLap == 4500);
    }
    std::cout << "PASS: C5 gate completion, heat limits, history, retries, idempotency and continued RH passes\n";
}
