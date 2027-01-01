#include "c5profile.h"
#include "c5link.h"
#include <LittleFS.h>
#include "debug.h"
#include <esp_heap_caps.h>
#include <soc/soc_memory_types.h>

#ifdef C5_UART_TRACE
static void traceC5Tasks(const char* reason, uint32_t detail) {
    const char* names[] = {"loopTask", "c5Task", "async_tcp", "rssi_write"};
    UBaseType_t priorities[4] = {};
    int states[4] = {-1, -1, -1, -1};
    // Snapshot before logging: the logger itself can wait on a mutex.
    for (unsigned i = 0; i < 4; ++i) {
        TaskHandle_t task = xTaskGetHandle(names[i]);
        if (task) { priorities[i] = uxTaskPriorityGet(task); states[i] = (int)eTaskGetState(task); }
    }
    DEBUG("[C5TRACE] %s=%lu loop=%u/%d c5=%u/%d async=%u/%d writer=%u/%d\n",
          reason, (unsigned long)detail, priorities[0], states[0], priorities[1], states[1],
          priorities[2], states[2], priorities[3], states[3]);
}
#endif

static uint8_t xorChecksum(const char *s) {
    uint8_t c = 0;
    while (*s) c ^= (uint8_t)*s++;
    return c;
}

// Poly 0x07, init 0, as the C5 frames scan records.
static uint8_t crc8(const uint8_t *p, size_t n) {
    uint8_t c = 0;
    for (size_t i = 0; i < n; ++i) {
        c ^= p[i];
        for (uint8_t b = 0; b < 8; ++b) c = (uint8_t)(c & 0x80 ? (c << 1) ^ 0x07 : c << 1);
    }
    return c;
}

void C5Link::begin(Config *config, HardwareSerial *port, int8_t rxPin, int8_t txPin) {
    config_ = config;
    if (!port || rxPin < 0 || txPin < 0) return;
    if (!sampleQueue_) {
        // This queue is read/written by c5Task, never by the UART ISR or DMA.
        // The driver's interrupt-facing 16 KB ring stays in internal RAM.
#ifndef FPVGATE_BENCH_INTERNAL_STAGING // Bench legacy name: uses ordinary calloc, NOT forced internal RAM.
        sampleQueue_ = static_cast<Sample (*)[SAMPLE_QUEUE_DEPTH]>(heap_caps_calloc(
            C5_MAX_PILOTS, sizeof(*sampleQueue_), MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT));
        sampleQueueExternal_ = sampleQueue_ != nullptr;
#endif
        if (!sampleQueue_) sampleQueue_ = static_cast<Sample (*)[SAMPLE_QUEUE_DEPTH]>(calloc(C5_MAX_PILOTS, sizeof(*sampleQueue_)));
        sampleQueueExternal_ = sampleQueue_ && esp_ptr_external_ram(sampleQueue_);
        if (!sampleQueue_) {
            DEBUG("C5 link: no memory for the sample queues\n");
            return;
        }
    }
    // Start the UART even with no pilot set, so the C5's status shows up and
    // pilots added later are picked up by poll().
    port_ = port;
    gain_ = config_->getC5Gain();
    gainDirty_ = true;
    port_->setRxBufferSize(RX_BUFFER_BYTES);   // must precede begin()
    port_->begin(BAUD, SERIAL_8N1, rxPin, txPin);
    // The core defaults to 120 of 128 FIFO bytes at this baud rate, leaving
    // only ~87 us before overflow. Interrupt at half full instead: ~694 us
    // of headroom while retaining bulk reads into the existing 16 KB ring.
    if (!port_->setRxFIFOFull(64)) {
        DEBUG("C5 link: could not configure UART FIFO threshold\n");
        port_->end();
        port_ = nullptr;
        return;
    }
    // Keep driver errors visible during the regression run and normal use.
    port_->onReceiveError([this](hardwareSerial_error_t error) {
#ifdef C5_UART_TRACE
        // Error storms must not become high-priority logging storms.
        static bool tracedError = false;
        if (!tracedError) { tracedError = true; traceC5Tasks("uart_error", (uint32_t)error); }
#endif
        switch (error) {
            case UART_FIFO_OVF_ERROR: ++uartFifoOverflows_; break;
            case UART_BUFFER_FULL_ERROR: ++uartBufferFull_; break;
            case UART_FRAME_ERROR: ++uartFrameErrors_; break;
            case UART_PARITY_ERROR: ++uartParityErrors_; break;
            case UART_BREAK_ERROR: ++uartBreaks_; break;
            default: break;
        }
    });
    sendPayload("Q");
    activePilot_ = C5_MAX_PILOTS - 1;   // the first slot tuned is the first enabled one
    tuneNext();
    lastSlotMs_ = millis();
    DEBUG("C5 link started at %lu baud (UART RX=%d TX=%d)\n", BAUD, rxPin, txPin);
}

uint8_t C5Link::enabledCount() const {
    uint8_t n = 0;
    for (uint8_t i = 0; i < C5_MAX_PILOTS; ++i) n += config_ && config_->getC5Frequency(i) ? 1 : 0;
    return n;
}

#ifdef BENCH_UART_RECOVERY
void C5Link::recoverUartIfStalled(uint32_t nowMs, int8_t rxPin, int8_t txPin, bool raceRunning) {
    static constexpr uint32_t timeoutMs = 10000;
    static const uint32_t startedAt = nowMs;
    static bool attempted = false;
    static bool verifying = false;
    static uint32_t attemptAt = 0, startSamples = 0, startStatus = 0;
    if (verifying) {
        const bool freshStatus = recoveryStatusCount_ != startStatus && online(nowMs);
        if (freshStatus && (!enabledCount() || acceptedSamples_ != startSamples)) {
            DEBUG("[UARTRECOVERY] S3 recovered rx=%lu samples=%lu\n",
                  (unsigned long)rxBytes_, (unsigned long)acceptedSamples_);
            attempted = verifying = false;
        } else if (nowMs - attemptAt >= timeoutMs) {
            DEBUG("[UARTRECOVERY] S3 still stalled rx=%lu echoes=%lu\n",
                  (unsigned long)rxBytes_, (unsigned long)echoLines_);
            verifying = false;
        }
    }
    const uint32_t lastValid = heardAny_ ? lastLineMs_ : startedAt;
    if (attempted || raceRunning || !port_ || updating() || nowMs - lastValid < timeoutMs) return;
    if (!__sync_bool_compare_and_swap(&recoveryOwner_, 0u, 1u)) return;
    if (updating() || !__sync_bool_compare_and_swap(&storageOwner_, 0u, 1u)) {
        __sync_lock_release(&recoveryOwner_);
        return;
    }
    attempted = verifying = true;
    attemptAt = nowMs;
    startSamples = acceptedSamples_;
    startStatus = recoveryStatusCount_;
    DEBUG("[UARTRECOVERY] S3 reset t=%lu rx=%lu tx=%lu echoes=%lu frames=%lu\n",
          (unsigned long)nowMs, (unsigned long)rxBytes_, (unsigned long)txBytes(),
          (unsigned long)echoLines_, (unsigned long)uartFrameErrors_);
    HardwareSerial *port = port_;
    port->end();
    lineLen_ = recState_ = 0;
    slotsSent_ = cycleSeqValid_ = sampleSeqValid_ = tuningReady_ = false;
    begin(config_, port, rxPin, txPin);
    __sync_lock_release(&storageOwner_);
    __sync_lock_release(&recoveryOwner_);
}
#endif

bool C5Link::pauseForStorage(uint32_t timeoutMs) {
    if (updating() || !__sync_bool_compare_and_swap(&storageOwner_, 0u, 1u)) return false;
    if (!port_ || !online(millis())) return true;
    storagePauseReady_ = false;
    __sync_synchronize();
    storagePauseRequested_ = true;
    const uint32_t started = millis();
    while (!storagePauseReady_) {
        if ((uint32_t)(millis() - started) >= timeoutMs) {
            resumeAfterStorage();
            return false;
        }
        vTaskDelay(1);
    }
    return true;
}

void C5Link::resumeAfterStorage() {
    storagePauseRequested_ = false;
    __sync_lock_release(&storageOwner_);
}

void C5Link::tuneNext() {
    // Round robin over the slots that have a frequency; empty slots are
    // skipped so a gap can't stall the cycle.
    for (uint8_t step = 1; step <= C5_MAX_PILOTS; ++step) {
        uint8_t slot = (uint8_t)((activePilot_ + step) % C5_MAX_PILOTS);
        if (config_->getC5Frequency(slot)) {
            sendTune(slot);
            return;
        }
    }
    tuningReady_ = false;   // nothing to tune
    requestedFrequency_ = 0;
}

void C5Link::sendPayload(const char *payload) {
    if (!port_) return;
    size_t written = port_->print(payload);
    written += port_->print('*');
    char checksum[3];
    snprintf(checksum, sizeof(checksum), "%02X", xorChecksum(payload));
    written += port_->print(checksum);
    written += port_->print('\n');
    if (!strcmp(payload, "Q") && written == 5) lastHeartbeatMs_ = millis();
    ++commandsSent_;
    commandBytesWritten_ += written;
    if (written != strlen(payload) + 4) ++commandWriteFailures_;
}

void C5Link::sendTune(uint8_t pilot) {
    if (!port_ || pilot >= C5_MAX_PILOTS) return;
    uint16_t frequency = config_->getC5Frequency(pilot);
    if (!frequency) return;
    char command[24];
    snprintf(command, sizeof(command), "F,%u", frequency);
    sendPayload(command);
    tuneSentUs_ = micros();
    tuningReceivedUs_ = 0;
    readyReceivedUs_ = 0;
    firstSampleRecorded_ = false;
    if (gainDirty_) {
        snprintf(command, sizeof(command), "G,%u", gain_);
        sendPayload(command);
        gainDirty_ = false;
    }
    activePilot_ = pilot;
    requestedFrequency_ = frequency;
    tuningReady_ = false;
    sampleSeqValid_ = false;
}

void C5Link::setSpectrumOverride(const uint16_t freqs[C5_MAX_PILOTS]) {
    portENTER_CRITICAL(&spectrumMux_);
    for (uint8_t i = 0; i < C5_MAX_PILOTS; ++i) spectrumOverride_[i] = freqs[i];
    spectrumOverrideActive_ = true;
    portEXIT_CRITICAL(&spectrumMux_);
}

void C5Link::clearSpectrumOverride() {
    portENTER_CRITICAL(&spectrumMux_);
    spectrumOverrideActive_ = false;
    for (uint8_t i = 0; i < C5_MAX_PILOTS; ++i) spectrumOverride_[i] = 0;
    portEXIT_CRITICAL(&spectrumMux_);
}

bool C5Link::slotsChanged() const {
    if (spectrumOverrideActive_) {
        bool changed = false;
        portENTER_CRITICAL(&spectrumMux_);
        for (uint8_t i = 0; i < C5_MAX_PILOTS; ++i)
            if (sentSlots_[i] != spectrumOverride_[i]) { changed = true; break; }
        portEXIT_CRITICAL(&spectrumMux_);
        return changed;
    }
    for (uint8_t i = 0; i < C5_MAX_PILOTS; ++i)
        if (sentSlots_[i] != config_->getC5Frequency(i)) return true;
    return false;
}

void C5Link::sendSlots(uint32_t nowMs) {
    uint16_t target[C5_MAX_PILOTS] = {};
    if (spectrumOverrideActive_) {
        portENTER_CRITICAL(&spectrumMux_);
        for (uint8_t i = 0; i < C5_MAX_PILOTS; ++i) target[i] = spectrumOverride_[i];
        portEXIT_CRITICAL(&spectrumMux_);
    } else {
        Config::TimingProfile profiles[8];
        config_->readC5TimingProfiles(profiles);
        for (uint8_t i = 0; i < C5_MAX_PILOTS; ++i) target[i] = profiles[i].frequency;
    }
    char command[8 * 6 + 4] = "P";
    size_t n = 1;
    for (uint8_t i = 0; i < C5_MAX_PILOTS; ++i) {
        sentSlots_[i] = target[i];
        n += snprintf(command + n, sizeof(command) - n, ",%u", sentSlots_[i]);
    }
    sendPayload(command);
    slotsSent_ = true;
    awaitingScanAck_ = true;
    lastSlotsMs_ = nowMs;
    // The C5 may have rebooted (its clock restarts) or the slots moved.
    clockValid_ = false;
    cycleSeqValid_ = false;
    tuningReady_ = false;
}

void C5Link::restoreUart() {
    // Only what is waiting now: the C5 streams, so "until empty" has no bound.
    for (int waiting = port_->available(); waiting > 0; --waiting) port_->read();
    recState_ = 0;
    lineLen_ = 0;
    // The newline ends any partial line at the C5. A valid line also takes
    // the link back when a stray byte made the C5 give it to RotorHazard.
    port_->write((uint8_t)'\n');
    sendPayload("Q");
    // Scan mode does not read gainDirty_, so send the gain here.
    char command[12];
    snprintf(command, sizeof(command), "G,%u", gain_);
    sendPayload(command);
    slotsSent_ = false;   // poll() sends the slot list next
    cycleSeqValid_ = false;
    tuningReady_ = false;
}

bool C5Link::poll(uint32_t nowMs) {
    if (!port_) return false;
#ifdef FPVGATE_BENCH_RH_PROBE
    if (rhProbeRequested_ && !storagePauseRequested_ && !updating()) {
        rhProbeRequested_ = false;
        port_->write((uint8_t)0x22);
    }
#endif
    if (restoreUartRequested_ && !storagePauseRequested_ && !updating()) {
        restoreUartRequested_ = false;
        restoreUart();
    }
    if (!storagePauseRequested_ && storagePauseSent_) {
        storagePauseSent_ = false;
        storagePauseReady_ = false;
        slotsSent_ = false;
        cycleSeqValid_ = false;
    }
    if (storagePauseRequested_ && !storagePauseSent_) {
        // Only this task writes the UART. Stop the sender and wait for its
        // status before flash erases disable the non-IRAM receive interrupt.
        storagePauseSent_ = true;
        storagePauseReady_ = false;
        cycleSeqValid_ = false;
        tuningReady_ = false;
        sendPayload(firmware_ >= 2 ? "P,0,0,0,0,0,0,0,0" : "F,0");
    }
    if (!storagePauseRequested_ && config_->getC5Gain() != gain_) {
        gain_ = config_->getC5Gain();
        gainDirty_ = true;
        if (scanMode_) {
            char command[12];
            snprintf(command, sizeof(command), "G,%u", gain_);
            sendPayload(command);
            gainDirty_ = false;
        } else {
            activePilot_ = C5_MAX_PILOTS - 1;
            tuneNext();
            lastSlotMs_ = nowMs;
        }
    }
    const uint32_t pollUs = micros();
#ifdef C5_UART_TRACE
    if (lastPollUs_ && pollUs - lastPollUs_ > 20000) traceC5Tasks("poll_gap_us", pollUs - lastPollUs_);
#endif
    if (lastPollUs_ && pollUs - lastPollUs_ > pollGapMaxUs_) pollGapMaxUs_ = pollUs - lastPollUs_;
    if (lastPollUs_ && pollUs - lastPollUs_ > maxPollGapUs_) maxPollGapUs_ = pollUs - lastPollUs_;
    lastPollUs_ = pollUs;
    uint32_t bytes = 0;
    // Bulk reads: a driver call per byte cost ~20 us, most of a core at the
    // scan-mode data rate.
    uint8_t chunk[256];
    size_t got = 0, at = 0;
    bool more = false;
    for (;;) {
        if (at == got) {
            if (bytes >= POLL_MAX_BYTES) {
                more = port_->available() > 0;
                break;
            }
            const int avail = port_->available();
            if (avail <= 0) break;
            got = port_->read(chunk, (size_t)avail < sizeof(chunk) ? (size_t)avail : sizeof(chunk));
            at = 0;
            if (!got) break;
            lastRxMs_ = nowMs;
            rxBytes_ += got;
        }
        const uint8_t b = chunk[at++];
        ++bytes;
        if (recState_ == 1) {
            if (b < 7 || b > RECORD_MAX) {
                ++badLengths_;
                ++badRecords_;
                recState_ = 0;
                continue;
            }
            recLen_ = b;
            rec_[0] = b;
            recPos_ = 0;
            recState_ = 2;
            continue;
        }
        if (recState_ == 2) {
            if (recPos_ < recLen_) {
                rec_[1 + recPos_++] = b;
                continue;
            }
            recState_ = 0;
            if (crc8(rec_, recLen_ + 1u) == b) handleRecord(nowMs);
            else { ++badCrcs_; ++badRecords_; }
            continue;
        }
        // Outside a record, 0xA5 starts one: it never appears in a line.
        if (b == RECORD_SYNC) {
            recState_ = 1;
            lineLen_ = 0;
            continue;
        }
        const char c = (char)b;
        if (c == '\n') {
            line_[lineLen_] = 0;
            parseLine(line_, nowMs);
            lineLen_ = 0;
        } else if (c != '\r' && lineLen_ < sizeof(line_) - 1) {
            line_[lineLen_++] = c;
        } else if (lineLen_ >= sizeof(line_) - 1) {
            lineLen_ = 0;
        }
    }
    if (bytes > pollBytesMax_) pollBytesMax_ = bytes;
    checkHearing(nowMs);
    if (updateRequested_ || updateState_ != UpdateState::Idle) {
        // The transfer and the C5's restart aren't link faults: hold the
        // error counts where they were when the update started.
        if (updating() && !updateRequested_) {
            badRecords_ = updateBadRecords_;
            sampleSequenceGaps_ = updateSeqGaps_;
        }
        serviceUpdate(nowMs);
        // While the image goes over, nothing else is sent: the C5 would
        // reject a retune anyway, and chunks must not interleave with lines.
        // Once it restarts, the slot list goes out as usual, which is what
        // tells the new image the S3 can reach it.
        if (updateState_ == UpdateState::Starting || updateState_ == UpdateState::Sending ||
            updateState_ == UpdateState::Finishing)
            return more;
    }
    if (storagePauseRequested_) return more;
    if (scanMode_) {
        // Send the slot list when it changes, and again while the C5 isn't
        // scanning it (it rebooted, or the P was lost).
        const bool want = enabledCount() > 0;
        if (!slotsSent_ || slotsChanged() ||
            (want && strcmp(state_, "SCAN") != 0 && (nowMs - lastSlotsMs_) >= SLOT_RESEND_MS)) {
            sendSlots(nowMs);
        }
    } else if ((nowMs - lastSlotMs_) >= SLOT_MS) {
        // A slot is intentionally long enough to collect several 1 kHz
        // samples, but short enough that all eight pilots remain responsive.
        lastSlotMs_ = nowMs;
        tuneNext();
    }
    if (healthRequested_ && !updating()) {
        healthRequested_ = false;
        if (!lastHealthReqMs_ || (nowMs - lastHealthReqMs_) >= 500) {
            lastHealthReqMs_ = nowMs ? nowMs : 1;
            sendPayload("H");
        }
    }
    if ((nowMs - lastStatusMs_) >= 1000) {
        lastStatusMs_ = nowMs;
        sendPayload("Q");
        if (firmware_ >= 3 && !updating()) sendPayload("I");
    }
    return more;
}

bool C5Link::isOwnCommand(const char *line) {
    if (!strcmp(line, "Q") || !strcmp(line, "I") || !strcmp(line, "H") || !strcmp(line, "E") || !strcmp(line, "A")) return true;
    return (line[0] == 'F' || line[0] == 'G' || line[0] == 'P' || line[0] == 'U') && line[1] == ',';
}

// Only reported, never acted on: recovering the link (power-cycling the C5,
// reflashing it) can't be done from here, and during an update trial the
// update logic already refuses an image that doesn't scan what it's sent.
void C5Link::checkHearing(uint32_t nowMs) {
    // Only while its counted status keeps arriving: a still count from a
    // status that stopped coming says nothing about what the C5 hears.
    const bool fresh = (int32_t)(nowMs - lastHeardStatusMs_) < (int32_t)ONLINE_TIMEOUT_MS;
    const bool deaf = online(nowMs) && fresh && hearing_.deaf(commandsSent_, nowMs);
    if (deaf && !deaf_) {
        ++deafEvents_;
        DEBUG("[C5] the C5 isn't hearing the S3: its count stayed at %lu while commands went out\n",
              (unsigned long)hearing_.heard());
    } else if (!deaf && deaf_ && online(nowMs)) {
        DEBUG("[C5] the C5 hears the S3 again\n");
    }
    deaf_ = deaf;
}

C5Link::Identity C5Link::identity(uint32_t nowMs) {
    portENTER_CRITICAL(&identityMux_);
    Identity result = identity_;
    if ((int32_t)(nowMs - identityStatusMs_) >= (int32_t)ONLINE_TIMEOUT_MS) result = {};
    if ((int32_t)(nowMs - identitySerialMs_) >= (int32_t)ONLINE_TIMEOUT_MS) result.serial[0] = 0;
    portEXIT_CRITICAL(&identityMux_);
    return result;
}

C5Link::Health C5Link::health(uint32_t nowMs) {
    portENTER_CRITICAL(&healthMux_);
    Health result = health_;
    const uint32_t age = nowMs - healthReceivedMs_;
    if (!result.valid || (int32_t)age >= (int32_t)HEALTH_TIMEOUT_MS) {
        result = {};
    } else {
        result.ageMs = age;
    }
    portEXIT_CRITICAL(&healthMux_);
    return result;
}

void C5Link::parseLine(char *line, uint32_t nowMs) {
    char *star = strrchr(line, '*');
    if (!star || strlen(star + 1) != 2) return;
    *star = 0;
    char *end = nullptr;
    unsigned long supplied = strtoul(star + 1, &end, 16);
    if (!end || *end || supplied != xorChecksum(line)) return;
    // One of this side's own commands
    // means the RX pin is hearing the S3's TX, not the C5: count it, and
    // don't let it pass for the C5 being online.
    if (isOwnCommand(line)) {
        ++echoLines_;
        return;
    }
    if (strncmp(line, "I,", 2) == 0) {
        const char *serial = line + 2;
        if (strcmp(serial, "ERR") == 0) {
            portENTER_CRITICAL(&identityMux_);
            identity_.serial[0] = 0;
            portEXIT_CRITICAL(&identityMux_);
            return;
        }
        if (strlen(serial) != sizeof(identity_.serial) - 1 || strncmp(serial, "C5MK-", 5) != 0 ||
            strspn(serial + 5, "0123456789ABCDEF") != 12) return;
        portENTER_CRITICAL(&identityMux_);
        memcpy(identity_.serial, serial, sizeof(identity_.serial));
        identitySerialMs_ = nowMs;
        portEXIT_CRITICAL(&identityMux_);
        return;
    }
    if (line[0] == 'H' && line[1] == ',') {
        unsigned long uptimeSec = 0, freeHeap = 0, minFreeHeap = 0, largestBlock = 0;
        int tempC10 = -999;
        unsigned resetReason = 0;
        unsigned long cycles = 0, aborted = 0, rfTo = 0, rfInc = 0, badLines = 0, drvErr = 0;
        if (sscanf(line + 2, "%lu,%lu,%lu,%lu,%d,%u,%lu,%lu,%lu,%lu,%lu,%lu",
                   &uptimeSec, &freeHeap, &minFreeHeap, &largestBlock, &tempC10, &resetReason,
                   &cycles, &aborted, &rfTo, &rfInc, &badLines, &drvErr) == 12) {
            portENTER_CRITICAL(&healthMux_);
            health_.valid = true;
            health_.uptimeSec = (uint32_t)uptimeSec;
            health_.freeHeap = (uint32_t)freeHeap;
            health_.minFreeHeap = (uint32_t)minFreeHeap;
            health_.largestBlock = (uint32_t)largestBlock;
            health_.tempC10 = (int16_t)tempC10;
            health_.resetReason = (uint8_t)resetReason;
            health_.cycles = (uint32_t)cycles;
            health_.abortedCycles = (uint32_t)aborted;
            health_.radioTimeouts = (uint32_t)rfTo;
            health_.radioIncomplete = (uint32_t)rfInc;
            health_.uartBadLines = (uint32_t)badLines;
            health_.uartDriverErrors = (uint32_t)drvErr;
            healthReceivedMs_ = nowMs;
            portEXIT_CRITICAL(&healthMux_);
        }
        lastLineMs_ = nowMs;
        heardAny_ = true;
        return;
    }
    lastLineMs_ = nowMs;
    heardAny_ = true;

    if (line[0] == 'R' && line[1] == ',') {
        unsigned seq = 0, value = 0;
        if (!scanMode_ && sscanf(line, "R,%u,%u", &seq, &value) == 2 && tuningReady_ && value <= 1023) {
            const uint8_t sequence = (uint8_t)seq;
            if (sampleSeqValid_ && sequence != (uint8_t)(lastSampleSeq_ + 1u)) {
                ++sampleSequenceGaps_;
            }
            lastSampleSeq_ = sequence;
            sampleSeqValid_ = true;
            rssi_[activePilot_] = (uint16_t)value;
            // UART parsing is still driven by the millisecond main-loop
            // timestamp for link liveness, but retain sub-millisecond timing
            // for lap detection. The line protocol remains unchanged.
            const uint8_t pilot = activePilot_;
            const uint8_t next = (uint8_t)((sampleHead_[pilot] + 1u) % SAMPLE_QUEUE_DEPTH);
            if (next == sampleTail_[pilot]) {
                ++sampleQueueDrops_;
                sampleTail_[pilot] = (uint8_t)((sampleTail_[pilot] + 1u) % SAMPLE_QUEUE_DEPTH);
            }
            sampleQueue_[pilot][sampleHead_[pilot]] = {(uint16_t)value, micros()};
            sampleHead_[pilot] = next;
            ++acceptedSamples_;
            if (!firstSampleRecorded_ && readyReceivedUs_ != 0) {
                const uint32_t firstSampleUs = micros();
                readyToFirstSampleUs_ = firstSampleUs - readyReceivedUs_;
                tuneToFirstSampleUs_ = firstSampleUs - tuneSentUs_;
                firstSampleRecorded_ = true;
            }
            online_ = true;
        }
    } else if (line[0] == 'u' && line[1] == ',') {
        updateReply(line + 2, nowMs);
    } else if (line[0] == 'S' && line[1] == ',') {
        unsigned freq = 0, gain = 0, firmware = 0;
        unsigned long heard = 0;
        char status[12] = {};
        char version[32] = {};
        char board[12] = {};
        // Firmware 3 adds ,<version>,<board>; C5MK after 1.3.0 then adds
        // ,<lines it has heard from us>.
        const int fields = sscanf(line, "S,%u,%u,%11[^,],%u,%31[^,],%11[^,],%lu", &freq, &gain, status, &firmware,
                                  version, board, &heard);
        if (fields >= 7) {
            hearing_.status((uint32_t)heard, commandsSent_, nowMs);
            c5Heard_ = (uint32_t)heard;
            lastHeardStatusMs_ = nowMs;
        } else {
            hearing_.forget();
        }
        hearingKnown_ = hearing_.known();
        if (fields >= 3) {
#ifdef BENCH_UART_RECOVERY
            ++recoveryStatusCount_;
#endif
            reportedFrequency_ = (uint16_t)freq;
            reportedGain_ = (uint8_t)gain;
            strlcpy(state_, status, sizeof(state_));
            firmware_ = fields >= 4 ? (uint8_t)firmware : 1;
            strlcpy(version_, fields >= 6 ? version : "", sizeof(version_));
            strlcpy(board_, fields >= 6 ? c5HardwareProfile(version, board) : "", sizeof(board_));
            portENTER_CRITICAL(&identityMux_);
            if (strcmp(identity_.version, version_) != 0 || strcmp(identity_.board, board_) != 0)
                identity_.serial[0] = 0;
            strlcpy(identity_.version, version_, sizeof(identity_.version));
            strlcpy(identity_.board, board_, sizeof(identity_.board));
            identityStatusMs_ = nowMs;
            portEXIT_CRITICAL(&identityMux_);
            if (storagePauseSent_) {
                storagePauseReady_ = freq == 0 && strcmp(status, "ERR_FREQ") == 0;
                tuningReady_ = false;
                online_ = true;
                return;
            }
            const bool canScan = fields >= 4 && firmware >= 2;
            if (canScan && !scanMode_) {
                scanMode_ = true;   // poll() sends the slot list next
                slotsSent_ = false;
                tuningReady_ = false;
            } else if (!canScan && scanMode_) {
                scanMode_ = false;   // C5 replaced by older firmware
                activePilot_ = C5_MAX_PILOTS - 1;
                tuneNext();
                lastSlotMs_ = nowMs;
            }
            if (scanMode_) {
                const bool scanning = strcmp(status, "SCAN") == 0;
                if (scanning) awaitingScanAck_ = false;
                tuningReady_ = scanning && !awaitingScanAck_;
                online_ = true;
                return;
            }
            const uint32_t statusUs = micros();
            if (strcmp(status, "TUNING") == 0 && reportedFrequency_ == requestedFrequency_ && tuneSentUs_ != 0) {
                tuningReceivedUs_ = statusUs;
                tuneToTuningUs_ = statusUs - tuneSentUs_;
            }
            if (strcmp(status, "OK") == 0 && reportedFrequency_ == requestedFrequency_) {
                tuningReady_ = true;
                if (tuningReceivedUs_ != 0) tuningToReadyUs_ = statusUs - tuningReceivedUs_;
                readyReceivedUs_ = statusUs;
            }
            online_ = true;
        }
    }
}

// rec_[0] = len, rec_[1..len] = payload; the CRC has been checked.
void C5Link::handleRecord(uint32_t nowMs) {
    const uint8_t *p = rec_ + 1;
    if (p[0] != 'M') return;
    lastLineMs_ = nowMs;
    heardAny_ = true;
    online_ = true;
    const uint8_t mask = p[6];
    uint8_t slots = 0;
    uint8_t wantMask = 0;
    for (uint8_t i = 0; i < C5_MAX_PILOTS; ++i) {
        slots += (mask >> i) & 1u;
        if (sentSlots_[i]) wantMask |= (uint8_t)(1u << i);
    }
    if (recLen_ != 7u + 4u * slots) {
        ++badShapes_;
        ++badRecords_;
        return;
    }
    // Records from before the current slot list took effect are dropped.
    if (storagePauseSent_ || !scanMode_ || awaitingScanAck_ || mask != wantMask) return;
    ++scanRecords_;
    const uint8_t seq = p[1];
    if (cycleSeqValid_ && seq != (uint8_t)(lastCycleSeq_ + 1u)) ++sampleSequenceGaps_;
    lastCycleSeq_ = seq;
    cycleSeqValid_ = true;

    uint32_t t0;
    memcpy(&t0, p + 2, sizeof(t0));
    // The record is sent after its last sample, so measure from that one:
    // from t0, later slots would be stamped ahead of this clock.
    uint16_t lastDt = 0;
    for (uint8_t i = 0; i < slots; ++i) {
        const uint8_t *slot = p + 7 + 4u * i;
        const uint16_t dt = (uint16_t)(slot[2] | (slot[3] << 8));
        if (!(slot[1] & 0x80u) && dt > lastDt) lastDt = dt;
    }
    const uint32_t candidate = micros() - (t0 + lastDt);
    const int32_t late = (int32_t)(candidate - clockOffset_);
    if (!clockValid_ || late < 0) {
        clockOffset_ = candidate;
        clockValid_ = true;
        clockLateRun_ = 0;
    } else {
        if (++clockLeak_ >= 16) {
            clockLeak_ = 0;
            ++clockOffset_;
        }
        // 20 ms late for a run of records: the C5 clock jumped (reboot).
        clockLateRun_ = late > 20000 ? (uint8_t)(clockLateRun_ + 1u) : 0;
        if (clockLateRun_ >= 8) clockValid_ = false;
    }

    const uint8_t *s = p + 7;
    for (uint8_t i = 0; i < C5_MAX_PILOTS; ++i) {
        if (!(mask & (1u << i))) continue;
        const uint16_t raw = (uint16_t)(s[0] | (s[1] << 8));
        const uint16_t dt = (uint16_t)(s[2] | (s[3] << 8));
        s += 4;
        if (raw & 0x8000u) continue;   // the C5's dump failed
        const uint16_t value = raw & 0x3FFu;
        rssi_[i] = value;
        activePilot_ = i;
        if (spectrumOverrideActive_) continue;
        const uint8_t next = (uint8_t)((sampleHead_[i] + 1u) % SAMPLE_QUEUE_DEPTH);
        if (next == sampleTail_[i]) {
            ++sampleQueueDrops_;
            sampleTail_[i] = (uint8_t)((sampleTail_[i] + 1u) % SAMPLE_QUEUE_DEPTH);
        }
        sampleQueue_[i][sampleHead_[i]] = {value, t0 + dt + clockOffset_};
        sampleHead_[i] = next;
        ++acceptedSamples_;
    }
}

bool C5Link::takeSample(uint8_t pilot, uint16_t &value, uint32_t &timestampUs) {
    if (pilot >= C5_MAX_PILOTS || sampleTail_[pilot] == sampleHead_[pilot]) return false;
    const Sample &sample = sampleQueue_[pilot][sampleTail_[pilot]];
    value = sample.value;
    timestampUs = sample.timestampUs;
    sampleTail_[pilot] = (uint8_t)((sampleTail_[pilot] + 1u) % SAMPLE_QUEUE_DEPTH);
    return true;
}

bool C5Link::requestUpdate(const char *path, uint32_t size, const uint8_t sha256[32], const char *version) {
#ifdef BENCH_UART_RECOVERY
    if (!__sync_bool_compare_and_swap(&recoveryOwner_, 0u, 1u)) return false;
#endif
    if (!port_ || updating()) {
#ifdef BENCH_UART_RECOVERY
        __sync_lock_release(&recoveryOwner_);
#endif
        return false;
    }
    strlcpy(updatePath_, path, sizeof(updatePath_));
    strlcpy(updateVersion_, version, sizeof(updateVersion_));
    memcpy(updateSha_, sha256, sizeof(updateSha_));
    updateSize_ = size;
    updateAcked_ = 0;
    updateTrialSeenMs_ = 0;
    updateError_[0] = 0;
    updateState_ = UpdateState::Idle;
    __sync_synchronize();   // the fields above before the flag the C5 task reads
    updateRequested_ = true;
#ifdef BENCH_UART_RECOVERY
    __sync_lock_release(&recoveryOwner_);
#endif
    return true;
}

void C5Link::failUpdate(const char *reason) {
    if (updateFile_) updateFile_.close();
    strlcpy(updateError_, reason, sizeof(updateError_));
    updateState_ = UpdateState::Failed;
    // The C5 is back on its old image (or still on it): resend the slots.
    slotsSent_ = false;
    DEBUG("[C5] update failed: %s\n", reason);
}

// One chunk, at the offset the C5 last acknowledged:
// sync, len, 'W', offset (4), data (n), crc8 over len to the end of data.
void C5Link::sendChunk(uint32_t nowMs) {
    uint8_t frame[8 + UPDATE_CHUNK];
    if (!updateFile_.seek(updateAcked_)) return failUpdate("file seek");
    const size_t want = min<uint32_t>(UPDATE_CHUNK, updateSize_ - updateAcked_);
    const size_t n = updateFile_.read(frame + 7, want);
    if (n != want) return failUpdate("file read");
    frame[0] = CHUNK_SYNC;
    frame[1] = (uint8_t)(5 + n);
    frame[2] = 'W';
    const uint32_t offset = updateAcked_;
    memcpy(frame + 3, &offset, 4);   // little-endian on both chips
    frame[7 + n] = crc8(frame + 1, 6 + n);
    const size_t written = port_->write(frame, 8 + n);
    chunkBytesWritten_ += written;
    if (written != (size_t)(8 + n)) ++chunkWriteFailures_;
    updateSentMs_ = nowMs;
}

void C5Link::updateReply(const char *reply, uint32_t nowMs) {
    if (!strcmp(reply, "ready")) {
        if (updateState_ != UpdateState::Starting) return;
        updateState_ = UpdateState::Sending;
        updateTries_ = 0;
        sendChunk(nowMs);
    } else if (!strncmp(reply, "ack,", 4)) {
        if (updateState_ != UpdateState::Sending) return;
        // The C5 says where it is; a repeat or an out-of-order ack just
        // moves the next chunk to that offset.
        const uint32_t at = strtoul(reply + 4, nullptr, 10);
        if (at > updateSize_) return failUpdate("bad ack");
        if (at > updateAcked_) updateTries_ = 0;
        updateAcked_ = at;
        if (at == updateSize_) {
            if (updateFile_) updateFile_.close();
            sendPayload("E");
            updateState_ = UpdateState::Finishing;
            updateSentMs_ = nowMs;
        } else {
            sendChunk(nowMs);
        }
    } else if (!strcmp(reply, "done")) {
        if (updateState_ != UpdateState::Finishing) return;
        updateState_ = UpdateState::Restarting;
        updateSentMs_ = nowMs;
        version_[0] = 0;   // until the new image reports
        slotsSent_ = false;      // resent, and acknowledged only by an image that hears it
        tuningReady_ = false;
    } else if (!strncmp(reply, "err,", 4)) {
        if (updateState_ == UpdateState::Starting || updateState_ == UpdateState::Sending ||
            updateState_ == UpdateState::Finishing)
            failUpdate(reply + 4);
    }
}

void C5Link::serviceUpdate(uint32_t nowMs) {
    if (updateRequested_) {
        updateRequested_ = false;
        updateBadRecords_ = badRecords_;
        updateSeqGaps_ = sampleSequenceGaps_;
        updateFile_ = LittleFS.open(updatePath_, "r");
        if (!updateFile_ || updateFile_.size() != updateSize_) return failUpdate("no image");
        char command[8 + 10 + 64 + 1];
        int n = snprintf(command, sizeof(command), "U,%lu,", (unsigned long)updateSize_);
        for (uint8_t i = 0; i < 32; ++i) n += snprintf(command + n, sizeof(command) - n, "%02x", updateSha_[i]);
        sendPayload(command);
        updateState_ = UpdateState::Starting;
        updateSentMs_ = nowMs;
        DEBUG("[C5] update: %lu bytes to %s\n", (unsigned long)updateSize_, updateVersion_);
        return;
    }
    switch (updateState_) {
        case UpdateState::Starting:
            if (nowMs - updateSentMs_ >= UPDATE_BEGIN_TIMEOUT_MS) failUpdate("no reply");
            break;
        case UpdateState::Sending:
            // A chunk lost either way (or its ack) is sent again.
            if (nowMs - updateSentMs_ >= UPDATE_ACK_TIMEOUT_MS) {
                if (++updateTries_ > UPDATE_RETRIES) failUpdate("no ack");
                else sendChunk(nowMs);
            }
            break;
        case UpdateState::Finishing:
            if (nowMs - updateSentMs_ >= UPDATE_FINISH_TIMEOUT_MS) failUpdate("no finish");
            break;
        case UpdateState::Restarting: {
            // Reporting the new version isn't enough: an image that can send
            // but not hear the S3 does that, then rolls back. Scanning the
            // slot list sent since its restart shows it hears the S3, which
            // is also what confirms the image on the C5.
            const bool newVersion = version_[0] && !strcmp(version_, updateVersion_);
            const bool hearsUs = enabledCount() == 0 || (scanMode_ && tuningReady_);
            if (newVersion && hearsUs && online(nowMs)) {
                if (!updateTrialSeenMs_) updateTrialSeenMs_ = nowMs;
                if (nowMs - updateTrialSeenMs_ >= UPDATE_TRIAL_OBSERVE_MS) {
                    updateState_ = UpdateState::Done;
                    DEBUG("[C5] update done: %s\n", version_);
                } else if (nowMs - updateSentMs_ >= UPDATE_RESTART_TIMEOUT_MS) {
                    failUpdate("trial not verified");
                }
            } else if (version_[0] && !newVersion && nowMs - updateSentMs_ >= UPDATE_STALE_STATUS_MS) {
                // Another version once the old image has gone: the C5 is
                // back on its previous firmware.
                failUpdate("rolled back");
            } else if (nowMs - updateSentMs_ >= UPDATE_RESTART_TIMEOUT_MS) {
                failUpdate(version_[0] && !newVersion ? "rolled back" : "not back");
            }
            break;
        }
        default:
            break;
    }
}
