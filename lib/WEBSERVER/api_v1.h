#pragma once
#include "c5multipilot.h"
#include <functional>
class AsyncWebServer;
class LapTimer;
class EventDirector;
class BatteryMonitor;
class RaceHistory;
class Storage;
namespace ApiV1 {
using EffectHandler = std::function<bool(const char *, JsonVariantConst)>;
void begin(AsyncWebServer &server, Config *config, LapTimer *timer, C5MultiPilot *receiver,
           EventDirector *events, C5Link *link, BatteryMonitor *battery, RaceHistory *history,
           Storage *storage, EffectHandler effects);
void update();
bool linked();
void pass(const C5Pass &event);
bool rhReplayAvailable();
uint32_t recordRhPass(uint8_t node, int64_t us, uint8_t peak, int rawPeak, int64_t levelUs);
void race(const char *state);
} // namespace ApiV1
