#include "ntfy.h"
#include "gate_https.h"
#include "debug.h"
#include <ArduinoJson.h>
#include <Preferences.h>
#include <WiFi.h>
#include <esp_http_client.h>

namespace {
constexpr char SettingsNamespace[] = "fpvgate-ntfy";
constexpr char TopicKey[] = "topic";
constexpr unsigned MaxAttempts = 3;
constexpr uint32_t RetryDelayMs = 30000;
}

bool NtfyNotifier::validTopic(const char* topic, size_t size) {
    if (!topic || size >= TopicBytes) return false;
    for (size_t i = 0; i < size; ++i) {
        const char c = topic[i];
        if (!((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') ||
              (c >= '0' && c <= '9') || c == '_' || c == '-')) return false;
    }
    return true;
}

void NtfyNotifier::begin() {
    configureHttpsMemory();
    Preferences prefs;
    if (prefs.begin(SettingsNamespace, true)) {
        const String stored = prefs.getString(TopicKey);
        if (validTopic(stored.c_str(), stored.length()) && stored.length()) {
            strlcpy(status_.topic, stored.c_str(), sizeof status_.topic);
            status_.state = State::Waiting;
        }
        prefs.end();
    }
    WiFi.onEvent([this](WiFiEvent_t event, WiFiEventInfo_t) {
        if (event == ARDUINO_EVENT_WIFI_STA_DISCONNECTED) disconnected_.store(true);
    });
}

NtfyNotifier::Status NtfyNotifier::status() {
    taskENTER_CRITICAL(&lock_);
    const Status result = status_;
    taskEXIT_CRITICAL(&lock_);
    return result;
}

bool NtfyNotifier::setTopic(const char* topic) {
    if (!topic || !validTopic(topic, strlen(topic))) return false;
    if (strcmp(status().topic, topic) == 0) return true;
    Preferences prefs;
    if (!prefs.begin(SettingsNamespace, false)) return false;
    const bool saved = *topic ? prefs.putString(TopicKey, topic) == strlen(topic) :
                                !prefs.isKey(TopicKey) || prefs.remove(TopicKey);
    prefs.end();
    if (!saved) return false;

    taskENTER_CRITICAL(&lock_);
    strlcpy(status_.topic, topic, sizeof status_.topic);
    status_.state = *topic ? State::Waiting : State::Disabled;
    status_.code = 0;
    ++session_;
    attempts_ = 0;
    nextAttempt_ = millis();
    taskEXIT_CRITICAL(&lock_);
    return true;
}

void NtfyNotifier::update(uint32_t now, bool canSend) {
    if (now - lastCheck_ < 500) return;
    lastCheck_ = now;
    const uint32_t newIp = WiFi.status() == WL_CONNECTED ? uint32_t(WiFi.localIP()) : 0;
    const bool reconnect = disconnected_.exchange(false);
    taskENTER_CRITICAL(&lock_);
    if (newIp != ip_ || reconnect) {
        ip_ = newIp;
        ++session_;
        attempts_ = 0;
        nextAttempt_ = now;
        status_.code = 0;
        status_.state = status_.topic[0] ? State::Waiting : State::Disabled;
    }
    const bool ready = canSend && ip_ && status_.topic[0] && !sending_ &&
                       status_.state != State::Sent && attempts_ < MaxAttempts &&
                       int32_t(now - nextAttempt_) >= 0;
    const uint32_t session = session_;
    if (ready) {
        sending_ = true;
        status_.state = State::Pending;
    }
    taskEXIT_CRITICAL(&lock_);
    if (ready && xTaskCreate(run, "ntfy", 8192, this, 1, nullptr) != pdPASS) {
        taskENTER_CRITICAL(&lock_);
        sending_ = false;
        if (session == session_) {
            status_.state = State::Failed;
            ++attempts_;
            nextAttempt_ = now + RetryDelayMs;
        }
        taskEXIT_CRITICAL(&lock_);
    }
}

void NtfyNotifier::run(void* context) {
    auto& notifier = *static_cast<NtfyNotifier*>(context);
    taskENTER_CRITICAL(&notifier.lock_);
    const Status job = notifier.status_;
    const uint32_t session = notifier.session_;
    const IPAddress ip(notifier.ip_);
    taskEXIT_CRITICAL(&notifier.lock_);

    int code = 0;
    if (job.state == State::Pending && waitForHttpsClock() &&
        WiFi.status() == WL_CONNECTED && WiFi.localIP() == ip) {
        taskENTER_CRITICAL(&notifier.lock_);
        const bool current = session == notifier.session_;
        taskEXIT_CRITICAL(&notifier.lock_);
        if (current && !notifier.disconnected_.load()) code = publish(job.topic, ip);
    }
    const uint32_t now = millis();
    taskENTER_CRITICAL(&notifier.lock_);
    notifier.sending_ = false;
    if (session == notifier.session_ && notifier.status_.state == State::Pending) {
        const bool sent = code >= 200 && code < 300;
        const bool retryable = code <= 0 || code == 408 || code == 429 || code >= 500;
        notifier.status_.state = sent ? State::Sent : State::Failed;
        notifier.status_.code = code;
        notifier.attempts_ = retryable ? notifier.attempts_ + 1 : MaxAttempts;
        notifier.nextAttempt_ = now + (code == 429 ? 60000 : RetryDelayMs);
    }
    taskEXIT_CRITICAL(&notifier.lock_);
    vTaskDelete(nullptr);
}

int NtfyNotifier::publish(const char* topic, IPAddress ip) {
    const String url = String("http://") + ip.toString() + "/";
    JsonDocument doc;
    doc["topic"] = topic;
    doc["title"] = "FPVGate is online";
    doc["message"] = "Open the gate at " + url;
    doc["click"] = url;
    String body;
    serializeJson(doc, body);

    esp_http_client_config_t config{};
    config.url = "https://ntfy.sh/";
    config.crt_bundle_attach = esp_crt_bundle_attach;
    config.method = HTTP_METHOD_POST;
    config.disable_auto_redirect = true;
    config.timeout_ms = 6000;
    auto http = esp_http_client_init(&config);
    if (!http) return 0;
    esp_http_client_set_header(http, "Content-Type", "application/json");
    esp_http_client_set_post_field(http, body.c_str(), body.length());
    const esp_err_t err = esp_http_client_perform(http);
    const int code = err == ESP_OK ? esp_http_client_get_status_code(http) : 0;
    if (err != ESP_OK || code < 200 || code >= 300) {
        DEBUG("[ntfy] publish failed: err=%s code=%d\n", esp_err_to_name(err), code);
    }
    esp_http_client_cleanup(http);
    return code;
}
