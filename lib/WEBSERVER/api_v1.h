#pragma once
#include "c5multipilot.h"
class AsyncWebServer;
class LapTimer;
class EventDirector;
class BatteryMonitor;
class RaceHistory;
class Storage;
namespace ApiV1 {
void begin(AsyncWebServer &server, Config *config, LapTimer *timer, C5MultiPilot *receiver,
           EventDirector *events, C5Link *link, BatteryMonitor *battery, RaceHistory *history, Storage *storage);
void update();
bool linked();
void pass(const C5Pass &event);
void race(const char *state);
} // namespace ApiV1
