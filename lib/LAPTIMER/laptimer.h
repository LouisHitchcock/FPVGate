#ifndef LAPTIMER_H
#define LAPTIMER_H

#include <vector>
#include "RX5808.h"
#include "buzzer.h"
#include "config.h"
#include "kalman.h"
#include "led.h"

// Forward declarations to avoid circular dependency
struct Track;
class WebhookManager;
class RaceRssiRecorder;

typedef enum {
    STOPPED,
    WAITING,
    RUNNING,
    CALIBRATION_WIZARD
} laptimer_state_e;

#define LAPTIMER_LAP_HISTORY 10
#define LAPTIMER_RACE_LAPS 255   // Laps kept for saving: Gate 1 plus 254 laps
#define LAPTIMER_RSSI_HISTORY 100
#define LAPTIMER_CALIBRATION_HISTORY 5000  // Increased buffer for longer recordings

class LapTimer {
   public:
    void init(Config *config, RX5808 *rx5808, Buzzer *buzzer, Led *l, WebhookManager *webhook = nullptr);
    void setRssiRecorder(RaceRssiRecorder *recorder);
    RaceRssiRecorder *getRssiRecorder() const { return rssiRecorder; }
    void discardRssiPending();
    void start();
    void stop();
    void handleLapTimerUpdate(uint32_t currentTimeMs);
    using SampleObserver = void (*)(uint8_t, uint32_t);
    void observeSamples(SampleObserver observer) { sampleObserver_ = observer; }
    uint8_t getRssi();
    uint32_t getLapTime();
    bool isLapAvailable();
    void addManualLap(uint32_t lapTimeMs);  // For web/test lap injection
    // A gate crossing found by another detector (the ESP32-C5 receiver), at
    // millis() time crossingMs. Applies the same Gate 1 and minimum-lap rules
    // as the RX5808 path; true if it made a lap.
    bool recordCrossing(uint32_t crossingMs);
    
    // Timing methods for LCD display
    bool isRaceRunning();
    uint32_t getRaceTimeMs();
    uint32_t getCurrentLapTimeMs();
    uint32_t getFastestLapMs();
    uint32_t getFastest3ConsecutiveMs();
    uint8_t getLapCount();
    
    // Effective thresholds (returns configured values)
    uint8_t getEffectiveEnterRssi();
    uint8_t getEffectiveExitRssi();
    uint8_t getBaselineRssi();
    uint8_t getNoiseCeiling();
    
    // Calibration wizard methods
    // False while a race is running, or without memory for the recording.
    bool startCalibrationWizard();
    void stopCalibrationWizard();
    uint16_t getCalibrationRssiCount();
    uint8_t getCalibrationRssi(uint16_t index);
    uint32_t getCalibrationTimestamp(uint16_t index);
    
    // Track/distance methods
    void setTrack(const Track* track);        // nullptr deselects; resets the distances
    void refreshTrack(const Track& track);    // the selected track was edited
    float getTotalDistance();
    float getDistanceRemaining();
    Track getSelectedTrack();                 // trackId 0 when none is selected

    // The race's laps in ms, in order, with Gate 1 first. They outlive stop(),
    // so a race stopped from ELRS, the LCD or the API can still be saved, and
    // last until the next start() or clearRaceLaps().
    void getLapTimesForSave(std::vector<uint32_t>& out) const;
    // Laps recorded, including any past LAPTIMER_RACE_LAPS that were not kept.
    uint32_t getRaceLapTotal() const { return raceLapTotal; }
    void clearRaceLaps();
    // Names the current set of laps so several savers can tell it is the same
    // race. Changes on start and clear; different again after a reboot.
    uint32_t getRaceKey() const { return raceKey; }
    // Returns the race-elapsed time (ms) at the moment of the last gate crossing.
    // Use this to pass an accurate timestamp to RotorHazard.
    uint32_t getLastCrossingRaceTimeMs();

    // Returns the raw millis() value at the moment of the last gate crossing
    // (Webserver::queueRhPass turns it into the RotorHazard plugin's time).
    uint32_t getLastCrossingAbsoluteMs();

    // Returns the raw millis() value when the current race was started (0 if not running).
    uint32_t getRaceStartMs();

    // Returns ms elapsed since race start (0 if not running).
    uint32_t getElapsedRaceTimeMs();

   private:
    SampleObserver sampleObserver_ = nullptr;
    laptimer_state_e state = STOPPED;
    RX5808 *rx;
    Config *conf;
    Buzzer *buz;
    Led *led;
    WebhookManager *webhooks;
    RaceRssiRecorder *rssiRecorder = nullptr;
    KalmanFilter filter;
    boolean lapCountWraparound;
    uint32_t raceStartTimeMs;
    uint32_t startTimeMs;
    uint32_t lastCrossingRaceTimeMs;  // ms from race start to last detected crossing
    uint8_t lapCount;
    uint8_t rssiCount;
    uint32_t lapTimes[LAPTIMER_LAP_HISTORY];
    uint32_t raceLaps[LAPTIMER_RACE_LAPS] = {};
    volatile uint32_t raceLapTotal = 0;
    uint32_t raceKey = 0;
    uint8_t rssi[LAPTIMER_RSSI_HISTORY];
    uint8_t rssi_window[7];  // Medium window for moving average (5 is lower latency)
    uint8_t rssi_window_index;
    uint8_t lastLpRssi;

    uint8_t rssiPeak;
    uint32_t rssiPeakTimeMs;

    // Gate state tracking / debounce helpers
    bool gateExited;          // True when we're confidently outside the gate region
    bool enteredGate;         // True once we have crossed the enter threshold
    uint8_t enterHoldSamples; // Number of consecutive samples at/above enter
    uint32_t enterHoldStartMs;
    bool gate1Armed;          // Gate 1 bootstrap has been initialized for current race


    // Receiver filter mode tracking
    uint8_t activeReceiverRadio;  // Last-seen receiver type (to detect config changes)

    // Debug helpers (last processed RSSI chain)
    uint8_t lastRawRssi;
    uint8_t lastKalmanRssi;
    uint8_t lastAvgRssi;
    uint8_t prevAvgRssi;
    uint32_t lastRaceDebugPrintMs;

    bool lapAvailable = false;
    
    // Calibration wizard data
    // 25 KB, taken the first time the wizard runs. C5 gates never need it.
    volatile uint16_t calibrationRssiCount;
    uint8_t *calibrationRssi = nullptr;
    uint32_t *calibrationTimestamps = nullptr;
    uint32_t lastCalibrationSampleMs;  // Track when last sample was taken
    
    // Track/distance tracking
    // A copy: the track list is reloaded and reordered by the web server and
    // the SD mount while a race reads this. Plain data, so it can be copied
    // whole under a spinlock.
    struct SelectedTrack {
        uint32_t trackId = 0;
        float distance = 0.0f;
        char name[128] = "";
    } selectedTrack;
    portMUX_TYPE trackMux = portMUX_INITIALIZER_UNLOCKED;
    float totalDistanceTravelled;
    float distanceRemaining;

    void lapPeakCapture();
    bool lapPeakCaptured();
    void lapPeakReset();

    void startLap();
    void finishLap();
    void recordRaceLap(uint32_t lapTimeMs);
    uint32_t keptRaceLaps() const {
        const uint32_t total = raceLapTotal;
        return total < LAPTIMER_RACE_LAPS ? total : LAPTIMER_RACE_LAPS;
    }
};

#endif
