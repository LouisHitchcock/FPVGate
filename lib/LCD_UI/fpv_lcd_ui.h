#pragma once

#include <lvgl.h>
#include <Arduino.h>
#include <Arduino_GFX_Library.h>
#include "buzzer.h"
#include "CST820.h"

// LCD UI class matching StarForge display implementation
class FpvLcdUI {
public:
    FpvLcdUI();
    ~FpvLcdUI();
    bool begin();

    // FreeRTOS task entry
    static void uiTask(void* parameter);

    // One pass of the UI task loop: cross-core updates, overlay ticks, LVGL timer handler,
    // portrait rotation, pending full-screen invalidation and display blit.
    // The host simulator / tests can drive the UI by calling this directly.
    void uiTick();

    // Active page mapped from the real tabview tab: "racing" | "pilots" | "pilot" | "calib" | "system"
    const char* screenName() const;
    bool countdownActive() const { return _countdownActive; }
    bool finishActive() const { return _finishActive; }
    bool bootOverlayActive() const { return _bootOverlayActive; }

    // Pilots grid page (8 seats). Thread-safe: called from the main task, applied in uiTick().
    // count is clamped to 1..8, selected is clamped to < count. Names are copied into fixed
    // buffers (ASCII only; empty name -> "P<n>").
    void updatePilotGrid(const uint8_t* rssi, const uint16_t* laps, const uint16_t* mhz,
                         const char* const* names, uint8_t count, uint8_t selected);
    // Callback invoked from the UI task when a pilot tile is tapped (seat 0..7).
    void setPilotSelectCallback(void (*cb)(uint8_t seat));
    // Volatile-safe read of _selected_pilot (0..7).
    uint8_t selectedPilot() const { return (uint8_t)_selected_pilot; }

    // Data update methods
    void updateRSSI(uint8_t rssi);
    void addLap(uint32_t lapTimeMs);  // Thread-safe: called from loop() on core 1
    void clearLaps();                  // Thread-safe: called from loop() on core 1
    
    // Button action polling (read from main loop on core 1)
    bool consumeStartRequest();
    bool consumeStopRequest();
    bool consumeClearRequest();
    
    // System/band/channel button polling (read from main loop on core 1)
    int8_t consumeSystemDelta();   // Returns +1, -1, or 0
    int8_t consumeBandDelta();     // Returns +1, -1, or 0
    int8_t consumeChannelDelta();  // Returns +1, -1, or 0
    
    // Threshold button polling (read from main loop on core 1)
    int8_t consumeEnterDelta();    // Returns +5, -5, or 0
    int8_t consumeExitDelta();     // Returns +5, -5, or 0
    
    // Buzzer cue request (read from main loop on core 1)
    BuzzerCue consumeBuzzerCue();  // BUZZER_CUE_NONE if none pending
    
    // Thread-safe display update (called from main loop on core 1)
    void setBandChannelDisplay(uint8_t systemIdx, uint8_t bandIdx, uint8_t channelIdx, uint16_t freqMhz);
    void setThresholdDisplay(uint8_t enterRssi, uint8_t exitRssi);
    void setBatteryDisplay(uint16_t voltage);  // Voltage in tenths of volts (e.g. 42 = 4.2V)
    /** Core 1: WiFi on/off state for the persistent top status bar (LCD task applies). */
    void setStatusBarIndicators(bool wifiEnabled);
    
    void updateBandChannel(uint8_t band, uint8_t channel);
    void updateFrequency(uint16_t freq);
    void updateThreshold(uint8_t enter_rssi, uint8_t exit_rssi);
    void updateLapTimes(float* lapTimes, uint8_t lapCount);
    void updateBattery(uint8_t percentage, float voltage);
    void updateStatus(const char* status);
    void updateRaceTime(uint32_t raceTimeMs);     // Update total race time
    void updateCurrentLapTime(uint32_t lapTimeMs); // Update current lap time
    void updateFastestLap(uint32_t lapTimeMs);     // Update fastest lap display
    void updateFastest3Laps(uint32_t totalTimeMs); // Update best 3 consecutive

    /** Call from main (core 1) when SD init and bootstrap are done; dismisses "Booting" overlay. */
    void setBootComplete();

#if defined(WAVESHARE_ESP32S3_LCD2)
    /** QMI8658 for portrait 0°/180° auto-rotate; call after IMU begin() and LCD begin(). */
    void setImu(class Qmi8658* imu);
    /** Core 1: true once when user tapped Sleep in System Settings (same deep sleep as power button). */
    bool consumeDeepSleepRequest();
#endif

#if defined(BOARD_ESP32_S3_TOUCH)
    /** ST7789 DISPOFF+SLPIN; CST816D touch sleep. Call before ESP deep sleep (after SD unmount). */
    void prepareHardwareForDeepSleep();
#endif

    /** Request countdown overlay (e.g. from web). Safe to call from any core. triggerStartOnComplete: if false, countdown is visual-only and does not call triggerStart() when done. */
    void requestCountdown(bool triggerStartOnComplete = true);
    /** Request STOPPED overlay (e.g. from web). Safe to call from any core. */
    void requestShowFinish();
    /** Core 1: true once when the START button began the LCD countdown (arm a C5 countdown session). */
    bool consumeCountdownStartRequest();
    /** Core 1: true once when the LCD countdown was cancelled from the LCD (STOP before GO). */
    bool consumeCountdownCancelRequest();
    /** External race state (web / C5 gate): sync the Racing buttons + overlays. Safe from any core. */
    void notifyRaceStarted();
    void notifyRaceStopped();
    void notifyRaceCleared();
    /** Update the pre-race countdown style (0 = classic "Less than 5", 1 = visible 10s). Safe from any core. */
    void setCountdownMode(uint8_t mode) { _countdownMode = (mode <= 1) ? mode : 1; }

private:
    // Display hardware
#if defined(BOARD_ESP32_S3_TOUCH)
    Arduino_DataBus* bus;
    Arduino_GFX* gfx;
    CST820* touch;
#endif

    // LVGL display buffer and driver
    static lv_disp_draw_buf_t s_drawBuf;
#if defined(BOARD_ESP32_S3_TOUCH)
    static lv_color_t* s_buf;  // Dynamically allocated full-screen buffer
#else
    static lv_color_t s_buf[240 * 60]; // 60-line buffer
#endif
    static lv_disp_drv_t s_dispDrv;
    static lv_indev_drv_t s_indevDrv;

#if defined(WAVESHARE_ESP32S3_LCD2)
    class Qmi8658* _imu = nullptr;
    volatile bool _deepSleepRequested = false;
    bool _portraitUpsideDown = false;
    uint8_t _orientCandidate = 0xFF;
    uint32_t _orientStableSince = 0;
    uint32_t _lastOrientPollMs = 0;
    void pollPortraitAutoRotate();
    void applyPortraitRotation(bool upsideDown);
#endif

    // Tabview and tabs. Tab order: racing 0, pilots 1, pilot 2, calib 3, system 4.
    enum {
        TAB_RACING = 0,
        TAB_PILOTS = 1,
        TAB_PILOT  = 2,
        TAB_CALIB  = 3,
        TAB_SYSTEM = 4,
        TAB_COUNT  = 5
    };
    lv_obj_t* tabview;
    lv_obj_t* tab_racing;
    lv_obj_t* tab_pilots;
    lv_obj_t* tab_pilot;
    lv_obj_t* tab_calib;
    lv_obj_t* tab_system;
    
    // UI objects - main elements
    lv_obj_t* rssi_label;
    lv_obj_t* rssi_chart;
    lv_chart_series_t* rssi_series;
    lv_obj_t* rssi_enter_line;         // Racing tab enter threshold line
    lv_obj_t* rssi_exit_line;          // Racing tab exit threshold line
    lv_point_t rssi_enter_points[2];   // Line endpoints for racing enter threshold
    lv_point_t rssi_exit_points[2];    // Line endpoints for racing exit threshold
    lv_obj_t* lap_count_label;
    lv_obj_t* status_label;
    lv_obj_t* battery_label;
    lv_obj_t* battery_icon;
    lv_obj_t* status_wifi_label;
    volatile bool _pendingWifiEnabled;
    volatile bool _statusBarDirty;
    
    // Race timing displays
    lv_obj_t* race_time_label;      // Total race time
    lv_obj_t* current_lap_label;    // Current lap time
    lv_obj_t* fastest_lap_label;    // Fastest single lap
    lv_obj_t* fastest_3_label;      // Fastest 3 consecutive laps
    
    // Calibration tab elements
    lv_obj_t* calib_rssi_label;
    lv_obj_t* calib_chart;
    lv_chart_series_t* calib_series;
    lv_obj_t* calib_enter_line;
    lv_obj_t* calib_exit_line;
    lv_obj_t* calib_enter_value;
    lv_obj_t* calib_exit_value;
    lv_point_t calib_enter_points[2];  // Line endpoints for enter threshold
    lv_point_t calib_exit_points[2];   // Line endpoints for exit threshold
    
    // Control buttons
    lv_obj_t* start_btn;
    lv_obj_t* stop_btn;
    lv_obj_t* clear_btn;
    lv_obj_t* mode_btn;
    
    // Settings controls
    lv_obj_t* system_label;
    lv_obj_t* band_label;
    lv_obj_t* channel_label;
    lv_obj_t* freq_label;
    lv_obj_t* threshold_label;
    lv_obj_t* threshold_enter_label;
    lv_obj_t* threshold_exit_label;
    lv_obj_t* brightness_slider;
    lv_obj_t* brightness_label;
    lv_obj_t* battery_voltage_label;  // System tab voltage display
    
    // Lap times display (full list for current race, up to 10 laps)
    lv_obj_t* lap_times_box;
    static const uint8_t LAP_TIMES_LABELS = 10;
    lv_obj_t* lap_times_labels[10];

    // === Pilots grid page (tab 1): 8 pre-created tiles in a 2-column grid ===
    static const uint8_t PILOT_COUNT_MAX = 8;
    static const uint8_t PILOT_NAME_BUF = 21;           // cross-core name buffer (20 chars + NUL)
    static const uint8_t PILOT_NAME_DISPLAY_MAX = 12;   // characters kept in a tile label
    lv_obj_t* pilot_tiles[PILOT_COUNT_MAX];
    lv_obj_t* pilot_name_labels[PILOT_COUNT_MAX];
    lv_obj_t* pilot_rssi_labels[PILOT_COUNT_MAX];
    lv_obj_t* pilot_rssi_bars[PILOT_COUNT_MAX];
    lv_obj_t* pilot_meta_labels[PILOT_COUNT_MAX];

    // Cross-core pending grid data (written from the main task via updatePilotGrid)
    char _pendingPilotNames[PILOT_COUNT_MAX][PILOT_NAME_BUF];
    volatile uint8_t _pendingPilotRssi[PILOT_COUNT_MAX];
    volatile uint16_t _pendingPilotLaps[PILOT_COUNT_MAX];
    volatile uint16_t _pendingPilotMhz[PILOT_COUNT_MAX];
    volatile uint8_t _pendingPilotCount;
    volatile uint8_t _pendingPilotSelected;
    volatile bool _pilotGridDirty;

    // UI-task applied state (doubles as the repaint-throttle cache)
    char _appliedPilotNames[PILOT_COUNT_MAX][PILOT_NAME_DISPLAY_MAX + 1];
    uint8_t _appliedPilotRssi[PILOT_COUNT_MAX];
    uint16_t _appliedPilotLaps[PILOT_COUNT_MAX];
    uint16_t _appliedPilotMhz[PILOT_COUNT_MAX];
    uint8_t _appliedPilotRssiColor[PILOT_COUNT_MAX];   // 0 = green, 1 = orange (threshold)
    uint8_t _appliedPilotBorder[PILOT_COUNT_MAX];      // 0 = normal, 1 = selected, 0xFF = unknown
    uint8_t _appliedPilotCount;
    volatile uint8_t _selected_pilot;
    void (*_pilotSelectCallback)(uint8_t seat);

    // Pilot tile tap tracking (UI task only)
    bool _pilotTapValid;
    uint8_t _pilotTapSeat;
    lv_point_t _pilotTapStart;

    // Own page swipe tracker (replaces tabview's native horizontal drag scrolling; UI task only)
    lv_point_t _swipe_start_;
    bool _swipe_down_;
    bool _swipe_done_;
    // Any drag >= TAP_SLOP_PX (either axis, any direction) latches this so the release never
    // counts as a tap/click (e.g. vertical drag starting on a button on a non-scrolling page).
    bool _tap_cancelled_;
    static const int16_t SWIPE_THRESHOLD_PX = 24;
    static const int16_t TAP_SLOP_PX = 16;

    // Set on active-page / overlay / rotation changes; uiTick() clears it and invalidates the
    // screen after lv_timer_handler() (between LVGL passes) so an invalidation is never lost.
    volatile bool _repaint_pending_;
    
    // Countdown overlay
    lv_obj_t* countdown_overlay;
    lv_obj_t* countdown_label;
    lv_obj_t* countdown_hint_label;  // "Tap to cancel" hint; child of countdown_overlay
    bool _countdownActive;
    int _countdownValue;
    uint32_t _countdownStartTime;
    bool _countdownTriggersStart;  // If true, set _startRequested when countdown completes (LCD button); if false, visual-only (web)
    bool _startingInFivePlayed;    // One-shot: "starting in less than 5" only at 5s mark
    int _lastBeepValue;
    // Pre-race countdown style (written from core 1, read by UI task on core 0):
    // 0 = classic "Less than 5" (audio + random 5-9s "ARM QUAD" then GO), 1 = visible 10..1..GO
    volatile uint8_t _countdownMode = 1;
    // Mode-0 bookkeeping: total length of the ARM QUAD window (5000 + random 0-4000 ms)
    uint32_t _countdownMode0DurationMs = 0;
    bool _countdownMode0FivePlayed = false;
    static const uint32_t COUNTDOWN_INTERVAL = 1000;  // 1 second per number
    
    // Finish overlay  
    lv_obj_t* finish_overlay;
    lv_obj_t* finish_label;
    bool _finishActive;
    uint32_t _finishStartTime;
    static const uint32_t FINISH_DISPLAY_DURATION = 2000;  // Show for 2 seconds

    // Boot overlay (shown until setBootComplete(); written from main, read by UI task)
    lv_obj_t* boot_overlay;
    lv_obj_t* boot_title_label;  // "FPVGate"
    lv_obj_t* boot_label;       // "Booting..."
    volatile bool _bootComplete;
    bool _bootOverlayActive;
    
    // Touch and dimming
    uint32_t _lastTouchTime;
    bool _screenDimmed;
    uint8_t _userBrightness;
    
    // Cross-core RSSI feed (written from loop() on core 1, read by UI task on core 0)
    volatile uint8_t _pendingRssi;
    
    // Cross-core button flags (written from UI task on core 0, read by loop() on core 1)
    volatile bool _startRequested;
    volatile bool _stopRequested;
    volatile bool _clearRequested;

    // Cross-core display requests (written by main/webserver, read by UI task on core 0)
    volatile bool _requestCountdown;
    volatile bool _requestCountdownTriggerStart;
    volatile bool _requestShowFinish;
    // Cross-core countdown + external race state (UI task -> main and main -> UI task)
    volatile bool _countdownStartRequested;
    volatile bool _countdownCancelRequested;
    volatile uint8_t _externalRaceState;  // 0 none, 1 started, 2 stopped, 3 cleared
    
    // Cross-core system/band/channel button deltas (written from UI task core 0, read by loop core 1)
    volatile int8_t _systemDelta;
    volatile int8_t _bandDelta;
    volatile int8_t _channelDelta;
    
    // Cross-core threshold button deltas (written from UI task core 0, read by loop core 1)
    volatile int8_t _enterDelta;
    volatile int8_t _exitDelta;
    
    // Cross-core band/channel display update (written from loop core 1, read by UI task core 0)
    volatile uint8_t _pendingSystemIdx;
    volatile uint8_t _pendingBandIdx;
    volatile uint8_t _pendingChannelIdx;
    volatile uint16_t _pendingFreqMhz;
    volatile bool _bandChannelDirty;
    
    // Cross-core threshold display update (written from loop core 1, read by UI task core 0)
    volatile uint8_t _pendingEnterRssi;
    volatile uint8_t _pendingExitRssi;
    volatile bool _thresholdDirty;

    // Cross-core battery display update (written from loop core 1, read by UI task core 0)
    volatile uint16_t _pendingBatteryVoltage;
    volatile bool _batteryDirty;

    // Cross-core race timing display (written from loop core 1, read by UI task core 0; LVGL only on core 0)
    volatile uint32_t _pendingRaceTimeMs;
    volatile uint32_t _pendingCurrentLapTimeMs;
    volatile uint32_t _pendingFastestLapMs;
    volatile uint32_t _pendingFastest3LapsMs;
    volatile bool _raceTimingDirty;
    
    // Cross-core buzzer request (written from UI task core 0, read by loop core 1)
    volatile uint8_t _pendingBuzzerCue;  // BuzzerCue as uint8_t; 0 = BUZZER_CUE_NONE
    
    // Cross-core lap feed (written from loop() on core 1, read by UI task on core 0)
    static const uint8_t MAX_DISPLAY_LAPS = 10;  // Full list for current race (matches timer max)
    volatile uint32_t _lapBuffer[10];  // Last 10 lap times in ms (newest at 0)
    volatile uint8_t _lapCount;        // Total laps recorded
    volatile bool _lapsDirty;          // New lap data available
    
    // Update tracking
    uint32_t _lastGraphUpdate;

    // Internal helpers
    void createUI();
    void createRacingTab();
    void createPilotsTab();
    void createPilotTab();
    void createCalibTab();
    void createSystemTab();
    void processRssiUpdate();
    void processLapUpdate();           // Called from UI task only
    void processBandChannelUpdate();   // Called from UI task only
    void processThresholdUpdate();     // Called from UI task only
    void processBatteryUpdate();       // Called from UI task only
    void processRaceTimingUpdate();    // Called from UI task only
    void processPilotGridUpdate();     // Called from UI task only
    void updateScreenBrightness();

    // Pilots grid helpers (UI task only)
    void layoutPilotTiles(uint8_t count);
    void refreshPilotTileSelection(uint8_t count, uint8_t selected);
    void selectPilotFromTile(uint8_t seat);

    // Page switching + own swipe tracker (UI task only)
    void goToTab(uint8_t idx);
    void switchTabBySwipe(int8_t dir);
    void pageSwipeCheck(lv_indev_t* indev);
    void bubblePressEvents(lv_obj_t* obj);
    static void pageSwipeEvent(lv_event_t* e);
    static void pilotTileEvent(lv_event_t* e);
    
    // Countdown/finish overlay methods (called from UI task core 0 only)
    void startCountdown(bool triggerStartWhenComplete = true);
    void updateCountdown();
    void stopCountdown();
    void showFinish();
    void updateFinish();
    void stopFinish();
    void processBootOverlay();   // Dismiss boot overlay when _bootComplete (UI task only)
    void createPersistentHeader(lv_obj_t* parent);
    void processStatusBarUpdate();

    // LVGL callbacks
    static void dispFlush(lv_disp_drv_t* disp, const lv_area_t* area, lv_color_t* color_p);
    static void touchpadRead(lv_indev_drv_t* indev_driver, lv_indev_data_t* data);
    static void startBtnEvent(lv_event_t* e);
    static void stopBtnEvent(lv_event_t* e);
    static void countdownOverlayEvent(lv_event_t* e);
    static void clearBtnEvent(lv_event_t* e);
    static void systemPrevEvent(lv_event_t* e);
    static void systemNextEvent(lv_event_t* e);
    static void bandPrevEvent(lv_event_t* e);
    static void bandNextEvent(lv_event_t* e);
    static void channelPrevEvent(lv_event_t* e);
    static void channelNextEvent(lv_event_t* e);
    static void enterDecEvent(lv_event_t* e);
    static void enterIncEvent(lv_event_t* e);
    static void exitDecEvent(lv_event_t* e);
    static void exitIncEvent(lv_event_t* e);
    static void brightnessSliderEvent(lv_event_t* e);
    static void racingScrollBeginEvent(lv_event_t* e);
#if defined(WAVESHARE_ESP32S3_LCD2)
    static void deepSleepBtnEvent(lv_event_t* e);
#endif
};
