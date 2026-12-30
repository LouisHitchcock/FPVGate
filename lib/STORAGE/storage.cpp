#include <sys/stat.h>
#include <dirent.h>
#include <errno.h>
#include <stdio.h>
#include <unistd.h>
#include <memory>
#include <new>
#include "storage.h"
#include "debug.h"
#include "config.h"
#include <FS.h>
#include "../LCD_UI/spi_mutex.h"

static SemaphoreHandle_t g_sdMutex = nullptr;
static portMUX_TYPE g_sdMutexInitMux = portMUX_INITIALIZER_UNLOCKED;

static void ensureSdMutex() {
    if (g_sdMutex) return;
    SemaphoreHandle_t created = xSemaphoreCreateRecursiveMutex();
    portENTER_CRITICAL(&g_sdMutexInitMux);
    if (!g_sdMutex) { g_sdMutex = created; created = nullptr; }
    portEXIT_CRITICAL(&g_sdMutexInitMux);
    if (created) vSemaphoreDelete(created);
}

// Arduino's FS::exists/open/remove/rename each stat a path and then act on
// it, and FatFs resolves every path by scanning its directory. With hundreds
// of race files in /races each lookup costs tens of milliseconds, so the hot
// paths use one POSIX call per operation. Both filesystems are mounted at
// their Arduino defaults (SD.begin and LittleFS.begin without a base path).
static String vfsPath(fs::FS& fs, const String& path) {
#ifdef HAS_SD_CARD_SUPPORT
    if (&fs == &SD) return String("/sd") + path;
#endif
    return String("/littlefs") + path;
}

static bool fastExists(fs::FS& fs, const String& path) {
    struct stat st;
    return ::stat(vfsPath(fs, path).c_str(), &st) == 0;
}

static bool fastRemove(fs::FS& fs, const String& path) {
    return ::unlink(vfsPath(fs, path).c_str()) == 0;
}

static bool fastRename(fs::FS& fs, const String& from, const String& to) {
    return ::rename(vfsPath(fs, from).c_str(), vfsPath(fs, to).c_str()) == 0;
}

bool Storage::lockSdGlobal(TickType_t timeout) {
    ensureSdMutex();
    if (g_sdMutex && xSemaphoreTakeRecursive(g_sdMutex, timeout) != pdTRUE) return false;
    if (!spiMutexTake(timeout)) {
        if (g_sdMutex) xSemaphoreGiveRecursive(g_sdMutex);
        return false;
    }
    return true;
}

void Storage::unlockSdGlobal() {
    spiMutexGive();
    if (g_sdMutex) xSemaphoreGiveRecursive(g_sdMutex);
}

void Storage::markUsedBytesDirty() { usedBytesDirty = true; }

Storage::Storage() : sdAvailable(false) {
#ifdef HAS_SD_CARD_SUPPORT
    spi = nullptr;
#endif
}

bool Storage::init() {
    DEBUG("Initializing storage...\n");
    ensureSdMutex();
    sdAvailable = false;
    DEBUG("Storage: Using LittleFS (SD card will be initialized after boot)\n");
    return true;
}

bool Storage::initSDDeferred() {
    DEBUG("Attempting deferred SD card initialization...\n");
    
#ifdef HAS_SD_CARD_SUPPORT
    if (sdAvailable) {
        if (!sdLost && probeSD()) {
            DEBUG("SD card already initialized\n");
            return true;
        }
        sdLost = true;
        return remountSD();
    }
    
    uint32_t startTime = millis();
    bool success = initSD();
    uint32_t duration = millis() - startTime;
    
    if (success) {
        sdAvailable = true;
        DEBUG("SD card initialized successfully (took %dms)\n", duration);
        return true;
    } else {
        DEBUG("SD card init failed after %dms\n", duration);
        return false;
    }
#else
    DEBUG("SD card not supported on this platform\n");
    return false;
#endif
}

bool Storage::serviceSD(uint32_t nowMs) {
#ifdef HAS_SD_CARD_SUPPORT
    constexpr uint32_t CHECK_MS = 5000, REMOUNT_MS = 15000;
    if (!sdAvailable || nowMs - sdCheckedMs < (sdLost ? REMOUNT_MS : CHECK_MS)) return false;
    sdCheckedMs = nowMs;
    if (sdLost) return remountSD();
    if (probeSD()) return false;
    DEBUG("SD card stopped responding\n");
    sdLost = true;
#endif
    return false;
}

#ifdef HAS_SD_CARD_SUPPORT
// Reads one sector straight from the card: file calls can be answered from
// memory and SD.cardType() keeps saying what was mounted. True when another
// task is using the card, which is no evidence that it is missing.
bool Storage::probeSD() {
    std::unique_ptr<uint8_t[]> sector(new (std::nothrow) uint8_t[512]);
    if (!sector || !lockSdGlobal(0)) return true;
    bool ok = false;
    if (SD.cardType() != CARD_NONE) {
        for (int attempt = 0; attempt < 2 && !ok; ++attempt) ok = SD.readRAW(sector.get(), 0);
    }
    unlockSdGlobal();
    return ok;
}

// A card that lost power needs its start-up sequence again, even if it is the
// same one. Files still open on the old mount fail cleanly from here on.
bool Storage::remountSD() {
    if (!spi || !lockSdGlobal(pdMS_TO_TICKS(2000))) return false;
    SD.end();
    bool ok = SD.begin(PIN_SD_CS, *spi, 10000000u);
    if (!ok) ok = SD.begin(PIN_SD_CS, *spi, 4000000u);
    if (ok && SD.cardType() == CARD_NONE) {
        SD.end();
        ok = false;
    }
    if (ok) {
        usedBytesValid = false;
        sdLost = false;
        DEBUG("SD card mounted again\n");
    }
    unlockSdGlobal();
    return ok;
}

bool Storage::initSD() {
    DEBUG("\n=== SD Card Initialization ===\n");
    DEBUG("Pin Configuration:\n");
    DEBUG("  CS   = GPIO %d\n", PIN_SD_CS);
    DEBUG("  SCK  = GPIO %d\n", PIN_SD_SCK);
    DEBUG("  MOSI = GPIO %d\n", PIN_SD_MOSI);
    DEBUG("  MISO = GPIO %d\n", PIN_SD_MISO);
    
    // Initialize CS pin
    pinMode(PIN_SD_CS, OUTPUT);
    digitalWrite(PIN_SD_CS, HIGH);
    
#if defined(WAVESHARE_ESP32S3_LCD2)
    if (!lockSdGlobal(pdMS_TO_TICKS(500))) {
        DEBUG("SPI mutex timeout - skipping SD init\n");
        return false;
    }
#endif
    
    // Create custom SPI bus for SD card
#if defined(WAVESHARE_ESP32S3_LCD2)
    // Waveshare board: SD card shares SPI pins with LCD (MOSI=38, SCK=39, MISO=40)
    // Must use FSPI (same peripheral as LCD) with proper CS management.
    // Create and start that bus once and reuse it on SD retries: a second
    // SPIClass(FSPI) begin() re-registers the APB callback ("duplicate func")
    // and SD.begin() then hangs holding spiMutex, freezing the LCD blit until
    // reboot. Retries only need to retry SD.begin() on the existing bus.
    if (!spi) {
        spi = new SPIClass(FSPI);
        DEBUG("SPI bus object created (FSPI - shared with LCD)\n");
        // Begin SPI bus with correct pin order: SCK, MISO, MOSI, SS
        spi->begin(PIN_SD_SCK, PIN_SD_MISO, PIN_SD_MOSI, PIN_SD_CS);
        DEBUG("SPI bus initialized\n");
    }
#else
    spi = new SPIClass(HSPI);
    DEBUG("SPI bus object created (HSPI)\n");
    // Begin SPI bus with correct pin order: SCK, MISO, MOSI, SS
    spi->begin(PIN_SD_SCK, PIN_SD_MISO, PIN_SD_MOSI, PIN_SD_CS);
    DEBUG("SPI bus initialized\n");
#endif
    
    static const uint32_t kSdSpeeds[] = {10000000u, 4000000u, 1000000u};
    bool sdOk = false;
    for (size_t si = 0; si < sizeof(kSdSpeeds) / sizeof(kSdSpeeds[0]); ++si) {
        DEBUG("Attempting SD.begin() at %uMHz...\n", (unsigned)(kSdSpeeds[si] / 1000000u));
        if (si > 0) SD.end();
#if !defined(WAVESHARE_ESP32S3_LCD2)
        if (!lockSdGlobal(pdMS_TO_TICKS(2000))) break;
#else
        if (si > 0 && !lockSdGlobal(pdMS_TO_TICKS(2000))) break;
#endif
        sdOk = SD.begin(PIN_SD_CS, *spi, kSdSpeeds[si]);
        unlockSdGlobal();
        if (sdOk) break;
    }
    if (!sdOk) {
        DEBUG("ERROR: SD.begin() failed!\n");
        DEBUG("Possible causes:\n");
        DEBUG("  1. Card not inserted\n");
        DEBUG("  2. Card not FAT32 formatted\n");
        DEBUG("  3. Loose wiring\n");
        DEBUG("  4. Incompatible card\n");
        DEBUG("  5. Insufficient power\n");
#if defined(WAVESHARE_ESP32S3_LCD2)
        // Do NOT tear down FSPI: LCD shares the same bus. spi->end() leaves the peripheral
        // unusable and gfx->begin() does not fully re-init it. Leave bus begun so LCD keeps working.
        (void)0;
#else
        spi->end();
        delete spi;
        spi = nullptr;
#endif
        return false;
    }
    
    uint8_t cardType = SD.cardType();
    if (cardType == CARD_NONE) {
        DEBUG("No SD card attached\n");
        SD.end();
#if defined(WAVESHARE_ESP32S3_LCD2)
        // Do NOT tear down FSPI (shared with LCD) - see comment above.
        (void)0;
#else
        spi->end();
        delete spi;
        spi = nullptr;
#endif
        return false;
    }
    
    DEBUG("✅ SD card mounted successfully\n");
    DEBUG("SD Card Type: ");
    if (cardType == CARD_MMC) {
        DEBUG("MMC\n");
    } else if (cardType == CARD_SD) {
        DEBUG("SDSC\n");
    } else if (cardType == CARD_SDHC) {
        DEBUG("SDHC/SDXC\n");
    } else {
        DEBUG("UNKNOWN\n");
    }
    
    uint64_t cardSize = SD.cardSize() / (1024 * 1024);
    DEBUG("SD Card Size: %lluMB\n", cardSize);
    
    cachedUsedBytes = SD.usedBytes();
    usedBytesValid = true;
    usedBytesDirty = false;
    lastUsedRefreshMs = millis();
    uint64_t usedBytes = cachedUsedBytes / (1024 * 1024);
    DEBUG("SD Card Used: %lluMB\n", usedBytes);
    
    return true;
}
#endif

void Storage::shutdownForPowerOff() {
#ifdef HAS_SD_CARD_SUPPORT
    if (!sdAvailable) {
        return;
    }
    if (!lockSdGlobal(pdMS_TO_TICKS(3000))) return;
    SD.end();
    sdAvailable = false;
    sdLost = false;
    usedBytesValid = false;
    unlockSdGlobal();
#endif
}

bool Storage::writeFile(const String& path, const String& data) {
    DEBUG("Storage: Writing to %s (%d bytes)\n", path.c_str(), data.length());
    
#ifdef HAS_SD_CARD_SUPPORT
    if (sdAvailable) {
        if (!lockSdGlobal(pdMS_TO_TICKS(2000))) return false;
        File file = SD.open(path, FILE_WRITE);
        if (!file) {
            unlockSdGlobal();
            DEBUG("Failed to open file on SD: %s\n", path.c_str());
            return false;
        }
        size_t written = file.print(data);
        file.close();
        markUsedBytesDirty();
        unlockSdGlobal();
        return written == data.length();
    }
#endif
    
    File file = LittleFS.open(path, "w");
    if (!file) {
        DEBUG("Failed to open file on LittleFS: %s\n", path.c_str());
        return false;
    }
    size_t written = file.print(data);
    file.close();
    return written == data.length();
}

bool Storage::writeBinaryFile(const String& path, const uint8_t* data, size_t len) {
    if (!data && len > 0) {
        return false;
    }
#ifdef HAS_SD_CARD_SUPPORT
    if (sdAvailable) {
        if (!lockSdGlobal(pdMS_TO_TICKS(500))) {
            return false;
        }
        FILE* file = fopen(vfsPath(SD, path).c_str(), "wb");
        if (!file) {
            unlockSdGlobal();
            return false;
        }
        size_t written = (len == 0) ? 0 : fwrite(data, 1, len, file);
        // fclose flushes the buffered tail; a failure there is a short write.
        const bool closed = fclose(file) == 0;
        markUsedBytesDirty();
        unlockSdGlobal();
        return written == len && closed;
    }
#endif
    File file = LittleFS.open(path, "w");
    if (!file) {
        return false;
    }
    size_t written = (len == 0) ? 0 : file.write(data, len);
    file.close();
    return written == len;
}

bool Storage::appendBinaryFile(const String& path, const uint8_t* data, size_t len) {
    if (!data || len == 0) {
        return true;
    }
#ifdef HAS_SD_CARD_SUPPORT
    if (sdAvailable) {
        if (!lockSdGlobal(pdMS_TO_TICKS(500))) {
            return false;
        }
        File file = SD.open(path, FILE_APPEND);
        if (!file) {
            // Some SD stacks need create-then-append if file missing
            file = SD.open(path, FILE_WRITE);
            if (file) {
                file.close();
                file = SD.open(path, FILE_APPEND);
            }
        }
        if (!file) {
            unlockSdGlobal();
            return false;
        }
        size_t written = file.write(data, len);
        file.close();
        unlockSdGlobal();
        return written == len;
    }
#endif
    File file = LittleFS.open(path, "a");
    if (!file) {
        return false;
    }
    size_t written = file.write(data, len);
    file.close();
    return written == len;
}

bool Storage::readBinaryFile(const String& path, std::vector<uint8_t>& out) {
    out.clear();
#ifdef HAS_SD_CARD_SUPPORT
    if (sdAvailable) {
        if (!lockSdGlobal(pdMS_TO_TICKS(500))) {
            return false;
        }
        if (!SD.exists(path)) {
            unlockSdGlobal();
            return false;
        }
        File file = SD.open(path, FILE_READ);
        if (!file) {
            unlockSdGlobal();
            return false;
        }
        size_t sz = file.size();
        out.resize(sz);
        size_t got = (sz == 0) ? 0 : file.read(out.data(), sz);
        file.close();
        unlockSdGlobal();
        if (got != sz) {
            out.clear();
            return false;
        }
        return true;
    }
#endif
    if (!LittleFS.exists(path)) {
        return false;
    }
    File file = LittleFS.open(path, "r");
    if (!file) {
        return false;
    }
    size_t sz = file.size();
    out.resize(sz);
    size_t got = (sz == 0) ? 0 : file.read(out.data(), sz);
    file.close();
    if (got != sz) {
        out.clear();
        return false;
    }
    return true;
}

size_t Storage::readBinaryRange(const String& path, size_t offset, uint8_t* out, size_t len, size_t* fileSize) {
    if (fileSize) *fileSize = 0;
#ifdef HAS_SD_CARD_SUPPORT
    if (sdAvailable) {
        if (!lockSdGlobal(pdMS_TO_TICKS(500))) return 0;
        File file = SD.open(path, FILE_READ);
        if (file && fileSize) *fileSize = file.size();
        size_t got = file && file.seek(offset) ? file.read(out, len) : 0;
        if (file) file.close();
        unlockSdGlobal();
        return got;
    }
#endif
    File file = LittleFS.open(path, "r");
    if (file && fileSize) *fileSize = file.size();
    size_t got = file && file.seek(offset) ? file.read(out, len) : 0;
    if (file) file.close();
    return got;
}

bool Storage::patchBinaryFile(const String& path, size_t offset, const uint8_t* data, size_t len) {
    if (!data || len == 0) {
        return true;
    }
#ifdef HAS_SD_CARD_SUPPORT
    if (sdAvailable) {
        if (!lockSdGlobal(pdMS_TO_TICKS(500))) {
            return false;
        }
        // "r+" keeps the existing contents; FILE_WRITE ("w") would truncate.
        File file = SD.open(path, "r+");
        if (!file) {
            unlockSdGlobal();
            return false;
        }
        bool ok = file.seek(offset);
        size_t written = ok ? file.write(data, len) : 0;
        file.close();
        unlockSdGlobal();
        return ok && written == len;
    }
#endif
    File file = LittleFS.open(path, "r+");
    if (!file) {
        return false;
    }
    bool ok = file.seek(offset);
    size_t written = ok ? file.write(data, len) : 0;
    file.close();
    return ok && written == len;
}

bool Storage::fileSize(const String& path, size_t& out) {
    out = 0;
#ifdef HAS_SD_CARD_SUPPORT
    if (sdAvailable) {
        if (!lockSdGlobal(pdMS_TO_TICKS(500))) {
            return false;
        }
        struct stat st;
        const bool ok = ::stat(vfsPath(SD, path).c_str(), &st) == 0 && S_ISREG(st.st_mode);
        if (ok) out = (size_t)st.st_size;
        unlockSdGlobal();
        return ok;
    }
#endif
    File file = LittleFS.open(path, "r");
    if (!file) {
        return false;
    }
    out = file.size();
    file.close();
    return true;
}

bool Storage::renameFile(const String& fromPath, const String& toPath) {
#ifdef HAS_SD_CARD_SUPPORT
    if (sdAvailable) {
        if (!lockSdGlobal(pdMS_TO_TICKS(500))) {
            return false;
        }
        if (SD.exists(toPath)) {
            SD.remove(toPath);
        }
        bool ok = SD.rename(fromPath, toPath);
        if (ok) markUsedBytesDirty();
        unlockSdGlobal();
        return ok;
    }
#endif
    if (LittleFS.exists(toPath)) {
        LittleFS.remove(toPath);
    }
    return LittleFS.rename(fromPath, toPath);
}

bool Storage::recoverFile(const String& path) {
    const String backup = path + ".bak";
    if (!path.length() || backup.length() != path.length() + 4) return false;
    fs::FS* fs = &LittleFS;
    bool locked = false;
#ifdef HAS_SD_CARD_SUPPORT
    if (sdAvailable) {
        if (!lockSdGlobal(pdMS_TO_TICKS(500))) return false;
        locked = true;
        fs = &SD;
    }
#endif
    const bool ok = fastExists(*fs, path) ? (!fastExists(*fs, backup) || fastRemove(*fs, backup)) :
        (!fastExists(*fs, backup) || fastRename(*fs, backup, path));
    if (locked) unlockSdGlobal();
    return ok;
}

bool Storage::replaceFileSafely(const String& fromPath, const String& toPath) {
    const String backup = toPath + ".bak";
    if (!fromPath.length() || !toPath.length() || backup.length() != toPath.length() + 4) return false;
    fs::FS* fs = &LittleFS;
    bool locked = false;
#ifdef HAS_SD_CARD_SUPPORT
    if (sdAvailable) {
        if (!lockSdGlobal(pdMS_TO_TICKS(500))) return false;
        locked = true;
        fs = &SD;
    }
#endif
    // Same steps as before, tracking what exists instead of re-checking:
    // restore an interrupted backup, move the target aside, install, clean up.
    bool ok = true;
    bool target = fastExists(*fs, toPath);
    bool hasBackup = fastExists(*fs, backup);
    if (!target && hasBackup) {
        ok = fastRename(*fs, backup, toPath);
        if (ok) { target = true; hasBackup = false; }
    }
    if (ok && target) {
        if (hasBackup) ok = fastRemove(*fs, backup);
        if (ok) ok = fastRename(*fs, toPath, backup);
        if (ok) hasBackup = true;
    }
    if (ok) ok = fastRename(*fs, fromPath, toPath);
    if (!ok && !fastExists(*fs, toPath) && fastExists(*fs, backup)) fastRename(*fs, backup, toPath);
    // Failure to remove an obsolete backup is harmless: the destination won.
    if (ok && hasBackup) fastRemove(*fs, backup);
    if (locked) unlockSdGlobal();
    return ok;
}

bool Storage::readFile(const String& path, String& data) {
#ifdef HAS_SD_CARD_SUPPORT
    if (sdAvailable) {
        if (!lockSdGlobal(pdMS_TO_TICKS(2000))) return false;
        // One path lookup: fopen fails for a missing file.
        FILE* file = fopen(vfsPath(SD, path).c_str(), "rb");
        if (!file) {
            unlockSdGlobal();
            return false;
        }
        data = String();
        struct stat st;
        if (fstat(fileno(file), &st) == 0 && st.st_size > 0) data.reserve((unsigned)st.st_size);
        char chunk[512];
        bool ok = true;
        size_t n;
        while ((n = fread(chunk, 1, sizeof(chunk), file)) > 0) {
            if (!data.concat(chunk, (unsigned)n)) { ok = false; break; }
        }
        if (ferror(file)) ok = false;
        fclose(file);
        unlockSdGlobal();
        if (!ok) data = String();
        return ok;
    }
#endif
    
    // Fall back to LittleFS
    if (!LittleFS.exists(path)) {
        return false;
    }
    File file = LittleFS.open(path, "r");
    if (!file) {
        DEBUG("Failed to open file on LittleFS: %s\n", path.c_str());
        return false;
    }
    file.setTimeout(0);
    data = file.readString();
    file.close();
    return true;
}

bool Storage::deleteFile(const String& path) {
#ifdef HAS_SD_CARD_SUPPORT
    if (sdAvailable) {
        if (!lockSdGlobal(pdMS_TO_TICKS(2000))) return false;
        bool ok = fastRemove(SD, path);
        if (ok) markUsedBytesDirty();
        unlockSdGlobal();
        return ok;
    }
#endif
    return LittleFS.remove(path);
}

bool Storage::exists(const String& path) {
#ifdef HAS_SD_CARD_SUPPORT
    if (sdAvailable) {
        if (!lockSdGlobal(pdMS_TO_TICKS(2000))) return false;
        bool ok = fastExists(SD, path);
        unlockSdGlobal();
        return ok;
    }
#endif
    return LittleFS.exists(path);
}

bool Storage::mkdir(const String& path) {
#ifdef HAS_SD_CARD_SUPPORT
    if (sdAvailable) {
        if (!lockSdGlobal(pdMS_TO_TICKS(2000))) return false;
        bool ok = SD.mkdir(path);
        unlockSdGlobal();
        return ok;
    }
#endif
    return LittleFS.mkdir(path);
}

bool Storage::forEachFile(const String& path, const std::function<bool(const String&)>& fn) {
#ifdef HAS_SD_CARD_SUPPORT
    const bool sd = sdAvailable;
    fs::FS& fs = sd ? static_cast<fs::FS&>(SD) : static_cast<fs::FS&>(LittleFS);
#else
    const bool sd = false;
    fs::FS& fs = LittleFS;
#endif
    if (sd && !lockSdGlobal()) return false;
    DIR* dir = opendir(vfsPath(fs, path).c_str());
    if (sd) unlockSdGlobal();
    if (!dir) return false;
    bool ok = true;
    for (;;) {
        if (sd && !lockSdGlobal()) { ok = false; break; }
#ifdef HAS_SD_CARD_SUPPORT
        if (sd && !sdAvailable) { unlockSdGlobal(); ok = false; break; }  // card removed
#endif
        errno = 0;
        struct dirent* entry = readdir(dir);
        String name;
        bool regular = false;
        if (entry) {
            name = entry->d_name;
            regular = entry->d_type != DT_DIR;
        } else if (errno) {
            ok = false;
        }
        if (sd) unlockSdGlobal();
        if (!entry) break;
        if (regular && name.length() && !fn(name)) break;
    }
    if (sd && lockSdGlobal()) { closedir(dir); unlockSdGlobal(); }
    else closedir(dir);
    return ok;
}

bool Storage::removeDir(const String& path) {
#ifdef HAS_SD_CARD_SUPPORT
    if (sdAvailable) {
        if (!lockSdGlobal(pdMS_TO_TICKS(2000))) return false;
        bool ok = SD.rmdir(path);
        if (ok) markUsedBytesDirty();
        unlockSdGlobal();
        return ok;
    }
#endif
    return LittleFS.rmdir(path);
}

bool Storage::listDir(const String& path, std::vector<String>& files, bool directories) {
    files.clear();
    
#ifdef HAS_SD_CARD_SUPPORT
    if (sdAvailable) {
        if (!lockSdGlobal()) return false;
        File root = SD.open(path);
        if (!root || !root.isDirectory()) {
            unlockSdGlobal();
            return false;
        }
        
        // openNextFile() also opens the entry. If an unreadable entry comes
        // first, its false File stops the whole listing and hides later races.
        // Enumerate names instead; callers can handle individual read failures.
        for (;;) {
            bool isDirectory = false;
            String name = root.getNextFileName(&isDirectory);
            if (!name.length()) break;
            if (isDirectory == directories) files.push_back(name.substring(name.lastIndexOf('/') + 1));
        }
        unlockSdGlobal();
        return true;
    }
#endif
    
    // LittleFS
    File root = LittleFS.open(path);
    if (!root || !root.isDirectory()) {
        return false;
    }
    
    for (;;) {
        bool isDirectory = false;
        String name = root.getNextFileName(&isDirectory);
        if (!name.length()) break;
        if (isDirectory == directories) files.push_back(name.substring(name.lastIndexOf('/') + 1));
    }
    return true;
}

uint64_t Storage::getTotalBytes() {
#ifdef HAS_SD_CARD_SUPPORT
    if (sdAvailable) {
        if (sdLost) return 0;
        if (!lockSdGlobal(pdMS_TO_TICKS(500))) return 0;
        uint64_t size = SD.cardSize();
        unlockSdGlobal();
        return size;
    }
#endif
    return LittleFS.totalBytes();
}

uint64_t Storage::getUsedBytes() {
#ifdef HAS_SD_CARD_SUPPORT
    if (sdAvailable) {
        if (sdLost) return 0;
        const uint32_t now = millis();
        const bool shouldRefresh = !usedBytesValid || (usedBytesDirty && (now - lastUsedRefreshMs) >= 15000u);
        if (shouldRefresh && lockSdGlobal(pdMS_TO_TICKS(50))) {
            cachedUsedBytes = SD.usedBytes();
            usedBytesValid = true;
            usedBytesDirty = false;
            lastUsedRefreshMs = now;
            unlockSdGlobal();
        }
        return cachedUsedBytes;
    }
#endif
    return LittleFS.usedBytes();
}

uint64_t Storage::getFreeBytes() {
    return getTotalBytes() - getUsedBytes();
}

// Written after every LittleFS sound is present on the card. Its absence
// means the migration never ran, or a previous attempt stopped part-way.
static const char* const SOUND_MIGRATION_MARKER = "/sounds/.migrated";

bool Storage::migrateSoundsToSD() {
#ifdef HAS_SD_CARD_SUPPORT
    if (!sdAvailable) {
        DEBUG("SD card not available, cannot migrate sounds\n");
        return false;
    }

    // A /sounds directory alone does not prove completion: firmware before
    // v1.9.1 created it first and could stop after a partial copy.
    if (!lockSdGlobal(pdMS_TO_TICKS(500))) return false;
    const bool migrated = SD.exists(SOUND_MIGRATION_MARKER);
    const bool soundsExist = migrated || SD.exists("/sounds");
    unlockSdGlobal();
    if (migrated) {
        DEBUG("Sounds already migrated to SD card\n");
        return true;
    }

    if (!LittleFS.exists("/sounds")) {
        DEBUG("No sounds directory in LittleFS to migrate\n");
        return false;
    }

    DEBUG("\n=== Migrating sounds to SD card ===\n");
    if (!soundsExist) {
        if (!lockSdGlobal(pdMS_TO_TICKS(500))) return false;
        const bool mkdirOk = SD.mkdir("/sounds");
        unlockSdGlobal();
        if (!mkdirOk) {
            DEBUG("Failed to create /sounds directory on SD\n");
            return false;
        }
    }

    // Copies only files missing from the card, so custom sounds survive and
    // an interrupted migration resumes on the next mount.
    if (!copyDirectory("/sounds", "/sounds", false)) {
        DEBUG("Sound migration incomplete; it will resume on the next SD mount\n");
        return false;
    }

    if (!lockSdGlobal(pdMS_TO_TICKS(500))) return false;
    File marker = SD.open(SOUND_MIGRATION_MARKER, FILE_WRITE);
    const bool marked = marker && marker.print("1") == 1;
    if (marker) marker.close();
    unlockSdGlobal();
    if (!marked) {
        DEBUG("Sounds copied, but the migration marker could not be written\n");
        return false;
    }
    markUsedBytesDirty();
    DEBUG("Migration complete\n");
    return true;
#else
    return false;
#endif
}

// Copies each regular file that is not already present at the destination.
// A file is written to "<name>.tmp", checked for a complete byte count, and
// then renamed, so the destination never holds a truncated sound.
bool Storage::copyDirectory(const String& srcPath, const String& dstPath, bool deleteSource) {
#ifdef HAS_SD_CARD_SUPPORT
    DEBUG("Copying %s to SD card...\n", srcPath.c_str());

    File srcDir = LittleFS.open(srcPath);
    if (!srcDir || !srcDir.isDirectory()) {
        DEBUG("Failed to open source directory: %s\n", srcPath.c_str());
        return false;
    }

    int copied = 0;
    int present = 0;
    int errorCount = 0;
    uint32_t totalBytes = 0;

    for (File file = srcDir.openNextFile(); file; file = srcDir.openNextFile()) {
        if (file.isDirectory()) continue;
        const String fileName = String(file.name());
        const String sourcePath = srcPath + "/" + fileName.substring(fileName.lastIndexOf('/') + 1);
        const String dstFilePath = dstPath + "/" + fileName.substring(fileName.lastIndexOf('/') + 1);
        const String staged = dstFilePath + ".tmp";
        const size_t fileSize = file.size();

        if (!lockSdGlobal(pdMS_TO_TICKS(2000))) {
            ++errorCount;
            break;
        }
        if (SD.exists(dstFilePath)) {
            unlockSdGlobal();
            ++present;
            continue;
        }
        if (SD.exists(staged)) SD.remove(staged);
        File dstFile = SD.open(staged, FILE_WRITE);
        bool ok = (bool)dstFile;
        size_t total = 0;
        uint8_t buffer[512];
        while (ok) {
            const size_t bytesRead = file.read(buffer, sizeof(buffer));
            if (bytesRead == 0) break;
            ok = dstFile.write(buffer, bytesRead) == bytesRead;
            total += bytesRead;
        }
        if (dstFile) {
            dstFile.flush();
            ok = ok && total == fileSize && dstFile.size() == fileSize;
            dstFile.close();
        }
        ok = ok && SD.rename(staged, dstFilePath);
        if (!ok) SD.remove(staged);
        markUsedBytesDirty();
        unlockSdGlobal();

        if (!ok) {
            DEBUG("  Copy failed: %s (%u of %u bytes)\n", fileName.c_str(),
                  (unsigned)total, (unsigned)fileSize);
            ++errorCount;
            continue;
        }
        totalBytes += fileSize;
        ++copied;
        DEBUG("  Copied: %s -> %s [%u bytes]\n", fileName.c_str(), dstFilePath.c_str(), (unsigned)fileSize);

        if (deleteSource) {
            file.close();
            LittleFS.remove(sourcePath);
        }
    }
    srcDir.close();

    DEBUG("\nCopied %d files (%u KB), %d already present, %d errors\n",
          copied, (unsigned)(totalBytes / 1024), present, errorCount);
    return errorCount == 0;
#else
    return false;
#endif
}

bool Storage::streamAppendOpen(File& file, const String& path) {
    if (file) return true;
#ifdef HAS_SD_CARD_SUPPORT
    if (sdAvailable) {
        if (!lockSdGlobal(pdMS_TO_TICKS(500))) return false;
        file = SD.open(path, FILE_APPEND);
        if (!file) {
            file = SD.open(path, FILE_WRITE);
            if (file) { file.close(); file = SD.open(path, FILE_APPEND); }
        }
        unlockSdGlobal();
        return (bool)file;
    }
#endif
    file = LittleFS.open(path, "a");
    return (bool)file;
}

bool Storage::streamAppendWrite(File& file, const uint8_t* data, size_t len, bool flushNow) {
    if (!file || (!data && len > 0)) return false;
    if (len == 0) return flushNow ? streamAppendFlush(file) : true;
#ifdef HAS_SD_CARD_SUPPORT
    if (sdAvailable) {
        if (!lockSdGlobal(pdMS_TO_TICKS(500))) return false;
        size_t written = file.write(data, len);
        if (flushNow && written == len) file.flush();
        markUsedBytesDirty();
        unlockSdGlobal();
        return written == len;
    }
#endif
    size_t written = file.write(data, len);
    if (flushNow && written == len) file.flush();
    return written == len;
}

bool Storage::streamAppendFlush(File& file) {
    if (!file) return true;
#ifdef HAS_SD_CARD_SUPPORT
    if (sdAvailable) {
        if (!lockSdGlobal(pdMS_TO_TICKS(500))) return false;
        file.flush();
        unlockSdGlobal();
        return true;
    }
#endif
    file.flush();
    return true;
}

void Storage::streamAppendClose(File& file) {
    if (!file) return;
#ifdef HAS_SD_CARD_SUPPORT
    if (sdAvailable) {
        if (lockSdGlobal(pdMS_TO_TICKS(1000))) {
            file.flush();
            file.close();
            unlockSdGlobal();
        } else {
            file.close();
        }
        return;
    }
#endif
    file.flush();
    file.close();
}
