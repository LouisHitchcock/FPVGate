#ifndef STORAGE_H
#define STORAGE_H

#include <atomic>
#include <functional>
#include <Arduino.h>
#include <FS.h>
#include <freertos/FreeRTOS.h>
#include <freertos/semphr.h>
#include <vector>
#include "config.h"

#ifdef HAS_SD_CARD_SUPPORT
#include <SD.h>
#include <SPI.h>
#endif

#include <LittleFS.h>

// Web assets ship gzipped: scripts/gzip_assets.py stages data/ as <name>.gz and
// only that form is written to the filesystem image. ESPAsyncWebServer resolves
// the .gz fallback itself when serving, but a bare LittleFS.exists() on the
// uncompressed name does not, and would report a perfectly healthy filesystem
// as missing its UI. Use this anywhere a web asset's presence is checked.
inline bool webAssetExists(const String &path) {
    return LittleFS.exists(path) || LittleFS.exists(path + ".gz");
}

class Storage {
   public:
    Storage();
    bool init();
    bool initSDDeferred();  // Initialize SD card after boot
    // False without a card, and while a mounted card is not answering.
    bool isSDAvailable() const { return sdAvailable && !sdLost; }
    // Whether files are kept on the card, even if it is lost for now.
    bool usesSD() const { return sdAvailable; }
    // Notices a card that was pulled or worked loose, and mounts it again once
    // it is back. Blocks for up to a second or so while a card is missing, so
    // call it only while nothing is being timed. True when a card came back:
    // it may be a different one, so everything read from it is out of date.
    bool serviceSD(uint32_t nowMs);
    
    // File operations - automatically use SD if available, fall back to LittleFS
    bool writeFile(const String& path, const String& data);
    bool writeBinaryFile(const String& path, const uint8_t* data, size_t len);
    bool appendBinaryFile(const String& path, const uint8_t* data, size_t len);
    bool readFile(const String& path, String& data);
    bool readBinaryFile(const String& path, std::vector<uint8_t>& out);
    // fileSize, when given, receives the file's size from the same open.
    size_t readBinaryRange(const String& path, size_t offset, uint8_t* out, size_t len, size_t* fileSize = nullptr);
    // Overwrite len bytes at offset without rewriting the rest of the file.
    bool patchBinaryFile(const String& path, size_t offset, const uint8_t* data, size_t len);
    bool fileSize(const String& path, size_t& out);
    bool deleteFile(const String& path);
    bool renameFile(const String& fromPath, const String& toPath);
    // Keep the previous file as .bak until the replacement is in place.
    bool replaceFileSafely(const String& fromPath, const String& toPath);
    bool recoverFile(const String& path);
    bool exists(const String& path);
    bool mkdir(const String& path);
    // Names of the files in path, or of its subfolders when directories is set.
    bool listDir(const String& path, std::vector<String>& files, bool directories = false);
    // Removes an empty folder.
    bool removeDir(const String& path);
    // Calls fn(name) for each regular file in `path` without building a list
    // of every name (a large /races holds thousands). The SD lock is taken
    // per directory step, so fn may call other Storage methods. Return false
    // from fn to stop early. Returns false if the directory cannot be read.
    bool forEachFile(const String& path, const std::function<bool(const String&)>& fn);
    
    // Storage info
    uint64_t getTotalBytes();
    uint64_t getUsedBytes();
    uint64_t getFreeBytes();
    String getStorageType() const { return sdAvailable ? "SD" : "LittleFS"; }
    
    // Migration helpers
    bool migrateSoundsToSD();
    bool copyDirectory(const String& srcPath, const String& dstPath, bool deleteSource = false);

    // Keep-open streaming append helpers for high-rate captures (RaceRssiRecorder).
    bool streamAppendOpen(File& file, const String& path);
    bool streamAppendWrite(File& file, const uint8_t* data, size_t len, bool flushNow);
    bool streamAppendFlush(File& file);
    void streamAppendClose(File& file);

    // Universal recursive SD mutex (active on all boards, independent of LCD_UI).
    static bool lockSdGlobal(TickType_t timeout = pdMS_TO_TICKS(2000));
    static void unlockSdGlobal();
    struct SdGuard {
        bool locked;
        explicit SdGuard(TickType_t timeout = pdMS_TO_TICKS(2000)) : locked(lockSdGlobal(timeout)) {}
        ~SdGuard() { if (locked) unlockSdGlobal(); }
        SdGuard(const SdGuard&) = delete;
        SdGuard& operator=(const SdGuard&) = delete;
    };

    // Unmount SD cleanly before deep sleep / power-off (flush FAT). Safe to call if SD not mounted.
    void shutdownForPowerOff();
    
   private:
    // Whether files live on the card. It stays set while the card is lost, so
    // writes fail and are reported instead of landing in the internal flash,
    // where they would vanish from view once the card is back.
    bool sdAvailable;
    std::atomic<bool> sdLost{false};
    uint32_t sdCheckedMs = 0;
    uint64_t cachedUsedBytes = 0;
    bool usedBytesValid = false;
    bool usedBytesDirty = false;
    uint32_t lastUsedRefreshMs = 0;
    void markUsedBytesDirty();
    
#ifdef HAS_SD_CARD_SUPPORT
    bool initSD();
    bool probeSD();
    bool remountSD();
    SPIClass* spi;
#endif
};

#endif
