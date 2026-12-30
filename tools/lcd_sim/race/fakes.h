// Stand-ins for what the lifted src/main.cpp and webserver.cpp code touches
// besides the touchscreen, the race controller and the C5 lap detector, which
// are the real ones.
#pragma once
#include <atomic>
#include <cstring>
#include <vector>
#include "c5racecontrol.h"
#include "fpv_lcd_ui.h"

#define DEBUG(...) ((void)0)

struct GateSync { enum class Command { Start, Stop, Clear }; void command(Command) {} };

class Webserver {
public:
    enum class PendingLcdEvent { None, Countdown, ShowFinish };
    enum class SdRetry { Idle, Mounting };
    struct SdSetup { bool active() const { return false; } };
    Config* conf = nullptr;
    LapTimer* timer = nullptr;
    C5RaceControl* c5RaceControl = nullptr;
    const char* pendingRaceState = nullptr;
    std::vector<std::string> states;   // what open web pages were told
    PendingLcdEvent lcdEvent = PendingLcdEvent::None;

    bool triggerStart();
    void triggerStop();
    void triggerClearLaps();
    void setPendingLcdEvent(PendingLcdEvent event) { lcdEvent = event; }
    PendingLcdEvent consumePendingLcdEvent() { auto e = lcdEvent; lcdEvent = PendingLcdEvent::None; return e; }
#include "notify_race_state.inc"
    void flush() { if (pendingRaceState) states.push_back(pendingRaceState); pendingRaceState = nullptr; }
    void broadcastC5RaceSync() {}
    void triggerConfigUpdated() {}
    bool isLcdWifiIndicatorOn() { return true; }
    bool consumePendingClear() { return false; }
    void queueRhPass(int, uint32_t, int) {}
    void sendLapToMaster(uint32_t) {}

private:
    std::atomic<SdRetry> sdRetry_{SdRetry::Idle};
    SdSetup sdSetup_;
    GateSync gateSync_;
};

struct FakeBuzzer { void playCue(BuzzerCue) {} };
struct FakeTransport { void broadcastLapEvent(uint32_t) {} };
struct FakeElrs { void onSoloLap(uint32_t, uint32_t) {} };
