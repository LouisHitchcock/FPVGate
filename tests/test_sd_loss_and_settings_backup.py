"""SD card loss and the settings backup, run from the real firmware source."""
import os
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
STORAGE = (ROOT / "lib/STORAGE/storage.cpp").read_text(encoding="utf-8")
CONFIG = (ROOT / "lib/CONFIG/config.cpp").read_text(encoding="utf-8")
MAIN = (ROOT / "src/main.cpp").read_text(encoding="utf-8")


def function(source, signature):
    start = source.index(signature)
    depth = 0
    for i in range(source.index("{", start), len(source)):
        depth += {"{": 1, "}": -1}.get(source[i], 0)
        if depth == 0:
            return source[start:i + 1]
    raise AssertionError(signature)


COMMON = r"""
#include <atomic>
#include <cassert>
#include <cstdint>
#include <cstring>
#include <memory>
#include <new>
#include <string>
#include <vector>
#define DEBUG(...)
#define HAS_SD_CARD_SUPPORT 1
#define pdMS_TO_TICKS(x) (x)
static uint32_t millis() { return 0; }
"""

SD_LOSS = COMMON + r"""
#define PIN_SD_CS 1
using TickType_t = uint32_t;
enum { CARD_NONE, CARD_SDHC };
struct SPIClass {};
struct Card {
    bool present = true, mounted = true, answers = true;   // answers: started up since power-on
    int begins = 0;
    int cardType() { return mounted ? CARD_SDHC : CARD_NONE; }
    bool readRAW(uint8_t*, uint32_t) { return present && mounted && answers; }
    void end() { mounted = false; }
    bool begin(int, SPIClass&, uint32_t) { ++begins; mounted = answers = present; return present; }
} SD;
struct Storage {
    bool sdAvailable = true;
    std::atomic<bool> sdLost{false};
    uint32_t sdCheckedMs = 0;
    bool usedBytesValid = true, busy = false;
    SPIClass bus, *spi = &bus;
    bool isSDAvailable() const { return sdAvailable && !sdLost; }
    bool lockSdGlobal(uint32_t) { return !busy; }
    void unlockSdGlobal() {}
    bool initSD() { return false; }
    bool initSDDeferred();
    bool serviceSD(uint32_t);
    bool probeSD();
    bool remountSD();
};
""" + "\n".join(function(STORAGE, f"bool Storage::{n}(") for n in
                ["initSDDeferred", "serviceSD", "probeSD", "remountSD"]) + r"""
int main() {
    Storage s;
    uint32_t t = 0;
    assert(!s.serviceSD(t += 5000) && s.isSDAvailable());

    // Another task holding the card is not a missing card.
    SD.present = false; s.busy = true;
    assert(!s.serviceSD(t += 5000) && s.isSDAvailable());
    s.busy = false;
    assert(!s.serviceSD(t += 5000) && !s.isSDAvailable() && s.sdAvailable);

    // Still gone: tries again, but not on every loop.
    const int before = SD.begins;
    assert(!s.serviceSD(t += 1000) && SD.begins == before);
    assert(!s.serviceSD(t += 15000) && SD.begins > before && !s.isSDAvailable());

    // Back again: reported once, so the caller reloads what it read before.
    SD.present = true;
    assert(s.serviceSD(t += 15000) && s.isSDAvailable());
    assert(!s.serviceSD(t += 5000));

    // Pulled and put back between checks: it needs starting up again.
    SD.answers = false;
    assert(s.initSDDeferred() && s.isSDAvailable() && SD.answers);

    // Retry with the card still out fails, and says so.
    SD.present = false;
    assert(!s.initSDDeferred() && !s.isSDAvailable());
}
"""

BACKUP = COMMON + r"""
#define CONFIG_BACKUP_PATH "/config_backup.bin"
#define CONFIG_BACKUP_TEMP_PATH "/config_backup.bin.tmp"
#define CONFIG_MAGIC_MASK 0xFF000000u
#define CONFIG_MAGIC 0xAB000000u
#define CONFIG_VERSION 26u
#define FILE_READ 0
#define FILE_WRITE 1
#define pdTRUE 1
#define portMAX_DELAY 0
static bool xSemaphoreTake(int, int) { return true; }
static void xSemaphoreGive(int) {}
static int configStateMutex = 1, configWriteMutex = 1;
struct ConfigStateLock { ConfigStateLock() {} ~ConfigStateLock() {} };
struct laptimer_config_t { uint32_t version; uint32_t value; };
static std::vector<uint8_t> card;   // the backup file
static bool cardIn = true;
static int cardWrites = 0;
struct File {
    int mode = -1;
    explicit operator bool() const { return mode >= 0; }
    size_t size() { return card.size(); }
    size_t read(uint8_t* out, size_t n) { memcpy(out, card.data(), n); return n; }
    size_t write(const uint8_t* in, size_t n) { card.assign(in, in + n); ++cardWrites; return n; }
    void close() {}
};
struct { File open(const char*, int mode) { File f; f.mode = mode; return f; } bool exists(const char*) { return !card.empty(); } void remove(const char*) {} } SD;
struct Storage {
    struct SdGuard { bool locked = true; explicit SdGuard(int) {} };
    bool isSDAvailable() { return cardIn; }
    bool recoverFile(const char*) { return true; }
    bool replaceFileSafely(const char*, const char*) { return true; }
    bool readBinaryFile(const char*, std::vector<uint8_t>& out) { out = card; return !card.empty(); }
};
struct { laptimer_config_t stored; void put(int, const laptimer_config_t& c) { stored = c; } bool commit() { return true; } } EEPROM;
struct Config {
    laptimer_config_t conf{CONFIG_MAGIC | CONFIG_VERSION, 1};
    Storage* storage = nullptr;
    bool modified = false, restoreWanted_ = false;
    bool (*beforeWrite_)() = nullptr;
    void (*afterWrite_)() = nullptr;
    void sanitize() { if (conf.value > 100) conf.value = 100; }
    bool write();
    bool saveToSD(const laptimer_config_t&);
    void backupToSD();
    bool loadFromSD();
};
static laptimer_config_t onCard() { laptimer_config_t c{}; memcpy(&c, card.data(), sizeof c); return c; }
""".replace("(EEPROM", "(EEPROM") + "\n".join([
    function(CONFIG, "bool Config::write(").replace("snapshot.timerNumber", "0"),
    function(CONFIG, "bool Config::saveToSD("), function(CONFIG, "void Config::backupToSD("),
    function(CONFIG, "bool Config::loadFromSD(")]) + r"""
int main() {
    Storage storage;
    Config c; c.storage = &storage;

    // Every save reaches the card; a card without a current copy gets one.
    c.conf.value = 5; c.modified = true; assert(c.write() && onCard().value == 5);
    card.clear(); c.backupToSD(); assert(onCard().value == 5);
    const int writes = cardWrites; c.backupToSD(); assert(cardWrites == writes);

    // The gate's own settings win over an older backup.
    c.conf.value = 6;
    assert(!c.loadFromSD() && c.conf.value == 6);
    c.backupToSD(); assert(onCard().value == 6);

    // Settings lost, card in: restored, range-checked and stored again.
    laptimer_config_t foreign{CONFIG_MAGIC | CONFIG_VERSION, 500};
    card.assign((uint8_t*)&foreign, (uint8_t*)&foreign + sizeof foreign);
    c.conf.value = 1; c.modified = false; c.restoreWanted_ = true;
    assert(c.loadFromSD() && c.conf.value == 100 && c.modified);
    assert(c.write() && EEPROM.stored.value == 100);
    assert(!c.loadFromSD());   // once

    // Settings lost, set up again by hand before the card went in.
    card.assign((uint8_t*)&foreign, (uint8_t*)&foreign + sizeof foreign);
    c.restoreWanted_ = true; cardIn = false;
    c.conf.value = 7; c.modified = true; assert(c.write());
    cardIn = true;
    assert(!c.loadFromSD() && c.conf.value == 7);
}
"""


class SdTests(unittest.TestCase):
    def run_program(self, program):
        with tempfile.TemporaryDirectory() as tmp:
            src, exe = Path(tmp) / "t.cpp", Path(tmp) / "t.exe"
            src.write_text(program, encoding="utf-8")
            built = subprocess.run([os.environ.get("CXX", "g++"), "-std=c++17", str(src), "-o", str(exe)],
                                   capture_output=True, text=True)
            self.assertEqual(built.returncode, 0, built.stderr[-3000:])
            ran = subprocess.run([str(exe)], capture_output=True, text=True)
            self.assertEqual(ran.returncode, 0, ran.stderr)

    def test_a_lost_card_is_noticed_and_comes_back(self):
        self.run_program(SD_LOSS)

    def test_the_backup_restores_only_lost_settings(self):
        self.run_program(BACKUP)

    def test_the_card_is_not_read_while_an_rx5808_race_is_timed(self):
        self.assertIn("if (sdInitAttempted && !timer.isRaceRunning()) eventDirector.update();", MAIN)
        self.assertIn("} else if (!sdRetryBusy && !ws.sdSetupActive() && storage.serviceSD(currentTimeMs)) {", MAIN)


if __name__ == "__main__":
    unittest.main()
