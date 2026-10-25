#include "elrs_osd_core.h"
#include <assert.h>
#include <stdio.h>
#include <limits.h>

using namespace ElrsOsdCore;
int main() {
    Stats s;
    s.add(1); // A very short holeshot must not become a lap or win best-three.
    assert(s.crossings == 1 && s.laps() == 0 && s.best3 == 0);
    s.add(10000); s.add(11000);
    assert(s.best3 == 0 && s.laps() == 2);
    s.add(12000); assert(s.best3 == 33000);
    s.add(9000); assert(s.best3 == 32000);
    s.add(8000); assert(s.best3 == 29000);
    // No 200-lap eviction, count wrap or lost all-time best.
    for (unsigned i = 0; i < 10000; ++i) s.add(20000);
    assert(s.laps() == 10005 && s.best3 == 29000 && s.last == 20000);
    s = {}; s.add(1000);
    for (unsigned i = 0; i < 3; ++i) s.add(UINT32_MAX);
    assert(s.best3 == uint64_t(UINT32_MAX) * 3);
    s = {}; assert(s.laps() == 0 && s.crossings == 0 && s.best3 == 0);

    uint8_t out[80] = {}, payload[54] = {};
    const uint8_t clear[] = {2};
    const uint8_t golden[] = {'$', 'X', '<', 0, 0xB6, 0, 1, 0, 2, 0x5E};
    assert(packet(out, sizeof(out), clear, 1) == sizeof(golden));
    assert(memcmp(out, golden, sizeof(golden)) == 0);
    assert(packet(out, 9, clear, 1) == 0);
    assert(packet(out, sizeof(out), payload, 55) == 0);
    assert(packet(out, sizeof(out), nullptr, 1) == 0);
    assert(text(payload, 18, 0, "BAD") == 0);
    assert(text(payload, 0, 50, "BAD") == 0);
    assert(text(payload, 17, 49, "ab") == 5);
    assert(payload[0] == 3 && payload[1] == 17 && payload[2] == 49 && payload[3] == 0 && payload[4] == 'A');
    assert(text(payload, 0, 0, "abc XYZ") == 11);
    assert(memcmp(payload + 4, "ABC XYZ", 7) == 0);
    const char* full = "123456789012345678901234567890123456789012345678901234567890";
    assert(text(payload, 0, 0, full) == 54);
    assert(packet(out, sizeof(out), payload, 54) == 63);
    assert(position(13, 18, 0) && !position(14, 18, 0) && !position(13, 19, 0));
    assert(position(11, 36, 1) && !position(12, 36, 1) && !position(11, 37, 1));
    assert(!position(0, 0, 2));
    puts("ELRS OSD core: all assertions passed");
}
