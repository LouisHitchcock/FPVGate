#pragma once

#include "config.h"

// Band/channel stepping for the touchscreen's System, Band and Channel buttons.
namespace LcdBands {

// System definitions: { firstBandIdx, bandCount }
static const struct { uint8_t first; uint8_t count; } SYSTEMS[] = {
    { 0, 6 },   // Analog: bands 0-5
    { 6, 8 },   // DJI: bands 6-13
    { 14, 4 },  // HDZero: bands 14-17
    { 18, 4 },  // WalkSnail: bands 18-21
};
static const uint8_t SYSTEM_COUNT = 4;
static const uint8_t BAND_COUNT = 22;
static const uint8_t NONE = 0xFF;

inline uint8_t systemFromBand(uint8_t band) {
    for (uint8_t s = 0; s < SYSTEM_COUNT; s++)
        if (band >= SYSTEMS[s].first && band < SYSTEMS[s].first + SYSTEMS[s].count) return s;
    return 0;
}

// C5 seats only tune C5_MIN_MHZ..C5_MAX_MHZ; RX5808 has no such limit.
inline bool usable(uint16_t freq, bool c5) {
    return freq != 0 && (!c5 || (freq >= C5_MIN_MHZ && freq <= C5_MAX_MHZ));
}

inline bool usable(uint8_t band, uint8_t channel, bool c5) {
    return usable(Config::getFrequencyForBandChannel(band, channel), c5);
}

// First usable channel in a band, or 8 when the band has none.
inline uint8_t firstLCDChannel(uint8_t band, bool c5) {
    for (uint8_t i = 0; i < 8; i++) if (usable(band, i, c5)) return i;
    return 8;
}

// Next usable channel in a band (wrapping), or 0 when it has none.
inline uint8_t nextChannel(uint8_t band, uint8_t channel, int8_t delta, bool c5) {
    for (uint8_t i = 0; i < 8; i++) {
        channel = (uint8_t)((channel + 8 + delta) % 8);
        if (usable(band, channel, c5)) return channel;
    }
    return 0;
}

// First usable band at/after `local` within a system (wrapping), or NONE.
inline uint8_t findBand(uint8_t sys, int16_t local, int8_t step, bool c5) {
    const int16_t count = SYSTEMS[sys].count;
    local = (int16_t)(((local % count) + count) % count);
    for (int16_t i = 0; i < count; i++) {
        const uint8_t band = (uint8_t)(SYSTEMS[sys].first + local);
        if (firstLCDChannel(band, c5) < 8) return band;
        local = (int16_t)((local + step + count) % count);
    }
    return NONE;
}

// Apply button presses to a selection. A new system or band starts on its first
// usable band and channel; systems with nothing the receiver can tune are skipped.
inline void step(int8_t systemDelta, int8_t bandDelta, int8_t channelDelta, bool c5,
                 uint8_t& sys, uint8_t& band, uint8_t& channel) {
    if (systemDelta != 0) {
        int16_t next = (int16_t)(sys + systemDelta);
        for (uint8_t i = 0; i < SYSTEM_COUNT; i++) {
            next = (int16_t)(((next % SYSTEM_COUNT) + SYSTEM_COUNT) % SYSTEM_COUNT);
            const uint8_t found = findBand((uint8_t)next, 0, 1, c5);
            if (found != NONE) {
                sys = (uint8_t)next;
                band = found;
                channel = firstLCDChannel(band, c5);
                break;
            }
            next += systemDelta < 0 ? -1 : 1;
        }
    }
    if (bandDelta != 0) {
        const uint8_t found = findBand(sys, (int16_t)(band - SYSTEMS[sys].first + bandDelta), bandDelta < 0 ? -1 : 1, c5);
        if (found != NONE) {
            band = found;
            channel = firstLCDChannel(band, c5);
        }
    }
    if (channelDelta != 0) channel = nextChannel(band, channel, channelDelta, c5);
}

// A C5 seat stores only its frequency, and many bands share frequencies (all of
// RaceBand is also in DJI, HDZero and WalkSnail). Remember which band was picked
// so System/Band carry on from there instead of falling back to the first match.
// Not saved: after a restart the first match is shown again.
class SeatMemory {
public:
    void remember(uint8_t seat, uint16_t freq, uint8_t band, uint8_t channel) {
        if (seat < 8) seats_[seat] = { freq, band, channel };
    }
    // False when no usable band holds the frequency.
    bool lookup(uint8_t seat, uint16_t freq, uint8_t& sys, uint8_t& band, uint8_t& channel) const {
        if (!usable(freq, true)) return false;
        if (seat < 8 && seats_[seat].freq == freq) {
            band = seats_[seat].band;
            channel = seats_[seat].channel;
            sys = systemFromBand(band);
            return true;
        }
        for (uint8_t b = 0; b < BAND_COUNT; b++) {
            for (uint8_t c = 0; c < 8; c++) {
                if (Config::getFrequencyForBandChannel(b, c) != freq) continue;
                sys = systemFromBand(b);
                band = b;
                channel = c;
                return true;
            }
        }
        return false;
    }

private:
    struct { uint16_t freq; uint8_t band; uint8_t channel; } seats_[8] = {};
};

}  // namespace LcdBands
