// State shared between sim_main.cpp and the host stubs (C++ only).
#pragma once

#include <cstdint>

// Virtual clock in microseconds. millis() returns sim_now_us / 1000.
extern int64_t sim_now_us;

// Scripted CST820 touch state (written by sim_main.cpp, read by CST820_sim.cpp).
extern bool sim_touch_down;
extern int16_t sim_touch_x;
extern int16_t sim_touch_y;
extern uint8_t sim_touch_gesture; // GESTURE enum value from CST820.h

// Backlight PWM calls observed from the UI (analogWrite).
extern int sim_pwm_writes;
extern int sim_last_pwm_value;
