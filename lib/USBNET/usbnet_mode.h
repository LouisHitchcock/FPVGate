#pragma once
#include <stdbool.h>
#include <stdint.h>

// The gate starts as an NCM adapter (macOS, Linux, Windows 11). If the host
// has no driver for that, it reconnects as RNDIS (Windows 10 and older).
bool usbnet_is_rndis(void);
// Adds the network function's descriptor. Called once by the Arduino core.
uint16_t usbnet_mode_descriptor(uint8_t *dst, uint8_t *itf);
void usbnet_mode_start(void);
// Times the gate has changed mode since boot.
uint32_t usbnet_mode_switches(void);
