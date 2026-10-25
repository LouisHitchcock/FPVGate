#pragma once

#include <Arduino.h>
#include <atomic>
#include "elrs_osd_core.h"

class AsyncWebServer;
class Config;
class LapTimer;
class C5Link;
class C5MultiPilot;
class C5RaceControl;

class ElrsOsd {
public:
    void begin(Config*, LapTimer*, C5Link*, C5MultiPilot*, C5RaceControl*);
    bool enabled() const { return settings_.enabled && settings_.hasUid; }
    void afterModeSet();
    void afterApStarted();
    void stop();
    void service(uint32_t now); // web task only, same owner as Wi-Fi transitions
    void onSoloLap(uint32_t raceId, uint32_t ms); // short, task-safe; never sends
    void clearSolo();
    void registerRoutes(AsyncWebServer&);

private:
    struct Settings {
        uint8_t version = 1, enabled = 0, row = 3, col = 1, layout = 0;
        uint8_t pilot = 0, idle = 1, clearOnStop = 0, hasUid = 0;
        uint8_t uid[6] = {};
    } settings_;
    Config* config_ = nullptr;
    LapTimer* timer_ = nullptr;
    C5Link* link_ = nullptr;
    C5MultiPilot* detector_ = nullptr;
    C5RaceControl* race_ = nullptr;
    SemaphoreHandle_t networkMutex_ = nullptr;
    portMUX_TYPE statsMux_ = portMUX_INITIALIZER_UNLOCKED;
    ElrsOsdCore::Stats stats_;
    uint32_t generation_ = 0;
    bool ready_ = false, macOk_ = false, running_ = false, online_ = false, pilotOk_ = false;
    uint32_t nextSample_ = 0;
    uint16_t rssi_ = 0, enter_ = 0;
    uint32_t nextFrame_ = 0, nextPacket_ = 0, sentAt_ = 0, testUntil_ = 0;
    uint8_t packets_[8][63] = {}, lengths_[8] = {}, count_ = 0, cursor_ = 0;
    std::atomic<bool> testPending_{false};
    std::atomic<uint32_t> rebootAt_{0};
    void frame(bool test);
    void sub(uint8_t);
    void line(uint8_t offset, const char*);
    void stopLocked();
};

extern ElrsOsd elrsOsd;
