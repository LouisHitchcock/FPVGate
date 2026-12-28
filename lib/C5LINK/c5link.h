#pragma once

#include <Arduino.h>
#include <FS.h>
#include "c5hearing.h"
#include "config.h"

// UART contract shared with the ESP32-C5 RF node. Lines are payload*XOR\n,
// where XOR is the upper-case two-digit XOR of the payload bytes.
//
// C5 firmware 2 adds scan mode: the S3 sends P,<MHz>,... (one entry per slot,
// 0 = off) and the C5 cycles through the slots itself, sending one binary
// record per cycle (FPVGateC5MK docs/LINK_PROTOCOL.md):
//   0xA5, len, payload[len], crc8(len, payload)
//   payload: 'M', seq u8, t0 u32, slot mask u8, then per slot in the mask:
//   value u16 (bits 0-9 rssi, bit 15 failed), dt u16 (us after t0)
// Older C5 firmware gets the F/OK slot cycle below.
//
// C5 firmware 3 reports its version and board in its status line, and takes
// a new application image over the link: U,<bytes>,<sha256> (the C5 erases,
// then u,ready), then one chunk at a time, each acknowledged before the next:
//   0xA6, len, payload[len], crc8(len, payload)
//   payload: 'W', offset u32, data
// then E (u,done and it restarts into the new image, which confirms itself
// once it hears the S3, or the C5 goes back to the old one).
class C5Link {
public:
    static constexpr uint8_t C5_MAX_PILOTS = 8;
    static constexpr uint32_t BAUD = 921600;
    // Keep enough time for the C5's F/G -> TUNING -> OK handshake and several
    // RSSI samples before advancing to the next pilot. The microsecond sample
    // timestamps improve crossing accuracy independently of slot duration.
    static constexpr uint32_t SLOT_MS = 16;
    static constexpr uint32_t ONLINE_TIMEOUT_MS = 2500;  // the C5 sends status at least every second
    // UART reads can arrive in bursts while the main loop is servicing other
    // peripherals. Keep enough history to absorb a full short burst without
    // overwriting samples before C5MultiPilot drains them.
    // Scan mode delivers ~1 kHz per pilot, so this is ~128 ms of history.
    static constexpr uint8_t SAMPLE_QUEUE_DEPTH = 128;
    // A 2 kHz-per-pilot stream of 42-byte records is ~45 KB/s; 16 KB rides
    // out ~350 ms of stall.
    static constexpr size_t RX_BUFFER_BYTES = 16384;
    // Most bytes one poll() reads (~30 records, well under the sample
    // queues), so a backlog is worked through with lap detection between.
    static constexpr uint32_t POLL_MAX_BYTES = 1024;
    static constexpr uint32_t SLOT_RESEND_MS = 250;

    void begin(Config *config, HardwareSerial *port, int8_t rxPin, int8_t txPin);
    // True when it stopped at POLL_MAX_BYTES with more waiting.
    bool poll(uint32_t nowMs);
#ifdef BENCH_UART_RECOVERY
    void recoverUartIfStalled(uint32_t nowMs, int8_t rxPin, int8_t txPin, bool raceRunning);
#endif
    // A valid line from the C5 within the last ONLINE_TIMEOUT_MS. Signed
    // difference: the web task (other core) passes a "now" taken a moment
    // before poll() may have stamped a newer line.
    bool online(uint32_t nowMs) const {
        return heardAny_ && (int32_t)(nowMs - lastLineMs_) < (int32_t)ONLINE_TIMEOUT_MS;
    }
    bool online() const { return online_; }
    // False while the C5 is online but its status shows it isn't receiving
    // what this side sends (one-way link, C5MK after 1.3.0). True when the
    // C5 doesn't report that (older firmware) or is offline.
    bool hearsS3() const { return !deaf_; }
    bool hearingKnown() const { return hearingKnown_; }
    uint32_t c5Heard() const { return c5Heard_; }
    uint32_t deafEvents() const { return deafEvents_; }
    // Valid lines that were this side's own commands: the RX pin hearing
    // the S3's TX (loopback) instead of the C5.
    uint32_t echoLines() const { return echoLines_; }
    static bool isOwnCommand(const char *line);
    uint8_t enabledCount() const;
    bool tuningReady() const { return tuningReady_; }
    uint16_t requestedFrequency() const { return requestedFrequency_; }
    uint8_t reportedGain() const { return reportedGain_; }
    uint32_t lastHeartbeatMs() const { return lastHeartbeatMs_; }
    uint32_t lastPollUs() const { return lastPollUs_; }
    uint32_t txBytes() const { return commandBytesWritten_ + chunkBytesWritten_; }
    uint32_t chunkWriteFailures() const { return chunkWriteFailures_; }
    uint32_t maxPollGapUs() const { return maxPollGapUs_; }
    uint32_t lastRxMs() const { return lastRxMs_; }
    uint32_t lastValidMs() const { return lastLineMs_; }
    uint32_t rxBytes() const { return rxBytes_; }
    bool started() const { return port_ != nullptr; }
    uint8_t currentPilot() const { return activePilot_; }
    uint16_t rssi(uint8_t pilot) const { return pilot < C5_MAX_PILOTS ? rssi_[pilot] : 0; }
    bool takeSample(uint8_t pilot, uint16_t &value, uint32_t &timestampUs);
    bool sampleQueueExternal() const { return sampleQueueExternal_; }
    size_t sampleQueueBytes() const { return sampleQueue_ ? C5_MAX_PILOTS * sizeof(*sampleQueue_) : 0; }
    uint32_t sampleSequenceGaps() const { return sampleSequenceGaps_; }
    uint32_t sampleQueueDrops() const { return sampleQueueDrops_; }
    uint32_t acceptedSamples() const { return acceptedSamples_; }
    uint32_t commandsSent() const { return commandsSent_; }
    uint32_t commandBytesWritten() const { return commandBytesWritten_; }
    uint32_t commandWriteFailures() const { return commandWriteFailures_; }
    bool pauseForStorage(uint32_t timeoutMs = 1500);
    void resumeAfterStorage();
    // Temporary 8-slot frequency override for idle spectrum scans (no EEPROM/config mutation).
    void setSpectrumOverride(const uint16_t freqs[C5_MAX_PILOTS]);
    void clearSpectrumOverride();
    bool spectrumOverrideActive() const { return spectrumOverrideActive_; }
    uint32_t tuneToTuningUs() const { return tuneToTuningUs_; }
    uint32_t tuningToReadyUs() const { return tuningToReadyUs_; }
    uint32_t readyToFirstSampleUs() const { return readyToFirstSampleUs_; }
    uint32_t tuneToFirstSampleUs() const { return tuneToFirstSampleUs_; }
    const char *state() const { return state_; }
    uint16_t tunedFrequency() const { return reportedFrequency_; }
    // The C5 cycles through the slots itself (firmware 2 and up).
    bool scanMode() const { return scanMode_; }
    uint32_t scanRecords() const { return scanRecords_; }
    uint32_t badRecords() const { return badRecords_; }
    uint32_t badLengths() const { return badLengths_; }
    uint32_t badCrcs() const { return badCrcs_; }
    uint32_t badShapes() const { return badShapes_; }
    uint32_t uartFifoOverflows() const { return uartFifoOverflows_; }
    uint32_t uartBufferFull() const { return uartBufferFull_; }
    uint32_t uartFrameErrors() const { return uartFrameErrors_; }
    uint32_t uartParityErrors() const { return uartParityErrors_; }
    uint32_t uartBreaks() const { return uartBreaks_; }
    // Longest time between poll() calls and most bytes read by one poll()
    // since the last call to these (telemetry; read from the web task).
    uint32_t takePollGapMaxUs() { uint32_t v = pollGapMaxUs_; pollGapMaxUs_ = 0; return v; }
    uint32_t takePollBytesMax() { uint32_t v = pollBytesMax_; pollBytesMax_ = 0; return v; }

    // The C5's link protocol (firmware 3 and up take updates), and its
    // firmware version and board ("1.0.0", "c5zero"; "" before firmware 3).
    uint8_t firmware() const { return firmware_; }
    const char *version() const { return version_; }
    const char *board() const { return board_; }

    struct Identity {
        char serial[sizeof "C5MK-000000000000"] = {};
        char version[32] = {};
        char board[12] = {};
    };
    Identity identity(uint32_t nowMs);

    // On-demand C5 system telemetry from the H command (C5MK 1.3.1+).
    struct Health {
        bool valid = false;
        uint32_t uptimeSec = 0;
        uint32_t freeHeap = 0;
        uint32_t minFreeHeap = 0;
        uint32_t largestBlock = 0;
        int16_t tempC10 = -999;       // tenths of deg C; -999 = unavailable
        uint8_t resetReason = 0;
        uint32_t cycles = 0;
        uint32_t abortedCycles = 0;
        uint32_t radioTimeouts = 0;
        uint32_t radioIncomplete = 0;
        uint32_t uartBadLines = 0;
        uint32_t uartDriverErrors = 0;
        uint32_t ageMs = 0;
    };
    static constexpr uint32_t HEALTH_TIMEOUT_MS = 10000;
    void requestHealth() { healthRequested_ = true; }
    Health health(uint32_t nowMs);
    // Drop half-read input and send the C5 its gain and slot list again.
    // Called from the web task; the C5 task does the work in poll().
    void requestRestoreUart() { restoreUartRequested_ = true; }
#ifdef FPVGATE_BENCH_RH_PROBE
    // Bench only: send RotorHazard's revision probe, which makes the C5 give
    // the link to RH until it reads a valid line from the gate.
    void requestRhProbe() { rhProbeRequested_ = true; }
#endif

    // Firmware update over the link. requestUpdate() is called from the web
    // task; the C5 task does the work in poll().
    enum class UpdateState : uint8_t { Idle, Starting, Sending, Finishing, Restarting, Done, Failed };
    static constexpr uint32_t UPDATE_CHUNK = 240;                 // data bytes per chunk
    static constexpr uint32_t UPDATE_BEGIN_TIMEOUT_MS = 40000;    // the C5 erases first
    static constexpr uint32_t UPDATE_ACK_TIMEOUT_MS = 300;
    static constexpr uint8_t UPDATE_RETRIES = 10;                 // for one chunk
    static constexpr uint32_t UPDATE_FINISH_TIMEOUT_MS = 15000;   // check and switch
    // Back with the new version and hearing the S3; longer than the C5's
    // 60 s trial, so a rollback is reported as one.
    static constexpr uint32_t UPDATE_RESTART_TIMEOUT_MS = 90000;
    // Keep observing beyond the receiver's 60-second pending-image trial.
    static constexpr uint32_t UPDATE_TRIAL_OBSERVE_MS = 65000;
    // After u,done, a status the old image already had on the wire.
    static constexpr uint32_t UPDATE_STALE_STATUS_MS = 2000;
    // The image is in LittleFS at path. version is what the C5 should report
    // afterwards. False if an update is already running.
    bool requestUpdate(const char *path, uint32_t size, const uint8_t sha256[32], const char *version);
    UpdateState updateState() const { return updateState_; }
    bool updating() const {
        return updateRequested_ || (updateState_ != UpdateState::Idle && updateState_ != UpdateState::Done &&
                                    updateState_ != UpdateState::Failed);
    }
    uint32_t updateAcked() const { return updateAcked_; }
    uint32_t updateSize() const { return updateSize_; }
    const char *updateError() const { return updateError_; }

private:
    Config *config_ = nullptr;
    HardwareSerial *port_ = nullptr;
    volatile uint32_t commandsSent_ = 0;
    volatile uint32_t commandBytesWritten_ = 0;
    volatile uint32_t commandWriteFailures_ = 0;
    uint32_t storageOwner_ = 0;
#ifdef BENCH_UART_RECOVERY
    uint32_t recoveryOwner_ = 0;
    uint32_t recoveryStatusCount_ = 0;
#endif
    volatile bool storagePauseRequested_ = false;
    bool storagePauseSent_ = false;
    volatile bool storagePauseReady_ = false;
    uint32_t lastSlotMs_ = 0;
    uint32_t lastStatusMs_ = 0;
    portMUX_TYPE identityMux_ = portMUX_INITIALIZER_UNLOCKED;
    Identity identity_;
    uint32_t identityStatusMs_ = 0;
    uint32_t identitySerialMs_ = 0;
    portMUX_TYPE healthMux_ = portMUX_INITIALIZER_UNLOCKED;
    Health health_;
    uint32_t healthReceivedMs_ = 0;
    uint32_t lastHealthReqMs_ = 0;
    volatile bool healthRequested_ = false;
    struct Sample {
        uint16_t value;
        uint32_t timestampUs;
    };
    // 8 KB, allocated by begin(): a board without PSRAM that never uses a
    // C5 needs that heap to serve the web UI.
    Sample (*sampleQueue_)[SAMPLE_QUEUE_DEPTH] = nullptr;
    bool sampleQueueExternal_ = false;
    uint8_t sampleHead_[C5_MAX_PILOTS] = {};
    uint8_t sampleTail_[C5_MAX_PILOTS] = {};
    uint16_t rssi_[C5_MAX_PILOTS] = {};
    uint8_t lastSampleSeq_ = 0;
    bool sampleSeqValid_ = false;
    uint32_t sampleSequenceGaps_ = 0;
    uint32_t sampleQueueDrops_ = 0;
    uint32_t acceptedSamples_ = 0;
    uint32_t tuneSentUs_ = 0;
    uint32_t tuningReceivedUs_ = 0;
    uint32_t readyReceivedUs_ = 0;
    bool firstSampleRecorded_ = false;
    uint32_t tuneToTuningUs_ = 0;
    uint32_t tuningToReadyUs_ = 0;
    uint32_t readyToFirstSampleUs_ = 0;
    uint32_t tuneToFirstSampleUs_ = 0;
    uint8_t activePilot_ = 0;
    volatile uint32_t lastRxMs_ = 0, rxBytes_ = 0;
    volatile uint32_t lastLineMs_ = 0;   // read by the web task on the other core
    volatile bool heardAny_ = false;
    uint16_t requestedFrequency_ = 0;
    uint16_t reportedFrequency_ = 0;
    bool tuningReady_ = false;
    bool gainDirty_ = true;
    uint8_t gain_ = 40;          // last gain sent
    uint8_t reportedGain_ = 0;   // gain in the C5's last status
    bool online_ = false;
    // Written by the C5 task, read by the web task.
    C5Hearing hearing_;
    volatile bool deaf_ = false, hearingKnown_ = false;
    volatile uint32_t c5Heard_ = 0, deafEvents_ = 0, echoLines_ = 0;
    uint32_t lastHeardStatusMs_ = 0;
    char state_[12] = "OFFLINE";
    char line_[128] = {};
    uint8_t lineLen_ = 0;

    // Scan mode.
    static constexpr uint8_t RECORD_SYNC = 0xA5;
    static constexpr uint8_t RECORD_MAX = 7 + 4 * C5_MAX_PILOTS;
    bool scanMode_ = false;
    uint16_t sentSlots_[C5_MAX_PILOTS] = {};
    bool slotsSent_ = false;
    bool awaitingScanAck_ = false;   // P sent, its SCAN status not seen yet
    uint32_t lastSlotsMs_ = 0;
    uint8_t recState_ = 0;           // 0 none, 1 length next, 2 payload + crc
    uint8_t recLen_ = 0;
    uint8_t recPos_ = 0;
    uint8_t rec_[RECORD_MAX + 1] = {};
    uint8_t lastCycleSeq_ = 0;
    bool cycleSeqValid_ = false;
    uint32_t scanRecords_ = 0;
    uint32_t badRecords_ = 0;
    mutable portMUX_TYPE spectrumMux_ = portMUX_INITIALIZER_UNLOCKED;
    volatile bool spectrumOverrideActive_ = false;
    uint16_t spectrumOverride_[C5_MAX_PILOTS] = {};
    uint32_t badLengths_ = 0, badCrcs_ = 0, badShapes_ = 0;
    // Arduino dispatches hardware errors from its UART event task.
    volatile uint32_t uartFifoOverflows_ = 0, uartBufferFull_ = 0;
    volatile uint32_t uartFrameErrors_ = 0, uartParityErrors_ = 0, uartBreaks_ = 0;
    // C5 clock -> micros(): the smallest (arrival - C5 time) seen, creeping
    // up 1 us every 16 records so it follows crystal drift either way.
    uint32_t clockOffset_ = 0;
    bool clockValid_ = false;
    uint8_t clockLeak_ = 0;
    uint8_t clockLateRun_ = 0;
    volatile uint32_t chunkBytesWritten_ = 0, chunkWriteFailures_ = 0, maxPollGapUs_ = 0;
    volatile uint32_t lastHeartbeatMs_ = 0;
    volatile uint32_t lastPollUs_ = 0;
    volatile uint32_t pollGapMaxUs_ = 0;
    volatile uint32_t pollBytesMax_ = 0;

    uint8_t firmware_ = 0;
    char version_[32] = "";
    char board_[12] = "";

    // Update.
    static constexpr uint8_t CHUNK_SYNC = 0xA6;
    volatile bool restoreUartRequested_ = false;
#ifdef FPVGATE_BENCH_RH_PROBE
    volatile bool rhProbeRequested_ = false;
#endif
    volatile bool updateRequested_ = false;
    volatile UpdateState updateState_ = UpdateState::Idle;
    char updatePath_[32] = {};
    char updateVersion_[32] = {};
    uint8_t updateSha_[32] = {};
    volatile uint32_t updateSize_ = 0;
    volatile uint32_t updateAcked_ = 0;   // bytes the C5 has written
    uint32_t updateSentMs_ = 0;           // when the last command or chunk went out
    uint32_t updateTrialSeenMs_ = 0;      // first healthy status from the trial image
    uint8_t updateTries_ = 0;
    char updateError_[24] = {};
    File updateFile_;
    uint32_t updateBadRecords_ = 0, updateSeqGaps_ = 0;   // held while updating

    void sendPayload(const char *payload);
    void restoreUart();
    void sendTune(uint8_t pilot);
    void tuneNext();
    void parseLine(char *line, uint32_t nowMs);
    void sendSlots(uint32_t nowMs);
    bool slotsChanged() const;
    void handleRecord(uint32_t nowMs);
    void checkHearing(uint32_t nowMs);
    void serviceUpdate(uint32_t nowMs);
    void updateReply(const char *reply, uint32_t nowMs);
    void sendChunk(uint32_t nowMs);
    void failUpdate(const char *reason);
};
