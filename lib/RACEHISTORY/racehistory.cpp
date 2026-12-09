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
    return true;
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

bool RaceHistory::writeRaceFile(const RaceSession& race) {
    if (!storage) {
        return false;
    }
    JsonDocument doc(&snapshotAllocator);
    JsonObject raceObj = doc.to<JsonObject>();
    writeRaceObject(raceObj, race);
    String json;
    serializeJson(doc, json);
    String filepath = raceFilePathForTimestamp(race.timestamp);
    const bool success = storage->writeFile(filepath, json);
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
        const auto insertAt = std::lower_bound(races.begin(), races.end(), race.timestamp,
            [](const RaceSession& saved, uint32_t timestamp) { return saved.timestamp > timestamp; });
        if (insertAt != races.end() && insertAt->timestamp == race.timestamp) *insertAt = std::move(race);
        else races.insert(insertAt, std::move(race));
        // Match loadRaces(): retain the full in-memory index, and cap only the
        // list emitted by tryToJsonString(). Deleting a newer race must expose
        // older records again without a reboot or a metadata reimport.
    } else {
        DEBUG("Failed to save race\n");
        Serial.printf("[Race] Failed to save race %u\n", race.timestamp);
    }

    return success;
}

bool RaceHistory::loadRaces() {
    HistoryLock lock;
    if (!storage) {
        DEBUG("RaceHistory: Storage backend is null!\n");
        return false;
    }

    storage->mkdir(RACES_DIR);
    races.clear();

    std::vector<String> files;
    if (!storage->listDir(RACES_DIR, files)) {
        DEBUG("Races directory does not exist or is empty\n");
        return true;
    }

    int fileCount = 0;
    for (const String& filename : files) {
        if (!filename.endsWith(".json")) {
            continue;
        }

        String filepath = String(RACES_DIR) + "/" + filename;
        String json;
        if (!storage->readFile(filepath, json)) {
            DEBUG("Failed to read %s\n", filepath.c_str());
            continue;
        }

        JsonDocument doc(&snapshotAllocator);
        DeserializationError error = deserializeJson(doc, json);
        if (error) {
            DEBUG("Failed to parse %s: %s\n", filepath.c_str(), error.c_str());
            continue;
        }

        RaceSession race;
        race.timestamp = doc["timestamp"];
        race.importedAt = doc["importedAt"] | 0u;
        race.fastestLap = doc["fastestLap"];
        race.medianLap = doc["medianLap"];
        race.best3LapsTotal = doc["best3LapsTotal"];
        race.name = doc["name"] | "";
        race.tag = doc["tag"] | "";
        race.pilotName = doc["pilotName"] | "";
        race.pilotCallsign = doc["pilotCallsign"] | "";
        race.frequency = doc["frequency"] | 0;
        race.band = doc["band"] | "";
        race.channel = doc["channel"] | 0;
        race.notes = doc["notes"] | "";
        race.trackId = doc["trackId"] | 0;
        race.trackName = doc["trackName"] | "";
        race.totalDistance = doc["totalDistance"] | 0.0f;
        race.syncMode = doc["syncMode"] | 0;
        race.minLapMs = doc["minLapMs"] | 2000;

        JsonArray lapsArray = doc["lapTimes"];
        for (uint32_t lap : lapsArray) {
            race.lapTimes.push_back(lap);
        }

        if (!doc["pilots"].isNull()) {
            JsonArray pilotsArray = doc["pilots"];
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

        readRssiMeta(doc.as<JsonObject>(), race);
        // Verify sidecar still exists
        if (race.rssiMeta.hasHistory) {
            String path = race.rssiMeta.file.startsWith("/") ? race.rssiMeta.file
                                                             : (String(RACES_DIR) + "/" + race.rssiMeta.file);
            if (!storage->exists(path)) {
                // Try timestamp canonical name
                path = RaceRssiRecorder::sidecarPathForTimestamp(race.timestamp);
                if (storage->exists(path)) {
                    race.rssiMeta.file = RaceRssiRecorder::sidecarBasenameForTimestamp(race.timestamp);
                } else {
                    race.rssiMeta = RaceRssiMeta();
                }
            }
        }

        races.push_back(race);
        fileCount++;

        if (fileCount % 10 == 0) {
            vTaskDelay(pdMS_TO_TICKS(1));
        }
    }

    // listDir returns whatever order the filesystem hands back, and race files
    // are named DDMMYY-HHMMSS so even an alphabetical listing sorts by day of
    // month before month and year. Without this the list is not newest-first,
    // and because toJsonString only emits the first MAX_RACES entries the most
    // recent races can be dropped from the web UI entirely.
    std::sort(races.begin(), races.end(),
              [](const RaceSession& a, const RaceSession& b) { return a.timestamp > b.timestamp; });

    // Say so plainly when the cap is biting: the races are safe on the card,
    // but the web UI is only ever sent the newest MAX_RACES of them.
    if (races.size() > MAX_RACES) {
        Serial.printf("[Race] Loaded %u races from SD; web UI shows the newest %u\n",
                      (unsigned)races.size(), (unsigned)MAX_RACES);
    } else {
        Serial.printf("[Race] Loaded %u races from SD\n", (unsigned)races.size());
    }
    return true;
}

bool RaceHistory::deleteRace(uint32_t timestamp) {
    HistoryLock lock;
    String filepath = raceFilePathForTimestamp(timestamp);
    bool fileDeleted = storage->deleteFile(filepath);

    RaceSession removed;
    bool found = false;
    auto it = std::remove_if(races.begin(), races.end(),
        [timestamp, &removed, &found](const RaceSession& r) {
            if (r.timestamp == timestamp) {
                removed = r;
                found = true;
                return true;
            }
            return false;
        });

    if (it != races.end()) {
        races.erase(it, races.end());
        if (found) {
            deleteSidecar(removed);
        } else {
            storage->deleteFile(RaceRssiRecorder::sidecarPathForTimestamp(timestamp));
        }
        return fileDeleted;
    }

    storage->deleteFile(RaceRssiRecorder::sidecarPathForTimestamp(timestamp));
    return false;
}

bool RaceHistory::updateRace(uint32_t timestamp, const String& name, const String& tag, float totalDistance, const String& notes) {
    HistoryLock lock;
    if (!storage) {
        DEBUG("RaceHistory: Storage backend is null in updateRace!\n");
        return false;
    }
    RaceSession* targetRace = nullptr;
    for (auto& race : races) {
        if (race.timestamp == timestamp) {
            race.name = name;
            race.tag = tag;
            if (totalDistance >= 0.0f) {
                race.totalDistance = totalDistance;
            }
            race.notes = notes;
            targetRace = &race;
            break;
        }
    }

    if (!targetRace) {
        return false;
    }

    return writeRaceFile(*targetRace);
}

bool RaceHistory::updatePilotLaps(uint32_t timestamp, const std::vector<std::vector<uint32_t>>& laps,
                                  const std::vector<std::vector<uint32_t>>* discarded) {
    HistoryLock lock;
    for (auto& race : races) {
        if (race.timestamp != timestamp) continue;
        if (laps.size() != race.pilots.size() || laps.empty() || laps.size() > MAX_PILOTS) return false;
        if (discarded && discarded->size() != laps.size()) return false;
        RaceSession updated = race;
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
        if (!writeRaceFile(updated)) return false;
        race = updated;
        return true;
    }
    return false;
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

    RaceSession* targetRace = nullptr;
    for (auto& race : races) {
        if (race.timestamp == timestamp) {
            targetRace = &race;
            break;
        }
    }

    if (!targetRace) {
        DEBUG("Race with timestamp %u not found\n", timestamp);
        return false;
    }

    if (!targetRace->pilots.empty()) return false; // multi-pilot edits must name every pilot
    targetRace->lapTimes = newLapTimes;
    targetRace->fastestLap = *std::min_element(newLapTimes.begin(), newLapTimes.end());

    std::vector<uint32_t> sorted = newLapTimes;
    std::sort(sorted.begin(), sorted.end());
    size_t mid = sorted.size() / 2;
    if (sorted.size() % 2 == 0) {
        targetRace->medianLap = (sorted[mid - 1] + sorted[mid]) / 2;
    } else {
        targetRace->medianLap = sorted[mid];
    }

    if (newLapTimes.size() >= 3) {
        targetRace->best3LapsTotal = sorted[0] + sorted[1] + sorted[2];
    } else {
        targetRace->best3LapsTotal = 0;
        for (uint32_t lap : sorted) {
            targetRace->best3LapsTotal += lap;
        }
    }

    bool success = writeRaceFile(*targetRace);
    if (success) {
        DEBUG("Updated laps for race %u\n", timestamp);
    }
    return success;
}

bool RaceHistory::clearAll() {
    HistoryLock lock;
    std::vector<String> files;
    if (storage->listDir(RACES_DIR, files)) {
        for (const String& filename : files) {
            if (filename.endsWith(".json") || filename.endsWith(".rssi")) {
                String filepath = String(RACES_DIR) + "/" + filename;
                storage->deleteFile(filepath);
                // Keep idle tasks running during a long SD batch. AsyncTCP
                // also subscribes its own task to the watchdog, so a yield
                // alone is not enough: report progress after each operation.
                // A stuck delete still times out before this reset is reached.
                vTaskDelay(pdMS_TO_TICKS(1));
                if (esp_task_wdt_status(nullptr) == ESP_OK) esp_task_wdt_reset();
            }
        }
    }

    races.clear();
    return true;
}

const std::vector<RaceSession>& RaceHistory::getRaces() {
    return races;
}

bool RaceHistory::writeTraceIndex(JsonArray traces) {
    HistoryLock lock(0);
    if (!lock.acquired) return false;
    for (const auto& race : races) {
        if (!race.rssiMeta.hasHistory) continue;
        auto trace = traces.add<JsonObject>();
        trace["timestamp"] = race.timestamp;
        trace["intervalMs"] = race.rssiMeta.intervalMs;
        trace["truncated"] = race.rssiMeta.truncated;
    }
    return true;
}

uint32_t RaceHistory::latestTimestamp() const {
    HistoryLock lock;
    uint32_t latest = 0;
    for (const auto& race : races) latest = std::max(latest, race.timestamp);
    return latest;
}

bool RaceHistory::getRaceByTimestamp(uint32_t timestamp, RaceSession& out) const {
    HistoryLock lock;
    for (const auto& race : races) {
        if (race.timestamp == timestamp) {
            out = race;
            return true;
        }
    }
    return false;
}

String RaceHistory::toJsonString() {
    HistoryLock lock;
    String output;
    tryToJsonString(output);
    return output;
}

bool RaceHistory::tryToJsonString(String& output) {
    // AsyncTCP's task watchdog cannot tolerate waiting for a slow SD reload.
    // A busy response lets the caller retry without exposing partial history.
    HistoryLock lock(0);
    if (!lock.acquired) return false;
    JsonDocument doc(&snapshotAllocator);
    writeHistoryDocument(doc);
    if (doc.overflowed()) return false;
    output = "";
    serializeJson(doc, output);
    return true;
}

void RaceHistory::writeHistoryDocument(JsonDocument& doc) const {
    JsonArray racesArray = doc["races"].to<JsonArray>();

    size_t racesToOutput = std::min(races.size(), (size_t)MAX_RACES);
    for (size_t i = 0; i < racesToOutput; i++) {
        JsonObject raceObj = racesArray.add<JsonObject>();
        writeRaceObject(raceObj, races[i]);
    }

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
    HistoryLock lock(0);
    if (!lock.acquired) return false;
    JsonDocument doc(&snapshotAllocator);
    if (view == SnapshotView::History) {
        writeHistoryDocument(doc); // Preserve the existing API/export contract.
    } else {
        const bool results = view == SnapshotView::ResultsV1;
        if (results) doc["schemaVersion"] = 1;
        const size_t pageSize = results ? 4 : MAX_RACES;
        JsonArray page = doc["races"].to<JsonArray>();
        bool more = false;
        uint32_t next = 0;
        for (const auto& race : races) {
            if (before && race.timestamp >= before) continue;
            if (page.size() == pageSize) { more = true; break; }
            if (results) writeResultRace(page.add<JsonObject>(), race);
            else writeRaceObject(page.add<JsonObject>(), race);
            next = race.timestamp;
        }
        doc["hasMore"] = more;
        doc["nextBefore"] = more ? next : 0;
        doc["total"] = races.size();
    }
    if (doc.overflowed()) return false;
    const size_t bytes = measureJson(doc);
    char* raw = static_cast<char*>(snapshotAllocator.allocate(bytes + 1));
    if (!raw) return false;
    std::shared_ptr<char> snapshot(raw, std::free);
    if (serializeJson(doc, raw, bytes + 1) != bytes) return false;
    length = bytes;
    output = std::move(snapshot);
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
        RaceSession race;
        race.timestamp = raceObj["timestamp"];
        race.importedAt = importedAt;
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

        bool exists = false;
        for (auto& existingRace : races) {
            if (existingRace.timestamp == race.timestamp) {
                exists = true;
                // A repeat import updates only local import metadata, never
                // the already saved pilot/lap data.
                if (importedAt && existingRace.importedAt != importedAt) {
                    RaceSession marked = existingRace;
                    marked.importedAt = importedAt;
                    if (!writeRaceFile(marked)) success = false;
                    else existingRace.importedAt = importedAt;
                }
                break;
            }
        }
        if (!success) break;

        // Import without re-attaching pending recorder capture
        if (!exists) {
            RaceRssiRecorder* saved = rssiRecorder;
            rssiRecorder = nullptr;
            bool written = saveRace(race);
            rssiRecorder = saved;
            if (!written) { success = false; break; }
            importedCount++;
        }
    }

    DEBUG("Imported %d races\n", importedCount);
    // Upload order must not hide recent records behind the 50-race list cap.
    std::sort(races.begin(), races.end(),
              [](const RaceSession& a, const RaceSession& b) { return a.timestamp > b.timestamp; });
    // Re-importing records already present is an idempotent success.
    return success;
}
