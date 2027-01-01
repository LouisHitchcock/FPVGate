#pragma once
#include <WiFi.h>
#include <esp_wifi.h>
#include <atomic>
#include "wifi_policy.h"

namespace GateWifi {
class Radio {
    std::atomic<const char*> failure{nullptr};
    std::atomic<int> error{0};
    std::atomic<int> scores[3]{};
    std::atomic<const char*> selection{"none"};
    std::atomic<int> configured{0};
    std::atomic<int> pendingRegion{-1};
    std::atomic<int> region{Worldwide};
    std::atomic<int> goal{44};
    std::atomic<bool> powerFailed{false};
    uint32_t lastPowerTry = 0;
    int countryLimit = limit;
    uint32_t scanStart = 0, sample = 0;
    bool weak = false;
    uint8_t first = 1, end = 12;
    std::atomic<int> networks{-1};
    std::atomic<unsigned> startFailures{0};
    bool check(const char* operation, esp_err_t result) {
        if (result == ESP_OK) return true;
        error = result;
        failure = operation;
        return false;
    }
 public:
    Recovery recovery;
    Policy active;
    std::atomic<int> reason{-1};
    std::atomic<unsigned> retries{0};
    bool scanning = false;

    void listen() {
        WiFi.setAutoReconnect(false);
        WiFi.onEvent([this](WiFiEvent_t, WiFiEventInfo_t info) {
            reason = info.wifi_sta_disconnected.reason;
        }, ARDUINO_EVENT_WIFI_STA_DISCONNECTED);
    }

    void failedStart(const char* operation) {
        ++startFailures;
        if (operation) check(operation, ESP_FAIL);
    }

    unsigned startupDelay() const {
        return startFailures.load() ? 5000 : 500;
    }

    int allowed(int channel, bool backpack) {
        if (channel >= first && channel < end) return channel;
        selection = "country restriction";
        if (backpack || first >= end) return 0;
        return first;
    }

    bool requestRegion(int value) {
        int empty = -1;
        return value >= 0 && value < RegionCount && pendingRegion.compare_exchange_strong(empty, value);
    }

    bool regionPending() const { return pendingRegion.load() >= 0; }

    bool setPower(int requested) {
        int8_t actual;
        if (!check("power", esp_wifi_set_max_tx_power(requested)) ||
            !check("read power", esp_wifi_get_max_tx_power(&actual)) ||
            !check("power exceeds ceiling", actual <= requested ? ESP_OK : ESP_FAIL)) return false;
        configured = requested;
        return true;
    }

    int safePower(int requested) const {
        if (requested > 44 && (millis() < 30000 || startFailures.load() || esp_reset_reason() == ESP_RST_BROWNOUT))
            requested = 44;
        return requested > countryLimit ? countryLimit : requested;
    }

    // Runs every loop pass; the main loop owns radio changes. A saved region
    // takes effect between races, and safePower holds 11 dBm early in boot or
    // after a brownout, then this raises it once conditions allow.
    void servicePower(Config& config, bool locked, bool ready, uint32_t now) {
        const int requested = pendingRegion.load();
        if (requested >= 0) {
            config.setWifiRegion(requested);
            powerFailed = false;
            pendingRegion = -1;
        }
        region = config.wifiRegion();
        goal = regionPower(region);
        if (!ready || locked || scanning) return;
        const int want = safePower(goal);
        const int previous = configured.load();
        if (want == previous || (powerFailed && now - lastPowerTry < 10000)) return;
        lastPowerTry = now;
        powerFailed = !setPower(want);
        if (powerFailed && previous) setPower(previous);
    }

    const char* powerStatus(wifi_mode_t mode) const {
        if (regionPending()) return "pending";
        if (mode == WIFI_OFF) return "off";
        if (powerFailed) return "failed";
        return configured.load() < goal.load() ? "limited" : "applied";
    }

    bool apply(wifi_interface_t iface) {
        wifi_country_t country{};
        if (!check("country", esp_wifi_get_country(&country))) return false;
        first = country.schan > 0 ? country.schan : 1;
        end = country.schan + country.nchan;
        if (end > 12) end = 12;
        // Setting power itself changes country.max_tx_power in IDF. Capture
        // the cap before the first write so a lower setting can be undone.
        countryLimit = limit;
        if (country.max_tx_power > 0 && limit > country.max_tx_power * 4)
            countryLimit = country.max_tx_power * 4;
        if (!setPower(safePower(goal))) return false;
        check("HT20", esp_wifi_set_bandwidth(iface, WIFI_BW_HT20));
        check("b/g/n", esp_wifi_set_protocol(iface, WIFI_PROTOCOL_11B | WIFI_PROTOCOL_11G | WIFI_PROTOCOL_11N));
        if (iface == WIFI_IF_STA)
            check("modem sleep", esp_wifi_set_ps(active.awake() ? WIFI_PS_NONE : WIFI_PS_MIN_MODEM));
        return true;
    }

    // Return zero while the asynchronous passive survey is pending.
    int channel(bool backpack, uint32_t now) {
        if (backpack || active.channel()) {
            networks = -1;
            selection = backpack ? "ELRS" : "fixed";
            return backpack ? 1 : active.channel();
        }
        int count = WIFI_SCAN_FAILED;
        if (!scanning) {
            scanStart = now;
            if (WiFi.mode(WIFI_STA) && apply(WIFI_IF_STA))
                count = WiFi.scanNetworks(true, true, true, 115);
        } else count = WiFi.scanComplete();
        scanning = count == WIFI_SCAN_RUNNING && now - scanStart < 2200;
        if (scanning) return 0;
        if (count == WIFI_SCAN_RUNNING) check("scan stop", esp_wifi_scan_stop());
        networks = count < 0 ? -1 : count;
        Survey survey;
        for (int i = 0; i < count && i < 255; ++i) survey.add(WiFi.channel(i), WiFi.RSSI(i));
        WiFi.scanDelete();
        for (int i = 0; i < 3; ++i) scores[i] = survey.cost[1 + 5*i];
        selection = count < 0 ? "scan failed, fallback" : "lowest overlap";
        return survey.best();
    }

    unsigned slowdown(uint32_t now, wifi_mode_t role) {
        if (!active.adaptive()) return 1;
        if (now - sample >= 2500) {
            sample = now;
            weak = false;
            if (role == WIFI_STA) weak = !recovery.online || WiFi.RSSI() < -75;
            if (role == WIFI_AP) {
                wifi_sta_list_t list{};
                if (check("signal sample", esp_wifi_ap_get_sta_list(&list)))
                    for (int i = 0; i < list.num; ++i) weak |= list.sta[i].rssi < -75;
            }
        }
        return weak ? 3 : 1;
    }

    void describe(JsonDocument& doc, wifi_mode_t mode) {
        doc["txPowerStatus"] = powerStatus(mode);
        doc["region"] = regions[region].id;
        doc["txPowerDbm"] = nominalDbm(goal);
        doc["boardLimited"] = regions[region].qdbm > limit;
        auto list = doc["regions"].to<JsonArray>();
        for (auto& info : regions) {
            auto entry = list.add<JsonObject>();
            entry["id"] = info.id;
            entry["label"] = info.label;
            entry["regionTxPowerDbm"] = nominalDbm(info.qdbm);
            entry["txPowerDbm"] = nominalDbm(info.qdbm < limit ? info.qdbm : limit);
        }
        doc["radioMode"] = int(mode);
        if (mode != WIFI_OFF) doc["targetQdBm"] = configured.load();
        doc["startFailures"] = startFailures.load();
        doc["boardLimitQdBm"] = limit;
        doc["resetReason"] = int(esp_reset_reason());
        doc["brownout"] = esp_reset_reason() == ESP_RST_BROWNOUT;
        doc["retries"] = retries.load();
        if (reason >= 0) doc["disconnectReason"] = reason.load();
        doc["selection"] = selection.load();
        if (networks.load() >= 0) {
            doc["scannedNetworks"] = networks.load();
            for (auto& score : scores) doc["cost1_6_11"].add(score.load());
        }
        if (mode != WIFI_OFF) {
            int8_t power;
            uint8_t primary, protocol;
            wifi_second_chan_t secondary = WIFI_SECOND_CHAN_NONE;
            wifi_bandwidth_t bw;
            wifi_ps_type_t ps;
            wifi_country_t country{};
            if (check("country", esp_wifi_get_country(&country))) doc["country"] = String(country.cc[0]) + country.cc[1];
            if (check("read power", esp_wifi_get_max_tx_power(&power))) {
                doc["driverQdBm"] = power;
                doc["driverTxPowerDbm"] = nominalDbm(power);
            }
            if (check("channel", esp_wifi_get_channel(&primary, &secondary))) {
                doc["channel"] = primary;
                if (secondary == WIFI_SECOND_CHAN_NONE || secondary == WIFI_SECOND_CHAN_ABOVE ||
                    secondary == WIFI_SECOND_CHAN_BELOW) doc["secondary"] = int(secondary);
            }
            for (int i = 0; i < 2; ++i) {
                if (!(mode & (1 << i))) continue;
                auto iface = i ? WIFI_IF_AP : WIFI_IF_STA;
                if (check("bandwidth", esp_wifi_get_bandwidth(iface, &bw)))
                    doc[i ? "apMHz" : "staMHz"] = bw == WIFI_BW_HT20 ? 20 : 40;
                if (check("protocol", esp_wifi_get_protocol(iface, &protocol)))
                    doc[i ? "apProtocols" : "staProtocols"] = protocol;
            }
            if ((mode & WIFI_STA) && check("sleep", esp_wifi_get_ps(&ps))) doc["sleep"] = int(ps);
            if (mode & WIFI_AP) {
                wifi_sta_list_t list{};
                if (check("clients", esp_wifi_ap_get_sta_list(&list))) {
                    doc["clients"] = list.num;
                    auto values = doc["clientRssi"].to<JsonArray>();
                    for (int i = 0; i < list.num; ++i) values.add(list.sta[i].rssi);
                }
            }
        }
        if (failure.load()) {
            doc["failedOperation"] = failure.load();
            doc["driverError"] = esp_err_to_name(error.load());
        }
    }
};
}
