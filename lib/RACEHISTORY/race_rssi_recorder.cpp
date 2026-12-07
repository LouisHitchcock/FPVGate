#include "race_rssi_recorder.h"
#include <algorithm>
#include <cstdlib>
#include <time.h>
#include "debug.h"
#ifdef ESP32
#include <esp_heap_caps.h>
#endif

namespace {

// Parse "DDMMYY-HHMMSS.rssi" into a chronologically sortable YYMMDDHHMMSS key.
// Returns 0 for non-matching names (e.g. _active.rssi, _pending.rssi).
bool parseRssiTimestampKey(const String& filename, uint64_t& key) {
    if (filename.length() != 18 || !filename.endsWith(".rssi") || filename.charAt(6) != '-') {
        return false;
    }
    auto digits2 = [&](int pos, uint32_t& out) -> bool {
        char a = filename.charAt(pos);
        char b = filename.charAt(pos + 1);
        if (a < '0' || a > '9' || b < '0' || b > '9') return false;
        out = (uint32_t)((a - '0') * 10 + (b - '0'));
        return true;
    };
    uint32_t dd = 0, mm = 0, yy = 0, hh = 0, mi = 0, ss = 0;
    if (!digits2(0, dd) || !digits2(2, mm) || !digits2(4, yy) ||
        !digits2(7, hh) || !digits2(9, mi) || !digits2(11, ss)) {
        return false;
    }
    key = (uint64_t)yy * 10000000000ULL +
          (uint64_t)mm * 100000000ULL +
          (uint64_t)dd * 1000000ULL +
          (uint64_t)hh * 10000ULL +
          (uint64_t)mi * 100ULL +
          (uint64_t)ss;
    return true;
}

}  // namespace

RaceRssiRecorder::RaceRssiRecorder()
    : storage(nullptr),
      recording(false),
      ramCapture(false),
      pendingReady(false),
      truncated(false),
      intervalMs(RACE_RSSI_INTERVAL_MS),
      sampleCount(0),
      lastSampleMs(0),
      stagingCount(0),
      dropped(0),
      ramBuffer(nullptr),
      ramCapacity(0),
      ramUsed(0),
      activeBuffer(-1),
      writeQueue(nullptr),
      freeBuffers(nullptr),
      writerTask(nullptr),
      writeFailed(false) {
    memset(buffers, 0, sizeof(buffers));
}

RaceRssiRecorder::~RaceRssiRecorder() {
    freeRamBuffer();
}

void RaceRssiRecorder::freeRamBuffer() {
    if (ramBuffer) {
        free(ramBuffer);
        ramBuffer = nullptr;
    }
    ramCapacity = 0;
    ramUsed = 0;
}

bool RaceRssiRecorder::ensureRamCapacity(size_t needed) {
    if (needed <= ramCapacity && ramBuffer) {
        return true;
    }
#ifdef ESP32
    const size_t maxBytes = RACE_RSSI_HEADER_SIZE +
                            (size_t)RACE_RSSI_MAX_SAMPLES * (channels == 8 ? 12u : 1u);
    if (needed > maxBytes) {
        return false;
    }
    size_t target = ramCapacity ? ramCapacity : (channels == 8 ? 96u * 1024u : 16u * 1024u);
    while (target < needed) {
        target += 64u * 1024u;
    }
    if (target > maxBytes) {
        target = maxBytes;
    }
    uint8_t* grown = static_cast<uint8_t*>(
        ramBuffer
            ? heap_caps_realloc(ramBuffer, target, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT)
            : heap_caps_malloc(target, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT));
    if (!grown) {
        return false;
    }
    ramBuffer = grown;
    ramCapacity = target;
    return true;
#else
    (void)needed;
    return false;
#endif
}

bool RaceRssiRecorder::pruneInternalRssiForSpace(size_t neededBytes) {
    if (!storage || storage->isSDAvailable()) {
        return true;
    }
    const uint64_t requiredFree = (uint64_t)neededBytes + RACE_RSSI_INTERNAL_RESERVE_BYTES;
    if (storage->getFreeBytes() >= requiredFree) {
        return true;
    }

    std::vector<String> files;
    if (!storage->listDir("/races", files)) {
        return storage->getFreeBytes() >= requiredFree;
    }

    struct SidecarEntry {
        uint64_t key;
        String name;
    };
    std::vector<SidecarEntry> candidates;
    for (const String& name : files) {
        uint64_t key = 0;
        if (parseRssiTimestampKey(name, key)) {
            candidates.push_back({key, name});
        }
    }
    // Prune chronologically oldest .rssi sidecars first; race .json files stay intact.
    std::sort(candidates.begin(), candidates.end(),
              [](const SidecarEntry& a, const SidecarEntry& b) { return a.key < b.key; });

    for (const auto& item : candidates) {
        if (storage->getFreeBytes() >= requiredFree) {
            break;
        }
        String path = String("/races/") + item.name;
        DEBUG("[RssiRec] Internal storage low - pruning oldest trace %s\n", path.c_str());
        storage->deleteFile(path);
    }
    return storage->getFreeBytes() >= requiredFree;
}

void RaceRssiRecorder::init(Storage* storageBackend) {
    storage = storageBackend;
    if (!captureMutex) captureMutex = xSemaphoreCreateMutex();
    if (writerTask) {
        return;
    }
    writeQueue = xQueueCreate(RACE_RSSI_BUFFER_COUNT, sizeof(WriteJob));
    freeBuffers = xQueueCreate(RACE_RSSI_BUFFER_COUNT, sizeof(uint8_t));
    if (!writeQueue || !freeBuffers) {
        DEBUG("[RssiRec] Queue allocation failed - capture disabled\n");
        return;
    }
    for (uint8_t i = 0; i < RACE_RSSI_BUFFER_COUNT; i++) {
        xQueueSend(freeBuffers, &i, 0);
    }
    // Low priority: this must never preempt lap detection. It only ever runs
    // when a buffer is full, so it is idle for most of a race.
    if (xTaskCreate(writerTaskEntry, "rssi_write", 3072, this, 1, &writerTask) != pdPASS) {
        DEBUG("[RssiRec] Writer task creation failed - capture disabled\n");
        writerTask = nullptr;
    }
}

void RaceRssiRecorder::writerTaskEntry(void* arg) {
    static_cast<RaceRssiRecorder*>(arg)->runWriter();
}

// Owns every SD append for the capture. The sampling path only ever posts a
// buffer index here, so a slow card cannot stall lap detection.
void RaceRssiRecorder::runWriter() {
    for (;;) {
        WriteJob job;
        if (xQueueReceive(writeQueue, &job, portMAX_DELAY) != pdTRUE) {
            continue;
        }
        if (storage && job.length > 0) {
            if (!storage->appendBinaryFile(RACE_RSSI_ACTIVE_PATH, buffers[job.index], job.length)) {
                writeFailed = true;
                DEBUG("[RssiRec] SD append failed\n");
            }
        }
        xQueueSend(freeBuffers, &job.index, 0);
    }
}

bool RaceRssiRecorder::acquireBuffer(TickType_t wait) {
    if (!freeBuffers) {
        return false;
    }
    uint8_t index = 0;
    if (xQueueReceive(freeBuffers, &index, wait) != pdTRUE) {
        return false;
    }
    activeBuffer = (int8_t)index;
    stagingCount = 0;
    return true;
}

bool RaceRssiRecorder::postActiveBuffer() {
    if (activeBuffer < 0 || !writeQueue) {
        return false;
    }
    WriteJob job = {(uint8_t)activeBuffer, stagingCount};
    activeBuffer = -1;
    stagingCount = 0;
    if (xQueueSend(writeQueue, &job, 0) != pdTRUE) {
        // Queue is sized to the buffer count, so this should be unreachable.
        xQueueSend(freeBuffers, &job.index, 0);
        return false;
    }
    return true;
}

// Hands the active buffer back without writing it. waitForWriterIdle counts
// buffers in the free pool, so an unreleased active buffer would hang it.
void RaceRssiRecorder::releaseActiveBuffer() {
    if (activeBuffer < 0 || !freeBuffers) {
        return;
    }
    uint8_t index = (uint8_t)activeBuffer;
    activeBuffer = -1;
    stagingCount = 0;
    xQueueSend(freeBuffers, &index, 0);
}

// Blocks until every buffer is back in the free pool, i.e. the writer has
// drained. Only called from endRace, never from the sampling path.
bool RaceRssiRecorder::waitForWriterIdle(TickType_t wait) {
    if (!freeBuffers) {
        return false;
    }
    TickType_t deadline = xTaskGetTickCount() + wait;
    while (uxQueueMessagesWaiting(freeBuffers) < RACE_RSSI_BUFFER_COUNT) {
        if ((int32_t)(xTaskGetTickCount() - deadline) >= 0) {
            return false;
        }
        vTaskDelay(pdMS_TO_TICKS(5));
    }
    return true;
}

String RaceRssiRecorder::sidecarBasenameForTimestamp(uint32_t timestamp) {
    time_t ts = timestamp;
    struct tm timeinfo;
    localtime_r(&ts, &timeinfo);
    char filename[40];
    strftime(filename, sizeof(filename), "%d%m%y-%H%M%S.rssi", &timeinfo);
    return String(filename);
}

String RaceRssiRecorder::sidecarPathForTimestamp(uint32_t timestamp) {
    return String("/races/") + sidecarBasenameForTimestamp(timestamp);
}

void RaceRssiRecorder::cleanupOrphans() {
    if (!storage) {
        return;
    }
    storage->deleteFile(RACE_RSSI_ACTIVE_PATH);
    // Keep pending until attached or next beginRace discards it.
}

void RaceRssiRecorder::discardPending() {
    if (ramCapture || ramBuffer) {
        freeRamBuffer();
        ramCapture = false;
    }
    if (storage && storage->isSDAvailable()) {
        storage->deleteFile(RACE_RSSI_PENDING_PATH);
        storage->deleteFile(RACE_RSSI_ACTIVE_PATH);
    }
    pendingReady = false;
    sampleCount = 0;
    truncated = false;
    stagingCount = 0;
    dropped = 0;
}

void RaceRssiRecorder::encodeHeader(uint8_t hdr[RACE_RSSI_HEADER_SIZE]) const {
    hdr[0] = 'F';
    hdr[1] = 'G';
    hdr[2] = 'R';
    hdr[3] = 'H';
    hdr[4] = channels == 8 ? 2 : 1;
    hdr[5] = (uint8_t)(intervalMs & 0xFF);
    hdr[6] = (uint8_t)((intervalMs >> 8) & 0xFF);
    hdr[7] = (uint8_t)(sampleCount & 0xFF);
    hdr[8] = (uint8_t)((sampleCount >> 8) & 0xFF);
    hdr[9] = (uint8_t)((sampleCount >> 16) & 0xFF);
    hdr[10] = (uint8_t)((sampleCount >> 24) & 0xFF);
    hdr[11] = truncated ? 1 : 0;
}

bool RaceRssiRecorder::writeHeaderPlaceholder() {
    if (!storage) {
        return false;
    }
    uint8_t hdr[RACE_RSSI_HEADER_SIZE];
    memset(hdr, 0, sizeof(hdr));
    // magic little-endian FGRH
    hdr[0] = 'F';
    hdr[1] = 'G';
    hdr[2] = 'R';
    hdr[3] = 'H';
    hdr[4] = channels == 8 ? 2 : 1;
    hdr[5] = (uint8_t)(intervalMs & 0xFF);
    hdr[6] = (uint8_t)((intervalMs >> 8) & 0xFF);
    // sampleCount + flags filled on finalize
    return storage->writeBinaryFile(RACE_RSSI_ACTIVE_PATH, hdr, sizeof(hdr));
}

bool RaceRssiRecorder::finalizeHeader() {
    if (!storage) {
        return false;
    }
    // Patch the 12 header bytes in place. Reading the whole sidecar back just
    // to rewrite its first 12 bytes would cost a 45 KB allocation plus a full
    // rewrite at the end of every race.
    size_t fileBytes = 0;
    if (!storage->fileSize(RACE_RSSI_ACTIVE_PATH, fileBytes) || fileBytes < RACE_RSSI_HEADER_SIZE) {
        return false;
    }
    // The file is the authority on how many samples actually landed. If a write
    // failed mid-race, trust the bytes on disk rather than the counter.
    uint32_t onDisk = (uint32_t)(fileBytes - RACE_RSSI_HEADER_SIZE) / (channels == 8 ? 12 : 1);
    if (onDisk != sampleCount) {
        DEBUG("[RssiRec] Sample count %u does not match %u on disk - trusting disk\n",
              sampleCount, onDisk);
        truncated = true;
        sampleCount = onDisk;
    }

    uint8_t hdr[RACE_RSSI_HEADER_SIZE];
    encodeHeader(hdr);
    if (!storage->patchBinaryFile(RACE_RSSI_ACTIVE_PATH, 0, hdr, sizeof(hdr))) {
        return false;
    }
    storage->deleteFile(RACE_RSSI_PENDING_PATH);
    if (!storage->renameFile(RACE_RSSI_ACTIVE_PATH, RACE_RSSI_PENDING_PATH)) {
        if (channels == 8) return false; // never allocate a whole multi-channel capture
        // Fallback copy. Only reached if the backend cannot rename; it costs a
        // full read of the sidecar, which is why rename is tried first.
        std::vector<uint8_t> data;
        if (!storage->readBinaryFile(RACE_RSSI_ACTIVE_PATH, data) ||
            !storage->writeBinaryFile(RACE_RSSI_PENDING_PATH, data.data(), data.size())) {
            return false;
        }
        storage->deleteFile(RACE_RSSI_ACTIVE_PATH);
    }
    pendingReady = sampleCount > 0;
    return pendingReady;
}

void RaceRssiRecorder::beginRace(uint8_t channelCount, uint32_t startMs) {
    if (!captureMutex) return;
    // Lifecycle calls serialize with sampling; sampling never waits for SD.
    xSemaphoreTake(captureMutex, portMAX_DELAY);
    struct Unlock { SemaphoreHandle_t m; ~Unlock() { xSemaphoreGive(m); } } unlock{captureMutex};
    if (!storage) {
        return;
    }

    // Drain any previous capture before starting a new one.
    recording = false;
    releaseActiveBuffer();
    if (writerTask) {
        if (!waitForWriterIdle(pdMS_TO_TICKS(2000))) return;
    }
    discardPending();
    channels = channelCount == 8 ? 8 : 1;
    raceStartMs = startMs;
    pendingReady = false;
    truncated = false;
    writeFailed = false;
    intervalMs = RACE_RSSI_INTERVAL_MS;
    sampleCount = 0;
    lastSampleMs = 0;
    dropped = 0;

    if (!storage->isSDAvailable()) {
        // Without an SD card, never stream live writes to internal SPI flash
        // (4 KB sector erases stall flash-cache access on ESP32-S3). Instead,
        // buffer the race trace in PSRAM and flush once when the race saves.
#ifdef ESP32
        const size_t freePsram = psramFound() ? ESP.getFreePsram() : 0;
        const size_t minBytes = channels == 8 ? (96u * 1024u) : (16u * 1024u);
        const bool hasPsram = freePsram >= (channels == 8 ? 128u * 1024u : 32u * 1024u);
#else
        const size_t freePsram = 0;
        const size_t minBytes = 0;
        const bool hasPsram = false;
#endif
        if (!hasPsram || storage->getTotalBytes() <= RACE_RSSI_INTERNAL_RESERVE_BYTES) {
            DEBUG("[RssiRec] SD unavailable and no PSRAM/internal space - marshal capture disabled\n");
            return;
        }
        const size_t maxBytes = RACE_RSSI_HEADER_SIZE +
                                (size_t)RACE_RSSI_MAX_SAMPLES * (channels == 8 ? 12u : 1u);
        const size_t allocBytes = std::max(minBytes, std::min(maxBytes, freePsram / 2u));
        if (!ensureRamCapacity(allocBytes)) {
            DEBUG("[RssiRec] PSRAM buffer allocation failed - marshal capture disabled\n");
            return;
        }
        memset(ramBuffer, 0, RACE_RSSI_HEADER_SIZE);
        ramUsed = RACE_RSSI_HEADER_SIZE;
        ramCapture = true;
        recording = true;
        DEBUG("[RssiRec] Capture started (PSRAM buffered for %s)\n", storage->getStorageType().c_str());
        return;
    }

    if (!writerTask) {
        DEBUG("[RssiRec] Writer task unavailable - marshal capture disabled\n");
        return;
    }

    storage->mkdir("/races");
    if (!writeHeaderPlaceholder()) {
        DEBUG("[RssiRec] Failed to create active RSSI file\n");
        return;
    }
    if (!acquireBuffer(pdMS_TO_TICKS(100))) {
        DEBUG("[RssiRec] No staging buffer available\n");
        return;
    }
    ramCapture = false;
    recording = true;
    DEBUG("[RssiRec] Capture started (SD)\n");
}

// Runs on the lap-detection loop. Every path here is non-blocking: a full
// buffer is handed to the writer task and a fresh one taken with zero wait.
// If the writer has not kept up the sample is dropped rather than stalling
// lap detection, and the capture is flagged truncated.
void RaceRssiRecorder::addSample(uint8_t rssi, uint32_t nowMs) {
    addFrame(&rssi, nowMs, 1);
}

void RaceRssiRecorder::addFrame(const uint8_t* values, uint32_t nowMs, uint8_t valueCount) {
    if (!captureMutex || xSemaphoreTake(captureMutex, 0) != pdTRUE) return;
    struct Unlock { SemaphoreHandle_t m; ~Unlock() { xSemaphoreGive(m); } } unlock{captureMutex};
    if (!recording || !storage || !values || channels != valueCount) {
        return;
    }
    if (channels == 8 && (int32_t)(nowMs - raceStartMs) < 0) return;
    if (sampleCount >= RACE_RSSI_MAX_SAMPLES) {
        if (!truncated) {
            truncated = true;
            DEBUG("[RssiRec] Max samples reached - truncating\n");
        }
        return;
    }
    if (lastSampleMs != 0 && (nowMs - lastSampleMs) < intervalMs) {
        return;
    }
    lastSampleMs = nowMs;

    const uint8_t frameSize = channels == 8 ? 12 : 1;

    if (ramCapture) {
        if (!ramBuffer || ramUsed + frameSize > ramCapacity) {
            dropped++;
            truncated = true;
            return;
        }
        if (channels == 8) {
            uint32_t elapsed = nowMs - raceStartMs;
            for (uint8_t b = 0; b < 4; ++b) ramBuffer[ramUsed++] = elapsed >> (b * 8);
        }
        memcpy(ramBuffer + ramUsed, values, channels);
        ramUsed += channels;
        sampleCount++;
        return;
    }

    if (activeBuffer < 0 && !acquireBuffer(0)) {
        // Writer is still behind. Count the loss instead of counting a sample
        // that never reaches the file, which would skew the graph time axis.
        dropped++;
        truncated = true;
        return;
    }

    if (stagingCount + frameSize > RACE_RSSI_STAGING_SIZE) {
        postActiveBuffer();
        if (!acquireBuffer(0)) { dropped++; truncated = true; return; }
    }
    if (channels == 8) {
        // v2 frame: elapsed milliseconds LE, followed by slots 0..7.
        // Explicit timestamps preserve alignment across loop stalls/drops.
        uint32_t elapsed = nowMs - raceStartMs;
        for (uint8_t b = 0; b < 4; ++b) buffers[activeBuffer][stagingCount++] = elapsed >> (b * 8);
    }
    memcpy(buffers[activeBuffer] + stagingCount, values, channels);
    stagingCount += channels;
    sampleCount++;

    if (stagingCount >= RACE_RSSI_STAGING_SIZE) {
        postActiveBuffer();
        acquireBuffer(0);  // Failure is handled on the next sample.
    }
}

void RaceRssiRecorder::endRace() {
    if (!captureMutex) return;
    xSemaphoreTake(captureMutex, portMAX_DELAY);
    struct Unlock { SemaphoreHandle_t m; ~Unlock() { xSemaphoreGive(m); } } unlock{captureMutex};
    if (!recording) {
        return;
    }
    recording = false;
    if (!storage) {
        freeRamBuffer();
        ramCapture = false;
        return;
    }
    if (ramCapture) {
        if (!ramBuffer || ramUsed < RACE_RSSI_HEADER_SIZE || sampleCount == 0) {
            freeRamBuffer();
            ramCapture = false;
            pendingReady = false;
            return;
        }
        encodeHeader(ramBuffer);
        pendingReady = true;
        DEBUG("[RssiRec] PSRAM capture ended: %u samples (%u bytes) truncated=%d\n",
              sampleCount, (unsigned)ramUsed, (int)truncated);
        return;
    }
    // The buffer must go back to the pool either way, or waitForWriterIdle
    // below can never see all of them free and will always time out.
    if (stagingCount > 0) {
        postActiveBuffer();
    } else {
        releaseActiveBuffer();
    }
    // Off the sampling path, so waiting here is safe and keeps the sidecar
    // complete before the header is finalized.
    if (!waitForWriterIdle(pdMS_TO_TICKS(5000))) {
        DEBUG("[RssiRec] Writer did not drain in time\n");
        truncated = true;
        pendingReady = false;
        return;
    }
    if (writeFailed) {
        truncated = true;
    }
    if (!finalizeHeader()) {
        DEBUG("[RssiRec] Finalize failed\n");
        pendingReady = false;
        storage->deleteFile(RACE_RSSI_ACTIVE_PATH);
        return;
    }
    DEBUG("[RssiRec] Capture ended: %u samples dropped=%u truncated=%d\n",
          sampleCount, dropped, (int)truncated);
}

bool RaceRssiRecorder::attachToRace(uint32_t timestamp, RaceRssiMeta& outMeta) {
    outMeta = RaceRssiMeta();
    if (!storage || !captureMutex) {
        return false;
    }
    xSemaphoreTake(captureMutex, portMAX_DELAY);
    struct Unlock { SemaphoreHandle_t m; ~Unlock() { xSemaphoreGive(m); } } unlock{captureMutex};
    if (!pendingReady) {
        return false;
    }
    String dest = sidecarPathForTimestamp(timestamp);
    String base = sidecarBasenameForTimestamp(timestamp);

    if (ramCapture) {
        if (!ramBuffer || ramUsed <= RACE_RSSI_HEADER_SIZE) {
            freeRamBuffer();
            ramCapture = false;
            pendingReady = false;
            return false;
        }
        storage->mkdir("/races");
        storage->deleteFile(dest);
        if (!pruneInternalRssiForSpace(ramUsed)) {
            DEBUG("[RssiRec] Not enough internal flash for %u-byte trace; saving race JSON without trace\n",
                  (unsigned)ramUsed);
            freeRamBuffer();
            ramCapture = false;
            pendingReady = false;
            return false;
        }
        const bool ok = storage->writeBinaryFile(dest, ramBuffer, ramUsed);
        freeRamBuffer();
        ramCapture = false;
        pendingReady = false;
        if (!ok) {
            storage->deleteFile(dest);
            DEBUG("[RssiRec] Failed to flush PSRAM trace to %s\n", dest.c_str());
            return false;
        }
        outMeta.hasHistory = true;
        outMeta.version = channels == 8 ? 2 : 1;
        outMeta.channels = channels;
        outMeta.intervalMs = intervalMs;
        outMeta.sampleCount = sampleCount;
        outMeta.truncated = truncated;
        outMeta.file = base;
        DEBUG("[RssiRec] Flushed PSRAM trace %s (%u samples)\n", dest.c_str(), sampleCount);
        return true;
    }

    storage->deleteFile(dest);
    if (!storage->renameFile(RACE_RSSI_PENDING_PATH, dest)) {
        if (channels == 8) return false;
        // Fallback read/write
        std::vector<uint8_t> data;
        if (!storage->readBinaryFile(RACE_RSSI_PENDING_PATH, data)) {
            return false;
        }
        if (!storage->writeBinaryFile(dest, data.data(), data.size())) {
            return false;
        }
        storage->deleteFile(RACE_RSSI_PENDING_PATH);
    }
    outMeta.hasHistory = true;
    outMeta.version = channels == 8 ? 2 : 1;
    outMeta.channels = channels;
    outMeta.intervalMs = intervalMs;
    outMeta.sampleCount = sampleCount;
    outMeta.truncated = truncated;
    outMeta.file = base;
    pendingReady = false;
    DEBUG("[RssiRec] Attached sidecar %s (%u samples)\n", dest.c_str(), sampleCount);
    return true;
}

bool RaceRssiRecorder::readMetaFromFile(Storage* storage, const String& path, RaceRssiMeta& meta) {
    meta = RaceRssiMeta();
    if (!storage) {
        return false;
    }
    uint8_t data[RACE_RSSI_HEADER_SIZE];
    if (storage->readBinaryRange(path, 0, data, sizeof(data)) != sizeof(data)) {
        return false;
    }
    if (data[0] != 'F' || data[1] != 'G' || data[2] != 'R' || data[3] != 'H') {
        return false;
    }
    if (data[4] != 1 && data[4] != 2) return false;
    meta.version = data[4];
    meta.channels = data[4] == 2 ? 8 : 1;
    meta.intervalMs = (uint16_t)data[5] | ((uint16_t)data[6] << 8);
    meta.sampleCount = (uint32_t)data[7] | ((uint32_t)data[8] << 8) | ((uint32_t)data[9] << 16) | ((uint32_t)data[10] << 24);
    meta.truncated = data[11] != 0;
    meta.hasHistory = meta.sampleCount > 0;
    int slash = path.lastIndexOf('/');
    meta.file = (slash >= 0) ? path.substring(slash + 1) : path;
    return true;
}

bool RaceRssiRecorder::loadSamples(Storage* storage, const String& basename, RaceRssiMeta& meta, std::vector<uint8_t>& samples) {
    samples.clear();
    meta = RaceRssiMeta();
    if (!storage || basename.length() == 0) {
        return false;
    }
    String path = basename.startsWith("/") ? basename : (String("/races/") + basename);
    if (!readMetaFromFile(storage, path, meta) || meta.version != 1) return false;
    std::vector<uint8_t> data;
    if (!storage->readBinaryFile(path, data) || data.size() < RACE_RSSI_HEADER_SIZE) {
        return false;
    }
    if (data[0] != 'F' || data[1] != 'G' || data[2] != 'R' || data[3] != 'H') {
        return false;
    }
    if (data[4] != 1) return false; // v2 is streamed as binary, never expanded in device RAM
    meta.intervalMs = (uint16_t)data[5] | ((uint16_t)data[6] << 8);
    meta.sampleCount = (uint32_t)data[7] | ((uint32_t)data[8] << 8) | ((uint32_t)data[9] << 16) | ((uint32_t)data[10] << 24);
    meta.truncated = data[11] != 0;
    meta.file = basename;
    size_t avail = data.size() - RACE_RSSI_HEADER_SIZE;
    uint32_t count = meta.sampleCount;
    if (count > avail) {
        count = (uint32_t)avail;
    }
    // Reuse the buffer we already read rather than allocating a second one of
    // the same size. At the 45000-sample cap the copy would double peak heap.
    data.resize(RACE_RSSI_HEADER_SIZE + count);
    data.erase(data.begin(), data.begin() + RACE_RSSI_HEADER_SIZE);
    samples.swap(data);
    meta.sampleCount = count;
    meta.hasHistory = count > 0;
    return meta.hasHistory;
}
