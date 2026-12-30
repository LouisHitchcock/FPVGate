// Host stub for lib/BUZZER/buzzer.h.
// Keep the enum names/order in sync with the real header: the UI passes
// BuzzerCue values through a uint8_t pending slot.
#pragma once

#include <stdint.h>

enum BuzzerCue : uint8_t {
    BUZZER_CUE_NONE = 0,
    BUZZER_CUE_LOW_BATTERY,    // two short chirps
    BUZZER_CUE_RACE_START,     // rising triplet (~race go)
    BUZZER_CUE_RACE_STOP,      // descending
    BUZZER_CUE_LAP,            // single short tick
    BUZZER_CUE_COUNTDOWN_TICK, // higher ping per number
    BUZZER_CUE_COUNTDOWN_GO,   // brighter double for "GO!"
    BUZZER_CUE_CALIB_START,
    BUZZER_CUE_CALIB_STOP,
    BUZZER_CUE_WEB_CHIRP,      // web UI ack
};
