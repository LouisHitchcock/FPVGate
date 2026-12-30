#include "../../lib/CONFIG/wifi_policy.h"
#include <cassert>
using namespace GateWifi;

int main() {
    assert(Policy().channel() == 6);
    assert(Policy(1).awake() && Policy(1).adaptive() && Policy(1).channel() == 0);
    assert(!valid(3) && !valid(0xffff) && !valid(2 | (12 << 2)));
    // Saved Custom words keep any legacy power index; power ignores it.
    assert(valid(2 | (8 << 7)) && !valid(2 | (9 << 7)));
    assert(valid(2 | legacyPowerBits));
    for (unsigned n = 0; n <= 65535; ++n) {
        Policy policy(n);
        assert(policy.channel() <= 11);
        if (!valid(n)) assert(policy.word == 0);
    }
    // Regions: the board ceiling always wins and unknown bytes read as Worldwide.
    assert(decodeRegion(0) == Worldwide && decodeRegion(0xff) == Worldwide);
    assert(decodeRegion(0x54) == Worldwide && decodeRegion(0x60 | UkEu) == Worldwide);
    for (unsigned r = 0; r < RegionCount; ++r) {
        assert(decodeRegion(encodeRegion(r)) == r);
        assert(regionFromId(regions[r].id) == int(r));
        assert(regionPower(r) <= limit && regionPower(r) <= regions[r].qdbm);
    }
    assert(regionFromId("") < 0 && regionFromId("uk") < 0 && regionFromId("UK-EU") < 0 &&
           regionFromId("us ") < 0 && regionFromId(nullptr) < 0);
    assert(nominalDbm(regions[Worldwide].qdbm) == 16 && nominalDbm(regions[UkEu].qdbm) == 18 &&
           nominalDbm(regions[Us].qdbm) == 20 && nominalDbm(regions[AuNz].qdbm) == 20);
#if FPVGATE_VALIDATED_TX_QDBM == 80
    assert(regionPower(Worldwide) == 66 && regionPower(UkEu) == 72 && regionPower(Us) == 80);
#else
    for (unsigned r = 0; r < RegionCount; ++r) assert(regionPower(r) == 44);
#endif
    Survey survey;
    assert(survey.best() == 6);
    survey.add(5, -45);
    survey.add(1, -82);
    assert(survey.best() == 11 && survey.cost[6] > survey.cost[1]);
    survey.add(12, -45);
    assert(survey.best() == 1);
    Recovery r;
    assert(r.tick(7999, false, false, false) == Recovery::Wait);
    assert(r.tick(8000, false, false, false) == Recovery::Retry);
    assert(r.tick(45000, false, false, false) == Recovery::Hotspot);
    assert(r.tick(45001, true, false, false) == Recovery::Wait);
    assert(r.tick(50000, false, false, false) == Recovery::Wait);
    assert(r.tick(52000, false, false, true) == Recovery::Wait);
    assert(r.tick(65000, false, false, true) == Recovery::Retry);
    assert(r.tick(170000, false, true, false) == Recovery::Wait);
    assert(r.tick(170001, false, false, false) == Recovery::Hotspot);
    r.tick(0xfffffff0u, true, false, false);
    r.tick(0xfffffff1u, false, false, false);
    assert(r.tick(2000, false, false, false) == Recovery::Retry);
}
