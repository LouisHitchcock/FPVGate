"""Track list, trace reply, RX5808 retuning and settings limits, run from the real firmware source."""
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tests"))
from test_history_retention import ARDUINO  # noqa: E402

CXX = os.environ.get("CXX") or shutil.which("g++") or "C:/Strawberry/c/bin/g++.exe"


def read(path):
    return (ROOT / path).read_text(encoding="utf-8")


def block(source, start, end):
    a = source.index(start)
    return source[a:source.index(end, a)]


TRACKS = r"""
#include "trackmanager.h"
#include "freertos/semphr.h"
#include <cassert>
uint64_t g_nowUs = 0;
static Track make(uint32_t id, const char* name) { Track t{}; t.trackId = id; t.name = name; t.distance = 100; return t; }
int main() {
    Storage disk;
    TrackManager tracks;
    assert(tracks.init(&disk));
    assert(tracks.createTrack(make(100, "Field")) && tracks.createTrack(make(200, "Hall")));
    Track got{};
    assert(tracks.getTrack(100, got) && got.name == "Field" && tracks.getTrackCount() == 2);
    // The copy outlives a reload of the list.
    assert(tracks.loadTracks() && got.name == "Field");

    // A failed write leaves the file and the list as they were.
    disk.failReplace = true;
    assert(!tracks.updateTrack(100, make(100, "Broken")));
    disk.failReplace = false;
    assert(tracks.getTrack(100, got) && got.name == "Field");
    assert(tracks.loadTracks() && tracks.getTrack(100, got) && got.name == "Field");
    for (const auto& file : disk.files) assert(file.first.find(".tmp") == std::string::npos);
    assert(tracks.updateTrack(100, make(100, "Field 2")) && tracks.loadTracks());
    assert(tracks.getTrack(100, got) && got.name == "Field 2");

    // Power lost between moving the old file aside and moving the new one in.
    std::string file;
    for (const auto& entry : disk.files) if (std::string(entry.second.begin(), entry.second.end()).find("Hall") != std::string::npos) file = entry.first;
    disk.files[file + ".bak"] = disk.files[file];
    disk.files.erase(file);
    assert(tracks.loadTracks() && tracks.getTrackCount() == 2 && tracks.getTrack(200, got) && got.name == "Hall");

    disk.files[file + ".bak"] = disk.files[file];
    assert(tracks.clearAll() && tracks.loadTracks() && tracks.getTrackCount() == 0);
    assert(!tracks.getTrack(200, got));
    assert(recursiveMutexDepth == 0);
}
"""

TRACE = r"""
#include "Arduino.h"
#include <algorithm>
#include <functional>
#include <vector>
#include <cassert>
uint64_t g_nowUs = 0;
@STREAM@
static std::string drain(MarshalRssiStream& s, size_t chunk) {
    std::string out;
    std::vector<uint8_t> buffer(chunk);
    while (size_t n = s.fill(buffer.data(), chunk)) out.append(buffer.begin(), buffer.begin() + n);
    return out;
}
int main() {
    std::vector<uint8_t> data(1000);
    std::string want = "{[";
    for (size_t i = 0; i < data.size(); ++i) { data[i] = (uint8_t)i; want += (i ? "," : "") + std::to_string(data[i]); }
    want += "]}";
    for (size_t limit : {size_t(1000), size_t(130), size_t(0)}) {
        for (size_t chunk : {size_t(1), size_t(7), size_t(1400)}) {
            MarshalRssiStream s;
            s.head = "{[";
            s.sampleCount = data.size();
            s.read = [&](size_t at, uint8_t* out, size_t n) -> size_t {
                if (at >= limit) return 0;             // the card stopped answering
                n = std::min(n, limit - at);
                std::copy_n(data.begin() + at, n, out);
                return n;
            };
            const std::string got = drain(s, chunk);
            if (limit == 1000) assert(got == want);
            else assert(got.substr(got.size() - 2) == "]}" && got.compare(0, got.size() - 2, want, 0, got.size() - 2) == 0);
        }
    }
}
"""

TUNER = r"""
#include <cassert>
#include <cstdint>
#define DEBUG(...)
@DEFINES@
struct RX5808 {
    uint16_t currentFrequency = 0;
    bool recentSetFreqFlag = false;
    uint32_t lastSetFreqTimeMs = 0;
    uint8_t tuneRetries = 0;
    int sent = 0, missed = 0;
    bool readable = true;
    uint16_t module = 0;
    void setFrequency(uint16_t f) { currentFrequency = f; ++sent; if (missed) --missed; else module = f; recentSetFreqFlag = f != POWER_DOWN_FREQ_MHZ; }
    bool verifyFrequency() { return readable && module == currentFrequency; }
    void handleFrequencyChange(uint32_t currentTimeMs, uint16_t potentiallyNewFreq);
};
@HANDLE@
static void run(RX5808& rx, uint16_t f, uint32_t& t) { for (int i = 0; i < 1000; ++i) rx.handleFrequencyChange(++t, f); }
int main() {
    uint32_t t = 100;
    RX5808 rx;
    run(rx, 5658, t);
    assert(rx.sent == 1 && !rx.recentSetFreqFlag);
    rx.missed = 1;                       // the module misses one command
    run(rx, 5800, t);
    assert(rx.sent == 3 && rx.module == 5800 && !rx.recentSetFreqFlag);
    rx.readable = false;                 // a board without readback still gets its RSSI
    run(rx, 5917, t);
    assert(rx.sent == 6 && rx.module == 5917 && !rx.recentSetFreqFlag);
    run(rx, 0, t);
    assert(rx.sent == 7);
}
"""

LIMITS = r"""
#include <ArduinoJson.h>
#include <cassert>
#define DEBUG(...)
struct { uint16_t frequency = 5658; uint8_t bandIndex = 0, channelIndex = 0, minLap = 30, alarm = 0, announcerType = 0, announcerRate = 10, enterRssi = 120, exitRssi = 100, maxLaps = 3; } conf;
static bool modified;
static void apply(const char* json) {
    JsonDocument doc; assert(!deserializeJson(doc, json));
    JsonObject source = doc.as<JsonObject>(); modified = false;
@BODY@
}
int main() {
    apply(R"({"freq":5800,"maxLaps":50,"enterRssi":130,"exitRssi":110})");
    assert(conf.frequency == 5800 && conf.maxLaps == 50 && conf.enterRssi == 130 && conf.exitRssi == 110 && modified);
    apply(R"({"freq":99999,"maxLaps":255})");
    assert(conf.frequency == 5800 && conf.maxLaps == 50 && !modified);
    apply(R"({"freq":5362,"maxLaps":-1})");
    assert(conf.frequency == 5362 && conf.maxLaps == 50);
    apply(R"({"freq":0})");
    assert(conf.frequency == 0);
    apply(R"({"enterRssi":90})");            // Exit was 110
    assert(conf.enterRssi == 90 && conf.exitRssi == 89);
    apply(R"({"exitRssi":200})");
    assert(conf.exitRssi == 89);
    apply(R"({"enterRssi":50,"exitRssi":50})");
    assert(conf.enterRssi == 51 && conf.exitRssi == 50);
}
"""


class GateReliabilityTests(unittest.TestCase):
    def run_cpp(self, source, files=(), arduino=False):
        with tempfile.TemporaryDirectory(prefix="fpvgate-reliability-") as directory:
            path = Path(directory)
            json = next((ROOT / ".pio/libdeps").glob("*/ArduinoJson/src"))
            units = [str(path / "test.cpp")]
            if arduino:
                shutil.copytree(ROOT / "tests/native/stubs", path, dirs_exist_ok=True)
                (path / "ArduinoJson.h").unlink()
                (path / "Arduino.h").write_text(ARDUINO, encoding="utf-8")
                (path / "debug.h").write_text("#pragma once\n#define DEBUG(...)\n", encoding="utf-8")
            for name in files:
                shutil.copyfile(ROOT / name, path / Path(name).name)
                if name.endswith(".cpp"):
                    units.append(str(path / Path(name).name))
            (path / "test.cpp").write_text(source, encoding="utf-8")
            exe = path / "test.exe"
            subprocess.run([CXX, "-std=c++17", "-w", "-I", str(path), "-I", str(json), *units, "-o", str(exe)], check=True)
            subprocess.run([str(exe)], check=True, timeout=20)

    def test_track_list_survives_reloads_failed_writes_and_power_loss(self):
        self.run_cpp(TRACKS, ["lib/TRACKMANAGER/trackmanager.h", "lib/TRACKMANAGER/trackmanager.cpp"], arduino=True)

    def test_old_trace_is_streamed_and_stays_valid_json(self):
        stream = block(read("lib/RACEHISTORY/race_rssi_recorder.h"), "struct MarshalRssiStream {", "class RaceRssiRecorder")
        self.run_cpp(TRACE.replace("@STREAM@", stream), arduino=True)

    def test_rx5808_retunes_when_a_command_is_missed(self):
        header = read("lib/RX5808/RX5808.h")
        defines = "\n".join(l for l in header.splitlines() if l.startswith(("#define RX5808_", "#define POWER_DOWN")))
        handle = block(read("lib/RX5808/RX5808.cpp"), "void RX5808::handleFrequencyChange(", "bool RX5808::verifyFrequency()")
        self.run_cpp(TUNER.replace("@DEFINES@", defines).replace("@HANDLE@", handle))

    def test_settings_out_of_range_are_refused(self):
        body = block(read("lib/CONFIG/config.cpp"), '    if (!source["freq"].isNull() && source["freq"] != conf.frequency)',
                     '    if (!source["ledMode"].isNull()')
        self.run_cpp(LIMITS.replace("@BODY@", body))

    def test_board_and_boot_wiring(self):
        self.assertNotIn("#ifdef ESP32S3", read("lib/LAPTIMER/laptimer.cpp"))
        main = read("src/main.cpp")
        start = main.index("    if (config.getReceiverRadio() == 2) {\n        c5Link.begin(")
        end = main.index("\n    }\n", start)
        self.assertNotIn("setWriteHooks", main[start:end])
        self.assertIn("config.setWriteHooks(", main[end:end + 500])


if __name__ == "__main__":
    unittest.main()
