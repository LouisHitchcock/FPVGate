#include "elrs_backpack.h"
#include "config.h"
#include "laptimer.h"
#include "c5link.h"
#include "c5multipilot.h"
#include "c5racecontrol.h"
#include "debug.h"
#include "history_snapshot.h"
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
#include <memory>
#include <new>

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

// ELRS derives the UID from the build flag text, not the bare phrase.
bool phraseUid(const String& phrase, uint8_t* uid) {
    if (!phrase.length() || phrase.length() > 63) return false;
    MD5Builder md5;
    md5.begin();
    md5.add("-DMY_BINDING_PHRASE=\"" + phrase + "\"");
    md5.calculate();
    uint8_t digest[16];
    md5.getBytes(digest);
    memcpy(uid, digest, 6);
    uid[0] &= ~1;  // a station MAC cannot be multicast
    return true;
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
        ElrsPilotOsd::Table pilots;
        const size_t size = prefs.getBytesLength("pilots");
        if (size && size <= sizeof(pilots) && prefs.getBytes("pilots", &pilots, size) == size && pilots.valid(size)) {
            pilots_ = pilots;
            pilotsOn_.store(pilots.enabled);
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
    pilotSends_.reset();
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
    ElrsOsdCore::Screen screen;
    if (test) {
        screen.add(0, "FPVGATE OSD TEST");
        screen.add(1, "CHECK GOGGLE DISPLAY");
    } else {
        ElrsOsdCore::View view;
        view.running = osdRunning_;
        view.online = osdOnline_;
        view.pilotOk = osdPilotOk_;
        view.rssi = osdRssi_;
        view.enter = osdEnter_;
        view.stats = stats;
        screen = ElrsOsdCore::compose(view, osdLayout());
    }
    sub(2);  // clear
    for (uint8_t i = 0; i < screen.count; ++i) line(screen.lines[i].offset, screen.lines[i].text);
    sub(4);  // display
}

ElrsOsdCore::Layout ElrsBackpack::osdLayout() const {
    ElrsOsdCore::Layout layout;
    layout.column = settings_.osdLayout;
    layout.idle = settings_.osdIdle;
    layout.clearOnStop = settings_.osdClearOnStop;
    return layout;
}

ElrsOsdCore::Stats ElrsBackpack::c5Stats(uint8_t slot) {
    ElrsOsdCore::Stats stats;
    if (!(detector_->racerMask() >> slot & 1)) return stats;
    uint32_t laps[C5MultiPilot::MAX_RACE_LAPS];
    const uint8_t n = detector_->copyLaps(slot, laps, C5MultiPilot::MAX_RACE_LAPS);
    for (uint8_t i = 0; i < n; ++i) stats.add(laps[i]);
    if (n == C5MultiPilot::MAX_RACE_LAPS && detector_->practiceMode()) {
        // Practice keeps only the latest laps, but counts them all.
        stats.crossings = detector_->totalLaps(slot);
        stats.best3 = detector_->best3ConsecMs(slot);
    }
    return stats;
}

void ElrsBackpack::serviceOsd(uint32_t now) {
    // Disabled by default means no C5 snapshot or formatting work.
    if (!networkMutex_ || !config_ || !timer_ || !enabled() || !due(now, nextSample_)) return;
    nextSample_ = now + 10;
    const bool c5 = config_->getReceiverRadio() == 2 && detector_ && race_;
    const bool multi = c5 && pilotsOn_.load();
    const auto raceStatus = c5 && (multi || settings_.osd) ? race_->status() : C5RaceControl::Status{};
    if (multi || pilotsShown_ || !settings_.osd) {
        // The radio switch needs the link kept up as well.
        if (xSemaphoreTake(networkMutex_, 0) != pdTRUE) return;
        if (apUp_) recoverLocked(now);
        if (ready_ && multi) {
            pilotsShown_ = true;
            samplePilots(raceStatus, now);
            sendPilots(raceStatus, now);
        } else if (ready_ && pilotsShown_) {
            // Just turned off: blank the goggles before letting go of them.
            const uint8_t* const none[ElrsPilotOsd::SLOTS] = {};
            pilotSends_.bind(none, now);
            sendPilots(raceStatus, now);
            pilotsShown_ = pilotSends_.clearing();
        } else pilotsShown_ = false;
        xSemaphoreGive(networkMutex_);
        return;
    }
    // Never block the detector. C5 snapshots recover laps even if the SSE
    // queue filled, and include manual laps.
    const bool running = c5 ? raceStatus.running : timer_->isRaceRunning();
    const uint32_t generation = c5 ? raceStatus.timestamp : timer_->getRaceStartMs();
    const uint8_t pilot = settings_.osdPilot;
    ElrsOsdCore::Stats raceStats;
    if (c5 && generation) raceStats = c5Stats(pilot);
    portENTER_CRITICAL(&statsMux_);
    if (c5) {
        stats_ = raceStats;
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

// ---- Multi-pilot goggle OSD ----------------------------------------------

// The pilot a slot belongs to now: as started while a race is on, otherwise as
// set up for the next one.
void ElrsBackpack::slotName(const C5RaceControl::Status& status, uint8_t slot, char* name) {
    using ElrsPilotOsd::NAME_SIZE;
    name[0] = 0;
    // A countdown or queued start is busy too, but has no timestamp or roster yet.
    if (status.running || (status.busy && status.timestamp)) {
        snprintf(name, NAME_SIZE, "%s", status.roster[slot].name);
    } else if (config_->getC5Frequency(slot) && (config_->getC5RaceMask() >> slot & 1)) {
        const char* set = config_->getC5PilotName(slot);
        if (set[0]) snprintf(name, NAME_SIZE, "%s", set);
        else snprintf(name, NAME_SIZE, "Pilot %u", slot + 1u);
    }
}

// Every 10 ms with networkMutex_ held; reads one slot's laps per call.
void ElrsBackpack::samplePilots(const C5RaceControl::Status& status, uint32_t now) {
    using namespace ElrsPilotOsd;
    const uint8_t slot = pilotSample_;
    pilotSample_ = (slot + 1) % SLOTS;
    if (!slot) {
        // Names, goggles and lap ownership change together, so a heat change
        // can never pair one pilot's goggles with another's laps.
        char name[NAME_SIZE];
        const uint8_t* uids[SLOTS];
        pilotOwnLaps_ = 0;
        for (uint8_t i = 0; i < SLOTS; ++i) {
            slotName(status, i, name);
            const Pilot* pilot = name[0] ? pilots_.find(name) : nullptr;
            uids[i] = pilot ? pilot->uid : nullptr;
            // After a race the laps stay up only for the pilot who flew them.
            if (name[0] && sameName(name, status.roster[i].name)) pilotOwnLaps_ |= 1u << i;
        }
        pilotSends_.bind(uids, now);
    }
    if (pilotSends_.bound(slot)) {
        ElrsOsdCore::Stats stats;
        if (status.timestamp && (pilotOwnLaps_ >> slot & 1)) stats = c5Stats(slot);
        pilotStats_[slot] = stats;
        uint32_t signature = 2166136261u;
        const bool online = link_ && link_->online(now);
        for (uint32_t value : {uint32_t(status.running) | uint32_t(online) << 1, stats.crossings, stats.last, uint32_t(stats.best3)})
            signature = (signature ^ value) * 16777619u;
        pilotSends_.content(slot, signature, now);
    }
}

// At most one frame per call. There is no callback to wait for, so the link
// and the radio switch never depend on a pilot's goggles.
void ElrsBackpack::sendPilots(const C5RaceControl::Status& status, uint32_t now) {
    using namespace ElrsPilotOsd;
    const Scheduler::Job job = pilotSends_.next(now);
    if (job.kind == Scheduler::Kind::None) return;
    ElrsOsdCore::Screen screen;
    if (job.kind == Scheduler::Kind::Test) {
        screen.add(0, "FPVGATE OSD TEST");
        screen.add(1, testName_);
    } else if (job.kind == Scheduler::Kind::Screen) {
        ElrsOsdCore::View view;
        view.running = status.running;
        view.online = link_ && link_->online(now);
        view.pilotOk = true;
        view.stats = pilotStats_[job.index];
        ElrsOsdCore::Layout layout = osdLayout();
        layout.rssi = false;
        screen = ElrsOsdCore::compose(view, layout);
    }
    uint8_t body[MAX_BODY], bytes[MAX_FRAME];
    const size_t length = ElrsOsdCore::bundle(body, sizeof(body), screen, settings_.osdRow, settings_.osdCol);
    const size_t size = actionFrame(bytes, sizeof(bytes), job.uid, pilots_.direct, esp_random(), body, length);
    const bool ok = size && esp_wifi_80211_tx(WIFI_IF_STA, bytes, size, true) == ESP_OK;
    ++(ok ? pilotFrames_ : pilotErrors_);
    // Quiet between races: goggles ask their radio for the video channel 7 to
    // 12 s after power-on, but not once anything on the binding was heard.
    pilotSends_.sent(job, ok, now, status.running ? 1000 : 0);
}

bool ElrsBackpack::savePilots(const ElrsPilotOsd::Table& table) {
    Preferences prefs;
    if (!prefs.begin("elrsbp", false)) return false;
    const bool saved = prefs.putBytes("pilots", &table, table.bytes()) == table.bytes();
    prefs.end();
    return saved;
}

void ElrsBackpack::registerPilotRoutes(AsyncWebServer& server) {
    // Neither the phrases nor the UIDs made from them are ever returned.
    server.on("/api/elrs/pilots", HTTP_GET, [this](AsyncWebServerRequest* req) {
        static HistorySnapshotAllocator allocator;  // PSRAM where fitted
        JsonDocument doc(&allocator);
        xSemaphoreTake(networkMutex_, portMAX_DELAY);
        const bool c5 = config_->getReceiverRadio() == 2;
        doc["enabled"] = bool(pilots_.enabled);
        doc["direct"] = bool(pilots_.direct);
        doc["active"] = pilots_.enabled && c5 && ready_ && enabled();
        doc["c5"] = c5;
        doc["max"] = ElrsPilotOsd::TABLE_SIZE;
        doc["frames"] = pilotFrames_;
        doc["errors"] = pilotErrors_;
        JsonArray list = doc["pilots"].to<JsonArray>();
        for (uint8_t i = 0; i < pilots_.count; ++i) {
            JsonObject pilot = list.add<JsonObject>();
            pilot["name"] = String(pilots_.pilots[i].name);
            pilot["slot"] = pilotSends_.slotOf(pilots_.pilots[i].uid) + 1;  // 0: not flying now
        }
        xSemaphoreGive(networkMutex_);
        if (doc.overflowed()) {
            req->send(503, "application/json", "{\"error\":\"Out of memory\"}");
            return;
        }
        AsyncResponseStream* response = req->beginResponseStream("application/json");
        serializeJson(doc, *response);
        response->addHeader("Cache-Control", "no-store");
        req->send(response);
    });
    server.on("/api/elrs/pilots/test", HTTP_POST, [this](AsyncWebServerRequest* req) {
        const String name = req->hasParam("name", true) ? req->getParam("name", true)->value() : String();
        int code = 409;
        const char* reply = "{\"error\":\"Turn on the multi-pilot OSD, with the C5 receiver, in hotspot mode first\"}";
        xSemaphoreTake(networkMutex_, portMAX_DELAY);
        const ElrsPilotOsd::Pilot* pilot = pilots_.find(name.c_str());
        if (!pilot) {
            code = 404;
            reply = "{\"error\":\"No such pilot\"}";
        } else if (pilots_.enabled && ready_ && enabled() && config_->getReceiverRadio() == 2) {
            memcpy(testName_, pilot->name, sizeof(testName_));
            pilotSends_.test(pilot->uid, millis());
            code = 202;
            reply = "{\"queued\":true}";
        }
        xSemaphoreGive(networkMutex_);
        req->send(code, "application/json", reply);
    });
    // Applies at once, without a restart: nothing here changes the radio setup.
    server.on("/api/elrs/pilots", HTTP_POST, [this](AsyncWebServerRequest* req) {
        // Saving writes flash, which would pause C5 sampling.
        if (racing() || rebootAt_.load()) {
            req->send(409, "application/json", "{\"error\":\"Stop the race or wait for the pending restart\"}");
            return;
        }
        // Only this task changes pilots_, so reading it here needs no lock.
        std::unique_ptr<ElrsPilotOsd::Table> table(new (std::nothrow) ElrsPilotOsd::Table(pilots_));
        const char* error = table ? nullptr : "Out of memory";
        if (!error && (!flag(req, "enabled", table->enabled) || !flag(req, "direct", table->direct)))
            error = "Invalid setting";
        if (!error && req->hasParam("remove", true) &&
            !table->remove(req->getParam("remove", true)->value().c_str())) error = "No such pilot";
        if (!error && req->hasParam("name", true)) {
            String name = req->getParam("name", true)->value();
            name.trim();
            uint8_t uid[6];
            bool printable = true;
            for (size_t i = 0; i < name.length(); ++i) printable = printable && uint8_t(name[i]) >= 32;
            if (!printable || !name.length() || name.length() >= ElrsPilotOsd::NAME_SIZE)
                error = "Pilot names are 1 to 20 characters, fewer with accented letters";
            else if (!req->hasParam("phrase", true) || !phraseUid(req->getParam("phrase", true)->value(), uid))
                error = "Enter the pilot's binding phrase, up to 63 characters";
            else {
                const ElrsPilotOsd::Pilot* owner = table->owner(uid);
                if (owner && !ElrsPilotOsd::sameName(owner->name, name.c_str()))
                    error = "Another pilot already uses that binding phrase";
                else if (!table->set(name.c_str(), uid)) error = "The pilot list is full";
            }
        }
        if (error) {
            req->send(400, "application/json", String("{\"error\":\"") + error + "\"}");
            return;
        }
        if (!savePilots(*table)) {
            req->send(500, "application/json", "{\"error\":\"Cannot save settings\"}");
            return;
        }
        xSemaphoreTake(networkMutex_, portMAX_DELAY);
        // The single-pilot screen stops here; do not leave it frozen.
        if (table->enabled && !pilots_.enabled && osdEnabled()) pilotSends_.clear(settings_.uid, millis());
        pilots_ = *table;
        pilotsOn_.store(table->enabled);
        xSemaphoreGive(networkMutex_);
        req->send(200, "application/json", "{\"ok\":true}");
    });
}

// ---- HTTP ----------------------------------------------------------------

void ElrsBackpack::registerRoutes(AsyncWebServer& server) {
    // First: a handler also takes the paths below its own.
    registerPilotRoutes(server);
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
        if (pilotsOn_.load() && config_->getReceiverRadio() == 2) {
            req->send(409, "application/json", "{\"error\":\"Every pilot's goggles is on: use Test next to a pilot\"}");
            return;
        }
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
            valid = phraseUid(req->getParam("phrase", true)->value(), candidate.uid);
            if (valid) candidate.hasUid = 1;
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
