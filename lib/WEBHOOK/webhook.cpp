#include "webhook.h"
#include "debug.h"
#include <HTTPClient.h>
#include <WiFi.h>
#ifdef FPVGATE_ETH_W5500
#include "ethnet.h"
#endif

// Web handlers (async_tcp task) queue requests that the main loop sends.
static portMUX_TYPE webhookMux = portMUX_INITIALIZER_UNLOCKED;

bool WebhookManager::networkReady() {
    bool ready = (WiFi.status() == WL_CONNECTED) || (WiFi.softAPgetStationNum() > 0);
#ifdef FPVGATE_ETH_W5500
    ready = ready || ethnet_has_ip();
#endif
    return ready;
}

WebhookManager::WebhookManager()
    : webhookCount(0), enabled(true), generation(0), queueHead(0), queueTail(0), queueCount(0),
      jsonTargets(0), jsonGeneration(0), lastWebhookMs(0) {
    memset(devices, 0, sizeof(devices));
    memset(requestQueue, 0, sizeof(requestQueue));
    memset(pendingJson, 0, sizeof(pendingJson));
}

bool WebhookManager::addWebhook(const char* ip, const char* name, uint8_t events) {
    if (!ip || strlen(ip) == 0 || strlen(ip) > 15) {
        DEBUG("Invalid webhook IP\n");
        return false;
    }
    if (indexOf(ip) >= 0) {
        DEBUG("Webhook IP already exists: %s\n", ip);
        return false;
    }
    if (webhookCount >= MAX_WEBHOOKS) {
        DEBUG("Max webhooks reached (%d)\n", MAX_WEBHOOKS);
        return false;
    }
    taskENTER_CRITICAL(&webhookMux);
    WebhookDevice& d = devices[webhookCount];
    memset(&d, 0, sizeof(d));
    strlcpy(d.ip, ip, sizeof(d.ip));
    strlcpy(d.name, name ? name : "", sizeof(d.name));
    d.events = events & WEBHOOK_EV_ALL;
    webhookCount++;
    taskEXIT_CRITICAL(&webhookMux);
    DEBUG("Webhook added: %s (total: %d)\n", ip, webhookCount);
    return true;
}

bool WebhookManager::removeWebhook(const char* ip) {
    const int8_t i = indexOf(ip);
    if (i < 0) {
        DEBUG("Webhook not found: %s\n", ip);
        return false;
    }
    taskENTER_CRITICAL(&webhookMux);
    for (uint8_t j = i; j + 1 < webhookCount; j++) devices[j] = devices[j + 1];
    webhookCount--;
    memset(&devices[webhookCount], 0, sizeof(WebhookDevice));
    generation++;  // queued targets are indexes; they no longer line up
    taskEXIT_CRITICAL(&webhookMux);
    DEBUG("Webhook removed: %s (remaining: %d)\n", ip, webhookCount);
    return true;
}

bool WebhookManager::setDeviceMeta(const char* ip, const char* name, int16_t events) {
    const int8_t i = indexOf(ip);
    if (i < 0) return false;
    taskENTER_CRITICAL(&webhookMux);
    if (name) strlcpy(devices[i].name, name, sizeof(devices[i].name));
    if (events >= 0) devices[i].events = (uint8_t)(events & WEBHOOK_EV_ALL);
    taskEXIT_CRITICAL(&webhookMux);
    return true;
}

void WebhookManager::clearWebhooks() {
    taskENTER_CRITICAL(&webhookMux);
    webhookCount = 0;
    memset(devices, 0, sizeof(devices));
    generation++;
    taskEXIT_CRITICAL(&webhookMux);
    DEBUG("All webhooks cleared\n");
}

uint8_t WebhookManager::getWebhookCount() const {
    return webhookCount;
}

const char* WebhookManager::getWebhookIP(uint8_t index) const {
    return index < webhookCount ? devices[index].ip : nullptr;
}

const WebhookDevice* WebhookManager::getDevice(uint8_t index) const {
    return index < webhookCount ? &devices[index] : nullptr;
}

int8_t WebhookManager::indexOf(const char* ip) const {
    if (!ip) return -1;
    for (uint8_t i = 0; i < webhookCount; i++) {
        if (strcmp(devices[i].ip, ip) == 0) return (int8_t)i;
    }
    return -1;
}

bool WebhookManager::isBackedOff(uint8_t index, uint32_t now) const {
    if (index >= webhookCount) return false;
    const WebhookDevice& d = devices[index];
    return d.failStreak >= WEBHOOK_BACKOFF_FAILS && now - d.lastFailMs < WEBHOOK_BACKOFF_MS;
}

void WebhookManager::setEnabled(bool en) {
    enabled = en;
    DEBUG("Webhooks %s\n", enabled ? "enabled" : "disabled");
}

bool WebhookManager::isEnabled() const {
    return enabled;
}

uint16_t WebhookManager::targetsFor(uint8_t eventBit, uint32_t now) const {
    uint16_t mask = 0;
    for (uint8_t i = 0; i < webhookCount; i++) {
        if ((devices[i].events & eventBit) && !isBackedOff(i, now)) mask |= (1u << i);
    }
    return mask;
}

uint16_t WebhookManager::targetsFor(const char* ip) const {
    if (!ip || strcmp(ip, "all") == 0) return webhookCount ? (uint16_t)((1u << webhookCount) - 1) : 0;
    const int8_t i = indexOf(ip);
    return i < 0 ? 0 : (uint16_t)(1u << i);
}

void WebhookManager::triggerLap() {
    if (!enabled) return;
    queueRequest("/Lap", targetsFor(WEBHOOK_EV_LAP, millis()));
}

void WebhookManager::triggerGhostLap() {
    if (!enabled) return;
    queueRequest("/GhostLap", targetsFor(WEBHOOK_EV_LAP, millis()));
}

void WebhookManager::triggerRaceStart() {
    if (!enabled) return;
    queueRequest("/RaceStart", targetsFor(WEBHOOK_EV_START, millis()));
}

void WebhookManager::triggerRaceStop() {
    if (!enabled) return;
    queueRequest("/RaceStop", targetsFor(WEBHOOK_EV_STOP, millis()));
}

void WebhookManager::triggerRaceColor(uint32_t colorHex) {
    if (!enabled) return;
    char endpoint[32];
    snprintf(endpoint, sizeof(endpoint), "/RaceColor?color=%06X", (unsigned)(colorHex & 0xFFFFFF));
    queueRequest(endpoint, targetsFor(WEBHOOK_EV_LEADER, millis()));
}

uint8_t WebhookManager::triggerFlash(const char* ip) {
    const uint16_t t = targetsFor(ip);
    queueRequest("/flash", t);
    return (uint8_t)__builtin_popcount(t);
}

uint8_t WebhookManager::triggerOff(const char* ip) {
    const uint16_t t = targetsFor(ip);
    queueRequest("/off", t);
    return (uint8_t)__builtin_popcount(t);
}

uint8_t WebhookManager::queueJSON(const char* ip, const char* json) {
    const uint16_t t = targetsFor(ip);
    if (!t || !json || strlen(json) >= sizeof(pendingJson)) return 0;
    taskENTER_CRITICAL(&webhookMux);
    strlcpy(pendingJson, json, sizeof(pendingJson));
    jsonTargets = t;
    jsonGeneration = generation;
    taskEXIT_CRITICAL(&webhookMux);
    return (uint8_t)__builtin_popcount(t);
}

void WebhookManager::queueRequest(const char* endpoint, uint16_t targets) {
    if (!targets) return;
    // Don't queue webhooks while no network could carry them
    if (!networkReady()) {
        DEBUG("Webhook skipped (no active network): %s\n", endpoint);
        return;
    }
    taskENTER_CRITICAL(&webhookMux);
    if (queueCount >= WEBHOOK_QUEUE_SIZE) {
        taskEXIT_CRITICAL(&webhookMux);
        DEBUG("Webhook queue full, dropping request: %s\n", endpoint);
        return;
    }
    WebhookRequest& r = requestQueue[queueTail];
    strlcpy(r.endpoint, endpoint, sizeof(r.endpoint));
    r.targets = targets;
    r.generation = generation;
    queueTail = (queueTail + 1) % WEBHOOK_QUEUE_SIZE;
    queueCount++;
    taskEXIT_CRITICAL(&webhookMux);
    DEBUG("Webhook queued: %s (queue: %d/%d)\n", endpoint, queueCount, WEBHOOK_QUEUE_SIZE);
}

void WebhookManager::record(uint8_t index, int code) {
    if (index >= webhookCount) return;
    WebhookDevice& d = devices[index];
    d.lastCode = (int16_t)code;
    if (code > 0) {
        d.lastOkMs = millis() | 1;  // 0 means "never"
        d.failStreak = 0;
    } else {
        d.lastFailMs = millis() | 1;
        if (d.failStreak < 255) d.failStreak++;
    }
}

void WebhookManager::process() {
    if (webhookCount == 0 || (queueCount == 0 && jsonTargets == 0)) return;

    // Rate limit: don't send more than once every 50ms to avoid overwhelming network
    const uint32_t now = millis();
    if (now - lastWebhookMs < 50) return;

    char ip[16];
    char endpoint[32];
    char json[WEBHOOK_JSON_MAX];
    int8_t index = -1;
    bool isJson = false;

    // Pick one controller to send to, copying what we need under the lock.
    taskENTER_CRITICAL(&webhookMux);
    while (queueCount && index < 0) {
        WebhookRequest& r = requestQueue[queueHead];
        if (r.generation != generation) r.targets = 0;
        r.targets &= (uint16_t)((1u << webhookCount) - 1);
        if (r.targets) {
            index = (int8_t)__builtin_ctz(r.targets);
            r.targets &= (uint16_t)~(1u << index);
            strlcpy(endpoint, r.endpoint, sizeof(endpoint));
        }
        if (!r.targets) {
            queueHead = (queueHead + 1) % WEBHOOK_QUEUE_SIZE;
            queueCount--;
        }
    }
    if (index < 0 && jsonTargets) {
        if (jsonGeneration != generation) jsonTargets = 0;
        jsonTargets &= (uint16_t)((1u << webhookCount) - 1);
        if (jsonTargets) {
            index = (int8_t)__builtin_ctz(jsonTargets);
            jsonTargets &= (uint16_t)~(1u << index);
            strlcpy(json, pendingJson, sizeof(json));
            isJson = true;
        }
    }
    if (index >= 0) strlcpy(ip, devices[index].ip, sizeof(ip));
    taskEXIT_CRITICAL(&webhookMux);

    if (index < 0) return;
    lastWebhookMs = now;
    const int code = isJson ? sendJSON(ip, json) : sendWebhook(ip, endpoint);
    taskENTER_CRITICAL(&webhookMux);
    if (index < webhookCount && strcmp(devices[index].ip, ip) == 0) record(index, code);
    taskEXIT_CRITICAL(&webhookMux);
}

int WebhookManager::sendWebhook(const char* ip, const char* endpoint) {
    if (!networkReady()) {
        DEBUG("Webhook skipped - no active network\n");
        return -1;
    }
    HTTPClient http;
    char url[64];
    snprintf(url, sizeof(url), "http://%s%s", ip, endpoint);
    http.setTimeout(WEBHOOK_TIMEOUT_MS);
    http.setConnectTimeout(WEBHOOK_TIMEOUT_MS);
    if (!http.begin(url)) {
        DEBUG("Webhook failed to begin: %s\n", url);
        return -1;
    }
    const int httpCode = http.POST("");  // Empty POST body
    if (httpCode > 0) {
        DEBUG("Webhook %s: %s (code: %d)\n",
              (httpCode == HTTP_CODE_OK || httpCode == HTTP_CODE_ACCEPTED) ? "OK" : "answered", url, httpCode);
    } else {
        DEBUG("Webhook failed: %s\n", url);
    }
    http.end();
    return httpCode;
}

int WebhookManager::sendJSON(const char* ip, const char* json) {
    if (!networkReady()) {
        DEBUG("Direct webhook skipped - no active network\n");
        return -1;
    }
    HTTPClient http;
    char url[64];
    snprintf(url, sizeof(url), "http://%s/webhook", ip);
    http.setTimeout(WEBHOOK_TIMEOUT_MS);
    http.setConnectTimeout(WEBHOOK_TIMEOUT_MS);
    if (!http.begin(url)) {
        DEBUG("Direct webhook failed to begin: %s\n", url);
        return -1;
    }
    http.addHeader("Content-Type", "application/json");
    const int httpCode = http.POST(json);
    http.end();
    DEBUG("Direct webhook %s: %s (code: %d)\n", httpCode > 0 ? "answered" : "failed", url, httpCode);
    return httpCode;
}
