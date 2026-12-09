#ifndef RACEHISTORY_H
#define RACEHISTORY_H

#include <Arduino.h>
#include <ArduinoJson.h>
#include <vector>
#include <memory>
#include "storage.h"
#include "race_rssi_recorder.h"

#define MAX_RACES 50
#define RACES_DIR "/races"
#define MAX_PILOTS 8   // an ESP32-C5 times up to 8 pilots

// Pilot data for multi-pilot races
struct PilotData {
    int8_t slot = -1; // physical C5 slot; -1 for old/synchronized races
    uint16_t frequency = 0;
    uint8_t enter = 120;
    uint8_t exit = 100;
    String name;
    String callsign;
    uint32_t color;  // RGB color as 0xRRGGBB
    std::vector<uint32_t> lapTimes;
    // Passes the marshal discarded (ms from the race start). lapTimes are the
    // laps as they count, so a discarded pass's time is already folded into
    // the next lap; these keep it so it can be shown and restored.
    std::vector<uint32_t> discardedPasses;
    uint32_t fastestLap;
    bool isLocal;  // True if this is the local pilot on this device
};

static constexpr size_t MAX_DISCARDED_PASSES = 64;

// A pilot's discardedPasses in history JSON (omitted when empty).
void writeDiscardedPasses(JsonObject pilotObj, const PilotData& pilot);
void readDiscardedPasses(JsonObject pilotObj, PilotData& pilot);

struct RaceSession {
    uint32_t minLapMs = 2000;
    uint32_t timestamp;
    uint32_t importedAt = 0; // Local import time; race timestamp remains unchanged.
    std::vector<uint32_t> lapTimes;  // Legacy: single pilot lap times
    uint32_t fastestLap;
    uint32_t medianLap;
    uint32_t best3LapsTotal;
    String name;
    String tag;
    String pilotName;      // Legacy: single pilot name
    String pilotCallsign;  // Legacy: single pilot callsign
    uint16_t frequency;
    String band;
    uint8_t channel;
    String notes;
    uint32_t trackId;
    String trackName;
    float totalDistance;
    
    // Multi-pilot support
    uint8_t syncMode;  // 0=personal, 1=master, 2=slave, 3=C5 multi
    std::vector<PilotData> pilots;  // Empty for legacy single-pilot races

    // Marshal RSSI history metadata (samples live in sidecar .rssi file)
    RaceRssiMeta rssiMeta;
};

class RaceHistory {
   public:
    RaceHistory();
    bool init(Storage* storage);
    void setRssiRecorder(RaceRssiRecorder* recorder);
    bool saveRace(const RaceSession& race);
    bool loadRaces();
    bool deleteRace(uint32_t timestamp);
    bool updateRace(uint32_t timestamp, const String& name, const String& tag, float totalDistance = -1.0f, const String& notes = "");
    bool updateLaps(uint32_t timestamp, const std::vector<uint32_t>& newLapTimes);
    // discarded: each pilot's discarded passes (ms from the start); null
    // clears them, as laps edited without them can't keep them consistent.
    bool updatePilotLaps(uint32_t timestamp, const std::vector<std::vector<uint32_t>>& laps,
                         const std::vector<std::vector<uint32_t>>* discarded = nullptr);
    bool clearAll();
    String toJsonString();
    bool tryToJsonString(String& output);
    enum class SnapshotView { History, HistoryPage, ResultsV1 };
    bool tryToJsonSnapshot(std::shared_ptr<char>& output, size_t& length, uint32_t before = 0,
                           SnapshotView view = SnapshotView::History);
    bool fromJsonString(const String& json);
    bool fromJson(JsonVariant json);
    bool writeTraceIndex(JsonArray traces);
    const std::vector<RaceSession>& getRaces();
    size_t getRaceCount() const { return races.size(); }
    bool getRaceByTimestamp(uint32_t timestamp, RaceSession& out) const;
    uint32_t latestTimestamp() const;

   private:
    std::vector<RaceSession> races;
    Storage* storage;
    RaceRssiRecorder* rssiRecorder;

    void writeRaceObject(JsonObject raceObj, const RaceSession& race) const;
    void writeHistoryDocument(JsonDocument& doc) const;
    void readRssiMeta(JsonObject raceObj, RaceSession& race) const;
    bool writeRaceFile(const RaceSession& race);
    void deleteSidecar(const RaceSession& race);
};

#endif
