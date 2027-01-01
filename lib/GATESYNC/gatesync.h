#ifndef GATESYNC_H
#define GATESYNC_H

#include <Arduino.h>
#include <freertos/task.h>
#include "config.h"

// Messages between linked gates (RX5808 receivers): the master's start, stop
// and clear to its synced timers, and a synced timer's laps to its master.
// Callers are the main loop, which also samples RSSI, and the web server, so
// nothing here may wait on the network: they queue, and one task sends.
class GateSync {
   public:
    enum class Command : uint8_t { Start, Stop, Clear, Lap };
    static constexpr uint8_t QUEUE_SIZE = 20;       // five timers, four commands each
    static constexpr uint32_t LAP_MAX_AGE_MS = 10000;  // announced later, it would only confuse

    void begin(Config* config, const char* hostname);
    // Master only; does nothing in the other modes. Timers that answered last
    // time come first, so a missing one does not hold up the rest.
    void command(Command command);
    // Synced timer only.
    void lap(uint32_t lapTimeMs);

   private:
    struct Job {
        char host[32];
        Command command;
        uint32_t lapMs, queuedAt;
    };
    Config* config_ = nullptr;
    const char* hostname_ = "";
    TaskHandle_t worker_ = nullptr;
    Job jobs_[QUEUE_SIZE] = {};
    uint8_t count_ = 0;
    bool creating_ = false;    // one caller starts the task
    char failed_[5][32] = {};  // hosts whose last message did not get through
    uint8_t failedNext_ = 0;

    bool hasFailedLocked(const char* host) const;
    void recordLocked(const char* host, bool ok);
    bool pushLocked(const char* host, Command command, uint32_t lapMs);
    void wake();
    static void workerEntry(void* context);
    bool sendNext();
    int post(const Job& job);
};

#endif  // GATESYNC_H
