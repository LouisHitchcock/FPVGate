#ifndef RACE_RSSI_RECORDER_H
#define RACE_RSSI_RECORDER_H

#include <Arduino.h>
#include <functional>
#include <vector>
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include "freertos/task.h"
#include "freertos/semphr.h"
#include "storage.h"

// Binary sidecar magic "FGRH"
#define RACE_RSSI_MAGIC 0x48524746u
#define RACE_RSSI_VERSION 1
#define RACE_RSSI_HEADER_SIZE 12
#define RACE_RSSI_STAGING_SIZE 512
// Three buffers let sampling keep filling one while the writer task is
// busy with another, with a spare to absorb a slow SD write.
#define RACE_RSSI_BUFFER_COUNT 3
#define RACE_RSSI_INTERVAL_MS 20
#define RACE_RSSI_ACTIVE_PATH "/races/_active.rssi"
#define RACE_RSSI_PENDING_PATH "/races/_pending.rssi"
// Soft cap ~15 minutes @ 20ms
#define RACE_RSSI_MAX_SAMPLES 45000u

struct RaceRssiMeta {
    uint8_t version = 1;
    uint8_t channels = 1;
    bool hasHistory = false;
    uint16_t intervalMs = RACE_RSSI_INTERVAL_MS;
    uint32_t sampleCount = 0;
    bool truncated = false;
    String file;  // basename e.g. "020826-153012.rssi"
};

// Incremental JSON writer for the marshal RSSI response. Emits the header,
// then the sample array one value at a time, then the closing bracket, so a
// long capture never needs a contiguous text buffer. fill() returns 0 only
// once the whole document has been written, because ESPAsyncWebServer treats
// a zero-length chunk as end of response.
struct MarshalRssiStream {
    // Copies samples from an index onwards and returns how many it could.
    std::function<size_t(size_t, uint8_t*, size_t)> read;
    uint32_t sampleCount = 0;
    String head;

    size_t fill(uint8_t* buffer, size_t maxLen) {
        size_t written = 0;
        while (written < maxLen) {
            if (pendingPos < pendingLen) {
                buffer[written++] = (uint8_t)pending[pendingPos++];
            } else if (headPos < (size_t)head.length()) {
                buffer[written++] = (uint8_t)head[headPos++];
            } else if (sampleIdx < sampleCount) {
                // A card that stops answering ends the array early, so the
                // reply is still complete JSON.
                if (!queueSample()) sampleCount = sampleIdx;
            } else if (!tailQueued) {
                tailQueued = true;
                pending[0] = ']';
                pending[1] = '}';
                pendingLen = 2;
                pendingPos = 0;
            } else {
                break;
            }
        }
        return written;
    }

   private:
    size_t headPos = 0;
    size_t sampleIdx = 0;
    char pending[4] = {0};
    uint8_t pendingLen = 0;
    uint8_t pendingPos = 0;
    bool tailQueued = false;

    uint8_t block[64];
    uint8_t blockPos = 0;
    uint8_t blockLen = 0;

    bool queueSample() {
        if (blockPos == blockLen) {
            blockPos = 0;
            const size_t want = sampleCount - sampleIdx < sizeof(block) ? sampleCount - sampleIdx : sizeof(block);
            blockLen = read ? (uint8_t)read(sampleIdx, block, want) : 0;
            if (!blockLen) return false;
        }
        pendingLen = 0;
        pendingPos = 0;
        if (sampleIdx) {
            pending[pendingLen++] = ',';
        }
        const uint8_t v = block[blockPos++];
        ++sampleIdx;
        if (v >= 100) {
            pending[pendingLen++] = (char)('0' + (v / 100));
        }
        if (v >= 10) {
            pending[pendingLen++] = (char)('0' + ((v / 10) % 10));
        }
        pending[pendingLen++] = (char)('0' + (v % 10));
        return true;
    }
};

class RaceRssiRecorder {
   public:
    RaceRssiRecorder();
    void init(Storage* storage);
    void beginRace(uint8_t channels = 1, uint32_t startMs = 0);
    void addSample(uint8_t rssi, uint32_t nowMs);
    void addFrame(const uint8_t* values, uint32_t nowMs, uint8_t valueCount = 8);
    void endRace();
    void discardPending();
    bool hasPending() const { return pendingReady; }
    uint32_t pendingSampleCount() const { return sampleCount; }
    uint16_t pendingIntervalMs() const { return intervalMs; }
    bool pendingTruncated() const { return truncated; }
    bool isRecording() const { return recording; }
    uint8_t getChannels() const { return channels; }
    uint16_t getIntervalMs() const { return intervalMs; }
    // Rename pending capture to permanent sidecar for race timestamp; fills meta.
    bool attachToRace(uint32_t timestamp, RaceRssiMeta& outMeta);
    static String sidecarPathForTimestamp(uint32_t timestamp);
    static String sidecarBasenameForTimestamp(uint32_t timestamp);
    static bool readMetaFromFile(Storage* storage, const String& path, RaceRssiMeta& meta);
    void cleanupOrphans();

    uint32_t droppedSamples() const { return dropped; }
    bool timedOutOnEnd() const { return endTimedOut; }
    bool flushActive(TickType_t timeout = pdMS_TO_TICKS(1500));

   private:
    enum class WriteCmd : uint8_t { Data = 0, Flush = 1, Close = 2 };
    struct WriteJob {
        uint8_t index;
        uint16_t length;
        WriteCmd cmd;
    };

    Storage* storage;
    bool recording;
    uint8_t channels = 1;
    uint32_t raceStartMs = 0;
    SemaphoreHandle_t captureMutex = nullptr;
    bool pendingReady;
    bool truncated;
    uint16_t intervalMs;
    uint32_t sampleCount;
    uint32_t lastSampleMs;
    uint16_t stagingCount;
    uint32_t dropped;
    // Sampling runs on the lap-detection loop, so it must never block on SD.
    // Filled buffers are posted to writerTask, which owns every SD append.
    uint8_t buffers[RACE_RSSI_BUFFER_COUNT][RACE_RSSI_STAGING_SIZE];
    int8_t activeBuffer;
    QueueHandle_t writeQueue;
    QueueHandle_t freeBuffers;
    TaskHandle_t writerTask;
    SemaphoreHandle_t syncDone = nullptr;
    volatile bool writeFailed;
    volatile bool endTimedOut = false;

    static void writerTaskEntry(void* arg);
    void runWriter();
    bool acquireBuffer(TickType_t wait);
    bool postActiveBuffer();
    void releaseActiveBuffer();
    bool waitForWriterIdle(TickType_t wait);
    bool writeHeaderPlaceholder();
    bool finalizeHeader();
};

#endif
