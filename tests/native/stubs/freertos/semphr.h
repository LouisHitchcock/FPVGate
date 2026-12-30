#pragma once
using SemaphoreHandle_t = void*;
#define portMAX_DELAY 0xffffffffu
#define pdTRUE 1
inline SemaphoreHandle_t xSemaphoreCreateMutex() { return (void*)1; }
inline void xSemaphoreTake(SemaphoreHandle_t, unsigned) {}
inline void xSemaphoreGive(SemaphoreHandle_t) {}
inline unsigned recursiveMutexDepth = 0;
inline SemaphoreHandle_t xSemaphoreCreateRecursiveMutex() { return (void*)1; }
inline int xSemaphoreTakeRecursive(SemaphoreHandle_t, unsigned) { ++recursiveMutexDepth; return pdTRUE; }
inline void xSemaphoreGiveRecursive(SemaphoreHandle_t) { --recursiveMutexDepth; }
