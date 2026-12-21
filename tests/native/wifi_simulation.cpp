#include "../../lib/CONFIG/wifi_policy.h"
#include <algorithm>
#include <cassert>
#include <cmath>
#include <cstdio>
#include <random>
#include <vector>

// Host model for b88c114b and the working tree. Time in milliseconds.
// Use the production policy directly. Radio and network inputs are synthetic.
using namespace GateWifi;
static void channels() {
    std::mt19937 rng(191);
    for (int missed : {0, 30, 70}) {
        double fixed = 0, automatic = 0;
        int better = 0, worse = 0;
        rng.seed(191);
        for (int trial = 0; trial < 10000; ++trial) {
            Survey seen;
            double load[12] = {};
            for (int i = 0; i < 12; ++i) {
                int ch = 1 + rng() % 11;
                int dbm = -90 + rng() % 51;
                double activity = (1 + rng() % 100) / 100.0;
                if (int(rng() % 100) >= missed) seen.add(ch, dbm);
                // Independent proxy: linear received power times activity and
                // squared spectral overlap. Includes networks missed by scan.
                for (int c : {1,6,11}) {
                    double overlap = std::max(0., 1. - std::abs(c-ch)/4.4);
                    load[c] += activity * std::pow(10., (dbm+40)/10.) * overlap * overlap;
                }
            }
            double a = load[6], b = load[seen.best()];
            fixed += a; automatic += b;
            better += b < a; worse += b > a;
        }
        printf("scan miss %d%%: better %d equal %d worse %d, mean proxy %.5f -> %.5f\n",
               missed, better, 10000-better-worse, worse, fixed/10000, automatic/10000);
    }
}

// One client, periodic debug stream and one critical event every 2 s.
// Model a work-conserving FIFO with fixed service time per message.
static void queue(int service, int interval) {
    std::vector<int> finishes, latencies;
    int frames = 0;
    for (int phase = 0; phase < 2000; phase += 17) {
        finishes.clear();
        int last = -interval;
        for (int now = 0; now < 120000; ++now) {
            auto send = [&]() {
                int start = finishes.empty() ? now : std::max(now, finishes.back());
                finishes.push_back(start + service);
            };
            if (now % 2000 == phase) {
                send();
                latencies.push_back(finishes.back() - now);
            }
            if (now - last >= interval &&
                finishes.end() - std::upper_bound(finishes.begin(), finishes.end(), now) <= 4) {
                send(); last = now; ++frames;
            }
        }
    }
    std::sort(latencies.begin(), latencies.end());
    printf("service %d ms, telemetry %d ms: %d frames/run, %zu critical total, p95 completion %d ms\n",
           service,interval,frames/118,latencies.size(),latencies[(latencies.size()*95-1)/100]);
}

// Returns the first successful explicit attempt. Negative means hotspot.
// No autonomous driver retries, no DHCP or handshake time.
static int station(int outage, bool initial, int raceEnd) {
    Recovery policy;
    if (!initial) policy.tick(0,true,false,false);
    for (int t=0;t<=180000;t+=10) {
        auto action = policy.tick(t,false,t<raceEnd,false);
        if (action == Recovery::Hotspot) return -t;
        if (action == Recovery::Retry && t>=outage) return t;
    }
    return 0;
}

static int browser(int outage, bool updated) {
    int t=0, delay=2000;
    for (int i=0;updated || i<10;++i) {
        t += delay;
        if (t>=outage) return t;
        if (updated) delay=std::min(delay*2,30000);
    }
    return -1;
}

int main() {
    assert(Policy(1).adaptive() && regionPower(Worldwide)<=66);
    channels();
    for (int service : {10, 50, 80, 150})
        for (int interval : {40,120}) queue(service,interval);
    for (int outage : {1,5,17,25,39,45,61,110,111,130}) {
        int ms=outage*1000;
        printf("outage %ds: STA established %d initial %d racing until 60s %d, SSE old %d new %d (ms)\n",
               outage,station(ms,false,0),station(ms,true,0),station(ms,false,60000),
               browser(ms,false),browser(ms,true));
    }
    int recovered=0, faster=0, slower=0;
    for (int t=100;t<=120000;t+=100) {
        int result=station(t,false,0);
        // Old WL_DISCONNECTED timeout was strictly greater than 30s.
        int old=((t+30009)/30010)*30010;
        if (result>0) { ++recovered; faster+=result<old; slower+=result>old; }
    }
    printf("1200 established interruptions: %d rejoined, %d faster and %d slower than old disconnected timer\n",recovered,faster,slower);
    assert(station(5000,false,0)==6000 && station(111000,false,0)==-120000);
    assert(browser(45000,false)==-1 && browser(45000,true)==60000);
}
