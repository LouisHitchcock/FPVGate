// Multi-pilot goggle OSD: pilot table, send scheduler and the bytes on air.
#include "elrs_osd_core.h"
#include "elrs_pilot_osd.h"
#include <cassert>
#include <cstdio>
#include <map>
#include <string>
#include <vector>
using namespace ElrsPilotOsd;
using Kind = Scheduler::Kind;

// What a goggle backpack does: check the source, then read message by message.
std::vector<std::string> goggles(const uint8_t* frame, size_t size, const uint8_t* uid) {
    std::vector<std::string> payloads;
    if (memcmp(frame + 10, uid, 6)) return payloads;
    const uint8_t* p = frame + HEADER;
    const uint8_t* end = frame + size;
    while (p < end) {
        assert(end - p >= 9 && p[0] == '$' && p[1] == 'X' && p[2] == '<' && p[4] == 0xB6 && p[5] == 0);
        const size_t n = p[6];
        uint8_t sum = 0;
        for (size_t i = 3; i < n + 8; ++i) sum = ElrsOsdCore::crc(sum, p[i]);
        assert(sum == p[n + 8]);
        payloads.emplace_back(reinterpret_cast<const char*>(p + 8), n);
        p += n + 9;
    }
    assert(p == end);
    return payloads;
}

void fill(Scheduler& s, uint32_t now) { for (uint8_t i = 0; i < 8; ++i) s.content(i, 1, now); }
struct Sent { uint32_t at; Kind kind; uint8_t uid; };
std::vector<Sent> run(Scheduler& s, uint32_t from, uint32_t to, uint32_t refresh = 1000, bool ok = true) {
    std::vector<Sent> out;
    for (uint32_t now = from; now != to; now += 10) {
        const Scheduler::Job job = s.next(now);
        if (job.kind == Kind::None) continue;
        out.push_back({now, job.kind, job.uid[5]});
        s.sent(job, ok, now, refresh);
    }
    return out;
}

int main() {
    uint8_t uid[10][6];
    for (uint8_t i = 0; i < 10; ++i) for (uint8_t j = 0; j < 6; ++j) uid[i][j] = j == 5 ? i : 2;

    // ---- table
    Table table;
    assert(table.valid(Table::HEAD) && !table.valid(0) && !table.valid(5));
    assert(table.set("Ann", uid[1]) && table.set("Bob", uid[2]) && table.set("Cat", uid[3]));
    assert(table.find("aNN") && !table.find("An") && !table.find("Anna") && !table.find(""));
    assert(table.set("ann", uid[4]) && table.count == 3 && !memcmp(table.find("Ann")->uid, uid[4], 6));
    assert(table.owner(uid[2]) == table.find("Bob") && !table.owner(uid[1]));
    assert(table.remove("BOB") && !table.remove("Bob") && table.count == 2 && table.find("Cat"));
    assert(table.valid(table.bytes()) && !table.valid(table.bytes() - 1));
    { Table bad = table; bad.pilots[0].uid[0] |= 1; assert(!bad.valid(bad.bytes())); }
    { Table bad = table; bad.pilots[1].name[20] = 'x'; assert(!bad.valid(bad.bytes())); }
    { Table bad = table; bad.count = 33; assert(!bad.valid(bad.bytes())); }
    { Table full;
      for (int i = 0; i < 32; ++i) assert(full.set(std::to_string(i).c_str(), uid[1]));
      assert(!full.set("x", uid[1]) && full.set("31", uid[2]) && full.valid(sizeof(full))); }

    // ---- frame: the worst real screen fits, and goggles with that UID read it
    ElrsOsdCore::View view;
    view.online = view.pilotOk = true; view.rssi = 1023; view.enter = 1020;
    view.stats.crossings = 64; view.stats.last = UINT32_MAX; view.stats.best3 = uint64_t(UINT32_MAX) * 3;
    ElrsOsdCore::Layout column; column.column = true;
    uint8_t body[MAX_BODY], frame[MAX_FRAME];
    for (bool direct : {false, true}) {
        const size_t n = ElrsOsdCore::bundle(body, sizeof(body), ElrsOsdCore::compose(view, column), 11, 36);
        assert(n && n < 200);
        const size_t size = actionFrame(frame, sizeof(frame), uid[7], direct, 0x12345678, body, n);
        assert(size == n + 39 && frame[0] == 0xD0 && frame[24] == 127 && frame[32] == 221 && frame[33] == n + 5);
        assert(!memcmp(frame + 34, "\x18\xFE\x34\x04\x01", 5));
        assert(direct ? !memcmp(frame + 4, uid[7], 6) : frame[4] == 0xFF && frame[9] == 0xFF);
        const auto seen = goggles(frame, size, uid[7]);
        assert(seen.size() == 8 && seen.front() == "\x02" && seen.back() == "\x04");
        assert(seen[4] == std::string("\x03\x0F\x24\0", 4) + "4294967.29");
        assert(goggles(frame, size, uid[6]).empty());    // someone else's
    }
    assert(!actionFrame(frame, sizeof(frame), uid[1], false, 0, body, 0));
    assert(!actionFrame(frame, sizeof(frame), uid[1], false, 0, body, 251));
    assert(!actionFrame(frame, 40, uid[1], false, 0, body, 2));
    assert(!ElrsOsdCore::bundle(body, 60, ElrsOsdCore::compose(view, column), 0, 0));

    // ---- scheduler. Start near the clock wrap.
    const uint32_t t = UINT32_MAX - 3000;
    const uint8_t* none[8] = {};
    const uint8_t* all[8];
    for (int i = 0; i < 8; ++i) all[i] = uid[i];
    { Scheduler s; assert(run(s, t, t + 1000).empty()); s.bind(none, t); assert(run(s, t, t + 1000).empty()); }
    {   // Eight at once: three copies each, spaced, fair, and never too close.
        Scheduler s; s.bind(all, t);
        assert(run(s, t, t + 100).empty());     // nothing before the content is known
        s.bind(all, t); fill(s, t);
        const auto sent = run(s, t, t + 1000);
        std::map<int, int> copies;
        for (size_t i = 0; i < sent.size(); ++i) {
            ++copies[sent[i].uid];
            assert(sent[i].kind == Kind::Screen && (!i || sent[i].at - sent[i - 1].at >= Scheduler::GAP_MS));
        }
        assert(sent.size() == 24 && copies.size() == 8 && sent.back().at - t < 500);
        for (int i = 0; i < 8; ++i) assert(copies[i] == 3 && sent[i].uid == i);
        // Then one refresh per pilot per second.
        assert(run(s, t + 1000, t + 5000).size() == 32 );
        // A lap goes out within one gap, and only for that pilot.
        run(s, t + 5000, t + 5500);
        s.content(4, 99, t + 5500); s.content(4, 99, t + 5500);
        int lap = 0; uint32_t first = 0;
        for (const Sent& x : run(s, t + 5500, t + 5700)) if (x.uid == 4) { if (!lap++) first = x.at; }
        assert(lap >= 3 && first - (t + 5500) <= 40);
    }
    {   // Heat change: moved pilots keep their goggles, one who left is cleared.
        Scheduler s; const uint8_t* a[8] = {uid[1], uid[2], uid[3]}; s.bind(a, t); fill(s, t); run(s, t, t + 500);
        const uint8_t* b[8] = {uid[2], uid[1]}; s.bind(b, t + 500); fill(s, t + 500);
        assert(s.clearing());
        assert(s.slotOf(uid[1]) == 1 && s.slotOf(uid[2]) == 0 && s.slotOf(uid[3]) < 0);
        int clears = 0;
        for (const Sent& x : run(s, t + 500, t + 1000)) if (x.kind == Kind::Clear) { ++clears; assert(x.uid == 3); }
        assert(clears == 3 && !s.clearing());
        for (const Sent& x : run(s, t + 1000, t + 4000)) assert(x.kind == Kind::Screen && x.uid != 3);
        s.bind(b, t + 4000); assert(run(s, t + 4000, t + 4100).size() <= 2);     // unchanged: no burst
        // Back before the clear went out: no clear.
        s.bind(none, t + 5000); s.bind(b, t + 5000); fill(s, t + 5000);
        for (const Sent& x : run(s, t + 5000, t + 6000)) assert(x.kind == Kind::Screen);
    }
    {   // The same UID in two slots shows once.
        Scheduler s; const uint8_t* a[8] = {nullptr, uid[1], uid[1]}; s.bind(a, t); fill(s, t);
        assert(!s.bound(0) && s.bound(1) && !s.bound(2) && run(s, t, t + 500).size() == 3);
    }
    {   // No refresh: three copies, then silence until something changes.
        Scheduler s; s.bind(all, t); fill(s, t);
        assert(run(s, t, t + 5000, 0).size() == 24);
        s.content(2, 7, t + 5000); assert(run(s, t + 5000, t + 6000, 1000).size() == 3);
    }
    {   // Failed sends back off and do not starve the others.
        Scheduler s; s.bind(all, t); fill(s, t); assert(run(s, t, t + 1000, 1000, false).size() <= 40);
        assert(run(s, t + 1000, t + 2000).size() >= 24);
    }
    {   // Test screen: only it for three seconds, then the pilot's own again.
        Scheduler s; const uint8_t* a[8] = {uid[1], uid[2]}; s.bind(a, t); fill(s, t); run(s, t, t + 500);
        s.test(uid[1], t + 500);
        int tests = 0, other = 0;
        for (const Sent& x : run(s, t + 500, t + 3500)) {
            if (x.kind == Kind::Test) { ++tests; assert(x.uid == 1); } else { ++other; assert(x.uid == 2); }
        }
        assert(tests == 6 && other);
        int own = 0;
        for (const Sent& x : run(s, t + 3500, t + 4000)) own += x.kind == Kind::Screen && x.uid == 1;
        assert(own == 3);
        // Not racing: cleared afterwards. Starting another test ends the first.
        s.test(uid[8], t + 4000); s.test(uid[9], t + 4100);
        int cleared8 = 0, cleared9 = 0;
        for (const Sent& x : run(s, t + 4100, t + 9000)) {
            cleared8 += x.kind == Kind::Clear && x.uid == 8; cleared9 += x.kind == Kind::Clear && x.uid == 9;
        }
        assert(cleared8 == 3 && cleared9 == 3);
        s.reset(); assert(run(s, t, t + 1000).empty());
    }
    puts("all assertions passed");
}
