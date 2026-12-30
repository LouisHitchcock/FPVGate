#include "laptimer.h"
#include "trackmanager.h"
#include "webhook.h"
#include "race_rssi_recorder.h"

#include "debug.h"

#ifdef HAS_RGB_LED
#include "rgbled.h"
extern RgbLed* g_rgbLed;
#endif

// Kalman filtering tuning
// Higher Q = trust measurements less (more smoothing)
// Lower R = assume system changes slower (more smoothing)
// RX5808: heavy smoothing for noisy analog signal
static const float kKalmanQ_RX5808 = 9.0f;    // measurement noise (high = smooth more)
static const float kKalmanR_RX5808 = 0.002f;   // process noise
// Novacore: light smoothing for cleaner digital signal
static const float kKalmanQ_Novacore = 2.0f;   // trust measurements more
static const float kKalmanR_Novacore = 0.002f;  // same process noise

// Race debug output (Serial) — throttled so it doesn't overwhelm.
// Set to 0 to compile out the periodic race debug print.
#ifndef LAPTIMER_RACE_DEBUG
#define LAPTIMER_RACE_DEBUG 1
#endif

static const uint32_t kRaceDebugPeriodMs = 100;  // 10 Hz

// Debounce: require consecutive samples at/above enter before peak tracking
static const uint8_t kEnterHoldSamplesMin = 4;

// Moving average window (must match rssi_window[] size in laptimer.h)
static const uint8_t kMaWindow = 7;

// EMA low-pass tuning:
// alpha closer to 0 = stronger smoothing (slower response)
// alpha closer to 1 = weaker smoothing (faster response)
static const float kEmaAlpha = 0.15f;

// Reject one-sample "teleport" drops/rises with a step limiter.
// This is NOT a low-pass; it only clamps absurd per-sample jumps.
// Lower = stricter (less likely to false-trigger), Higher = more responsive.
static const int kMaxStepPerSample_RX5808 = 12;
static const int kMaxStepPerSample_Novacore = 20;  // More responsive for cleaner signal

// NEW: require N consecutive samples below exit to confirm "exit"
static const uint8_t kExitConfirmSamples = 2;
// Gate 1 only: allow a slightly lower effective threshold than enter when enter is set very high.
static const uint8_t kGate1RelaxMargin = 4;      // effective Gate 1 threshold ~= exit + 4
static const uint8_t kPeakMinAboveExit = 5;      // non-Gate-1 minimum peak-to-exit margin
static const uint8_t kGate1PeakMinAboveExit = 3; // Gate 1 minimum peak-to-exit margin
static const uint8_t kGate1HoldSamplesMin = 2;   // lower debounce for first crossing only

void LapTimer::init(Config *config, RX5808 *rx5808, Buzzer *buzzer, Led *l, WebhookManager *webhook) {
    conf = config;
    rx = rx5808;
    buz = buzzer;
    led = l;
    webhooks = webhook;

    // Set Kalman tuning based on receiver type
    activeReceiverRadio = conf->getReceiverRadio();
    if (activeReceiverRadio == 1) {
        float novaQ = (float)conf->getNovaKalmanQ() / 100.0f;
        filter.setMeasurementNoise(novaQ);
        filter.setProcessNoise(kKalmanR_Novacore);
        DEBUG("Filter mode: Novacore (Q=%.1f, configurable chain)\n", novaQ);
    } else {
        filter.setMeasurementNoise(kKalmanQ_RX5808);
        filter.setProcessNoise(kKalmanR_RX5808);
        DEBUG("Filter mode: RX5808 (full 5-stage chain)\n");
    }

    selectedTrack = SelectedTrack();
    totalDistanceTravelled = 0.0f;
    distanceRemaining = 0.0f;

    stop();
    memset(rssi, 0, sizeof(rssi));
    memset(rssi_window, 0, sizeof(rssi_window));
    rssi_window_index = 0;

    // Debug/state init
    lastRawRssi = 0;
    lastKalmanRssi = 0;
    lastAvgRssi = 0;
    prevAvgRssi = 0;
    lastRaceDebugPrintMs = 0;
    enteredGate = false;
    gateExited = true;
    enterHoldSamples = 0;
    enterHoldStartMs = 0;
    gate1Armed = false;

}

void LapTimer::setRssiRecorder(RaceRssiRecorder *recorder) {
    rssiRecorder = recorder;
}

void LapTimer::discardRssiPending() {
    if (rssiRecorder) rssiRecorder->discardPending();
}

void LapTimer::start() {
    DEBUG("\n=== RACE STARTED ===\n");
    DEBUG("Current Thresholds:\n");
    DEBUG("  Enter RSSI: %u\n", conf->getEnterRssi());
    DEBUG("  Exit RSSI: %u\n", conf->getExitRssi());
    DEBUG("  Min Lap Time: %u ms\n", conf->getMinLapMs());
    DEBUG("\nCurrent RSSI: %u\n", rssi[rssiCount]);
    DEBUG("====================\n\n");

    // Keep the Kalman filter running - resetting it causes a transient ramp
    // that can false-trigger the first lap. The step limiter rate-limits
    // output changes anyway, so a reset provides no benefit.

    clearRaceLaps();
    raceStartTimeMs = millis();
    startTimeMs = raceStartTimeMs;
    state = RUNNING;

    rssiPeak = 0;
    rssiPeakTimeMs = 0;

    gateExited = true;
    enteredGate = false;
    enterHoldSamples = 0;
    enterHoldStartMs = 0;
    gate1Armed = false;
    prevAvgRssi = 0;
    lastRaceDebugPrintMs = 0;

    totalDistanceTravelled = 0.0f;
    distanceRemaining = 0.0f;

    buz->playCue(BUZZER_CUE_RACE_START);
    led->on(500);

#ifdef HAS_RGB_LED
    if (g_rgbLed) g_rgbLed->flashGreen();
#endif

    if (webhooks && conf->getGateLEDsEnabled()) {
        webhooks->triggerRaceStart();
    }

    if (rssiRecorder) {
        rssiRecorder->beginRace(conf->getReceiverRadio() == 2 ? 8 : 1, getRaceStartMs());
    }
}

void LapTimer::stop() {
    DEBUG("LapTimer stopped\n");
    // Stop C5 detection before draining SD writes; storage may take seconds.
    state = STOPPED;
    // Finalize capture before returning to the save endpoint.
    if (rssiRecorder) {
        rssiRecorder->endRace();
    }
    state = STOPPED;
    lapCountWraparound = false;
    lapCount = 0;
    rssiCount = 0;

    rssiPeak = 0;
    rssiPeakTimeMs = 0;
    startTimeMs = 0;

    gateExited = true;
    enteredGate = false;
    enterHoldSamples = 0;
    enterHoldStartMs = 0;
    gate1Armed = false;

    totalDistanceTravelled = 0.0f;
    distanceRemaining = 0.0f;

    memset(lapTimes, 0, sizeof(lapTimes));
    buz->playCue(BUZZER_CUE_RACE_STOP);
    led->on(500);

#ifdef HAS_RGB_LED
    if (g_rgbLed) g_rgbLed->flashReset();
#endif

    if (webhooks && conf->getGateLEDsEnabled()) {
        webhooks->triggerRaceStop();
    }
}

void LapTimer::handleLapTimerUpdate(uint32_t currentTimeMs) {
    // C5 mode supplies per-pilot RSSI through C5Link; never touch the
    // RX5808 ADC path while its GPIOs are the C5 UART.
    if (conf->getReceiverRadio() == 2) return;

    // Check if receiver type changed and update Kalman tuning
    uint8_t currentRadio = conf->getReceiverRadio();
    if (currentRadio != activeReceiverRadio) {
        activeReceiverRadio = currentRadio;
        if (activeReceiverRadio == 1) {
            float novaQ = (float)conf->getNovaKalmanQ() / 100.0f;
            filter.setMeasurementNoise(novaQ);
            filter.setProcessNoise(kKalmanR_Novacore);
            DEBUG("Filter mode switched: Novacore (Q=%.1f, configurable chain)\n", novaQ);
        } else {
            filter.setMeasurementNoise(kKalmanQ_RX5808);
            filter.setProcessNoise(kKalmanR_RX5808);
            DEBUG("Filter mode switched: RX5808 (full 5-stage chain)\n");
        }
    }

    // --- Stage 1: raw RSSI ---
    uint8_t rawRssi = rx->readRssi();

    // --- Stage 2: Kalman filter ---
    uint8_t kalman_filtered = (uint8_t)round(filter.filter(rawRssi, 0));

    // Step limiter state (shared across both paths)
    static bool outInit = false;
    static uint8_t outPrev = 0;
    uint8_t out;

    // Debug intermediate values
    uint8_t median_kal = kalman_filtered;
    uint8_t ma = kalman_filtered;
    uint8_t lp = kalman_filtered;

    if (activeReceiverRadio == 1) {
        // === NOVACORE PATH: config-driven filter chain ===

        // Stage 1: Kalman (already applied above if enabled)
        out = conf->getNovaFilterKalman() ? kalman_filtered : rawRssi;

        // Stage 2: Median-of-3
        if (conf->getNovaFilterMedian()) {
            static uint8_t nMedianHist[3] = {0, 0, 0};
            static uint8_t nMedianIdx = 0;
            nMedianHist[nMedianIdx] = out;
            nMedianIdx = (nMedianIdx + 1) % 3;
            uint8_t a = nMedianHist[0], b = nMedianHist[1], c = nMedianHist[2];
            out = (a > b) ? ((b > c) ? b : ((a > c) ? c : a))
                          : ((a > c) ? a : ((b > c) ? c : b));
            median_kal = out;
        }

        // Stage 3: Moving average (7-sample)
        if (conf->getNovaFilterMA()) {
            static uint8_t nMaWin[7] = {0};
            static uint8_t nMaIdx = 0;
            nMaWin[nMaIdx] = out;
            nMaIdx = (nMaIdx + 1) % 7;
            uint16_t s = 0;
            for (int i = 0; i < 7; i++) s += nMaWin[i];
            out = (uint8_t)(s / 7);
            ma = out;
        }

        // Stage 4: EMA low-pass
        if (conf->getNovaFilterEMA()) {
            static float nEma = NAN;
            float alpha = (float)conf->getNovaEmaAlpha() / 100.0f;
            if (isnan(nEma)) {
                nEma = (float)out;
            } else {
                nEma = (alpha * (float)out) + ((1.0f - alpha) * nEma);
            }
            out = (uint8_t)lroundf(nEma);
            lp = out;
        }

        // Stage 5: Step limiter
        if (conf->getNovaFilterStepLimiter()) {
            int maxStep = (int)conf->getNovaStepMax();
            if (outInit) {
                int delta = (int)out - (int)outPrev;
                if (delta > maxStep) out = (uint8_t)(outPrev + maxStep);
                else if (delta < -maxStep) out = (uint8_t)(outPrev - maxStep);
            } else {
                outInit = true;
            }
        } else if (!outInit) {
            outInit = true;
        }
    } else {
        // === RX5808 PATH: Full 5-stage filter chain ===

        // --- Stage 2.5: Median-of-3 on Kalman (kills single-sample glitches) ---
        static uint8_t kHist[3] = {0, 0, 0};
        static uint8_t kHistIdx = 0;
        kHist[kHistIdx] = kalman_filtered;
        kHistIdx = (kHistIdx + 1) % 3;

        uint8_t a = kHist[0], b = kHist[1], c = kHist[2];
        median_kal =
            (a > b) ? ((b > c) ? b : ((a > c) ? c : a))
                    : ((a > c) ? a : ((b > c) ? c : b));

        // --- Stage 3: Moving average (kills short spikes) ---
        rssi_window[rssi_window_index] = median_kal;
        rssi_window_index = (rssi_window_index + 1) % kMaWindow;

        uint16_t sum = 0;
        for (int i = 0; i < kMaWindow; i++) sum += rssi_window[i];
        ma = (uint8_t)(sum / kMaWindow);

        // --- Stage 4: EMA low-pass ---
        static float ema = NAN;
        if (isnan(ema)) {
            ema = (float)ma;
        } else {
            ema = (kEmaAlpha * (float)ma) + ((1.0f - kEmaAlpha) * ema);
        }
        lp = (uint8_t)lroundf(ema);

        // --- Stage 5: Step limiter ---
        out = lp;

        if (outInit) {
            int delta = (int)lp - (int)outPrev;
            if (delta > kMaxStepPerSample_RX5808) out = (uint8_t)(outPrev + kMaxStepPerSample_RX5808);
            else if (delta < -kMaxStepPerSample_RX5808) out = (uint8_t)(outPrev - kMaxStepPerSample_RX5808);
        } else {
            outInit = true;
        }
    }
    outPrev = out;

    // Store final value used by lap logic
    rssi[rssiCount] = out;
    if (sampleObserver_) sampleObserver_(out, micros());

    // Stream filtered RSSI to SD-backed marshal capture (batched; no large RAM buffer)
    if (state == RUNNING && rssiRecorder) {
        rssiRecorder->addSample(out, currentTimeMs);
    }

    // Debug/state tracking (raw/kalman/ma)
    lastRawRssi = rawRssi;
    lastKalmanRssi = kalman_filtered;
    lastAvgRssi = ma;

#if LAPTIMER_RACE_DEBUG
    if (state == RUNNING) {
        const uint8_t cur = rssi[rssiCount];
        const uint8_t enter = conf->getEnterRssi();
        const uint8_t exitT = conf->getExitRssi();

        if (prevAvgRssi < enter && cur >= enter) {
            DEBUG("[RACE] ENTER crossed: cur=%u raw=%u kal=%u med=%u ma=%u lp=%u out=%u t=%lu(ms since lap start)\n",
                  cur, rawRssi, kalman_filtered, median_kal, ma, lp, out,
                  (unsigned long)(millis() - startTimeMs));
        }
        if (prevAvgRssi >= exitT && cur < exitT) {
            DEBUG("[RACE] EXIT crossed: cur=%u peak=%u t=%lu(ms since lap start)\n",
                  cur, rssiPeak, (unsigned long)(millis() - startTimeMs));
        }

        const uint32_t now = millis();
        if (lastRaceDebugPrintMs == 0 || (now - lastRaceDebugPrintMs) >= kRaceDebugPeriodMs) {
            lastRaceDebugPrintMs = now;
            const bool isGate1Dbg = (lapCount == 0 && !lapCountWraparound && gate1Armed);
            uint8_t peakThreshold = enter;
            const uint8_t gate1RelaxedPeak = (exitT >= (255 - kGate1RelaxMargin)) ? 255 : (uint8_t)(exitT + kGate1RelaxMargin);
            if (isGate1Dbg && gate1RelaxedPeak < enter) {
                peakThreshold = gate1RelaxedPeak;
            }
            const uint8_t minPeakMargin = isGate1Dbg ? kGate1PeakMinAboveExit : kPeakMinAboveExit;
            const uint8_t minPeakAboveExit = (exitT >= (255 - minPeakMargin)) ? 255 : (uint8_t)(exitT + minPeakMargin);
            const bool validPeak = (rssiPeak > 0) && (rssiPeak >= peakThreshold) && (rssiPeak > minPeakAboveExit);

            // Show whether we've *confirmed* exit (2 samples) below
            uint16_t prevIdx = (rssiCount + LAPTIMER_RSSI_HISTORY - 1) % LAPTIMER_RSSI_HISTORY;
            const bool belowExit2 = (rssi[rssiCount] < exitT) && (rssi[prevIdx] < exitT);

            DEBUG("[RACE] raw=%3u kal=%3u med=%3u ma7=%3u lp=%3u out=%3u | enter=%3u exit=%3u | peak=%3u validPeak=%d belowExit2=%d entered=%d hold=%u\n",
                  rawRssi, kalman_filtered, median_kal, ma, lp, out,
                  enter, exitT, rssiPeak,
                  (int)validPeak, (int)belowExit2, (int)enteredGate, (unsigned)enterHoldSamples);
        }

        prevAvgRssi = cur;
    }
#endif

    switch (state) {
        case STOPPED:
            break;

        case WAITING:
            lapPeakCapture();
            if (lapPeakCaptured()) {
                state = RUNNING;
                startLap();
            }
            break;

        case RUNNING: {
            bool isGate1 = (lapCount == 0 && !lapCountWraparound);
            bool minLapElapsed = (currentTimeMs - startTimeMs) > conf->getMinLapMs();
            bool canCapture = false;

            if (isGate1) {
                if (!gate1Armed) {
                    const uint8_t cur = rssi[rssiCount];
                    const uint8_t enter = conf->getEnterRssi();
                    const uint32_t now = millis();

                    gate1Armed = true;

                    // Bootstrap Gate 1 based on where we are at race start:
                    // - If already in gate (>= enter), treat the first confirmed exit as Gate 1.
                    // - If outside gate, use normal enter->peak->exit detection for Gate 1.
                    if (cur >= enter) {
                        const uint8_t exitT = conf->getExitRssi();
                        uint8_t seedPeak = cur;
                        // validPeak requires peak > (exit + margin), so ensure seeded peak satisfies that.
                        const uint8_t minValidPeak = (exitT >= (255 - kGate1PeakMinAboveExit)) ? 255 : (uint8_t)(exitT + kGate1PeakMinAboveExit);
                        if (seedPeak < minValidPeak) seedPeak = minValidPeak;
                        enteredGate = true;
                        gateExited = false;
                        enterHoldSamples = kEnterHoldSamplesMin;
                        enterHoldStartMs = now;
                        rssiPeak = seedPeak;
                        rssiPeakTimeMs = now;
                        DEBUG("[Gate1] Armed in-gate bootstrap (cur=%u enter=%u seedPeak=%u)\n", cur, enter, seedPeak);
                    } else {
                        enteredGate = false;
                        gateExited = true;
                        enterHoldSamples = 0;
                        enterHoldStartMs = 0;
                        rssiPeak = 0;
                        rssiPeakTimeMs = 0;
                        DEBUG("[Gate1] Armed out-of-gate bootstrap (cur=%u enter=%u)\n", cur, enter);
                    }
                }
                canCapture = gate1Armed;
            } else {
                canCapture = minLapElapsed;
            }

            if (canCapture) {
                lapPeakCapture();
                bool captured = lapPeakCaptured();
                if (captured) {
                    DEBUG("Lap triggered! Time: %u ms (Gate 1: %s), lapCount=%u\n",
                          currentTimeMs - startTimeMs, isGate1 ? "YES" : "NO", lapCount);
                    finishLap();
                    startLap();
                }
            }
            break;
        }

        case CALIBRATION_WIZARD:
            if (calibrationRssiCount < LAPTIMER_CALIBRATION_HISTORY &&
                (currentTimeMs - lastCalibrationSampleMs) >= 20) {
                calibrationRssi[calibrationRssiCount] = rssi[rssiCount];
                calibrationTimestamps[calibrationRssiCount] = currentTimeMs;
                calibrationRssiCount = calibrationRssiCount + 1;
                lastCalibrationSampleMs = currentTimeMs;
            }
            break;

        default:
            break;
    }

    rssiCount = (rssiCount + 1) % LAPTIMER_RSSI_HISTORY;
}

void LapTimer::lapPeakCapture() {
    const uint8_t cur = rssi[rssiCount];
    const uint32_t now = millis();
    const bool isGate1 = (lapCount == 0 && !lapCountWraparound && gate1Armed);

    bool entryCondition;
    bool noiseBlipExit;
    uint8_t holdSamplesRequired;

    {
        const uint8_t enter = conf->getEnterRssi();
        const uint8_t exitT = conf->getExitRssi();
        uint8_t effectiveEnter = enter;
        // Gate 1 only: if enter is much higher than exit, relax slightly so first crossing isn't lost.
        const uint8_t gate1RelaxedEnter = (exitT >= (255 - kGate1RelaxMargin)) ? 255 : (uint8_t)(exitT + kGate1RelaxMargin);
        if (isGate1 && gate1RelaxedEnter < enter) {
            effectiveEnter = gate1RelaxedEnter;
            holdSamplesRequired = kGate1HoldSamplesMin;
        } else {
            holdSamplesRequired = kEnterHoldSamplesMin;
        }
        entryCondition = (cur >= effectiveEnter);
        noiseBlipExit = (cur < exitT && rssiPeak == 0);
    }

    // Debounce: require consecutive samples meeting entry condition
    if (entryCondition) {
        if (!enteredGate) {
            enteredGate = true;
            enterHoldSamples = 1;
            enterHoldStartMs = now;
            gateExited = false;
        } else {
            if (enterHoldSamples < 255) enterHoldSamples++;
            
            // Timeout: if gate stays entered for >3s, something is wrong - reset
            if ((now - enterHoldStartMs) > 3000) {
                DEBUG("[Timeout] Gate entered for >3000ms - ceiling drift detected, resetting\n");
                enteredGate = false;
                gateExited = true;
                enterHoldSamples = 0;
                enterHoldStartMs = 0;
                rssiPeak = 0;
                rssiPeakTimeMs = 0;
                return; // Skip peak capture this cycle
            }
        }

        if (enterHoldSamples >= holdSamplesRequired) {
            if (cur > rssiPeak) {
                rssiPeak = cur;
                rssiPeakTimeMs = now;
                DEBUG("*** PEAK CAPTURED: %u (raw=%u kal=%u ma=%u) at %lu ms ***\n",
                      rssiPeak, lastRawRssi, lastKalmanRssi, lastAvgRssi,
                      (unsigned long)(rssiPeakTimeMs - startTimeMs));
            }
        }
    } else {
        if (enteredGate && noiseBlipExit) {
            // noise blip: dipped below without any peak
            enteredGate = false;
            gateExited = true;
            enterHoldSamples = 0;
            enterHoldStartMs = 0;
        } else {
            enterHoldSamples = 0;
        }
    }
}

bool LapTimer::lapPeakCaptured() {
    const bool isGate1 = (lapCount == 0 && !lapCountWraparound && gate1Armed);
    bool validPeak;
    bool droppedBelowExit;

    {
        const uint8_t enter = conf->getEnterRssi();
        const uint8_t exitT = conf->getExitRssi();
        uint8_t peakThreshold = enter;
        const uint8_t gate1RelaxedPeak = (exitT >= (255 - kGate1RelaxMargin)) ? 255 : (uint8_t)(exitT + kGate1RelaxMargin);
        if (isGate1 && gate1RelaxedPeak < enter) {
            peakThreshold = gate1RelaxedPeak;
        }
        const uint8_t minPeakMargin = isGate1 ? kGate1PeakMinAboveExit : kPeakMinAboveExit;
        const uint8_t minPeakAboveExit = (exitT >= (255 - minPeakMargin)) ? 255 : (uint8_t)(exitT + minPeakMargin);

        validPeak = (rssiPeak > 0) &&
                     (rssiPeak >= peakThreshold) &&
                     (rssiPeak > minPeakAboveExit);

        if (kExitConfirmSamples <= 1) {
            droppedBelowExit = (rssi[rssiCount] < exitT);
        } else {
            uint16_t prevIdx = (rssiCount + LAPTIMER_RSSI_HISTORY - 1) % LAPTIMER_RSSI_HISTORY;
            droppedBelowExit = (rssi[rssiCount] < exitT) && (rssi[prevIdx] < exitT);
        }
    }

    bool captured = enteredGate && validPeak && droppedBelowExit;

    if (captured) {
        DEBUG("\n*** LAP DETECTED! ***\n");
        DEBUG("  Current RSSI: %u\n", rssi[rssiCount]);
        DEBUG("  Peak was: %u\n", rssiPeak);
        DEBUG("  Enter: %u  Exit: %u\n", conf->getEnterRssi(), conf->getExitRssi());
        DEBUG("******************\n\n");
    }

    if (!captured && enteredGate && droppedBelowExit && !validPeak) {
        // enteredGate without a real peak, then fell below exit -> reset
        enteredGate = false;
        gateExited = true;
        enterHoldSamples = 0;
        enterHoldStartMs = 0;
        rssiPeak = 0;
        rssiPeakTimeMs = 0;
    }

    return captured;
}

void LapTimer::startLap() {
    DEBUG("Lap started - Peak was %u, new lap begins\n", rssiPeak);
    startTimeMs = rssiPeakTimeMs;
    rssiPeak = 0;
    rssiPeakTimeMs = 0;

    enteredGate = false;
    gateExited = true;
    enterHoldSamples = 0;
    enterHoldStartMs = 0;

    buz->playCue(BUZZER_CUE_LAP);
    led->on(200);
}

void LapTimer::finishLap() {
    DEBUG(">>> finishLap() CALLED - lapCount BEFORE=%u, wraparound=%d\n", lapCount, lapCountWraparound);
    
    lapTimes[lapCount] = rssiPeakTimeMs - startTimeMs;
    if (lapCount == 0 && lapCountWraparound == false) {
        lapTimes[0] = rssiPeakTimeMs - raceStartTimeMs;
    } else {
        lapTimes[lapCount] = rssiPeakTimeMs - startTimeMs;
    }
    recordRaceLap(lapTimes[lapCount]);
    // Record race-elapsed time at this crossing for RotorHazard timestamp
    lastCrossingRaceTimeMs = rssiPeakTimeMs - raceStartTimeMs;
    DEBUG("Lap finished, lap time = %u\n", lapTimes[lapCount]);

    const float trackDistance = selectedTrack.distance;
    if (trackDistance > 0) {
        totalDistanceTravelled += trackDistance;

        uint8_t maxLaps = conf->getMaxLaps();
        if (maxLaps > 0) {
            int lapsCompleted = lapCount + 1;
            if (lapCountWraparound) {
                lapsCompleted = LAPTIMER_LAP_HISTORY + (lapCount + 1);
            }
            int lapsRemaining = maxLaps - lapsCompleted;
            distanceRemaining = (lapsRemaining > 0) ? (lapsRemaining * trackDistance) : 0.0f;
        } else {
            distanceRemaining = 0.0f;
        }

        DEBUG("Distance: Travelled = %.2f m, Remaining = %.2f m\n",
              totalDistanceTravelled, distanceRemaining);
    }

    if ((lapCount + 1) % LAPTIMER_LAP_HISTORY == 0) {
        lapCountWraparound = true;
    }
    lapCount = (lapCount + 1) % LAPTIMER_LAP_HISTORY;
    lapAvailable = true;
    
    DEBUG(">>> finishLap() DONE - lapCount AFTER=%u, lapTime stored=%u\n", lapCount, lapTimes[lapCount == 0 ? LAPTIMER_LAP_HISTORY - 1 : lapCount - 1]);

#ifdef HAS_RGB_LED
    if (g_rgbLed) g_rgbLed->flashLap();
#endif

    if (webhooks && conf->getGateLEDsEnabled()) {
        webhooks->triggerLap();
    }
}

uint8_t LapTimer::getRssi() {
    // rssiCount is where the next sample goes, so it holds the oldest one.
    return rssi[(rssiCount + LAPTIMER_RSSI_HISTORY - 1) % LAPTIMER_RSSI_HISTORY];
}

uint32_t LapTimer::getLapTime() {
    uint32_t lapTime = 0;
    lapAvailable = false;
    if (lapCount == 0) {
        lapTime = lapTimes[LAPTIMER_LAP_HISTORY - 1];
    } else {
        lapTime = lapTimes[lapCount - 1];
    }
    return lapTime;
}

bool LapTimer::isLapAvailable() {
    return lapAvailable;
}

bool LapTimer::recordCrossing(uint32_t crossingMs) {
    if (state != RUNNING) return false;
    if ((int32_t)(crossingMs - raceStartTimeMs) < 0) return false;   // from before the start
    const bool isGate1 = (lapCount == 0 && !lapCountWraparound);
    if (!isGate1 && (int32_t)(crossingMs - startTimeMs) <= (int32_t)conf->getMinLapMs()) {
        DEBUG("[C5] crossing %u ms into the lap ignored (min lap %u)\n", crossingMs - startTimeMs, conf->getMinLapMs());
        return false;
    }
    rssiPeakTimeMs = crossingMs;
    finishLap();
    startLap();
    return true;
}

void LapTimer::addManualLap(uint32_t lapTimeMs) {
    DEBUG("addManualLap: Adding manual lap %u ms (lapCount=%u, wraparound=%d)\n", lapTimeMs, lapCount, lapCountWraparound);
    
    // Store the lap time in the circular buffer
    lapTimes[lapCount] = lapTimeMs;
    recordRaceLap(lapTimeMs);
    
    // Update distance tracking if track is set
    const float trackDistance = selectedTrack.distance;
    if (trackDistance > 0) {
        totalDistanceTravelled += trackDistance;
        
        uint8_t maxLaps = conf->getMaxLaps();
        if (maxLaps > 0) {
            int lapsCompleted = lapCount + 1;
            if (lapCountWraparound) {
                lapsCompleted = LAPTIMER_LAP_HISTORY + (lapCount + 1);
            }
            int lapsRemaining = maxLaps - lapsCompleted;
            distanceRemaining = (lapsRemaining > 0) ? (lapsRemaining * trackDistance) : 0.0f;
        } else {
            distanceRemaining = 0.0f;
        }
        
        DEBUG("Distance: Travelled = %.2f m, Remaining = %.2f m\n",
              totalDistanceTravelled, distanceRemaining);
    }
    
    // Handle lap count wraparound
    if ((lapCount + 1) % LAPTIMER_LAP_HISTORY == 0) {
        lapCountWraparound = true;
    }
    lapCount = (lapCount + 1) % LAPTIMER_LAP_HISTORY;
    
    // Update current lap start time if race is running
    if (state == RUNNING) {
        startTimeMs = millis();  // Reset current lap timer
    }
    
    DEBUG("addManualLap: lapCount now=%u, wraparound=%d\n", lapCount, lapCountWraparound);
}

bool LapTimer::isRaceRunning() {
    return (state == RUNNING || state == WAITING);
}

uint32_t LapTimer::getRaceTimeMs() {
    if (state == STOPPED) return 0;
    return millis() - raceStartTimeMs;
}

uint32_t LapTimer::getCurrentLapTimeMs() {
    if (state != RUNNING) return 0;
    return millis() - startTimeMs;
}

void LapTimer::recordRaceLap(uint32_t lapTimeMs) {
    const uint32_t n = raceLapTotal;
    if (n < LAPTIMER_RACE_LAPS) raceLaps[n] = lapTimeMs;
    raceLapTotal = n + 1;   // last, so a reader never counts an unwritten lap
}

void LapTimer::clearRaceLaps() {
    raceLapTotal = 0;
    raceKey = raceKey ? raceKey + 1 : (esp_random() | 1u);
}

// Gate 1 is the run up to the first pass, not a lap, so it never counts here.
uint32_t LapTimer::getFastestLapMs() {
    uint32_t fastest = UINT32_MAX;
    const uint32_t kept = keptRaceLaps();
    for (uint32_t i = 1; i < kept; i++) {
        if (raceLaps[i] > 0 && raceLaps[i] < fastest) {
            fastest = raceLaps[i];
        }
    }
    uint32_t result = (fastest == UINT32_MAX) ? 0 : fastest;
    static uint32_t s_lastLogMs = 0;
    if (millis() - s_lastLogMs >= 1000) {
        DEBUG("getFastestLapMs: lapCount=%u, fastest=%u, returning=%u\n", lapCount, fastest, result);
        s_lastLogMs = millis();
    }
    return result;
}

uint32_t LapTimer::getFastest3ConsecutiveMs() {
    static uint32_t s_lastLog3Ms = 0;
    bool doLog = (millis() - s_lastLog3Ms >= 1000);
    if (doLog) s_lastLog3Ms = millis();

    if (doLog) DEBUG("getFastest3ConsecutiveMs: lapCount=%u, wraparound=%d\n", lapCount, lapCountWraparound);

    const uint32_t kept = keptRaceLaps();
    if (kept < 4) {
        if (doLog) DEBUG("  Not enough laps yet (need Gate 1 and 3 laps)\n");
        return 0;
    }

    uint32_t fastestSum = UINT32_MAX;
    for (uint32_t i = 1; i + 2 < kept; i++) {
        if (raceLaps[i] > 0 && raceLaps[i+1] > 0 && raceLaps[i+2] > 0) {
            uint32_t sum = raceLaps[i] + raceLaps[i+1] + raceLaps[i+2];
            if (sum < fastestSum) {
                fastestSum = sum;
            }
        }
    }
    uint32_t result = (fastestSum == UINT32_MAX) ? 0 : fastestSum;
    if (doLog) DEBUG("  Returning: %u\n", result);
    return result;
}

uint8_t LapTimer::getLapCount() {
    if (lapCountWraparound) {
        return LAPTIMER_LAP_HISTORY + lapCount;
    }
    return lapCount;
}

void LapTimer::getLapTimesForSave(std::vector<uint32_t>& out) const {
    out.clear();
    const uint32_t kept = keptRaceLaps();
    out.assign(raceLaps, raceLaps + kept);
}

static void *allocCalibration(size_t bytes) {
    void *memory = heap_caps_malloc(bytes, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
    return memory ? memory : malloc(bytes);
}

bool LapTimer::startCalibrationWizard() {
    if (isRaceRunning()) return false;
    if (!calibrationRssi) calibrationRssi = (uint8_t *)allocCalibration(LAPTIMER_CALIBRATION_HISTORY);
    if (!calibrationTimestamps)
        calibrationTimestamps = (uint32_t *)allocCalibration(LAPTIMER_CALIBRATION_HISTORY * sizeof(uint32_t));
    if (!calibrationRssi || !calibrationTimestamps) return false;
    DEBUG("Calibration wizard started\n");
    calibrationRssiCount = 0;
    lastCalibrationSampleMs = 0;  // Reset sample timing
    state = CALIBRATION_WIZARD;   // last: the sampling loop records from here on
    buz->playCue(BUZZER_CUE_CALIB_START);
    led->on(300);
#ifdef HAS_RGB_LED
    if (g_rgbLed) g_rgbLed->flashGreen();
#endif
    return true;
}

void LapTimer::stopCalibrationWizard() {
    // A page can close its wizard late. That must not end a race.
    if (state != CALIBRATION_WIZARD) return;
    DEBUG("Calibration wizard stopped, recorded %u samples\n", calibrationRssiCount);
    state = STOPPED;
    buz->playCue(BUZZER_CUE_CALIB_STOP);
    led->on(300);
#ifdef HAS_RGB_LED
    if (g_rgbLed) g_rgbLed->flashReset();
#endif
}

uint16_t LapTimer::getCalibrationRssiCount() {
    return calibrationRssiCount;
}

uint8_t LapTimer::getCalibrationRssi(uint16_t index) {
    if (index < calibrationRssiCount) {
        return calibrationRssi[index];
    }
    return 0;
}

uint32_t LapTimer::getCalibrationTimestamp(uint16_t index) {
    if (index < calibrationRssiCount) {
        return calibrationTimestamps[index];
    }
    return 0;
}

void LapTimer::setTrack(const Track* track) {
    SelectedTrack next;
    if (track) {
        next.trackId = track->trackId;
        next.distance = track->distance;
        strlcpy(next.name, track->name.c_str(), sizeof(next.name));
    }
    portENTER_CRITICAL(&trackMux);
    selectedTrack = next;
    portEXIT_CRITICAL(&trackMux);
    totalDistanceTravelled = 0.0f;
    distanceRemaining = 0.0f;
    if (track) {
        DEBUG("Track selected: %s (%.2f m)\n", track->name.c_str(), track->distance);
    } else {
        DEBUG("Track deselected\n");
    }
}

uint32_t LapTimer::getLastCrossingRaceTimeMs() {
    return lastCrossingRaceTimeMs;
}

uint32_t LapTimer::getLastCrossingAbsoluteMs() {
    return raceStartTimeMs + lastCrossingRaceTimeMs;
}

uint32_t LapTimer::getRaceStartMs() {
    return raceStartTimeMs;
}

uint32_t LapTimer::getElapsedRaceTimeMs() {
    if (state != RUNNING) return 0;
    return millis() - raceStartTimeMs;
}

float LapTimer::getTotalDistance() {
    return totalDistanceTravelled;
}

float LapTimer::getDistanceRemaining() {
    return distanceRemaining;
}

void LapTimer::refreshTrack(const Track& track) {
    portENTER_CRITICAL(&trackMux);
    const bool selected = track.trackId && selectedTrack.trackId == track.trackId;
    portEXIT_CRITICAL(&trackMux);
    if (!selected) return;
    const float travelled = totalDistanceTravelled, remaining = distanceRemaining;
    setTrack(&track);
    totalDistanceTravelled = travelled;
    distanceRemaining = remaining;
}

Track LapTimer::getSelectedTrack() {
    portENTER_CRITICAL(&trackMux);
    const SelectedTrack copy = selectedTrack;
    portEXIT_CRITICAL(&trackMux);
    Track track{};
    track.trackId = copy.trackId;
    track.distance = copy.distance;
    track.name = copy.name;
    return track;
}

uint8_t LapTimer::getEffectiveEnterRssi() {
    return conf->getEnterRssi();
}

uint8_t LapTimer::getEffectiveExitRssi() {
    return conf->getExitRssi();
}

uint8_t LapTimer::getBaselineRssi() {
    return 0;
}

uint8_t LapTimer::getNoiseCeiling() {
    return 0;
}
