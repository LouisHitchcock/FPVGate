#pragma once

// Independent, host-testable race accounting and MSPv2 wire encoder.
// Feature proposed by renanbsantos in LouisHitchcock/FPVGate#21.
#include <stdint.h>
#include <stddef.h>
#include <string.h>

namespace ElrsOsdCore {
struct Stats {
    uint32_t crossings = 0;
    uint32_t last = 0;
    uint32_t recent[3] = {};
    uint64_t best3 = 0;

    void add(uint32_t ms) {
        last = ms;
        // Crossing zero is Gate 1, never part of a three-lap result.
        if (crossings) {
            recent[(crossings - 1) % 3] = ms;
            if (crossings >= 3) {
                const uint64_t sum = uint64_t(recent[0]) + recent[1] + recent[2];
                if (!best3 || sum < best3) best3 = sum;
            }
        }
        ++crossings;
    }
    uint32_t laps() const { return crossings ? crossings - 1 : 0; }
};

inline uint8_t crc(uint8_t value, uint8_t byte) {
    value ^= byte;
    for (unsigned i = 0; i < 8; ++i)
        value = value & 0x80 ? uint8_t((value << 1) ^ 0xD5) : uint8_t(value << 1);
    return value;
}

inline size_t packet(uint8_t* out, size_t capacity, const uint8_t* payload, size_t length) {
    if (length > 54 || capacity < length + 9 || (!payload && length)) return 0;
    const uint8_t header[] = {'$', 'X', '<', 0, 0xB6, 0, uint8_t(length), 0};
    memcpy(out, header, sizeof(header));
    if (length) memcpy(out + 8, payload, length);
    uint8_t checksum = 0;
    for (size_t i = 3; i < length + 8; ++i) checksum = crc(checksum, out[i]);
    out[length + 8] = checksum;
    return length + 9;
}

inline size_t text(uint8_t* out, uint8_t row, uint8_t col, const char* value) {
    if (row >= 18 || col >= 50) return 0;
    out[0] = 3; out[1] = row; out[2] = col; out[3] = 0;
    size_t n = 0;
    while (value[n] && n < size_t(50 - col)) {
        const char c = value[n];
        out[4 + n++] = c >= 'a' && c <= 'z' ? c - ('a' - 'A') : c;
    }
    return 4 + n;
}

// Both layouts reserve space for idle status plus retained race results.
inline bool position(unsigned row, unsigned col, unsigned layout) {
    return layout <= 1 && row <= (layout ? 11u : 13u) && col <= (layout ? 36u : 18u);
}
} // namespace ElrsOsdCore
