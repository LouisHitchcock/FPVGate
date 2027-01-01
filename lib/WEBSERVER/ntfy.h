#pragma once

#include <Arduino.h>
#include <atomic>

class NtfyNotifier {
public:
    static constexpr size_t TopicBytes = 65;
    enum class State { Disabled, Waiting, Pending, Sent, Failed };
    struct Status {
        char topic[TopicBytes]{};
        State state = State::Disabled;
        int code = 0;
    };

    void begin();
    void update(uint32_t now, bool canSend);
    static bool validTopic(const char* topic, size_t size);
    bool setTopic(const char* topic);
    Status status();

private:
    static void run(void* context);
    static int publish(const char* topic, IPAddress ip);

    portMUX_TYPE lock_ = portMUX_INITIALIZER_UNLOCKED;
    std::atomic<bool> disconnected_{false};
    Status status_;
    uint32_t session_ = 0, ip_ = 0, nextAttempt_ = 0;
    uint32_t lastCheck_ = 0;
    unsigned attempts_ = 0;
    bool sending_ = false;
};
