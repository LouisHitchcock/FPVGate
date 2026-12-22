#pragma once

#include <atomic>
#include <mbedtls/sha256.h>
#include <cstddef>
#include <cstdint>

class Storage;

class SdSetup {
public:
    static constexpr size_t ArchiveSize = 28259018;
    enum class State { Idle, Uploading, Installing, Complete, Failed };

    bool beginUpload(Storage& storage);
    void writeUpload(const uint8_t* data, size_t size, size_t offset);
    bool finishUpload();
    void cancelUpload(const char* error);
    bool active() const;
    const char* status() const;
    const char* error() const { return error_.load(); }
    unsigned progress() const { return progress_.load(); }

private:
    static void run(void* context);
    const char* install();
    bool writeBlock(size_t size);
    bool closeUpload();
    Storage* storage_ = nullptr;
    int uploadFd_ = -1;
    uint8_t* uploadBuffer_ = nullptr;
    mbedtls_sha256_context sha_{};
    size_t received_ = 0;
    std::atomic<State> state_{State::Idle};
    std::atomic<const char*> error_{nullptr};
    std::atomic<unsigned> progress_{0};
};
