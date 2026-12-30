// Host Arduino shim for the FPVGate LCD simulator.
//
// This header is included from LVGL C sources (via LV_TICK_CUSTOM_INCLUDE),
// so the C-visible part must stay C-compatible. C++-only helpers live behind
// #ifdef __cplusplus.
#pragma once

#ifndef LCDSIM_ARDUINO_H
#define LCDSIM_ARDUINO_H

#include <stddef.h>
#include <stdint.h>

#include "esp_heap_caps.h"

#ifdef __cplusplus
extern "C" {
#endif

// Virtual clock backed by sim_now_us (advanced by the script pump).
uint32_t millis(void);
uint32_t micros(void);
void delay(uint32_t ms);

#ifdef __cplusplus
}
#endif

#ifdef __cplusplus

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>

// On the ESP32, Arduino.h pulls in the FreeRTOS task API (uiTask() uses
// vTaskDelay/vTaskDelete without including freertos/task.h itself).
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "freertos/task.h"

#define HIGH 1
#define LOW 0

#define INPUT 0x01
#define OUTPUT 0x03
#define INPUT_PULLUP 0x05

#ifndef FSPI
#define FSPI 1
#endif
#ifndef VSPI
#define VSPI 2
#endif
#ifndef PROGMEM
#define PROGMEM
#endif
#ifndef IRAM_ATTR
#define IRAM_ATTR
#endif

void pinMode(uint8_t pin, uint8_t mode);
void digitalWrite(uint8_t pin, uint8_t val);
int digitalRead(uint8_t pin);
void analogWrite(uint8_t pin, int val);

// Arduino-style helpers used by fpv_lcd_ui.cpp
inline long map(long x, long in_min, long in_max, long out_min, long out_max) {
    if (in_max == in_min) return out_min;
    return (x - in_min) * (out_max - out_min) / (in_max - in_min) + out_min;
}
long random(long max);
long random(long min, long max);
void randomSeed(unsigned long seed);

class SimSerial {
public:
    void begin(unsigned long baud = 115200) { (void)baud; }
    size_t print(const char *s);
    size_t print(char c);
    size_t print(int v);
    size_t println();
    size_t println(const char *s);
    size_t println(char c);
    size_t println(int v);
    int printf(const char *fmt, ...) __attribute__((format(printf, 2, 3)));
};

extern SimSerial Serial;

class EspClass {
public:
    uint32_t getFreeHeap();
    uint32_t getHeapSize();
    uint32_t getMinFreeHeap();
};

extern EspClass ESP;

#endif /* __cplusplus */

#endif /* LCDSIM_ARDUINO_H */
