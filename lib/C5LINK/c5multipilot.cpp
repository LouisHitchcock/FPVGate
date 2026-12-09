#include "c5multipilot.h"
#ifdef ARDUINO_ARCH_ESP32
#include <esp_timer.h>
#include <esp_heap_caps.h>
#include "race_rssi_recorder.h"
#endif
#include <cstdlib>
#ifdef C5_TIMING_TRACE
#include <esp_heap_caps.h>
#endif

void C5MultiPilot::begin(Config *config, C5Link *link) {
    config_ = config;
    link_ = link;
    if (!updateMutex_) updateMutex_ = xSemaphoreCreateMutex();
    pendingCount_ = 0;
}

void C5MultiPilot::start(uint32_t raceStartMs) {
    xSemaphoreTake(updateMutex_, portMAX_DELAY);
    uint8_t mask = 0;
    for (uint8_t i = 0; i < 8; ++i)
        if (config_->getC5Frequency(i) && ((config_->getC5RaceMask() >> i) & 1)) mask |= 1u << i;
    racerMask_ = mask;
    racerCount_ = __builtin_popcount(mask);
    practiceMode_ = config_->getPracticeMode() != 0;
    maxLaps_ = practiceMode_ ? 0 : config_->getMaxLaps();
    minLapMs_ = config_->getMinLapMs();
    // The race clock is millis(); samples are stamped in micros().
    raceStartUs_ = micros() - (millis() - raceStartMs) * 1000u;
    portENTER_CRITICAL(&lapMux_);
    for (uint8_t i = 0; i < C5Link::C5_MAX_PILOTS; ++i) {
        inside_[i] = false;
        belowUs_[i] = 0;
        peak_[i] = {};
        lapCount_[i] = 0;
        discarded_[i] = 0;
        totalLaps_[i] = 0;
        bestLapMs_[i] = 0;
        best3ConsecMs_[i] = 0;
        capturePeak_[i] = 0;
    }
    crossingCount_ = 0;
    pendingCount_ = 0;
    manualMask_ = 0;
    finishedMask_ = 0;
    portEXIT_CRITICAL(&lapMux_);
    running_ = true;
    xSemaphoreGive(updateMutex_);
}

void C5MultiPilot::stop() {
    xSemaphoreTake(updateMutex_, portMAX_DELAY);
    running_ = false;
    xSemaphoreGive(updateMutex_);
}

void C5MultiPilot::clear() {
    xSemaphoreTake(updateMutex_, portMAX_DELAY);
    portENTER_CRITICAL(&lapMux_);
    memset(lapCount_, 0, sizeof(lapCount_));
    memset(discarded_, 0, sizeof(discarded_));
    memset(totalLaps_, 0, sizeof(totalLaps_));
    memset(bestLapMs_, 0, sizeof(bestLapMs_));
    memset(best3ConsecMs_, 0, sizeof(best3ConsecMs_));
    practiceMode_ = false;
    racerMask_ = racerCount_ = finishedMask_ = 0;
    pendingCount_ = crossingCount_ = manualMask_ = 0;
    portEXIT_CRITICAL(&lapMux_);
    xSemaphoreGive(updateMutex_);
}

uint8_t C5MultiPilot::finishedMask() {
    portENTER_CRITICAL(&lapMux_);
    const uint8_t mask = finishedMask_;
    portEXIT_CRITICAL(&lapMux_);
    return mask;
}

bool C5MultiPilot::allFinished() {
    return racerMask_ && (finishedMask() & racerMask_) == racerMask_;
}

// A pass is Enter -> Exit (with hysteresis), ending once the RSSI has stayed
// below Exit for PASS_MERGE_MS; it is timed at the middle of the first and
// last samples at its highest filtered value, as RotorHazard's nodes and its
// Marshal recalculation do. Each sample carries the C5's dump time
// mapped to micros(), so the peak time is exact to the sample (~1 ms per
// pilot in scan mode).
void C5MultiPilot::update(uint32_t nowMs) {
    (void)nowMs;
    if (!config_ || !link_) return;
    xSemaphoreTake(updateMutex_, portMAX_DELAY);
    Config::TimingProfile profiles[8];
    config_->readC5TimingProfiles(profiles);
    // The race roster is frozen by start(), including after stop for history.

    portENTER_CRITICAL(&lapMux_);
    uint8_t manual = manualMask_;
    manualMask_ = 0;
    portEXIT_CRITICAL(&lapMux_);
    if (manual && running_) {
        const uint32_t nowUs = micros();
        for (uint8_t i = 0; i < C5Link::C5_MAX_PILOTS; ++i)
            if ((manual >> i) & 1) crossing(i, nowUs, true);
    }

#if defined(C5_SHARED_MEDIAN_MS) && C5_SHARED_MEDIAN_MS > 0
    bool filterRosterChanged = false;
    for (uint8_t i = 0; i < C5Link::C5_MAX_PILOTS; ++i)
        filterRosterChanged |= filterFrequency_[i] != profiles[i].frequency;
    if (filterRosterChanged) {
        filterSettleUntilMs_ = nowMs + 100u; // native USB topology-settle interval
        for (uint8_t i = 0; i < C5Link::C5_MAX_PILOTS; ++i) {
            levelFilter_[i].reset();
            const uint8_t nadir=filterFrequency_[i] == profiles[i].frequency ? admission_[i].nadir : 254;
            admission_[i]=Admission{};
            admission_[i].nadir=nadir;
            if (filterFrequency_[i] != profiles[i].frequency) floorRaw_[i] = 0;
            filterFrequency_[i] = profiles[i].frequency;
            filtered_[i] = 0;
            inside_[i] = false;
            belowUs_[i] = 0;
        }
        filterSampledMask_ = 0;
    }
#endif
    for (uint8_t i = 0; i < C5Link::C5_MAX_PILOTS; ++i) {
        if (!profiles[i].frequency) {   // slot switched off
            filtered_[i] = 0;
            inside_[i] = false;
            belowUs_[i] = 0;
            continue;
        }
        const uint16_t enterHi = (uint16_t)profiles[i].enter * 4u;
        const uint16_t exitHi = (uint16_t)profiles[i].exit * 4u;
        uint16_t value = 0;
        uint32_t sampleUs = 0;
        while (link_->takeSample(i, value, sampleUs)) {
            bool showSample=true;
            bool captureSample=true;
            uint16_t detectionValue=0;
#if defined(C5_SHARED_MEDIAN_MS) && C5_SHARED_MEDIAN_MS > 0
            // The link already mapped the C5 capture clock to the S3 clock.
            // Filter after that mapping; do not change UART packet timing.
            const uint64_t now = (uint64_t)esp_timer_get_time();
            // Scan records map the cycle start to the receipt time, so later
            // slots can be stamped up to a cycle ahead of now. Treat those as
            // age 0; an unsigned wrap here reset the filter on every sample.
            const int32_t signedAgeUs = (int32_t)((uint32_t)now - sampleUs);
            const uint32_t ageUs = signedAgeUs > 0 ? (uint32_t)signedAgeUs : 0u;
            const uint32_t inputMs = (uint32_t)((now - ageUs) / 1000u);
            if ((filterSampledMask_ & (1u << i)) && inputMs - filterInputMs_[i] > 100) {
                if (inside_[i] && belowUs_[i]) endPass(i);
                inside_[i] = false;
                belowUs_[i] = 0;
                levelFilter_[i].reset();
                const uint8_t nadir=admission_[i].nadir;
                admission_[i]=Admission{};
                admission_[i].nadir=nadir;
            }
            filterSampledMask_ |= (uint8_t)(1u << i);
            filterInputMs_[i] = inputMs;
            uint32_t filteredMs = inputMs;
            if (!levelFilter_[i].push(value, filteredMs, C5_SHARED_MEDIAN_MS)) continue;
            // Keep the sample's fractional millisecond, with no window delay
            // added to pass timestamps. Unsigned subtraction handles wrap.
            sampleUs -= (inputMs - filteredMs) * 1000u;
            detectionValue=value;
            Admission& a=admission_[i];
            const uint8_t level=(uint8_t)(value/4u);
            const bool settling=(int32_t)(filteredMs-filterSettleUntilMs_)<0;
            if (settling) {
                a.held=false;a.jumping=false;inside_[i]=false;belowUs_[i]=0;
                captureSample=false;
                filtered_[i]=value;
            } else {
                if (level<a.nadir) a.nadir=level;
                const bool validGate=enterHi>exitHi;
                const bool wasJumping=a.jumping;
                const bool confirmed=rhusb::advanceJump(a,level,filteredMs,(uint8_t)(enterHi/4u),jumpConfig_);
                if (!wasJumping && a.jumping) a.jumpFull.start(value,sampleUs);
                else if (wasJumping) a.jumpFull.add(value,sampleUs);
                auto publishHeld=[&](const C5Peak& held) {
                    if (held.value>peakHold_[i]) peakHold_[i]=held.value;
                    portENTER_CRITICAL(&lapMux_);
                    rhPeak_[i].merge(held);
                    v1Peak_[i].merge(held);
                    if (held.value>capturePeak_[i]) capturePeak_[i]=held.value;
                    portEXIT_CRITICAL(&lapMux_);
                };
                if (confirmed) publishHeld(a.jumpFull);
                if (!validGate) { a.held=false;a.jumping=false;inside_[i]=false;belowUs_[i]=0; }
                if (validGate && !inside_[i] && !a.held && a.jumping && value>=enterHi) {
                    a.held=true;
                    enterUs_[i]=sampleUs;
                    passFloor_[i]=floorRaw_[i];
                    a.enterValue=value;
                    a.keptPeak=peak_[i];
                    peak_[i].start(value,sampleUs);
                }
                if (a.held) {
                    peak_[i].add(value,sampleUs);
                    if (value<exitHi) {
                        a.held=false;
                        a.jumpDropped=true;
                        peak_[i]=a.keptPeak;
                    } else if (!a.jumping) {
                        a.held=false;
                        inside_[i]=true;
                        edge(i,true,enterUs_[i],a.enterValue,enterHi/4);
                        belowUs_[i]=0;
                        if (a.jumpDropped) publishHeld(peak_[i]);
                    }
                }
                if (a.held || (a.jumping && !inside_[i])) continue;
                showSample=!a.jumping;
                if (showSample) filtered_[i]=value;
            } // settled admission
#elif defined(C5_TIMING_DIAGNOSTIC_NO_S3_EMA)
            // Bench-only isolation of the S3's additional smoothing stage.
            // Never enabled by a shipping target.
            filtered_[i] = value;
#else
            filtered_[i] = (uint16_t)(((uint32_t)filtered_[i] * 3 + value) / 4);
#endif
#if !defined(C5_SHARED_MEDIAN_MS) || C5_SHARED_MEDIAN_MS <= 0
            detectionValue=filtered_[i];
#endif
            if (showSample) {
                if (captureSample && filtered_[i] > peakHold_[i]) peakHold_[i] = filtered_[i];
                portENTER_CRITICAL(&lapMux_);
#ifdef C5_TIMING_TRACE
                if (traceActive_ && i == tracePilot_) {
                    if (!traceCount_) traceFirstUs_ = sampleUs;
                    const uint32_t elapsed = sampleUs - traceFirstUs_;
                    if (elapsed >= traceDurationUs_) traceActive_ = false;
                    else if (traceCount_ < TRACE_CAPACITY)
                        trace_[traceCount_++] = {elapsed, filtered_[i], value};
                    else { traceFull_ = true; traceActive_ = false; }
                }
#endif
                rhPeak_[i].add(filtered_[i], sampleUs);
                v1Peak_[i].add(filtered_[i], sampleUs);
                if (captureSample && filtered_[i] > capturePeak_[i]) capturePeak_[i] = filtered_[i];
                portEXIT_CRITICAL(&lapMux_);
                lastSampleUs_[i] = sampleUs;
            }
            if (!running_ && !passStream_) continue;
#if defined(C5_SHARED_MEDIAN_MS) && C5_SHARED_MEDIAN_MS > 0
            if (settling || enterHi<=exitHi) continue;
#endif
            const uint16_t f = detectionValue;
            if (!inside_[i]) {
                if (f >= enterHi) {
                    inside_[i] = true;
                    peak_[i].start(f, sampleUs);
                    enterUs_[i] = sampleUs;
                    passFloor_[i] = floorRaw_[i];
                    edge(i, true, sampleUs, f, enterHi / 4);
                    belowUs_[i] = 0;
                } else {
                    floorRaw_[i] = floorRaw_[i] ? (7u * floorRaw_[i] + f) / 8u : f;
                }
                continue;
            }
            peak_[i].add(f, sampleUs);
            if (belowUs_[i]) {
                if (f >= enterHi) {
                    edge(i, true, sampleUs, f, enterHi / 4);
                    belowUs_[i] = 0;   // back above Enter: the same pass
                } else if (sampleUs - belowUs_[i] >= PASS_MERGE_MS * 1000u) endPass(i);
                continue;
            }
#if defined(C5_SHARED_MEDIAN_MS) && C5_SHARED_MEDIAN_MS > 0
            if (f < exitHi) belowUs_[i] = sampleUs | 1u;    // same strict Exit comparison as native USB
#else
            if (f <= exitHi) belowUs_[i] = sampleUs | 1u;   // never 0, which means "above Exit"
#endif
            if (belowUs_[i]) {
                exitUs_[i] = sampleUs;
                edge(i, false, sampleUs, f, exitHi / 4);
            }
        }
        // Samples stopped (slot retuned, link dropped): finish a pass that was waiting to end.
        if (inside_[i] && belowUs_[i] && micros() - belowUs_[i] >= PASS_MERGE_MS * 1000u) endPass(i);
    }
    xSemaphoreGive(updateMutex_);
}

// The pass is over: report it, timed at its peak.
void C5MultiPilot::endPass(uint8_t pilot) {
    inside_[pilot] = false;
    belowUs_[pilot] = 0;
    if (passStream_) {
        portENTER_CRITICAL(&lapMux_);
        if (passCount_ < PASS_QUEUE)
            passes_[passCount_++] = {pilot, peak_[pilot].middleUs(), peak_[pilot].levelMiddleUs(), peak_[pilot].value,
                                     enterUs_[pilot], exitUs_[pilot], config_->getC5Frequency(pilot), uint16_t(passFloor_[pilot] ? passFloor_[pilot] : UINT16_MAX)};
        else
            passQueueFull_ = passQueueFull_ + 1;
        portEXIT_CRITICAL(&lapMux_);
    }
    if (running_) crossing(pilot, peak_[pilot].middleUs());
}

// LapTimer's rules for every slot: the first pass after the start is Gate 1
// (timed from the start), then pass to pass, ignoring passes inside the
// minimum lap time (except a manual lap: the race director meant it).
void C5MultiPilot::crossing(uint8_t pilot, uint32_t crossingUs, bool manual) {
    const bool racer = (racerMask_ >> pilot) & 1;
    if (racer && ((finishedMask_ >> pilot) & 1)) return;
    if ((int32_t)(crossingUs - raceStartUs_) <= 0) return;   // from before the start
    if (racer && racerCount_ == 1) {
        portENTER_CRITICAL(&lapMux_);
        if (crossingCount_ < CROSSING_QUEUE) crossings_[crossingCount_++] = crossingUs;
        portEXIT_CRITICAL(&lapMux_);
    }
    const uint8_t n = lapCount_[pilot];
    uint32_t lapUs;
    if (n == 0) {
        lapUs = crossingUs - raceStartUs_;
    } else {
        lapUs = crossingUs - lastCrossingUs_[pilot];
        if (!manual && lapUs <= minLapMs_ * 1000u) return;
    }
    lastCrossingUs_[pilot] = crossingUs;
    const uint32_t lapMs = (lapUs + 500u) / 1000u;
    portENTER_CRITICAL(&lapMux_);
    const uint16_t lapIdx = totalLaps_[pilot];
    if (totalLaps_[pilot] < 65535u) totalLaps_[pilot]++;
    if (n < MAX_RACE_LAPS) {
        laps_[pilot][n] = lapMs;
        lapCount_[pilot] = (uint8_t)(n + 1);
    } else if (practiceMode_ && MAX_RACE_LAPS > 2) {
        // Keep laps_[pilot][0] (Gate 1) and roll the latest 63 laps with zero heap growth.
        for (uint8_t k = 1; k + 1 < MAX_RACE_LAPS; ++k) {
            laps_[pilot][k] = laps_[pilot][k + 1];
        }
        laps_[pilot][MAX_RACE_LAPS - 1] = lapMs;
        const uint64_t d = discarded_[pilot];
        discarded_[pilot] = (d & 1ULL) | ((d >> 1) & ~1ULL);
    }
    // Discarded passes just before this one fold into its counted time.
    const uint64_t discarded = discarded_[pilot];
    const uint8_t at = lapCount_[pilot] - 1;
    uint32_t countedMs = lapMs;
    for (int k = (int)at - 1; k >= 0 && ((discarded >> k) & 1); --k) countedMs += laps_[pilot][k];
    const uint16_t dropped = (uint16_t)__builtin_popcountll(discarded);
    const uint16_t countedLap = lapIdx >= dropped ? (uint16_t)(lapIdx - dropped) : 0;
    if (discarded) {
        recountLocked(pilot);
    } else {
        if (lapIdx > 0) {
            if (!bestLapMs_[pilot] || lapMs < bestLapMs_[pilot]) bestLapMs_[pilot] = lapMs;
            const uint8_t curN = lapCount_[pilot];
            if (curN >= 4) {
                const uint32_t sum3 = laps_[pilot][curN - 3] + laps_[pilot][curN - 2] + laps_[pilot][curN - 1];
                if (!best3ConsecMs_[pilot] || sum3 < best3ConsecMs_[pilot]) best3ConsecMs_[pilot] = sum3;
            }
        }
        if (!practiceMode_ && racer && maxLaps_ > 0 && n >= maxLaps_) finishedMask_ |= 1u << pilot;
    }
    const C5LapEvent lap = {pilot, lapIdx, lapMs, racer, countedLap, countedMs};
    if (pendingCount_ < LAP_QUEUE) pending_[pendingCount_++] = lap;
    portEXIT_CRITICAL(&lapMux_);
}

bool C5MultiPilot::takeLap(C5LapEvent &event) {
    bool got = false;
    portENTER_CRITICAL(&lapMux_);
    if (pendingCount_) {
        event = pending_[0];
        for (uint8_t i = 1; i < pendingCount_; ++i) pending_[i - 1] = pending_[i];
        --pendingCount_;
        got = true;
    }
    portEXIT_CRITICAL(&lapMux_);
    return got;
}

bool C5MultiPilot::takePass(C5Pass &pass) {
    bool got = false;
    portENTER_CRITICAL(&lapMux_);
    if (passCount_) {
        pass = passes_[0];
        for (uint8_t i = 1; i < passCount_; ++i) passes_[i - 1] = passes_[i];
        --passCount_;
        got = true;
    }
    portEXIT_CRITICAL(&lapMux_);
    return got;
}

// Read and restart from the current value. A sample landing between the
// two lines is at worst missed from this frame's peak, never stuck in it.
uint16_t C5MultiPilot::takePeakHold(uint8_t pilot) {
    if (pilot >= C5Link::C5_MAX_PILOTS) return 0;
    const uint16_t v = peakHold_[pilot];
    peakHold_[pilot] = filtered_[pilot];
    return v;
}

// Read and restart from the latest sample, under the lock so a value and its
// times always belong together.
C5Peak C5MultiPilot::takeRhPeak(uint8_t pilot) {
    if (pilot >= C5Link::C5_MAX_PILOTS) return {};
    portENTER_CRITICAL(&lapMux_);
    const C5Peak p = rhPeak_[pilot];
    rhPeak_[pilot].start(filtered_[pilot], lastSampleUs_[pilot]);
    portEXIT_CRITICAL(&lapMux_);
    return p;
}

bool C5MultiPilot::takeRaceCrossing(uint32_t &crossingUs) {
    bool got = false;
    portENTER_CRITICAL(&lapMux_);
    if (crossingCount_) {
        crossingUs = crossings_[0];
        for (uint8_t i = 1; i < crossingCount_; ++i) crossings_[i - 1] = crossings_[i];
        --crossingCount_;
        got = true;
    }
    portEXIT_CRITICAL(&lapMux_);
    return got;
}

void C5MultiPilot::takeCaptureFrame(uint8_t* values) {
    portENTER_CRITICAL(&lapMux_);
    for (uint8_t i = 0; i < 8; ++i) {
        values[i] = capturePeak_[i] / 4;
        capturePeak_[i] = 0;
    }
    portEXIT_CRITICAL(&lapMux_);
}

uint8_t C5MultiPilot::copyLaps(uint8_t pilot, uint32_t *out, uint8_t max) {
    if (pilot >= C5Link::C5_MAX_PILOTS) return 0;
    portENTER_CRITICAL(&lapMux_);
    const uint8_t n = lapCount_[pilot];
    const uint64_t discarded = discarded_[pilot];
    uint8_t c = 0;
    uint32_t carry = 0;
    for (uint8_t k = 0; k < n && c < max; ++k) {
        carry += laps_[pilot][k];
        if ((discarded >> k) & 1) continue;
        out[c++] = carry;
        carry = 0;
    }
    portEXIT_CRITICAL(&lapMux_);
    return c;
}

uint8_t C5MultiPilot::copyRawLaps(uint8_t pilot, uint32_t *out, uint8_t max, uint64_t *discarded) {
    if (pilot >= C5Link::C5_MAX_PILOTS) return 0;
    portENTER_CRITICAL(&lapMux_);
    const uint8_t n = lapCount_[pilot] < max ? lapCount_[pilot] : max;
    memcpy(out, laps_[pilot], n * sizeof(uint32_t));
    if (discarded) *discarded = discarded_[pilot] & (n >= 64 ? ~0ULL : ((1ULL << n) - 1));
    portEXIT_CRITICAL(&lapMux_);
    return n;
}

bool C5MultiPilot::setLapDiscarded(uint8_t pilot, uint8_t index, bool discard) {
    if (pilot >= C5Link::C5_MAX_PILOTS || !updateMutex_) return false;
    xSemaphoreTake(updateMutex_, portMAX_DELAY);
    bool ok = false;
    if (running_) {
        portENTER_CRITICAL(&lapMux_);
        if (index < lapCount_[pilot]) {
            const uint64_t bit = 1ULL << index;
            discarded_[pilot] = discard ? (discarded_[pilot] | bit) : (discarded_[pilot] & ~bit);
            recountLocked(pilot);
            ok = true;
        }
        portEXIT_CRITICAL(&lapMux_);
    }
    xSemaphoreGive(updateMutex_);
    return ok;
}

void C5MultiPilot::recountLocked(uint8_t pilot) {
    const uint8_t n = lapCount_[pilot];
    const uint64_t discarded = discarded_[pilot];
    uint32_t counted[MAX_RACE_LAPS];
    uint8_t c = 0;
    uint32_t carry = 0;
    for (uint8_t k = 0; k < n; ++k) {
        carry += laps_[pilot][k];
        if ((discarded >> k) & 1) continue;
        counted[c++] = carry;
        carry = 0;
    }
    uint32_t best1 = 0, best3 = 0;
    for (uint8_t k = 1; k < c; ++k) {
        if (!best1 || counted[k] < best1) best1 = counted[k];
        if (k >= 3) {
            const uint32_t s3 = counted[k - 2] + counted[k - 1] + counted[k];
            if (!best3 || s3 < best3) best3 = s3;
        }
    }
    bestLapMs_[pilot] = best1;
    best3ConsecMs_[pilot] = best3;
    // Discarding a finishing lap puts the pilot back in the race.
    const bool racer = (racerMask_ >> pilot) & 1;
    if (!practiceMode_ && racer && maxLaps_ > 0 && c > maxLaps_) finishedMask_ |= (uint8_t)(1u << pilot);
    else finishedMask_ &= (uint8_t)~(1u << pilot);
}

uint16_t C5MultiPilot::totalLaps(uint8_t pilot) {
    if (pilot >= C5Link::C5_MAX_PILOTS) return 0;
    portENTER_CRITICAL(&lapMux_);
    const uint16_t dropped = (uint16_t)__builtin_popcountll(discarded_[pilot]);
    const uint16_t v = totalLaps_[pilot] > dropped ? (uint16_t)(totalLaps_[pilot] - dropped) : 0;
    portEXIT_CRITICAL(&lapMux_);
    return v;
}

uint32_t C5MultiPilot::bestLapMs(uint8_t pilot) {
    if (pilot >= C5Link::C5_MAX_PILOTS) return 0;
    portENTER_CRITICAL(&lapMux_);
    const uint32_t v = bestLapMs_[pilot];
    portEXIT_CRITICAL(&lapMux_);
    return v;
}

uint32_t C5MultiPilot::best3ConsecMs(uint8_t pilot) {
    if (pilot >= C5Link::C5_MAX_PILOTS) return 0;
    portENTER_CRITICAL(&lapMux_);
    const uint32_t v = best3ConsecMs_[pilot];
    portEXIT_CRITICAL(&lapMux_);
    return v;
}

bool C5MultiPilot::requestManualLap(uint8_t pilot) {
    if (pilot >= C5Link::C5_MAX_PILOTS || !running_ || !((racerMask_ >> pilot) & 1)) return false;
    portENTER_CRITICAL(&lapMux_);
    if ((finishedMask_ >> pilot) & 1) {
        portEXIT_CRITICAL(&lapMux_);
        return false;
    }
    manualMask_ |= (uint8_t)(1u << pilot);
    portEXIT_CRITICAL(&lapMux_);
    return true;
}

void C5MultiPilot::setMinLapMs(uint32_t ms) {
    if (!updateMutex_) {
        minLapMs_ = ms;
        return;
    }
    xSemaphoreTake(updateMutex_, portMAX_DELAY);
    minLapMs_ = ms;
    xSemaphoreGive(updateMutex_);
}

void C5MultiPilot::updateLiveRoster() {
    if (!config_ || !updateMutex_) return;
    xSemaphoreTake(updateMutex_, portMAX_DELAY);
    if (running_) {
        uint8_t mask = 0;
        for (uint8_t i = 0; i < C5Link::C5_MAX_PILOTS; ++i)
            if (config_->getC5Frequency(i) && ((config_->getC5RaceMask() >> i) & 1)) mask |= (uint8_t)(1u << i);
        racerMask_ = mask;
        racerCount_ = __builtin_popcount(mask);
        portENTER_CRITICAL(&lapMux_);
        finishedMask_ &= mask;
        if (maxLaps_ > 0) {
            for (uint8_t i = 0; i < C5Link::C5_MAX_PILOTS; ++i) {
                if ((mask >> i) & 1) {
                    if (lapCount_[i] - __builtin_popcountll(discarded_[i]) > maxLaps_) finishedMask_ |= (uint8_t)(1u << i);
                    else finishedMask_ &= (uint8_t)~(1u << i);
                }
            }
        } else {
            finishedMask_ = 0;
        }
        portEXIT_CRITICAL(&lapMux_);
    }
    xSemaphoreGive(updateMutex_);
}

bool C5MultiPilot::deleteLap(uint8_t pilot, uint8_t index, bool merge) {
    if (pilot >= C5Link::C5_MAX_PILOTS || !updateMutex_) return false;
    xSemaphoreTake(updateMutex_, portMAX_DELAY);
    bool ok = false;
    if (running_) {
        portENTER_CRITICAL(&lapMux_);
        const uint8_t n = lapCount_[pilot];
        if (index < n) {
            if (merge && index > 0 && index + 1 < n) {
                laps_[pilot][index + 1] += laps_[pilot][index];
            }
            for (uint8_t k = index; k + 1 < n; ++k) {
                laps_[pilot][k] = laps_[pilot][k + 1];
            }
            const uint8_t newCount = (uint8_t)(n - 1);
            laps_[pilot][newCount] = 0;
            lapCount_[pilot] = newCount;
            const uint64_t d = discarded_[pilot];
            const uint64_t below = index ? (d & ((1ULL << index) - 1)) : 0;
            const uint64_t above = index + 1 < 64 ? ((d >> (index + 1)) << index) : 0;
            discarded_[pilot] = below | above;
            if (totalLaps_[pilot] > 0) totalLaps_[pilot]--;
            uint32_t sumMs = 0, best1 = 0, best3 = 0;
            for (uint8_t k = 0; k < newCount; ++k) {
                sumMs += laps_[pilot][k];
                if (k > 0 && (!best1 || laps_[pilot][k] < best1)) best1 = laps_[pilot][k];
                if (k >= 3) {
                    const uint32_t s3 = laps_[pilot][k - 2] + laps_[pilot][k - 1] + laps_[pilot][k];
                    if (!best3 || s3 < best3) best3 = s3;
                }
            }
            bestLapMs_[pilot] = best1;
            best3ConsecMs_[pilot] = best3;
            lastCrossingUs_[pilot] = raceStartUs_ + sumMs * 1000u;
            if (maxLaps_ == 0 || newCount <= maxLaps_) {
                finishedMask_ &= (uint8_t)~(1u << pilot);
            }
            if (discarded_[pilot]) recountLocked(pilot);
            ok = true;
        }
        portEXIT_CRITICAL(&lapMux_);
    }
    xSemaphoreGive(updateMutex_);
    return ok;
}

bool C5MultiPilot::setPilotLaps(uint8_t pilot, const uint32_t* lapMs, uint8_t count) {
    if (pilot >= C5Link::C5_MAX_PILOTS || !updateMutex_ || count > MAX_RACE_LAPS) return false;
    if (count > 0 && !lapMs) return false;
    xSemaphoreTake(updateMutex_, portMAX_DELAY);
    bool ok = false;
    if (running_ && ((racerMask_ >> pilot) & 1u)) {
        portENTER_CRITICAL(&lapMux_);
        uint32_t sumMs = 0, best1 = 0, best3 = 0;
        for (uint8_t k = 0; k < count; ++k) {
            laps_[pilot][k] = lapMs[k];
            sumMs += lapMs[k];
            if (k > 0 && (!best1 || lapMs[k] < best1)) best1 = lapMs[k];
            if (k >= 3) {
                const uint32_t s3 = lapMs[k - 2] + lapMs[k - 1] + lapMs[k];
                if (!best3 || s3 < best3) best3 = s3;
            }
        }
        for (uint8_t k = count; k < MAX_RACE_LAPS; ++k) laps_[pilot][k] = 0;
        lapCount_[pilot] = count;
        discarded_[pilot] = 0;
        totalLaps_[pilot] = count;
        bestLapMs_[pilot] = best1;
        best3ConsecMs_[pilot] = best3;
        lastCrossingUs_[pilot] = count > 0 ? (raceStartUs_ + (uint64_t)sumMs * 1000ULL) : 0;
        if (maxLaps_ > 0 && count > maxLaps_) finishedMask_ |= (uint8_t)(1u << pilot);
        else finishedMask_ &= (uint8_t)~(1u << pilot);
        ok = true;
        portEXIT_CRITICAL(&lapMux_);
    }
    xSemaphoreGive(updateMutex_);
    return ok;
}

namespace {
struct RecalcWorkspace {
    uint8_t enter[C5Link::C5_MAX_PILOTS];
    uint8_t exit[C5Link::C5_MAX_PILOTS];
    uint8_t pilotMask;
    uint32_t minLapMs;
    bool crossing[C5Link::C5_MAX_PILOTS];
    uint8_t peak[C5Link::C5_MAX_PILOTS];
    uint32_t peakFirstMs[C5Link::C5_MAX_PILOTS];
    uint32_t peakLastMs[C5Link::C5_MAX_PILOTS];
    uint32_t belowMs[C5Link::C5_MAX_PILOTS];
    uint32_t lastPassMs[C5Link::C5_MAX_PILOTS];
    uint32_t laps[C5Link::C5_MAX_PILOTS][C5MultiPilot::MAX_RACE_LAPS];
    uint8_t lapCount[C5Link::C5_MAX_PILOTS];

    void closePass(uint8_t p) {
        uint32_t passMs = peakFirstMs[p] + (peakLastMs[p] - peakFirstMs[p]) / 2u;
        if (passMs == 0) passMs = 1;
        const uint8_t n = lapCount[p];
        if (n == 0) {
            laps[p][0] = passMs;
            lapCount[p] = 1;
            lastPassMs[p] = passMs;
        } else if (passMs > lastPassMs[p] && (passMs - lastPassMs[p]) > minLapMs) {
            const uint32_t lapMs = passMs - lastPassMs[p];
            lastPassMs[p] = passMs;
            if (n < C5MultiPilot::MAX_RACE_LAPS) {
                laps[p][n] = lapMs;
                lapCount[p] = (uint8_t)(n + 1);
            }
        }
        crossing[p] = false;
        peak[p] = 0;
        belowMs[p] = 0;
    }
};

static bool onRecalcFrame(uint32_t elapsedMs, const uint8_t values[8], void* ctx) {
    auto* ws = static_cast<RecalcWorkspace*>(ctx);
    for (uint8_t p = 0; p < C5Link::C5_MAX_PILOTS; ++p) {
        if (!((ws->pilotMask >> p) & 1)) continue;
        const uint8_t v = values[p];
        if (!ws->crossing[p]) {
            if (v >= ws->enter[p]) {
                ws->crossing[p] = true;
                ws->peak[p] = v;
                ws->peakFirstMs[p] = elapsedMs;
                ws->peakLastMs[p] = elapsedMs;
                ws->belowMs[p] = 0;
            }
        } else {
            if (v > ws->peak[p]) {
                ws->peak[p] = v;
                ws->peakFirstMs[p] = elapsedMs;
                ws->peakLastMs[p] = elapsedMs;
            } else if (v == ws->peak[p]) {
                ws->peakLastMs[p] = elapsedMs;
            }
            if (v < ws->exit[p]) {
                if (ws->belowMs[p] == 0) ws->belowMs[p] = elapsedMs ? elapsedMs : 1u;
                if (elapsedMs >= ws->belowMs[p] && (elapsedMs - ws->belowMs[p]) >= 50u) {
                    ws->closePass(p);
                }
            } else {
                ws->belowMs[p] = 0;
            }
        }
    }
    return true;
}
}  // namespace

bool C5MultiPilot::applyRecalculatedFrames(
    bool (*streamFn)(bool (*onFrame)(uint32_t, const uint8_t[8], void*), void* ctx, void* user),
    void* user, int8_t pilotFilter) {
    if (!config_ || !updateMutex_ || !streamFn || !running_) return false;
    if (pilotFilter >= (int8_t)C5Link::C5_MAX_PILOTS) return false;

    Config::TimingProfile profiles[8];
    config_->readC5TimingProfiles(profiles);

    uint8_t targetMask = 0;
    if (pilotFilter >= 0) {
        if (profiles[pilotFilter].frequency) targetMask = (uint8_t)(1u << pilotFilter);
    } else {
        for (uint8_t i = 0; i < C5Link::C5_MAX_PILOTS; ++i)
            if (profiles[i].frequency) targetMask |= (uint8_t)(1u << i);
    }
    if (!targetMask) return false;

    RecalcWorkspace* ws = nullptr;
#ifdef ARDUINO_ARCH_ESP32
    ws = static_cast<RecalcWorkspace*>(heap_caps_calloc(1, sizeof(RecalcWorkspace), MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT));
    if (!ws) ws = static_cast<RecalcWorkspace*>(calloc(1, sizeof(RecalcWorkspace)));
#else
    ws = static_cast<RecalcWorkspace*>(calloc(1, sizeof(RecalcWorkspace)));
#endif
    if (!ws) return false;

    ws->pilotMask = targetMask;
    ws->minLapMs = minLapMs_;
    for (uint8_t i = 0; i < C5Link::C5_MAX_PILOTS; ++i) {
        ws->enter[i] = profiles[i].enter;
        ws->exit[i] = profiles[i].exit;
    }

    // Stream frames WITHOUT holding updateMutex_ so c5Task never stalls on SD I/O.
    const bool streamed = streamFn(onRecalcFrame, ws, user);
    if (!streamed) {
        free(ws);
        return false;
    }
    for (uint8_t p = 0; p < C5Link::C5_MAX_PILOTS; ++p) {
        if (((ws->pilotMask >> p) & 1) && ws->crossing[p] && ws->belowMs[p] > 0) {
            ws->closePass(p);
        }
    }

    xSemaphoreTake(updateMutex_, portMAX_DELAY);
    const bool stillRunning = running_;
    if (stillRunning) {
        portENTER_CRITICAL(&lapMux_);
        for (uint8_t p = 0; p < C5Link::C5_MAX_PILOTS; ++p) {
            if (!((ws->pilotMask >> p) & 1)) continue;
            const uint8_t n = ws->lapCount[p];
            memcpy(laps_[p], ws->laps[p], n * sizeof(uint32_t));
            if (n < MAX_RACE_LAPS) memset(laps_[p] + n, 0, (MAX_RACE_LAPS - n) * sizeof(uint32_t));
            lapCount_[p] = n;
            discarded_[p] = 0;
            totalLaps_[p] = n;
            uint32_t sumMs = 0, best1 = 0, best3 = 0;
            for (uint8_t k = 0; k < n; ++k) {
                sumMs += laps_[p][k];
                if (k > 0 && (!best1 || laps_[p][k] < best1)) best1 = laps_[p][k];
                if (k >= 3) {
                    const uint32_t s3 = laps_[p][k - 2] + laps_[p][k - 1] + laps_[p][k];
                    if (!best3 || s3 < best3) best3 = s3;
                }
            }
            bestLapMs_[p] = best1;
            best3ConsecMs_[p] = best3;
            lastCrossingUs_[p] = raceStartUs_ + sumMs * 1000u;
            if (((racerMask_ >> p) & 1) && maxLaps_ > 0 && n > maxLaps_) {
                finishedMask_ |= (uint8_t)(1u << p);
            } else {
                finishedMask_ &= (uint8_t)~(1u << p);
            }
        }
        pendingCount_ = 0;
        crossingCount_ = 0;
        portEXIT_CRITICAL(&lapMux_);
    }
    xSemaphoreGive(updateMutex_);
    free(ws);
    return stillRunning;
}

#ifdef ARDUINO_ARCH_ESP32
static bool streamRecorderAdapter(bool (*onFrame)(uint32_t, const uint8_t[8], void*), void* ctx, void* user) {
    auto* rec = static_cast<RaceRssiRecorder*>(user);
    return rec && rec->streamActiveFrames(onFrame, ctx);
}

bool C5MultiPilot::recalculateFromRecorder(RaceRssiRecorder* recorder, int8_t pilotFilter) {
    if (!recorder) return false;
    return applyRecalculatedFrames(streamRecorderAdapter, recorder, pilotFilter);
}
#endif

#ifdef C5_TIMING_TRACE
bool C5MultiPilot::startTrace(uint8_t pilot, uint32_t durationMs) {
    if (pilot >= C5Link::C5_MAX_PILOTS || !durationMs || durationMs > 180000) return false;
    portENTER_CRITICAL(&lapMux_);
    if (traceActive_ || traceReading_ || traceAllocating_) { portEXIT_CRITICAL(&lapMux_); return false; }
    traceAllocating_ = true;
    portEXIT_CRITICAL(&lapMux_);
    if (!trace_) trace_ = static_cast<TraceSample*>(heap_caps_malloc(
        TRACE_CAPACITY * sizeof(TraceSample), MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT));
    portENTER_CRITICAL(&lapMux_);
    traceAllocating_ = false;
    if (!trace_) { portEXIT_CRITICAL(&lapMux_); return false; }
    tracePilot_ = pilot;
    traceDurationUs_ = durationMs * 1000u;
    traceCount_ = traceFirstUs_ = 0;
    traceFull_ = false;
    traceActive_ = true;
    portEXIT_CRITICAL(&lapMux_);
    return true;
}

void C5MultiPilot::stopTrace() {
    portENTER_CRITICAL(&lapMux_);
    traceActive_ = false;
    portEXIT_CRITICAL(&lapMux_);
}

C5MultiPilot::TraceInfo C5MultiPilot::traceInfo() {
    portENTER_CRITICAL(&lapMux_);
    const TraceInfo info = {traceActive_, traceFull_, traceCount_, traceFirstUs_, tracePilot_};
    portEXIT_CRITICAL(&lapMux_);
    return info;
}

const C5MultiPilot::TraceSample* C5MultiPilot::beginTraceRead(size_t& bytes) {
    portENTER_CRITICAL(&lapMux_);
    if (traceActive_ || traceAllocating_ || traceReading_ || !traceCount_) {
        portEXIT_CRITICAL(&lapMux_);
        return nullptr;
    }
    traceReading_ = true;
    bytes = traceCount_ * sizeof(TraceSample);
    portEXIT_CRITICAL(&lapMux_);
    return trace_;
}

void C5MultiPilot::endTraceRead() {
    portENTER_CRITICAL(&lapMux_);
    traceReading_ = false;
    portEXIT_CRITICAL(&lapMux_);
}
#endif

void C5MultiPilot::edge(uint8_t pilot, bool entering, uint32_t us, uint16_t raw, uint8_t threshold) {
    C5EdgeEvent event{pilot, threshold, entering, us, raw, peak_[pilot].value, config_->getC5Frequency(pilot)};
    portENTER_CRITICAL(&lapMux_);
    if (edgeCount_ < 32) {
        edges_[(edgeRead_ + edgeCount_) % 32] = event;
        ++edgeCount_;
    }
    portEXIT_CRITICAL(&lapMux_);
}

bool C5MultiPilot::takeEdge(C5EdgeEvent& event) {
    portENTER_CRITICAL(&lapMux_);
    bool got = edgeCount_ != 0;
    if (got) {
        event = edges_[edgeRead_];
        edgeRead_ = (edgeRead_ + 1) % 32;
        --edgeCount_;
    }
    portEXIT_CRITICAL(&lapMux_);
    return got;
}

C5Peak C5MultiPilot::takeV1Peak(uint8_t pilot) {
    if (pilot >= C5Link::C5_MAX_PILOTS) return {};
    portENTER_CRITICAL(&lapMux_);
    C5Peak peak = v1Peak_[pilot];
    v1Peak_[pilot] = {};
    portEXIT_CRITICAL(&lapMux_);
    return peak;
}
