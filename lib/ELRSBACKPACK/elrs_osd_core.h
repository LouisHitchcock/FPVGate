#pragma once

// Independent, host-testable race accounting and MSPv2 wire encoder.
// Feature proposed by renanbsantos in LouisHitchcock/FPVGate#21, adapted into
// the shared ELRS backpack link.
#include <stdint.h>
#include <stddef.h>
#include <stdio.h>
#include <string.h>

namespace ElrsOsdCore {
struct Stats {
    uint32_t crossings = 0;
    uint32_t last = 0;
    uint32_t recent[3] = {};
    uint64_t best3 = 0;

    void add(uint32_t ms) {
        last = ms;
        // Crossing zero is Gate 1, never part of a three-lap result.
        if (crossings) {
            recent[(crossings - 1) % 3] = ms;
            if (crossings >= 3) {
                const uint64_t sum = uint64_t(recent[0]) + recent[1] + recent[2];
                if (!best3 || sum < best3) best3 = sum;
            }
        }
        ++crossings;
    }
    uint32_t laps() const { return crossings ? crossings - 1 : 0; }
};

inline uint8_t crc(uint8_t value, uint8_t byte) {
    value ^= byte;
    for (unsigned i = 0; i < 8; ++i)
        value = value & 0x80 ? uint8_t((value << 1) ^ 0xD5) : uint8_t(value << 1);
    return value;
}

inline size_t packet(uint8_t* out, size_t capacity, const uint8_t* payload, size_t length) {
    if (length > 54 || capacity < length + 9 || (!payload && length)) return 0;
    const uint8_t header[] = {'$', 'X', '<', 0, 0xB6, 0, uint8_t(length), 0};
    memcpy(out, header, sizeof(header));
    if (length) memcpy(out + 8, payload, length);
    uint8_t checksum = 0;
    for (size_t i = 3; i < length + 8; ++i) checksum = crc(checksum, out[i]);
    out[length + 8] = checksum;
    return length + 9;
}

inline size_t text(uint8_t* out, uint8_t row, uint8_t col, const char* value) {
    if (row >= 18 || col >= 50) return 0;
    out[0] = 3; out[1] = row; out[2] = col; out[3] = 0;
    size_t n = 0;
    while (value[n] && n < size_t(50 - col)) {
        const char c = value[n];
        out[4 + n++] = c >= 'a' && c <= 'z' ? c - ('a' - 'A') : c;
    }
    return 4 + n;
}

// Both layouts reserve space for idle status plus retained race results.
inline bool position(unsigned row, unsigned col, unsigned layout) {
    return layout <= 1 && row <= (layout ? 11u : 13u) && col <= (layout ? 36u : 18u);
}

// What one pilot's goggles should show.
struct View {
    bool running = false, online = false, pilotOk = false;
    uint16_t rssi = 0, enter = 0;
    Stats stats;
};
// rssi: include the live RSSI line, which needs regular refreshing.
struct Layout { bool column = false, idle = true, clearOnStop = false, rssi = true; };

struct Screen {
    static constexpr uint8_t MAX_LINES = 6;
    uint8_t count = 0;
    struct Line { uint8_t offset; char text[40]; } lines[MAX_LINES];

    void add(uint8_t offset, const char* value) {
        if (count == MAX_LINES) return;
        lines[count].offset = offset;
        snprintf(lines[count++].text, sizeof(lines[0].text), "%s", value);
    }
};

inline void seconds(uint64_t ms, char* out, size_t size) {
    snprintf(out, size, "%llu.%02u", (unsigned long long)(ms / 1000), unsigned(ms % 1000 / 10));
}

inline Screen compose(const View& view, const Layout& layout) {
    Screen screen;
    uint8_t offset = 0;
    char text[40], last[24] = "--", best[24] = "--";
    if (!view.running && layout.idle) {
        screen.add(0, !view.online ? "FPVGATE NO RX" : !view.pilotOk ? "NO RACE PILOT" : "FPVGATE READY");
        if (layout.rssi) {
            snprintf(text, sizeof(text), "RSSI %u/%u%s", view.rssi, view.enter,
                     view.enter && view.rssi >= view.enter ? " *" : "");
            screen.add(1, view.online && view.pilotOk ? text : "--");
        }
        offset = layout.column ? 3 : 2;
    }
    const Stats& stats = view.stats;
    if (view.running && !view.pilotOk) {
        screen.add(offset, "NO RACE PILOT");
    } else if (view.running || (stats.crossings && !layout.clearOnStop)) {
        if (stats.crossings) seconds(stats.last, last, sizeof(last));
        if (stats.best3) seconds(stats.best3, best, sizeof(best));
        if (layout.column) {
            screen.add(offset, stats.crossings == 1 ? "GATE 1" : "LAST LAP");
            screen.add(offset + 1, last);
            screen.add(offset + 2, "BEST 3");
            screen.add(offset + 3, best);
        } else {
            if (stats.crossings == 1) snprintf(text, sizeof(text), "GATE 1  %s", last);
            else snprintf(text, sizeof(text), "LAP %lu  %s", (unsigned long)stats.laps(), last);
            screen.add(offset, text);
            snprintf(text, sizeof(text), "BEST 3  %s", best);
            screen.add(offset + 1, text);
        }
    }
    return screen;
}

// The whole screen as one run of messages: clear, each line, display. Goggle
// backpacks read every message in a frame, so a screen arrives complete or
// not at all. Returns 0 if it does not fit.
inline size_t bundle(uint8_t* out, size_t capacity, const Screen& screen, uint8_t row, uint8_t col) {
    const uint8_t clear = 2, display = 4;
    size_t used = packet(out, capacity, &clear, 1);
    if (!used) return 0;
    for (uint8_t i = 0; i < screen.count; ++i) {
        uint8_t payload[54];
        const size_t length = text(payload, row + screen.lines[i].offset, col, screen.lines[i].text);
        if (!length) continue;
        const size_t n = packet(out + used, capacity - used, payload, length);
        if (!n) return 0;
        used += n;
    }
    const size_t n = packet(out + used, capacity - used, &display, 1);
    return n ? used + n : 0;
}

// When to restart ESP-NOW after the link was stopped because a send was
// never confirmed. Never during a race (the restart changes the link the
// radio switch also uses). Waits 5 s after the first fault, doubling to a
// 60 s cap while faults repeat; ten fault-free minutes reset the backoff.
struct LinkRecovery {
    bool stopped = false;      // stopped by a fault, not yet restarted
    bool everFaulted = false;
    uint32_t stoppedAt = 0, retryAt = 0, lastFault = 0;
    uint32_t streak = 0, restarts = 0;

    void fault(uint32_t now) {
        if (everFaulted && now - lastFault > 600000u) streak = 0;
        everFaulted = true;
        lastFault = stoppedAt = now;
        stopped = true;
        const uint32_t shift = streak < 4 ? streak : 4;
        const uint32_t wait = 5000u << shift;
        retryAt = now + (wait < 60000u ? wait : 60000u);
        ++streak;
    }
    // True once the wait is over; the caller also checks for a race.
    bool due(uint32_t now) const { return stopped && int32_t(now - retryAt) >= 0; }
    void restarted(bool ok, uint32_t now) {
        if (ok) { stopped = false; ++restarts; }
        else retryAt = now + 60000u;
    }
    // A Wi-Fi restart brought the link back by itself.
    void cleared() { stopped = false; }
};
} // namespace ElrsOsdCore
