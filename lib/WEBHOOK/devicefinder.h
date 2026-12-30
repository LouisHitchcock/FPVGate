#ifndef DEVICEFINDER_H
#define DEVICEFINDER_H

// "Find devices" for the LED controller list: devices connected to the gate's
// hotspot (from the DHCP server) plus devices that advertise themselves over
// mDNS on any network the gate is on. Runs once, on request, in a short-lived
// background task; never while a race is running.

#include <Arduino.h>

#define FINDER_MAX_DEVICES 16

enum FinderSource : uint8_t {
    FINDER_FROM_HOTSPOT = 1,  // joined the gate's own Wi-Fi
    FINDER_FROM_MDNS = 2,     // advertised itself (WLED, FPVGate, other ESP)
};

struct FoundDevice {
    char ip[16];
    char mac[18];      // hotspot clients only
    char name[32];     // mDNS host name, empty if unknown
    char service[10];  // "WLED", "FPVGate" or empty
    uint8_t sources;   // FinderSource bits
    int8_t web;        // 1 = answers on port 80, 0 = doesn't, -1 = not checked
};

enum FinderState : uint8_t { FINDER_IDLE = 0, FINDER_SCANNING = 1, FINDER_DONE = 2 };

namespace DeviceFinder {
// Start a search. Returns false if one is already running or it can't start.
bool start();
FinderState state();
uint32_t finishedAtMs();
// Only valid while state() == FINDER_DONE.
uint8_t count();
const FoundDevice* at(uint8_t index);
}  // namespace DeviceFinder

#endif  // DEVICEFINDER_H
