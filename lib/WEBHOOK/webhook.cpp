#include "webhook.h"
#include "debug.h"
#include <HTTPClient.h>
#include <WiFi.h>
#ifdef FPVGATE_ETH_W5500
#include "ethnet.h"
#endif

// Producers queue on the race and web tasks. Only the worker sends HTTP.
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
      jsonTargets(0), jsonGeneration(0) {
    memset(devices, 0, sizeof(devices));
    memset(requestQueue, 0, sizeof(requestQueue));
    memset(pendingJson, 0, sizeof(pendingJson));
}

void WebhookManager::begin() {
    if (xTaskCreatePinnedToCore(workerEntry, "webhook_send", 5120, this, 1, &worker, 0) != pdPASS) {
        worker = nullptr;
        DEBUG("Webhook worker unavailable\n");
    }
}

void WebhookManager::workerEntry(void* context) {
    auto& manager = *static_cast<WebhookManager*>(context);
    for (;;) {
        ulTaskNotifyTake(pdTRUE, portMAX_DELAY);
        while (manager.sendNext()) vTaskDelay(pdMS_TO_TICKS(50));
    }
}

bool WebhookManager::addWebhook(const char* ip, const char* name, uint8_t events) {
    if (!ip || !*ip || strlen(ip) > 15) return false;
    taskENTER_CRITICAL(&webhookMux);
    if (webhookCount >= MAX_WEBHOOKS || indexOfLocked(ip) >= 0) {
        taskEXIT_CRITICAL(&webhookMux);
        return false;
    }
    WebhookDevice& device = devices[webhookCount++];
    device = {};
    strlcpy(device.ip, ip, sizeof(device.ip));
    strlcpy(device.name, name ? name : "", sizeof(device.name));
    device.events = events & WEBHOOK_EV_ALL;
    taskEXIT_CRITICAL(&webhookMux);
    return true;
}

bool WebhookManager::removeWebhook(const char* ip) {
    taskENTER_CRITICAL(&webhookMux);
    const int8_t index = indexOfLocked(ip);
    if (index >= 0) {
        for (uint8_t i = index; i + 1 < webhookCount; ++i) devices[i] = devices[i + 1];
        devices[--webhookCount] = {};
        ++generation;
    }
    taskEXIT_CRITICAL(&webhookMux);
    return index >= 0;
}

bool WebhookManager::setDeviceMeta(const char* ip, const char* name, int16_t events) {
    taskENTER_CRITICAL(&webhookMux);
    const int8_t index = indexOfLocked(ip);
    if (index >= 0) {
        auto& device = devices[index];
        if (name) strlcpy(device.name, name, sizeof(device.name));
        if (events >= 0) device.events = (uint8_t)(events & WEBHOOK_EV_ALL);
    }
    taskEXIT_CRITICAL(&webhookMux);
    return index >= 0;
}

void WebhookManager::clearWebhooks() {
    taskENTER_CRITICAL(&webhookMux);
    webhookCount = 0;
    memset(devices, 0, sizeof(devices));
    ++generation;
    taskEXIT_CRITICAL(&webhookMux);
}

uint8_t WebhookManager::getWebhookCount() const {
    taskENTER_CRITICAL(&webhookMux);
    const uint8_t count = webhookCount;
    taskEXIT_CRITICAL(&webhookMux);
    return count;
}

bool WebhookManager::getDevice(uint8_t index, WebhookDevice& out) const {
    taskENTER_CRITICAL(&webhookMux);
    const bool found = index < webhookCount;
    if (found) out = devices[index];
    taskEXIT_CRITICAL(&webhookMux);
    return found;
}

int8_t WebhookManager::indexOf(const char* ip) const {
    taskENTER_CRITICAL(&webhookMux);
    const int8_t index = indexOfLocked(ip);
    taskEXIT_CRITICAL(&webhookMux);
    return index;
}

int8_t WebhookManager::indexOfLocked(const char* ip) const {
    if (!ip) return -1;
    for (uint8_t i = 0; i < webhookCount; ++i) {
        if (strcmp(devices[i].ip, ip) == 0) return (int8_t)i;
    }
    return -1;
}

bool WebhookManager::isBackedOff(const WebhookDevice& device, uint32_t now) {
    return device.failStreak >= WEBHOOK_BACKOFF_FAILS &&
           (int32_t)(now - device.lastFailMs) < WEBHOOK_BACKOFF_MS;
}

void WebhookManager::setEnabled(bool en) {
    taskENTER_CRITICAL(&webhookMux);
    enabled = en;
    taskEXIT_CRITICAL(&webhookMux);
}

bool WebhookManager::isEnabled() const {
    taskENTER_CRITICAL(&webhookMux);
    const bool on = enabled;
    taskEXIT_CRITICAL(&webhookMux);
    return on;
}

uint16_t WebhookManager::targetsForEventLocked(uint8_t event, uint32_t now) const {
    if (!enabled) return 0;
    uint16_t mask = 0;
    for (uint8_t i = 0; i < webhookCount; ++i) {
        if ((devices[i].events & event) && !isBackedOff(devices[i], now)) mask |= (1u << i);
    }
    return mask;
}

uint16_t WebhookManager::targetsForIpLocked(const char* ip) const {
    if (!ip || strcmp(ip, "all") == 0) return (uint16_t)((1u << webhookCount) - 1);
    const int8_t index = indexOfLocked(ip);
    return index < 0 ? 0 : (uint16_t)(1u << index);
}

void WebhookManager::triggerLap() {
    queueRequest("/Lap", WEBHOOK_EV_LAP);
}

void WebhookManager::triggerGhostLap() {
    queueRequest("/GhostLap", WEBHOOK_EV_LAP);
}

void WebhookManager::triggerRaceStart() {
    queueRequest("/RaceStart", WEBHOOK_EV_START);
}

void WebhookManager::triggerRaceStop() {
    queueRequest("/RaceStop", WEBHOOK_EV_STOP);
}

void WebhookManager::triggerRaceColor(uint32_t colorHex) {
    char endpoint[32];
    snprintf(endpoint, sizeof(endpoint), "/RaceColor?color=%06X", (unsigned)(colorHex & 0xFFFFFF));
    queueRequest(endpoint, WEBHOOK_EV_LEADER);
}

uint8_t WebhookManager::triggerFlash(const char* ip) {
    return queueRequest("/flash", 0, ip);
}

uint8_t WebhookManager::triggerOff(const char* ip) {
    return queueRequest("/off", 0, ip);
}

uint8_t WebhookManager::queueJSON(const char* ip, const char* json) {
    if (!worker || !json || strlen(json) >= sizeof(pendingJson)) return 0;
    taskENTER_CRITICAL(&webhookMux);
    const uint16_t targets = targetsForIpLocked(ip);
    if (targets) {
        strlcpy(pendingJson, json, sizeof(pendingJson));
        jsonTargets = targets;
        jsonGeneration = generation;
    }
    taskEXIT_CRITICAL(&webhookMux);
    if (targets) xTaskNotifyGive(worker);
    return (uint8_t)__builtin_popcount(targets);
}

uint8_t WebhookManager::queueRequest(const char* endpoint, uint8_t event, const char* ip) {
    if (!worker) return 0;
    const uint32_t now = millis();
    taskENTER_CRITICAL(&webhookMux);
    uint16_t targets = event ? targetsForEventLocked(event, now) : targetsForIpLocked(ip);
    if (queueCount >= WEBHOOK_QUEUE_SIZE) targets = 0;
    if (targets) {
        auto& request = requestQueue[queueTail];
        strlcpy(request.endpoint, endpoint, sizeof(request.endpoint));
        request.targets = targets;
        request.generation = generation;
        request.event = event;
        queueTail = (queueTail + 1) % WEBHOOK_QUEUE_SIZE;
        ++queueCount;
    }
    taskEXIT_CRITICAL(&webhookMux);
    if (targets) xTaskNotifyGive(worker);
    return (uint8_t)__builtin_popcount(targets);
}

void WebhookManager::record(uint8_t index, int code) {
    auto& device = devices[index];
    device.lastCode = (int16_t)code;
    if (code >= 200 && code < 300) {
        device.lastOkMs = millis() | 1;
        device.failStreak = 0;
    } else {
        device.lastFailMs = millis() | 1;
        if (device.failStreak < 255) ++device.failStreak;
    }
}

bool WebhookManager::sendNext() {
    char ip[16];
    char endpoint[32];
    char json[WEBHOOK_JSON_MAX];
    int8_t index = -1;
    bool isJson = false;
    const uint32_t now = millis();

    taskENTER_CRITICAL(&webhookMux);
    const uint32_t selectedGeneration = generation;
    while (queueCount && index < 0) {
        auto& request = requestQueue[queueHead];
        if (request.generation != generation) request.targets = 0;
        if (request.event) request.targets &= targetsForEventLocked(request.event, now);
        if (request.targets) {
            index = (int8_t)__builtin_ctz(request.targets);
            request.targets &= (uint16_t)~(1u << index);
            strlcpy(endpoint, request.endpoint, sizeof(endpoint));
        }
        if (!request.targets) {
            queueHead = (queueHead + 1) % WEBHOOK_QUEUE_SIZE;
            --queueCount;
        }
    }
    if (index < 0 && jsonTargets) {
        if (jsonGeneration != generation) jsonTargets = 0;
        if (jsonTargets) {
            index = (int8_t)__builtin_ctz(jsonTargets);
            jsonTargets &= (uint16_t)~(1u << index);
            strlcpy(json, pendingJson, sizeof(json));
            isJson = true;
        }
    }
    if (index >= 0) strlcpy(ip, devices[index].ip, sizeof(ip));
    taskEXIT_CRITICAL(&webhookMux);

    if (index < 0) return false;
    if (!networkReady()) return true;
    const int code = isJson ? sendJSON(ip, json) : sendWebhook(ip, endpoint);
    taskENTER_CRITICAL(&webhookMux);
    if (selectedGeneration == generation && index < webhookCount) record(index, code);
    taskEXIT_CRITICAL(&webhookMux);
    return true;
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
