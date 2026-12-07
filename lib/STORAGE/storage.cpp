#include "storage.h"
#include "debug.h"
#include "config.h"
#include <FS.h>
#include "../LCD_UI/spi_mutex.h"
#ifdef ESP32
#include <esp_partition.h>
#endif

Storage::Storage() : sdAvailable(false), userdataAvailable(false) {
#ifdef HAS_SD_CARD_SUPPORT
    spi = nullptr;
#endif
}

fs::FS& Storage::internalFs() {
#ifdef ESP32
    if (userdataAvailable) {
        return userdataFs;
    }
#endif
    return LittleFS;
}

bool Storage::init() {
    DEBUG("Initializing storage...\n");
    
    // SD card init deferred to after boot to prevent watchdog timeout
    sdAvailable = false;
    userdataAvailable = false;

#ifdef ESP32
    // Mount dedicated persistent userdata LittleFS partition if present on the
    // partition table. Surviving firmware and Web UI OTAs requires keeping user
    // data (races, traces, tracks, events) off the spiffs web-asset partition.
    const esp_partition_t* ud = esp_partition_find_first(
        ESP_PARTITION_TYPE_DATA, ESP_PARTITION_SUBTYPE_ANY, "userdata");
    if (ud) {
        if (userdataFs.begin(false, "/userdata", 10, "userdata")) {
            userdataAvailable = true;
        } else {
            DEBUG("Storage: userdata mount failed, formatting dedicated partition (%u KB)...\n",
                  (unsigned)(ud->size / 1024));
            userdataAvailable = userdataFs.begin(true, "/userdata", 10, "userdata");
        }
        if (userdataAvailable) {
            DEBUG("Storage: Mounted dedicated userdata partition (%u KB total, %u KB used)\n",
                  (unsigned)(userdataFs.totalBytes() / 1024),
                  (unsigned)(userdataFs.usedBytes() / 1024));
        } else {
            DEBUG("Storage: Failed to mount userdata partition, falling back to LittleFS\n");
        }
    }

    if (!userdataAvailable) {
        // Legacy single-partition layout: mount LittleFS early so saved races
        // and tracks are readable before the web server starts.
        if (!LittleFS.begin(false)) {
            LittleFS.begin(true);
        }
        DEBUG("Storage: Using LittleFS (SD card will be initialized after boot)\n");
    }
#else
    DEBUG("Storage: Using LittleFS (SD card will be initialized after boot)\n");
#endif
    return true;
}

bool Storage::initSDDeferred() {
    DEBUG("Attempting deferred SD card initialization...\n");
    
#ifdef HAS_SD_CARD_SUPPORT
    if (sdAvailable) {
        DEBUG("SD card already initialized\n");
        return true;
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

#ifdef HAS_SD_CARD_SUPPORT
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
    // Take mutex before touching shared FSPI so we don't reconfigure the bus while the LCD is
    // mid-blit (which causes tearing/corruption during boot overlay).
    if (!spiMutexTake(pdMS_TO_TICKS(500))) {
        DEBUG("SPI mutex timeout - skipping SD init\n");
        return false;
    }
#endif
    
    // Create custom SPI bus for SD card
#if defined(WAVESHARE_ESP32S3_LCD2)
    // Waveshare board: SD card shares SPI pins with LCD (MOSI=38, SCK=39, MISO=40).
    // Reuse the existing FSPI SPIClass across retries: allocating a second SPIClass(FSPI)
    // and calling spi->begin() again triggers Arduino-ESP32 3.x periman's
    // spiDetachBus_SCK() -> spiStopBus(), which zeroes SPI2 clk_gate/user registers
    // and permanently freezes the shared ST7789 LCD display.
    if (!spi) {
        spi = new SPIClass(FSPI);
        DEBUG("SPI bus object created (FSPI - shared with LCD)\n");
        // Begin SPI bus with correct pin order: SCK, MISO, MOSI, SS
        spi->begin(PIN_SD_SCK, PIN_SD_MISO, PIN_SD_MOSI, PIN_SD_CS);
        DEBUG("SPI bus initialized\n");
    } else {
        DEBUG("Reusing existing FSPI bus object (shared with LCD)\n");
    }
#else
    spi = new SPIClass(HSPI);
    DEBUG("SPI bus object created (HSPI)\n");
    // Begin SPI bus with correct pin order: SCK, MISO, MOSI, SS
    spi->begin(PIN_SD_SCK, PIN_SD_MISO, PIN_SD_MOSI, PIN_SD_CS);
    DEBUG("SPI bus initialized\n");
#endif
    
    // Try to initialize SD card at 10MHz (safe for short wires)
    DEBUG("Attempting SD.begin() at 10MHz...\n");
#if !defined(WAVESHARE_ESP32S3_LCD2)
    spiMutexTake();
#endif
    bool sdOk = SD.begin(PIN_SD_CS, *spi, 10000000);
    spiMutexGive();
    if (!sdOk) {
        // Some cards/socket revisions need a slower first negotiation even
        // though normal transfers are reliable at 10 MHz.
        DEBUG("SD.begin() failed at 10MHz; retrying at 1MHz...\n");
        spiMutexTake();
        SD.end();
        sdOk = SD.begin(PIN_SD_CS, *spi, 1000000);
        spiMutexGive();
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
        spiMutexTake();
        SD.end();
        spiMutexGive();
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
    
    uint64_t usedBytes = SD.usedBytes() / (1024 * 1024);
    DEBUG("SD Card Used: %lluMB\n", usedBytes);
    
    return true;
}
#endif

void Storage::shutdownForPowerOff() {
#ifdef HAS_SD_CARD_SUPPORT
    if (!sdAvailable) {
        return;
    }
    if (!spiMutexTake(pdMS_TO_TICKS(3000))) {
        return;
    }
    SD.end();
    sdAvailable = false;
    spiMutexGive();
#endif
}

bool Storage::writeFile(const String& path, const String& data) {
    DEBUG("Storage: Writing to %s (%d bytes)\n", path.c_str(), data.length());
    
#ifdef HAS_SD_CARD_SUPPORT
    if (sdAvailable) {
        spiMutexTake();
        File file = SD.open(path, FILE_WRITE);
        if (!file) {
            DEBUG("[SPI] writeFile: Failed to open, releasing mutex\n");
            spiMutexGive();
            DEBUG("Failed to open file on SD: %s\n", path.c_str());
            return false;
        }
        size_t written = file.print(data);
        file.close();
        spiMutexGive();
        return written > 0;
    }
#endif
    
    // Fall back to internal flash (userdata partition if present, else LittleFS)
    File file = internalFs().open(path, "w");
    if (!file) {
        DEBUG("Failed to open file on %s: %s\n", getStorageType().c_str(), path.c_str());
        return false;
    }
    size_t written = file.print(data);
    file.close();
    return written > 0;
}

bool Storage::writeBinaryFile(const String& path, const uint8_t* data, size_t len) {
    if (!data && len > 0) {
        return false;
    }
#ifdef HAS_SD_CARD_SUPPORT
    if (sdAvailable) {
        if (!spiMutexTake(pdMS_TO_TICKS(200))) {
            return false;
        }
        File file = SD.open(path, FILE_WRITE);
        if (!file) {
            spiMutexGive();
            return false;
        }
        size_t written = (len == 0) ? 0 : file.write(data, len);
        file.close();
        spiMutexGive();
        return written == len;
    }
#endif
    File file = internalFs().open(path, "w");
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
        if (!spiMutexTake(pdMS_TO_TICKS(200))) {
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
            spiMutexGive();
            return false;
        }
        size_t written = file.write(data, len);
        file.close();
        spiMutexGive();
        return written == len;
    }
#endif
    File file = internalFs().open(path, "a");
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
        if (!spiMutexTake(pdMS_TO_TICKS(500))) {
            return false;
        }
        if (!SD.exists(path)) {
            spiMutexGive();
            return false;
        }
        File file = SD.open(path, FILE_READ);
        if (!file) {
            spiMutexGive();
            return false;
        }
        size_t sz = file.size();
        out.resize(sz);
        size_t got = (sz == 0) ? 0 : file.read(out.data(), sz);
        file.close();
        spiMutexGive();
        if (got != sz) {
            out.clear();
            return false;
        }
        return true;
    }
#endif
    fs::FS& fs = internalFs();
    if (!fs.exists(path)) {
        return false;
    }
    File file = fs.open(path, "r");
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

size_t Storage::readBinaryRange(const String& path, size_t offset, uint8_t* out, size_t len) {
#ifdef HAS_SD_CARD_SUPPORT
    if (sdAvailable) {
        if (!spiMutexTake(pdMS_TO_TICKS(500))) return 0;
        File file = SD.open(path, FILE_READ);
        size_t got = file && file.seek(offset) ? file.read(out, len) : 0;
        if (file) file.close();
        spiMutexGive();
        return got;
    }
#endif
    File file = internalFs().open(path, "r");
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
        if (!spiMutexTake(pdMS_TO_TICKS(500))) {
            return false;
        }
        // "r+" keeps the existing contents; FILE_WRITE ("w") would truncate.
        File file = SD.open(path, "r+");
        if (!file) {
            spiMutexGive();
            return false;
        }
        bool ok = file.seek(offset);
        size_t written = ok ? file.write(data, len) : 0;
        file.close();
        spiMutexGive();
        return ok && written == len;
    }
#endif
    File file = internalFs().open(path, "r+");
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
        if (!spiMutexTake(pdMS_TO_TICKS(500))) {
            return false;
        }
        File file = SD.open(path, FILE_READ);
        if (!file) {
            spiMutexGive();
            return false;
        }
        out = file.size();
        file.close();
        spiMutexGive();
        return true;
    }
#endif
    File file = internalFs().open(path, "r");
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
        if (!spiMutexTake(pdMS_TO_TICKS(500))) {
            return false;
        }
        if (SD.exists(toPath)) {
            SD.remove(toPath);
        }
        bool ok = SD.rename(fromPath, toPath);
        spiMutexGive();
        return ok;
    }
#endif
    fs::FS& fs = internalFs();
    if (fs.exists(toPath)) {
        fs.remove(toPath);
    }
    return fs.rename(fromPath, toPath);
}

bool Storage::recoverFile(const String& path) {
#ifdef ESP32
    fs::FS* fs = &internalFs();
#else
    fs::FS* fs = &LittleFS;
#endif
    bool locked = false;
#ifdef HAS_SD_CARD_SUPPORT
    if (sdAvailable) {
        if (!spiMutexTake(pdMS_TO_TICKS(500))) return false;
        locked = true;
        fs = &SD;
    }
#endif
    const String backup = path + ".bak";
    const bool ok = fs->exists(path) ? (!fs->exists(backup) || fs->remove(backup)) :
        (!fs->exists(backup) || fs->rename(backup, path));
    if (locked) spiMutexGive();
    return ok;
}

bool Storage::replaceFileSafely(const String& fromPath, const String& toPath) {
#ifdef ESP32
    fs::FS* fs = &internalFs();
#else
    fs::FS* fs = &LittleFS;
#endif
    bool locked = false;
#ifdef HAS_SD_CARD_SUPPORT
    if (sdAvailable) {
        if (!spiMutexTake(pdMS_TO_TICKS(500))) return false;
        locked = true;
        fs = &SD;
    }
#endif
    const String backup = toPath + ".bak";
    bool ok = true;
    if (!fs->exists(toPath) && fs->exists(backup)) ok = fs->rename(backup, toPath);
    if (ok && fs->exists(toPath)) {
        if (fs->exists(backup)) ok = fs->remove(backup);
        if (ok) ok = fs->rename(toPath, backup);
    }
    if (ok) ok = fs->rename(fromPath, toPath);
    if (!ok && !fs->exists(toPath) && fs->exists(backup)) fs->rename(backup, toPath);
    // Failure to remove an obsolete backup is harmless: the destination won.
    if (ok && fs->exists(backup)) fs->remove(backup);
    if (locked) spiMutexGive();
    return ok;
}

bool Storage::readFile(const String& path, String& data) {
#ifdef HAS_SD_CARD_SUPPORT
    if (sdAvailable) {
        spiMutexTake();
        if (!SD.exists(path)) {
            DEBUG("[SPI] readFile: File not found, releasing mutex\n");
            spiMutexGive();
            return false;
        }
        File file = SD.open(path, FILE_READ);
        if (!file) {
            DEBUG("[SPI] readFile: Failed to open, releasing mutex\n");
            spiMutexGive();
            DEBUG("Failed to open file on SD: %s\n", path.c_str());
            return false;
        }
        // Files are synchronous: EOF cannot become more data after a timeout.
        // Stream::readString otherwise spins for one second per loaded file.
        file.setTimeout(0);
        data = file.readString();
        file.close();
        spiMutexGive();
        return true;
    }
#endif
    
    // Fall back to internal flash (userdata partition if present, else LittleFS)
    fs::FS& fs = internalFs();
    if (!fs.exists(path)) {
        return false;
    }
    File file = fs.open(path, "r");
    if (!file) {
        DEBUG("Failed to open file on %s: %s\n", getStorageType().c_str(), path.c_str());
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
        spiMutexTake();
        bool ok = SD.remove(path);
        spiMutexGive();
        return ok;
    }
#endif
    return internalFs().remove(path);
}

bool Storage::exists(const String& path) {
#ifdef HAS_SD_CARD_SUPPORT
    if (sdAvailable) {
        spiMutexTake();
        bool ok = SD.exists(path);
        spiMutexGive();
        return ok;
    }
#endif
    return internalFs().exists(path);
}

bool Storage::mkdir(const String& path) {
#ifdef HAS_SD_CARD_SUPPORT
    if (sdAvailable) {
        spiMutexTake();
        bool ok = SD.mkdir(path);
        spiMutexGive();
        return ok;
    }
#endif
    return internalFs().mkdir(path);
}

bool Storage::listDir(const String& path, std::vector<String>& files) {
    files.clear();
    
#ifdef HAS_SD_CARD_SUPPORT
    if (sdAvailable) {
        spiMutexTake();
        File root = SD.open(path);
        if (!root || !root.isDirectory()) {
            spiMutexGive();
            return false;
        }
        
        // openNextFile() also opens the entry. If an unreadable entry comes
        // first, its false File stops the whole listing and hides later races.
        // Enumerate names instead; callers can handle individual read failures.
        for (;;) {
            bool isDirectory = false;
            String name = root.getNextFileName(&isDirectory);
            if (!name.length()) break;
            if (!isDirectory) files.push_back(name.substring(name.lastIndexOf('/') + 1));
        }
        spiMutexGive();
        return true;
    }
#endif
    
    // Internal LittleFS (userdata partition when present, else primary LittleFS)
#ifdef ESP32
    File root = internalFs().open(path);
#else
    File root = LittleFS.open(path);
#endif
    if (!root || !root.isDirectory()) {
        return false;
    }
    
    for (;;) {
        bool isDirectory = false;
        String name = root.getNextFileName(&isDirectory);
        if (!name.length()) break;
        if (!isDirectory) files.push_back(name.substring(name.lastIndexOf('/') + 1));
    }
    return true;
}

uint64_t Storage::getTotalBytes() {
#ifdef HAS_SD_CARD_SUPPORT
    if (sdAvailable) {
        spiMutexTake();
        uint64_t size = SD.cardSize();
        spiMutexGive();
        return size;
    }
#endif
#ifdef ESP32
    if (userdataAvailable) {
        return userdataFs.totalBytes();
    }
#endif
    return LittleFS.totalBytes();
}

uint64_t Storage::getUsedBytes() {
#ifdef HAS_SD_CARD_SUPPORT
    if (sdAvailable) {
        spiMutexTake();
        uint64_t used = SD.usedBytes();
        spiMutexGive();
        return used;
    }
#endif
#ifdef ESP32
    if (userdataAvailable) {
        return userdataFs.usedBytes();
    }
#endif
    return LittleFS.usedBytes();
}

uint64_t Storage::getFreeBytes() {
    uint64_t total = getTotalBytes();
    uint64_t used = getUsedBytes();
    return total > used ? (total - used) : 0;
}

bool Storage::migrateSoundsToSD() {
#ifdef HAS_SD_CARD_SUPPORT
    if (!sdAvailable) {
        DEBUG("SD card not available, cannot migrate sounds\n");
        return false;
    }
    
    // Check if sounds already exist on SD
    spiMutexTake();
    bool soundsExist = SD.exists("/sounds");
    spiMutexGive();
    
    if (soundsExist) {
        DEBUG("Sounds directory already exists on SD card\n");
        return true;
    }
    
    // Check if sounds exist in LittleFS
    if (!LittleFS.exists("/sounds")) {
        DEBUG("No sounds directory in LittleFS to migrate\n");
        return false;
    }
    
    DEBUG("\n=== Migrating sounds to SD card ===\n");
    
    // Create sounds directory on SD
    spiMutexTake();
    bool mkdirOk = SD.mkdir("/sounds");
    spiMutexGive();
    
    if (!mkdirOk) {
        DEBUG("Failed to create /sounds directory on SD\n");
        return false;
    }
    
    // Copy all files from LittleFS /sounds to SD /sounds
    bool success = copyDirectory("/sounds", "/sounds", false);
    
    if (success) {
        DEBUG("✅ Migration complete!\n");
        DEBUG("You can now delete /sounds from LittleFS to free space\n");
    } else {
        DEBUG("❌ Migration failed\n");
    }
    
    return success;
#else
    return false;
#endif
}

bool Storage::copyDirectory(const String& srcPath, const String& dstPath, bool deleteSource) {
    DEBUG("Copying %s to SD card...\n", srcPath.c_str());
    
    File srcDir = LittleFS.open(srcPath);
    if (!srcDir || !srcDir.isDirectory()) {
        DEBUG("Failed to open source directory: %s\n", srcPath.c_str());
        return false;
    }
    
    int fileCount = 0;
    int errorCount = 0;
    uint32_t totalBytes = 0;
    
    File file = srcDir.openNextFile();
    while (file) {
        if (!file.isDirectory()) {
            String fileName = String(file.name());
            String dstFilePath = dstPath + "/" + fileName.substring(fileName.lastIndexOf('/') + 1);
            
            DEBUG("  Copying: %s -> %s", fileName.c_str(), dstFilePath.c_str());
            
            // Open destination file on SD
#ifdef HAS_SD_CARD_SUPPORT
            spiMutexTake();
            File dstFile = SD.open(dstFilePath, FILE_WRITE);
            if (!dstFile) {
                spiMutexGive();
                DEBUG(" [FAIL - can't open dest]\n");
                errorCount++;
                file = srcDir.openNextFile();
                continue;
            }
            
            // Copy data in chunks
            uint8_t buffer[512];
            size_t fileSize = file.size();
            size_t bytesRead;
            
            while ((bytesRead = file.read(buffer, sizeof(buffer))) > 0) {
                dstFile.write(buffer, bytesRead);
            }
            
            dstFile.close();
            spiMutexGive();
            
            totalBytes += fileSize;
            fileCount++;
            
            DEBUG(" [OK - %d bytes]\n", fileSize);
            
            // Delete source file if requested
            if (deleteSource) {
                LittleFS.remove(fileName);
                DEBUG("  Deleted source file\n");
            }
#endif
        }
        file = srcDir.openNextFile();
    }
    
    srcDir.close();
    
    DEBUG("\nCopied %d files (%d KB) with %d errors\n", 
          fileCount, totalBytes / 1024, errorCount);
    
    return errorCount == 0;
}
