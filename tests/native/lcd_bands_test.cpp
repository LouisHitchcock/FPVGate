// System/Band/Channel stepping on the touchscreen, against config.cpp's own table.
#include <cassert>
#include <cstdint>
#include <iostream>
#include <set>
#include "lcd_bands.h"
#include "freq_table.inc"

uint16_t Config::getFrequencyForBandChannel(uint8_t b, uint8_t c) { return b < 22 && c < 8 ? freqLookup[b][c] : 0; }

using namespace LcdBands;

int main() {
    for (int dir = -1; dir <= 1; dir += 2) {
        // One press per system, each reading the seat back as the firmware does.
        SeatMemory seats;
        uint16_t freq = 5658;
        std::set<uint8_t> seen;
        for (int i = 0; i < SYSTEM_COUNT; i++) {
            uint8_t sys, band, ch;
            assert(seats.lookup(2, freq, sys, band, ch));
            step((int8_t)dir, 0, 0, true, sys, band, ch);
            freq = Config::getFrequencyForBandChannel(band, ch);
            seats.remember(2, freq, band, ch);
            seen.insert(sys);
        }
        assert(seen.size() == SYSTEM_COUNT);
    }
    int channels = 0;
    for (uint8_t b = 0; b < BAND_COUNT; b++) for (uint8_t c = 0; c < 8; c++) {
        const uint16_t f = Config::getFrequencyForBandChannel(b, c);
        if (!usable(f, true)) continue;
        SeatMemory seats;
        seats.remember(0, f, b, c);
        uint8_t sys, band, ch;
        assert(seats.lookup(0, f, sys, band, ch) && band == b && ch == c && sys == systemFromBand(b));
        assert(seats.lookup(1, f, sys, band, ch) && Config::getFrequencyForBandChannel(band, ch) == f); // other seats unaffected
        channels++;
    }
    // A frequency changed elsewhere (web page) drops the remembered band.
    SeatMemory seats;
    uint8_t sys, band, ch;
    seats.remember(0, 5658, 18, 0);
    assert(seats.lookup(0, 5740, sys, band, ch) && band == 3 && ch == 0);
    assert(!seats.lookup(0, 5925, sys, band, ch) && !seats.lookup(0, 0, sys, band, ch)); // C5 cannot tune these
    // Every band in a system is reachable, and channel steps skip empty slots.
    for (uint8_t s = 0; s < SYSTEM_COUNT; s++) {
        sys = s; band = SYSTEMS[s].first; ch = 0;
        std::set<uint8_t> bands;
        for (int i = 0; i < SYSTEMS[s].count; i++) { step(0, 1, 0, true, sys, band, ch); bands.insert(band); assert(sys == s && usable(band, ch, true)); }
        assert(bands.size() == SYSTEMS[s].count);
    }
    sys = 1; band = 7; ch = 2;
    step(0, 0, 1, true, sys, band, ch); assert(ch == 7);
    step(0, 0, 1, true, sys, band, ch); assert(ch == 0);
    std::cout << "LCD band tests passed (" << channels << " channels)\n";
}
