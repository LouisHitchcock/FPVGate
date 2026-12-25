#include "sd_setup.h"
#include "storage.h"
#include "debug.h"

#ifdef HAS_SD_CARD_SUPPORT
#include <esp_heap_caps.h>
#include <mbedtls/sha256.h>
#if __has_include(<rom/miniz.h>)
#include <rom/miniz.h>
#else
#include <miniz.h>  // Arduino 3 moved the ROM header.
#endif
#include <cerrno>
#include <fcntl.h>
#include <unistd.h>
#include <memory>

namespace {
constexpr char ArchivePath[] = "/.fpvgate-sd-setup.zip";
constexpr char ArchiveVfsPath[] = "/sd/.fpvgate-sd-setup.zip";
constexpr char ClipPath[] = "/.fpvgate-sd-setup.tmp";
constexpr size_t LocalEntriesEnd = 28133536;
constexpr size_t RequiredSpace = 96u * 1024 * 1024;
constexpr size_t BufferSize = 4096;
constexpr uint8_t ArchiveDigest[] = {
    0x00, 0xc6, 0x9b, 0x86, 0x1c, 0xc0, 0xd4, 0x08, 0x12, 0x37, 0x41, 0x82, 0x0f, 0x04, 0x09, 0xd0,
    0xc3, 0x7d, 0xc4, 0x71, 0xfb, 0x18, 0xf5, 0xf6, 0xb7, 0x42, 0xd9, 0xee, 0x50, 0x06, 0x35, 0x6f,
};

unsigned read16(const uint8_t* p) { return unsigned(p[0]) | unsigned(p[1]) << 8; }
uint32_t read32(const uint8_t* p) { return read16(p) | uint32_t(read16(p + 2)) << 16; }

void* workBuffer(size_t size) {
    void* buffer = heap_caps_malloc(size, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
    return buffer ? buffer : malloc(size);
}

bool pathPart(const String& part) {
    if (!part.length()) return false;
    for (size_t i = 0; i < part.length(); ++i) {
        const char c = part[i];
        if (!isalnum(static_cast<unsigned char>(c)) && c != '_' && c != '-' && c != '.') return false;
    }
    return part != "." && part != "..";
}

bool installClip(Storage& storage, const String& path, size_t offset, size_t compressed,
                 size_t expected, uint32_t crc, uint8_t* input, uint8_t* dictionary,
                 tinfl_decompressor& decoder) {
    File output;
    if (!storage.streamAppendOpen(output, ClipPath)) return false;
    tinfl_init(&decoder);
    tinfl_status status = TINFL_STATUS_NEEDS_MORE_INPUT;
    size_t written = 0;
    uint32_t actualCrc = 0;
    bool ok = true;
    while (ok && status > TINFL_STATUS_DONE) {
        size_t in = std::min(compressed, BufferSize);
        if (in && storage.readBinaryRange(ArchivePath, offset, input, in) != in) { ok = false; break; }
        const unsigned flags = in < compressed ? TINFL_FLAG_HAS_MORE_INPUT : 0;
        const size_t cursor = written % TINFL_LZ_DICT_SIZE;
        size_t out = TINFL_LZ_DICT_SIZE - cursor;
        status = tinfl_decompress(&decoder, input, &in, dictionary, dictionary + cursor, &out, flags);
        offset += in;
        compressed -= in;
        if (status < TINFL_STATUS_DONE || written + out > expected || (!in && !out && status != TINFL_STATUS_DONE)) {
            ok = false;
        } else if (out) {
            actualCrc = mz_crc32(actualCrc, dictionary + cursor, out);
            ok = storage.isSDAvailable() && storage.streamAppendWrite(output, dictionary + cursor, out, false);
            written += out;
        }
    }
    ok = ok && !compressed && written == expected && actualCrc == crc && storage.streamAppendFlush(output);
    storage.streamAppendClose(output);
    size_t size = 0;
    return ok && storage.isSDAvailable() && storage.fileSize(ClipPath, size) && size == expected &&
           storage.replaceFileSafely(ClipPath, path);
}
} // namespace
#endif

bool SdSetup::active() const {
    const auto state = state_.load();
    return state == State::Uploading || state == State::Installing;
}

const char* SdSetup::status() const {
    switch (state_.load()) {
        case State::Uploading: return "uploading";
        case State::Installing: return "installing";
        case State::Complete: return "complete";
        case State::Failed: return "failed";
        default: return "idle";
    }
}

#ifdef HAS_SD_CARD_SUPPORT
bool SdSetup::beginUpload(Storage& storage) {
    if (active()) return false;
    storage_ = &storage;
    progress_.store(0);
    error_.store(nullptr);
    received_ = 0;
    state_.store(State::Uploading);
    mbedtls_sha256_init(&sha_);
    mbedtls_sha256_starts(&sha_, 0);
    storage.deleteFile(ArchivePath);
    storage.deleteFile(ClipPath);
    if (storage.exists(ArchivePath) || storage.exists(ClipPath)) {
        cancelUpload("Could not remove an interrupted setup.");
    } else if (storage.getFreeBytes() < RequiredSpace) {
        cancelUpload("SD setup requires 96 MB of free space.");
    } else {
        uploadBuffer_ = static_cast<uint8_t*>(heap_caps_malloc(BufferSize, MALLOC_CAP_DMA | MALLOC_CAP_INTERNAL));
        if (uploadBuffer_) {
            Storage::SdGuard guard;
            if (guard.locked) uploadFd_ = ::open(ArchiveVfsPath, O_WRONLY | O_CREAT | O_TRUNC, 0666);
        }
        if (uploadFd_ < 0) cancelUpload("Could not open the SD card for writing.");
    }
    return state_.load() == State::Uploading;
}

void SdSetup::writeUpload(const uint8_t* data, size_t size, size_t offset) {
    if (state_.load() != State::Uploading || error()) return;
    if (offset != received_ || size > ArchiveSize - received_) {
        error_.store("The archive upload was incomplete.");
        return;
    }
    mbedtls_sha256_update(&sha_, data, size);
    // TCP buffers can be unaligned and in PSRAM. Send the card sector-aligned
    // writes from internal RAM and keep one descriptor for the transfer.
    while (size) {
        const size_t buffered = received_ % BufferSize;
        const size_t count = std::min(size, BufferSize - buffered);
        memcpy(uploadBuffer_ + buffered, data, count);
        received_ += count;
        data += count;
        size -= count;
        if (buffered + count == BufferSize && !writeBlock(BufferSize)) {
            error_.store("Could not save the archive on the SD card.");
            return;
        }
    }
    progress_.store(unsigned(received_ * 50 / ArchiveSize));
}

bool SdSetup::writeBlock(size_t size) {
    const off_t offset = received_ - size;
    for (unsigned attempt = 0; attempt < 3; ++attempt) {
        {
            Storage::SdGuard guard(pdMS_TO_TICKS(1200));
            if (!storage_->isSDAvailable()) return false;
            if (guard.locked) {
                if (uploadFd_ < 0) uploadFd_ = ::open(ArchiveVfsPath, O_WRONLY);
                if (uploadFd_ >= 0 && ::lseek(uploadFd_, offset, SEEK_SET) == offset) {
                    const auto written = ::write(uploadFd_, uploadBuffer_, size);
                    if (written == static_cast<ssize_t>(size)) return true;
                    DEBUG("SD setup write at %u: %d of %u bytes, errno=%d\n",
                          unsigned(offset), int(written), unsigned(size), errno);
                }
                // FatFs can latch a disk error on the handle. Reopen and
                // rewrite the same bytes, including any partial write.
                if (uploadFd_ >= 0) ::close(uploadFd_);
                uploadFd_ = -1;
            }
        }
        vTaskDelay(pdMS_TO_TICKS(25));
    }
    return false;
}

bool SdSetup::closeUpload() {
    free(uploadBuffer_);
    uploadBuffer_ = nullptr;
    if (uploadFd_ < 0) return true;
    Storage::SdGuard guard;
    const int fd = uploadFd_;
    uploadFd_ = -1;
    // Close even when the media was removed, to release the descriptor.
    const bool closed = ::close(fd) == 0;
    return guard.locked && closed;
}

void SdSetup::cancelUpload(const char* reason) {
    if (state_.load() != State::Uploading) return;
    mbedtls_sha256_free(&sha_);
    closeUpload();
    if (storage_->isSDAvailable()) storage_->deleteFile(ArchivePath);
    error_.store(reason);
    state_.store(State::Failed);
}

bool SdSetup::finishUpload() {
    if (const char* reason = error()) {
        cancelUpload(reason);
        return false;
    }
    const size_t tail = received_ % BufferSize;
    if (received_ != ArchiveSize || (tail && !writeBlock(tail)) || !closeUpload()) {
        cancelUpload("The archive upload was incomplete.");
        return false;
    }
    uint8_t digest[sizeof ArchiveDigest];
    mbedtls_sha256_finish(&sha_, digest);
    if (memcmp(digest, ArchiveDigest, sizeof digest)) {
        cancelUpload("The SD archive failed verification.");
        return false;
    }
    mbedtls_sha256_free(&sha_);
    state_.store(State::Installing);
    if (xTaskCreate(run, "sd-setup", 8192, this, 1, nullptr) != pdPASS) {
        if (storage_->isSDAvailable()) storage_->deleteFile(ArchivePath);
        error_.store("The gate could not start SD setup.");
        state_.store(State::Failed);
    }
    return error() == nullptr;
}

void SdSetup::run(void* context) {
    auto& setup = *static_cast<SdSetup*>(context);
    const char* error = setup.install();
    if (setup.storage_->isSDAvailable()) {
        setup.storage_->deleteFile(ArchivePath);
        setup.storage_->deleteFile(ClipPath);
    }
    setup.error_.store(error);
    setup.state_.store(error ? State::Failed : State::Complete);
    vTaskDelete(nullptr);
}

const char* SdSetup::install() {
    auto& storage = *storage_;
    std::unique_ptr<uint8_t, decltype(&free)> input(static_cast<uint8_t*>(workBuffer(BufferSize)), free);
    if (!input) return "The gate is low on memory.";
    size_t archiveSize = 0;
    if (!storage.fileSize(ArchivePath, archiveSize) || archiveSize != ArchiveSize) return "The saved archive is incomplete.";

    std::unique_ptr<uint8_t, decltype(&free)> dictionary(static_cast<uint8_t*>(workBuffer(TINFL_LZ_DICT_SIZE)), free);
    std::unique_ptr<tinfl_decompressor, decltype(&free)> decoder(
        static_cast<tinfl_decompressor*>(workBuffer(sizeof(tinfl_decompressor))), free);
    if (!dictionary || !decoder) return "The gate is low on memory.";

    // This fixed ZIP uses ordinary local entries without data descriptors.
    size_t offset = 0;
    String lastDirectory;
    while (offset < LocalEntriesEnd) {
        uint8_t header[30];
        if (!storage.isSDAvailable() || storage.readBinaryRange(ArchivePath, offset, header, sizeof header) != sizeof header)
            return "Could not read the archive from the SD card.";
        if (read32(header) != 0x04034b50 || read16(header + 6) != 0) return "Unexpected SD archive entry.";
        const unsigned method = read16(header + 8);
        const size_t compressed = read32(header + 18), size = read32(header + 22);
        const size_t nameSize = read16(header + 26), extraSize = read16(header + 28);
        char name[96]{};
        const size_t data = offset + sizeof header + nameSize + extraSize;
        if (!nameSize || nameSize >= sizeof name || data > LocalEntriesEnd ||
            compressed > LocalEntriesEnd - data ||
            storage.readBinaryRange(ArchivePath, offset + sizeof header, reinterpret_cast<uint8_t*>(name), nameSize) != nameSize)
            return "Unexpected SD archive entry.";
        String entry(name);
        entry.replace('\\', '/');
        const int slash = entry.indexOf('/');
        if (entry.length() != nameSize || slash < 0) return "Unexpected SD archive path.";
        const String directory = entry.substring(0, slash);
        const String file = entry.substring(slash + 1);
        const bool emptyDirectory = !file.length() && (directory == "races" || directory == "tracks");
        if (!pathPart(directory) ||
            (emptyDirectory ? method != 0 || size || compressed :
             !directory.startsWith("voice_") || !pathPart(file) || method != 8 || !size ||
             !(file.endsWith(".mp3") || file == "LANGUAGE.txt"))) return "Unexpected SD archive path.";
        if (directory != lastDirectory) {
            const String path = "/" + directory;
            if (!storage.exists(path) && !storage.mkdir(path)) return "Could not create an SD card folder.";
            lastDirectory = directory;
        }
        if (!emptyDirectory) {
            const String path = "/" + entry;
            if (!storage.exists(path) && !installClip(storage, path, data, compressed, size,
                    read32(header + 14), input.get(), dictionary.get(), *decoder))
                return "Could not install an audio file on the SD card.";
        }
        offset = data + compressed;
        progress_.store(50 + unsigned(offset * 50 / LocalEntriesEnd));
        vTaskDelay(1);
    }
    return nullptr;
}
#endif
