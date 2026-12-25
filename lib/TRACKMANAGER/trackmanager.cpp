#include "trackmanager.h"
#include <algorithm>
#include <time.h>
#include "debug.h"
#include "freertos/semphr.h"

namespace {
// The web server edits the list on core 0 while loop() reloads it when an SD
// card mounts. Held across file access, so never take it from an SD callback.
SemaphoreHandle_t trackMutex = nullptr;
struct TrackLock {
    TrackLock() { if (trackMutex) xSemaphoreTakeRecursive(trackMutex, portMAX_DELAY); }
    ~TrackLock() { if (trackMutex) xSemaphoreGiveRecursive(trackMutex); }
};
}

TrackManager::TrackManager() : storage(nullptr) {
}

bool TrackManager::init(Storage* storageBackend) {
    if (!trackMutex) trackMutex = xSemaphoreCreateRecursiveMutex();
    storage = storageBackend;
    if (!storage) {
        DEBUG("TrackManager: Storage backend is null!\n");
        return false;
    }
    
    // Create tracks directory if it doesn't exist
    storage->mkdir(TRACKS_DIR);
    storage->mkdir(TRACK_IMAGES_DIR);
    
    return loadTracks();
}

String TrackManager::generateFilename(uint32_t trackId) {
    time_t timestamp = trackId;
    struct tm timeinfo;
    localtime_r(&timestamp, &timeinfo);
    
    char filename[32];
    strftime(filename, sizeof(filename), "%d%m%y-%H%M%S.json", &timeinfo);
    return String(TRACKS_DIR) + "/" + String(filename);
}

// Writes a new file beside the old one and swaps them, so a power cut leaves
// the track as it was before or after the edit.
bool TrackManager::writeTrackFile(const Track& track) {
    const String filepath = generateFilename(track.trackId);
    const String temporary = filepath + ".tmp";
    JsonDocument doc;
    JsonObject trackObj = doc.to<JsonObject>();
    trackObj["trackId"] = track.trackId;
    trackObj["name"] = track.name;
    trackObj["tags"] = track.tags;
    trackObj["distance"] = track.distance;
    trackObj["notes"] = track.notes;
    trackObj["imagePath"] = track.imagePath;
    
    String json;
    serializeJson(doc, json);
    if (storage->writeFile(temporary, json) && storage->replaceFileSafely(temporary, filepath)) {
        DEBUG("Saved track to %s (%d bytes)\n", filepath.c_str(), json.length());
        return true;
    }
    storage->deleteFile(temporary);
    DEBUG("Failed to save track to %s\n", filepath.c_str());
    return false;
}

bool TrackManager::createTrack(const Track& track) {
    TrackLock lock;
    if (!storage) return false;
    bool success = writeTrackFile(track);
    if (success) {
        // Add to in-memory list
        tracks.insert(tracks.begin(), track);
        if (tracks.size() > MAX_TRACKS) {
            tracks.resize(MAX_TRACKS);
        }
    }
    
    return success;
}

bool TrackManager::loadTracks() {
    if (!storage) {
        DEBUG("TrackManager: Storage backend is null!\n");
        return false;
    }
    TrackLock lock;
    tracks.clear();
    
    // List all JSON files in tracks directory
    std::vector<String> files;
    if (!storage->listDir(TRACKS_DIR, files)) {
        DEBUG("Tracks directory does not exist or is empty\n");
        return true;
    }
    
    // Load each track file
    for (String filename : files) {
        // A power cut during an edit can leave only the backup behind.
        if (filename.endsWith(".json.bak")) {
            filename = filename.substring(0, filename.length() - 4);
            if (std::find(files.begin(), files.end(), filename) != files.end()) continue;
            if (!storage->recoverFile(String(TRACKS_DIR) + "/" + filename)) continue;
        }
        if (!filename.endsWith(".json")) {
            continue;
        }
        
        String filepath = String(TRACKS_DIR) + "/" + filename;
        String json;
        if (!storage->readFile(filepath, json)) {
            DEBUG("Failed to read %s\n", filepath.c_str());
            continue;
        }
        
        JsonDocument doc;
        DeserializationError error = deserializeJson(doc, json);
        if (error) {
            DEBUG("Failed to parse %s: %s\n", filepath.c_str(), error.c_str());
            continue;
        }
        
        Track track;
        track.trackId = doc["trackId"];
        track.name = doc["name"] | "";
        track.tags = doc["tags"] | "";
        track.distance = doc["distance"] | 0.0f;
        track.notes = doc["notes"] | "";
        track.imagePath = doc["imagePath"] | "";
        
        tracks.push_back(track);
    }
    
    // Sort by trackId (newest first)
    std::sort(tracks.begin(), tracks.end(), 
        [](const Track& a, const Track& b) { return a.trackId > b.trackId; });
    
    // Keep only MAX_TRACKS
    if (tracks.size() > MAX_TRACKS) {
        tracks.resize(MAX_TRACKS);
    }
    
    DEBUG("Loaded %d tracks from individual files\n", tracks.size());
    return true;
}

bool TrackManager::deleteTrack(uint32_t trackId) {
    TrackLock lock;
    if (!storage) return false;
    String filepath = generateFilename(trackId);
    
    // Delete track image if it exists
    deleteTrackImage(trackId);
    
    bool fileDeleted = storage->deleteFile(filepath);
    
    // Remove from in-memory list
    auto it = std::remove_if(tracks.begin(), tracks.end(),
        [trackId](const Track& t) { return t.trackId == trackId; });
    
    if (it != tracks.end()) {
        tracks.erase(it, tracks.end());
        return fileDeleted;
    }
    
    return false;
}

bool TrackManager::updateTrack(uint32_t trackId, const Track& updatedTrack) {
    TrackLock lock;
    if (!storage) return false;
    for (auto& track : tracks) {
        if (track.trackId != trackId) continue;
        // imagePath is left alone here, use saveTrackImage for that
        Track next = track;
        next.name = updatedTrack.name;
        next.tags = updatedTrack.tags;
        next.distance = updatedTrack.distance;
        next.notes = updatedTrack.notes;
        // The list only changes once the file has, so both agree on a failure.
        if (!writeTrackFile(next)) return false;
        track = next;
        return true;
    }
    return false;
}

bool TrackManager::clearAll() {
    TrackLock lock;
    if (!storage) return false;
    // Delete all track files
    std::vector<String> files;
    if (storage->listDir(TRACKS_DIR, files)) {
        for (const String& filename : files) {
            // Leftovers too: a backup would bring its track back.
            if (filename.endsWith(".json") || filename.endsWith(".json.bak") || filename.endsWith(".json.tmp")) {
                String filepath = String(TRACKS_DIR) + "/" + filename;
                storage->deleteFile(filepath);
            }
        }
    }
    
    // Delete all track images
    std::vector<String> imageFiles;
    if (storage->listDir(TRACK_IMAGES_DIR, imageFiles)) {
        for (const String& filename : imageFiles) {
            String filepath = String(TRACK_IMAGES_DIR) + "/" + filename;
            storage->deleteFile(filepath);
        }
    }
    
    tracks.clear();
    return true;
}

String TrackManager::toJsonString() {
    TrackLock lock;
    JsonDocument doc;
    JsonArray tracksArray = doc["tracks"].to<JsonArray>();
    
    for (const auto& track : tracks) {
        JsonObject trackObj = tracksArray.add<JsonObject>();
        trackObj["trackId"] = track.trackId;
        trackObj["name"] = track.name;
        trackObj["tags"] = track.tags;
        trackObj["distance"] = track.distance;
        trackObj["notes"] = track.notes;
        trackObj["imagePath"] = track.imagePath;
    }
    
    String output;
    serializeJson(doc, output);
    return output;
}

bool TrackManager::getTrack(uint32_t trackId, Track& out) const {
    TrackLock lock;
    for (const auto& track : tracks) {
        if (track.trackId == trackId) {
            out = track;
            return true;
        }
    }
    return false;
}

size_t TrackManager::getTrackCount() const {
    TrackLock lock;
    return tracks.size();
}

bool TrackManager::saveTrackImage(uint32_t trackId, const uint8_t* imageData, size_t imageSize) {
    if (!storage || imageSize == 0) {
        return false;
    }
    
    // Limit image size to 500KB
    if (imageSize > 512000) {
        DEBUG("Track image too large: %d bytes (max 500KB)\n", imageSize);
        return false;
    }
    
    String imagePath = String(TRACK_IMAGES_DIR) + "/" + String(trackId) + ".jpg";
    
    // Convert byte array to String for storage (not ideal but works with current storage API)
    String imageDataStr;
    imageDataStr.reserve(imageSize);
    for (size_t i = 0; i < imageSize; i++) {
        imageDataStr += (char)imageData[i];
    }
    
    bool success = storage->writeFile(imagePath, imageDataStr);
    if (success) {
        TrackLock lock;
        for (auto& track : tracks) {
            if (track.trackId != trackId) continue;
            track.imagePath = imagePath;
            return writeTrackFile(track);
        }
    }
    
    return success;
}

bool TrackManager::deleteTrackImage(uint32_t trackId) {
    String imagePath = String(TRACK_IMAGES_DIR) + "/" + String(trackId) + ".jpg";
    
    if (storage->exists(imagePath)) {
        return storage->deleteFile(imagePath);
    }
    
    return true;  // No image to delete is not an error
}

String TrackManager::getTrackImagePath(uint32_t trackId) {
    return String(TRACK_IMAGES_DIR) + "/" + String(trackId) + ".jpg";
}
