/** @jest-environment node */
// Run the production hotspot start, GateWifi::Radio and ELRS link code against
// a fake Wi-Fi driver. The driver models one reported behaviour: with
// WIFI_PROTOCOL_LR on either interface, phones cannot see the hotspot
// (espressif/arduino-esp32#1529). It does not simulate a real radio.
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');
const root = path.resolve(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8').replace(/\r\n/g, '\n');
const strip = (text) => text.replace(/^#pragma once.*$/gm, '').replace(/^#include.*$/gm, '');
const source = read('lib/ELRSBACKPACK/elrs_backpack.cpp');
const header = strip(read('lib/ELRSBACKPACK/elrs_backpack.h')).replace('private:', 'public:');
const radio = strip(read('lib/WEBSERVER/gate_wifi.h'));
const server = read('lib/WEBSERVER/webserver.cpp');

function method(name) {
  const start = source.search(new RegExp(`^(?:void|bool) ElrsBackpack::${name}\\(`, 'm'));
  if (start < 0) throw new Error(name);
  return source.slice(start, source.indexOf('\n}\n', start) + 3);
}
function between(text, from, to) {
  const start = text.indexOf(from);
  const end = text.indexOf(to, start);
  if (start < 0 || end < 0) throw new Error(from);
  return text.slice(start, end + to.length);
}
const roles = between(server, 'static wifi_mode_t effectiveWifiModeForRole', '\n}\n');
const machine = between(server, '    if (wifiMode == WIFI_AP && changeMode == WIFI_OFF && !locked',
  'if (wifiMode == changeMode) changeMode = WIFI_OFF;\n    }\n');

const cpp = `
#include <atomic>
#include <cassert>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <functional>
#include <string>
#include "wifi_policy.h"
#include "elrs_backpack_core.h"
#include "elrs_osd_core.h"
#include "elrs_pilot_osd.h"
#define DEBUG(...) ((void)0)
using SemaphoreHandle_t = void*;
using portMUX_TYPE = int;
#define portMUX_INITIALIZER_UNLOCKED 0
#define portMAX_DELAY 999
#define pdTRUE 1
#define portENTER_CRITICAL(x) ((void)(x))
#define portEXIT_CRITICAL(x) ((void)(x))
int xSemaphoreTake(void*, int) { return 1; }
void xSemaphoreGive(void*) {}
using esp_err_t = int;
enum { ESP_OK = 0, ESP_FAIL = -1, ESP_RST_BROWNOUT = 9 };
enum wifi_mode_t { WIFI_OFF, WIFI_STA, WIFI_AP, WIFI_AP_STA };
enum wifi_interface_t { WIFI_IF_STA, WIFI_IF_AP };
enum wifi_ps_type_t { WIFI_PS_NONE, WIFI_PS_MIN_MODEM };
enum wifi_bandwidth_t { WIFI_BW_HT20 = 1, WIFI_BW_HT40 };
enum wifi_second_chan_t { WIFI_SECOND_CHAN_NONE };
enum { WIFI_PROTOCOL_11B = 1, WIFI_PROTOCOL_11G = 2, WIFI_PROTOCOL_11N = 4, WIFI_PROTOCOL_LR = 8 };
enum { WIFI_SCAN_RUNNING = -1, WIFI_SCAN_FAILED = -2, AP_STARTED_BIT = 1 };
enum { WIFI_ALL_CHANNEL_SCAN = 1, WIFI_CONNECT_AP_BY_SIGNAL = 0, WL_IDLE_STATUS = 0 };
enum { ARDUINO_EVENT_WIFI_STA_DISCONNECTED = 5 };
struct wifi_country_t { char cc[3]; uint8_t schan, nchan; int8_t max_tx_power; };
struct wifi_sta_list_t { struct { int8_t rssi; } sta[10]; int num; };
using WiFiEvent_t = int;
struct WiFiEventInfo_t { struct { uint8_t reason; } wifi_sta_disconnected; };
struct esp_now_peer_info_t { uint8_t peer_addr[6]; uint8_t channel; wifi_interface_t ifidx; bool encrypt; };

uint32_t clockMs = 0;
uint32_t millis() { return clockMs; }
int esp_reset_reason() { return 1; }

struct Driver {
    wifi_mode_t mode = WIFI_OFF;
    int protocol[2], bandwidth[2], channel = 0, starts = 0, inits = 0;
    uint8_t mac[6], firstChannel = 1;
    bool beaconing = false, espnow = false;
    wifi_ps_type_t sleep = WIFI_PS_MIN_MODEM;
    // Faults to inject.
    bool apStaFails = false, espnowFails = false, macFails = false;
    void reset() {
        protocol[0] = protocol[1] = 7; bandwidth[0] = bandwidth[1] = WIFI_BW_HT40;
        memset(mac, 2, 6); channel = 0; beaconing = espnow = false; sleep = WIFI_PS_MIN_MODEM;
    }
    bool visible() const {
        return (mode & WIFI_AP) && beaconing && !((protocol[0] | protocol[1]) & WIFI_PROTOCOL_LR);
    }
} driver;
esp_err_t esp_wifi_set_protocol(wifi_interface_t i, uint8_t p) { driver.protocol[i] = p; return ESP_OK; }
esp_err_t esp_wifi_get_protocol(wifi_interface_t i, uint8_t* p) { *p = driver.protocol[i]; return ESP_OK; }
esp_err_t esp_wifi_set_bandwidth(wifi_interface_t i, wifi_bandwidth_t b) { driver.bandwidth[i] = b; return ESP_OK; }
esp_err_t esp_wifi_set_mac(wifi_interface_t, const uint8_t* mac) {
    if (driver.macFails) return ESP_FAIL;
    memcpy(driver.mac, mac, 6); return ESP_OK;
}
esp_err_t esp_wifi_get_channel(uint8_t* c, wifi_second_chan_t*) { *c = driver.channel; return ESP_OK; }
esp_err_t esp_wifi_set_ps(wifi_ps_type_t p) { driver.sleep = p; return ESP_OK; }
esp_err_t esp_wifi_get_ps(wifi_ps_type_t* p) { *p = driver.sleep; return ESP_OK; }
int8_t txPower = 0;
esp_err_t esp_wifi_set_max_tx_power(int8_t p) { txPower = p; return ESP_OK; }
esp_err_t esp_wifi_get_max_tx_power(int8_t* p) { *p = txPower; return ESP_OK; }
esp_err_t esp_wifi_get_country(wifi_country_t* c) { *c = {{'0','1',0}, driver.firstChannel, 13, 20}; return ESP_OK; }
esp_err_t esp_wifi_scan_stop() { return ESP_OK; }
esp_err_t esp_wifi_ap_get_sta_list(wifi_sta_list_t* l) { l->num = 0; return ESP_OK; }
esp_err_t esp_now_init() { ++driver.inits; if (driver.espnowFails) return ESP_FAIL; driver.espnow = true; return ESP_OK; }
void esp_now_deinit() { driver.espnow = false; }
template <class F> esp_err_t esp_now_register_recv_cb(F) { return ESP_OK; }
template <class F> esp_err_t esp_now_register_send_cb(F) { return ESP_OK; }
void esp_now_unregister_recv_cb() {}
void esp_now_unregister_send_cb() {}
esp_err_t esp_now_add_peer(const esp_now_peer_info_t*) { return ESP_OK; }
void onReceive() {}
void onSent() {}

struct FakeWiFi {
    void setAutoReconnect(bool) {}
    void onEvent(std::function<void(WiFiEvent_t, WiFiEventInfo_t)>, int) {}
    bool mode(wifi_mode_t m) {
        if (m == WIFI_OFF) { driver.mode = m; driver.reset(); return true; }
        if (m == WIFI_AP_STA && driver.apStaFails) return false;
        if (driver.mode == WIFI_OFF) driver.reset();
        driver.mode = m; return true;
    }
    wifi_mode_t getMode() { return driver.mode; }
    int getStatusBits() { return driver.beaconing ? AP_STARTED_BIT : 0; }
    int scanNetworks(bool, bool, bool, int) { return 0; }
    int scanComplete() { return 0; }
    void scanDelete() {}
    int channel(int) { return 1; }
    int RSSI(int = 0) { return -60; }
    bool softAPConfig(int, int, int) { return true; }
    bool softAP(const char*, const char*, int channel, int, int) {
        ++driver.starts; driver.channel = channel; driver.beaconing = true; return true;
    }
    void setHostname(const char*) {}
    void setScanMethod(int) {}
    void setSortMethod(int) {}
    void begin(const char*, const char*) {}
} WiFi;

struct Config {
    unsigned wifiPolicy() { return 0; }
    unsigned wifiRegion() { return 0; }
    void setWifiRegion(unsigned) {}
    const char* getSsid() { return ""; }
    const char* getPassword() { return ""; }
};
struct LapTimer { bool running = false; bool isRaceRunning() { return running; } };
struct C5Link {};
struct C5MultiPilot {};
struct C5RaceControl {
    struct Status { bool running = false, busy = false; };
    Status status() { return {}; }
};
std::atomic<bool> inFlight{false}, failed{false};
bool due(uint32_t now, uint32_t deadline) { return int32_t(now - deadline) >= 0; }
${header}
ElrsBackpack elrsBackpack;
${['suspend', 'racing', 'afterModeSet', 'hotspotFailed', 'hotspotLost', 'afterApStarted', 'faultLocked',
    'recoverLocked', 'startLocked', 'stopLocked', 'stop'].map(method).join('\n')}
${radio.slice(0, radio.indexOf('    void describe('))}
};
}
struct Beeper { void beep(int) {} void on(int) {} void blink(int) {} } beeper;
${roles}
struct Gate {
    GateWifi::Radio radioPolicy;
    Config config, *conf = &config;
    Beeper *buz = &beeper, *led = &beeper;
    wifi_mode_t wifiMode = WIFI_OFF, changeMode = WIFI_AP;
    uint32_t changeTimeMs = 0;
    int ipAddress = 0, netMsk = 0, lastStatus = 0;
    const char *wifi_hostname = "fpvgate", *wifi_ap_password = "fpvgate1";
    std::string wifi_ap_ssid = "FPVGate_TEST";
    void startServices() {}
    void tick(uint32_t currentTimeMs, bool locked) {
${machine}
    }
    void run(uint32_t ms, bool locked = false) {
        for (uint32_t end = clockMs + ms; clockMs < end; clockMs += 10) {
            tick(clockMs, locked);
            elrsBackpack.recoverLocked(clockMs);
        }
    }
};
LapTimer timer;
void boot(bool enabled = true) {
    elrsBackpack.~ElrsBackpack();
    new (&elrsBackpack) ElrsBackpack();
    driver = Driver(); driver.reset(); clockMs = 0; timer.running = false;
    elrsBackpack.networkMutex_ = &driver;
    elrsBackpack.timer_ = &timer;
    elrsBackpack.settings_.enabled = enabled;
    elrsBackpack.settings_.hasUid = 1;
    memset(elrsBackpack.settings_.uid, 0x42, 6);
}

int main() {
    // The report: turning ELRS on must leave a hotspot that phones can see.
    { boot(); Gate gate; gate.run(20000);
      assert(driver.visible() && driver.mode == WIFI_AP_STA && driver.channel == 1 && driver.starts == 1);
      assert(elrsBackpack.ready_ && driver.espnow && driver.mac[0] == 0x42);
      assert(driver.protocol[WIFI_IF_STA] == 7 && driver.bandwidth[WIFI_IF_STA] == WIFI_BW_HT20);
      assert(driver.sleep == WIFI_PS_NONE); }

    // ELRS off is unchanged.
    { boot(false); Gate gate; gate.run(20000);
      assert(driver.visible() && driver.mode == WIFI_AP && driver.channel == 6 && !driver.espnow); }

    // The mode ELRS needs never starts: the hotspot comes up without it.
    { boot(); driver.apStaFails = true; Gate gate; gate.run(20000);
      assert(driver.visible() && driver.mode == WIFI_AP && driver.channel == 6);
      assert(!elrsBackpack.enabled() && !strcmp(elrsBackpack.suspended_.load(), "hotspot")); }

    // Channel 1 not allowed here: the same.
    { boot(); driver.firstChannel = 3; Gate gate; gate.run(20000);
      assert(driver.visible() && driver.mode == WIFI_AP && !elrsBackpack.enabled()); }

    // One failed start is retried with ELRS still on.
    { boot(); driver.apStaFails = true; Gate gate; gate.run(2000); driver.apStaFails = false; gate.run(20000);
      assert(driver.visible() && elrsBackpack.enabled() && elrsBackpack.ready_); }

    // The hotspot dies later: ELRS is dropped, but not during a race.
    { boot(); Gate gate; gate.run(20000); driver.beaconing = false;
      gate.run(30000, true); assert(elrsBackpack.enabled() && driver.starts == 1);
      gate.run(20000); assert(driver.visible() && driver.mode == WIFI_AP && !elrsBackpack.enabled()); }

    // A short glitch does not drop it.
    { boot(); Gate gate; gate.run(20000); driver.beaconing = false; gate.run(2500);
      driver.beaconing = true; gate.run(20000);
      assert(elrsBackpack.enabled() && driver.starts == 1); }

    // ESP-NOW failing to start leaves the hotspot alone and is retried, with
    // the OSD off as well, but not during a race.
    { boot(); driver.espnowFails = true; Gate gate; gate.run(3000);
      assert(driver.visible() && !elrsBackpack.ready_ && !strcmp(elrsBackpack.linkError_.load(), "espnow"));
      driver.espnowFails = false; timer.running = true; gate.run(20000, true); assert(!elrsBackpack.ready_);
      timer.running = false; gate.run(1000);
      assert(elrsBackpack.ready_ && driver.starts == 1 && !*elrsBackpack.linkError_.load()); }

    { boot(); driver.macFails = true; Gate gate; gate.run(3000);
      assert(driver.visible() && !strcmp(elrsBackpack.linkError_.load(), "mac")); }
    puts("hotspot assertions passed");
}
`;

test('the hotspot stays visible and outranks ELRS', () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'fpvgate-elrs-hotspot-'));
  const executable = path.join(temp, process.platform === 'win32' ? 'test.exe' : 'test');
  const compiler = process.env.CXX || (process.platform === 'win32' && fs.existsSync('C:/Strawberry/c/bin/g++.exe')
    ? 'C:/Strawberry/c/bin/g++.exe' : 'g++');
  try {
    const file = path.join(temp, 'hotspot.cpp');
    fs.writeFileSync(file, cpp);
    execFileSync(compiler, ['-std=c++11', '-Wall', '-Wextra', '-Ilib/ELRSBACKPACK', '-Ilib/CONFIG', file, '-o', executable], { cwd: root });
    expect(execFileSync(executable, { encoding: 'utf8' })).toContain('hotspot assertions passed');
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
}, 60000);
