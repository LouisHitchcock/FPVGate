// g++ -std=c++17 -Wall -Wextra -Werror tests/c5hearing.cpp -o c5hearing && ./c5hearing
#include "../lib/C5LINK/c5hearing.h"
#include <cassert>

int main() {
    // Older C5 firmware: no count, never reported deaf.
    C5Hearing old;
    assert(!old.known() && !old.deaf(100, 100000));

    // Healthy: every Q the S3 sends moves the count in the next status.
    C5Hearing ok;
    uint32_t sent = 0;
    for (uint32_t t = 0; t < 20000; t += 1000) {
        ++sent;
        ok.status(sent, sent, t + 5);
        assert(!ok.deaf(sent, t + 999));
    }

    // One-way link: status keeps arriving with a still count.
    C5Hearing deaf;
    deaf.status(7, 40, 1000);
    for (uint32_t t = 1000; t < 4000; t += 900) {
        deaf.status(7, 40 + (t - 1000) / 1000, t);
        assert(!deaf.deaf(40 + (t - 1000) / 1000, t));
    }
    assert(!deaf.deaf(42, 4500));   // only two lines sent: not enough
    assert(!deaf.deaf(43, 3999));   // three lines but under 3 s
    assert(deaf.deaf(43, 4000));
    // It recovers as soon as the count moves again.
    deaf.status(8, 44, 4100);
    assert(!deaf.deaf(44, 4100) && !deaf.deaf(46, 7099) && deaf.deaf(47, 7100));

    // Nothing sent (an update transfer, a storage pause): not deaf however long.
    C5Hearing quiet;
    quiet.status(3, 10, 0);
    assert(!quiet.deaf(12, 60000));

    // A C5 restart resets its count: a change, not a fault.
    C5Hearing restart;
    restart.status(500, 600, 0);
    restart.status(0, 603, 2500);
    assert(!restart.deaf(605, 5000) && restart.deaf(606, 5500));

    // The C5 replaced by firmware without the count.
    restart.forget();
    assert(!restart.deaf(1000, 100000));

    // Both counters and the clock wrap.
    C5Hearing wrap;
    wrap.status(0xffffffffu, 0xfffffffeu, 0xfffff000u);
    assert(!wrap.deaf(0u, 0xfffff000u + 5000));            // two lines across the wrap
    assert(wrap.deaf(1u, uint32_t(0xfffff000u + 3000)));   // three, 3 s across the clock wrap
    wrap.status(0u, 1u, 100u);
    assert(!wrap.deaf(1u, 100u));
}
