"""Run the production linked-gate sender with mocked tasks and HTTP."""
from pathlib import Path
import os
import re
import shutil
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]

STUBS = r'''
#include <cassert>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <string>
#include <vector>
#define DEBUG(...) ((void)0)
#define RACE_SYNC_MASTER 1
#define RACE_SYNC_SLAVE 2
using String = std::string;
using portMUX_TYPE = int;
#define portMUX_INITIALIZER_UNLOCKED 0
void taskENTER_CRITICAL(int* lock) { assert(!*lock); ++*lock; }
void taskEXIT_CRITICAL(int* lock) { assert(*lock == 1); --*lock; }
using TaskHandle_t = void*;
constexpr int pdPASS = 1, pdTRUE = 1, portMAX_DELAY = 1000;
void (*entry)(void*) = nullptr;
void* taskContext = nullptr;
int creations = 0;
bool createFails = false;
unsigned notifications = 0;
uint32_t nowMs = 100;
uint32_t millis() { return nowMs; }
int xTaskCreatePinnedToCore(void (*fn)(void*), const char*, unsigned, void* context, unsigned, TaskHandle_t* handle, int) {
    ++creations;
    if (createFails) return 0;
    entry = fn; taskContext = *handle = context; return pdPASS;
}
void xTaskNotifyGive(TaskHandle_t) { ++notifications; }
struct Idle {};
unsigned ulTaskNotifyTake(int, int) { if (!notifications) throw Idle{}; notifications = 0; return 1; }
size_t strlcpy(char* to, const char* from, size_t cap) { snprintf(to, cap, "%s", from); return strlen(from); }
struct Value { std::string* out; const char* key;
    void operator=(uint32_t v) { *out += std::string(key) + "=" + std::to_string(v) + ";"; }
    void operator=(const std::string& v) { *out += std::string(key) + "=" + v + ";"; } };
struct JsonDocument { std::string text; Value operator[](const char* key) { return {&text, key}; } };
void serializeJson(const JsonDocument& doc, String& out) { out = doc.text; }
int send(const std::string& url, const std::string& body);
struct HTTPClient {
    std::string url;
    bool begin(const char* value) { url = value; return true; }
    void setTimeout(int) {}
    void setConnectTimeout(int) {}
    void addHeader(const char*, const char*) {}
    int POST(const String& body) { return send(url, body); }
    void end() {}
};
struct Config {
    int mode = 0;
    std::vector<std::string> timers;
    std::string master;
    int getRaceSyncMode() { return mode; }
    uint8_t getSyncedTimerCount() { return timers.size(); }
    const char* getSyncedTimer(uint8_t i) { return timers[i].c_str(); }
    const char* getMasterHostname() { return master.c_str(); }
    const char* getPilotCallsign() { return "Ann"; }
    const char* getPilotPhonetic() { return "An"; }
    uint32_t getPilotColor() { return 7; }
};
'''

CHECKS = r'''
using C = GateSync::Command;
std::vector<std::string> sent;
std::string body, dead = "none";
uint32_t cost = 0;
int send(const std::string& url, const std::string& text) {
    assert(!gateSyncMux);          // never while holding the lock
    sent.push_back(url.substr(7)); body = text; nowMs += cost;
    return url.find(dead) == std::string::npos ? 200 : -1;
}
std::string drain() {
    sent.clear();
    try { entry(taskContext); } catch (const Idle&) {}
    std::string all; for (auto& s : sent) all += s + " "; return all;
}
int main() {
    Config config; GateSync sync;
    sync.command(C::Start); sync.lap(1);            // before begin()
    sync.begin(&config, "fpvgate");
    // Not linked: no task, so no stack taken from the heap.
    config.timers = {"a", "b", "c"}; config.master = "m";
    sync.command(C::Start); sync.lap(1); assert(creations == 0);

    config.mode = RACE_SYNC_MASTER;
    sync.lap(1); assert(creations == 0);            // laps go from a synced timer only
    sync.command(C::Start);
    assert(sent.empty() && creations == 1);         // the caller never sends
    assert(drain() == "a/timer/start b/timer/start c/timer/start ");
    sync.command(C::Stop); sync.command(C::Clear); assert(creations == 1);
    assert(drain() == "a/timer/stop b/timer/stop c/timer/stop a/timer/clearLaps b/timer/clearLaps c/timer/clearLaps ");

    // A missing timer goes last until it answers again.
    dead = "a/"; sync.command(C::Start); drain();
    sync.command(C::Stop); assert(drain() == "b/timer/stop c/timer/stop a/timer/stop ");
    dead = "none"; sync.command(C::Start); drain();
    sync.command(C::Stop); assert(drain() == "a/timer/stop b/timer/stop c/timer/stop ");

    // Stop overtakes a start that is still waiting, but nothing else.
    sync.command(C::Clear); sync.command(C::Start); sync.command(C::Stop);
    assert(drain() == "a/timer/clearLaps b/timer/clearLaps c/timer/clearLaps a/timer/stop b/timer/stop c/timer/stop ");

    // Laps: in order, bounded, and not sent long after the event.
    config.mode = RACE_SYNC_SLAVE; config.master = "";
    sync.lap(1); assert(drain().empty());
    config.master = "192.168.4.1"; sync.command(C::Start);
    sync.lap(12345); assert(drain() == "192.168.4.1/timer/remoteLap ");
    assert(body == "lapTimeMs=12345;pilotName=Ann;pilotPhonetic=An;pilotColor=7;slaveHostname=fpvgate.local;");
    for (int i = 0; i < 50; ++i) sync.lap(i);
    drain(); assert(sent.size() == GateSync::QUEUE_SIZE);
    cost = 1500; dead = "192"; for (int i = 0; i < 20; ++i) sync.lap(i);
    drain(); assert(sent.size() == 7);              // 10 s of retries, then the rest are too old

    // No memory for the task: dropped, and tried again next time.
    GateSync other; other.begin(&config, "fpvgate"); createFails = true; other.lap(1);
    createFails = false; cost = 0; other.lap(2); drain(); assert(sent.size() == 1 && body.find("lapTimeMs=2;") == 0);
}
'''


class GateSyncTests(unittest.TestCase):
    def test_sender_never_blocks_the_caller_and_keeps_order(self):
        directory = ROOT / "lib/GATESYNC"
        production = "\n".join(
            re.sub(r"^#include.*$", "", (directory / file).read_text(encoding="utf-8"), flags=re.M)
            for file in ("gatesync.h", "gatesync.cpp"))
        compiler = os.environ.get("CXX") or shutil.which("g++") or "C:/Strawberry/c/bin/g++.exe"
        with tempfile.TemporaryDirectory(prefix="fpvgate-sync-") as temporary:
            source, exe = Path(temporary) / "test.cpp", Path(temporary) / "test.exe"
            source.write_text(STUBS + production + CHECKS, encoding="utf-8")
            subprocess.run([compiler, "-std=c++17", "-Wall", "-Wextra", "-Werror", str(source), "-o", str(exe)], check=True)
            subprocess.run([str(exe)], check=True, timeout=10)

    def test_race_path_has_no_http(self):
        web = (ROOT / "lib/WEBSERVER/webserver.cpp").read_text(encoding="utf-8")
        self.assertNotIn("HTTPClient", web)
        self.assertNotIn("releaseRx", web)
        for start in ("void Webserver::triggerStart()", "auto handleStart = "):
            body = web[web.index(start):][:2600]
            self.assertLess(body.index("timer->start()"), body.index("Command::Start"))


if __name__ == "__main__":
    unittest.main()
