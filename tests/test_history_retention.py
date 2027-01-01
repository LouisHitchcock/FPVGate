"""Build the production history implementation against an in-memory filesystem."""
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]

# The shared native stub's String is a bare std::string. Production history
# code serialises through ArduinoJson's Arduino String support, so this test
# needs a host String with the subset of the Arduino API that path uses.
ARDUINO = r'''
#pragma once
#include <cstdarg>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <ctime>
#include <string>

extern uint64_t g_nowUs;
inline int64_t esp_timer_get_time() { return (int64_t)g_nowUs; }
inline uint32_t micros() { return (uint32_t)g_nowUs; }
inline uint32_t millis() { return (uint32_t)(g_nowUs / 1000); }
inline void vTaskDelay(unsigned) {}
inline void yield() {}
#define pdMS_TO_TICKS(n) (n)
struct portMUX_TYPE {};
#define portMUX_INITIALIZER_UNLOCKED {}
#define portENTER_CRITICAL(mux) ((void)(mux))
#define portEXIT_CRITICAL(mux) ((void)(mux))
#ifdef _WIN32
inline struct tm* localtime_r(const time_t* t, struct tm* out) { return localtime_s(out, t) ? nullptr : out; }
inline struct tm* gmtime_r(const time_t* t, struct tm* out) { return gmtime_s(out, t) ? nullptr : out; }
#endif

class String : public std::string {
public:
    String() = default;
    String(const char* s) : std::string(s ? s : "") {}
    String(const char* s, size_t n) : std::string(s, n) {}
    String(const std::string& s) : std::string(s) {}
    String(char c) : std::string(1, c) {}
    String(int n) : std::string(std::to_string(n)) {}
    String(unsigned n) : std::string(std::to_string(n)) {}
    String(long n) : std::string(std::to_string(n)) {}
    String(unsigned long n) : std::string(std::to_string(n)) {}
    String(long long n) : std::string(std::to_string(n)) {}
    String(unsigned long long n) : std::string(std::to_string(n)) {}
    String(float n, int places = 2) { char b[32]; std::snprintf(b, sizeof b, "%.*f", places, n); assign(b); }
    String(double n, int places = 2) { char b[32]; std::snprintf(b, sizeof b, "%.*f", places, n); assign(b); }
    String& operator=(const char* s) { assign(s ? s : ""); return *this; }
    String& operator=(const std::string& s) { assign(s); return *this; }
    // ArduinoJson's std::string writer requires append() to return T&.
    using std::string::append;
    String& append(const char* s) { std::string::append(s); return *this; }
    String& append(const char* s, size_t n) { std::string::append(s, n); return *this; }
    bool concat(const char* s) { if (s) append(s); return true; }
    bool concat(const String& s) { append(s); return true; }
    bool startsWith(const char* p) const { return rfind(p, 0) == 0; }
    bool startsWith(const String& p) const { return rfind(p, 0) == 0; }
    bool endsWith(const char* s) const {
        const size_t n = std::strlen(s);
        return size() >= n && compare(size() - n, n, s) == 0;
    }
    bool endsWith(const String& s) const { return endsWith(s.c_str()); }
    String substring(size_t from, size_t to = std::string::npos) const {
        if (from > size()) return String();
        return String(substr(from, to == std::string::npos ? npos : to - from));
    }
    int indexOf(char c, size_t from = 0) const { const size_t i = find(c, from); return i == npos ? -1 : (int)i; }
    int indexOf(const char* s, size_t from = 0) const { const size_t i = find(s, from); return i == npos ? -1 : (int)i; }
    int lastIndexOf(char c) const { const size_t i = rfind(c); return i == npos ? -1 : (int)i; }
    long toInt() const { return std::strtol(c_str(), nullptr, 10); }
    bool reserve(size_t n) { std::string::reserve(n); return true; }
    bool isEmpty() const { return empty(); }
};
inline String operator+(const String& a, const String& b) { return String(static_cast<const std::string&>(a) + b); }
inline String operator+(const String& a, const char* b) { return String(static_cast<const std::string&>(a) + b); }
inline String operator+(const char* a, const String& b) { return String(a + static_cast<const std::string&>(b)); }
inline String operator+(const String& a, char b) { return String(static_cast<const std::string&>(a) + b); }

struct HostSerial {
    void printf(const char*, ...) {}
    template <typename T> void print(const T&) {}
    template <typename T> void println(const T&) {}
    void println() {}
};
inline HostSerial Serial;
'''

HARNESS = r'''
#include "racehistory.h"
#include "freertos/semphr.h"
#include <cassert>
#include <cstdint>

uint64_t g_nowUs = 0;

static JsonDocument page(RaceHistory& history, uint32_t before = 0,
                         RaceHistory::SnapshotView view = RaceHistory::SnapshotView::HistoryPage) {
    std::shared_ptr<char> snapshot;
    size_t length = 0;
    assert(history.tryToJsonSnapshot(snapshot, length, before, view));
    JsonDocument result;
    assert(!deserializeJson(result, snapshot.get(), length));
    return result;
}

int main() {
    Storage disk;
    RaceHistory history;
    assert(history.init(&disk));
    for (uint32_t timestamp = 200; timestamp > 0; --timestamp) {
        RaceSession race{};
        race.timestamp = timestamp;
        race.name = "Heat";
        race.lapTimes = {1000, 10000, 12000};
        assert(history.saveRace(race));
    }
    assert(history.getRaceCount() == 200 && history.latestTimestamp() == 200);
    {
        // Never loaded (the card mounts after boot): busy, not an empty list.
        std::shared_ptr<char> none; size_t noneLength = 0;
        assert(!history.tryToJsonSnapshot(none, noneLength, 0, RaceHistory::SnapshotView::HistoryPage));
    }

    // A legacy basename need not agree with the stored Unix timestamp.
    const String legacyPath = "/races/legacy-marshal.json";
    assert(disk.writeFile(legacyPath + ".bak",
        R"({"timestamp":205,"pilotName":"Legacy","lapTimes":[0,9000],"rssiHistory":{"file":"legacy.rssi","intervalMs":30,"sampleCount":10}})"));
    assert(disk.writeFile("/races/legacy.rssi", "trace"));
    RaceHistory restarted;
    assert(restarted.init(&disk) && restarted.loadRaces());
    assert(restarted.getRaceCount() == 201 && restarted.latestTimestamp() == 205);
    RaceSession old{};
    assert(restarted.getRaceByTimestamp(205, old) == RaceHistory::Lookup::Found);
    assert(old.pilotName == "Legacy" && old.rssiMeta.file == "legacy.rssi");
    assert(restarted.getRaceByTimestamp(206, old) == RaceHistory::Lookup::Missing);
    disk.failRead = legacyPath;
    assert(restarted.getRaceByTimestamp(205, old) == RaceHistory::Lookup::Unavailable);
    disk.failRead.clear();

    assert(restarted.updateRace(205, "Reviewed", "Final", 6.0, "note"));
    assert(restarted.updateLaps(205, {1000, 11000}));
    assert(restarted.getRaceByTimestamp(205, old) == RaceHistory::Lookup::Found);
    assert(old.name == "Reviewed" && old.lapTimes.back() == 11000);
    // 1000 is the run to Gate 1, so it is nobody's fastest lap.
    assert(old.fastestLap == 11000 && old.medianLap == 11000 && old.best3LapsTotal == 0);
    assert(disk.exists(legacyPath) && restarted.getRaceCount() == 201);
    disk.failReplace = true;
    assert(!restarted.updateRace(205, "Failed edit", "", 0, ""));
    disk.failReplace = false;
    assert(restarted.getRaceByTimestamp(205, old) == RaceHistory::Lookup::Found && old.name == "Reviewed");

    // Start a save during a page read. Page I/O must not hold the history
    // lock, and the caller must never receive a mixed-generation response.
    bool savedWhileReading = false;
    disk.onRead = [&](const String&) {
        if (savedWhileReading) return;
        assert(recursiveMutexDepth == 0);
        savedWhileReading = true;
        RaceSession next{};
        next.timestamp = 300;
        assert(restarted.saveRace(next));
    };
    std::shared_ptr<char> result;
    size_t length = 0;
    assert(!restarted.tryToJsonSnapshot(result, length));
    assert(savedWhileReading && !result && length == 0);
    disk.onRead = {};

    const auto first = page(restarted);
    assert(first["races"][0]["timestamp"] == 300 && first["total"] == 202);
    // The 16 KB page budget may end a page before MAX_RACES records.
    const size_t firstCount = first["races"].size();
    const uint32_t firstLast = first["races"][firstCount - 1]["timestamp"].as<uint32_t>();
    assert(firstCount > 1 && firstCount <= MAX_RACES && first["hasMore"] == true);
    assert(first["nextBefore"].as<uint32_t>() == firstLast);
    const auto second = page(restarted, first["nextBefore"].as<uint32_t>());
    assert(second["races"][0]["timestamp"].as<uint32_t>() < firstLast);

    // Walking every page reaches each archived race exactly once, in order.
    size_t walked = 0;
    uint32_t cursor = 0, previous = UINT32_MAX;
    for (;;) {
        const auto chunk = page(restarted, cursor);
        for (JsonVariantConst race : chunk["races"].as<JsonArrayConst>()) {
            const uint32_t timestamp = race["timestamp"].as<uint32_t>();
            assert(timestamp < previous);
            previous = timestamp;
            ++walked;
        }
        if (!chunk["hasMore"].as<bool>()) break;
        cursor = chunk["nextBefore"].as<uint32_t>();
    }
    assert(walked == 202);

    // Results v1 pages four races at a time and keeps the envelope schema.
    const auto results = page(restarted, 0, RaceHistory::SnapshotView::ResultsV1);
    assert(results["schemaVersion"] == 1 && results["races"].size() == 4 && results["total"] == 202);
    assert(restarted.deleteRace(205) && !disk.exists(legacyPath) && !disk.exists("/races/legacy.rssi"));
    assert(restarted.getRaceByTimestamp(205, old) == RaceHistory::Lookup::Missing);

    // The boot index reads the card without holding the history lock. Saves,
    // deletions and queries that arrive meanwhile must neither block nor be
    // lost, and absent records must not be reported as never saved.
    {
        RaceHistory loader;
        assert(loader.init(&disk));
        bool acted = false;
        disk.onRead = [&](const String& path) {
            if (acted || path.find(".json") == std::string::npos) return;
            acted = true;
            assert(recursiveMutexDepth == 0);            // no lock held over I/O
            RaceSession probe{};
            assert(loader.getRaceByTimestamp(150, probe) == RaceHistory::Lookup::Unavailable);
            std::shared_ptr<char> busy; size_t busyLength = 0;
            assert(!loader.tryToJsonSnapshot(busy, busyLength, 0, RaceHistory::SnapshotView::HistoryPage));
            RaceSession during{};
            during.timestamp = 400;
            during.name = "During";
            assert(loader.saveRace(during));
            assert(loader.deleteRace(150));
            assert(!loader.clearAll());                   // refused while indexing
        };
        assert(loader.loadRaces() && acted);
        disk.onRead = {};
        RaceSession found{};
        assert(loader.getRaceByTimestamp(400, found) == RaceHistory::Lookup::Found && found.name == "During");
        assert(loader.getRaceByTimestamp(150, found) == RaceHistory::Lookup::Missing);
        assert(loader.latestTimestamp() == 400 && !loader.isLoading());
        assert(restarted.loadRaces());
    }

    // An unreadable record is skipped and counted instead of failing the page.
    {
        const String victim = "/races/unreadable.json";
        assert(disk.writeFile(victim, R"({"timestamp":350,"lapTimes":[0,9000]})"));
        assert(restarted.loadRaces());
        disk.failRead = victim;
        const auto withBad = page(restarted);
        disk.failRead.clear();
        assert(withBad["unreadable"] == 1 && withBad["races"][0]["timestamp"] == 400);
        assert(restarted.deleteRace(350));
    }

    // A full index keeps the newest races and never grows. Older files stay
    // on the card; lookups for them are Unavailable, never Missing.
    {
        Storage small;
        RaceHistory bounded;
        assert(bounded.init(&small) && bounded.reserveIndex(5) && bounded.indexCapacity() == 5);
        assert(bounded.loadRaces());   // an empty card: absent races are Missing
        for (uint32_t timestamp = 1000; timestamp <= 1080; timestamp += 10) {
            RaceSession race{};
            race.timestamp = timestamp;
            race.lapTimes = {1000, 9000};
            assert(bounded.saveRace(race));
        }
        RaceSession probe{};
        assert(bounded.getRaceCount() == 5 && bounded.latestTimestamp() == 1080);
        assert(bounded.getRaceByTimestamp(1040, probe) == RaceHistory::Lookup::Found);
        assert(bounded.getRaceByTimestamp(1030, probe) == RaceHistory::Lookup::Unavailable);
        // Newer than every race left out, so its absence is proof.
        assert(bounded.getRaceByTimestamp(1035, probe) == RaceHistory::Lookup::Missing);
        assert(bounded.getRaceByTimestamp(1085, probe) == RaceHistory::Lookup::Missing);
        // An older save is written but left out of the full index.
        RaceSession older{};
        older.timestamp = 900;
        assert(bounded.saveRace(older) && bounded.getRaceCount() == 5);
        assert(small.files.size() == 10);
        const auto full = page(bounded);
        assert(full["indexFull"] == true && full["total"] == 5 && full["races"][0]["timestamp"] == 1080);

        // Reloading keeps the newest five whatever order the folder lists.
        RaceHistory reloaded;
        assert(reloaded.init(&small) && reloaded.reserveIndex(5) && reloaded.loadRaces());
        assert(reloaded.getRaceCount() == 5 && reloaded.latestTimestamp() == 1080);
        assert(reloaded.getRaceByTimestamp(1040, probe) == RaceHistory::Lookup::Found);
        assert(reloaded.getRaceByTimestamp(900, probe) == RaceHistory::Lookup::Unavailable);

        // Clearing deletes in batches from fresh scans, including files the
        // full index never listed.
        for (uint32_t timestamp = 2000; timestamp < 2040; ++timestamp)
            assert(small.writeFile("/races/" + String(timestamp) + ".rssi", "trace"));
        assert(reloaded.clearAll() && reloaded.getRaceCount() == 0);
        std::vector<String> left;
        assert(small.listDir("/races", left) && left.empty());
        assert(reloaded.getRaceByTimestamp(900, probe) == RaceHistory::Lookup::Missing);
    }

    JsonDocument traceIndex;
    assert(restarted.writeTraceIndex(traceIndex.to<JsonArray>()));
    assert(traceIndex.as<JsonArray>().size() == 0);
    disk.failList = true;
    assert(!restarted.loadRaces());
    assert(restarted.getRaceByTimestamp(300, old) == RaceHistory::Lookup::Unavailable);
}
'''


class HistoryRetentionTests(unittest.TestCase):
    def test_history_keeps_archive_entries_and_reads_payloads_on_demand(self):
        compiler = shutil.which("g++") or "C:/Strawberry/c/bin/g++.exe"
        with tempfile.TemporaryDirectory(prefix="fpvgate-history-retention-") as directory:
            path = Path(directory)
            shutil.copytree(ROOT / "tests/native/stubs", path, dirs_exist_ok=True)
            # The forward-declaration stub would shadow the real library.
            (path / "ArduinoJson.h").unlink()
            (path / "Arduino.h").write_text(ARDUINO, encoding="utf-8")
            for name in ("racehistory.cpp", "racehistory.h", "history_snapshot.h"):
                shutil.copyfile(ROOT / "lib/RACEHISTORY" / name, path / name)
            (path / "test.cpp").write_text(HARNESS, encoding="utf-8")
            (path / "debug.h").write_text("#pragma once\n#define DEBUG(...)\n", encoding="utf-8")
            (path / "esp_task_wdt.h").write_text(
                "#pragma once\n#define ESP_OK 0\n"
                "inline int esp_task_wdt_status(void*) { return 1; }\n"
                "inline void esp_task_wdt_reset() {}\n",
                encoding="utf-8",
            )
            json = next((ROOT / ".pio/libdeps").glob("*/ArduinoJson/src"))
            exe = path / "test.exe"
            subprocess.run([compiler, "-std=c++17", "-I", str(path), "-I", str(json),
                            str(path / "test.cpp"), str(path / "racehistory.cpp"), "-o", str(exe)], check=True)
            subprocess.run([str(exe)], check=True, timeout=20)


if __name__ == "__main__":
    unittest.main()
