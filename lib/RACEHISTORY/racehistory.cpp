#include "racehistory.h"
#include "history_snapshot.h"
#include <algorithm>
#include <time.h>
#include "debug.h"
#include "freertos/semphr.h"
#include <esp_task_wdt.h>

namespace {
SemaphoreHandle_t historyMutex = nullptr;
HistorySnapshotAllocator snapshotAllocator;
// HTTP reads on core 0 while loop() saves on core 1. Never hold a spinlock
// across filesystem operations or JSON allocation.
struct HistoryLock {
    bool acquired;
    explicit HistoryLock(uint32_t wait = portMAX_DELAY)
        : acquired(!historyMutex || xSemaphoreTakeRecursive(historyMutex, wait) == pdTRUE) {}
    ~HistoryLock() { if (historyMutex && acquired) xSemaphoreGiveRecursive(historyMutex); }
};
}

RaceHistory::RaceHistory() : storage(nullptr), rssiRecorder(nullptr) {
}

bool RaceHistory::init(Storage* storageBackend) {
    if (!historyMutex) historyMutex = xSemaphoreCreateRecursiveMutex();
    storage = storageBackend;
    if (!storage) {
        DEBUG("RaceHistory: Storage backend is null!\n");
        return false;
    }
    
    storage->mkdir("/races");
    if (!capacity) {
        size_t entries = HISTORY_INDEX_PSRAM;
#ifdef ESP32
        if (!heap_caps_get_total_size(MALLOC_CAP_SPIRAM)) entries = HISTORY_INDEX_INTERNAL;
#endif
        reserveIndex(entries);
    }
    return true;
}

bool RaceHistory::reserveIndex(size_t entries) {
    HistoryLock lock;
    if (loading) return false;
#ifdef ESP32
    // Never let the index take the last of the heap. Reserved at boot, the
    // largest block is still close to the free total.
    const uint32_t caps = heap_caps_get_total_size(MALLOC_CAP_SPIRAM) ? (MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT)
                                                                       : MALLOC_CAP_8BIT;
    const size_t headroom = 16 * 1024;
    const size_t largest = heap_caps_get_largest_free_block(caps);
    const size_t fits = largest > headroom ? (largest - headroom) / sizeof(Entry) : 0;
    if (entries > fits) entries = fits;
#endif
    Index fresh;
    fresh.reserve(entries);
    for (const Entry& entry : index) {
        if (fresh.size() == entries) { droppedNewest = std::max(droppedNewest, entry.timestamp); continue; }
        fresh.push_back(entry);
    }
    index.swap(fresh);
    capacity = entries;
    ++revision;
    DEBUG("RaceHistory: index holds %u races\n", (unsigned)capacity);
    return capacity > 0;
}

void RaceHistory::setRssiRecorder(RaceRssiRecorder* recorder) {
    rssiRecorder = recorder;
}

static String raceFilePathForTimestamp(uint32_t timestamp) {
    time_t ts = timestamp;
    struct tm timeinfo;
    localtime_r(&ts, &timeinfo);
    char filename[32];
    strftime(filename, sizeof(filename), "%d%m%y-%H%M%S.json", &timeinfo);
    return String(RACES_DIR) + "/" + String(filename);
}

void writeDiscardedPasses(JsonObject pilotObj, const PilotData& pilot) {
    if (pilot.discardedPasses.empty()) return;
    JsonArray passes = pilotObj["discardedPasses"].to<JsonArray>();
    for (uint32_t ms : pilot.discardedPasses) passes.add(ms);
}

void readDiscardedPasses(JsonObject pilotObj, PilotData& pilot) {
    for (JsonVariant v : pilotObj["discardedPasses"].as<JsonArray>()) {
        if (pilot.discardedPasses.size() >= MAX_DISCARDED_PASSES) break;
        const uint32_t ms = v | 0u;
        if (ms) pilot.discardedPasses.push_back(ms);
    }
}

void RaceHistory::writeRaceObject(JsonObject raceObj, const RaceSession& race) const {
    raceObj["timestamp"] = race.timestamp;
    raceObj["importedAt"] = race.importedAt;
    raceObj["fastestLap"] = race.fastestLap;
    raceObj["medianLap"] = race.medianLap;
    raceObj["best3LapsTotal"] = race.best3LapsTotal;
    raceObj["name"] = race.name;
    raceObj["tag"] = race.tag;
    raceObj["pilotName"] = race.pilotName;
    raceObj["pilotCallsign"] = race.pilotCallsign;
    raceObj["frequency"] = race.frequency;
    raceObj["band"] = race.band;
    raceObj["channel"] = race.channel;
    raceObj["notes"] = race.notes;
    raceObj["trackId"] = race.trackId;
    raceObj["trackName"] = race.trackName;
    raceObj["totalDistance"] = race.totalDistance;
    raceObj["syncMode"] = race.syncMode;
    raceObj["minLapMs"] = race.minLapMs;
    if (race.heatMs) {
        raceObj["heatMs"] = race.heatMs;
        raceObj["graceMs"] = race.graceMs;
    }

    JsonArray lapsArray = raceObj["lapTimes"].to<JsonArray>();
    for (uint32_t lap : race.lapTimes) {
        lapsArray.add(lap);
    }

    if (!race.pilots.empty()) {
        JsonArray pilotsArray = raceObj["pilots"].to<JsonArray>();
        for (const auto& pilot : race.pilots) {
            JsonObject pilotObj = pilotsArray.add<JsonObject>();
            pilotObj["name"] = pilot.name;
            pilotObj["callsign"] = pilot.callsign;
            pilotObj["color"] = pilot.color;
            pilotObj["fastestLap"] = pilot.fastestLap;
            pilotObj["isLocal"] = pilot.isLocal;
            pilotObj["slot"] = pilot.slot;
            pilotObj["frequency"] = pilot.frequency;
            pilotObj["enter"] = pilot.enter;
            pilotObj["exit"] = pilot.exit;
            JsonArray pilotLaps = pilotObj["lapTimes"].to<JsonArray>();
            for (uint32_t lap : pilot.lapTimes) {
                pilotLaps.add(lap);
            }
            writeDiscardedPasses(pilotObj, pilot);
        }
    }

    if (race.rssiMeta.hasHistory && race.rssiMeta.file.length() > 0) {
        JsonObject rh = raceObj["rssiHistory"].to<JsonObject>();
        rh["intervalMs"] = race.rssiMeta.intervalMs;
        rh["version"] = race.rssiMeta.version;
        rh["channels"] = race.rssiMeta.channels;
        rh["sampleCount"] = race.rssiMeta.sampleCount;
        rh["truncated"] = race.rssiMeta.truncated;
        rh["file"] = race.rssiMeta.file;
        raceObj["hasRssiHistory"] = true;
        raceObj["rssiSampleCount"] = race.rssiMeta.sampleCount;
        raceObj["rssiIntervalMs"] = race.rssiMeta.intervalMs;
    } else {
        raceObj["hasRssiHistory"] = false;
        raceObj["rssiSampleCount"] = 0;
        raceObj["rssiIntervalMs"] = 0;
    }
}

void RaceHistory::readRssiMeta(JsonObject raceObj, RaceSession& race) const {
    race.rssiMeta = RaceRssiMeta();
    if (!raceObj["rssiHistory"].isNull()) {
        JsonObject rh = raceObj["rssiHistory"].as<JsonObject>();
        race.rssiMeta.intervalMs = rh["intervalMs"] | RACE_RSSI_INTERVAL_MS;
        race.rssiMeta.version = rh["version"] | 1;
        race.rssiMeta.channels = rh["channels"] | 1;
        race.rssiMeta.sampleCount = rh["sampleCount"] | 0;
        race.rssiMeta.truncated = rh["truncated"] | false;
        race.rssiMeta.file = rh["file"] | "";
        race.rssiMeta.hasHistory = race.rssiMeta.file.length() > 0 && race.rssiMeta.sampleCount > 0;
    } else if (raceObj["hasRssiHistory"] | false) {
        race.rssiMeta.hasHistory = true;
        race.rssiMeta.sampleCount = raceObj["rssiSampleCount"] | 0;
        race.rssiMeta.intervalMs = raceObj["rssiIntervalMs"] | RACE_RSSI_INTERVAL_MS;
        race.rssiMeta.file = RaceRssiRecorder::sidecarBasenameForTimestamp(race.timestamp);
    }
}

void RaceHistory::readRaceObject(JsonObject raceObj, RaceSession& race) const {
    race.timestamp = raceObj["timestamp"];
    race.importedAt = raceObj["importedAt"] | 0u;
    race.fastestLap = raceObj["fastestLap"];
    race.medianLap = raceObj["medianLap"];
    race.best3LapsTotal = raceObj["best3LapsTotal"];
    race.name = raceObj["name"] | "";
    race.tag = raceObj["tag"] | "";
    race.pilotName = raceObj["pilotName"] | "";
    race.pilotCallsign = raceObj["pilotCallsign"] | "";
    race.frequency = raceObj["frequency"] | 0;
    race.band = raceObj["band"] | "";
    race.channel = raceObj["channel"] | 0;
    race.notes = raceObj["notes"] | "";
    race.trackId = raceObj["trackId"] | 0;
    race.trackName = raceObj["trackName"] | "";
    race.totalDistance = raceObj["totalDistance"] | 0.0f;
    race.syncMode = raceObj["syncMode"] | 0;
    race.minLapMs = raceObj["minLapMs"] | 2000;
    race.heatMs = raceObj["heatMs"] | 0u;
    race.graceMs = race.heatMs ? (raceObj["graceMs"] | 0u) : 0u;

    JsonArray lapsArray = raceObj["lapTimes"];
    for (uint32_t lap : lapsArray) {
        race.lapTimes.push_back(lap);
    }

    if (!raceObj["pilots"].isNull()) {
        JsonArray pilotsArray = raceObj["pilots"];
        for (JsonObject pilotObj : pilotsArray) {
            PilotData pilot;
            pilot.name = pilotObj["name"] | "";
            pilot.callsign = pilotObj["callsign"] | "";
            pilot.color = pilotObj["color"] | 0x0080FF;
            pilot.fastestLap = pilotObj["fastestLap"] | 0;
            pilot.isLocal = pilotObj["isLocal"] | false;
            pilot.slot = pilotObj["slot"] | -1;
            pilot.frequency = pilotObj["frequency"] | 0;
            pilot.enter = pilotObj["enter"] | 120;
            pilot.exit = pilotObj["exit"] | 100;
            JsonArray pilotLaps = pilotObj["lapTimes"];
            for (uint32_t lap : pilotLaps) {
                pilot.lapTimes.push_back(lap);
            }
            readDiscardedPasses(pilotObj, pilot);
            race.pilots.push_back(pilot);
        }
    }

    readRssiMeta(raceObj, race);
}

bool RaceHistory::writeRaceFile(const RaceSession& race) {
    if (!storage) {
        return false;
    }
    JsonDocument doc(&snapshotAllocator);
    JsonObject raceObj = doc.to<JsonObject>();
    writeRaceObject(raceObj, race);
    if (doc.overflowed()) return false;
    String json;
    const size_t expected = measureJson(doc);
    if (!json.reserve(expected) || serializeJson(doc, json) != expected || json.length() != expected) return false;

    const auto existing = findRace(race.timestamp);
    const String filepath = existing == index.end() ? raceFilePathForTimestamp(race.timestamp)
                                                     : String(RACES_DIR) + "/" + existing->filename;
    const String staged = filepath + ".tmp";
    if (!filepath.length() || staged.length() != filepath.length() + 4) return false;
    size_t stagedSize = 0;
    const bool success = storage->writeFile(staged, json) &&
                         storage->fileSize(staged, stagedSize) && stagedSize == expected &&
                         storage->replaceFileSafely(staged, filepath);
    if (!success) {
        storage->deleteFile(staged);
    } else {
        Entry entry;
        if (makeEntry(filepath.substring(sizeof(RACES_DIR)), race.timestamp, race.importedAt, race.rssiMeta, entry))
            indexEntry(entry);
        else
            indexComplete = false;   // saved, but the name does not fit the index
        ++revision;
    }
    // A backup import writes many records inside one watched HTTP request.
    // Report each completed operation, just as clearAll does for deletion.
    vTaskDelay(pdMS_TO_TICKS(1));
    if (esp_task_wdt_status(nullptr) == ESP_OK) esp_task_wdt_reset();
    return success;
}

void RaceHistory::deleteSidecar(const RaceSession& race) {
    if (!storage) {
        return;
    }
    if (race.rssiMeta.file.length() > 0) {
        String path = race.rssiMeta.file.startsWith("/") ? race.rssiMeta.file : (String(RACES_DIR) + "/" + race.rssiMeta.file);
        storage->deleteFile(path);
    }
    // Also try canonical path from timestamp
    storage->deleteFile(RaceRssiRecorder::sidecarPathForTimestamp(race.timestamp));
}

bool RaceHistory::saveRace(const RaceSession& raceIn) {
    HistoryLock lock;
    if (!storage) {
        DEBUG("RaceHistory: Storage backend is null in saveRace!\n");
        return false;
    }
    storage->mkdir(RACES_DIR);

    RaceSession race = raceIn;

    // Attach pending RSSI capture from the just-finished race if present
    if (rssiRecorder && rssiRecorder->hasPending()) {
        RaceRssiMeta meta;
        if (rssiRecorder->attachToRace(race.timestamp, meta)) {
            race.rssiMeta = meta;
        }
    }
    // A previous JSON write may have failed after the sidecar was renamed.
    // Preserve it when the controller retries that same race.
    if (!race.rssiMeta.hasHistory) {
        RaceRssiRecorder::readMetaFromFile(storage,
            RaceRssiRecorder::sidecarPathForTimestamp(race.timestamp), race.rssiMeta);
    }

    bool success = writeRaceFile(race);
    if (success) {
        DEBUG("Saved race to %s\n", raceFilePathForTimestamp(race.timestamp).c_str());
        Serial.printf("[Race] Saved to SD: %s (%u laps, rssi=%u)\n",
                      raceFilePathForTimestamp(race.timestamp).c_str(),
                      (unsigned)race.lapTimes.size(),
                      (unsigned)race.rssiMeta.sampleCount);
    } else {
        DEBUG("Failed to save race\n");
        Serial.printf("[Race] Failed to save race %u\n", race.timestamp);
    }

    return success;
}

RaceHistory::Index::const_iterator RaceHistory::findRace(uint32_t timestamp) const {
    // The index is sorted newest first except while loadRaces() fills it.
    if (loading) {
        return std::find_if(index.begin(), index.end(),
            [timestamp](const Entry& row) { return row.timestamp == timestamp; });
    }
    const auto position = std::lower_bound(index.begin(), index.end(), timestamp,
        [](const Entry& row, uint32_t stamp) { return row.timestamp > stamp; });
    return position != index.end() && position->timestamp == timestamp ? position : index.end();
}

bool RaceHistory::makeEntry(const String& filename, uint32_t timestamp, uint32_t importedAt,
                            const RaceRssiMeta& meta, Entry& out) {
    if (!filename.length() || filename.length() >= HISTORY_NAME_MAX) return false;
    memset(&out, 0, sizeof(out));
    memcpy(out.filename, filename.c_str(), filename.length());
    out.timestamp = timestamp;
    out.importedAt = importedAt;
    out.traceInterval = static_cast<uint16_t>(meta.hasHistory ? meta.intervalMs : 0);
    out.traceTruncated = meta.truncated;
    return true;
}

// Adds or replaces an entry. Caller holds the history lock. The index never
// grows past its reservation: when full, the oldest race is left out.
void RaceHistory::indexEntry(const Entry& entry) {
    const auto same = findRace(entry.timestamp);
    if (same != index.end()) {
        index[same - index.begin()] = entry;
        return;
    }
    auto sortedInsert = [&]() {
        auto position = std::lower_bound(index.begin(), index.end(), entry.timestamp,
            [](const Entry& row, uint32_t stamp) { return row.timestamp > stamp; });
        index.insert(position, entry);
    };
    if (index.size() < capacity) {
        if (loading) index.push_back(entry);
        else sortedInsert();
        return;
    }
    if (index.empty()) { droppedNewest = std::max(droppedNewest, entry.timestamp); return; }
    auto oldest = loading ? std::min_element(index.begin(), index.end(),
                                [](const Entry& a, const Entry& b) { return a.timestamp < b.timestamp; })
                          : index.end() - 1;
    if (entry.timestamp < oldest->timestamp) {
        droppedNewest = std::max(droppedNewest, entry.timestamp);
        return;
    }
    droppedNewest = std::max(droppedNewest, oldest->timestamp);
    if (loading) {
        *oldest = entry;
    } else {
        index.pop_back();
        sortedInsert();
    }
}

void RaceHistory::validateRssiMeta(RaceSession& race) const {
    if (!race.rssiMeta.hasHistory) return;
    const String path = race.rssiMeta.file.startsWith("/") ? race.rssiMeta.file
                                                            : String(RACES_DIR) + "/" + race.rssiMeta.file;
    if (storage->exists(path)) return;
    if (storage->exists(RaceRssiRecorder::sidecarPathForTimestamp(race.timestamp))) {
        race.rssiMeta.file = RaceRssiRecorder::sidecarBasenameForTimestamp(race.timestamp);
    } else {
        race.rssiMeta = RaceRssiMeta();
    }
}

bool RaceHistory::readRaceFile(const Entry& entry, RaceSession& race, bool validateTrace) const {
    if (!storage) return false;
    String json;
    const String path = String(RACES_DIR) + "/" + String(entry.filename);
    if (!storage->readFile(path, json)) return false;
    JsonDocument doc(&snapshotAllocator);
    if (deserializeJson(doc, json) || !doc["timestamp"].is<uint32_t>() ||
        doc["timestamp"].as<uint32_t>() != entry.timestamp) return false;
    RaceSession decoded{};
    readRaceObject(doc.as<JsonObject>(), decoded);
    if (validateTrace) validateRssiMeta(decoded);
    race = std::move(decoded);
    return true;
}

// Reads one race file's summary and adds it to the index. Returns false only
// for a file that exists but cannot be indexed.
bool RaceHistory::indexFile(const String& filename) {
    const String path = String(RACES_DIR) + "/" + filename;
    JsonDocument filter;
    filter["timestamp"] = true;
    filter["importedAt"] = true;
    filter["rssiHistory"] = true;
    filter["hasRssiHistory"] = true;
    filter["rssiSampleCount"] = true;
    filter["rssiIntervalMs"] = true;
    String json;
    JsonDocument doc(&snapshotAllocator);
    if (!storage->readFile(path, json) ||
        deserializeJson(doc, json, DeserializationOption::Filter(filter)) ||
        !doc["timestamp"].is<uint32_t>()) {
        if (!storage->exists(path)) return true;   // deleted since the listing
        DEBUG("Could not index race file %s\n", path.c_str());
        return false;
    }
    // The sidecar is not checked here: on a FAT card every lookup scans the
    // whole folder. Reading the race checks it, and a stale trace entry only
    // fails to load.
    RaceSession summary{};
    summary.timestamp = doc["timestamp"].as<uint32_t>();
    readRssiMeta(doc.as<JsonObject>(), summary);
    Entry entry;
    if (!makeEntry(filename, summary.timestamp, doc["importedAt"] | 0u, summary.rssiMeta, entry)) return false;
    HistoryLock lock;
    // A save while loading already indexed the newer copy; a deletion while
    // loading must not come back from a stale read.
    if (std::find(deletedWhileLoading.begin(), deletedWhileLoading.end(), entry.timestamp) !=
        deletedWhileLoading.end()) return true;
    if (findRace(entry.timestamp) != index.end()) return true;
    indexEntry(entry);
    return true;
}

bool RaceHistory::loadRaces() {
    if (!storage) return false;
    {
        HistoryLock lock;
        if (loading) return false;   // another load is already running
        loading = true;
        // Until the load ends, an absent record is not proof that it was
        // never saved: lookups report Unavailable and pages report busy.
        indexComplete = false;
        index.clear();               // keeps the reservation
        droppedNewest = 0;
        deletedWhileLoading.clear();
        ++revision;
    }

    // Stream the folder without the history lock. Web handlers that wait for
    // it run on watchdog-supervised tasks, and a large card takes far longer
    // than the watchdog allows. No list of every name is built.
    storage->mkdir(RACES_DIR);
    std::vector<String> backups;   // rare: a save interrupted mid-replace
    bool readable = true;
    const bool listed = storage->forEachFile(RACES_DIR, [&](const String& filename) {
        if (filename.endsWith(".json.bak")) {
            backups.push_back(filename);
            return true;
        }
        if (!filename.endsWith(".json")) return true;
        const uint32_t began = millis();
        if (!indexFile(filename)) readable = false;
        // On a large FAT card each file costs tens of milliseconds of busy
        // SPI. Sleep as long again so lower-priority work on this core
        // (the web server's start-up, LEDs, EEPROM saves) keeps half of it.
        const uint32_t spent = millis() - began;
        vTaskDelay(pdMS_TO_TICKS(std::min<uint32_t>(std::max<uint32_t>(spent, 1), 200)));
        if (esp_task_wdt_status(nullptr) == ESP_OK) esp_task_wdt_reset();
        return true;
    });
    bool complete = listed && readable;
    // Recover after the scan: renaming while a folder is read can skip names.
    for (const String& backup : backups) {
        const String committed = backup.substring(0, backup.length() - 4);
        if (!storage->recoverFile(String(RACES_DIR) + "/" + committed) || !indexFile(committed)) complete = false;
    }

    HistoryLock lock;
    std::sort(index.begin(), index.end(),
              [](const Entry& a, const Entry& b) { return a.timestamp > b.timestamp; });
    index.erase(std::unique(index.begin(), index.end(),
                            [](const Entry& a, const Entry& b) { return a.timestamp == b.timestamp; }),
                index.end());
    std::vector<uint32_t>().swap(deletedWhileLoading);
    indexComplete = complete;
    loading = false;
    loadedOnce = true;
    ++revision;
    Serial.printf("[Race] Indexed %u race files%s%s\n", (unsigned)index.size(), complete ? "" : " (incomplete)",
                  droppedNewest ? " (index full; oldest races not listed)" : "");
    return complete;
}

bool RaceHistory::isLoading() const {
    HistoryLock lock;
    return loading;
}

bool RaceHistory::deleteRace(uint32_t timestamp) {
    HistoryLock lock;
    if (!storage) return false;
    const auto entry = findRace(timestamp);
    const String path = entry == index.end() ? raceFilePathForTimestamp(timestamp)
                                           : String(RACES_DIR) + "/" + entry->filename;
    if (!storage->recoverFile(path)) return false;
    RaceSession removed{};
    removed.timestamp = timestamp;
    if (entry != index.end()) readRaceFile(*entry, removed, false);
    if (!storage->deleteFile(path)) return false;
    if (entry != index.end()) index.erase(index.begin() + (entry - index.begin()));
    if (loading) deletedWhileLoading.push_back(timestamp);
    ++revision;
    deleteSidecar(removed);
    return true;
}

bool RaceHistory::updateRace(uint32_t timestamp, const String& name, const String& tag, float totalDistance, const String& notes) {
    HistoryLock lock;
    const auto entry = findRace(timestamp);
    RaceSession updated{};
    if (entry == index.end() || !readRaceFile(*entry, updated, false)) return false;
    updated.name = name;
    updated.tag = tag;
    if (totalDistance >= 0.0f) updated.totalDistance = totalDistance;
    updated.notes = notes;
    return writeRaceFile(updated);
}

bool RaceHistory::updatePilotLaps(uint32_t timestamp, const std::vector<std::vector<uint32_t>>& laps,
                                  const std::vector<std::vector<uint32_t>>* discarded) {
    HistoryLock lock;
    const auto entry = findRace(timestamp);
    RaceSession updated{};
    if (entry == index.end() || !readRaceFile(*entry, updated, false)) return false;
    if (laps.size() != updated.pilots.size() || laps.empty() || laps.size() > MAX_PILOTS) return false;
    if (discarded && discarded->size() != laps.size()) return false;
    size_t leader = 0;
    uint64_t leaderTime = UINT64_MAX;
    for (size_t i = 0; i < laps.size(); ++i) {
        if (laps[i].size() > 255) return false;
        uint64_t total = 0;
        for (auto ms : laps[i]) { if (!ms) return false; total += ms; }
        updated.pilots[i].lapTimes = laps[i];
        std::vector<uint32_t> passes;
        if (discarded) passes = (*discarded)[i];
        std::sort(passes.begin(), passes.end());
        passes.erase(std::unique(passes.begin(), passes.end()), passes.end());
        if (passes.size() > MAX_DISCARDED_PASSES || (!passes.empty() && !passes.front())) return false;
        updated.pilots[i].discardedPasses = passes;
        updated.pilots[i].fastestLap = laps[i].size() > 1 ? *std::min_element(laps[i].begin() + 1, laps[i].end()) : 0;
        if (laps[i].size() > laps[leader].size() || (laps[i].size() == laps[leader].size() && total < leaderTime)) {
            leader = i; leaderTime = total;
        }
    }
    updated.lapTimes = laps[leader];
    updated.pilotName = updated.pilots[leader].name;
    updated.pilotCallsign = updated.pilots[leader].callsign;
    updated.frequency = updated.pilots[leader].frequency;
    std::vector<uint32_t> valid;
    if (updated.lapTimes.size() > 1) valid.assign(updated.lapTimes.begin() + 1, updated.lapTimes.end());
    std::sort(valid.begin(), valid.end());
    updated.fastestLap = valid.empty() ? 0 : valid.front();
    updated.medianLap = valid.empty() ? 0 : (valid[(valid.size()-1)/2] + valid[valid.size()/2]) / 2;
    updated.best3LapsTotal = valid.size() < 3 ? 0 : valid[0] + valid[1] + valid[2];
    return writeRaceFile(updated);
}

bool RaceHistory::updateLaps(uint32_t timestamp, const std::vector<uint32_t>& newLapTimes) {
    HistoryLock lock;
    if (!storage) {
        DEBUG("RaceHistory: Storage backend is null in updateLaps!\n");
        return false;
    }
    if (newLapTimes.empty()) {
        DEBUG("Cannot update race with empty lap times\n");
        return false;
    }

    const auto entry = findRace(timestamp);
    RaceSession updated{};
    if (entry == index.end() || !readRaceFile(*entry, updated, false)) return false;
    if (!updated.pilots.empty()) return false; // multi-pilot edits must name every pilot
    updated.lapTimes = newLapTimes;
    updated.fastestLap = *std::min_element(newLapTimes.begin(), newLapTimes.end());

    std::vector<uint32_t> sorted = newLapTimes;
    std::sort(sorted.begin(), sorted.end());
    size_t mid = sorted.size() / 2;
    if (sorted.size() % 2 == 0) {
        updated.medianLap = (sorted[mid - 1] + sorted[mid]) / 2;
    } else {
        updated.medianLap = sorted[mid];
    }

    if (newLapTimes.size() >= 3) {
        updated.best3LapsTotal = sorted[0] + sorted[1] + sorted[2];
    } else {
        updated.best3LapsTotal = 0;
        for (uint32_t lap : sorted) {
            updated.best3LapsTotal += lap;
        }
    }

    if (!writeRaceFile(updated)) return false;
    DEBUG("Updated laps for race %u\n", timestamp);
    return true;
}

bool RaceHistory::clearAll() {
    HistoryLock lock;
    if (!storage || loading) return false;
    // Delete in batches, each from a fresh scan: removing names while a
    // folder is being read can skip entries, and a full list of a large
    // card's names would not fit in memory.
    constexpr size_t batchSize = 32;
    bool success = true;
    bool listed = true;
    bool deletedAny = false;
    String previousFirst;
    for (;;) {
        std::vector<String> batch;
        listed = storage->forEachFile(RACES_DIR, [&](const String& filename) {
            if (filename.endsWith(".json") || filename.endsWith(".rssi") ||
                filename.endsWith(".json.tmp") || filename.endsWith(".json.bak")) batch.push_back(filename);
            return batch.size() < batchSize;
        });
        if (!listed || batch.empty()) break;
        // A file reported deleted that is still listed would loop forever.
        if (batch.front() == previousFirst) { success = false; break; }
        previousFirst = batch.front();
        for (const String& filename : batch) {
            if (!storage->deleteFile(String(RACES_DIR) + "/" + filename)) {
                success = false;
                break;
            }
            deletedAny = true;
            // Keep idle tasks running during a long SD batch. AsyncTCP also
            // subscribes its own task to the watchdog, so a yield alone is not
            // enough: report progress after each operation. A stuck delete
            // still times out before this reset is reached.
            vTaskDelay(pdMS_TO_TICKS(1));
            if (esp_task_wdt_status(nullptr) == ESP_OK) esp_task_wdt_reset();
        }
        if (!success) break;
    }
    if (!listed && (deletedAny || !index.empty())) success = false;
    if (!success) {
        // Part of the history is gone. Until it is re-read, nothing absent
        // from the index may be reported as never saved.
        indexComplete = false;
        ++revision;
        if (reloadHandler) reloadHandler();
        return false;
    }

    index.clear();
    droppedNewest = 0;
    indexComplete = true;
    loadedOnce = true;
    ++revision;
    return true;
}

size_t RaceHistory::getRaceCount() const {
    HistoryLock lock;
    return index.size();
}

bool RaceHistory::writeTraceIndex(JsonArray traces) {
    HistoryLock lock(0);
    if (!lock.acquired) return false;
    for (const auto& entry : index) {
        if (!entry.traceInterval) continue;
        auto trace = traces.add<JsonObject>();
        trace["timestamp"] = entry.timestamp;
        trace["intervalMs"] = entry.traceInterval;
        trace["truncated"] = entry.traceTruncated;
    }
    return true;
}

uint32_t RaceHistory::latestTimestamp() const {
    HistoryLock lock;
    if (index.empty()) return 0;
    if (!loading) return index.front().timestamp;
    return std::max_element(index.begin(), index.end(),
        [](const Entry& a, const Entry& b) { return a.timestamp < b.timestamp; })->timestamp;
}

RaceHistory::Lookup RaceHistory::getRaceByTimestamp(uint32_t timestamp, RaceSession& out) const {
    HistoryLock lock(0);
    if (!lock.acquired) return Lookup::Unavailable;
    const auto entry = findRace(timestamp);
    if (entry != index.end()) return readRaceFile(*entry, out) ? Lookup::Found : Lookup::Unavailable;
    // A transient failure to index a record is not proof that it was never
    // saved. Event recovery must keep the journal if in doubt.
    // Nor is a race older than the index can hold.
    if (droppedNewest && timestamp <= droppedNewest) return Lookup::Unavailable;
    return indexComplete ? Lookup::Missing : Lookup::Unavailable;
}

bool RaceHistory::hasTrace(uint32_t timestamp) const {
    HistoryLock lock(0);
    if (!lock.acquired) return false;
    const auto entry = findRace(timestamp);
    return entry != index.end() && entry->traceInterval;
}

static void writeResultRun(JsonObject out, const String& name, const String& callsign,
                           int slot, uint16_t frequency, const std::vector<uint32_t>& crossings) {
    out["name"] = name;
    out["callsign"] = callsign;
    if (slot >= 0) out["slot"] = slot;
    else out["slot"] = nullptr;
    if (frequency) out["frequencyMhz"] = frequency;
    else out["frequencyMhz"] = nullptr;
    if (crossings.empty()) out["gate1Ms"] = nullptr;
    else out["gate1Ms"] = crossings.front();
    JsonArray laps = out["lapTimesMs"].to<JsonArray>();
    for (size_t i = 1; i < crossings.size(); ++i) laps.add(crossings[i]);
}

static void writeResultRace(JsonObject out, const RaceSession& race) {
    out["timestamp"] = race.timestamp;
    out["name"] = race.name;
    out["trackName"] = race.trackName;
    JsonArray runs = out["runs"].to<JsonArray>();
    if (race.pilots.empty()) {
        writeResultRun(runs.add<JsonObject>(), race.pilotName, race.pilotCallsign,
                       -1, race.frequency, race.lapTimes);
        return;
    }
    for (const auto& pilot : race.pilots) {
        writeResultRun(runs.add<JsonObject>(), pilot.name, pilot.callsign,
                       pilot.slot, pilot.frequency, pilot.lapTimes);
    }
}

bool RaceHistory::tryToJsonSnapshot(std::shared_ptr<char>& output, size_t& length, uint32_t before, SnapshotView view) {
    output.reset();
    length = 0;
    const bool results = view == SnapshotView::ResultsV1;
    const size_t pageSize = results ? 4 : MAX_RACES;
    std::vector<Entry> selected;
    uint32_t generation;
    size_t total;
    bool more = false;
    bool fromSd;
    bool indexFull;
    {
        HistoryLock lock(0);
        // Before the first load (the SD card mounts after boot) an empty list
        // would be wrong, not just short: report busy instead.
        if (!lock.acquired || !storage || loading || !loadedOnce) return false;
        generation = revision;
        fromSd = storage->isSDAvailable();
        total = index.size();
        indexFull = droppedNewest != 0;
        selected.reserve(std::min(pageSize, total));
        for (const auto& entry : index) {
            if (before && entry.timestamp >= before) continue;
            if (selected.size() == pageSize) { more = true; break; }
            selected.push_back(entry);
        }
    }

    // Build the immutable response one race at a time. Only the outgoing
    // bytes and one decoded record need to coexist. The browser's paged
    // History request can advance early on larger records.
    constexpr size_t pageBudget = 16 * 1024;
    std::unique_ptr<char, decltype(&std::free)> buffer(nullptr, std::free);
    size_t capacity = 0;
    size_t used = 0;
    auto reserve = [&](size_t extra) {
        if (extra >= SIZE_MAX - used) return false;
        const size_t required = used + extra + 1;
        if (required <= capacity) return true;
        const size_t grown = std::max(required, capacity + capacity / 2);
        auto* resized = static_cast<char*>(snapshotAllocator.reallocate(buffer.get(), grown));
        if (!resized) return false;
        buffer.release();
        buffer.reset(resized);
        capacity = grown;
        return true;
    };
    auto append = [&](const char* text, size_t size) {
        if (!reserve(size)) return false;
        memcpy(buffer.get() + used, text, size);
        used += size;
        return true;
    };
    const char* prefix = results ? "{\"schemaVersion\":1,\"races\":[" : "{\"races\":[";
    if (!append(prefix, strlen(prefix))) return false;
    uint32_t next = 0;
    size_t emitted = 0;
    size_t skipped = 0;
    for (const auto& entry : selected) {
        RaceSession race{};
        // One unreadable file must not make every page fail. Skip it and
        // report the count; a concurrent change is still caught below.
        if (!readRaceFile(entry, race, !results)) {
            ++skipped;
            next = entry.timestamp;
            continue;
        }
        JsonDocument record(&snapshotAllocator);
        auto object = record.to<JsonObject>();
        if (results) writeResultRace(object, race);
        else writeRaceObject(object, race);
        if (record.overflowed()) return false;
        const size_t bytes = measureJson(record);
        if (emitted && view == SnapshotView::HistoryPage &&
            (used >= pageBudget || bytes > pageBudget - used)) {
            more = true;
            break;
        }
        if (emitted && !append(",", 1)) return false;
        if (!reserve(bytes) || serializeJson(record, buffer.get() + used, bytes + 1) != bytes) return false;
        used += bytes;
        ++emitted;
        next = entry.timestamp;
        vTaskDelay(pdMS_TO_TICKS(1));
        if (esp_task_wdt_status(nullptr) == ESP_OK) esp_task_wdt_reset();
    }
    if (view == SnapshotView::History) {
        if (!append("]}", 2)) return false;
    } else {
        // "%.0u" prints nothing for 0, so "unreadable" appears only when set.
        char suffix[160];
        const int bytes = snprintf(suffix, sizeof(suffix),
            "],\"hasMore\":%s,\"nextBefore\":%lu,\"total\":%lu%s%.0u%s}",
            more ? "true" : "false", (unsigned long)(more ? next : 0), (unsigned long)total,
            skipped ? ",\"unreadable\":" : "", (unsigned)skipped,
            indexFull ? ",\"indexFull\":true" : "");
        if (bytes < 0 || (size_t)bytes >= sizeof(suffix) || !append(suffix, bytes)) return false;
    }
    buffer.get()[used] = 0;

    // Readers do not hold the history lock over page I/O. A concurrent
    // save, edit, deletion or remount invalidates the assembled page.
    HistoryLock lock(0);
    if (!lock.acquired || generation != revision || fromSd != storage->isSDAvailable()) return false;
    output = std::move(buffer);
    length = used;
    return true;
}

bool RaceHistory::fromJsonString(const String& json) {
    JsonDocument doc(&snapshotAllocator);
    DeserializationError error = deserializeJson(doc, json);

    if (error) {
        DEBUG("Failed to parse races JSON: %s\n", error.c_str());
        return false;
    }

    return fromJson(doc.as<JsonVariant>());
}

bool RaceHistory::fromJson(JsonVariant json) {
    HistoryLock lock;
    // Duplicate detection needs the full index.
    if (loading) return false;
    if (!json.is<JsonObject>() || !json["races"].is<JsonArray>()) return false;
    JsonArray racesArray = json["races"];
    // Validate the collection before writing anything. A malformed backup must
    // not be reported as an empty successful import or create a timestamp-0 file.
    for (JsonVariant item : racesArray) {
        if (!item.is<JsonObject>() || !item["timestamp"].is<uint32_t>() || item["timestamp"].as<uint32_t>() == 0) return false;
        if (!item["lapTimes"].isNull() && !item["lapTimes"].is<JsonArray>()) return false;
        if (!item["pilots"].isNull()) {
            if (!item["pilots"].is<JsonArray>()) return false;
            for (JsonVariant pilot : item["pilots"].as<JsonArray>()) {
                if (!pilot.is<JsonObject>() || (!pilot["lapTimes"].isNull() && !pilot["lapTimes"].is<JsonArray>())) return false;
            }
        }
    }
    int importedCount = 0;
    bool success = true;
    const time_t clock = time(nullptr);
    const uint32_t clientImportTime = json["importedAt"] | 0u;
    const uint32_t importedAt = clientImportTime >= 1577836800 ? clientImportTime
        : (clock >= 1577836800 && static_cast<uint64_t>(clock) <= UINT32_MAX ? static_cast<uint32_t>(clock) : 0u);

    for (JsonObject raceObj : racesArray) {
        const uint32_t timestamp = raceObj["timestamp"].as<uint32_t>();
        const auto existing = findRace(timestamp);
        RaceSession race{};
        if (existing != index.end()) {
            // Repeat imports may update the local import date but must
            // preserve the recorded pilot and lap data already on disk.
            if (importedAt && existing->importedAt != importedAt) {
                if (!readRaceFile(*existing, race, false)) { success = false; break; }
                race.importedAt = importedAt;
                if (!writeRaceFile(race)) { success = false; break; }
            }
        } else {
            readRaceObject(raceObj, race);
            race.importedAt = importedAt;
            // Import without re-attaching a pending live capture.
            RaceRssiRecorder* saved = rssiRecorder;
            rssiRecorder = nullptr;
            bool written = saveRace(race);
            rssiRecorder = saved;
            if (!written) { success = false; break; }
            importedCount++;
        }
    }

    DEBUG("Imported %d races\n", importedCount);
    // Re-importing records already present is an idempotent success.
    return success;
}
