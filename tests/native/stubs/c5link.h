// Host C5Link: samples queued by a test and consumed by C5MultiPilot.
#pragma once
#include "config.h"
#include "c5timing.h"
#include <deque>
class C5Link {
public:
    static constexpr uint8_t C5_MAX_PILOTS = 8;
    bool timingCapable = false, timingActive = false;
    uint32_t session = 0;
    std::deque<C5TimingRecord> timingRecords;
    bool timingCoreCapable() const { return timingCapable; }
    bool timingCoreV1() const { return timingActive; }
    uint32_t timingSession() const { return session; }
    bool takeTimingRecord(C5TimingRecord& r) {
        if (timingRecords.empty()) return false;
        r = timingRecords.front(); timingRecords.pop_front(); return true;
    }
    struct Sample { uint16_t value; uint32_t us; };
    std::deque<Sample> samples[C5_MAX_PILOTS];
    bool takeSample(uint8_t i, uint16_t& value, uint32_t& us) {
        if (i >= C5_MAX_PILOTS || samples[i].empty()) return false;
        const auto s = samples[i].front();
        samples[i].pop_front();
        value = s.value;
        us = s.us;
        return true;
    }
};
