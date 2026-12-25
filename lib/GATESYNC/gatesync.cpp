#include "gatesync.h"
#include "debug.h"
#include <ArduinoJson.h>
#include <HTTPClient.h>

static portMUX_TYPE gateSyncMux = portMUX_INITIALIZER_UNLOCKED;

void GateSync::begin(Config* config, const char* hostname) {
    config_ = config;
    hostname_ = hostname;
}

// The task and its stack exist only on gates that use linking.
// It empties the queue before it first waits, so it needs no notice of what
// was queued while it was being created.
void GateSync::wake() {
    taskENTER_CRITICAL(&gateSyncMux);
    const TaskHandle_t worker = worker_;
    const bool create = !worker && !creating_;
    if (create) creating_ = true;
    taskEXIT_CRITICAL(&gateSyncMux);
    if (worker) xTaskNotifyGive(worker);
    if (!create) return;
    if (xTaskCreatePinnedToCore(workerEntry, "gate_sync", 5120, this, 1, &worker_, 0) == pdPASS) return;
    DEBUG("[Sync] No memory for the sync task\n");
    taskENTER_CRITICAL(&gateSyncMux);
    worker_ = nullptr;
    creating_ = false;
    count_ = 0;  // stale by the time a later try succeeds
    taskEXIT_CRITICAL(&gateSyncMux);
}

void GateSync::workerEntry(void* context) {
    auto& sync = *static_cast<GateSync*>(context);
    for (;;) {
        while (sync.sendNext()) {}
        ulTaskNotifyTake(pdTRUE, portMAX_DELAY);
    }
}

bool GateSync::hasFailedLocked(const char* host) const {
    for (const auto& failed : failed_) if (!strcmp(failed, host)) return true;
    return false;
}

void GateSync::recordLocked(const char* host, bool ok) {
    if (!ok) {
        if (hasFailedLocked(host)) return;
        strlcpy(failed_[failedNext_], host, sizeof(failed_[0]));
        failedNext_ = (failedNext_ + 1) % 5;
        return;
    }
    for (auto& failed : failed_) if (!strcmp(failed, host)) failed[0] = '\0';
}

bool GateSync::pushLocked(const char* host, Command command, uint32_t lapMs) {
    if (count_ >= QUEUE_SIZE) return false;
    Job& job = jobs_[count_++];
    strlcpy(job.host, host, sizeof(job.host));
    job.command = command;
    job.lapMs = lapMs;
    job.queuedAt = millis();
    return true;
}

void GateSync::command(Command command) {
    if (!config_ || config_->getRaceSyncMode() != RACE_SYNC_MASTER) return;
    char hosts[5][32] = {};
    const uint8_t timers = config_->getSyncedTimerCount() < 5 ? config_->getSyncedTimerCount() : 5;
    for (uint8_t i = 0; i < timers; ++i) strlcpy(hosts[i], config_->getSyncedTimer(i), sizeof(hosts[i]));
    uint8_t queued = 0, dropped = 0;
    taskENTER_CRITICAL(&gateSyncMux);
    if (command == Command::Stop) {
        // A start still waiting must not go out after the race has stopped.
        uint8_t kept = 0;
        for (uint8_t i = 0; i < count_; ++i)
            if (jobs_[i].command != Command::Start) jobs_[kept++] = jobs_[i];
        count_ = kept;
    }
    for (bool failed : {false, true}) {
        for (uint8_t i = 0; i < timers; ++i) {
            if (!hosts[i][0] || hasFailedLocked(hosts[i]) != failed) continue;
            if (pushLocked(hosts[i], command, 0)) ++queued; else ++dropped;
        }
    }
    taskEXIT_CRITICAL(&gateSyncMux);
    if (dropped) DEBUG("[Sync] Queue full, %u message(s) dropped\n", dropped);
    if (queued) wake();
}

void GateSync::lap(uint32_t lapTimeMs) {
    if (!config_ || config_->getRaceSyncMode() != RACE_SYNC_SLAVE) return;
    char master[32];
    strlcpy(master, config_->getMasterHostname(), sizeof(master));
    if (!master[0]) return;
    taskENTER_CRITICAL(&gateSyncMux);
    const bool queued = pushLocked(master, Command::Lap, lapTimeMs);
    taskEXIT_CRITICAL(&gateSyncMux);
    if (queued) wake();
    else DEBUG("[Sync] Queue full, lap not sent to the master\n");
}

bool GateSync::sendNext() {
    Job job;
    taskENTER_CRITICAL(&gateSyncMux);
    const bool found = count_ > 0;
    if (found) {
        job = jobs_[0];
        --count_;
        for (uint8_t i = 0; i < count_; ++i) jobs_[i] = jobs_[i + 1];
    }
    taskEXIT_CRITICAL(&gateSyncMux);
    if (!found) return false;
    if (job.command == Command::Lap && millis() - job.queuedAt > LAP_MAX_AGE_MS) {
        DEBUG("[Sync] Lap too old to send\n");
        return true;
    }
    const int code = post(job);
    DEBUG("[Sync] %s: %d\n", job.host, code);
    taskENTER_CRITICAL(&gateSyncMux);
    recordLocked(job.host, code > 0);
    taskEXIT_CRITICAL(&gateSyncMux);
    return true;
}

int GateSync::post(const Job& job) {
    static const char* const paths[] = {"/timer/start", "/timer/stop", "/timer/clearLaps", "/timer/remoteLap"};
    char url[80];
    snprintf(url, sizeof(url), "http://%s%s", job.host, paths[uint8_t(job.command)]);
    HTTPClient http;
    http.setConnectTimeout(500);
    http.setTimeout(1000);
    if (!http.begin(url)) return -1;
    String payload;
    if (job.command == Command::Lap) {
        http.addHeader("Content-Type", "application/json");
        JsonDocument doc;
        doc["lapTimeMs"] = job.lapMs;
        doc["pilotName"] = config_->getPilotCallsign();
        doc["pilotPhonetic"] = config_->getPilotPhonetic();
        doc["pilotColor"] = config_->getPilotColor();
        doc["slaveHostname"] = String(hostname_) + ".local";
        serializeJson(doc, payload);
    }
    const int code = http.POST(payload);
    http.end();
    return code;
}
