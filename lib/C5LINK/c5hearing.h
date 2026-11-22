#pragma once
#include <stdint.h>

// Whether the C5 hears this side. Its status ends with a count of the valid
// command lines it has received (C5MK after 1.3.0). A valid status shows only
// that the C5 -> S3 wire works: after a software restart into an image routed
// to other pads, the C5 keeps sending status on its old TX pad while its RX
// listens elsewhere. If the count stays still while several lines go out over
// a few seconds, the C5 isn't hearing them. Without the field nothing is known
// and the C5 is assumed to hear (older firmware).
class C5Hearing {
public:
    static constexpr uint32_t DEAF_MS = 3000;       // three of the S3's 1 s status queries
    static constexpr uint32_t DEAF_COMMANDS = 3;

    // A status line carrying the C5's count; sent = lines this side has sent.
    void status(uint32_t heard, uint32_t sent, uint32_t nowMs) {
        if (known_ && heard == heard_) return;
        known_ = true;
        heard_ = heard;
        sentAtChange_ = sent;
        changedMs_ = nowMs;
    }
    // A status line without the count: firmware that doesn't report it.
    void forget() { known_ = false; }

    bool known() const { return known_; }
    uint32_t heard() const { return heard_; }
    // Unsigned differences, so both counters may wrap.
    bool deaf(uint32_t sent, uint32_t nowMs) const {
        return known_ && sent - sentAtChange_ >= DEAF_COMMANDS && nowMs - changedMs_ >= DEAF_MS;
    }

private:
    bool known_ = false;
    uint32_t heard_ = 0;
    uint32_t sentAtChange_ = 0;
    uint32_t changedMs_ = 0;
};
