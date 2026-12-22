#include "c5multipilot.h"
#ifdef ARDUINO_ARCH_ESP32
#include <esp_timer.h>
#endif
#ifdef C5_TIMING_TRACE
#include <esp_heap_caps.h>
#endif

void C5MultiPilot::begin(Config *config, C5Link *link) {
    config_ = config;
    link_ = link;
    if (!updateMutex_) updateMutex_ = xSemaphoreCreateMutex();
    pendingCount_ = 0;
}

void C5MultiPilot::start(uint32_t raceStartMs, uint32_t heatMs, uint32_t graceMs) {
    xSemaphoreTake(updateMutex_, portMAX_DELAY);
    uint8_t mask = 0;
    for (uint8_t i = 0; i < 8; ++i)
        if (config_->getC5Frequency(i) && ((config_->getC5RaceMask() >> i) & 1)) mask |= 1u << i;
    const bool practice = config_->getPracticeMode() != 0;
    maxLaps_ = practice ? 0 : config_->getMaxLaps();
    minLapMs_ = config_->getMinLapMs();
    // Keep the race origin in the same extended clock used to unwrap C5 samples.
    const int64_t nowUs = esp_timer_get_time();
    raceStartUs_ = nowUs - (uint32_t)((uint32_t)(nowUs / 1000) - raceStartMs) * 1000ll;
    portENTER_CRITICAL(&lapMux_);
    racerMask_ = mask;
    racerCount_ = __builtin_popcount(mask);
    practiceMode_ = practice;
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
    graceMask_ = 0;
    heatUs_ = practice ? 0 : heatMs * 1000u;
    cutoffUs_ = heatUs_ ? heatUs_ + graceMs * 1000u : 0;
    ++lapRevision_;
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
    racerMask_ = racerCount_ = finishedMask_ = graceMask_ = 0;
    heatUs_ = cutoffUs_ = 0;
    pendingCount_ = crossingCount_ = manualMask_ = 0;
    ++lapRevision_;
    portEXIT_CRITICAL(&lapMux_);
    xSemaphoreGive(updateMutex_);
}

uint8_t C5MultiPilot::finishedMask() {
    portENTER_CRITICAL(&lapMux_);
    const uint8_t mask = finishedMask_ | graceMask_;
    portEXIT_CRITICAL(&lapMux_);
    return mask;
}

bool C5MultiPilot::finishedInGrace() {
    portENTER_CRITICAL(&lapMux_);
    const bool inGrace = graceMask_ != 0;
    portEXIT_CRITICAL(&lapMux_);
    return inGrace;
}

bool C5MultiPilot::allFinished() {
    portENTER_CRITICAL(&lapMux_);
    const bool finished = racerMask_ && ((finishedMask_ | graceMask_) & racerMask_) == racerMask_;
    portEXIT_CRITICAL(&lapMux_);
    return finished;
}

bool C5MultiPilot::lapCapacityReached() {
    portENTER_CRITICAL(&lapMux_);
    bool full = false;
    if (!practiceMode_) {
        for (uint8_t pilot = 0; pilot < C5Link::C5_MAX_PILOTS; ++pilot) {
            full |= ((racerMask_ >> pilot) & 1u) && lapCount_[pilot] == MAX_RACE_LAPS;
        }
    }
    portEXIT_CRITICAL(&lapMux_);
    return full;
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
    if (racer && (((finishedMask_ | graceMask_) >> pilot) & 1)) return;
    const int64_t nowUs = esp_timer_get_time();
    const int64_t elapsedUs = nowUs - raceStartUs_ + (int32_t)(crossingUs - (uint32_t)nowUs);
    if (elapsedUs <= 0) return;
    // The cutoff is in the receiver's mapped sample clock. A delayed
    // controller or a late-closing peak cannot extend the scoring window.
    if (cutoffUs_ && elapsedUs >= cutoffUs_) return;
    const uint8_t n = lapCount_[pilot];
    // The controller may still be running while it observes capacity.
    // Keep the counted crossings consistent with the snapshot it can save.
    if (!practiceMode_ && n == MAX_RACE_LAPS) return;
    if (racer && racerCount_ == 1) {
        portENTER_CRITICAL(&lapMux_);
        if (crossingCount_ < CROSSING_QUEUE) crossings_[crossingCount_++] = crossingUs;
        portEXIT_CRITICAL(&lapMux_);
    }
    int64_t lapUs;
    if (n == 0) {
        lapUs = elapsedUs;
    } else {
        lapUs = elapsedUs - lastCrossingElapsedUs_[pilot];
        if (lapUs <= 0 || (!manual && lapUs <= minLapMs_ * 1000ll)) return;
    }
    lastCrossingElapsedUs_[pilot] = elapsedUs;
    const uint32_t lapMs = (lapUs + 500) / 1000;
    portENTER_CRITICAL(&lapMux_);
    const uint16_t lapIdx = totalLaps_[pilot];
    if (totalLaps_[pilot] < 65535u) totalLaps_[pilot]++;
    if (racer) ++lapRevision_;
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
    if (heatUs_ && racer && elapsedUs >= heatUs_) graceMask_ |= (uint8_t)(1u << pilot);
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
            ++lapRevision_;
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
    if (pilot >= C5Link::C5_MAX_PILOTS || !updateMutex_) return false;
    xSemaphoreTake(updateMutex_, portMAX_DELAY);
    const bool timedOut = cutoffUs_ && esp_timer_get_time() - raceStartUs_ >= cutoffUs_;
    portENTER_CRITICAL(&lapMux_);
    const uint8_t bit = 1u << pilot;
    const bool accepted = running_ && !timedOut && (racerMask_ & bit) &&
                          !((finishedMask_ | graceMask_) & bit) &&
                          (practiceMode_ || lapCount_[pilot] < MAX_RACE_LAPS);
    if (accepted) manualMask_ |= bit;
    portEXIT_CRITICAL(&lapMux_);
    xSemaphoreGive(updateMutex_);
    return accepted;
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
        if (racerMask_ != mask) ++lapRevision_;
        racerMask_ = mask;
        racerCount_ = __builtin_popcount(mask);
        portENTER_CRITICAL(&lapMux_);
        finishedMask_ &= mask;
        graceMask_ &= mask;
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
            int64_t sumMs = 0;
            uint32_t best1 = 0, best3 = 0;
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
            lastCrossingElapsedUs_[pilot] = sumMs * 1000;
            if (maxLaps_ == 0 || newCount <= maxLaps_) {
                finishedMask_ &= (uint8_t)~(1u << pilot);
            }
            if (discarded_[pilot]) recountLocked(pilot);
            ++lapRevision_;
            ok = true;
        }
        portEXIT_CRITICAL(&lapMux_);
    }
    xSemaphoreGive(updateMutex_);
    return ok;
}

uint32_t C5MultiPilot::lapRevision() {
    portENTER_CRITICAL(&lapMux_);
    const uint32_t revision = lapRevision_;
    portEXIT_CRITICAL(&lapMux_);
    return revision;
}

bool C5MultiPilot::replaceLapEdits(uint32_t expectedRevision, const LapEdit* edits, uint8_t count) {
    if (!updateMutex_ || !edits || count == 0 || count > C5Link::C5_MAX_PILOTS) return false;
    uint8_t mask = 0;
    int64_t elapsed[C5Link::C5_MAX_PILOTS] = {};
    for (uint8_t i = 0; i < count; ++i) {
        const auto& edit = edits[i];
        if (edit.pilot >= C5Link::C5_MAX_PILOTS || edit.count > MAX_RACE_LAPS ||
            ((mask >> edit.pilot) & 1u)) return false;
        if (edit.count < MAX_RACE_LAPS && (edit.discarded >> edit.count)) return false;
        mask |= 1u << edit.pilot;
        for (uint8_t k = 0; k < edit.count; ++k) {
            if (!edit.lapMs[k]) return false;
            elapsed[i] += edit.lapMs[k];
        }
        if (elapsed[i] > UINT32_MAX) return false;
    }
    xSemaphoreTake(updateMutex_, portMAX_DELAY);
    bool current = running_ && expectedRevision == lapRevision_ && (mask & racerMask_) == mask;
    for (uint8_t i = 0; current && i < count; ++i) {
        const auto pilot = edits[i].pilot;
        // A rolled practice window no longer contains all previous laps.
        current = totalLaps_[pilot] == lapCount_[pilot];
    }
    if (current) {
        portENTER_CRITICAL(&lapMux_);
        for (uint8_t i = 0; i < count; ++i) {
            const auto& edit = edits[i];
            const auto pilot = edit.pilot;
            memcpy(laps_[pilot], edit.lapMs, edit.count * sizeof(uint32_t));
            lapCount_[pilot] = edit.count;
            discarded_[pilot] = edit.discarded;
            totalLaps_[pilot] = edit.count;
            lastCrossingElapsedUs_[pilot] = elapsed[i] * 1000;
            recountLocked(pilot);
        }
        ++lapRevision_;
        portEXIT_CRITICAL(&lapMux_);
    }
    xSemaphoreGive(updateMutex_);
    return current;
}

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
