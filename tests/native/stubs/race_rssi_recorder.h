#pragma once
#include "Arduino.h"
#define RACE_RSSI_INTERVAL_MS 20
class Storage;
struct RaceRssiMeta {
    String file;
    bool hasHistory = false;
    uint8_t version = 1;
    uint8_t channels = 1;
    uint16_t intervalMs = RACE_RSSI_INTERVAL_MS;
    uint32_t sampleCount = 0;
    bool truncated = false;
};
class RaceRssiRecorder {
public:
    bool hasPending() const { return false; }
    bool attachToRace(uint32_t, RaceRssiMeta&) { return false; }
    static bool readMetaFromFile(Storage*, const String&, RaceRssiMeta&) { return false; }
    static String sidecarBasenameForTimestamp(uint32_t timestamp) { return std::to_string(timestamp) + ".rssi"; }
    static String sidecarPathForTimestamp(uint32_t timestamp) { return "/races/" + sidecarBasenameForTimestamp(timestamp); }
};
