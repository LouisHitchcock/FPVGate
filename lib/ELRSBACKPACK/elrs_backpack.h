#pragma once

#include <Arduino.h>
#include <atomic>
#include "elrs_backpack_core.h"
#include "elrs_osd_core.h"
#include "elrs_pilot_osd.h"
#include "c5racecontrol.h"

class AsyncWebServer;
class Config;
class LapTimer;
class C5Link;
class C5MultiPilot;

// Link to ELRS backpacks over ESP-NOW. Two features share one binding phrase:
// starting and stopping a race from a switch on the radio (received from the
// transmitter's backpack), and showing one pilot's lap times in their goggles
// (sent to the goggle backpack as MSP_ELRS_SET_OSD). Off by default; when on,
// the hotspot moves to Wi-Fi channel 1 and the station MAC becomes the binding
// phrase UID, as every backpack on that binding does. With the C5 receiver
// each racing pilot can instead be shown their own laps: see elrs_pilot_osd.h.
class ElrsBackpack {
public:
    void begin(Config*, LapTimer*, C5Link*, C5MultiPilot*, C5RaceControl*);
    // False once suspended: the hotspot then runs exactly as without ELRS.
    bool enabled() const { return settings_.enabled && settings_.hasUid && !suspended_.load(); }
    bool osdEnabled() const { return enabled() && settings_.osd; }
    // Wi-Fi hooks, called by the web server around its mode changes.
    void afterModeSet();
    void afterApStarted();
    void stop();
    // A hotspot start failed. After the second with ELRS on, ELRS is
    // suspended until the next restart so the hotspot can come up without it.
    void hotspotFailed();
    // Checks the running hotspot. True means ELRS was suspended because the
    // hotspot is not usable, and the caller must restart it.
    bool hotspotLost(uint32_t now);
    // Main loop: applies switch commands to the race, the same way the
    // Start and Stop buttons do.
    void service(uint32_t now);
    // Web task, the same owner as the Wi-Fi transitions: restarts a stopped
    // link, renders and sends the goggle OSD. Never called from the C5
    // sampling task.
    void serviceOsd(uint32_t now);
    // Short and task-safe; never sends.
    void onSoloLap(uint32_t raceId, uint32_t ms);
    void clearSolo();
    void registerRoutes(AsyncWebServer&);

private:
    // version 1 had no OSD fields; begin() upgrades it in place.
    struct Settings {
        uint8_t version = 2, enabled = 0, raceControl = 1, invert = 0, hasUid = 0;
        uint8_t uid[6] = {};
        uint8_t osd = 0, osdRow = 3, osdCol = 1, osdLayout = 0, osdPilot = 0;
        uint8_t osdIdle = 1, osdClearOnStop = 0;
    } settings_;
    Config* config_ = nullptr;
    LapTimer* timer_ = nullptr;
    C5Link* link_ = nullptr;
    C5MultiPilot* detector_ = nullptr;
    C5RaceControl* race_ = nullptr;
    ElrsBackpackCore::SwitchControl switch_;
    bool macOk_ = false, startPending_ = false;
    std::atomic<bool> ready_{false};
    uint32_t seenSeq_ = 0;
    std::atomic<uint32_t> rebootAt_{0};
    const char* lastCommand_ = "";
    const char* lastResult_ = "";
    uint32_t lastCommandAt_ = 0;
    portMUX_TYPE mux_ = portMUX_INITIALIZER_UNLOCKED;
    bool racing();
    void result(const char* command, const char* outcome);

    // ESP-NOW lifecycle and OSD sends. Wi-Fi transitions, the OSD and the
    // HTTP status route run on different tasks.
    SemaphoreHandle_t networkMutex_ = nullptr;
    void stopLocked();
    bool startLocked();
    bool recoverLocked(uint32_t now);
    void faultLocked(uint32_t now);
    void suspend(const char* reason);
    std::atomic<const char*> suspended_{nullptr};  // why, or nullptr
    std::atomic<const char*> linkError_{""};       // the step that failed
    ElrsBackpackCore::HotspotGuard guard_;
    bool apUp_ = false, bootStable_ = false;
    uint32_t nextCheck_ = 0;
    // Restarts ESP-NOW between races after it failed to start or a send
    // callback went missing. Written under networkMutex_ and statsMux_, read
    // under statsMux_.
    ElrsOsdCore::LinkRecovery recovery_;
    // OSD state, guarded by networkMutex_ except stats_ (statsMux_).
    portMUX_TYPE statsMux_ = portMUX_INITIALIZER_UNLOCKED;
    ElrsOsdCore::Stats stats_;
    uint32_t generation_ = 0;
    bool osdRunning_ = false, osdOnline_ = false, osdPilotOk_ = false;
    uint16_t osdRssi_ = 0, osdEnter_ = 0;
    uint32_t nextSample_ = 0, nextFrame_ = 0, nextPacket_ = 0, sentAt_ = 0, testUntil_ = 0;
    uint8_t packets_[8][63] = {}, lengths_[8] = {}, count_ = 0, cursor_ = 0;
    // sending_: a packet is out and its result not yet handled. sendHeld_: a
    // result never came, so nothing is sent until ESP-NOW restarts; the radio
    // switch is still received.
    bool sending_ = false, sendHeld_ = false;
    uint8_t attempts_ = 0, misses_ = 0;
    std::atomic<bool> testPending_{false};
    void frame(bool test);
    ElrsOsdCore::Layout osdLayout() const;
    void sub(uint8_t);
    void line(uint8_t offset, const char*);

    // Multi-pilot OSD (C5 receiver), guarded by networkMutex_. pilotsOn_
    // mirrors pilots_.enabled so the idle path needs no lock. While it is on
    // the single-pilot OSD above is not sent.
    ElrsPilotOsd::Table pilots_;
    ElrsPilotOsd::Scheduler pilotSends_;
    std::atomic<bool> pilotsOn_{false};
    bool pilotsShown_ = false;  // goggles still to be cleared after turning off (web task)
    ElrsOsdCore::Stats pilotStats_[ElrsPilotOsd::SLOTS];
    uint8_t pilotSample_ = 0;
    uint8_t pilotOwnLaps_ = 0;  // slots whose recorded laps belong to the pilot bound there
    uint32_t pilotFrames_ = 0, pilotErrors_ = 0;
    char testName_[ElrsPilotOsd::NAME_SIZE] = {};
    void samplePilots(const C5RaceControl::Status&, uint32_t now);
    void sendPilots(const C5RaceControl::Status&, uint32_t now);
    ElrsOsdCore::Stats c5Stats(uint8_t slot);
    void slotName(const C5RaceControl::Status&, uint8_t slot, char* name);
    bool savePilots(const ElrsPilotOsd::Table&);
    void registerPilotRoutes(AsyncWebServer&);
};

extern ElrsBackpack elrsBackpack;
