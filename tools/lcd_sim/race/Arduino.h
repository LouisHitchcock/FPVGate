// The simulator's Arduino shim plus what the race controller needs.
#pragma once
#include "sim_arduino.h"
#ifdef __cplusplus
#include <cstdint>
#include "sim_bridge.h"
inline int64_t esp_timer_get_time() { return sim_now_us; }
#include "string.inc"
struct portMUX_TYPE {};
#define portMUX_INITIALIZER_UNLOCKED {}
#define portENTER_CRITICAL(mux) ((void)(mux))
#define portEXIT_CRITICAL(mux) ((void)(mux))
#endif
