// Host LapTimer for the touchscreen race test: one race clock and its laps.
#pragma once
#include <vector>
#include "trackmanager.h"
class LapTimer {
public:
    bool running = false;
    int starts = 0, stops = 0;
    uint32_t startMs = 0, lastCrossingMs = 0;
    std::vector<uint32_t> laps;
    bool lapReady = false;
    Track track;
    void start() { ++starts; running = true; startMs = lastCrossingMs = millis(); laps.clear(); lapReady = false; }
    void stop() { ++stops; running = false; }
    void clearRaceLaps() { laps.clear(); }
    bool isRaceRunning() { return running; }
    uint32_t getRaceStartMs() { return startMs; }
    Track getSelectedTrack() { return track; }
    void discardRssiPending() {}
    uint8_t getRssi() { return 0; }
    uint8_t getLapCount() { return (uint8_t)laps.size(); }
    uint32_t getRaceTimeMs() { return running ? millis() - startMs : 0; }
    uint32_t getCurrentLapTimeMs() { return running ? millis() - lastCrossingMs : 0; }
    uint32_t getFastestLapMs() { return 0; }
    uint32_t getFastest3ConsecutiveMs() { return 0; }
    void getLapTimesForSave(std::vector<uint32_t>& out) { out = laps; }
    uint32_t getRaceKey() { return (uint32_t)starts; }
    float getTotalDistance() { return 0; }
    bool isLapAvailable() { return lapReady; }
    uint32_t getLapTime() { lapReady = false; return laps.back(); }
    uint32_t getLastCrossingAbsoluteMs() { return lastCrossingMs; }
    void recordCrossing(uint32_t at) { laps.push_back(at - lastCrossingMs); lastCrossingMs = at; lapReady = true; }
};
