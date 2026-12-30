// Minimal FreeRTOS shim for the host LCD simulator.
// Everything is single-threaded: tasks are not created and mutexes are no-ops.
#pragma once

#include <stddef.h>
#include <stdint.h>

typedef uint32_t TickType_t;
typedef int32_t BaseType_t;
typedef uint32_t UBaseType_t;
typedef void *TaskHandle_t;
typedef void *SemaphoreHandle_t;
typedef void *QueueHandle_t;
typedef void (*TaskFunction_t)(void *);

#ifndef pdTRUE
#define pdTRUE ((BaseType_t)1)
#endif
#ifndef pdFALSE
#define pdFALSE ((BaseType_t)0)
#endif
#ifndef pdPASS
#define pdPASS (pdTRUE)
#endif
#ifndef pdFAIL
#define pdFAIL (pdFALSE)
#endif

#ifndef portMAX_DELAY
#define portMAX_DELAY ((TickType_t)0xffffffffUL)
#endif
#ifndef pdMS_TO_TICKS
#define pdMS_TO_TICKS(x) ((TickType_t)(x))
#endif
