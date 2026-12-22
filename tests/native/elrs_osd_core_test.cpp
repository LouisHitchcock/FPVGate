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

    LinkRecovery r;
    assert(!r.due(0) && !r.stopped);
    r.fault(1000);
    assert(r.stopped && !r.due(5999) && r.due(6000));
    r.restarted(false, 6000);                     // could not start: retry in a minute
    assert(r.stopped && !r.due(65999) && r.due(66000));
    r.restarted(true, 66000);
    assert(!r.stopped && r.restarts == 1 && !r.due(70000));
    r.fault(70000);                               // repeat faults back off: 10 s, 20 s, 40 s, 60 s cap
    assert(!r.due(79999) && r.due(80000));
    r.restarted(true, 80000); r.fault(81000); assert(!r.due(100999) && r.due(101000));
    r.restarted(true, 101000); r.fault(102000); assert(!r.due(141999) && r.due(142000));
    r.restarted(true, 142000); r.fault(143000); assert(!r.due(202999) && r.due(203000));
    r.restarted(true, 203000); r.fault(204000); assert(!r.due(263999) && r.due(264000));
    r.restarted(true, 264000);
    r.fault(264000 + 600001);                     // ten quiet minutes reset the backoff
    assert(r.due(264000 + 600001 + 5000) && r.restarts == 6);
    r.cleared();
    assert(!r.stopped && !r.due(UINT32_MAX));
    // Wraps with millis().
    LinkRecovery w; w.fault(0xFFFFF000u); assert(!w.due(0xFFFFFFFFu) && w.due(0xFFFFF000u + 5000u));
    puts("ELRS OSD core: all assertions passed");
}
