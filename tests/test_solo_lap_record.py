"""The gate's own record of an RX5808 race (LapTimer), built from the real source."""
import os
import re
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SOURCE = (ROOT / "lib/LAPTIMER/laptimer.cpp").read_text(encoding="utf-8")
HEADER = (ROOT / "lib/LAPTIMER/laptimer.h").read_text(encoding="utf-8")


def function(signature):
    start = SOURCE.index(signature)
    depth = 0
    for i in range(SOURCE.index("{", start), len(SOURCE)):
        depth += {"{": 1, "}": -1}.get(SOURCE[i], 0)
        if depth == 0:
            return SOURCE[start:i + 1]
    raise AssertionError(signature)


MAX_LAPS = re.search(r"#define LAPTIMER_RACE_LAPS (\d+)", HEADER).group(1)
PROGRAM = """
#include <cassert>
#include <cstdint>
#include <vector>
#define DEBUG(...)
#define LAPTIMER_RACE_LAPS %s
static uint32_t millis() { return 0; }
static uint32_t esp_random() { return 42; }
struct LapTimer {
    uint32_t raceLaps[LAPTIMER_RACE_LAPS] = {};
    volatile uint32_t raceLapTotal = 0;
    uint32_t raceKey = 0;
    uint8_t lapCount = 0;
    bool lapCountWraparound = false;
    void recordRaceLap(uint32_t);
    KEPT_LAPS
    void clearRaceLaps();
    uint32_t getFastestLapMs();
    uint32_t getFastest3ConsecutiveMs();
    void getLapTimesForSave(std::vector<uint32_t>&) const;
};
""" % MAX_LAPS
PROGRAM = PROGRAM.replace("KEPT_LAPS", re.search(r"uint32_t keptRaceLaps\(\) const \{.*?\n    \}", HEADER, re.S).group(0)) + "\n".join(function(f"{t} LapTimer::{n}(") for t, n in [
    ("void", "recordRaceLap"), ("void", "clearRaceLaps"), ("uint32_t", "getFastestLapMs"),
    ("uint32_t", "getFastest3ConsecutiveMs"), ("void", "getLapTimesForSave")]) + """
int main() {
    LapTimer t;
    std::vector<uint32_t> laps;
    t.clearRaceLaps();
    const uint32_t first = t.raceKey;
    assert(first);

    // Gate 1 is shorter than any lap and must not be the best one.
    t.recordRaceLap(900);
    assert(t.getFastestLapMs() == 0);
    t.recordRaceLap(12000); t.recordRaceLap(11000);
    assert(t.getFastest3ConsecutiveMs() == 0);
    t.recordRaceLap(13000);
    assert(t.getFastestLapMs() == 11000);
    assert(t.getFastest3ConsecutiveMs() == 36000);

    // Past ten laps the old circular buffer returned the last ten, rotated.
    for (uint32_t i = 0; i < 10; ++i) t.recordRaceLap(20000 + i);
    t.getLapTimesForSave(laps);
    assert(laps.size() == 14 && laps[0] == 900 && laps[1] == 12000 && laps[13] == 20009);

    // A very long session keeps its first laps and still counts the rest.
    for (uint32_t i = 0; i < 400; ++i) t.recordRaceLap(30000);
    t.getLapTimesForSave(laps);
    assert(laps.size() == LAPTIMER_RACE_LAPS && laps[0] == 900 && t.raceLapTotal == 414);

    t.clearRaceLaps();
    t.getLapTimesForSave(laps);
    assert(laps.empty() && t.raceKey != first && t.getFastestLapMs() == 0);
}
"""


class SoloLapRecordTests(unittest.TestCase):
    def test_laps_in_order_without_gate_1_in_the_bests(self):
        with tempfile.TemporaryDirectory() as tmp:
            src, exe = Path(tmp) / "laps.cpp", Path(tmp) / "laps.exe"
            src.write_text(PROGRAM, encoding="utf-8")
            subprocess.run([os.environ.get("CXX", "g++"), "-std=c++17", "-Wall", str(src), "-o", str(exe)], check=True)
            subprocess.run([str(exe)], check=True)

    def test_start_resets_the_record_and_stop_keeps_it(self):
        self.assertIn("clearRaceLaps();", function("void LapTimer::start("))
        self.assertNotIn("raceLapTotal", function("void LapTimer::stop("))
        self.assertNotIn("clearRaceLaps", function("void LapTimer::stop("))


if __name__ == "__main__":
    unittest.main()
