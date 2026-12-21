#include "gate_https.h"
#include <Arduino.h>
#include <esp_heap_caps.h>
#include <mbedtls/platform.h>
#include <atomic>

namespace {
void* httpsCalloc(size_t n, size_t size) {
    void* ptr = heap_caps_calloc(n, size, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
    return ptr ? ptr : heap_caps_calloc(n, size, MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT);
}

void httpsFree(void* ptr) {
    heap_caps_free(ptr);
}
} // namespace

void configureHttpsMemory() {
    // Arduino ESP32 builds mbedTLS with CONFIG_MBEDTLS_INTERNAL_MEM_ALLOC, which
    // exhausts internal DRAM during a TLS handshake on boards with USB/Wi-Fi/HTTP.
    static std::atomic<bool> configured{false};
    if (configured.exchange(true)) return;
    if (heap_caps_get_total_size(MALLOC_CAP_SPIRAM) > 0) {
        mbedtls_platform_set_calloc_free(httpsCalloc, httpsFree);
    }
}

bool waitForHttpsClock() {
    constexpr time_t MinimumDate = 1704067200; // 2024-01-01
    if (time(nullptr) >= MinimumDate) return true;
    static std::atomic<bool> syncing{false};
    const bool owner = !syncing.exchange(true);
    if (owner) configTime(0, 0, "time.cloudflare.com", "pool.ntp.org");
    for (unsigned i = 0; i < 60 && time(nullptr) < MinimumDate; ++i) vTaskDelay(pdMS_TO_TICKS(250));
    if (owner) syncing.store(false);
    return time(nullptr) >= MinimumDate;
}
