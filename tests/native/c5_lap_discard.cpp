// Discarding a lap (RotorHazard style) in C5MultiPilot: the pass stays
// recorded and can be restored, but stops counting. Its time folds into the
// next counted lap; best lap, lap count and the max-laps finish follow.
//
// Built and run by build_lap_discard.ps1 against the real lib/C5LINK sources
// and the host stubs.
#include "c5multipilot.h"
#include <cassert>
#include <cstdio>
#include <vector>

uint64_t g_nowUs = 1000000;

struct Race {
    Config config;
    C5Link link;
    C5MultiPilot multi;
    std::vector<C5LapEvent> events;
    explicit Race(uint8_t maxLaps = 0) {
        config.maxLaps = maxLaps;
        config.raceMask = 1;
        config.frequencies[0] = 5658;
        multi.begin(&config, &link);
        multi.start((uint32_t)(g_nowUs / 1000));
    }
    void pass(uint32_t afterMs) {
        g_nowUs += (uint64_t)afterMs * 1000;
        assert(multi.requestManualLap(0));
        multi.update((uint32_t)(g_nowUs / 1000));
        C5LapEvent e;
        while (multi.takeLap(e)) events.push_back(e);
    }
    std::vector<uint32_t> counted() {
        uint32_t laps[C5MultiPilot::MAX_RACE_LAPS];
        return std::vector<uint32_t>(laps, laps + multi.copyLaps(0, laps, C5MultiPilot::MAX_RACE_LAPS));
    }
    std::vector<uint32_t> raw(uint64_t& discarded) {
        uint32_t laps[C5MultiPilot::MAX_RACE_LAPS];
        return std::vector<uint32_t>(laps, laps + multi.copyRawLaps(0, laps, C5MultiPilot::MAX_RACE_LAPS, &discarded));
    }
};

using V = std::vector<uint32_t>;

int main() {
    {
        // Gate 1, a lap, a double pass 2 s later, then the real end of the lap.
        Race r;
        r.pass(10000); r.pass(10000); r.pass(2000); r.pass(8000);
        assert((r.counted() == V{10000, 10000, 2000, 8000}));
        assert(r.multi.bestLapMs(0) == 2000);

        assert(r.multi.setLapDiscarded(0, 2, true));
        assert((r.counted() == V{10000, 10000, 10000}));
        uint64_t discarded = 0;
        assert((r.raw(discarded) == V{10000, 10000, 2000, 8000}));
        assert(discarded == (1ULL << 2));
        assert(r.multi.bestLapMs(0) == 10000);
        assert(r.multi.totalLaps(0) == 3);

        // Restoring is lossless.
        assert(r.multi.setLapDiscarded(0, 2, false));
        assert((r.counted() == V{10000, 10000, 2000, 8000}));
        assert(r.multi.bestLapMs(0) == 2000);
        assert(!r.multi.setLapDiscarded(0, 9, true));   // no such lap
    }
    {
        // A discarded last pass folds into the next one when it comes, and the
        // lap event carries the lap as it counts.
        Race r;
        r.pass(10000); r.pass(10000); r.pass(2000);
        assert(r.multi.setLapDiscarded(0, 2, true));
        assert((r.counted() == V{10000, 10000}));
        r.pass(9000);
        const C5LapEvent& e = r.events.back();
        assert(e.lap == 3 && e.lapTimeMs == 9000);
        assert(e.countedLap == 2 && e.countedMs == 11000);
        assert((r.counted() == V{10000, 10000, 11000}));
    }
    {
        // A discarded Gate 1 makes the next pass Gate 1.
        Race r;
        r.pass(1500); r.pass(2500); r.pass(10000);
        assert(r.multi.setLapDiscarded(0, 0, true));
        assert((r.counted() == V{4000, 10000}));
        assert(r.multi.bestLapMs(0) == 10000);
    }
    {
        // Max laps 2: Gate 1 + 2 laps finish the pilot. Discarding the
        // finishing lap puts them back in the race.
        Race r(2);
        r.pass(10000); r.pass(10000); r.pass(10000);
        assert(r.multi.finishedMask() == 1);
        assert(!r.multi.requestManualLap(0));
        assert(r.multi.setLapDiscarded(0, 2, true));
        assert(r.multi.finishedMask() == 0);
        r.pass(10000);
        assert(r.multi.finishedMask() == 1);
        assert((r.counted() == V{10000, 10000, 20000}));
    }
    {
        // A stale replacement cannot remove a newer pass. A current edit
        // commits its raw passes and discard marks together.
        Race r;
        r.pass(10000); r.pass(10000); r.pass(2000);
        assert(r.multi.setLapDiscarded(0, 2, true));
        const uint32_t before = r.multi.lapRevision();
        r.pass(8000);
        const C5MultiPilot::LapEdit edited = {{10000, 10000, 2000, 8000}, 1ULL << 2, 0, 4};
        assert(!r.multi.replaceLapEdits(before, &edited, 1));
        assert(r.multi.totalLaps(0) == 3);
        const C5MultiPilot::LapEdit invalidBatch[] = {{{2000}, 0, 0, 1}, {{1000}, 0, 1, 1}};
        assert(!r.multi.replaceLapEdits(r.multi.lapRevision(), invalidBatch, 2));
        assert(r.multi.totalLaps(0) == 3);
        assert(r.multi.replaceLapEdits(r.multi.lapRevision(), &edited, 1));
        uint64_t discarded = 0;
        assert((r.raw(discarded) == V{10000, 10000, 2000, 8000}));
        assert(discarded == (1ULL << 2));
    }
    {
        // Discards only change a running race.
        Race r;
        r.pass(10000); r.pass(10000);
        r.multi.stop();
        assert(!r.multi.setLapDiscarded(0, 1, true));
    }
    puts("c5_lap_discard: all passed");
    return 0;
}
