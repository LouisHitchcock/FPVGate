#ifndef RACEHISTORY_H
#define RACEHISTORY_H

#include <Arduino.h>
#include <ArduinoJson.h>
#include <vector>
#include <memory>
#include <cstdlib>
#ifdef ESP32
#include <esp_heap_caps.h>
#endif
#include "storage.h"
#include "race_rssi_recorder.h"

#define MAX_RACES 50
#define RACES_DIR "/races"
#define MAX_PILOTS 8   // an ESP32-C5 times up to 8 pilots

// The history index is reserved once and never grows, so a long-running gate
// cannot fragment its heap by adding races. When it is full the newest races
// stay indexed; older files stay on the card and their lookups report
// Unavailable (never Missing).
static constexpr size_t HISTORY_INDEX_PSRAM = 5000;    // ~220 KB external RAM
static constexpr size_t HISTORY_INDEX_INTERNAL = 300;  // ~13 KB internal RAM
static constexpr size_t HISTORY_NAME_MAX = 32;         // race file names are 18 chars

// Puts the index in external RAM when the board has it.
template <class T>
struct HistoryIndexAllocator {
    using value_type = T;
    HistoryIndexAllocator() = default;
    template <class U> HistoryIndexAllocator(const HistoryIndexAllocator<U>&) {}
    T* allocate(size_t count) {
#ifdef ESP32
        if (void* ptr = heap_caps_malloc(count * sizeof(T), MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT))
            return static_cast<T*>(ptr);
#endif
        return static_cast<T*>(std::malloc(count * sizeof(T)));
    }
    void deallocate(T* ptr, size_t) { std::free(ptr); }
    template <class U> bool operator==(const HistoryIndexAllocator<U>&) const { return true; }
    template <class U> bool operator!=(const HistoryIndexAllocator<U>&) const { return false; }
};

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
    // Heat time limit and finish grace the race ran with, 0 when unlimited
    // (or saved before v1.9.1-rc.3). The Marshal marks where overtime began.
    uint32_t heatMs = 0;
    uint32_t graceMs = 0;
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
    // Rebuilds the index from the card. Slow on a large card (one directory
    // scan per file), so call it from a background task, not the main loop.
    bool loadRaces();
    bool isLoading() const;
    bool deleteRace(uint32_t timestamp);
    bool updateRace(uint32_t timestamp, const String& name, const String& tag, float totalDistance = -1.0f, const String& notes = "");
    bool updateLaps(uint32_t timestamp, const std::vector<uint32_t>& newLapTimes);
    // discarded: each pilot's discarded passes (ms from the start); null
    // clears them, as laps edited without them can't keep them consistent.
    bool updatePilotLaps(uint32_t timestamp, const std::vector<std::vector<uint32_t>>& laps,
                         const std::vector<std::vector<uint32_t>>* discarded = nullptr);
    bool clearAll();
    enum class SnapshotView { History, HistoryPage, ResultsV1 };
    bool tryToJsonSnapshot(std::shared_ptr<char>& output, size_t& length, uint32_t before = 0,
                           SnapshotView view = SnapshotView::History);
    bool fromJsonString(const String& json);
    bool fromJson(JsonVariant json);
    bool writeTraceIndex(JsonArray traces);
    enum class Lookup { Found, Missing, Unavailable };
    size_t getRaceCount() const;
    Lookup getRaceByTimestamp(uint32_t timestamp, RaceSession& out) const;
    // From the in-memory index, without reading the card: false when busy.
    bool hasTrace(uint32_t timestamp) const;
    uint32_t latestTimestamp() const;
    // Called (without arguments) when the index needs rebuilding in the
    // background, e.g. after a clear fails part-way.
    void setReloadHandler(void (*handler)()) { reloadHandler = handler; }
    // Reserves the fixed index. init() picks the size from the board's RAM.
    bool reserveIndex(size_t entries);
    size_t indexCapacity() const { return capacity; }

   private:
    struct Entry {
        char filename[HISTORY_NAME_MAX];
        uint32_t timestamp;
        uint32_t importedAt;
        uint16_t traceInterval;
        bool traceTruncated;
    };
    using Index = std::vector<Entry, HistoryIndexAllocator<Entry>>;
    Index index;
    size_t capacity = 0;
    // Newest race left out because the index was full (0: none). Lookups at
    // or below it report Unavailable.
    uint32_t droppedNewest = 0;
    uint32_t revision = 0;
    bool indexComplete = false;
    // loadRaces() fills the index without holding the history lock between
    // files (it can take tens of seconds on a large card). Until it ends the
    // index is unsorted, and records deleted meanwhile are remembered so a
    // stale read cannot bring them back.
    bool loading = false;
    bool loadedOnce = false;   // pages report busy until the first load
    std::vector<uint32_t> deletedWhileLoading;
    void (*reloadHandler)() = nullptr;
    Storage* storage;
    RaceRssiRecorder* rssiRecorder;

    void writeRaceObject(JsonObject raceObj, const RaceSession& race) const;
    void readRaceObject(JsonObject raceObj, RaceSession& race) const;
    void readRssiMeta(JsonObject raceObj, RaceSession& race) const;
    bool writeRaceFile(const RaceSession& race);
    bool readRaceFile(const Entry& entry, RaceSession& race, bool validateTrace = true) const;
    Index::const_iterator findRace(uint32_t timestamp) const;
    static bool makeEntry(const String& filename, uint32_t timestamp, uint32_t importedAt,
                          const RaceRssiMeta& meta, Entry& out);
    void indexEntry(const Entry& entry);
    bool indexFile(const String& filename);
    void validateRssiMeta(RaceSession& race) const;
    void deleteSidecar(const RaceSession& race);
};

#endif
