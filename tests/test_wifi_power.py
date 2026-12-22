"""Run the production region handler and loop-side power code against a fake driver."""
import pathlib
import subprocess
import tempfile
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[1]


class WifiPower(unittest.TestCase):
    def test_region_api(self):
        src = (ROOT/'lib/WEBSERVER/webserver.cpp').read_text()
        handler = src.split('auto *wifiPowerHandler = ', 1)[1].split('wifiPowerHandler->setMethod', 1)[0]
        radio = (ROOT/'lib/WEBSERVER/gate_wifi.h').read_text()
        head = radio[radio.index('namespace GateWifi'):radio.index('    void listen()')]
        methods = radio[radio.index('    bool requestRegion'):radio.index('    bool apply(')]
        harness = r"""
#include <ArduinoJson.h>
#include <atomic>
#include <cassert>
#include <cstring>
#include <string>
#include "wifi_policy.h"
struct Config {
    unsigned saved = 1, region = 0, writes = 0;
    unsigned wifiPolicy() const { return saved; }
    unsigned wifiRegion() const { return region; }
    void setWifiRegion(unsigned value) { region = value; ++writes; }
};
using esp_err_t = int;
enum wifi_mode_t { WIFI_OFF, WIFI_STA, WIFI_AP };
enum { ESP_OK, ESP_FAIL, ESP_RST_BROWNOUT };
int reset = 0, now = 31000, power = 0;
bool failRead = false;
int millis() { return now; }
int esp_reset_reason() { return reset; }
int esp_wifi_set_max_tx_power(int q) { power = q; return ESP_OK; }
int esp_wifi_get_max_tx_power(int8_t* value) {
    *value = power;
    if (failRead) { failRead = false; return ESP_FAIL; }
    return ESP_OK;
}
""" + head + methods + r"""
};
}
struct AsyncWebServerRequest {
    int status = 0;
    void send(int code, const char*, const char*) { status = code; }
};
struct AsyncCallbackJsonWebHandler {
    template<class F> AsyncCallbackJsonWebHandler(const char*, F) {}
};
struct Server {
    bool locked = false;
    bool networkLocked() { return locked; }
    GateWifi::Radio radioPolicy;
    int post(const char* body) {
        AsyncWebServerRequest response;
        JsonDocument doc;
        assert(!deserializeJson(doc, body));
        JsonVariant json = doc.as<JsonVariant>();
        auto callback = """ + handler[handler.index('[this]'):handler.rindex(');')] + r""";
        callback(&response, json);
        return response.status;
    }
};
using namespace GateWifi;
int main() {
    Server s;
    Config config;
    auto& r = s.radioPolicy;
    auto tick = [&](bool locked = false) { r.servicePower(config, locked, true, now); };
    auto status = [&] { return std::string(r.powerStatus(WIFI_AP)); };
    for (auto invalid : {"{}", "[]", R"({"region":1})", R"({"region":"UK"})", R"({"region":"uk"})",
                         R"({"region":"uk-eu","extra":1})", R"({"txPowerDbm":20})"})
        assert(s.post(invalid)==400);

    // Worldwide default after the 30 s boot hold.
    tick();
    assert(power==regionPower(Worldwide) && status()=="applied" && config.writes==0);

    s.locked=true;
    assert(s.post(R"({"region":"uk-eu"})")==409);
    s.locked=false;
    assert(s.post(R"({"region":"uk-eu"})")==202 && s.post(R"({"region":"us"})")==409);
    assert(status()=="pending");
    // A race starting after the request saves the region but defers the radio.
    tick(true);
    assert(config.region==UkEu && power==regionPower(Worldwide));
    tick();
    assert(power==regionPower(UkEu) && status()=="applied");

    if (limit==80) {
        // Driver failure rolls back, then retries no sooner than 10 s later.
        failRead=true;
        assert(s.post(R"({"region":"us"})")==202);
        tick();
        assert(config.region==Us && power==72 && status()=="failed");
        now+=5000; tick();
        assert(power==72);
        now+=5001; tick();
        assert(power==80 && status()=="applied");
        // Early boot and brownout hold 11 dBm and report limited.
        now=1000;
        GateWifi::Radio boot;
        boot.servicePower(config, false, true, now);
        assert(power==44 && std::string(boot.powerStatus(WIFI_AP))=="limited");
        now=31000;
        boot.servicePower(config, false, true, now);
        assert(power==80 && std::string(boot.powerStatus(WIFI_AP))=="applied");
        reset=ESP_RST_BROWNOUT;
        GateWifi::Radio brown;
        brown.servicePower(config, false, true, now);
        assert(power==44 && std::string(brown.powerStatus(WIFI_AP))=="limited");
        reset=0;
    } else {
        // An 11 dBm board saves the region but never writes above its ceiling.
        assert(s.post(R"({"region":"us"})")==202);
        tick();
        assert(config.region==Us && power==44 && status()=="applied");
    }
    assert(std::string(r.powerStatus(WIFI_OFF))=="off");
}
"""
        with tempfile.TemporaryDirectory() as tmp:
            test = pathlib.Path(tmp)/'power.cpp'
            test.write_text(harness)
            exe = test.with_suffix('.exe')
            jsonlib = next((ROOT/'.pio/libdeps').glob('*/ArduinoJson/src'))
            for cap in (44, 80):
                subprocess.run(['g++', '-std=c++17', f'-DFPVGATE_VALIDATED_TX_QDBM={cap}',
                                '-I', str(jsonlib), '-I', str(ROOT/'lib/CONFIG'),
                                str(test), '-o', str(exe)], check=True)
                subprocess.run([str(exe)], check=True)


if __name__ == '__main__':
    unittest.main()
