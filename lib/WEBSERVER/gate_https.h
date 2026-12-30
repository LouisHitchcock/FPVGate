#pragma once

#include <esp_err.h>

// WiFiClientSecure provides a different header with the SDK bundle's name.
extern "C" esp_err_t esp_crt_bundle_attach(void* config);

// Call once at startup before any TLS session to route mbedTLS buffers to PSRAM when present.
void configureHttpsMemory();

// Call from a network worker. TLS certificate validity needs a wall clock.
bool waitForHttpsClock();
