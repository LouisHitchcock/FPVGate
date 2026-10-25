#include "elrs_osd.h"
#include "config.h"
#include "laptimer.h"
#include "c5link.h"
#include "c5multipilot.h"
#include "c5racecontrol.h"
#include <ArduinoJson.h>
#include <ESPAsyncWebServer.h>
#include <Preferences.h>
#include <MD5Builder.h>
#include <WiFi.h>
#include <esp_now.h>
#include <esp_wifi.h>
#include <esp_idf_version.h>
#include <stdlib.h>

ElrsOsd elrsOsd;

namespace {
// Only the Wi-Fi callback writes the completion counters. No allocation,
// rendering, network teardown or blocking work belongs in this callback.
std::atomic<uint32_t> ackOk{0}, ackFail{0}, sendErrors{0};
std::atomic<bool> inFlight{false}, failed{false};
#if ESP_IDF_VERSION >= ESP_IDF_VERSION_VAL(5, 5, 0)
void sent(const esp_now_send_info_t*, esp_now_send_status_t status) {
#else
void sent(const uint8_t*, esp_now_send_status_t status) {
#endif
    if (status == ESP_NOW_SEND_SUCCESS) ++ackOk;
    else { ++ackFail; failed.store(true); }
    inFlight.store(false);
}
bool due(uint32_t now, uint32_t deadline) { return int32_t(now - deadline) >= 0; }
void seconds(uint64_t ms, char* out, size_t size) {
    snprintf(out, size, "%llu.%02u", (unsigned long long)(ms / 1000), unsigned(ms % 1000 / 10));
}
bool number(AsyncWebServerRequest* req, const char* key, uint8_t& value, unsigned max) {
    if (!req->hasParam(key, true)) return true;
    String input = req->getParam(key, true)->value();
    if (input.isEmpty()) return false;
    for (size_t i = 0; i < input.length(); ++i) if (input[i] < '0' || input[i] > '9') return false;
    if (input.length() > 3) return false;
    const unsigned parsed = strtoul(input.c_str(), nullptr, 10);
    if (parsed > max) return false;
    value = parsed;
    return true;
}
}

void ElrsOsd::begin(Config* config, LapTimer* timer, C5Link* link,
                    C5MultiPilot* detector, C5RaceControl* race) {
    config_ = config; timer_ = timer; link_ = link; detector_ = detector; race_ = race;
    networkMutex_ = xSemaphoreCreateMutex();
    Preferences prefs;
    if (prefs.begin("elrsosd", true)) {
        Settings stored;
        if (prefs.getBytesLength("settings") == sizeof(stored) &&
            prefs.getBytes("settings", &stored, sizeof(stored)) == sizeof(stored) &&
            stored.version == 1 && stored.enabled <= 1 && stored.hasUid <= 1 &&
            stored.idle <= 1 && stored.clearOnStop <= 1 && stored.pilot < 8 &&
            ElrsOsdCore::position(stored.row, stored.col, stored.layout)) settings_ = stored;
        prefs.end();
    }
}

void ElrsOsd::afterModeSet() {
    macOk_ = enabled() && esp_wifi_set_mac(WIFI_IF_STA, settings_.uid) == ESP_OK;
}

void ElrsOsd::afterApStarted() {
    if (!networkMutex_) return;
    xSemaphoreTake(networkMutex_, portMAX_DELAY);
    stopLocked();
    uint8_t channel = 0;
    wifi_second_chan_t secondary;
    esp_wifi_get_channel(&channel, &secondary);
    if (enabled() && macOk_ && channel == 1 && (WiFi.getMode() & WIFI_AP) && esp_now_init() == ESP_OK) {
        esp_now_peer_info_t peer = {};
        memcpy(peer.peer_addr, settings_.uid, 6);
        peer.channel = 1;
        peer.ifidx = WIFI_IF_STA;
        peer.encrypt = false;
        if (esp_now_add_peer(&peer) == ESP_OK && esp_now_register_send_cb(sent) == ESP_OK) {
            ready_ = true;
            nextFrame_ = millis();
            nextPacket_ = nextFrame_;
        } else esp_now_deinit();
    }
    xSemaphoreGive(networkMutex_);
}

void ElrsOsd::stopLocked() {
    if (ready_) {
        esp_now_unregister_send_cb();
        esp_now_deinit();
    }
    ready_ = false;
    inFlight.store(false);
    failed.store(false);
    count_ = cursor_ = 0;
}
void ElrsOsd::stop() {
    if (!networkMutex_) return;
    xSemaphoreTake(networkMutex_, portMAX_DELAY);
    stopLocked();
    xSemaphoreGive(networkMutex_);
}

void ElrsOsd::onSoloLap(uint32_t raceId, uint32_t ms) {
    if (!enabled()) return;
    portENTER_CRITICAL(&statsMux_);
    if (generation_ != raceId) { generation_ = raceId; stats_ = {}; }
    stats_.add(ms);
    portEXIT_CRITICAL(&statsMux_);
}
void ElrsOsd::clearSolo() {
    portENTER_CRITICAL(&statsMux_);
    stats_ = {};
    portEXIT_CRITICAL(&statsMux_);
}

void ElrsOsd::sub(uint8_t command) {
    lengths_[count_] = ElrsOsdCore::packet(packets_[count_], sizeof(packets_[0]), &command, 1);
    ++count_;
}
void ElrsOsd::line(uint8_t offset, const char* value) {
    uint8_t payload[54];
    const size_t n = ElrsOsdCore::text(payload, settings_.row + offset, settings_.col, value);
    if (n && count_ < 7) {
        lengths_[count_] = ElrsOsdCore::packet(packets_[count_], sizeof(packets_[0]), payload, n);
        ++count_;
    }
}

void ElrsOsd::frame(bool test) {
    ElrsOsdCore::Stats stats;
    portENTER_CRITICAL(&statsMux_);
    stats = stats_;
    portEXIT_CRITICAL(&statsMux_);
    count_ = cursor_ = 0;
    sub(2);
    if (test) {
        line(0, "FPVGATE OSD TEST"); line(1, "CHECK GOGGLE DISPLAY");
    } else {
        uint8_t offset = 0;
        char text[40], last[16] = "--", best[16] = "--";
        if (!running_ && settings_.idle) {
            line(0, !online_ ? "FPVGATE NO RX" : !pilotOk_ ? "NO RACE PILOT" : "FPVGATE READY");
            snprintf(text, sizeof(text), "RSSI %u/%u%s", rssi_, enter_, enter_ && rssi_ >= enter_ ? " *" : "");
            line(1, online_ && pilotOk_ ? text : "--");
            offset = settings_.layout ? 3 : 2;
        }
        if (running_ && !pilotOk_) {
            line(offset, "NO RACE PILOT");
        } else if (running_ || (stats.crossings && !settings_.clearOnStop)) {
            if (stats.crossings) seconds(stats.last, last, sizeof(last));
            if (stats.best3) seconds(stats.best3, best, sizeof(best));
            if (settings_.layout) {
                line(offset, stats.crossings == 1 ? "GATE 1" : "LAST LAP");
                line(offset + 1, last); line(offset + 2, "BEST 3"); line(offset + 3, best);
            } else {
                if (stats.crossings == 1) snprintf(text, sizeof(text), "GATE 1  %s", last);
                else snprintf(text, sizeof(text), "LAP %lu  %s", (unsigned long)stats.laps(), last);
                line(offset, text);
                snprintf(text, sizeof(text), "BEST 3  %s", best); line(offset + 1, text);
            }
        }
    }
    sub(4);
}

void ElrsOsd::service(uint32_t now) {
    if (!networkMutex_ || !config_ || !timer_) return;
    // Disabled by default means no C5 snapshot/formatting work. A pending
    // settings save must still be allowed to restart and enable the feature.
    if (!enabled() && !rebootAt_.load()) return;
    if (!due(now, nextSample_)) return;
    nextSample_ = now + 10;
    // Never block the detector or change its ownership. C5 snapshots recover
    // laps even if the SSE event queue filled, and include manual pilot laps.
    const bool c5 = config_->getReceiverRadio() == 2 && detector_ && race_;
    const auto raceStatus = c5 ? race_->status() : C5RaceControl::Status{};
    const bool running = c5 ? raceStatus.running : timer_->isRaceRunning();
    const uint32_t generation = c5 ? raceStatus.timestamp : timer_->getRaceStartMs();
    ElrsOsdCore::Stats c5Stats;
    if (c5 && generation && (detector_->racerMask() & (1u << settings_.pilot))) {
        uint32_t laps[C5MultiPilot::MAX_RACE_LAPS];
        const uint8_t n = detector_->copyLaps(settings_.pilot, laps, C5MultiPilot::MAX_RACE_LAPS);
        for (uint8_t i = 0; i < n; ++i) c5Stats.add(laps[i]);
    }
    portENTER_CRITICAL(&statsMux_);
    if (c5) {
        stats_ = c5Stats;
        generation_ = generation;
    } else if (timer_->isRaceRunning() && generation_ != timer_->getRaceStartMs()) {
        // Read the solo generation inside the same lock used by onSoloLap:
        // an earlier poll must not erase a first crossing that just arrived.
        generation_ = timer_->getRaceStartMs(); stats_ = {};
    }
    portEXIT_CRITICAL(&statsMux_);
    if (xSemaphoreTake(networkMutex_, 0) != pdTRUE) return;
    if (running_ != running) {
        running_ = running;
    }
    online_ = c5 ? link_ && link_->online(now) : true;
    pilotOk_ = !c5 || ((generation ? detector_->racerMask() : config_->getC5RaceMask()) &
                       (1u << settings_.pilot) && config_->getC5Frequency(settings_.pilot));
    rssi_ = c5 ? detector_->rssi(settings_.pilot) : timer_->getRssi();
    enter_ = c5 ? uint16_t(config_->getC5EnterRssi(settings_.pilot)) * 4 : config_->getEnterRssi();
    // An in-progress race must never be cut short by saving OSD settings.
    const uint32_t reboot = rebootAt_.load();
    if (reboot && due(now, reboot) && !running && !(c5 && race_->status().busy)) {
        xSemaphoreGive(networkMutex_);
        ESP.restart();
        return;
    }
    if (!ready_) { xSemaphoreGive(networkMutex_); return; }
    if (inFlight.load()) {
        if (now - sentAt_ > 1000) {
            // Missing callback: fail closed until a Wi-Fi restart. Never send
            // another packet whose completion could be confused with this one.
            stopLocked();
            ++sendErrors;
        }
        xSemaphoreGive(networkMutex_);
        return;
    }
    if (failed.exchange(false)) {
        count_ = cursor_ = 0;
        nextFrame_ = now + 5000;
    }
    if (cursor_ == count_ && due(now, nextFrame_)) {
        if (testPending_.exchange(false)) testUntil_ = now + 3000;
        frame(testUntil_ && !due(now, testUntil_));
        nextFrame_ = now + (running_ ? 1000 : 2000);
    }
    // Fixed refresh bounds airtime even with rapid lap updates. Final results
    // are refreshed even when idle is disabled.
    if (cursor_ < count_ && due(now, nextPacket_)) {
        inFlight.store(true);
        sentAt_ = now;
        if (esp_now_send(settings_.uid, packets_[cursor_], lengths_[cursor_]) != ESP_OK) {
            inFlight.store(false); failed.store(true); ++sendErrors;
        }
        ++cursor_;
        nextPacket_ = now + 35;
    }
    xSemaphoreGive(networkMutex_);
}

void ElrsOsd::registerRoutes(AsyncWebServer& server) {
    if (!networkMutex_) {
        server.on("/api/elrsosd", HTTP_ANY, [](AsyncWebServerRequest* req) {
            req->send(503, "application/json", "{\"error\":\"OSD initialization failed\"}");
        });
        return;
    }
    server.on("/elrsosd", HTTP_GET, [](AsyncWebServerRequest* req) { req->redirect("/#elrs-osd"); });
    server.on("/api/elrsosd", HTTP_GET, [this](AsyncWebServerRequest* req) {
        xSemaphoreTake(networkMutex_, portMAX_DELAY);
        JsonDocument doc;
        doc["enabled"] = bool(settings_.enabled); doc["configured"] = bool(settings_.hasUid);
        doc["row"] = settings_.row; doc["col"] = settings_.col; doc["layout"] = settings_.layout;
        doc["pilot"] = settings_.pilot + 1; doc["idle"] = bool(settings_.idle);
        doc["clearOnStop"] = bool(settings_.clearOnStop); doc["active"] = ready_;
        doc["apMode"] = (WiFi.getMode() & WIFI_AP) != 0;
        doc["receiverOnline"] = online_; doc["pilotReady"] = pilotOk_;
        doc["rssi"] = rssi_; doc["enter"] = enter_; doc["running"] = running_;
        doc["ackOk"] = ackOk.load(); doc["ackFail"] = ackFail.load();
        doc["sendErrors"] = sendErrors.load(); doc["restartPending"] = rebootAt_.load() != 0;
        ElrsOsdCore::Stats stats;
        portENTER_CRITICAL(&statsMux_); stats = stats_; portEXIT_CRITICAL(&statsMux_);
        doc["laps"] = stats.laps(); doc["lastMs"] = stats.last; doc["best3Ms"] = stats.best3;
        String out; serializeJson(doc, out);
        xSemaphoreGive(networkMutex_);
        auto* response = req->beginResponse(200, "application/json", out);
        response->addHeader("Cache-Control", "no-store"); req->send(response);
    });
    server.on("/api/elrsosd", HTTP_POST, [this](AsyncWebServerRequest* req) {
        xSemaphoreTake(networkMutex_, portMAX_DELAY);
        if (timer_->isRaceRunning() || (race_ && (race_->status().running || race_->status().busy)) || rebootAt_.load()) {
            xSemaphoreGive(networkMutex_);
            req->send(409, "application/json", "{\"error\":\"Stop the race or wait for the pending restart\"}"); return;
        }
        Settings candidate = settings_;
        uint8_t pilot = candidate.pilot + 1;
        bool valid = number(req, "enabled", candidate.enabled, 1) && number(req, "row", candidate.row, 17) &&
            number(req, "col", candidate.col, 49) && number(req, "layout", candidate.layout, 1) &&
            number(req, "pilot", pilot, 8) && pilot >= 1 && number(req, "idle", candidate.idle, 1) &&
            number(req, "clearOnStop", candidate.clearOnStop, 1) &&
            ElrsOsdCore::position(candidate.row, candidate.col, candidate.layout);
        candidate.pilot = pilot - 1;
        if (req->hasParam("phrase", true)) {
            String phrase = req->getParam("phrase", true)->value();
            valid = valid && phrase.length() > 0 && phrase.length() <= 63;
            if (valid) {
                MD5Builder md5; md5.begin();
                String input = "-DMY_BINDING_PHRASE=\"" + phrase + "\"";
                md5.add(input); md5.calculate();
                uint8_t digest[16]; md5.getBytes(digest);
                memcpy(candidate.uid, digest, 6); candidate.uid[0] &= ~1;
                candidate.hasUid = 1;
            }
        }
        if (req->hasParam("forget", true) && req->getParam("forget", true)->value() == "1") {
            memset(candidate.uid, 0, 6); candidate.hasUid = 0;
        }
        valid = valid && (!candidate.enabled || candidate.hasUid);
        if (!valid) {
            xSemaphoreGive(networkMutex_);
            req->send(400, "application/json", "{\"error\":\"Invalid settings, position or missing binding phrase\"}"); return;
        }
        Preferences prefs;
        bool saved = prefs.begin("elrsosd", false);
        if (saved) { saved = prefs.putBytes("settings", &candidate, sizeof(candidate)) == sizeof(candidate); prefs.end(); }
        if (saved) rebootAt_.store(millis() + 2000);
        // Runtime settings stay immutable until restart: no mixed MAC/peer or
        // layout changes while the other core is sending. Store only UID, not phrase.
        xSemaphoreGive(networkMutex_);
        req->send(saved ? 200 : 500, "application/json", saved ? "{\"ok\":true,\"restart\":true}" : "{\"error\":\"Cannot save settings\"}");
    });
    server.on("/api/elrsosd/test", HTTP_POST, [this](AsyncWebServerRequest* req) {
        xSemaphoreTake(networkMutex_, portMAX_DELAY);
        const bool active = ready_;
        if (active) testPending_.store(true);
        xSemaphoreGive(networkMutex_);
        req->send(active ? 202 : 409, "application/json", active ? "{\"queued\":true}" : "{\"error\":\"Enable OSD in AP mode first\"}");
    });
}
