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
// Returns the pass's sequence number, for /api/v1/passes?since=.
uint32_t pass(const C5Pass &event);
void race(const char *state);
} // namespace ApiV1
