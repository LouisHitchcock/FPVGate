#pragma once

#include <stdlib.h>

#ifdef ESP32
#include <esp_heap_caps.h>
#endif

static inline void *lv_psram_alloc(size_t size) {
#ifdef ESP32
    void *p = heap_caps_malloc(size, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
    if (p) {
        return p;
    }
#endif
    return malloc(size);
}

static inline void *lv_psram_realloc(void *ptr, size_t size) {
    if (size == 0) {
        free(ptr);
        return NULL;
    }
#ifdef ESP32
    void *p = heap_caps_realloc(ptr, size, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
    if (p) {
        return p;
    }
#endif
    return realloc(ptr, size);
}

static inline void lv_psram_free(void *ptr) {
    free(ptr);
}
