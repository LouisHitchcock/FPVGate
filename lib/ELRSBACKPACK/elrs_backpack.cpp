#include "elrs_backpack.h"
#include "config.h"
#include "laptimer.h"
#include "c5link.h"
#include "c5multipilot.h"
#include "c5racecontrol.h"
#include "debug.h"
#include <ArduinoJson.h>
#include <ESPAsyncWebServer.h>
#include <Preferences.h>
#include <MD5Builder.h>
#include <WiFi.h>
#include <esp_now.h>
#include <esp_wifi.h>
#include <esp_idf_version.h>
#include <esp_system.h>
#include <stdlib.h>
#include <string.h>

ElrsBackpack elrsBackpack;

namespace {
// Written only by the ESP-NOW callbacks, which run in the Wi-Fi task:
// no allocation, logging, rendering or race work belongs there.
uint8_t boundUid[6] = {};
std::atomic<uint32_t> rxSeq{0}, rxFrames{0}, rxForeign{0}, rxOther{0};
std::atomic<int8_t> rxState{-1};
std::atomic<uint32_t> rxHeard{0}, rxHeardAt{0};
std::atomic<uint32_t> ackOk{0}, ackFail{0}, sendErrors{0};
std::atomic<bool> inFlight{false}, failed{false};

void received(const uint8_t* mac, const uint8_t* data, int length) {
    ++rxFrames;
    // Only the transmitter's own backpack sends from the binding UID.
    if (!mac || memcmp(mac, boundUid, 6) != 0) { ++rxForeign; return; }
    rxHeardAt.store(millis());
    ++rxHeard;
    const int state = ElrsBackpackCore::recordingState(data, length > 0 ? size_t(length) : 0);
    if (state < 0) { ++rxOther; return; }
    rxState.store(int8_t(state));
    ++rxSeq;
}

#if ESP_IDF_VERSION >= ESP_IDF_VERSION_VAL(5, 0, 0)
void onReceive(const esp_now_recv_info_t* info, const uint8_t* data, int length) {
    received(info ? info->src_addr : nullptr, data, length);
}
#else
void onReceive(const uint8_t* mac, const uint8_t* data, int length) {
    received(mac, data, length);
}
#endif

#if ESP_IDF_VERSION >= ESP_IDF_VERSION_VAL(5, 5, 0)
void onSent(const esp_now_send_info_t*, esp_now_send_status_t status) {
#else
void onSent(const uint8_t*, esp_now_send_status_t status) {
#endif
    if (status == ESP_NOW_SEND_SUCCESS) ++ackOk;
    else { ++ackFail; failed.store(true); }
    inFlight.store(false);
}

RTC_NOINIT_ATTR ElrsBackpackCore::BootGuard bootGuard;

bool crashed() {
    switch (esp_reset_reason()) {
        case ESP_RST_PANIC: case ESP_RST_INT_WDT: case ESP_RST_TASK_WDT:
        case ESP_RST_WDT: case ESP_RST_BROWNOUT: return true;
        default: return false;
    }
}

bool due(uint32_t now, uint32_t deadline) { return int32_t(now - deadline) >= 0; }

void seconds(uint64_t ms, char* out, size_t size) {
    snprintf(out, size, "%llu.%02u", (unsigned long long)(ms / 1000), unsigned(ms % 1000 / 10));
}

bool flag(AsyncWebServerRequest* req, const char* key, uint8_t& value) {
    if (!req->hasParam(key, true)) return true;
    const String input = req->getParam(key, true)->value();
    if (input != "0" && input != "1") return false;
    value = input == "1";
    return true;
}

bool number(AsyncWebServerRequest* req, const char* key, uint8_t& value, unsigned max) {
    if (!req->hasParam(key, true)) return true;
    const String input = req->getParam(key, true)->value();
    if (input.isEmpty() || input.length() > 3) return false;
    for (size_t i = 0; i < input.length(); ++i) if (input[i] < '0' || input[i] > '9') return false;
    const unsigned parsed = strtoul(input.c_str(), nullptr, 10);
    if (parsed > max) return false;
    value = parsed;
    return true;
}
}

void ElrsBackpack::begin(Config* config, LapTimer* timer, C5Link* link, C5MultiPilot* detector, C5RaceControl* race) {
    config_ = config;
    timer_ = timer;
    link_ = link;
    detector_ = detector;
    race_ = race;
    networkMutex_ = xSemaphoreCreateMutex();
    Preferences prefs;
    if (prefs.begin("elrsbp", true)) {
        Settings stored;
        const size_t length = prefs.getBytesLength("settings");
        // Version 1 is the leading 11 bytes of version 2; the OSD keeps its defaults.
        const size_t v1 = offsetof(Settings, osd);
        if ((length == sizeof(stored) || length == v1) &&
            prefs.getBytes("settings", &stored, length) == length) {
            if (length == v1 && stored.version == 1) {
                const Settings defaults;
                memcpy(reinterpret_cast<uint8_t*>(&stored) + v1, reinterpret_cast<const uint8_t*>(&defaults) + v1,
                       sizeof(stored) - v1);
                stored.version = 2;
            }
            if (stored.version == 2 && stored.enabled <= 1 && stored.raceControl <= 1 && stored.invert <= 1 &&
                stored.hasUid <= 1 && stored.osd <= 1 && stored.osdIdle <= 1 && stored.osdClearOnStop <= 1 &&
                stored.osdPilot < 8 && ElrsOsdCore::position(stored.osdRow, stored.osdCol, stored.osdLayout))
                settings_ = stored;
        }
        prefs.end();
    }
    memcpy(boundUid, settings_.uid, 6);
    if (!bootGuard.allow(enabled() && crashed())) suspend("crashes");
}

void ElrsBackpack::suspend(const char* reason) {
    suspended_.store(reason);
    DEBUG("ELRS suspended until restart: %s\n", reason);
}

bool ElrsBackpack::racing() {
    if (timer_ && timer_->isRaceRunning()) return true;
    if (!race_) return false;
    const C5RaceControl::Status status = race_->status();
    return status.running || status.busy;
}

void ElrsBackpack::afterModeSet() {
    macOk_ = false;
    if (!enabled()) return;
    macOk_ = esp_wifi_set_mac(WIFI_IF_STA, settings_.uid) == ESP_OK;
    // Never WIFI_PROTOCOL_LR here. The ExpressLRS backpacks set it, but they
    // run no hotspot: with LR on the station, phones and laptops can stop
    // seeing ours. It gains nothing either, as backpacks send at the ESP-NOW
    // default of 1 Mbps 802.11b, and the ESP8266 ones have no LR at all.
    esp_wifi_set_protocol(WIFI_IF_STA, WIFI_PROTOCOL_11B | WIFI_PROTOCOL_11G | WIFI_PROTOCOL_11N);
    // The hotspot is 20 MHz; a 40 MHz station would only let in more noise.
    esp_wifi_set_bandwidth(WIFI_IF_STA, WIFI_BW_HT20);
}

void ElrsBackpack::hotspotFailed() {
    if (enabled() && guard_.startFailed()) suspend("hotspot");
}

bool ElrsBackpack::hotspotLost(uint32_t now) {
    if (!apUp_ || !enabled() || !due(now, nextCheck_)) return false;
    nextCheck_ = now + 2000;
    // The Arduino core turns modem sleep back on when the station starts.
    wifi_ps_type_t sleep;
    if (esp_wifi_get_ps(&sleep) == ESP_OK && sleep != WIFI_PS_NONE) esp_wifi_set_ps(WIFI_PS_NONE);
    uint8_t protocol = 0;
#if ESP_ARDUINO_VERSION_MAJOR >= 3
    const bool started = WiFi.AP.started();
#else
    const bool started = WiFi.getStatusBits() & AP_STARTED_BIT;
#endif
    const bool healthy = (WiFi.getMode() & WIFI_AP) && started &&
                         esp_wifi_get_protocol(WIFI_IF_AP, &protocol) == ESP_OK && !(protocol & WIFI_PROTOCOL_LR);
    if (!guard_.check(healthy)) return false;
    suspend("hotspot");
    return true;
}

void ElrsBackpack::afterApStarted() {
    if (!networkMutex_) return;
    xSemaphoreTake(networkMutex_, portMAX_DELAY);
    stopLocked();
    if (enabled()) {
        guard_.started();
        apUp_ = true;
        nextCheck_ = millis() + 3000;
        if (startLocked()) {
            portENTER_CRITICAL(&statsMux_);
            recovery_.cleared();
            portEXIT_CRITICAL(&statsMux_);
        } else faultLocked(millis());
    }
    xSemaphoreGive(networkMutex_);
}

void ElrsBackpack::faultLocked(uint32_t now) {
    portENTER_CRITICAL(&statsMux_);
    recovery_.fault(now);
    portEXIT_CRITICAL(&statsMux_);
}

// True while the OSD must not send. Restarts ESP-NOW once the backoff has
// passed, but never mid-race: the radio switch shares the link. racing()
// copies the roster, so it is asked last.
bool ElrsBackpack::recoverLocked(uint32_t now) {
    if (ready_ && !sendHeld_) return false;
    if (recovery_.due(now) && !racing()) {
        stopLocked();
        const bool ok = startLocked();
        portENTER_CRITICAL(&statsMux_);
        recovery_.restarted(ok, now);
        portEXIT_CRITICAL(&statsMux_);
    }
    return true;
}

bool ElrsBackpack::startLocked() {
    uint8_t channel = 0;
    wifi_second_chan_t secondary;
    // Backpacks on a binding talk on channel 1, to and from the binding UID.
    const char* error = "";
    if (!enabled() || !(WiFi.getMode() & WIFI_AP)) error = "hotspot";
    else if (!macOk_) error = "mac";
    else if (esp_wifi_get_channel(&channel, &secondary) != ESP_OK || channel != 1) error = "channel";
    else if (esp_now_init() != ESP_OK) error = "espnow";
    else {
        bool ok = esp_now_register_recv_cb(onReceive) == ESP_OK;
        if (ok && settings_.osd) {
            // The goggle backpack accepts frames whose source is the binding UID.
            esp_now_peer_info_t peer = {};
            memcpy(peer.peer_addr, settings_.uid, 6);
            peer.channel = 1;
            peer.ifidx = WIFI_IF_STA;
            peer.encrypt = false;
            ok = esp_now_add_peer(&peer) == ESP_OK && esp_now_register_send_cb(onSent) == ESP_OK;
        }
        if (ok) {
            ready_ = true;
            nextFrame_ = nextPacket_ = millis();
        } else {
            esp_now_unregister_recv_cb();
            esp_now_unregister_send_cb();
            esp_now_deinit();
            error = "espnow";
        }
    }
    linkError_.store(error);
    return ready_;
}

void ElrsBackpack::stopLocked() {
    if (ready_) {
        esp_now_unregister_recv_cb();
        esp_now_unregister_send_cb();
        esp_now_deinit();
    }
    ready_ = false;
    inFlight.store(false);
    failed.store(false);
    count_ = cursor_ = attempts_ = misses_ = 0;
    sending_ = sendHeld_ = false;
}

void ElrsBackpack::stop() {
    if (!networkMutex_) return;
    xSemaphoreTake(networkMutex_, portMAX_DELAY);
    stopLocked();
    apUp_ = false;
    portENTER_CRITICAL(&statsMux_);
    recovery_.cleared();
    portEXIT_CRITICAL(&statsMux_);
    xSemaphoreGive(networkMutex_);
}

void ElrsBackpack::service(uint32_t now) {
    // Saving settings restarts the gate, but never in the middle of a race.
    const uint32_t reboot = rebootAt_.load();
    if (reboot && due(now, reboot) && !racing()) ESP.restart();
    if (!bootStable_ && now >= ElrsBackpackCore::BootGuard::STABLE_MS) {
        bootStable_ = true;
        bootGuard.stable();
    }
    if (!ready_ || !settings_.raceControl || !race_ || !config_) return;
    const uint32_t seq = rxSeq.load();
    if (seq != seenSeq_) {
        seenSeq_ = seq;
        switch_.received(rxState.load() == 1, now);
    }
    using ElrsBackpackCore::Command;
    // A queued start either runs or fails in the race's own update.
    if (startPending_) {
        const C5RaceControl::Status status = race_->status();
        if (!status.busy) {
            startPending_ = false;
            const bool error = status.error && status.error[0];
            result("start", status.running ? "started" : error ? status.error : "startFailed");
        }
    }
    const Command command = switch_.poll(now, settings_.invert);
    if (switch_.takeRepeat())
        result(switch_.position() != bool(settings_.invert) ? "start" : "stop", "repeated");
    if (command == Command::None) return;
    // Read only when a command is due: it copies the whole roster.
    const C5RaceControl::Status status = race_->status();
    ElrsBackpackCore::RaceState state;
    state.c5 = config_->getReceiverRadio() == 2;
    state.running = status.running;
    state.busy = status.busy;
    state.saveFailed = status.saveFailed;
    const char* reason;
    const Command action = ElrsBackpackCore::decide(command, state, &reason);
    const char* name = command == Command::Start ? "start" : "stop";
    if (action == Command::Start) {
        startPending_ = race_->requestStartAfterCountdown();
        result(name, startPending_ ? "starting" : "notReady");
    } else if (action == Command::Stop) {
        race_->requestStop();
        result(name, "stopping");
    } else {
        result(name, reason);
    }
}

void ElrsBackpack::result(const char* command, const char* outcome) {
    portENTER_CRITICAL(&mux_);
    lastCommand_ = command;
    lastResult_ = outcome;
    lastCommandAt_ = millis();
    portEXIT_CRITICAL(&mux_);
}

// ---- Goggle OSD ----------------------------------------------------------

void ElrsBackpack::onSoloLap(uint32_t raceId, uint32_t ms) {
    if (!osdEnabled()) return;
    portENTER_CRITICAL(&statsMux_);
    if (generation_ != raceId) { generation_ = raceId; stats_ = {}; }
    stats_.add(ms);
    portEXIT_CRITICAL(&statsMux_);
}

void ElrsBackpack::clearSolo() {
    portENTER_CRITICAL(&statsMux_);
    stats_ = {};
    portEXIT_CRITICAL(&statsMux_);
}

void ElrsBackpack::sub(uint8_t command) {
    lengths_[count_] = ElrsOsdCore::packet(packets_[count_], sizeof(packets_[0]), &command, 1);
    ++count_;
}

void ElrsBackpack::line(uint8_t offset, const char* value) {
    uint8_t payload[54];
    const size_t n = ElrsOsdCore::text(payload, settings_.osdRow + offset, settings_.osdCol, value);
    if (n && count_ < 7) {
        lengths_[count_] = ElrsOsdCore::packet(packets_[count_], sizeof(packets_[0]), payload, n);
        ++count_;
    }
}

void ElrsBackpack::frame(bool test) {
    ElrsOsdCore::Stats stats;
    portENTER_CRITICAL(&statsMux_);
    stats = stats_;
    portEXIT_CRITICAL(&statsMux_);
    count_ = cursor_ = 0;
    sub(2);  // clear
    if (test) {
        line(0, "FPVGATE OSD TEST");
        line(1, "CHECK GOGGLE DISPLAY");
    } else {
        uint8_t offset = 0;
        char text[40], last[16] = "--", best[16] = "--";
        if (!osdRunning_ && settings_.osdIdle) {
            line(0, !osdOnline_ ? "FPVGATE NO RX" : !osdPilotOk_ ? "NO RACE PILOT" : "FPVGATE READY");
            snprintf(text, sizeof(text), "RSSI %u/%u%s", osdRssi_, osdEnter_, osdEnter_ && osdRssi_ >= osdEnter_ ? " *" : "");
            line(1, osdOnline_ && osdPilotOk_ ? text : "--");
            offset = settings_.osdLayout ? 3 : 2;
        }
        if (osdRunning_ && !osdPilotOk_) {
            line(offset, "NO RACE PILOT");
        } else if (osdRunning_ || (stats.crossings && !settings_.osdClearOnStop)) {
            if (stats.crossings) seconds(stats.last, last, sizeof(last));
            if (stats.best3) seconds(stats.best3, best, sizeof(best));
            if (settings_.osdLayout) {
                line(offset, stats.crossings == 1 ? "GATE 1" : "LAST LAP");
                line(offset + 1, last);
                line(offset + 2, "BEST 3");
                line(offset + 3, best);
            } else {
                if (stats.crossings == 1) snprintf(text, sizeof(text), "GATE 1  %s", last);
                else snprintf(text, sizeof(text), "LAP %lu  %s", (unsigned long)stats.laps(), last);
                line(offset, text);
                snprintf(text, sizeof(text), "BEST 3  %s", best);
                line(offset + 1, text);
            }
        }
    }
    sub(4);  // display
}

void ElrsBackpack::serviceOsd(uint32_t now) {
    // Disabled by default means no C5 snapshot or formatting work.
    if (!networkMutex_ || !config_ || !timer_ || !enabled() || !due(now, nextSample_)) return;
    nextSample_ = now + 10;
    if (!settings_.osd) {
        // The radio switch needs the link kept up as well.
        if (xSemaphoreTake(networkMutex_, 0) != pdTRUE) return;
        if (apUp_) recoverLocked(now);
        xSemaphoreGive(networkMutex_);
        return;
    }
    // Never block the detector. C5 snapshots recover laps even if the SSE
    // queue filled, and include manual laps.
    const bool c5 = config_->getReceiverRadio() == 2 && detector_ && race_;
    const auto raceStatus = c5 ? race_->status() : C5RaceControl::Status{};
    const bool running = c5 ? raceStatus.running : timer_->isRaceRunning();
    const uint32_t generation = c5 ? raceStatus.timestamp : timer_->getRaceStartMs();
    const uint8_t pilot = settings_.osdPilot;
    ElrsOsdCore::Stats c5Stats;
    if (c5 && generation && (detector_->racerMask() & (1u << pilot))) {
        uint32_t laps[C5MultiPilot::MAX_RACE_LAPS];
        const uint8_t n = detector_->copyLaps(pilot, laps, C5MultiPilot::MAX_RACE_LAPS);
        for (uint8_t i = 0; i < n; ++i) c5Stats.add(laps[i]);
    }
    portENTER_CRITICAL(&statsMux_);
    if (c5) {
        stats_ = c5Stats;
        generation_ = generation;
    } else if (timer_->isRaceRunning() && generation_ != timer_->getRaceStartMs()) {
        // Inside the lock onSoloLap uses, so an earlier poll cannot erase a
        // first crossing that just arrived.
        generation_ = timer_->getRaceStartMs();
        stats_ = {};
    }
    portEXIT_CRITICAL(&statsMux_);
    if (xSemaphoreTake(networkMutex_, 0) != pdTRUE) return;
    osdRunning_ = running;
    osdOnline_ = c5 ? link_ && link_->online(now) : true;
    osdPilotOk_ = !c5 || (((generation ? detector_->racerMask() : config_->getC5RaceMask()) & (1u << pilot)) &&
                          config_->getC5Frequency(pilot));
    osdRssi_ = c5 ? detector_->rssi(pilot) : timer_->getRssi();
    osdEnter_ = c5 ? uint16_t(config_->getC5EnterRssi(pilot)) * 4 : config_->getEnterRssi();
    if (recoverLocked(now)) {
        xSemaphoreGive(networkMutex_);
        return;
    }
    if (inFlight.load()) {
        if (now - sentAt_ > 1000) {
            // Missing callback: never send another packet whose completion
            // could be confused with this one. Receiving goes on, so the radio
            // switch can still stop the race. ESP-NOW restarts after a
            // backoff, once no race is running.
            sendHeld_ = true;
            ++sendErrors;
            faultLocked(now);
        }
        xSemaphoreGive(networkMutex_);
        return;
    }
    if (sending_) {
        sending_ = false;
        if (!failed.exchange(false)) {
            ++cursor_;
            attempts_ = misses_ = 0;
        } else if (++attempts_ < 5) {
            // The same packet again, a little later each time, to get past a
            // fade or a burst of traffic.
            nextPacket_ = now + 35u * attempts_;
        } else {
            // Out of range or switched off: drop the frame and wait, longer
            // each time, so that a missing goggle costs little airtime.
            count_ = cursor_ = attempts_ = 0;
            nextFrame_ = now + (misses_ < 2 ? 1000u << misses_ : 5000u);
            if (misses_ < 2) ++misses_;
        }
    }
    if (cursor_ == count_ && due(now, nextFrame_)) {
        if (testPending_.exchange(false)) testUntil_ = now + 3000;
        frame(testUntil_ && !due(now, testUntil_));
        nextFrame_ = now + (osdRunning_ ? 1000 : 2000);
    }
    // A fixed refresh bounds airtime even with rapid laps. Final results are
    // refreshed even when idle status is off.
    if (cursor_ < count_ && due(now, nextPacket_)) {
        failed.store(false);
        inFlight.store(true);
        sending_ = true;
        sentAt_ = now;
        if (esp_now_send(settings_.uid, packets_[cursor_], lengths_[cursor_]) != ESP_OK) {
            inFlight.store(false);
            failed.store(true);
            ++sendErrors;
        }
        nextPacket_ = now + 35;
    }
    xSemaphoreGive(networkMutex_);
}

// ---- HTTP ----------------------------------------------------------------

void ElrsBackpack::registerRoutes(AsyncWebServer& server) {
    server.on("/api/elrs", HTTP_GET, [this](AsyncWebServerRequest* req) {
        JsonDocument doc;
        doc["enabled"] = bool(settings_.enabled);
        doc["raceControl"] = bool(settings_.raceControl);
        doc["invert"] = bool(settings_.invert);
        doc["configured"] = bool(settings_.hasUid);
        doc["active"] = ready_.load();
        doc["apMode"] = (WiFi.getMode() & WIFI_AP) != 0;
        doc["frames"] = rxFrames.load();
        doc["foreign"] = rxForeign.load();
        doc["other"] = rxOther.load();
        doc["switchMessages"] = rxSeq.load();
        doc["switchState"] = rxState.load();
        // Anything on the binding, not only switch messages: a range check.
        if (rxHeard.load()) doc["lastHeardAgoMs"] = millis() - rxHeardAt.load();
        if (const char* reason = suspended_.load()) doc["suspended"] = reason;
        doc["linkError"] = linkError_.load();
        portENTER_CRITICAL(&mux_);
        doc["lastCommand"] = lastCommand_;
        doc["lastResult"] = lastResult_;
        doc["lastCommandAgoMs"] = lastCommandAt_ ? millis() - lastCommandAt_ : 0;
        portEXIT_CRITICAL(&mux_);
        doc["restartPending"] = rebootAt_.load() != 0;
        JsonObject osd = doc["osd"].to<JsonObject>();
        osd["enabled"] = bool(settings_.osd);
        osd["pilot"] = settings_.osdPilot + 1;
        osd["layout"] = settings_.osdLayout;
        osd["row"] = settings_.osdRow;
        osd["col"] = settings_.osdCol;
        osd["idle"] = bool(settings_.osdIdle);
        osd["clearOnStop"] = bool(settings_.osdClearOnStop);
        osd["ackOk"] = ackOk.load();
        osd["ackFail"] = ackFail.load();
        osd["sendErrors"] = sendErrors.load();
        ElrsOsdCore::Stats stats;
        ElrsOsdCore::LinkRecovery recovery;
        portENTER_CRITICAL(&statsMux_);
        stats = stats_;
        recovery = recovery_;
        portEXIT_CRITICAL(&statsMux_);
        // A stopped link restarts by itself between races. With "active"
        // still true, only the OSD is paused.
        osd["linkStopped"] = recovery.stopped;
        osd["linkStoppedAgoMs"] = recovery.stopped ? millis() - recovery.stoppedAt : 0;
        osd["linkRestarts"] = recovery.restarts;
        osd["laps"] = stats.laps();
        osd["lastMs"] = stats.last;
        osd["best3Ms"] = stats.best3;
        String out;
        serializeJson(doc, out);
        AsyncWebServerResponse* response = req->beginResponse(200, "application/json", out);
        response->addHeader("Cache-Control", "no-store");
        req->send(response);
    });
    server.on("/api/elrs/osdtest", HTTP_POST, [this](AsyncWebServerRequest* req) {
        const bool active = ready_ && osdEnabled();
        if (active) testPending_.store(true);
        req->send(active ? 202 : 409, "application/json",
                  active ? "{\"queued\":true}" : "{\"error\":\"Enable the goggle OSD in hotspot mode first\"}");
    });
    server.on("/api/elrs", HTTP_POST, [this](AsyncWebServerRequest* req) {
        if (racing() || rebootAt_.load()) {
            req->send(409, "application/json", "{\"error\":\"Stop the race or wait for the pending restart\"}");
            return;
        }
        Settings candidate = settings_;
        uint8_t pilot = candidate.osdPilot + 1;
        bool valid = flag(req, "enabled", candidate.enabled) &&
                     flag(req, "raceControl", candidate.raceControl) &&
                     flag(req, "invert", candidate.invert) &&
                     flag(req, "osd", candidate.osd) &&
                     flag(req, "osdIdle", candidate.osdIdle) &&
                     flag(req, "osdClearOnStop", candidate.osdClearOnStop) &&
                     number(req, "osdPilot", pilot, 8) && pilot >= 1 &&
                     number(req, "osdLayout", candidate.osdLayout, 1) &&
                     number(req, "osdRow", candidate.osdRow, 17) &&
                     number(req, "osdCol", candidate.osdCol, 49) &&
                     ElrsOsdCore::position(candidate.osdRow, candidate.osdCol, candidate.osdLayout);
        candidate.osdPilot = pilot - 1;
        if (valid && req->hasParam("phrase", true)) {
            // ELRS derives the UID from the build flag text, not the bare phrase.
            const String phrase = req->getParam("phrase", true)->value();
            valid = phrase.length() > 0 && phrase.length() <= 63;
            if (valid) {
                MD5Builder md5;
                md5.begin();
                md5.add("-DMY_BINDING_PHRASE=\"" + phrase + "\"");
                md5.calculate();
                uint8_t digest[16];
                md5.getBytes(digest);
                memcpy(candidate.uid, digest, 6);
                candidate.uid[0] &= ~1;  // a station MAC cannot be multicast
                candidate.hasUid = 1;
            }
        }
        if (valid && req->hasParam("forget", true) && req->getParam("forget", true)->value() == "1") {
            memset(candidate.uid, 0, 6);
            candidate.hasUid = 0;
        }
        if (!valid || (candidate.enabled && !candidate.hasUid)) {
            req->send(400, "application/json", "{\"error\":\"Invalid settings, OSD position or missing binding phrase\"}");
            return;
        }
        // Only the derived UID is stored, never the phrase. Settings apply
        // after a restart, so the MAC, peer and channel never change under a race.
        candidate.version = 2;
        Preferences prefs;
        bool saved = prefs.begin("elrsbp", false);
        if (saved) {
            saved = prefs.putBytes("settings", &candidate, sizeof(candidate)) == sizeof(candidate);
            prefs.end();
        }
        if (saved) rebootAt_.store(millis() + 2000);
        req->send(saved ? 200 : 500, "application/json",
                  saved ? "{\"ok\":true,\"restart\":true}" : "{\"error\":\"Cannot save settings\"}");
    });
}
