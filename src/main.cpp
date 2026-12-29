#include <Arduino.h>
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

// Deferred race save: avoid holding SPI mutex during stop transition (SD + LCD share bus)
static RaceSession s_pendingLcdRaceSave;
static bool s_pendingLcdRaceSaveFlag = false;

// System definitions: { firstBandIdx, bandCount }
static const struct { uint8_t first; uint8_t count; } g_systemBands[] = {
    { 0, 6 },   // Analog: bands 0-5
    { 6, 8 },   // DJI: bands 6-13
    { 14, 4 },  // HDZero: bands 14-17
    { 18, 4 },  // WalkSnail: bands 18-21
};
static const uint8_t LCD_NUM_SYSTEMS = 4;

// Derive system index from band index
static uint8_t systemFromBand(uint8_t bandIdx) {
    if (bandIdx < 6) return 0;
    if (bandIdx < 14) return 1;
    if (bandIdx < 18) return 2;
    if (bandIdx < 22) return 3;
    return 0;
}

// Count available (non-zero freq) channels for a band
static uint8_t countAvailableChannels(uint8_t bandIdx) {
    uint8_t count = 0;
    for (uint8_t i = 0; i < 8; i++) {
        if (Config::getFrequencyForBandChannel(bandIdx, i) > 0) count++;
    }
    return count;
}

// Get next available channel index (skipping 0-freq entries)
static uint8_t nextAvailableChannel(uint8_t bandIdx, uint8_t currentCh, int8_t delta) {
    for (uint8_t i = 0; i < 8; i++) {
        currentCh = (currentCh + 8 + delta) % 8;
        if (Config::getFrequencyForBandChannel(bandIdx, currentCh) > 0) return currentCh;
    }
    return 0;
}

// C5 seats only tune C5_MIN_MHZ..C5_MAX_MHZ; RX5808 has no such limit.
static bool lcdFreqUsable(uint16_t freq, bool c5Mode) {
    if (freq == 0) return false;
    if (c5Mode) return freq >= C5_MIN_MHZ && freq <= C5_MAX_MHZ;
    return true;
}

// First usable channel in a band, or 8 when the band has none.
static uint8_t firstLCDChannel(uint8_t bandIdx, bool c5Mode) {
    for (uint8_t i = 0; i < 8; i++) {
        if (lcdFreqUsable(Config::getFrequencyForBandChannel(bandIdx, i), c5Mode)) return i;
    }
    return 8;
}

// Next usable channel in a band stepping by delta (wrapping), or 0 when none.
// RX5808 keeps the exact original nextAvailableChannel() behaviour.
static uint8_t nextLCDChannel(uint8_t bandIdx, uint8_t currentCh, int8_t delta, bool c5Mode) {
    if (!c5Mode) return nextAvailableChannel(bandIdx, currentCh, delta);
    for (uint8_t i = 0; i < 8; i++) {
        currentCh = (uint8_t)((currentCh + 8 + delta) % 8);
        if (lcdFreqUsable(Config::getFrequencyForBandChannel(bandIdx, currentCh), c5Mode)) return currentCh;
    }
    return 0;
}

// First usable band of a system, or 0xFF when the system has none.
static uint8_t firstLCDBand(uint8_t sys, bool c5Mode) {
    uint8_t first = g_systemBands[sys].first;
    uint8_t count = g_systemBands[sys].count;
    for (uint8_t i = 0; i < count; i++) {
        uint8_t b = (uint8_t)(first + i);
        if (firstLCDChannel(b, c5Mode) < 8) return b;
    }
    return 0xFF;
}

// Next usable band within a system (wrapping, stepping by delta), or 0xFF when
// the whole system has no usable band.
static uint8_t nextLCDBand(uint8_t sys, uint8_t bandIdx, int8_t delta, bool c5Mode) {
    uint8_t first = g_systemBands[sys].first;
    uint8_t count = g_systemBands[sys].count;
    int16_t local = (int16_t)(bandIdx - first) + delta;
    local %= (int16_t)count;
    if (local < 0) local += count;
    int16_t step = (delta < 0) ? -1 : 1;
    for (uint8_t i = 0; i < count; i++) {
        uint8_t b = (uint8_t)(first + local);
        if (firstLCDChannel(b, c5Mode) < 8) return b;
        local = (int16_t)((local + step + count) % count);
    }
    return 0xFF;
}

// First system at/after startSys (stepping by delta, wrapping) with a usable band.
static uint8_t findSystemWithLCDBand(uint8_t startSys, int8_t delta, bool c5Mode) {
    int16_t step = (delta < 0) ? -1 : 1;
    uint8_t sys = startSys;
    for (uint8_t i = 0; i < LCD_NUM_SYSTEMS; i++) {
        if (firstLCDBand(sys, c5Mode) != 0xFF) return sys;
        sys = (uint8_t)((sys + LCD_NUM_SYSTEMS + step) % LCD_NUM_SYSTEMS);
    }
    return 0xFF;
}

// Map a frequency to the first matching (system, band, channel) in the 22x8
// band table. First match wins (analog bands first), matching config's lookup.
static bool lcdLookupBandChannel(uint16_t freq, bool c5Mode, uint8_t& sys, uint8_t& bandIdx, uint8_t& channelIdx) {
    if (!lcdFreqUsable(freq, c5Mode)) return false;
    for (uint8_t b = 0; b < 22; b++) {
        for (uint8_t c = 0; c < 8; c++) {
            if (Config::getFrequencyForBandChannel(b, c) == freq) {
                sys = systemFromBand(b);
                bandIdx = b;
                channelIdx = c;
                return true;
            }
        }
    }
    return false;
}

// Fallback for a seat with no usable frequency: config's band/channel, nudged to
// the band's first usable channel when the stored channel is out of range (C5).
static void lcdConfigBandChannel(bool c5Mode, uint8_t& sys, uint8_t& bandIdx, uint8_t& channelIdx) {
    bandIdx = config.getBandIndex();
    channelIdx = config.getChannelIndex();
    if (c5Mode && !lcdFreqUsable(Config::getFrequencyForBandChannel(bandIdx, channelIdx), c5Mode)) {
        uint8_t firstCh = firstLCDChannel(bandIdx, c5Mode);
        if (firstCh < 8) channelIdx = firstCh;
    }
    sys = systemFromBand(bandIdx);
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
                c5Link.begin(&config, &Serial1, C5_UART_RX_PIN, C5_UART_TX_PIN);
                c5MultiPilot.begin(&config, &c5Link);
            }
            // A backlog after a stall is read a piece at a time, with lap
            // detection draining the sample queues in between.
            bool more;
            do {
                more = c5Link.poll(nowMs);
                c5MultiPilot.update(nowMs);
            } while (more);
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

static void onSdCardReady() {
    // Ensure SD has required directories (they were created on LittleFS at boot, before SD mounted)
    DEBUG("Creating SD folders: /races, /tracks, /tracks/images\n");
    storage.mkdir("/races");
    storage.mkdir("/tracks");
    storage.mkdir("/tracks/images");
    DEBUG("SD folders ready\n");

    raceRssiRecorder.cleanupOrphans();
    // Reload races from SD now that backend is available
    raceHistory.loadRaces();
    DEBUG("Race history reloaded after SD mount (%u races)\n", (unsigned)raceHistory.getRaceCount());

#ifdef HAS_I2S_AUDIO
    // Initialize speaker audio (requires SD card)
    audioAnnouncer.init(&config, &storage);
#endif
    
    // Try to restore config from SD backup if EEPROM was invalid
    // (This handles the case where config was reset to defaults during boot)
    DEBUG("Checking for config backup on SD card...\n");
    if (config.loadFromSD()) {
        DEBUG("Config restored from SD backup after SD mount\n");
        // Re-check WiFi mode - if SSID was restored, switch to STA
        ws.recheckWifiMode();
    }
    
    // Migrate sounds from LittleFS to SD card
    if (storage.migrateSoundsToSD()) {
        DEBUG("Sound files migrated successfully!\n");
        DEBUG("Recommend: delete /sounds from LittleFS to reclaim space\n");
    }
    
    // Reload race history from SD card
    if (raceHistory.loadRaces()) {
        DEBUG("Race history reloaded from SD card, %d races available\n", raceHistory.getRaceCount());
    } else {
        DEBUG("Race history reload from SD card failed\n");
    }
    
    // Reload tracks from SD card
    if (trackManager.loadTracks()) {
        DEBUG("Tracks reloaded from SD card, %d tracks available\n", trackManager.getTrackCount());
        
        // Reload selected track if tracks are enabled
        if (config.getTracksEnabled() && config.getSelectedTrackId() != 0) {
            Track* selectedTrack = trackManager.getTrackById(config.getSelectedTrackId());
            if (selectedTrack) {
                timer.setTrack(selectedTrack);
                DEBUG("Selected track reloaded: %s\n", selectedTrack->name.c_str());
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
                DEBUG("QMI8658 IMU not found — continuing without it\n");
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
    timer.setRssiRecorder(&raceRssiRecorder);
    
    // Initialize track manager
    if (trackManager.init(&storage)) {
        DEBUG("Track manager initialized, %d tracks loaded\n", trackManager.getTrackCount());
    } else {
        DEBUG("Track manager initialization failed\n");
    }
    
    // Load selected track if tracks are enabled
    if (config.getTracksEnabled() && config.getSelectedTrackId() != 0) {
        Track* selectedTrack = trackManager.getTrackById(config.getSelectedTrackId());
        if (selectedTrack) {
            timer.setTrack(selectedTrack);
            DEBUG("Selected track loaded: %s\n", selectedTrack->name.c_str());
        }
    }
    
    // Initialize webhook manager and load webhooks from config
    webhookManager.setEnabled(config.getWebhooksEnabled());
    for (uint8_t i = 0; i < config.getWebhookCount(); i++) {
        const char* ip = config.getWebhookIP(i);
        if (ip) {
            webhookManager.addWebhook(ip);
            DEBUG("Loaded webhook: %s\n", ip);
        }
    }

    // Before the web server: its Wi-Fi setup depends on the backpack settings.
    elrsBackpack.begin(&config, &timer, &c5RaceControl);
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
    esp_err_t usbNetResult = usbnet_begin();
    usbnet_boot_mark(USBNET_BOOT_USBNET_RETURNED);
    DEBUG("USB networking: %s (http://192.168.7.1/)\n", esp_err_to_name(usbNetResult));
#endif
#ifdef FPVGATE_ETH_W5500
    DEBUG("Ethernet: %s (DHCP, else http://192.168.8.1/)\n", esp_err_to_name(ethnet_begin()));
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
        c5Link.begin(&config, &Serial1, C5_UART_RX_PIN, C5_UART_TX_PIN);
        c5MultiPilot.begin(&config, &c5Link);
        startC5Task();
        config.setWriteHooks([]() -> bool {
            if (c5RaceControl.status().running) return false;
            return c5Link.pauseForStorage();
        }, []() { c5Link.resumeAfterStorage(); });
    }
}

#ifdef ENABLE_POWER_SWITCH
#if defined(WAVESHARE_ESP32S3_LCD2) && defined(LCD_BACKLIGHT)
static void shutdownForDeepSleep() {
#if ENABLE_LCD_UI
    if (s_pendingLcdRaceSaveFlag) {
        s_pendingLcdRaceSaveFlag = false;
        raceHistory.saveRace(s_pendingLcdRaceSave);
    }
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
    // PNP high-side: HIGH turns transistor off — remove VCC from RX5808 (lower deep-sleep drain).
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
    if (sdInitAttempted) eventDirector.update();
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
    
#if ENABLE_LCD_UI && defined(WAVESHARE_ESP32S3_LCD2)
    // Feed live RSSI and timing data to LCD UI
    if (g_lcdUi) {
        // Deferred race save from previous LCD Stop (runs one loop later to avoid holding SPI during stop)
        if (s_pendingLcdRaceSaveFlag) {
            s_pendingLcdRaceSaveFlag = false;
            raceHistory.saveRace(s_pendingLcdRaceSave);
        }
        const bool c5Mode = (config.getReceiverRadio() == 2);
        uint8_t lcdSel = 0;
        if (c5Mode) {
            // The grid/tile selection drives the racing/calib/pilot tabs and edits.
            lcdSel = g_lcdUi->selectedPilot();
            if (lcdSel > 7) lcdSel = 7;
            uint16_t scaled = c5MultiPilot.rssi(lcdSel) / 4;
            if (scaled > 255) scaled = 255;
            g_lcdUi->updateRSSI((uint8_t)scaled);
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
                if (!lcdLookupBandChannel(selFreq, c5Mode, selSys, selBand, selCh)) {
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
            g_lcdUi->updateCurrentLapTime(timer.getCurrentLapTimeMs());
            g_lcdUi->updateFastestLap(timer.getFastestLapMs());
            g_lcdUi->updateFastest3Laps(timer.getFastest3ConsecutiveMs());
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
            if (c5Mode) c5RaceControl.requestLcdCountdownStart(0);
        }
        if (g_lcdUi->consumeCountdownCancelRequest()) {
            if (c5Mode) c5RaceControl.cancelLcdCountdown();
        }
        if (g_lcdUi->consumeStartRequest()) {
            if (!ws.triggerStart()) g_lcdUi->notifyRaceCleared();
        }
        if (g_lcdUi->consumeStopRequest()) {
            // Build race from timer (before stop() clears lap data); save deferred to next loop
            // so we don't hold shared SPI mutex during stop transition (avoids crash/use-after-free)
            std::vector<uint32_t> laps;
            timer.getLapTimesForSave(laps);
            if (config.getReceiverRadio() != 2 && !laps.empty()) {
                s_pendingLcdRaceSave = {};
                s_pendingLcdRaceSave.timestamp = (uint32_t)time(nullptr);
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
                Track* tr = timer.getSelectedTrack();
                s_pendingLcdRaceSave.trackId = tr ? tr->trackId : 0;
                s_pendingLcdRaceSave.trackName = tr ? tr->name : "";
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
                if (lcdLookupBandChannel(config.getC5Frequency(lcdSel), c5Mode, selSys, selBand, selCh)) {
                    bandIdx = selBand;
                    channelIdx = selCh;
                    sys = selSys;
                } else {
                    // Slot has no usable frequency yet (or an out-of-range one):
                    // fall back to config's band/channel, kept valid for C5.
                    lcdConfigBandChannel(c5Mode, sys, bandIdx, channelIdx);
                }
            }
            
            if (systemDelta != 0) {
                // Change system, reset to first usable band and first usable channel
                sys = (sys + LCD_NUM_SYSTEMS + systemDelta) % LCD_NUM_SYSTEMS;
                if (c5Mode) {
                    // C5: skip systems that have no usable band at all.
                    uint8_t validSys = findSystemWithLCDBand(sys, systemDelta, c5Mode);
                    if (validSys != 0xFF) sys = validSys;
                }
                g_currentSystem = sys;
                uint8_t firstBand = firstLCDBand(sys, c5Mode);
                bandIdx = (firstBand != 0xFF) ? firstBand : g_systemBands[sys].first;
                channelIdx = 0;
                uint8_t firstCh = firstLCDChannel(bandIdx, c5Mode);
                if (firstCh < 8) channelIdx = firstCh;
            }
            
            if (bandDelta != 0) {
                uint8_t nextBand = nextLCDBand(sys, bandIdx, bandDelta, c5Mode);
                if (nextBand == 0xFF) {
                    // No usable band in this system: move to the next system.
                    int8_t step = (bandDelta < 0) ? -1 : 1;
                    uint8_t nextSys = findSystemWithLCDBand((uint8_t)((sys + LCD_NUM_SYSTEMS + step) % LCD_NUM_SYSTEMS), step, c5Mode);
                    if (nextSys != 0xFF) {
                        sys = nextSys;
                        uint8_t firstBand = firstLCDBand(sys, c5Mode);
                        nextBand = (firstBand != 0xFF) ? firstBand : g_systemBands[sys].first;
                    } else {
                        nextBand = bandIdx;
                    }
                }
                bandIdx = nextBand;
                // Reset to first usable channel when band changes
                channelIdx = 0;
                uint8_t firstCh = firstLCDChannel(bandIdx, c5Mode);
                if (firstCh < 8) channelIdx = firstCh;
            }
            
            if (channelDelta != 0) {
                channelIdx = nextLCDChannel(bandIdx, channelIdx, channelDelta, c5Mode);
            }
            
            uint16_t newFreq = Config::getFrequencyForBandChannel(bandIdx, channelIdx);
            if (newFreq > 0) {
                if (c5Mode) {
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
                if (!lcdLookupBandChannel(currentFreq, c5Mode, sys, bandIdx, channelIdx)) {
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
        
        // Forward web-originated laps and clears to LCD
        uint32_t webLap;
        if (ws.consumePendingLap(webLap)) {
            timer.addManualLap(webLap);  // Update LapTimer state
            g_lcdUi->addLap(webLap);     // Update LCD display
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

#if ENABLE_LCD_UI && defined(WAVESHARE_ESP32S3_LCD2)
        if (g_lcdUi) {
            g_lcdUi->addLap(lapTime);
        }
#endif

        // Report the crossing to a linked RotorHazard plugin as an event (the
        // C5's passes go straight from C5MultiPilot).
        if (ws.rhLinked(millis()) && config.getReceiverRadio() != 2)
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
    
    // Process queued webhooks (non-blocking)
    webhookManager.process();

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
        !storage.isSDAvailable() &&
        sdInitAttempts < SD_INIT_MAX_ATTEMPTS &&
        (currentTimeMs - sdLastInitAttemptMs) >= SD_INIT_RETRY_INTERVAL_MS;

    if (shouldAttemptInitialSdInit || shouldAttemptSdRetry) {
        sdInitAttempted = true;
        sdLastInitAttemptMs = currentTimeMs;
        sdInitAttempts++;

        if (sdInitAttempts == 1) {
            DEBUG("\n=== Deferred SD card initialization ===\n");
        } else {
            DEBUG("\n=== Deferred SD card re-initialization (attempt %u/%u) ===\n", sdInitAttempts, SD_INIT_MAX_ATTEMPTS);
        }
        
        if (storage.initSDDeferred()) {
            DEBUG("SD card ready!\n");
            onSdCardReady();
        } else {
            DEBUG("SD card not available - using LittleFS only\n");
            if (sdInitAttempts < SD_INIT_MAX_ATTEMPTS) {
                DEBUG("Will retry SD card initialization in %u seconds\n", SD_INIT_RETRY_INTERVAL_MS / 1000);
            } else {
                DEBUG("SD card init retries exhausted - staying on LittleFS\n");
            }
        }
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
