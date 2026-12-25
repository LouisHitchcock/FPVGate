"""Race flashes and fades of the RGB LEDs, run from the real firmware source."""
import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SOURCE = (ROOT / "lib/RGBLED/rgbled.cpp").read_text(encoding="utf-8")


def function(signature):
    start = SOURCE.index(signature)
    return SOURCE[start:SOURCE.index("\n}\n", start) + 3]


HARNESS = r"""
#include <cassert>
#include <cstdint>
#include <vector>
#define DEBUG(...)
enum { RGB_SOLID };
struct CRGB { int v; enum { Black = 0, Red = 1, Green = 2, White = 3 }; CRGB(int c = 0) : v(c) {} void nscale8(uint8_t s) { v = s; } };
struct { uint8_t b = 80; void setBrightness(uint8_t x) { b = x; } uint8_t getBrightness() { return b; } } FastLED;
static uint32_t now = 1000;
static uint32_t millis() { return now; }
struct RgbLed {
    bool showPending = false, temporarilyDisabled = false, inRace = false, isCountdown = false, isFlashing = false;
    uint32_t disableUntilMs = 0, flashStartMs = 0, flashDuration = 0;
    uint8_t savedBrightness = 80;
    int flashesRemaining = 0, currentMode = 0, activeLedCount = 1, restored = 0;
    CRGB flashColor, targetColor, leds[1];
    void show() {}
    void saveCurrentState() {}
    void restoreSavedState() { ++restored; }
    void updateCountdown(uint32_t) {}
    void updateAnimation(uint32_t) {}
    void handleRgbLed(uint32_t);
    void flashGreen();
    void flashReset();
    void updateBreathing();
};
@CODE@
int main() {
    RgbLed led;
    led.flashGreen();
    assert(led.leds[0].v == CRGB::Green);
    for (int i = 0; i < 400; ++i) led.handleRgbLed(++now);
    assert(led.leds[0].v == CRGB::Black && !led.restored);     // off after 0.3 s, not frozen green
    for (int i = 0; i < 3000; ++i) led.handleRgbLed(++now);
    assert(led.restored == 1);

    led.flashReset();
    int reds = 1, last = CRGB::Red;
    for (int i = 0; i < 2000; ++i) {
        led.handleRgbLed(++now);
        if (led.leds[0].v == CRGB::Red && last != CRGB::Red) ++reds;
        last = led.leds[0].v;
    }
    assert(reds == 3 && last == CRGB::Black);

    int biggestStep = 0, before = 0;
    for (int i = 0; i < 1000; ++i) {
        led.updateBreathing();
        const int step = led.leds[0].v > before ? led.leds[0].v - before : before - led.leds[0].v;
        if (step > biggestStep) biggestStep = step;
        before = led.leds[0].v;
    }
    assert(biggestStep == 2);                                    // no jump from bright to dark
}
"""


class LedTests(unittest.TestCase):
    def test_race_flashes_end_and_breathing_is_smooth(self):
        compiler = os.environ.get("CXX") or shutil.which("g++") or "C:/Strawberry/c/bin/g++.exe"
        code = "\n".join(function(f"void RgbLed::{name}(") for name in ("handleRgbLed", "flashGreen", "flashReset", "updateBreathing"))
        with tempfile.TemporaryDirectory(prefix="fpvgate-led-") as directory:
            path, exe = Path(directory) / "test.cpp", Path(directory) / "test.exe"
            path.write_text(HARNESS.replace("@CODE@", code), encoding="utf-8")
            subprocess.run([compiler, "-std=c++17", "-w", str(path), "-o", str(exe)], check=True)
            subprocess.run([str(exe)], check=True, timeout=20)


if __name__ == "__main__":
    unittest.main()
