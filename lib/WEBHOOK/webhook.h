#ifndef WEBHOOK_H
#define WEBHOOK_H

#include <Arduino.h>
#include <freertos/task.h>
#include "config.h"

#define MAX_WEBHOOKS 10
#define WEBHOOK_TIMEOUT_MS 300  // Per request; a missing controller costs this much
#define WEBHOOK_QUEUE_SIZE 10   // Max pending webhook requests
#define WEBHOOK_JSON_MAX 120    // Manual effect payload for /webhook
// After this many failures in a row a controller is skipped for race events
// for WEBHOOK_BACKOFF_MS. Manual Flash / Apply still try it.
#define WEBHOOK_BACKOFF_FAILS 3
#define WEBHOOK_BACKOFF_MS 30000

// One queued request. targets is a bitmask of controller indexes still to
// receive it. The worker sends to one controller at a time.
struct WebhookRequest {
    char endpoint[32];  // Fixed size to avoid String allocation
    uint16_t targets;
    uint32_t generation;  // drop requests queued before the list last changed
    uint8_t event;         // zero for a manual action
};

struct WebhookDevice {
    char ip[16];
    char name[WEBHOOK_NAME_LEN];
    uint8_t events;       // WEBHOOK_EV_* bits
    uint8_t failStreak;
    int16_t lastCode;     // last HTTP code, or <= 0 for a connection failure
    uint32_t lastOkMs;    // 0 = never
    uint32_t lastFailMs;  // 0 = never
};

class WebhookManager {
   public:
    WebhookManager();
    void begin();

    // Controllers - use const char* to avoid String copies
    bool addWebhook(const char* ip, const char* name = nullptr, uint8_t events = WEBHOOK_EV_ALL);
    bool removeWebhook(const char* ip);
    bool setDeviceMeta(const char* ip, const char* name, int16_t events);  // events < 0 = unchanged
    void clearWebhooks();
    uint8_t getWebhookCount() const;
    bool getDevice(uint8_t index, WebhookDevice& out) const;
    int8_t indexOf(const char* ip) const;
    static bool isBackedOff(const WebhookDevice& device, uint32_t now);

    // Race events (queued; sent only to controllers that chose the event,
    // and only while webhooks are enabled)
    void triggerLap();
    void triggerGhostLap();
    void triggerRaceStart();
    void triggerRaceStop();
    void triggerRaceColor(uint32_t colorHex);

    // Manual actions (queued; work while race events are switched off).
    // ip == nullptr or "all" means every controller. Return how many were queued.
    uint8_t triggerFlash(const char* ip = nullptr);
    uint8_t triggerOff(const char* ip = nullptr);
    // JSON effect for a controller's /webhook endpoint (Set all gates / Light)
    uint8_t queueJSON(const char* ip, const char* json);

    // Enable/disable race events
    void setEnabled(bool enabled);
    bool isEnabled() const;

    // True when some network could carry a webhook (router, hotspot client or Ethernet)
    static bool networkReady();

   private:
    WebhookDevice devices[MAX_WEBHOOKS];
    uint8_t webhookCount;
    bool enabled;
    uint32_t generation;
    TaskHandle_t worker = nullptr;

    // Queue for webhook requests
    WebhookRequest requestQueue[WEBHOOK_QUEUE_SIZE];
    uint8_t queueHead;
    uint8_t queueTail;
    uint8_t queueCount;

    // Manual JSON effect: one pending payload, newest wins
    char pendingJson[WEBHOOK_JSON_MAX];
    uint16_t jsonTargets;
    uint32_t jsonGeneration;

    // Selection and enqueue use the same lock as controller list edits.
    int8_t indexOfLocked(const char* ip) const;
    uint16_t targetsForEventLocked(uint8_t event, uint32_t now) const;
    uint16_t targetsForIpLocked(const char* ip) const;
    uint8_t queueRequest(const char* endpoint, uint8_t event, const char* ip = nullptr);
    static void workerEntry(void* context);
    bool sendNext();
    void record(uint8_t index, int code);
    int sendWebhook(const char* ip, const char* endpoint);
    int sendJSON(const char* ip, const char* json);
};

#endif // WEBHOOK_H
