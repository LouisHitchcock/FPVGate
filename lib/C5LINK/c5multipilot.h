#pragma once

#include <Arduino.h>
#include "c5link.h"
#include "freertos/semphr.h"
#if defined(C5_SHARED_MEDIAN_MS) && C5_SHARED_MEDIAN_MS > 0
#include "rssi_filter.h"
#include "jump_reject.h"
#endif

// One lap of one C5 slot. lap 0 is Gate 1 (race start to the first pass).
struct C5LapEvent {
    uint8_t pilot;
    uint16_t lap;
    uint32_t lapTimeMs;
    bool racer;   // the slot races (its laps count in the race result)
    // The lap as it counts: discarded laps before it fold into its time and
    // drop out of the numbering (RotorHazard's discard).
    uint16_t countedLap;
    uint32_t countedMs;
};

// One pass of one slot through the gate, unfiltered (no Gate 1 or minimum
// lap rules), for the RotorHazard plugin: RotorHazard applies its own.
struct C5EdgeEvent {
    uint8_t pilot, threshold;
    bool entering;
    uint32_t us;
    uint16_t raw, peak, frequency;
};

struct C5Pass {
    uint8_t pilot;
    uint32_t crossingUs;   // micros() at the middle of the pass's RSSI peak
    uint32_t levelUs;      // the same at RotorHazard's 0..255 scale (peak / 4)
    uint16_t peak;         // filtered peak, 0..1023
    uint32_t enterUs, exitUs;
    uint16_t frequency;
    uint16_t floorRaw;
};

// The highest filtered value over a stretch of samples and the micros() of
// the first and last sample at it, at full scale (0..1023) and at
// RotorHazard's 0..255 (value / 4). RotorHazard's Marshal times a pass at the
// middle of the first and last history points at its peak, so its history
// needs these sample times, not the time the reading was sent.
struct C5Peak {
    uint16_t value;
    uint32_t firstUs, lastUs;
    uint8_t level;
    uint32_t levelFirstUs, levelLastUs;
    void start(uint16_t v, uint32_t us) {
        value = v;
        level = (uint8_t)(v / 4);
        firstUs = lastUs = levelFirstUs = levelLastUs = us;
    }
    void add(uint16_t v, uint32_t us) {
        if (v > value) { value = v; firstUs = lastUs = us; }
        else if (v == value) lastUs = us;
        const uint8_t l = (uint8_t)(v / 4);
        if (l > level) { level = l; levelFirstUs = levelLastUs = us; }
        else if (l == level) levelLastUs = us;
    }
    void merge(const C5Peak& p) {
        if (p.value > value) { value=p.value;firstUs=p.firstUs;lastUs=p.lastUs; }
        else if (p.value == value) {
            if ((int32_t)(p.firstUs-firstUs)<0) firstUs=p.firstUs;
            if ((int32_t)(p.lastUs-lastUs)>0) lastUs=p.lastUs;
        }
        if (p.level > level) { level=p.level;levelFirstUs=p.levelFirstUs;levelLastUs=p.levelLastUs; }
        else if (p.level == level) {
            if ((int32_t)(p.levelFirstUs-levelFirstUs)<0) levelFirstUs=p.levelFirstUs;
            if ((int32_t)(p.levelLastUs-levelLastUs)>0) levelLastUs=p.levelLastUs;
        }
    }
    uint32_t middleUs() const { return firstUs + (lastUs - firstUs) / 2; }
    uint32_t levelMiddleUs() const { return levelFirstUs + (levelLastUs - levelFirstUs) / 2; }
};

class C5MultiPilot {
public:
    static constexpr uint8_t MAX_RACE_LAPS = 64;
    // A pass ends once the RSSI has stayed below Exit this long. Climbing
    // back above Enter sooner (multipath dips as a quad flies through)
    // continues the same pass, so one fly-through is one pass.
    static constexpr uint32_t PASS_MERGE_MS = 300;

    void begin(Config *config, C5Link *link);
    // raceStartMs: millis() when the race started (LapTimer::getRaceStartMs).
    void start(uint32_t raceStartMs, uint32_t heatMs = 0, uint32_t graceMs = 0);
    void stop();
    void clear();
    void update(uint32_t nowMs);
    bool running() const { return running_; }
    bool allFinished();
    bool lapCapacityReached();
    uint8_t finishedMask();
    bool finishedInGrace();
    uint16_t rssi(uint8_t pilot) const { return pilot < C5Link::C5_MAX_PILOTS ? filtered_[pilot] : 0; }
    uint32_t sampleTimeUs(uint8_t pilot) const { return pilot < C5Link::C5_MAX_PILOTS ? lastSampleUs_[pilot] : 0; }
#if defined(C5_SHARED_MEDIAN_MS) && C5_SHARED_MEDIAN_MS > 0
    void setJumpReject(const rhusb::Reject& config) { jumpConfig_=config; }
#endif
    static constexpr uint16_t medianWindowMs() {
#if defined(C5_SHARED_MEDIAN_MS) && C5_SHARED_MEDIAN_MS > 0
        return C5_SHARED_MEDIAN_MS;
#else
        return 0;
#endif
    }
    // Above the enter threshold and not yet below exit (only while a race runs).
    bool inside(uint8_t pilot) const { return pilot < C5Link::C5_MAX_PILOTS && inside_[pilot]; }
    bool takeLap(C5LapEvent &event);
    // Detect passes outside races too (RotorHazard owns the race and wants
    // every pass), and queue each one for takePass().
    void setPassStream(bool on) { passStream_ = on; }
    bool takePass(C5Pass &pass);
    // Passes lost since boot because the queue for takePass() was full.
    uint32_t passQueueFull() const { return passQueueFull_; }
    // Highest filtered value since the last call (0..1023), for the RSSI
    // debug popout: at 25 frames a second a pass's peak would otherwise fall
    // between frames.
    uint16_t takePeakHold(uint8_t pilot);
    // The same for the RotorHazard RSSI stream, held separately so the two
    // readers don't take each other's peaks, with the sample times of the
    // peak (see C5Peak). Safe from another task.
    C5Peak takeRhPeak(uint8_t pilot);
    C5Peak takeV1Peak(uint8_t pilot);
    bool takeEdge(C5EdgeEvent& event);
    bool signalInside(uint8_t pilot) const { return inside(pilot) && !belowUs_[pilot]; }
    void takeCaptureFrame(uint8_t* values);

#ifdef C5_TIMING_TRACE
    // Bench-only bounded PSRAM trace; absent from normal firmware builds.
    struct TraceSample { uint32_t us; uint16_t filtered, input; };
    struct TraceInfo { bool active, full; uint32_t count, firstUs; uint8_t pilot; };
    bool startTrace(uint8_t pilot, uint32_t durationMs);
    void stopTrace();
    TraceInfo traceInfo();
    const TraceSample* beginTraceRead(size_t& bytes);
    void endTraceRead();
#endif

    // Slots that have a frequency and race (Calibration tab "Race" switch).
    uint8_t racerMask() const { return racerMask_; }
    // Two or more racers: a multi-pilot race. One racer: a single-pilot race
    // through LapTimer, as with the RX5808.
    bool multiRace() const { return racerCount_ >= 2; }
    // The only racer, or -1 when there are none or several.
    int8_t racePilot() const { return racerCount_ == 1 ? (int8_t)__builtin_ctz(racerMask_) : -1; }
    // The race pilot's next gate crossing (micros(), at the RSSI peak of the
    // pass), for LapTimer::recordCrossing(). Single-racer races only.
    bool takeRaceCrossing(uint32_t &crossingUs);
    // This race's laps so far as they count (ms; [0] is Gate 1): a discarded
    // lap's time folds into the next counted lap. Copies up to max; returns
    // the count. Safe from another task.
    uint8_t copyLaps(uint8_t pilot, uint32_t *out, uint8_t max);
    // Every recorded pass, discarded or not, and which ones are discarded
    // (bit k = raw lap k). Safe from another task.
    uint8_t copyRawLaps(uint8_t pilot, uint32_t *out, uint8_t max, uint64_t *discarded);
    // Mark a lap false (or restore it). It stays recorded so the marshal can
    // change their mind; it just stops counting. Running race only.
    bool setLapDiscarded(uint8_t pilot, uint8_t index, bool discarded);
    bool practiceMode() const { return practiceMode_; }
    uint16_t totalLaps(uint8_t pilot);
    uint32_t bestLapMs(uint8_t pilot);
    uint32_t best3ConsecMs(uint8_t pilot);
    // A manual lap for a racing slot, timed when update() next runs and
    // exempt from the minimum lap. False if no race runs or the slot doesn't
    // race. Safe from another task.
    bool requestManualLap(uint8_t pilot);
    void setMinLapMs(uint32_t ms);
    void updateLiveRoster();
    bool deleteLap(uint8_t pilot, uint8_t index, bool merge = false);
    struct LapEdit {
        uint32_t lapMs[MAX_RACE_LAPS];
        uint64_t discarded;
        uint8_t pilot;
        uint8_t count;
    };
    uint32_t lapRevision();
    bool replaceLapEdits(uint32_t expectedRevision, const LapEdit* edits, uint8_t count);
private:
#if defined(C5_SHARED_MEDIAN_MS) && C5_SHARED_MEDIAN_MS > 0
    rhusb::RssiFilter levelFilter_[C5Link::C5_MAX_PILOTS];
    uint16_t filterFrequency_[C5Link::C5_MAX_PILOTS] = {};
    uint32_t filterInputMs_[C5Link::C5_MAX_PILOTS] = {};
    uint8_t filterSampledMask_ = 0;
    uint32_t filterSettleUntilMs_ = 0;
    struct Admission : rhusb::JumpState {
        bool held=false;
        uint16_t enterValue=0;
        C5Peak jumpFull={},keptPeak={};
    } admission_[C5Link::C5_MAX_PILOTS];
    rhusb::Reject jumpConfig_;
#endif
    Config *config_ = nullptr;
    C5Link *link_ = nullptr;
    volatile bool running_ = false;
    int64_t raceStartUs_ = 0;
    uint32_t lapRevision_ = 0;
    uint8_t maxLaps_ = 0;
    uint32_t minLapMs_ = 0;
    uint8_t finishedMask_ = 0;
    // Separate from finishedMask_ so a lap discard cannot reopen a pilot who
    // has already finished in the grace period.
    uint8_t graceMask_ = 0;
    uint32_t heatUs_ = 0;
    uint32_t cutoffUs_ = 0;
    // Lifecycle changes wait for the current sample batch, never for SD IO.
    SemaphoreHandle_t updateMutex_ = nullptr;
    bool inside_[C5Link::C5_MAX_PILOTS] = {};
    uint16_t filtered_[C5Link::C5_MAX_PILOTS] = {};
    volatile uint16_t peakHold_[C5Link::C5_MAX_PILOTS] = {};
    C5Peak v1Peak_[C5Link::C5_MAX_PILOTS] = {};
    uint16_t floorRaw_[C5Link::C5_MAX_PILOTS] = {};
    uint16_t passFloor_[C5Link::C5_MAX_PILOTS] = {};
    uint32_t enterUs_[C5Link::C5_MAX_PILOTS] = {}, exitUs_[C5Link::C5_MAX_PILOTS] = {};
    C5EdgeEvent edges_[32] = {};
    uint8_t edgeRead_ = 0, edgeCount_ = 0;
    void edge(uint8_t pilot, bool entering, uint32_t us, uint16_t raw, uint8_t threshold);
    C5Peak rhPeak_[C5Link::C5_MAX_PILOTS] = {};          // under lapMux_
    uint32_t lastSampleUs_[C5Link::C5_MAX_PILOTS] = {};
    uint16_t capturePeak_[C5Link::C5_MAX_PILOTS] = {};
    // Highest filtered value inside the gate, with its sample times.
    C5Peak peak_[C5Link::C5_MAX_PILOTS] = {};
    // While a pass waits to end: when the RSSI went below Exit (0 = above it).
    uint32_t belowUs_[C5Link::C5_MAX_PILOTS] = {};
    int64_t lastCrossingElapsedUs_[C5Link::C5_MAX_PILOTS] = {};
    uint32_t laps_[C5Link::C5_MAX_PILOTS][MAX_RACE_LAPS] = {};
    uint8_t lapCount_[C5Link::C5_MAX_PILOTS] = {};
    uint64_t discarded_[C5Link::C5_MAX_PILOTS] = {};   // bit k: laps_[p][k] is discarded
    static_assert(MAX_RACE_LAPS <= 64, "discarded_ holds one bit per lap");
    // From laps_ and discarded_: best lap, best 3 and finished. lapMux_ held.
    void recountLocked(uint8_t pilot);
    bool practiceMode_ = false;
    uint16_t totalLaps_[C5Link::C5_MAX_PILOTS] = {};
    uint32_t bestLapMs_[C5Link::C5_MAX_PILOTS] = {};
    uint32_t best3ConsecMs_[C5Link::C5_MAX_PILOTS] = {};
    volatile uint8_t racerMask_ = 0;
    volatile uint8_t racerCount_ = 0;
    static constexpr uint8_t CROSSING_QUEUE = 8;
    uint32_t crossings_[CROSSING_QUEUE] = {};
    uint8_t crossingCount_ = 0;
    // Filled by update() in c5Task; drained by takeLap() from the web task,
    // takeRaceCrossing() from loop() and copyLaps() from HTTP handlers, so
    // guarded by a spinlock.
    static constexpr uint8_t LAP_QUEUE = 16;
    C5LapEvent pending_[LAP_QUEUE] = {};
    uint8_t pendingCount_ = 0;
    portMUX_TYPE lapMux_ = portMUX_INITIALIZER_UNLOCKED;
    volatile bool passStream_ = false;
    static constexpr uint8_t PASS_QUEUE = 16;
    C5Pass passes_[PASS_QUEUE] = {};
    uint8_t passCount_ = 0;
    volatile uint32_t passQueueFull_ = 0;
    uint8_t manualMask_ = 0;   // bit i: a manual lap waits for slot i (under lapMux_)

#ifdef C5_TIMING_TRACE
    static constexpr uint32_t TRACE_CAPACITY = 200000;
    TraceSample* trace_ = nullptr;
    uint32_t traceCount_ = 0, traceFirstUs_ = 0, traceDurationUs_ = 0;
    uint8_t tracePilot_ = 0;
    bool traceActive_ = false, traceFull_ = false, traceReading_ = false, traceAllocating_ = false;
#endif

    void crossing(uint8_t pilot, uint32_t crossingUs, bool manual = false);
    void endPass(uint8_t pilot);
};
