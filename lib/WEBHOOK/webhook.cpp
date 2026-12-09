#include "webhook.h"
#include "debug.h"
#include <HTTPClient.h>
#include <WiFi.h>
#ifdef FPVGATE_ETH_W5500
#include "ethnet.h"
#endif

static bool webhookNetworkReady() {
    bool ready = (WiFi.status() == WL_CONNECTED) || (WiFi.softAPgetStationNum() > 0);
#ifdef FPVGATE_ETH_W5500
    ready = ready || ethnet_has_ip();
#endif
    return ready;
}

WebhookManager::WebhookManager() : webhookCount(0), enabled(true), queueHead(0), queueTail(0), queueCount(0), lastWebhookMs(0) {
    memset(webhookIPs, 0, sizeof(webhookIPs));
    memset(requestQueue, 0, sizeof(requestQueue));
}

bool WebhookManager::addWebhook(const char* ip) {
    if (!ip || strlen(ip) == 0) {
        DEBUG("Invalid webhook IP\n");
        return false;
    }
    
    // Check if already exists
    for (uint8_t i = 0; i < webhookCount; i++) {
        if (strcmp(webhookIPs[i], ip) == 0) {
            DEBUG("Webhook IP already exists: %s\n", ip);
            return false;
        }
    }
    
    // Check max limit
    if (webhookCount >= MAX_WEBHOOKS) {
        DEBUG("Max webhooks reached (%d)\n", MAX_WEBHOOKS);
        return false;
    }
    
    // Copy IP to fixed buffer
    strncpy(webhookIPs[webhookCount], ip, 15);
    webhookIPs[webhookCount][15] = '\0';  // Ensure null termination
    webhookCount++;
    DEBUG("Webhook added: %s (total: %d)\n", ip, webhookCount);
    return true;
}

bool WebhookManager::removeWebhook(const char* ip) {
    for (uint8_t i = 0; i < webhookCount; i++) {
        if (strcmp(webhookIPs[i], ip) == 0) {
            // Shift remaining IPs down
            for (uint8_t j = i; j < webhookCount - 1; j++) {
                strcpy(webhookIPs[j], webhookIPs[j + 1]);
            }
            webhookCount--;
            memset(webhookIPs[webhookCount], 0, 16);  // Clear last slot
            DEBUG("Webhook removed: %s (remaining: %d)\n", ip, webhookCount);
            return true;
        }
    }
    DEBUG("Webhook not found: %s\n", ip);
    return false;
}

void WebhookManager::clearWebhooks() {
    webhookCount = 0;
    memset(webhookIPs, 0, sizeof(webhookIPs));
    DEBUG("All webhooks cleared\n");
}

uint8_t WebhookManager::getWebhookCount() const {
    return webhookCount;
}

const char* WebhookManager::getWebhookIP(uint8_t index) const {
    if (index < webhookCount) {
        return webhookIPs[index];
    }
    return nullptr;
}

void WebhookManager::setEnabled(bool en) {
    enabled = en;
    DEBUG("Webhooks %s\n", enabled ? "enabled" : "disabled");
}

bool WebhookManager::isEnabled() const {
    return enabled;
}

void WebhookManager::triggerLap() {
    if (!enabled) return;
    queueRequest("/Lap");
}

void WebhookManager::triggerGhostLap() {
    if (!enabled) return;
    queueRequest("/GhostLap");
}

void WebhookManager::triggerRaceStart() {
    if (!enabled) return;
    queueRequest("/RaceStart");
}

void WebhookManager::triggerRaceStop() {
    if (!enabled) return;
    queueRequest("/RaceStop");
}

void WebhookManager::triggerOff() {
    if (!enabled) return;
    queueRequest("/off");
}

void WebhookManager::triggerFlash() {
    if (!enabled) return;
    queueRequest("/flash");
}

void WebhookManager::triggerRaceColor(uint32_t colorHex) {
    if (!enabled) return;
    char endpoint[32];
    snprintf(endpoint, sizeof(endpoint), "/RaceColor?color=%06X", colorHex);
    queueRequest(endpoint);
}

bool WebhookManager::sendDirectJSON(const char* ip, const char* json) {
    if (!webhookNetworkReady()) {
        DEBUG("Direct webhook skipped - no active network\n");
        return false;
    }
    
    HTTPClient http;
    char url[64];
    snprintf(url, sizeof(url), "http://%s/webhook", ip);
    
    http.setTimeout(WEBHOOK_TIMEOUT_MS);
    
    if (!http.begin(url)) {
        DEBUG("Direct webhook failed to begin: %s\n", url);
        return false;
    }
    
    http.addHeader("Content-Type", "application/json");
    int httpCode = http.POST(json);
    http.end();
    
    if (httpCode > 0 && (httpCode == HTTP_CODE_OK || httpCode == HTTP_CODE_ACCEPTED)) {
        DEBUG("Direct webhook OK: %s (code: %d)\n", url, httpCode);
        return true;
    }
    
    DEBUG("Direct webhook failed: %s (code: %d)\n", url, httpCode);
    return false;
}

void WebhookManager::queueRequest(const char* endpoint) {
    if (!webhookNetworkReady()) {
        DEBUG("Webhook skipped (no active network): %s\n", endpoint);
        return;
    }
    
    if (queueCount >= WEBHOOK_QUEUE_SIZE) {
        DEBUG("Webhook queue full, dropping request: %s\n", endpoint);
        return;
    }
    
    strncpy(requestQueue[queueTail].endpoint, endpoint, 31);
    requestQueue[queueTail].endpoint[31] = '\0';
    requestQueue[queueTail].timestamp = millis();
    
    queueTail = (queueTail + 1) % WEBHOOK_QUEUE_SIZE;
    queueCount++;
    
    DEBUG("Webhook queued: %s (queue: %d/%d)\n", endpoint, queueCount, WEBHOOK_QUEUE_SIZE);
}

void WebhookManager::process() {
    if (!enabled || queueCount == 0 || webhookCount == 0) {
        return;
    }
    
    // Rate limit: don't send more than once every 50ms to avoid overwhelming network
    uint32_t now = millis();
    if (now - lastWebhookMs < 50) {
        return;
    }
    
    processNextRequest();
    lastWebhookMs = now;
}

void WebhookManager::processNextRequest() {
    if (queueCount == 0) return;
    
    const char* endpoint = requestQueue[queueHead].endpoint;
    DEBUG("Processing webhook: %s\n", endpoint);
    
    sendToAll(endpoint);
    
    // Remove from queue
    queueHead = (queueHead + 1) % WEBHOOK_QUEUE_SIZE;
    queueCount--;
}

void WebhookManager::sendToAll(const char* endpoint) {
    for (uint8_t i = 0; i < webhookCount; i++) {
        sendWebhook(webhookIPs[i], endpoint);
    }
}

void WebhookManager::sendWebhook(const char* ip, const char* endpoint) {
    // Create HTTPClient on stack (safer than static)
    HTTPClient http;
    
    // Build URL in fixed buffer to avoid String allocation
    char url[64];
    snprintf(url, sizeof(url), "http://%s%s", ip, endpoint);
    
    http.setTimeout(WEBHOOK_TIMEOUT_MS);
    
    if (!webhookNetworkReady()) {
        DEBUG("Webhook skipped - no active network\n");
        return;
    }
    
    if (!http.begin(url)) {
        DEBUG("Webhook failed to begin: %s\n", url);
        return;
    }
    
    int httpCode = http.POST("");  // Empty POST body
    
    if (httpCode > 0) {
        if (httpCode == HTTP_CODE_OK || httpCode == HTTP_CODE_ACCEPTED) {
            DEBUG("Webhook OK: %s (code: %d)\n", url, httpCode);
        } else {
            DEBUG("Webhook code %d: %s\n", httpCode, url);
        }
    } else {
        DEBUG("Webhook failed: %s\n", url);
    }
    
    http.end();
}
