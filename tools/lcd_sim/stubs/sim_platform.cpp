// Host implementations for the Arduino / FreeRTOS / heap / Serial shims.
#include "Arduino.h"
#include "Wire.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "freertos/task.h"
#include "sim_bridge.h"

#include <cstdarg>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>

// --- shared state -----------------------------------------------------------

int64_t sim_now_us = 0;

bool sim_touch_down = false;
int16_t sim_touch_x = 0;
int16_t sim_touch_y = 0;
uint8_t sim_touch_gesture = 0;

int sim_pwm_writes = 0;
int sim_last_pwm_value = -1;

// --- virtual clock ----------------------------------------------------------

extern "C" {

uint32_t millis(void) { return (uint32_t)(sim_now_us / 1000); }
uint32_t micros(void) { return (uint32_t)sim_now_us; }

// Blocking delay: advance the virtual clock (no LVGL pumping, like a busy wait
// on the real board). Only begin()/deep-sleep paths call this.
void delay(uint32_t ms) { sim_now_us += (int64_t)ms * 1000; }

void *heap_caps_malloc(size_t size, uint32_t caps) {
    (void)caps;
    return malloc(size);
}
void *heap_caps_calloc(size_t n, size_t size, uint32_t caps) {
    (void)caps;
    return calloc(n, size);
}
void *heap_caps_realloc(void *ptr, size_t size, uint32_t caps) {
    (void)caps;
    return realloc(ptr, size);
}
void heap_caps_free(void *ptr) { free(ptr); }

} // extern "C"

// --- GPIO / PWM -------------------------------------------------------------

void pinMode(uint8_t pin, uint8_t mode) {
    (void)pin;
    (void)mode;
}

void digitalWrite(uint8_t pin, uint8_t val) {
    (void)pin;
    (void)val;
}

int digitalRead(uint8_t pin) {
    (void)pin;
    return 0;
}

void analogWrite(uint8_t pin, int val) {
    (void)pin;
    sim_pwm_writes++;
    sim_last_pwm_value = val;
}

// --- random / map -----------------------------------------------------------

static uint32_t g_rng_state = 0x5EED1234u;

void randomSeed(unsigned long seed) { g_rng_state = (uint32_t)seed; }

static uint32_t nextRandom() {
    g_rng_state = g_rng_state * 1664525u + 1013904223u;
    return g_rng_state;
}

long random(long max) {
    if (max <= 0) return 0;
    return (long)(nextRandom() % (uint32_t)max);
}

long random(long min, long max) {
    if (max <= min) return min;
    return min + (long)(nextRandom() % (uint32_t)(max - min));
}

// --- Serial -----------------------------------------------------------------

static bool fwLogEnabled() {
    static int cached = -1;
    if (cached < 0) {
        const char *env = getenv("LCDSIM_FW_LOG");
        cached = (env && (env[0] == '0' || env[0] == 'n' || env[0] == 'N')) ? 0 : 1;
    }
    return cached == 1;
}

static bool g_fw_at_line_start = true;

static void fwWrite(const char *s, size_t n) {
    if (!fwLogEnabled()) return;
    for (size_t i = 0; i < n; ++i) {
        if (g_fw_at_line_start) {
            fputs("fw| ", stderr);
            g_fw_at_line_start = false;
        }
        fputc((unsigned char)s[i], stderr);
        if (s[i] == '\n') g_fw_at_line_start = true;
    }
}

size_t SimSerial::print(const char *s) {
    if (!s) return 0;
    size_t n = strlen(s);
    fwWrite(s, n);
    return n;
}

size_t SimSerial::print(char c) {
    fwWrite(&c, 1);
    return 1;
}

size_t SimSerial::print(int v) {
    char buf[32];
    int n = snprintf(buf, sizeof(buf), "%d", v);
    if (n > 0) fwWrite(buf, (size_t)n);
    return (size_t)(n > 0 ? n : 0);
}

size_t SimSerial::println() {
    fwWrite("\n", 1);
    return 1;
}

size_t SimSerial::println(const char *s) {
    size_t n = print(s);
    fwWrite("\n", 1);
    return n + 1;
}

size_t SimSerial::println(char c) {
    print(c);
    fwWrite("\n", 1);
    return 2;
}

size_t SimSerial::println(int v) {
    size_t n = print(v);
    fwWrite("\n", 1);
    return n + 1;
}

int SimSerial::printf(const char *fmt, ...) {
    va_list ap;
    va_start(ap, fmt);
    va_list ap2;
    va_copy(ap2, ap);
    int n = vsnprintf(nullptr, 0, fmt, ap);
    va_end(ap);
    if (n > 0) {
        std::string buf((size_t)n + 1, '\0');
        vsnprintf(&buf[0], buf.size(), fmt, ap2);
        fwWrite(buf.c_str(), (size_t)n);
    }
    va_end(ap2);
    return n;
}

SimSerial Serial;

// --- ESP --------------------------------------------------------------------

uint32_t EspClass::getFreeHeap() { return 280u * 1024u; }
uint32_t EspClass::getHeapSize() { return 320u * 1024u; }
uint32_t EspClass::getMinFreeHeap() { return 240u * 1024u; }

EspClass ESP;

// --- FreeRTOS ---------------------------------------------------------------

static int g_sim_semaphore_dummy = 0;
static int g_sim_binary_dummy = 0;

SemaphoreHandle_t xSemaphoreCreateMutex(void) { return &g_sim_semaphore_dummy; }
SemaphoreHandle_t xSemaphoreCreateBinary(void) { return &g_sim_binary_dummy; }
BaseType_t xSemaphoreTake(SemaphoreHandle_t sem, TickType_t ticks) {
    (void)sem;
    (void)ticks;
    return pdTRUE;
}
BaseType_t xSemaphoreGive(SemaphoreHandle_t sem) {
    (void)sem;
    return pdTRUE;
}

// The simulator deliberately never launches FpvLcdUI::uiTask(); the UI pump
// runs on the script thread instead. Record the request but do nothing.
BaseType_t xTaskCreatePinnedToCore(TaskFunction_t fn, const char *name,
                                   uint32_t stackDepth, void *param,
                                   UBaseType_t priority,
                                   TaskHandle_t *created, BaseType_t coreId) {
    (void)fn; (void)name; (void)stackDepth; (void)param;
    (void)priority; (void)coreId;
    if (created) *created = nullptr;
    return pdPASS;
}
void vTaskDelay(TickType_t ticks) { (void)ticks; }
void vTaskDelete(TaskHandle_t task) { (void)task; }
void vTaskSuspend(TaskHandle_t task) { (void)task; }
void vTaskResume(TaskHandle_t task) { (void)task; }

// --- Wire -------------------------------------------------------------------

TwoWire Wire;
