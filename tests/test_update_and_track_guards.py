"""Updates and track changes: refused in a race, and safe afterwards."""
from pathlib import Path
import os
import re
import shutil
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
WEB = (ROOT / "lib/WEBSERVER/webserver.cpp").read_text(encoding="utf-8")
TIMER = (ROOT / "lib/LAPTIMER/laptimer.cpp").read_text(encoding="utf-8")


def run(source):
    compiler = os.environ.get("CXX") or shutil.which("g++") or "C:/Strawberry/c/bin/g++.exe"
    with tempfile.TemporaryDirectory(prefix="fpvgate-guard-") as temporary:
        path, exe = Path(temporary) / "test.cpp", Path(temporary) / "test.exe"
        path.write_text(source, encoding="utf-8")
        subprocess.run([compiler, "-std=c++17", "-Wall", "-Wextra", str(path), "-o", str(exe)], check=True)
        subprocess.run([str(exe)], check=True, timeout=10)


class GuardTests(unittest.TestCase):
    def test_updates(self):
        start = WEB.index("    const auto otaBlocked = ")
        block = WEB[start:WEB.index("    ElegantOTA.setAutoReboot(false);", start)]
        window = re.search(r"static constexpr uint32_t OTA_ABANDONED_MS.*", WEB).group()
        run(r'''
#include <cassert>
#include <cstdint>
#include <cstring>
#include <functional>
#include <string>
#include <vector>
uint32_t nowMs = 100000; uint32_t millis() { return nowMs; }
volatile uint32_t otaActivityMs = 0;
''' + window + r'''
struct { bool open = false; int aborts = 0; bool isRunning() { return open; } void abort() { open = false; ++aborts; } } Update;
struct { std::function<void()> start; std::function<void(size_t, size_t)> progress;
    void onStart(std::function<void()> f) { start = f; } void onProgress(std::function<void(size_t, size_t)> f) { progress = f; } } ElegantOTA;
struct AsyncWebServerRequest { std::string path, reply; int code = 0; std::string url() { return path; }
    void send(int c, const char*, const char* text) { code = c; reply = text; } };
enum { HTTP_GET, HTTP_POST };
struct Route { std::function<void(AsyncWebServerRequest*)> handler; std::function<bool(AsyncWebServerRequest*)> filter;
    void setFilter(std::function<bool(AsyncWebServerRequest*)> f) { filter = f; } };
struct Gate {
    struct { std::vector<Route> routes; Route& on(const char*, int, std::function<void(AsyncWebServerRequest*)> h) {
        routes.reserve(8); routes.push_back({h, {}}); return routes.back(); } } server;
    struct { bool busy = false; bool active() const { return busy; } } sdSetup_;
    bool racing = false; bool networkLocked() const { return racing; }
    void setup() {
''' + block + r'''
    }
    // What the gate's own routes answer; empty means the updater handles it.
    std::string ask(const char* path) { AsyncWebServerRequest r; r.path = path;
        for (auto& route : server.routes) if (route.filter(&r)) { route.handler(&r); assert(r.code == 409); return r.reply; }
        return ""; }
};
int main() {
    Gate g; g.setup();
    assert(g.ask("/ota/start") == "" && g.ask("/ota/upload") == "");
    g.racing = true; assert(g.ask("/ota/start").find("race") != std::string::npos && g.ask("/ota/upload") != "");
    g.racing = false; g.sdSetup_.busy = true; assert(g.ask("/ota/start").find("SD") != std::string::npos);
    g.sdSetup_.busy = false;
    // An upload in progress keeps the updater; a dropped one gives it up.
    ElegantOTA.start(); Update.open = true; assert(Update.aborts == 0);
    nowMs += 14000; assert(g.ask("/ota/start") != ""); ElegantOTA.progress(1, 2);
    nowMs += 14000; assert(g.ask("/ota/start") != "");
    nowMs += 1000; assert(g.ask("/ota/start") == "");
    ElegantOTA.start(); assert(Update.aborts == 1 && !Update.open);
    // Two uploads in a row (firmware, then filesystem) do not wait.
    assert(g.ask("/ota/start") == "");
}
''')

    def test_selected_track_survives_list_changes(self):
        def method(name, returns="void"):
            start = TIMER.index(f"{returns} LapTimer::{name}(")
            return TIMER[start:TIMER.index("\n}\n", start) + 3]
        run(r'''
#include <cassert>
#include <cstdint>
#include <cstdio>
#include <string>
#include <vector>
#define DEBUG(...) ((void)0)
struct Track { uint32_t trackId; std::string name; float distance; };
#define portENTER_CRITICAL(x) (void)(x)
#define portEXIT_CRITICAL(x) (void)(x)
struct LapTimer {
    struct SelectedTrack { uint32_t trackId = 0; float distance = 0; char name[128] = ""; } selectedTrack;
    int trackMux = 0; float totalDistanceTravelled = 0, distanceRemaining = 0;
    void setTrack(const Track*); void refreshTrack(const Track&); Track getSelectedTrack(); };
static void strlcpy(char* out, const char* in, size_t n) { std::snprintf(out, n, "%s", in); }
''' + method("setTrack") + method("refreshTrack") + method("getSelectedTrack", "Track") + r'''
int main() {
    std::vector<Track> list{{1, "One", 100}, {2, "Two", 200}};
    LapTimer timer; timer.setTrack(&list[1]);
    list.insert(list.begin(), Track{3, "Three", 300}); list.erase(list.begin() + 1); list.shrink_to_fit(); list.clear();
    assert(timer.getSelectedTrack().trackId == 2 && timer.getSelectedTrack().name == "Two");
    timer.totalDistanceTravelled = 50;
    timer.refreshTrack({2, "Two again", 250}); timer.refreshTrack({9, "Other", 1});
    assert(timer.getSelectedTrack().distance == 250 && timer.totalDistanceTravelled == 50);
    const Track same = timer.getSelectedTrack(); timer.setTrack(&same); assert(timer.getSelectedTrack().name == "Two again");
    timer.setTrack(nullptr); timer.refreshTrack({2, "x", 1}); assert(!timer.getSelectedTrack().trackId);
}
''')

    def test_track_changes_wait_for_the_race(self):
        for route in ("create", "update", "delete", "select", "clear"):
            body = WEB[WEB.index(f'"/tracks/{route}"'):][:420]
            self.assertIn("if (networkLocked())", body, route)


if __name__ == "__main__":
    unittest.main()
