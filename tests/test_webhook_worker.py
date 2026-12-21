"""Run production webhook queueing and dispatch with mocked tasks and HTTP."""
from pathlib import Path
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
#define WEBHOOK_NAME_LEN 24
#define WEBHOOK_EV_START 1
#define WEBHOOK_EV_STOP 2
#define WEBHOOK_EV_LAP 4
#define WEBHOOK_EV_LEADER 8
#define WEBHOOK_EV_ALL 15
using portMUX_TYPE = int;
#define portMUX_INITIALIZER_UNLOCKED 0
void taskENTER_CRITICAL(int* lock) { assert(!*lock); ++*lock; }
void taskEXIT_CRITICAL(int* lock) { assert(*lock == 1); --*lock; }
using TaskHandle_t = void*;
constexpr int pdPASS = 1, pdTRUE = 1, portMAX_DELAY = 1000, WL_CONNECTED = 1;
constexpr int HTTP_CODE_OK = 200, HTTP_CODE_ACCEPTED = 202;
constexpr int pdMS_TO_TICKS(int n) { return n; }
void (*entry)(void*) = nullptr;
void* taskContext = nullptr;
unsigned notifications = 0;
uint32_t nowMs = 100;
uint32_t millis() { return nowMs; }
int xTaskCreatePinnedToCore(void (*fn)(void*), const char*, unsigned, void* context,
                           unsigned, TaskHandle_t* handle, int core) {
    assert(core == 0);
    entry = fn;
    taskContext = *handle = context;
    return pdPASS;
}
void xTaskNotifyGive(TaskHandle_t) { ++notifications; }
struct Idle {};
unsigned ulTaskNotifyTake(int, int) {
    if (!notifications) throw Idle{};
    notifications = 0;
    return 1;
}
void vTaskDelay(int ticks) { nowMs += ticks; }
size_t strlcpy(char* to, const char* from, size_t cap) {
    snprintf(to, cap, "%s", from);
    return std::strlen(from);
}
struct WiFiStub {
    int status() { return WL_CONNECTED; }
    int softAPgetStationNum() { return 0; }
} WiFi;
int send(const char*);
struct HTTPClient {
    std::string url;
    bool begin(const char* value) { url = value; return true; }
    void setTimeout(int) {}
    void setConnectTimeout(int) {}
    void addHeader(const char*, const char*) {}
    int POST(const char*) { return send(url.c_str()); }
    void end() {}
};
'''

CHECKS = r'''
std::vector<std::string> deliveries;
int reply = 500;
int send(const char* url) {
    assert(!webhookMux);
    deliveries.emplace_back(url);
    return reply;
}
void drain() {
    try { entry(taskContext); } catch (const Idle&) { return; }
    assert(false);
}
int main() {
    WebhookManager manager;
    manager.begin();
    assert(manager.addWebhook("192.0.2.1", "LED", WEBHOOK_EV_LAP));
    for (int i = 0; i < 5; ++i) manager.triggerLap();
    assert(deliveries.empty());
    drain();
    assert(deliveries.size() == 3);
    WebhookDevice device;
    assert(manager.getDevice(0, device));
    assert(device.lastCode == 500 && WebhookManager::isBackedOff(device, millis()));
    assert(manager.triggerFlash() == 1);
    reply = 204;
    drain();
    assert(deliveries.size() == 4 && deliveries.back().find("/flash") != std::string::npos);
    assert(manager.getDevice(0, device) && device.lastCode == 204 && device.failStreak == 0);

    manager.triggerLap();
    assert(manager.removeWebhook("192.0.2.1"));
    assert(manager.addWebhook("192.0.2.2", "Replacement", WEBHOOK_EV_LAP));
    drain();
    assert(deliveries.size() == 4);
    manager.triggerLap();
    manager.setEnabled(false);
    drain();
    assert(deliveries.size() == 4);
    assert(manager.queueJSON("192.0.2.2", "{}") == 1);
    drain();
    assert(deliveries.size() == 5 && deliveries.back().find("192.0.2.2/webhook") != std::string::npos);
}
'''


class WebhookWorkerTests(unittest.TestCase):
    def test_worker_isolates_http_and_skips_stale_or_backed_off_race_requests(self):
        directory = ROOT / "lib/WEBHOOK"
        production = "\n".join(
            re.sub(r"^#include.*$", "", (directory / file).read_text(encoding="utf-8"), flags=re.M)
            for file in ("webhook.h", "webhook.cpp")
        )
        compiler = shutil.which("g++") or "C:/Strawberry/c/bin/g++.exe"
        with tempfile.TemporaryDirectory(prefix="fpvgate-webhook-") as temporary:
            path = Path(temporary)
            source, exe = path / "test.cpp", path / "test.exe"
            source.write_text(STUBS + production + CHECKS, encoding="utf-8")
            subprocess.run([compiler, "-std=c++17", str(source), "-o", str(exe)], check=True)
            subprocess.run([str(exe)], check=True, timeout=10)
