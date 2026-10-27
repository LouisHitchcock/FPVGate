#pragma once
#include <stdint.h>
struct C5TimingRecord {
    uint8_t kind = 0, pilot = 0, sequence = 0, flags = 0;
    uint32_t timeUs = 0, firstUs = 0, lastUs = 0, currentUs = 0;
    uint16_t peak = 0, current = 0, clips = 0;
    uint8_t level = 0, gain = 0, estimator = 0;
};
