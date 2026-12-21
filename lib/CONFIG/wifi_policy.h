#pragma once
#include <stdint.h>

namespace GateWifi {
// Target overrides require supply, module and antenna/EIRP qualification.
#ifndef FPVGATE_VALIDATED_TX_QDBM
#define FPVGATE_VALIDATED_TX_QDBM 44
#endif
constexpr int levels[] = {20, 34, 44, 52, 56, 60, 66, 72, 80};
constexpr int limit = FPVGATE_VALIDATED_TX_QDBM;
static_assert(limit == 44 || limit == 52 || limit == 56 || limit == 60 ||
              limit == 66 || limit == 72 || limit == 80, "Invalid board ceiling");

// IDF uses non-integral quarter-dBm buckets for nominal 8 and 16 dBm.
inline int nominalDbm(int q) {
    return q / 4;
}

// Regions set the transmit power; there is deliberately no user override.
// Values are driver ceilings in quarter-dBm, not measured radiated power.
// Choosing the correct region is the user's responsibility.
enum Region : uint8_t { Worldwide, UkEu, Us, AuNz, RegionCount };
struct RegionInfo { const char* id; const char* label; int qdbm; };
constexpr RegionInfo regions[RegionCount] = {
    {"worldwide", "Worldwide", 66},
    {"uk-eu", "UK / EU", 72},
    {"us", "US", 80},
    {"au-nz", "AU / NZ", 80},
};

inline int regionFromId(const char* id) {
    if (!id) return -1;
    for (int i = 0; i < RegionCount; ++i) {
        const char *a = id, *b = regions[i].id;
        while (*a && *a == *b) ++a, ++b;
        if (!*a && !*b) return i;
    }
    return -1;
}

// The board ceiling wins: an untested board stays at its validated limit.
inline int regionPower(unsigned region) {
    int q = regions[region < RegionCount ? region : Worldwide].qdbm;
    return q < limit ? q : limit;
}

// Stored in a zeroed reserved byte with marker 0x5 in the high nibble, so an
// unmarked byte from older firmware reads as Worldwide.
inline unsigned decodeRegion(uint8_t stored) {
    return (stored & 0xf0) == 0x50 && (stored & 15) < RegionCount ? stored & 15 : Worldwide;
}
inline uint8_t encodeRegion(unsigned region) { return 0x50 | (region & 15); }

// Config word: profile, channel, awake, legacy power index, adaptive telemetry.
// Power now comes from the region. New words store index 2 (11 dBm) so a
// downgrade to firmware that still reads the index keeps the old default.
constexpr unsigned legacyPowerBits = 2u << 7;
inline bool valid(unsigned word) {
    if (word <= 1) return true;
    unsigned index = (word >> 7) & 15;
    return word < 4096 && (word & 3) == 2 && ((word >> 2) & 15) <= 11 &&
           index < sizeof(levels)/sizeof(*levels);
}
struct Policy {
    unsigned word;
    explicit Policy(unsigned value = 0) : word{valid(value) ? value : 0} {}
    int channel() const { return word == 0 ? 6 : (word >> 2) & 15; }
    bool awake() const { return word == 1 || (word & 64); }
    bool adaptive() const { return word == 1 || (word & 2048); }
};

struct Survey {
    unsigned cost[12] = {};
    void add(int ch, int dbm) {
        if (ch < 1 || ch > 14) return;
        int weight = dbm > -50 ? 32 : dbm > -65 ? 12 : dbm > -80 ? 4 : 1;
        for (int c = 1; c <= 11; ++c) {
            int distance = c > ch ? c - ch : ch - c;
            if (distance < 5) cost[c] += (5 - distance) * weight;
        }
    }
    int best() const {
        int result = 6;
        for (int c = 1; c <= 11; c += 5)
            if (cost[c] < cost[result]) result = c;
        return result;
    }
};

struct Recovery {
    enum Action { Wait, Retry, Hotspot };
    uint32_t since = 0, last = 0, interval = 8000;
    bool established = false, online = false;
    Action tick(uint32_t now, bool connected, bool racing, bool authFailure) {
        if (connected) {
            online = established = true;
            return Wait;
        }
        if (online) {
            online = false;
            since = last = now;
            interval = 2000;
        }
        if (racing) return Wait;
        if (now - since >= (established ? 120000u : 45000u)) return Hotspot;
        if (now - last < interval || (authFailure && now - last < 15000)) return Wait;
        last = now;
        interval = interval >= 8000 ? 16000 : interval * 2;
        return Retry;
    }
};
}
