#ifndef WEBHOOK_H
#define WEBHOOK_H

#include <Arduino.h>
#include "config.h"

#define MAX_WEBHOOKS 10
#define WEBHOOK_TIMEOUT_MS 300  // Per request; a missing controller costs this much
#define WEBHOOK_QUEUE_SIZE 10   // Max pending webhook requests
#define WEBHOOK_JSON_MAX 120    // Manual effect payload for /webhook
// After this many failures in a row a controller is skipped for race events
// for WEBHOOK_BACKOFF_MS, so one unplugged gate can't stall the loop on every
// lap. Manual Flash / Apply still try it.
#define WEBHOOK_BACKOFF_FAILS 3
#define WEBHOOK_BACKOFF_MS 30000

// One queued request. targets is a bitmask of controller indexes still to
// receive it; process() sends to one controller per call.
struct WebhookRequest {
    char endpoint[32];  // Fixed size to avoid String allocation
    uint16_t targets;
    uint8_t generation;  // drop requests queued before the list last changed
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

    // Controllers - use const char* to avoid String copies
    bool addWebhook(const char* ip, const char* name = nullptr, uint8_t events = WEBHOOK_EV_ALL);
    bool removeWebhook(const char* ip);
    bool setDeviceMeta(const char* ip, const char* name, int16_t events);  // events < 0 = unchanged
    void clearWebhooks();
    uint8_t getWebhookCount() const;
    const char* getWebhookIP(uint8_t index) const;
    const WebhookDevice* getDevice(uint8_t index) const;
    int8_t indexOf(const char* ip) const;
    bool isBackedOff(uint8_t index, uint32_t now) const;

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

    // Process queued webhooks (call from main loop). Sends at most one request.
    void process();

    // Enable/disable race events
    void setEnabled(bool enabled);
    bool isEnabled() const;

    // True when some network could carry a webhook (router, hotspot client or Ethernet)
    static bool networkReady();

   private:
    WebhookDevice devices[MAX_WEBHOOKS];
    uint8_t webhookCount;
    bool enabled;
    uint8_t generation;

    // Queue for webhook requests
    WebhookRequest requestQueue[WEBHOOK_QUEUE_SIZE];
    uint8_t queueHead;
    uint8_t queueTail;
    uint8_t queueCount;

    // Manual JSON effect: one pending payload, newest wins
    char pendingJson[WEBHOOK_JSON_MAX];
    uint16_t jsonTargets;
    uint8_t jsonGeneration;

    // Rate limiting
    uint32_t lastWebhookMs;

    uint16_t targetsFor(uint8_t eventBit, uint32_t now) const;
    uint16_t targetsFor(const char* ip) const;
    void queueRequest(const char* endpoint, uint16_t targets);
    void record(uint8_t index, int code);
    int sendWebhook(const char* ip, const char* endpoint);
    int sendJSON(const char* ip, const char* json);
};

#endif // WEBHOOK_H
