#pragma once

// Host-testable parts of the multi-pilot goggle OSD: who gets which screen,
// when it is sent, and the bytes that go on the air. No Arduino or ESP-IDF.
//
// A goggle backpack accepts a message only if its source address is the
// pilot's own binding UID. Rather than change the gate's MAC per pilot, which
// would disturb the hotspot and make the gate deaf to the radio switch, each
// screen goes out as one raw ESP-NOW frame carrying that pilot's UID as its
// source.
#include <stdint.h>
#include <stddef.h>
#include <string.h>

namespace ElrsPilotOsd {
constexpr uint8_t SLOTS = 8, TABLE_SIZE = 32;
constexpr size_t NAME_SIZE = 21;      // as the C5 slot names
constexpr size_t HEADER = 39, MAX_BODY = 250, MAX_FRAME = HEADER + MAX_BODY;

inline char lower(char c) { return c >= 'A' && c <= 'Z' ? char(c + ('a' - 'A')) : c; }

inline bool sameName(const char* a, const char* b) {
    while (*a && lower(*a) == lower(*b)) { ++a; ++b; }
    return !*a && !*b;
}

struct Pilot {
    char name[NAME_SIZE];
    uint8_t uid[6];
};

// Binding UIDs by pilot name, so that a pilot keeps their goggles whichever
// slot a heat puts them in. Stored in flash as the header plus count pilots.
struct Table {
    uint8_t version = 1, enabled = 0, direct = 0, count = 0;
    Pilot pilots[TABLE_SIZE] = {};

    static constexpr size_t HEAD = 4;
    size_t bytes() const { return HEAD + count * sizeof(Pilot); }
    bool valid(size_t length) const {
        if (length < HEAD || version != 1 || enabled > 1 || direct > 1 || count > TABLE_SIZE || length != bytes())
            return false;
        for (uint8_t i = 0; i < count; ++i)
            if (!pilots[i].name[0] || pilots[i].name[NAME_SIZE - 1] || (pilots[i].uid[0] & 1)) return false;
        return true;
    }
    const Pilot* find(const char* name) const {
        for (uint8_t i = 0; i < count; ++i) if (sameName(pilots[i].name, name)) return &pilots[i];
        return nullptr;
    }
    const Pilot* owner(const uint8_t* uid) const {
        for (uint8_t i = 0; i < count; ++i) if (!memcmp(pilots[i].uid, uid, 6)) return &pilots[i];
        return nullptr;
    }
    // Adds a pilot or replaces their UID. False when the table is full.
    bool set(const char* name, const uint8_t* uid) {
        Pilot* pilot = const_cast<Pilot*>(find(name));
        if (!pilot) {
            if (count == TABLE_SIZE) return false;
            pilot = &pilots[count++];
        }
        memset(pilot, 0, sizeof(*pilot));
        strncpy(pilot->name, name, NAME_SIZE - 1);
        memcpy(pilot->uid, uid, 6);
        return true;
    }
    bool remove(const char* name) {
        const Pilot* pilot = find(name);
        if (!pilot) return false;
        const size_t index = size_t(pilot - pilots);
        memmove(&pilots[index], &pilots[index + 1], (count - index - 1) * sizeof(Pilot));
        memset(&pilots[--count], 0, sizeof(Pilot));
        return true;
    }
};

// Wraps body in an ESP-NOW vendor action frame from the UID. Broadcast, so
// nothing acknowledges and the radio never retries on its own; or addressed to
// the UID when direct. The driver fills in the sequence number and FCS.
inline size_t actionFrame(uint8_t* out, size_t capacity, const uint8_t* uid, bool direct, uint32_t random,
                          const uint8_t* body, size_t length) {
    if (!length || length > MAX_BODY || capacity < HEADER + length) return 0;
    memset(out, 0, HEADER);
    out[0] = 0xD0;                                    // management, action
    if (direct) { out[2] = 0x3A; out[3] = 0x01; }     // time for the ACK, 314 us
    if (direct) memcpy(out + 4, uid, 6); else memset(out + 4, 0xFF, 6);
    memcpy(out + 10, uid, 6);
    memset(out + 16, 0xFF, 6);
    static const uint8_t espressif[] = {0x18, 0xFE, 0x34};
    out[24] = 127;                                    // vendor specific
    memcpy(out + 25, espressif, 3);
    memcpy(out + 28, &random, 4);
    out[32] = 221;
    out[33] = uint8_t(length + 5);
    memcpy(out + 34, espressif, 3);
    out[37] = 4;                                      // ESP-NOW
    out[38] = 1;                                      // version
    memcpy(out + HEADER, body, length);
    return HEADER + length;
}

// Decides what to send next. A changed screen is sent COPIES times, as nothing
// confirms delivery, then refreshed slowly or not at all. One frame per GAP_MS
// at most, so eight pilots crossing together use about a tenth of the channel.
class Scheduler {
public:
    static constexpr uint8_t COPIES = 3, TEST_COPIES = 6;
    static constexpr uint32_t GAP_MS = 20, COPY_MS = 60, RETRY_MS = 200, TEST_MS = 500;
    enum class Kind : uint8_t { None, Screen, Test, Clear };
    struct Job { Kind kind; uint8_t index; const uint8_t* uid; };

    void reset() { *this = Scheduler(); }

    // Which UID each slot shows on, or nullptr. A UID named twice goes to its
    // first slot. Goggles that no longer have a slot are cleared.
    void bind(const uint8_t* const uids[SLOTS], uint32_t now) {
        uint8_t old[SLOTS][6];
        bool had[SLOTS];
        for (uint8_t i = 0; i < SLOTS; ++i) { had[i] = slots_[i].bound; memcpy(old[i], slots_[i].uid, 6); }
        for (uint8_t i = 0; i < SLOTS; ++i) {
            const uint8_t* uid = uids[i];
            for (uint8_t j = 0; uid && j < i; ++j) if (slots_[j].bound && !memcmp(slots_[j].uid, uid, 6)) uid = nullptr;
            if (uid && had[i] && !memcmp(old[i], uid, 6)) continue;
            slots_[i] = Slot();
            if (!uid) continue;
            slots_[i].bound = true;
            memcpy(slots_[i].uid, uid, 6);
            slots_[i].copies = COPIES;
            slots_[i].at = now;
        }
        for (uint8_t i = 0; i < SLOTS; ++i) if (had[i] && slotOf(old[i]) < 0) clear(old[i], now);
    }

    // The slot's content. A new signature is sent at once. A slot that changed
    // hands sends nothing before this, so nobody sees the last pilot's laps.
    void content(uint8_t slot, uint32_t signature, uint32_t now) {
        Slot& s = slots_[slot];
        if (!s.bound || (s.filled && s.signature == signature)) return;
        s.filled = true;
        s.signature = signature;
        s.copies = COPIES;
        s.at = now;
    }

    void test(const uint8_t* uid, uint32_t now) {
        if (testCopies_ && memcmp(testUid_, uid, 6)) endTest(now);
        memcpy(testUid_, uid, 6);
        testCopies_ = TEST_COPIES + 1;
        testAt_ = now;
    }

    void clear(const uint8_t* uid, uint32_t now) {
        Farewell* target = &farewells_[0];
        for (Farewell& f : farewells_) {
            if (f.copies && !memcmp(f.uid, uid, 6)) { target = &f; break; }
            if (!f.copies) target = &f;
        }
        memcpy(target->uid, uid, 6);
        target->copies = COPIES;
        target->at = now;
    }

    Job next(uint32_t now) {
        const Job none = {Kind::None, 0, nullptr};
        if (now - lastAt_ < GAP_MS) return none;
        // The last copy stays up as long as the others before the test ends.
        if (testCopies_ == 1 && due(now, testAt_)) endTest(now);
        if (testCopies_ && due(now, testAt_)) return {Kind::Test, 0, testUid_};
        for (uint8_t n = 0; n < SLOTS; ++n) {
            const uint8_t i = uint8_t((cursor_ + n) % SLOTS);
            const Slot& s = slots_[i];
            if (s.filled && (s.copies || s.refresh) && due(now, s.at) && !testing(s.uid)) return {Kind::Screen, i, s.uid};
        }
        for (uint8_t i = 0; i < SLOTS; ++i) {
            Farewell& f = farewells_[i];
            if (f.copies && slotOf(f.uid) >= 0) f.copies = 0;  // has a slot again
            if (f.copies && due(now, f.at) && !testing(f.uid)) return {Kind::Clear, i, f.uid};
        }
        return none;
    }

    // refreshMs 0 leaves the screen alone once its copies are out.
    void sent(const Job& job, bool ok, uint32_t now, uint32_t refreshMs) {
        lastAt_ = now;
        if (job.kind == Kind::Screen) {
            Slot& s = slots_[job.index];
            cursor_ = uint8_t((job.index + 1) % SLOTS);
            if (!ok) { s.at = now + RETRY_MS; return; }
            if (s.copies) --s.copies;
            s.refresh = refreshMs != 0;
            s.at = now + (s.copies ? COPY_MS : refreshMs);
        } else if (job.kind == Kind::Test) {
            testAt_ = now + TEST_MS;
            --testCopies_;
        } else if (job.kind == Kind::Clear) {
            Farewell& f = farewells_[job.index];
            --f.copies;
            f.at = now + (ok ? COPY_MS : RETRY_MS);
        }
    }

    int slotOf(const uint8_t* uid) const {
        for (uint8_t i = 0; i < SLOTS; ++i) if (slots_[i].bound && !memcmp(slots_[i].uid, uid, 6)) return i;
        return -1;
    }
    bool bound(uint8_t slot) const { return slots_[slot].bound; }
    // Goggles still to be cleared.
    bool clearing() const {
        for (const Farewell& f : farewells_) if (f.copies && slotOf(f.uid) < 0) return true;
        return false;
    }

private:
    struct Slot { uint8_t uid[6] = {}; bool bound = false, filled = false, refresh = false; uint8_t copies = 0; uint32_t signature = 0, at = 0; };
    struct Farewell { uint8_t uid[6] = {}; uint8_t copies = 0; uint32_t at = 0; };
    Slot slots_[SLOTS];
    Farewell farewells_[SLOTS];
    uint8_t testUid_[6] = {};
    uint8_t testCopies_ = 0, cursor_ = 0;
    uint32_t testAt_ = 0, lastAt_ = 0;

    static bool due(uint32_t now, uint32_t at) { return int32_t(now - at) >= 0; }
    bool testing(const uint8_t* uid) const { return testCopies_ && !memcmp(testUid_, uid, 6); }
    // Put the pilot's own screen back, or a blank one.
    void endTest(uint32_t now) {
        testCopies_ = 0;
        const int slot = slotOf(testUid_);
        if (slot < 0) { clear(testUid_, now); return; }
        slots_[slot].copies = COPIES;
        slots_[slot].at = now;
    }
};
} // namespace ElrsPilotOsd
