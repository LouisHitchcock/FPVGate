#include <Arduino.h>
#include <atomic>
#include "freertos/task.h"
#include "debug.h"
#include "led.h"
#include "webserver.h"
#include "elrs_backpack.h"
#include "racehistory.h"
#include "race_rssi_recorder.h"
#include "c5link.h"
#include "c5multipilot.h"
#include "storage.h"
#include <time.h>
#include <algorithm>
#include <cstring>
#include <vector>
#include "selftest.h"
#include "transport.h"
#ifdef FPVGATE_USB_NET
#include "usbnet.h"
#include "usbnet_boot.h"
#endif
#ifdef FPVGATE_ETH_W5500
#include "ethnet.h"
#endif
#include "trackmanager.h"
#include "webhook.h"
// DISABLED FOR NOW: #include "nodemode.h"
#include <ElegantOTA.h>
#include "esp_log.h"
#include "esp_task_wdt.h"
#ifdef HAS_RGB_LED
#include "rgbled.h"
#endif
#if ENABLE_LCD_UI && defined(WAVESHARE_ESP32S3_LCD2)
#include "../lib/LCD_UI/fpv_lcd_ui.h"
#include "../lib/LCD_UI/lcd_bands.h"
#include "qmi8658.h"
#endif
#ifdef ENABLE_POWER_SWITCH
#include "power.h"
#endif
#ifdef HAS_I2S_AUDIO
#include "audio.h"
#endif

#if defined(ESP32)
// Increase Arduino loopTask stack to reduce overflow risk with LCD/UI + async stack usage.
SET_LOOP_TASK_STACK_SIZE(16384);
extern bool loopTaskWDTEnabled;
#endif

// ====================================================================
// ROTORHAZARD MODE - CURRENTLY DISABLED
// To re-enable RotorHazard support in the future:
// 1. Uncomment the OperationMode enum below
// 2. Uncomment nodeMode initialization and usage throughout this file
// 3. Uncomment the mode detection logic in setup()
// 4. Uncomment the mode-specific code in loop()
// ====================================================================

// DISABLED: Operation mode enumeration
// enum OperationMode {
//     MODE_WIFI,
//     MODE_ROTORHAZARD
// };
// 
// OperationMode currentMode = MODE_WIFI;
// static NodeMode nodeMode;  // RotorHazard node mode controller

// Mode Switching Information:
// =========================
// SOFTWARE MODE SWITCH:
// - Change "opMode" in config via web interface (0=WiFi, 1=RotorHazard)
// - Requires REBOOT to take effect
// - Setting is stored in EEPROM and persists across reboots

static RX5808 rx(PIN_RX5808_RSSI, PIN_RX5808_DATA, PIN_RX5808_SELECT, PIN_RX5808_CLOCK);
static C5Link c5Link;
static C5MultiPilot c5MultiPilot;
static Config config;
static Storage storage;
static SelfTest selfTest;
static Webserver ws;
static TransportManager transportManager;
static Buzzer buzzer;
static Led led;
static RaceHistory raceHistory;
static RaceRssiRecorder raceRssiRecorder;
static TrackManager trackManager;
static WebhookManager webhookManager;
#ifdef HAS_RGB_LED
static RgbLed rgbLed;
RgbLed* g_rgbLed = &rgbLed;
#else
void* g_rgbLed = nullptr;
#endif
#ifdef HAS_I2S_AUDIO
static AudioAnnouncer audioAnnouncer;
AudioAnnouncer* g_audioAnnouncer = &audioAnnouncer;
#else
void* g_audioAnnouncer = nullptr;
#endif
static LapTimer timer;
static C5RaceControl c5RaceControl;
static EventDirector eventDirector;
#if ENABLE_LCD_UI && defined(WAVESHARE_ESP32S3_LCD2)
static Qmi8658 g_qmi8658;
static FpvLcdUI* g_lcdUi = nullptr;
static TaskHandle_t g_lcdUiTask = nullptr;
static uint16_t g_lastKnownFreq = 0;  // Track config frequency for web->LCD sync
static uint8_t g_lastKnownEnter = 0;  // Track enter RSSI for web->LCD sync
static uint8_t g_lastKnownExit = 0;   // Track exit RSSI for web->LCD sync
static uint8_t g_currentSystem = 0;   // 0=Analog, 1=DJI, 2=HDZero, 3=WalkSnail
static LcdBands::SeatMemory g_lcdSeatBands;  // Band last picked on the LCD for each C5 seat

// Deferred race save: avoid holding SPI mutex during stop transition (SD + LCD share bus)
static RaceSession s_pendingLcdRaceSave;
static bool s_pendingLcdRaceSaveFlag = false;
static uint32_t s_pendingLcdRaceKey = 0;

using LcdBands::firstLCDChannel;
using LcdBands::systemFromBand;

// Fallback for a seat with no usable frequency: config's band/channel, nudged to
// the band's first usable channel when the stored channel is out of range (C5).
static void lcdConfigBandChannel(bool c5Mode, uint8_t& sys, uint8_t& bandIdx, uint8_t& channelIdx) {
    bandIdx = config.getBandIndex();
    channelIdx = config.getChannelIndex();
    if (c5Mode && !LcdBands::usable(bandIdx, channelIdx, c5Mode)) {
        uint8_t firstCh = firstLCDChannel(bandIdx, c5Mode);
        if (firstCh < 8) channelIdx = firstCh;
    }
    sys = systemFromBand(bandIdx);
}

// Laps on the LCD's Racing tab for a C5 race. LapTimer only sees passes when one
// pilot races, so read the detector's own record: the selected seat's laps, or
// the only racer's.
struct LcdC5Laps {
    uint32_t total = 0, fastest = 0, best3 = 0;   // ms; total runs to the last pass

    void update(uint8_t selected) {
        const int8_t only = c5MultiPilot.racePilot();
        const uint8_t seat = only >= 0 ? (uint8_t)only : selected;
        const uint32_t revision = c5MultiPilot.lapRevision();
        if (known_ && seat == seat_ && revision == revision_) return;
        known_ = true;
        seat_ = seat;
        revision_ = revision;
        static uint32_t laps[C5MultiPilot::MAX_RACE_LAPS];
        const uint8_t count = c5MultiPilot.copyLaps(seat, laps, C5MultiPilot::MAX_RACE_LAPS);
        total = fastest = best3 = 0;
        g_lcdUi->clearLaps();
        for (uint8_t i = 0; i < count; i++) {
            g_lcdUi->addLap(laps[i]);
            total += laps[i];
            // [0] is Gate 1, not a lap.
            if (i >= 1 && (!fastest || laps[i] < fastest)) fastest = laps[i];
            if (i >= 3) {
                const uint32_t sum = laps[i] + laps[i - 1] + laps[i - 2];
                if (!best3 || sum < best3) best3 = sum;
            }
        }
    }

private:
    bool known_ = false;
    uint8_t seat_ = 0;
    uint32_t revision_ = 0;
};
static LcdC5Laps g_lcdC5Laps;

// Bring the LCD's race buttons back in step after it asked for something the
// gate did not do. A queued start or another countdown reports its own result.
static void resyncLcdRaceState() {
    const C5RaceControl::Status status = c5RaceControl.status();
    if (config.getReceiverRadio() == 2 ? status.running : timer.isRaceRunning()) g_lcdUi->notifyRaceStarted();
    else if (!status.busy) g_lcdUi->notifyRaceCleared();
}
#endif
#ifdef HAS_BATTERY_MONITOR
static BatteryMonitor monitor;  // Enabled for T-Energy S3 or testing
#endif
#ifdef ENABLE_POWER_SWITCH
static PowerManager powerManager;  // Optional deep sleep toggle switch
#endif

static TaskHandle_t xTimerTask = NULL;
static bool sdInitAttempted = false;
static uint32_t sdLastInitAttemptMs = 0;
static uint8_t sdInitAttempts = 0;
static constexpr uint8_t SD_INIT_MAX_ATTEMPTS = 5;
static constexpr uint32_t SD_INIT_RETRY_INTERVAL_MS = 10000;

static void parallelTask(void *pvArgs) {
    for (;;) {
        uint32_t currentTimeMs = millis();
        buzzer.handleBuzzer(currentTimeMs);
        led.handleLed(currentTimeMs);
#ifdef HAS_RGB_LED
        rgbLed.handleRgbLed(currentTimeMs);
#endif
        ws.handleWebUpdate(currentTimeMs);
        config.handleEeprom(currentTimeMs);
        if (config.getReceiverRadio() != 2) rx.handleFrequencyChange(currentTimeMs, config.getFrequency());
#ifdef HAS_BATTERY_MONITOR
        monitor.checkBatteryState(currentTimeMs, config.getAlarmThreshold());
#endif
        buzzer.handleBuzzer(currentTimeMs);
        led.handleLed(currentTimeMs);
    }
}


// ---- Bench-only experiment switches for the C5 link (none set in normal builds).
#ifdef BENCH_C5_UART2
#define C5_BENCH_SERIAL Serial2
#else
#define C5_BENCH_SERIAL Serial1
#endif
#ifdef BENCH_TX_DRV0
#include "driver/gpio.h"
#define BENCH_AFTER_C5_BEGIN() gpio_set_drive_capability((gpio_num_t)C5_UART_TX_PIN, GPIO_DRIVE_CAP_0)
#else
#define BENCH_AFTER_C5_BEGIN() ((void)0)
#endif

#ifdef BENCH_TX_HIZ
#include "driver/gpio.h"
#include "soc/gpio_reg.h"

static void benchToggleC5Tx(uint32_t nowMs) {
    static uint32_t startedAt = nowMs;
    static bool released = false;
    static uint32_t savedRoute;
    const uint32_t elapsed = nowMs - startedAt;
    const bool release = (elapsed >= 15000 && elapsed < 23000) ||
                         (elapsed >= 38000 && elapsed < 46000);
    if (release == released) return;

    constexpr auto pin = static_cast<gpio_num_t>(C5_UART_TX_PIN);
    constexpr uint32_t route = GPIO_FUNC0_OUT_SEL_CFG_REG + 4 * C5_UART_TX_PIN;
    if (release) {
        savedRoute = REG_READ(route);
        gpio_set_direction(pin, GPIO_MODE_DISABLE);
        // Select the GPIO enable bit so the UART cannot keep driving the pad.
        REG_SET_BIT(route, GPIO_FUNC0_OEN_SEL);
    } else {
        gpio_set_direction(pin, GPIO_MODE_OUTPUT);
        REG_WRITE(route, savedRoute);
    }
    released = release;
    DEBUG("[TXHIZ] t=%lu released=%d route=%08lx rx=%lu records=%lu\n",
          (unsigned long)nowMs, (int)released, (unsigned long)REG_READ(route),
          (unsigned long)c5Link.rxBytes(), (unsigned long)c5Link.scanRecords());
}
#endif

#ifdef BENCH_TX_DRIVE_SWEEP
#include "driver/gpio.h"
static void benchSweepC5Tx(uint32_t nowMs) {
    static uint32_t startedAt = nowMs;
    static size_t currentPhase = 0;
    static constexpr gpio_drive_cap_t settings[] = {
        GPIO_DRIVE_CAP_2, GPIO_DRIVE_CAP_0, GPIO_DRIVE_CAP_1,
        GPIO_DRIVE_CAP_3, GPIO_DRIVE_CAP_0, GPIO_DRIVE_CAP_2,
    };
    const size_t phase = min(static_cast<size_t>((nowMs - startedAt) / 14000),
                             sizeof(settings) / sizeof(settings[0]) - 1);
    if (phase == currentPhase) return;
    const auto pin = static_cast<gpio_num_t>(C5_UART_TX_PIN);
    const esp_err_t result = gpio_set_drive_capability(pin, settings[phase]);
    currentPhase = phase;
    gpio_drive_cap_t readback = GPIO_DRIVE_CAP_2;
    gpio_get_drive_capability(pin, &readback);
    DEBUG("[TXDRIVE] t=%lu phase=%u requested=%d current=%d result=%d\n",
          (unsigned long)nowMs, (unsigned)phase, (int)settings[phase],
          (int)readback, (int)result);
}
#endif

static void initParallelTask() {
    disableCore0WDT();
    xTaskCreatePinnedToCore(parallelTask, "parallelTask", 8192, NULL, 0, &xTimerTask, 0);
}

// The C5 link at ~8k samples/s: serviced every millisecond, above loop()'s
// priority on the same core, so a slow loop pass (web, SD, JSON) can't let
// the per-pilot sample queues overflow. The web server's task (priority 10)
// is pinned to core 0 by CONFIG_ASYNC_TCP_RUNNING_CORE, as a slow request
// there (saving a race to flash) held this task off for ~1 s.
static void c5Task(void *) {
    for (;;) {
        if (config.getReceiverRadio() == 2) {
            const uint32_t nowMs = millis();
            if (!c5Link.started()) {
                c5Link.begin(&config, &C5_BENCH_SERIAL, C5_UART_RX_PIN, C5_UART_TX_PIN);
        BENCH_AFTER_C5_BEGIN();
                c5MultiPilot.begin(&config, &c5Link);
            }
            // A backlog after a stall is read a piece at a time, with lap
            // detection draining the sample queues in between.
            bool more;
            do {
                more = c5Link.poll(nowMs);
                c5MultiPilot.update(nowMs);
            } while (more);
#ifdef BENCH_UART_RECOVERY
            c5Link.recoverUartIfStalled(nowMs, C5_UART_RX_PIN, C5_UART_TX_PIN, timer.isRaceRunning());
#endif
#ifdef BENCH_TX_HIZ
            benchToggleC5Tx(nowMs);
#endif
#ifdef BENCH_TX_DRIVE_SWEEP
            benchSweepC5Tx(nowMs);
#endif
#ifdef BENCH_LINK_LOG
            static uint32_t lastLinkLog = 0;
            if (nowMs - lastLinkLog >= 1000) {
                lastLinkLog = nowMs;
                DEBUG("[LINK] t=%lu rx=%lu tx=%lu echo=%lu heard=%lu online=%d records=%lu\n", (unsigned long)nowMs,
                      (unsigned long)c5Link.rxBytes(), (unsigned long)c5Link.commandBytesWritten(),
                      (unsigned long)c5Link.echoLines(), (unsigned long)c5Link.c5Heard(), (int)c5Link.online(nowMs),
                      (unsigned long)c5Link.scanRecords());
            }
#endif
        }
        vTaskDelay(1);
    }
}

// Created once the C5 receiver is selected (at boot or later from the UI),
// so a gate that never uses one keeps the task's stack for the web server.
static TaskHandle_t c5TaskHandle = nullptr;

#ifndef C5_TASK_PRIORITY
#define C5_TASK_PRIORITY 12
#endif
static void startC5Task() {
    if (c5TaskHandle) return;
    // Storage callers can inherit AsyncTCP priority 10 while holding an SD/FS
    // mutex. The UART consumer must outrun that inherited priority, not only
    // loopTask's base priority 1, or the 16 KB receive ring can overflow.
    xTaskCreatePinnedToCore(c5Task, "c5Task", 6144, NULL, C5_TASK_PRIORITY, &c5TaskHandle, 1);
}

static TaskHandle_t historyIndexTask = nullptr;
static std::atomic<bool> historyIndexAgain{false};

static void historyIndexLoop(void*) {
    // Let the web server finish starting first: its asset check runs on
    // parallelTask, which this task would slow down. Capped, as the server
    // waits for a network that may never come up.
    for (uint32_t waited = 0; !ws.isServicesStarted() && waited < 30000; waited += 100) vTaskDelay(pdMS_TO_TICKS(100));
    do {
        historyIndexAgain = false;
        if (raceHistory.loadRaces()) {
            DEBUG("Race history reloaded from SD card, %d races available\n", raceHistory.getRaceCount());
        } else {
            DEBUG("Race history reload from SD card incomplete\n");
        }
    } while (historyIndexAgain);
    historyIndexTask = nullptr;
    vTaskDelete(nullptr);
}

static void startHistoryIndexTask() {
    // A remount while indexing restarts the scan once the current one ends.
    if (historyIndexTask) { historyIndexAgain = true; return; }
    // Above parallelTask (priority 0, same core), which spins without
    // blocking: at equal priority the indexer barely ran. loadRaces() sleeps
    // as long as each file took, leaving parallelTask (web start-up, LEDs,
    // buzzer, EEPROM saves) half the core.
    if (xTaskCreatePinnedToCore(historyIndexLoop, "history_idx", 6144, nullptr, 1,
                                &historyIndexTask, 0) != pdPASS) {
        historyIndexTask = nullptr;
        raceHistory.loadRaces();   // no memory for a task: index inline
    }
}

static void onSdCardReady() {
    // Ensure SD has required directories (they were created on LittleFS at boot, before SD mounted)
    DEBUG("Creating SD folders: /races, /tracks, /tracks/images\n");
    eventDirector.recheck();
    storage.mkdir("/races");
    storage.mkdir("/tracks");
    storage.mkdir("/tracks/images");
    DEBUG("SD folders ready\n");

    raceRssiRecorder.cleanupOrphans();
#ifdef HAS_I2S_AUDIO
    // Initialize speaker audio (requires SD card)
    static bool audioReady = false;   // also runs when a card is put back
    if (!audioReady) audioAnnouncer.init(&config, &storage);
    audioReady = audioReady || storage.isSDAvailable();
#endif
    
    // Try to restore config from SD backup if EEPROM was invalid
    // (This handles the case where config was reset to defaults during boot)
    DEBUG("Checking for config backup on SD card...\n");
    if (config.loadFromSD()) {
        DEBUG("Config restored from SD backup after SD mount\n");
        // Re-check WiFi mode - if SSID was restored, switch to STA
        ws.recheckWifiMode();
        ws.triggerConfigUpdated();
    } else {
        config.backupToSD();
    }
    
    // Migrate sounds from LittleFS to SD card
    if (storage.migrateSoundsToSD()) {
        DEBUG("Sound files migrated successfully!\n");
        DEBUG("Recommend: delete /sounds from LittleFS to reclaim space\n");
    }
    
    // Reload race history from SD card. Indexing costs one directory scan
    // per race file (seconds per hundred races), so it runs in its own
    // low-priority task: the main loop keeps timing, and history requests
    // report busy until the index is ready.
    startHistoryIndexTask();
    
    // Reload tracks from SD card
    if (trackManager.loadTracks()) {
        DEBUG("Tracks reloaded from SD card, %d tracks available\n", trackManager.getTrackCount());
        
        // Reload selected track if tracks are enabled
        if (config.getTracksEnabled() && config.getSelectedTrackId() != 0) {
            Track selectedTrack;
            if (trackManager.getTrack(config.getSelectedTrackId(), selectedTrack)) {
                timer.setTrack(&selectedTrack);
                DEBUG("Selected track reloaded: %s\n", selectedTrack.name.c_str());
            }
        }
    } else {
        DEBUG("Tracks reload from SD card failed\n");
    }
}

void setup() {
#ifdef FPVGATE_USB_NET
    // Reports the PREVIOUS boot's last stage and this boot's reset reason.
    // Must be first: a boot loop leaves only a short window to talk.
    usbnet_boot_report();
#endif
#ifdef ENABLE_POWER_SWITCH
#if defined(WAVESHARE_ESP32S3_LCD2) && defined(LCD_BACKLIGHT)
    powerManager.init(PIN_POWER_SWITCH, LCD_BACKLIGHT);
#endif
#endif
    // ====================================================================
    // ROTORHAZARD MODE DETECTION - CURRENTLY DISABLED
    // Mode switching has been disabled - system now runs in WiFi mode only
    // To re-enable: uncomment the mode detection block below
    // ====================================================================
    
    // Initialize storage first (LittleFS only at boot)
    storage.init();
    // Saves the log to the SD card when that is turned on (off by default).
    DebugLogger::getInstance().startWriter(&storage);
#ifdef FPVGATE_USB_NET
    usbnet_boot_mark(USBNET_BOOT_STORAGE_READY);
#endif
    
    // Initialize config and connect to storage for SD backup/restore
    config.setStorage(&storage);
    config.init();

#if defined(WAVESHARE_ESP32S3_LCD2) && defined(PIN_RX5808_POWER_CTRL)
    if (config.getReceiverRadio() != 2) {
        // PNP high-side: LOW powers RX5808; assert before peripheral init.
        pinMode(PIN_RX5808_POWER_CTRL, OUTPUT);
        digitalWrite(PIN_RX5808_POWER_CTRL, LOW);
    }
#endif
    
    /* DISABLED: RotorHazard mode detection
    uint8_t configMode = config.getOperationMode();
    if (configMode == 0) {
        currentMode = MODE_WIFI;
    } else {
        currentMode = MODE_ROTORHAZARD;
    }
    */
    
    // Initialize serial (115200)
    Serial.begin(115200);
    delay(100);
    
    // Clear serial buffer
    while (Serial.available()) {
        Serial.read();
    }
    
    // Always enable debug output (WiFi mode only)
    DEBUG_INIT;

#ifdef ENABLE_POWER_SWITCH
    powerManager.logBootReason();
#endif
    
#ifdef USE_ADC_DMA
    DEBUG("Build flag: USE_ADC_DMA=ON\n");
#else
    DEBUG("Build flag: USE_ADC_DMA=OFF\n");
#endif

    // Debug: Show config state after serial is ready
    DEBUG("Config state: SSID='%s', timerNumber=%d, version=0x%08X\n", 
          config.getSsid(), config.getTimerNumber(), config.getVersion());
    
    // Suppress VFS file-not-found errors (reduces spam from API endpoint checks)
    esp_log_level_set("vfs_api", ESP_LOG_NONE);
    
#ifdef LILYGO_TENERGY_S3
        DEBUG("LilyGO T-Energy S3 build detected - WiFi Mode (Battery monitoring enabled)\n");
#elif defined(WAVESHARE_ESP32S3_LCD2)
        DEBUG("Waveshare ESP32-S3-LCD-2 build detected - WiFi Mode (Battery monitoring enabled)\n");
#elif defined(ESP32S3) && defined(ENABLE_BATTERY_TEST)
        DEBUG("ESP32S3 DevKitC build - WiFi Mode (Battery TEST MODE enabled on GPIO%d)\n", PIN_VBAT);
#elif defined(ESP32S3)
        DEBUG("ESP32S3 build detected - WiFi Mode\n");
#else
        DEBUG("Generic ESP32 build - WiFi Mode\n");
#endif
    
#if ENABLE_LCD_UI && defined(WAVESHARE_ESP32S3_LCD2)
    // Initialize LVGL-based StarForge-style UI (Arduino_GFX + full-screen buffer)
    DEBUG("Initializing LCD UI...\n");
    
    g_lcdUi = new FpvLcdUI();
    if (g_lcdUi) {
        if (g_lcdUi->begin()) {
            if (!g_qmi8658.begin()) {
                DEBUG("QMI8658 IMU not found â€” continuing without it\n");
            }
            g_lcdUi->setImu(&g_qmi8658);
            BaseType_t result = xTaskCreatePinnedToCore(
                FpvLcdUI::uiTask, 
                "LcdUI", 
                16384,
                g_lcdUi,
                1,
                &g_lcdUiTask, 
                0
            );
            
            if (result == pdPASS) {
                DEBUG("LCD UI task started successfully (LVGL)\n");
            } else {
                DEBUG("Failed to create LCD UI task\n");
                delete g_lcdUi;
                g_lcdUi = nullptr;
            }
        } else {
            DEBUG("LCD UI begin() failed\n");
            delete g_lcdUi;
            g_lcdUi = nullptr;
        }
    } else {
        DEBUG("Failed to allocate LCD UI instance\n");
    }
#endif
    
    // Note: config.init() already called above
    // Keep logs usable even if third-party libs call esp_task_wdt_reset() on
    // unregistered tasks in this framework mix.
    esp_log_level_set("task_wdt", ESP_LOG_NONE);
#if defined(ESP32)
    disableLoopWDT();
    esp_task_wdt_deinit();
    loopTaskWDTEnabled = false;
#endif
    if (config.getReceiverRadio() != 2) rx.init();
    buzzer.init(PIN_BUZZER, BUZZER_INVERTED);
    buzzer.setVolume(config.getBeepVolume());  // Apply saved volume
    led.init(PIN_LED, false);
#ifdef HAS_RGB_LED
    rgbLed.init();
    rgbLed.setLedCount(config.getLedCount());
    // Apply saved LED configuration from config
    rgbLed.setBrightness(config.getLedBrightness());
    rgbLed.setEffectSpeed(config.getLedSpeed());
    rgbLed.setManualColor(config.getLedColor());
    rgbLed.setFadeColor(config.getLedFadeColor());
    rgbLed.setStrobeColor(config.getLedStrobeColor());
    rgbLed.enableManualOverride(config.getLedManualOverride());
    // Apply preset last so all colors are set
    rgbLed.setPreset((led_preset_e)config.getLedPreset());
#endif
    timer.init(&config, &rx, &buzzer, &led, &webhookManager);
#ifdef HAS_BATTERY_MONITOR
    // Initialize battery monitoring with config voltage divider ratio
    float voltageDivider = config.getBatteryVoltageDivider();
#if defined(WAVESHARE_ESP32S3_LCD2)
    // Migrate older saved configs that defaulted too low for this board.
    if (voltageDivider < 3.2f) voltageDivider = 3.3f;
#endif
    if (voltageDivider == 0.0f) voltageDivider = VBAT_SCALE;  // Fallback to default if not set
    monitor.init(PIN_VBAT, voltageDivider, VBAT_ADD, &buzzer, &led);
    DEBUG("Battery monitoring initialized on GPIO%d (divider=%.1f, add=%d)\n", PIN_VBAT, voltageDivider, VBAT_ADD);
#endif
    
    // WiFi mode initialization (RotorHazard mode disabled)
    selfTest.init(&storage);
    
    // Initialize race history with storage backend
    if (raceHistory.init(&storage)) {
        DEBUG("Race history initialized\n");
    } else {
        DEBUG("Race history initialization failed\n");
    }

    // Marshal RSSI capture (SD-backed staging; no large RAM buffer)
    raceRssiRecorder.init(&storage);
    raceHistory.setRssiRecorder(&raceRssiRecorder);
    raceHistory.setReloadHandler(startHistoryIndexTask);
    timer.setRssiRecorder(&raceRssiRecorder);
    
    // Initialize track manager
    if (trackManager.init(&storage)) {
        DEBUG("Track manager initialized, %d tracks loaded\n", trackManager.getTrackCount());
    } else {
        DEBUG("Track manager initialization failed\n");
    }
    
    // Load selected track if tracks are enabled
    if (config.getTracksEnabled() && config.getSelectedTrackId() != 0) {
        Track selectedTrack;
        if (trackManager.getTrack(config.getSelectedTrackId(), selectedTrack)) {
            timer.setTrack(&selectedTrack);
            DEBUG("Selected track loaded: %s\n", selectedTrack.name.c_str());
        }
    }
    
    // Initialize webhook manager and load webhooks from config
    webhookManager.begin();
    webhookManager.setEnabled(config.getWebhooksEnabled());
    for (uint8_t i = 0; i < config.getWebhookCount(); i++) {
        const char* ip = config.getWebhookIP(i);
        if (ip) {
            webhookManager.addWebhook(ip, config.getWebhookName(i), config.getWebhookEvents(i));
            DEBUG("Loaded webhook: %s\n", ip);
        }
    }

    // Before the web server: its Wi-Fi setup depends on the backpack settings.
    elrsBackpack.begin(&config, &timer, &c5Link, &c5MultiPilot, &c5RaceControl);
#ifdef HAS_BATTERY_MONITOR
    ws.init(&config, &timer, &monitor, &buzzer, &led, &raceHistory, &storage, &selfTest, &rx, &trackManager, &webhookManager);
#else
    ws.init(&config, &timer, nullptr, &buzzer, &led, &raceHistory, &storage, &selfTest, &rx, &trackManager, &webhookManager);
#endif
    
    // Register transports with TransportManager
    transportManager.addTransport(&ws);
    
    // Set TransportManager in webserver for event broadcasting
    ws.setTransportManager(&transportManager);
    
    DEBUG("Transport system initialized (WiFi + USB)\n");
#ifdef FPVGATE_USB_NET
    usbnet_boot_mark(USBNET_BOOT_TRANSPORT_READY);
    usbnet_boot_mark(USBNET_BOOT_USBNET_CALLING);
#ifdef BENCH_NO_USBNET
    esp_err_t usbNetResult = ESP_ERR_NOT_SUPPORTED;   // bench only: no USB network
#else
    esp_err_t usbNetResult = usbnet_begin();
#endif
    usbnet_boot_mark(USBNET_BOOT_USBNET_RETURNED);
    DEBUG("USB networking: %s (http://192.168.7.1/)\n", esp_err_to_name(usbNetResult));
#endif
#ifdef FPVGATE_ETH_W5500
    {
        uint8_t eIp[4], eSub[4], eGw[4], eDns[4];
        config.getEthIp(eIp); config.getEthSubnet(eSub); config.getEthGateway(eGw); config.getEthDns(eDns);
        ethnet_configure(config.getEthStaticEnabled() != 0, eIp, eSub, eGw, eDns, config.getEthDhcpTimeoutSec());
    }
    DEBUG("Ethernet: %s (%s)\n", esp_err_to_name(ethnet_begin()),
          config.getEthStaticEnabled() ? "Static IP" : "DHCP with fallback");
#ifdef FPVGATE_USB_NET
    // Held off until loop() knows whether Ethernet is connected, so the host
    // doesn't take a USB address it is about to lose.
    usbnet_set_active(false);
#endif
#endif
    
#if ENABLE_LCD_UI && defined(WAVESHARE_ESP32S3_LCD2)
    // Initialize LCD band/channel display from config
    if (g_lcdUi) {
        uint8_t bandIdx = config.getBandIndex();
        uint8_t channelIdx = config.getChannelIndex();
        uint16_t freq = config.getFrequency();
        g_currentSystem = systemFromBand(bandIdx);
        g_lcdUi->setBandChannelDisplay(g_currentSystem, bandIdx, channelIdx, freq);
        g_lastKnownFreq = freq;
        g_lastKnownEnter = config.getEnterRssi();
        g_lastKnownExit = config.getExitRssi();
        g_lcdUi->setThresholdDisplay(g_lastKnownEnter, g_lastKnownExit);
        g_lcdUi->setStatusBarIndicators(ws.isLcdWifiIndicatorOn());
    }
#endif
    
    led.on(400);
    buzzer.beep(200);
    initParallelTask();  // Start Core 0 task
    
    /* DISABLED: RotorHazard mode initialization
    if (currentMode == MODE_WIFI) {
        // WiFi mode - start web server and services
        selfTest.init(&storage);
        ws.init(&config, &timer, &monitor, &buzzer, &led, &raceHistory, &storage, &selfTest, &rx);
        led.on(400);
        buzzer.beep(200);
        initParallelTask();  // Start Core 0 task
    } else {
        // RotorHazard mode - start node protocol
        nodeMode.begin(&timer, &config);
        led.blink(100, 1900);  // Slow blink = node mode active (100ms on, 1900ms off)
        // NO parallel task (avoid WiFi interference)
        // NO buzzer beep (silent operation)
    }
    */
#ifdef FPVGATE_USB_NET
    usbnet_boot_mark(USBNET_BOOT_SETUP_COMPLETE);
#endif
    ws.setC5Receiver(&c5Link, &c5MultiPilot);
    c5RaceControl.begin(&config, &timer, &c5MultiPilot, &raceHistory);
    eventDirector.begin(&config, &storage, &raceHistory);
    c5RaceControl.setEvents(&eventDirector);
    ws.setEventDirector(&eventDirector);
    ws.setC5RaceControl(&c5RaceControl);

    // Start the C5 UART last so no later peripheral initialization can reclaim
    // its pins. XIAO D3/D4 are also the legacy RX5808 clock/data pins.
    if (config.getReceiverRadio() == 2) {
        c5Link.begin(&config, &C5_BENCH_SERIAL, C5_UART_RX_PIN, C5_UART_TX_PIN);
        BENCH_AFTER_C5_BEGIN();
        c5MultiPilot.begin(&config, &c5Link);
        startC5Task();
    }
    // Set on every boot: the C5 can be selected later without a restart, and
    // its samples must not be lost to a flash write either. Without a running
    // link there is nothing to pause.
    config.setWriteHooks([]() -> bool {
        if (c5RaceControl.status().running) return false;
        return c5Link.pauseForStorage();
    }, []() { c5Link.resumeAfterStorage(); });
}

#if ENABLE_LCD_UI && defined(WAVESHARE_ESP32S3_LCD2)
static void flushLcdRaceSave() {
    if (!s_pendingLcdRaceSaveFlag) return;
    s_pendingLcdRaceSaveFlag = false;
    // Without internet time the clock counts from power-on, so keep the race
    // newer than, and distinct from, everything already saved.
    s_pendingLcdRaceSave.timestamp = std::max((uint32_t)time(nullptr), raceHistory.latestTimestamp() + 1);
    // Claimed before the slow write, so a page saving the same race meanwhile
    // updates this record rather than adding another.
    ws.soloRaceSaved(s_pendingLcdRaceKey, s_pendingLcdRaceSave.timestamp, true);
    if (!raceHistory.saveRace(s_pendingLcdRaceSave)) ws.soloRaceSaveFailed(s_pendingLcdRaceKey);
}
#endif

#ifdef ENABLE_POWER_SWITCH
#if defined(WAVESHARE_ESP32S3_LCD2) && defined(LCD_BACKLIGHT)
static void shutdownForDeepSleep() {
#if ENABLE_LCD_UI
    flushLcdRaceSave();
#endif
    timer.handleLapTimerUpdate(millis());
    config.write();
    storage.shutdownForPowerOff();

#if ENABLE_LCD_UI && defined(WAVESHARE_ESP32S3_LCD2)
    // Suspend LVGL first so touch releases the shared I2C bus before QMI8658 power-down.
    if (g_lcdUiTask) {
        vTaskSuspend(g_lcdUiTask);
        delay(50);
    }
    g_qmi8658.powerDown();
#endif

    // Stop the core-0 task from calling handleFrequencyChange, then software power-down via SPI.
    if (xTimerTask) {
        vTaskSuspend(xTimerTask);
        delay(10);
    }
    if (config.getReceiverRadio() != 2) rx.setFrequency(POWER_DOWN_FREQ_MHZ);
#if defined(PIN_RX5808_POWER_CTRL)
    // PNP high-side: HIGH turns transistor off â€” remove VCC from RX5808 (lower deep-sleep drain).
    if (config.getReceiverRadio() != 2) {
        pinMode(PIN_RX5808_POWER_CTRL, OUTPUT);
        digitalWrite(PIN_RX5808_POWER_CTRL, HIGH);
    }
#endif

#if ENABLE_LCD_UI && defined(WAVESHARE_ESP32S3_LCD2)
    if (g_lcdUi) {
        g_lcdUi->prepareHardwareForDeepSleep();
    }
#endif
}
#endif
#endif

void loop() {
#ifdef FPVGATE_USB_NET
    // Marked once; a boot that never reaches here died in setup().
    static bool markedRunning = false;
    if (!markedRunning) { markedRunning = true; usbnet_boot_mark(USBNET_BOOT_LOOP_RUNNING); }
#endif
    uint32_t nowMs = millis();
    uint32_t currentTimeMs = nowMs;
    if (config.getReceiverRadio() == 2) startC5Task();
    c5RaceControl.update();
    // Reads the card on this core, which also times RX5808 passes.
    if (sdInitAttempted && !timer.isRaceRunning()) eventDirector.update();
    if (eventDirector.takeChanged()) ws.triggerConfigUpdated();
    if (const char* state = c5RaceControl.takeStateEvent()) {
        ws.notifyGateRaceState(state);
#if ENABLE_LCD_UI && defined(WAVESHARE_ESP32S3_LCD2)
        // Keep the LCD Racing buttons/overlays in step with gate-owned C5 races
        // (web start/stop/clear, auto stop, or the C5 countdown failing).
        if (g_lcdUi) {
            if (strcmp(state, "started") == 0) {
                g_lcdUi->notifyRaceStarted();
            } else if (strcmp(state, "stopped") == 0) {
                g_lcdUi->notifyRaceStopped();
            } else if (strcmp(state, "cleared") == 0) {
                g_lcdUi->clearLaps();
                g_lcdUi->notifyRaceCleared();
            } else if (strcmp(state, "startFailed") == 0) {
                g_lcdUi->notifyRaceCleared();
            }
        }
#endif
    }
    if (c5RaceControl.consumeSyncNotice()) ws.broadcastC5RaceSync();
    elrsBackpack.service(currentTimeMs);

    // Debug: Periodic "alive" message every 5 seconds with detailed memory stats
    static uint32_t lastAliveMs = 0;
    if (currentTimeMs - lastAliveMs > 5000) {
        lastAliveMs = currentTimeMs;
        uint32_t freeHeap = ESP.getFreeHeap();
        uint32_t minFreeHeap = ESP.getMinFreeHeap();
        // The total never changes. ESP.getHeapSize() works it out by walking
        // every heap block with the heap locked, every 5 s for no reason.
        uint32_t heapSize = heap_caps_get_total_size(MALLOC_CAP_INTERNAL);
        uint32_t usedHeap = heapSize - freeHeap;
        float usedPercent = (usedHeap * 100.0f) / heapSize;
        
        DEBUG("[HEAP] Free: %u KB / %u KB (%.1f%% used) | Min Free Ever: %u KB\n", 
              freeHeap / 1024, heapSize / 1024, usedPercent, minFreeHeap / 1024);
#ifdef FPVGATE_USB_NET
        usbnet_print_status();
#endif
        
        // Check for low memory condition
        if (freeHeap < 50000) {  // Less than 50KB free
            DEBUG("[HEAP] WARNING: Low memory! Consider reducing LVGL buffer or chart points\n");
        }
    }

#ifdef ENABLE_POWER_SWITCH
#if defined(WAVESHARE_ESP32S3_LCD2) && defined(LCD_BACKLIGHT)
    if (g_lcdUi && g_lcdUi->consumeDeepSleepRequest()) {
        shutdownForDeepSleep();
        powerManager.enterDeepSleep();
    } else if (!powerManager.monitorSwitch()) {
        shutdownForDeepSleep();
        powerManager.enterDeepSleep();
    }
#endif
#endif

    // LED Flashing removed - LED_BUILTIN (GPIO48) conflicts with FastLED RMT channels
    // External LEDs on GPIO5 are handled by rgbLed instead
    
    // Timing always runs
    if (config.getReceiverRadio() != 2) timer.handleLapTimerUpdate(currentTimeMs);
    // The C5 receiver (receiverRadio 2) is serviced by c5Task.
    if (config.getReceiverRadio() == 2 && timer.isRaceRunning()) {
        static uint32_t lastCaptureMs = 0;
        if (currentTimeMs - lastCaptureMs >= RACE_RSSI_INTERVAL_MS) {
            lastCaptureMs = currentTimeMs;
            uint8_t frame[8];
            c5MultiPilot.takeCaptureFrame(frame);
            raceRssiRecorder.addFrame(frame, currentTimeMs);
        }
    }
    
    // Laps added on the web page count on the gate too: they belong in the
    // saved race, and the next lap is timed from them.
    uint32_t webLap;
    if (ws.consumePendingLap(webLap)) {
        if (config.getReceiverRadio() != 2 && timer.isRaceRunning()) timer.addManualLap(webLap);
#if ENABLE_LCD_UI && defined(WAVESHARE_ESP32S3_LCD2)
        if (g_lcdUi) g_lcdUi->addLap(webLap);
#endif
    }

#if ENABLE_LCD_UI && defined(WAVESHARE_ESP32S3_LCD2)
    // Feed live RSSI and timing data to LCD UI
    if (g_lcdUi) {
        // Deferred race save from previous LCD Stop (runs one loop later to avoid holding SPI during stop)
        flushLcdRaceSave();
        const bool c5Mode = (config.getReceiverRadio() == 2);
        uint8_t lcdSel = 0;
        if (c5Mode) {
            // The grid/tile selection drives the racing/calib/pilot tabs and edits.
            lcdSel = g_lcdUi->selectedPilot();
            if (lcdSel > 7) lcdSel = 7;
            uint16_t scaled = c5MultiPilot.rssi(lcdSel) / 4;
            if (scaled > 255) scaled = 255;
            g_lcdUi->updateRSSI((uint8_t)scaled);
            g_lcdC5Laps.update(lcdSel);
        } else {
            g_lcdUi->updateRSSI(timer.getRssi());
        }

        // Feed the pilot grid (8 C5 seats, or a single RX5808 pilot), ~5 Hz.
        static uint32_t lastGridFeedMs = 0;
        if (currentTimeMs - lastGridFeedMs >= 200) {
            lastGridFeedMs = currentTimeMs;
            uint8_t gridRssi[8] = { 0 };
            uint16_t gridLaps[8] = { 0 };
            uint16_t gridMhz[8] = { 0 };
            const char* gridNames[8] = { nullptr };
            uint8_t gridCount = 1;
            uint8_t gridSel = 0;
            if (c5Mode) {
                uint8_t highest = 0;
                bool any = false;
                for (uint8_t i = 0; i < 8; i++) {
                    if (config.getC5Frequency(i) != 0) { highest = i; any = true; }
                }
                gridCount = any ? (uint8_t)(highest + 1) : 1;
                static uint32_t gridLapBuf[C5MultiPilot::MAX_RACE_LAPS];
                for (uint8_t i = 0; i < gridCount; i++) {
                    uint16_t scaled = c5MultiPilot.rssi(i) / 4;
                    gridRssi[i] = (uint8_t)(scaled > 255 ? 255 : scaled);
                    uint8_t n = c5MultiPilot.copyLaps(i, gridLapBuf, C5MultiPilot::MAX_RACE_LAPS);
                    gridLaps[i] = (uint16_t)(n > 0 ? n - 1 : 0);  // [0] is Gate 1
                    gridMhz[i] = config.getC5Frequency(i);
                    const char* nm = config.getC5PilotName(i);
                    gridNames[i] = nm ? nm : "";
                }
                gridSel = g_lcdUi->selectedPilot();
                if (gridSel >= gridCount) gridSel = 0;
            } else {
                gridRssi[0] = timer.getRssi();
                gridLaps[0] = (uint16_t)timer.getLapCount();
                gridMhz[0] = config.getFrequency();
                const char* nm = config.getPilotName();
                gridNames[0] = nm ? nm : "";
            }
            g_lcdUi->updatePilotGrid(gridRssi, gridLaps, gridMhz, gridNames, gridCount, gridSel);
        }

        // When the selected seat changes (or on first pass), push its
        // band/channel/frequency and thresholds so the tabs follow the selection
        // and the web-sync blocks below don't overwrite it.
        static uint8_t lastLcdSel = 0xFF;
        static bool lastLcdC5 = false;
        if (lcdSel != lastLcdSel || c5Mode != lastLcdC5) {
            lastLcdSel = lcdSel;
            lastLcdC5 = c5Mode;
            uint16_t selFreq;
            uint8_t selEnter, selExit;
            uint8_t selBand, selCh, selSys;
            if (c5Mode) {
                selFreq = config.getC5Frequency(lcdSel);
                selEnter = config.getC5EnterRssi(lcdSel);
                selExit = config.getC5ExitRssi(lcdSel);
                if (!g_lcdSeatBands.lookup(lcdSel, selFreq, selSys, selBand, selCh)) {
                    lcdConfigBandChannel(c5Mode, selSys, selBand, selCh);
                }
            } else {
                selFreq = config.getFrequency();
                selEnter = config.getEnterRssi();
                selExit = config.getExitRssi();
                selBand = config.getBandIndex();
                selCh = config.getChannelIndex();
                selSys = systemFromBand(selBand);
            }
            g_currentSystem = selSys;
            g_lcdUi->setBandChannelDisplay(selSys, selBand, selCh, selFreq);
            g_lcdUi->setThresholdDisplay(selEnter, selExit);
            g_lastKnownFreq = selFreq;
            g_lastKnownEnter = selEnter;
            g_lastKnownExit = selExit;
            DEBUG("[LCD] Selected seat: pilot=%d sys=%d band=%d ch=%d freq=%d enter=%d exit=%d\n",
                  lcdSel, selSys, selBand, selCh, selFreq, selEnter, selExit);
        }
        g_lcdUi->setStatusBarIndicators(ws.isLcdWifiIndicatorOn());
        // Keep the LCD countdown style in sync with config (cheap)
        g_lcdUi->setCountdownMode(config.getRaceCountdownMode());

        // Update timers based on race state
        static bool wasRunning = false;
        bool isRunning = timer.isRaceRunning();
        
        if (isRunning) {
            // Race active - update all timers continuously
            g_lcdUi->updateRaceTime(timer.getRaceTimeMs());
            if (c5Mode) {
                const uint32_t elapsed = timer.getRaceTimeMs();
                g_lcdUi->updateCurrentLapTime(elapsed > g_lcdC5Laps.total ? elapsed - g_lcdC5Laps.total : 0);
                g_lcdUi->updateFastestLap(g_lcdC5Laps.fastest);
                g_lcdUi->updateFastest3Laps(g_lcdC5Laps.best3);
            } else {
                g_lcdUi->updateCurrentLapTime(timer.getCurrentLapTimeMs());
                g_lcdUi->updateFastestLap(timer.getFastestLapMs());
                g_lcdUi->updateFastest3Laps(timer.getFastest3ConsecutiveMs());
            }
        } else if (wasRunning && !isRunning) {
            // Just stopped - reset all timer displays
            g_lcdUi->updateRaceTime(0);
            g_lcdUi->updateCurrentLapTime(0);
            g_lcdUi->updateFastestLap(0);
            g_lcdUi->updateFastest3Laps(0);
        }
        wasRunning = isRunning;
        
#ifdef HAS_BATTERY_MONITOR
        // Update battery display every 5 seconds
        static uint32_t lastBatteryUpdate = 0;
        if (currentTimeMs - lastBatteryUpdate > 5000) {
            lastBatteryUpdate = currentTimeMs;
            uint16_t voltage = monitor.getBatteryVoltage();
            DEBUG("Battery monitor sample: %u (%.2fV)\n", voltage, voltage / 10.0f);
            g_lcdUi->setBatteryDisplay(voltage);
        }
#endif
        
        // Handle LCD button presses (reuses webserver handler logic)
        if (g_lcdUi->consumeCountdownStartRequest()) {
            // C5 gate-managed race: arm the gate countdown so the web receives
            // "starting" and the LCD's GO below starts the race through
            // completeCountdownStart().
            if (c5Mode && !c5RaceControl.requestLcdCountdownStart(0)) resyncLcdRaceState();
        }
        if (g_lcdUi->consumeCountdownCancelRequest()) {
            // The overlay may belong to an ELRS countdown armed on the gate, or
            // to one a browser is running, which stops itself on "cancelled".
            if (!c5RaceControl.cancelCountdown()) {
                if (!timer.isRaceRunning() && !c5RaceControl.status().busy) ws.notifyGateRaceState("cancelled");
                resyncLcdRaceState();
            }
        }
        if (g_lcdUi->consumeStartRequest()) {
            if (!ws.triggerStart()) resyncLcdRaceState();
        }
        if (g_lcdUi->consumeStopRequest()) {
            // Build race from timer (before stop() clears lap data); save deferred to next loop
            // so we don't hold shared SPI mutex during stop transition (avoids crash/use-after-free)
            std::vector<uint32_t> laps;
            timer.getLapTimesForSave(laps);
            if (config.getReceiverRadio() != 2 && !laps.empty()) {
                s_pendingLcdRaceSave = {};
                s_pendingLcdRaceKey = timer.getRaceKey();
                s_pendingLcdRaceSave.lapTimes = laps;
                s_pendingLcdRaceSave.fastestLap = timer.getFastestLapMs();
                s_pendingLcdRaceSave.best3LapsTotal = timer.getFastest3ConsecutiveMs();
                if (laps.size() > 1) {
                    std::vector<uint32_t> valid(laps.begin() + 1, laps.end());
                    std::sort(valid.begin(), valid.end());
                    size_t mid = valid.size() / 2;
                    s_pendingLcdRaceSave.medianLap = (valid.size() % 2 == 0) ? (uint32_t)((valid[mid - 1] + valid[mid]) / 2) : valid[mid];
                } else {
                    s_pendingLcdRaceSave.medianLap = 0;
                }
                s_pendingLcdRaceSave.name = "";
                s_pendingLcdRaceSave.tag = "";
                s_pendingLcdRaceSave.pilotName = config.getPilotName() ? config.getPilotName() : "";
                s_pendingLcdRaceSave.pilotCallsign = config.getPilotCallsign() ? config.getPilotCallsign() : "";
                s_pendingLcdRaceSave.frequency = config.getFrequency();
                s_pendingLcdRaceSave.band = "";
                s_pendingLcdRaceSave.channel = config.getChannelIndex();
                const Track track = timer.getSelectedTrack();
                s_pendingLcdRaceSave.trackId = track.trackId;
                s_pendingLcdRaceSave.trackName = track.name;
                s_pendingLcdRaceSave.totalDistance = timer.getTotalDistance();
                s_pendingLcdRaceSave.syncMode = 0;
                s_pendingLcdRaceSaveFlag = true;
            }
            ws.triggerStop();
        }
        if (g_lcdUi->consumeClearRequest()) {
            ws.triggerClearLaps();
            g_lcdUi->clearLaps();
        }
        // Sync display with web timer actions (countdown overlay, STOPPED overlay)
        auto lcdEv = ws.consumePendingLcdEvent();
        if (c5RaceControl.consumeCountdownRequest()) {
            if (g_lcdUi) g_lcdUi->requestCountdown(true);
        } else if (lcdEv == Webserver::PendingLcdEvent::Countdown) {
            g_lcdUi->requestCountdown(false);  // Web sends /timer/start separately
        } else if (lcdEv == Webserver::PendingLcdEvent::ShowFinish) {
            g_lcdUi->requestShowFinish();
        }
        
        // Handle LCD system/band/channel button presses
        int8_t systemDelta = g_lcdUi->consumeSystemDelta();
        int8_t bandDelta = g_lcdUi->consumeBandDelta();
        int8_t channelDelta = g_lcdUi->consumeChannelDelta();
        
        if (systemDelta != 0 || bandDelta != 0 || channelDelta != 0) {
            uint8_t bandIdx = config.getBandIndex();
            uint8_t channelIdx = config.getChannelIndex();
            uint8_t sys = g_currentSystem;
            if (c5Mode) {
                // C5: deltas start from the selected seat's tuned frequency.
                uint8_t selBand, selCh, selSys;
                if (g_lcdSeatBands.lookup(lcdSel, config.getC5Frequency(lcdSel), selSys, selBand, selCh)) {
                    bandIdx = selBand;
                    channelIdx = selCh;
                    sys = selSys;
                } else {
                    // Slot has no usable frequency yet (or an out-of-range one):
                    // fall back to config's band/channel, kept valid for C5.
                    lcdConfigBandChannel(c5Mode, sys, bandIdx, channelIdx);
                }
            }
            
            LcdBands::step(systemDelta, bandDelta, channelDelta, c5Mode, sys, bandIdx, channelIdx);

            uint16_t newFreq = Config::getFrequencyForBandChannel(bandIdx, channelIdx);
            if (newFreq > 0) {
                if (c5Mode) {
                    g_lcdSeatBands.remember(lcdSel, newFreq, bandIdx, channelIdx);
                    config.setC5Profile(lcdSel, newFreq, config.getC5EnterRssi(lcdSel), config.getC5ExitRssi(lcdSel));
                } else {
                    config.setBandIndex(bandIdx);
                    config.setChannelIndex(channelIdx);
                    config.setFrequency(newFreq);
                }
                g_currentSystem = sys;
                g_lcdUi->setBandChannelDisplay(sys, bandIdx, channelIdx, newFreq);
                g_lastKnownFreq = newFreq;
                ws.triggerConfigUpdated();
                DEBUG("[LCD] System/Band/Channel: sys=%d band=%d ch=%d freq=%d\n", sys, bandIdx, channelIdx, newFreq);
            }
        }
        
        // Handle LCD threshold +/- button presses
        int8_t enterDelta = g_lcdUi->consumeEnterDelta();
        int8_t exitDelta = g_lcdUi->consumeExitDelta();
        
        if (enterDelta != 0 || exitDelta != 0) {
            uint8_t enter = c5Mode ? config.getC5EnterRssi(lcdSel) : config.getEnterRssi();
            uint8_t exit_val = c5Mode ? config.getC5ExitRssi(lcdSel) : config.getExitRssi();
            const int16_t minThreshold = c5Mode ? 1 : 50;
            
            if (enterDelta != 0) {
                int16_t newEnter = (int16_t)enter + enterDelta;
                if (newEnter < minThreshold) newEnter = minThreshold;
                if (newEnter > 255) newEnter = 255;
                enter = (uint8_t)newEnter;
                // Ensure enter > exit
                if (enter <= exit_val) exit_val = enter - 1;
            }
            
            if (exitDelta != 0) {
                int16_t newExit = (int16_t)exit_val + exitDelta;
                if (newExit < minThreshold) newExit = minThreshold;
                if (newExit > 254) newExit = 254;
                exit_val = (uint8_t)newExit;
                // Ensure exit < enter
                if (exit_val >= enter) enter = exit_val + 1;
            }
            
            if (c5Mode) {
                config.setC5Profile(lcdSel, config.getC5Frequency(lcdSel), enter, exit_val);
            } else {
                config.setEnterRssi(enter);
                config.setExitRssi(exit_val);
            }
            g_lcdUi->setThresholdDisplay(enter, exit_val);
            g_lastKnownEnter = enter;
            g_lastKnownExit = exit_val;
            ws.triggerConfigUpdated();
            DEBUG("[LCD] Threshold: enter=%d exit=%d\n", enter, exit_val);
        }
        
        // Detect web-originated frequency changes and sync to LCD
        uint16_t currentFreq = c5Mode ? config.getC5Frequency(lcdSel) : config.getFrequency();
        if (currentFreq != g_lastKnownFreq) {
            g_lastKnownFreq = currentFreq;
            uint8_t bandIdx;
            uint8_t channelIdx;
            uint8_t sys;
            if (c5Mode) {
                if (!g_lcdSeatBands.lookup(lcdSel, currentFreq, sys, bandIdx, channelIdx)) {
                    lcdConfigBandChannel(c5Mode, sys, bandIdx, channelIdx);
                }
            } else {
                bandIdx = config.getBandIndex();
                channelIdx = config.getChannelIndex();
                sys = systemFromBand(bandIdx);
            }
            g_currentSystem = sys;
            g_lcdUi->setBandChannelDisplay(sys, bandIdx, channelIdx, currentFreq);
            DEBUG("[LCD] Web config sync: sys=%d band=%d ch=%d freq=%d\n", sys, bandIdx, channelIdx, currentFreq);
        }
        
        // Handle LCD countdown / overlay buzzer cues
        BuzzerCue lcdCue = g_lcdUi->consumeBuzzerCue();
        if (lcdCue != BUZZER_CUE_NONE) {
            buzzer.playCue(lcdCue);
        }
        
        // Detect web-originated threshold changes and sync to LCD
        uint8_t curEnter = c5Mode ? config.getC5EnterRssi(lcdSel) : config.getEnterRssi();
        uint8_t curExit = c5Mode ? config.getC5ExitRssi(lcdSel) : config.getExitRssi();
        if (curEnter != g_lastKnownEnter || curExit != g_lastKnownExit) {
            g_lastKnownEnter = curEnter;
            g_lastKnownExit = curExit;
            g_lcdUi->setThresholdDisplay(curEnter, curExit);
            DEBUG("[LCD] Web threshold sync: enter=%d exit=%d\n", curEnter, curExit);
        }
        
        if (ws.consumePendingClear()) {
            g_lcdUi->clearLaps();
        }
    }
#endif
    
    // ESP32-C5: the race pilot's gate crossings (c5Task finds them) become
    // laps here, one per pass so each is broadcast before the next.
    uint32_t c5CrossingUs;
    if (config.getReceiverRadio() == 2 && !timer.isLapAvailable() && c5MultiPilot.takeRaceCrossing(c5CrossingUs)) {
        // micros() to millis() by age; the two clocks wrap differently.
        timer.recordCrossing(millis() - (micros() - c5CrossingUs) / 1000u);
    }

    // Broadcast lap events to all transports (WiFi + USB)
    if (timer.isLapAvailable()) {
        uint32_t lapTime = timer.getLapTime();
        transportManager.broadcastLapEvent(lapTime);
        // C5 laps reach the goggle OSD from the detector's own lap record.
        if (config.getReceiverRadio() != 2) elrsBackpack.onSoloLap(timer.getRaceStartMs(), lapTime);

#if ENABLE_LCD_UI && defined(WAVESHARE_ESP32S3_LCD2)
        if (g_lcdUi && config.getReceiverRadio() != 2) {
            g_lcdUi->addLap(lapTime);   // C5 laps come from g_lcdC5Laps
        }
#endif

        // Keep single-receiver passes available to RotorHazard after a reconnect.
        // C5 passes come directly from C5MultiPilot.
        if (config.getReceiverRadio() != 2)
            ws.queueRhPass(0, timer.getLastCrossingAbsoluteMs(), 0);
        
#ifdef HAS_I2S_AUDIO
        // Announce lap on speaker
        audioAnnouncer.announceLap(lapTime);
#endif
        
        // If in slave mode, also send lap to master
        ws.sendLapToMaster(lapTime);
    }
    
#ifdef HAS_I2S_AUDIO
    // Drive non-blocking audio playback
    audioAnnouncer.handleAudio();
#endif
    
#ifdef FPVGATE_ETH_W5500
    ethnet_update(currentTimeMs);
#ifdef FPVGATE_USB_NET
    // USB networking only while Ethernet is unplugged. At boot the link gets
    // until ETHNET_USB_WAIT_MS to come up first.
    if (ethnet_link_up() || currentTimeMs >= ETHNET_USB_WAIT_MS) usbnet_set_active(!ethnet_link_up());
#endif
#endif

    // WiFi mode - original behavior (RotorHazard mode disabled)
    ElegantOTA.loop();
    
    // Initialize SD card after boot (deferred to prevent watchdog timeout)
    // At 2s; "Booting" overlay is shown until this block finishes, then user can interact
    // Retry automatically because SD initialization can fail transiently at boot.
    bool shouldAttemptInitialSdInit = !sdInitAttempted && currentTimeMs > 2000;
    bool shouldAttemptSdRetry =
        sdInitAttempted &&
        !storage.usesSD() &&
        sdInitAttempts < SD_INIT_MAX_ATTEMPTS &&
        (currentTimeMs - sdLastInitAttemptMs) >= SD_INIT_RETRY_INTERVAL_MS;

    const bool manualSdRetry = ws.takeSdMountRetry();
    const bool sdRetryBusy = timer.isRaceRunning() || c5RaceControl.status().running || c5Link.updating();
    if (manualSdRetry && sdRetryBusy) ws.finishSdMountRetry(false, true);
    if (!sdRetryBusy && (shouldAttemptInitialSdInit || shouldAttemptSdRetry || manualSdRetry)) {
        sdInitAttempted = true;
        sdLastInitAttemptMs = currentTimeMs;
        if (sdInitAttempts < SD_INIT_MAX_ATTEMPTS) ++sdInitAttempts;

        if (sdInitAttempts == 1) {
            DEBUG("\n=== Deferred SD card initialization ===\n");
        } else {
            DEBUG("\n=== Deferred SD card re-initialization (attempt %u/%u) ===\n", sdInitAttempts, SD_INIT_MAX_ATTEMPTS);
        }
        
        const bool previouslyMounted = storage.isSDAvailable();
        const bool mounted = storage.initSDDeferred();
        if (mounted) {
            DEBUG("SD card ready!\n");
            if (!previouslyMounted) onSdCardReady();
        } else {
            DEBUG("SD card not available - using LittleFS only\n");
            if (sdInitAttempts < SD_INIT_MAX_ATTEMPTS) {
                DEBUG("Will retry SD card initialization in %u seconds\n", SD_INIT_RETRY_INTERVAL_MS / 1000);
            } else {
                DEBUG("SD card init retries exhausted - staying on LittleFS\n");
                if (!storage.usesSD()) startHistoryIndexTask();   // list the races kept on LittleFS
            }
        }
        if (manualSdRetry) ws.finishSdMountRetry(mounted);
    } else if (!sdRetryBusy && !ws.sdSetupActive() && storage.serviceSD(currentTimeMs)) {
        onSdCardReady();
    }
#if ENABLE_LCD_UI && defined(WAVESHARE_ESP32S3_LCD2)
    // Boot overlay runs *after* the SD block in the loop, so we only reach this once the SD init has run (or is blocking).
    // Use absolute time: clear 2.5s after boot so we fire the first time we get here after that (no relative 2000ms wait).
    // Dismiss boot overlay only when both SD init and WiFi services are ready, plus 500ms settle
    static bool bootCompleteSent = false;
    static uint32_t bootReadyAtMs = 0;
    if (!bootCompleteSent && sdInitAttempted && ws.isServicesStarted()) {
        if (bootReadyAtMs == 0) bootReadyAtMs = currentTimeMs;
        if ((currentTimeMs - bootReadyAtMs) >= 500) {
            if (g_lcdUi) g_lcdUi->setBootComplete();
            bootCompleteSent = true;
            DEBUG("\n=== Boot complete (overlay dismissed) ===\n");
        }
    }
#endif
    
    /* DISABLED: RotorHazard mode loop
    if (currentMode == MODE_WIFI) {
        // WiFi mode - original behavior
        ElegantOTA.loop();
        
        // ... SD card initialization code ...
    } else {
        // RotorHazard mode - run node protocol
        nodeMode.process();
        
        // Still update hardware (LED, buzzer) but NOT web server
        buzzer.handleBuzzer(currentTimeMs);
        led.handleLed(currentTimeMs);
#ifdef ESP32S3
        rgbLed.handleRgbLed(currentTimeMs);
#endif
        rx.handleFrequencyChange(currentTimeMs, config.getFrequency());
        monitor.checkBatteryState(currentTimeMs, config.getAlarmThreshold());
    }
    */
}
