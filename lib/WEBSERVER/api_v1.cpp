#include "api_v1.h"
#include "rhlink.h"
#include "eventdirector.h"
#include "history_snapshot.h"
#include "laptimer.h"
#include "battery.h"
#include "racehistory.h"
#include "storage.h"
#include "version.h"
#include "c5profile.h"
#include <ESPAsyncWebServer.h>
#include <AsyncJson.h>
#include <esp_timer.h>
#include <esp_heap_caps.h>
#include <atomic>
#include <mutex>
#include <map>
#include <WiFi.h>
#include <lwip/sockets.h>
#ifdef FPVGATE_ETH_W5500
#include "ethnet.h"
#endif

namespace ApiV1 {
namespace {
AsyncWebSocket ws("/api/v1/ws");
AsyncEventSource sse("/api/v1/events");
Config *conf;
LapTimer *timer;
C5MultiPilot *multi;
C5Link *receiverLink;
BatteryMonitor *boardBattery;
EffectHandler effectHandler;
int discoverySocket = -1;
uint32_t lastDiscoveryMs;
bool discoveryAnswered;

uint32_t scanRateHz, scanSampleMs, scanSampleRecords;
EventDirector *director;
Config::TimingSlot observed[8]{};
uint8_t observedGain;
bool observedReady;
uint32_t checkedSlots;

char boot[9], gate[24], uid[13];
HistorySnapshotAllocator jsonAllocator;
std::recursive_mutex mutex;
using Lock = std::lock_guard<std::recursive_mutex>;
std::atomic<uint32_t> leaseMs{0};
std::atomic<uint32_t> latest{0};
QueueHandle_t connections;
const char *raceState = "idle";
enum Kind { RSSI, ENTER, EXIT, PASS, RACE, SLOT, EFFECT, KIND_COUNT };
const char *const names[] = {"rssi", "enter", "exit", "pass", "race", "slot", "effect"};
struct Subscription {
    uint8_t hz = 30, mask = 63;
    int64_t last = 0;
    String command;
    uint8_t sampleHz = 0, batchSize = 4;
    uint32_t nextSample = 0, replayUntil = 0;
    bool sampleReplay = false, sampleReplayLost = false;

    bool replaying = false, lost = false;
    uint32_t replayNext = 0, replayLast = 0;
    C5Peak peaks[8]{};
};
Subscription httpStream;
std::map<uint32_t, Subscription> streams;
struct Record {
    C5Pass data;
    int64_t us;
    uint32_t seq;
    uint8_t divisor;
};
constexpr uint32_t RingCapacity = 64;
constexpr uint32_t MaxWsClients = 4;
constexpr size_t WsMinInternalHeap = 24576;
constexpr uint16_t MaxSpectrumBins = 160;
// Allocated in PSRAM when present (reclaiming ~10.5 KB internal SRAM on PSRAM boards).
Record *ring = nullptr;
struct RhRecord {
    int64_t us, levelUs;
    int16_t rawPeak;
    uint8_t node, peak;
};
RhRecord *rhRing = nullptr;
uint32_t rhLatest = 0;
struct SampleRow {
    int64_t us;
    uint16_t raw[8];
    uint8_t enabled;
};
SampleRow *samples = nullptr;
uint32_t sampleCapacity = 256;
uint32_t sampleSeq;
int64_t nextSampleUs;

struct SpectrumState {
    bool active = false;
    bool live = false;
    uint32_t clientId = 0;
    uint16_t startMhz = C5_MIN_MHZ;
    uint16_t stopMhz = C5_MAX_MHZ;
    uint16_t stepMhz = 5;
    uint16_t binCount = 0;
    uint16_t batchStart = 0;
    uint8_t batchLen = 0;
    uint32_t passStartMs = 0;
    uint32_t batchSetMs = 0;
    uint32_t batchBaseRecords = 0;
    float lastSweepHz = 0.0f;
    uint16_t *values = nullptr;
};
SpectrumState spectrum;

bool wsTelemetryReady(uint32_t id) {
    AsyncWebSocketClient *c = ws.client(id);
    return c && c->canSend() && c->queueLen() < 2;
}

void programSpectrumBatch(uint32_t nowMs) {
    uint16_t batch[MAX_PILOTS] = {};
    uint8_t count = 0;
    for (uint8_t i = 0; i < MAX_PILOTS && spectrum.batchStart + i < spectrum.binCount; ++i) {
        const uint32_t mhz = uint32_t(spectrum.startMhz) + uint32_t(spectrum.batchStart + i) * spectrum.stepMhz;
        batch[i] = uint16_t(mhz > spectrum.stopMhz ? spectrum.stopMhz : mhz);
        ++count;
    }
    spectrum.batchLen = count;
    spectrum.batchSetMs = nowMs;
    spectrum.batchBaseRecords = receiverLink ? receiverLink->scanRecords() : 0;
    if (receiverLink)
        receiverLink->setSpectrumOverride(batch);
}

void stopSpectrumScan() {
    if (!spectrum.active)
        return;
    spectrum.active = false;
    spectrum.live = false;
    spectrum.clientId = 0;
    if (receiverLink)
        receiverLink->clearSpectrumOverride();
}
std::atomic<uint8_t> rxValue{0};
int slotUpdate(JsonVariant body, int single);

void identity(JsonDocument &doc) {
    doc["gateId"] = gate;
    doc["uid"] = uid;
    const char* customName = conf->getGateName();
    doc["gateName"] = (customName && customName[0]) ? String(customName) : (String("FPVGate ") + String(conf->getTimerNumber()));
}
void health(JsonDocument &doc) {
    const bool online = receiverLink && receiverLink->online(millis());
    doc["c5Online"] = online;
    doc["c5Connected"] = online;
    doc["c5Version"] = receiverLink ? receiverLink->version() : "";
    doc["scanRateHz"] = scanRateHz;
    if (spectrum.active && spectrum.lastSweepHz > 0.0f)
        doc["sweepHz"] = spectrum.lastSweepHz;
    else
        doc["sweepHz"] = nullptr;
    doc["wifiRssi"] = WiFi.status() == WL_CONNECTED ? WiFi.RSSI() : 0;
#ifdef FPVGATE_ETH_W5500
    doc["ethLink"] = ethnet_link_up();
#else
    doc["ethLink"] = false;
#endif
    doc["vbatMv"] = boardBattery ? boardBattery->getBatteryVoltage() * 100u : 0u;
    doc["heapFree"] = ESP.getFreeHeap();
    doc["uptimeS"] = esp_timer_get_time() / 1000000;
}
int nodes() { return conf->getReceiverRadio() == 2 ? 8 : 1; }
int64_t expand(uint32_t stamp, int64_t now) { return now + int32_t(stamp - uint32_t(now)); }
void refresh() { leaseMs = millis() | 1u; }
String encode(const JsonDocument &doc) {
    String body;
    serializeJson(doc, body);
    return body;
}
void clockFields(JsonDocument &doc) {
    doc["us"] = esp_timer_get_time();
    doc["bootId"] = boot;
    doc["latestPassSeq"] = latest.load();
}
String hello() {
    JsonDocument doc(&jsonAllocator);
    clockFields(doc);
    doc["type"] = "hello";
    doc["schemaVersion"] = 1;
    identity(doc);
    doc["sampleHzMax"] = 100;
    doc["capabilities"].add("rssiBatch");
    doc["capabilities"].add("rssiReplay");
    doc["capabilities"].add("set_nodes");
    doc["capabilities"].add("identify");
    doc["capabilities"].add("health");
    doc["capabilities"].add("scan");
    doc["discoveryPort"] = 39491;
    doc["nodesMax"] = nodes();
    doc["rawMax"] = nodes() == 8 ? 1023 : 255;
    doc["rssiHz"] = 30;
    doc["maxRssiHz"] = 50;
    return encode(doc);
}
void publish(Kind kind, JsonDocument &doc) {
    doc["type"] = names[kind];
    String body = encode(doc);
    if (sse.count())
        sse.send(body, names[kind]);
    for (auto &sub : streams)
        if (sub.second.mask & (1 << kind))
            ws.text(sub.first, body);
}
void fields(JsonObject obj, const Record &record) {
    const C5Pass &p = record.data;
    obj["type"] = "pass";
    obj["bootId"] = boot;
    obj["seq"] = record.seq;
    obj["slot"] = p.pilot;
    obj["frequencyMhz"] = p.frequency;
    obj["us"] = record.us;
    obj["levelUs"] = expand(p.levelUs, record.us);
    obj["enterUs"] = expand(p.enterUs, record.us);
    obj["exitUs"] = expand(p.exitUs, record.us);
    obj["peak"] = p.peak / record.divisor;
    obj["rawPeak"] = p.peak;
    obj["node"] = p.pilot;
    obj["freqMhz"] = p.frequency;
    obj["peakUs"] = record.us;
    if (p.floorRaw != UINT16_MAX)
        obj["floorRaw"] = p.floorRaw;
    else
        obj["floorRaw"] = nullptr;
}
void edge(const C5EdgeEvent &e) {
    JsonDocument doc(&jsonAllocator);
    doc["bootId"] = boot;
    doc["us"] = expand(e.us, esp_timer_get_time());
    doc["slot"] = e.pilot;
    doc["frequencyMhz"] = e.frequency;
    doc["threshold"] = e.threshold;
    doc["raw"] = e.raw;
    doc["rssi"] = nodes() == 8 ? e.raw / 4 : e.raw;
    if (!e.entering) {
        doc["rawPeak"] = e.peak;
        doc["peak"] = nodes() == 8 ? e.peak / 4 : e.peak;
    }
    publish(e.entering ? ENTER : EXIT, doc);
}
// RX5808 samples arrive on the lap timer task. Only copy bounded timing
// records here. JSON serialization and all network I/O run on the web task.
struct RxRecord {
    bool pass;
    C5EdgeEvent edge;
    C5Pass crossing;
};
QueueHandle_t rxQueue;
portMUX_TYPE rxMux = portMUX_INITIALIZER_UNLOCKED;
C5Peak rxBucket{};
std::atomic<bool> rxInside{false};
void rxSample(uint8_t value, uint32_t us) {
    rxValue = value;
    static C5Peak peak{};
    static bool active = false, below = false;
    static uint32_t enterUs, exitUs;
    static uint16_t frequency;
    uint16_t current = conf->getFrequency();
    portENTER_CRITICAL(&rxMux);
    rxBucket.add(current ? value : 0, us);
    portEXIT_CRITICAL(&rxMux);
    const bool capture = linked() || timer->isRaceRunning();
    if (current != frequency || !capture || !current) {
        active = below = false;
        rxInside = false;
        frequency = current;
        if (!current || !capture)
            return;
    }
    if (active && below && us - exitUs >= 300000) {
        RxRecord rec{};
        rec.pass = true;
        rec.crossing = {0,       peak.middleUs(), peak.middleUs(), peak.value,
                        enterUs, exitUs,          frequency,       UINT16_MAX};
        xQueueSend(rxQueue, &rec, 0);
        active = below = false;
    }
    uint8_t enter = conf->getEnterRssi(), exit = conf->getExitRssi();
    if ((!active || below) && value >= enter) {
        if (!active) {
            enterUs = us;
            peak.start(value, us);
        }
        active = true;
        below = false;
        rxInside = true;
        RxRecord rec{};
        rec.edge = {0, enter, true, us, value, value, current};
        xQueueSend(rxQueue, &rec, 0);
    }
    if (active && !below) {
        peak.add(value, us);
        if (value <= exit) {
            below = true;
            exitUs = us;
            rxInside = false;
            RxRecord rec{};
            rec.edge = {0, exit, false, us, value, peak.value, current};
            xQueueSend(rxQueue, &rec, 0);
        }
    }
}
bool truncated(uint32_t since) { return latest > 64 && since < latest - 64; }
template <class F> void replay(uint32_t since, F emit) {
    uint32_t count = std::min(latest.load(), uint32_t(64));
    for (uint32_t i = 0; i < count; ++i) {
        if (!ring) break;
        const Record &r = ring[(latest - count + i) % RingCapacity];
        if (r.seq > since)
            emit(r);
    }
}
void socketEvent(AsyncWebSocket *, AsyncWebSocketClient *client, AwsEventType type, void *arg, uint8_t *data,
                 size_t len) {
    auto id = client->id();
    if (type == WS_EVT_CONNECT) {
        if (!connections || ws.count() > MaxWsClients ||
            heap_caps_get_free_size(MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT) < WsMinInternalHeap ||
            xQueueSend(connections, &id, 0) != pdTRUE) {
            client->close(1013);
            return;
        }
        client->client()->setNoDelay(true);
        refresh();
        client->text(hello());
    } else if (type == WS_EVT_DATA) {
        Lock lock(mutex);
        auto frame = static_cast<AwsFrameInfo *>(arg);
        auto &message = streams[id].command;
        if (frame->opcode == WS_TEXT && frame->index == 0)
            message = "";
        if ((frame->opcode != WS_TEXT && frame->opcode != WS_CONTINUATION) || message.length() + len > 4096) {
            client->close(1003);
            return;
        }
        if (len && !message.concat(reinterpret_cast<const char *>(data), len)) {
            client->close(1013);
            return;
        }
        if (!frame->final || frame->index + len != frame->len)
            return;
        JsonDocument cmd(&jsonAllocator), out(&jsonAllocator);
        auto error = deserializeJson(cmd, message);
        message = "";
        if (error) {
            client->close(1007);
            return;
        }
        const char *op = cmd["op"] | (cmd["cmd"] | "");
        if (strcmp(op, "ping") == 0) {
            refresh();
            clockFields(out);
            out["type"] = "pong";
            out["t"] = cmd["t"];
            out["clientTs"] = cmd["clientTs"].is<JsonVariant>() ? cmd["clientTs"] : cmd["t"];
            out["gateUs"] = out["us"];
        } else if (strcmp(op, "health") == 0) {
            out["type"] = "health";
            health(out);
        } else if (strcmp(op, "set_nodes") == 0) {
            auto list = cmd["nodes"].as<JsonArray>();
            int status = 400;
            if (list.size() == size_t(nodes()) && !cmd["antenna"].is<JsonVariant>()) {
                bool valid = true;
                for (size_t i = 0; i < list.size(); ++i) {
                    auto node = list[i].as<JsonObject>();
                    if (!node || (node["enabled"].is<JsonVariant>() && !node["enabled"].is<bool>()) ||
                        (node["freqMhz"].is<JsonVariant>() && !node["freqMhz"].is<uint16_t>()) ||
                        node["antenna"].is<JsonVariant>()) {
                        valid = false;
                        break;
                    }
                    if (!node["slot"].is<JsonVariant>())
                        node["slot"] = i;
                    if (node["freqMhz"].is<JsonVariant>())
                        node["frequencyMhz"] = node["freqMhz"];
                    if (!(node["enabled"] | true))
                        node["frequencyMhz"] = 0;
                    if ((node["enabled"] | false) && !(node["frequencyMhz"] | 0)) {
                        valid = false;
                        break;
                    }
                }
                if (valid) {
                    cmd["slots"] = list;
                    status = slotUpdate(cmd.as<JsonVariant>(), -1);
                }
            }
            out["type"] = "set_nodes";
            out["ok"] = status == 200;
            out["status"] = status;
        } else if (strcmp(op, "rssi_replay") == 0 && cmd["since"].is<uint32_t>()) {
            auto &sub = streams[id];
            if (sub.sampleHz) {
                sub.sampleReplay = true;
                sub.sampleReplayLost = false;
                sub.replayUntil = sampleSeq;
                sub.nextSample = std::min(cmd["since"].as<uint32_t>(), sampleSeq) + 1;
                return;
            }
            out["type"] = "error";
        } else if (strcmp(op, "identify") == 0 || strcmp(op, "race_state") == 0 ||
                   strcmp(op, "lap_fx") == 0) {
            out["type"] = op;
            const bool accepted = effectHandler && effectHandler(op, cmd.as<JsonVariantConst>());
            out["ok"] = accepted;
            if (accepted) {
                JsonDocument event(&jsonAllocator);
                event["command"] = op;
                event["gateUs"] = esp_timer_get_time();
                if (strcmp(op, "identify") == 0)
                    event["on"] = cmd["on"];
                else if (strcmp(op, "lap_fx") == 0) {
                    event["lapMs"] = cmd["lapMs"];
                    if (cmd["slot"].is<JsonVariant>())
                        event["slot"] = cmd["slot"];
                    if (cmd["color"].is<JsonVariant>())
                        event["color"] = cmd["color"];
                } else
                    event["state"] = cmd["state"];
                publish(EFFECT, event);
            }
        } else if (strcmp(op, "replay") == 0 && cmd["since"].is<uint32_t>()) {
            uint32_t since = cmd["since"];
            auto &sub = streams[id];
            sub.replaying = true;
            sub.lost = truncated(since);
            sub.replayLast = latest.load();
            sub.replayNext = sub.lost ? sub.replayLast - 63 : std::min(since, sub.replayLast) + 1;
            return;
        } else if (strcmp(op, "subscribe") == 0) {
            auto &sub = streams[id];
            int hz = cmd["rssiHz"] | int(sub.hz);
            int sampleHz = cmd["sampleHz"] | int(sub.sampleHz);
            int batchSize = cmd["batchSize"] | (sampleHz == 50 ? 2 : int(sub.batchSize));
            unsigned mask = sub.mask;
            bool valid = hz >= 0 && hz <= 50 && (!cmd["rssiHz"].is<JsonVariant>() || cmd["rssiHz"].is<int>());
            valid &= (sampleHz == 0 || sampleHz == 50 || sampleHz == 100) && batchSize >= 2 &&
                     batchSize <= 4 && (sampleHz != 50 || batchSize == 2);
            valid &= !cmd["sampleHz"].is<JsonVariant>() || cmd["sampleHz"].is<int>();
            valid &= !cmd["batchSize"].is<JsonVariant>() || cmd["batchSize"].is<int>();
            if (cmd["events"].is<JsonVariant>()) {
                mask = 0;
                valid &= cmd["events"].is<JsonArray>();
                for (JsonVariant event : cmd["events"].as<JsonArray>()) {
                    unsigned bit = 0;
                    for (; bit < KIND_COUNT && event != names[bit]; ++bit) {
                    }
                    valid &= bit < KIND_COUNT;
                    mask |= 1 << bit;
                }
            }
            if (valid) {
                if (!hz || !(mask & 1))
                    for (auto &peak : sub.peaks)
                        peak = {};
                sub.mask = mask;
                sub.hz = hz;
                if (sub.sampleHz != sampleHz) {
                    sub.nextSample = sampleSeq + 1;
                    sub.sampleReplay = false;
                }
                sub.sampleHz = sampleHz;
                sub.batchSize = batchSize;
                return;
            }
            out["type"] = "error";
        } else if (strcmp(op, "scan") == 0) {
            const char *mode = cmd["mode"] | "once";
            out["type"] = "scan";
            if (strcmp(mode, "stop") == 0) {
                stopSpectrumScan();
                out["ok"] = true;
                out["status"] = 200;
                out["mode"] = "stop";
            } else if (strcmp(mode, "once") == 0 || strcmp(mode, "live") == 0) {
                const bool c5Ready = nodes() == 8 && receiverLink && receiverLink->online(millis()) && spectrum.values;
                if (!c5Ready) {
                    out["ok"] = false;
                    out["status"] = 503;
                } else if (timer && timer->isRaceRunning()) {
                    out["ok"] = false;
                    out["status"] = 409;
                } else {
                    int startMhz = cmd["startMhz"] | C5_MIN_MHZ;
                    int stopMhz = cmd["stopMhz"] | C5_MAX_MHZ;
                    int stepMhz = cmd["stepMhz"] | 5;
                    if (startMhz < C5_MIN_MHZ) startMhz = C5_MIN_MHZ;
                    if (stopMhz > C5_MAX_MHZ) stopMhz = C5_MAX_MHZ;
                    if (stepMhz < 1) stepMhz = 1;
                    if (stepMhz > 50) stepMhz = 50;
                    uint16_t bins = stopMhz >= startMhz ? uint16_t((stopMhz - startMhz) / stepMhz + 1) : 0;
                    if (!bins || bins > MaxSpectrumBins) {
                        out["ok"] = false;
                        out["status"] = 400;
                    } else {
                        const uint32_t nowMs = millis();
                        spectrum.active = true;
                        spectrum.live = (strcmp(mode, "live") == 0);
                        spectrum.clientId = id;
                        spectrum.startMhz = uint16_t(startMhz);
                        spectrum.stopMhz = uint16_t(stopMhz);
                        spectrum.stepMhz = uint16_t(stepMhz);
                        spectrum.binCount = bins;
                        spectrum.batchStart = 0;
                        spectrum.passStartMs = nowMs;
                        programSpectrumBatch(nowMs);
                        out["ok"] = true;
                        out["status"] = 200;
                        out["mode"] = mode;
                        out["startMhz"] = spectrum.startMhz;
                        out["stopMhz"] = spectrum.stopMhz;
                        out["stepMhz"] = spectrum.stepMhz;
                        out["bins"] = spectrum.binCount;
                    }
                }
            } else {
                out["ok"] = false;
                out["status"] = 400;
            }
        } else
            out["type"] = "error";
        if (cmd["id"].is<JsonVariant>())
            out["id"] = cmd["id"];
        client->text(encode(out));
    }
}
void collectSamples(int64_t now) {
    if (!samples || now < nextSampleUs)
        return;
    if (!nextSampleUs || now - nextSampleUs >= 10000)
        nextSampleUs = now;
    nextSampleUs += 10000;
    auto &row = samples[sampleSeq++ % sampleCapacity];
    row.us = now;
    row.enabled = 0;
    for (int i = 0; i < nodes(); ++i) {
        const bool enabled = nodes() == 8 ? conf->getC5Frequency(i) != 0 : conf->getFrequency() != 0;
        if (enabled)
            row.enabled |= 1u << i;
        row.raw[i] = enabled ? (nodes() == 8 && multi ? multi->rssi(i) : rxValue.load()) : 0;
    }
}
void sendSamples(uint32_t id, Subscription &sub) {
    if (!samples || !sub.sampleHz || !wsTelemetryReady(id))
        return;
    const uint32_t oldest = sampleSeq > sampleCapacity ? sampleSeq - sampleCapacity + 1 : 1;
    const uint32_t end = sub.sampleReplay ? sub.replayUntil : sampleSeq;
    const uint32_t stride = sub.sampleHz == 100 ? 1 : 2;
    bool truncated = sub.nextSample < oldest;
    if (sub.sampleReplay && truncated)
        sub.sampleReplayLost = true;
    if (!sub.sampleReplay && sampleSeq >= sub.nextSample && sampleSeq - sub.nextSample > 16) {
        sub.nextSample = sampleSeq - (sub.batchSize - 1) * stride;
        truncated = true;
    }
    uint32_t first = std::max(sub.nextSample, oldest);
    uint32_t count = first <= end ? (end - first) / stride + 1 : 0;
    if (!sub.sampleReplay && count < sub.batchSize)
        return;
    if (!count) {
        JsonDocument doc(&jsonAllocator);
        doc["type"] = "rssiReplayEnd";
        doc["latestSeq"] = end;
        doc["truncated"] = sub.sampleReplayLost;
        if (ws.text(id, encode(doc))) {
            sub.sampleReplay = false;
            sub.nextSample = end + 1;
        }
        return;
    }
    count = std::min(count, uint32_t(sub.batchSize));
    const auto &initial = samples[(first - 1) % sampleCapacity];
    JsonDocument doc(&jsonAllocator);
    doc["type"] = "rssiBatch";
    doc["rawMax"] = nodes() == 8 ? 1023 : 255;
    doc["bootId"] = boot;
    doc["gateUs"] = initial.us;
    doc["dtUs"] = 10000 * stride;
    doc["seq"] = first;
    doc["seqStep"] = stride;
    doc["truncated"] = truncated;
    doc["replay"] = sub.sampleReplay;
    auto rows = doc["samples"].to<JsonArray>();
    for (uint32_t offset = 0; offset < count * stride; offset += stride) {
        const auto &row = samples[(first + offset - 1) % sampleCapacity];
        doc["offsetUs"].add(row.us - initial.us);
        doc["enabledMask"].add(row.enabled);
        auto values = rows.add<JsonArray>();
        for (int i = 0; i < nodes(); ++i)
            values.add(row.raw[i]);
    }
    if (ws.text(id, encode(doc)))
        sub.nextSample = first + count * stride;
}
void discover(uint32_t now) {
    constexpr uint16_t port = 39491;
    constexpr char query[] = "FPVGATE_DISCOVER_V1";
    static uint32_t retryMs;
    if (discoverySocket < 0) {
        if (retryMs && now - retryMs < 1000)
            return;
        retryMs = now;
        const int fd = socket(AF_INET, SOCK_DGRAM, IPPROTO_UDP);
        if (fd < 0)
            return;
        sockaddr_in local{};
        local.sin_family = AF_INET;
        local.sin_port = htons(port);
        local.sin_addr.s_addr = htonl(INADDR_ANY);
        if (bind(fd, reinterpret_cast<const sockaddr *>(&local), sizeof(local)) != 0) {
            close(fd);
            return;
        }
        discoverySocket = fd;
    }
    sockaddr_in source{};
    socklen_t length = sizeof(source);
    char message[sizeof(query)];
    const int size = recvfrom(discoverySocket, message, sizeof(message), MSG_DONTWAIT,
                              reinterpret_cast<sockaddr *>(&source), &length);
    if (size != sizeof(query) - 1 || memcmp(message, query, sizeof(query) - 1) != 0 ||
        (discoveryAnswered && now - lastDiscoveryMs < 20))
        return;
    JsonDocument doc(&jsonAllocator);
    identity(doc);
    doc["bootId"] = boot;
    doc["version"] = FPVGATE_VERSION_STRING();
    doc["board"] = FPVGATE_BOARD_ID;
    doc["nodesMax"] = nodes();
    doc["rawMax"] = nodes() == 8 ? 1023 : 255;
    doc["wsPath"] = "/api/v1/ws";
    doc["httpPort"] = 80;
    const auto payload = encode(doc);
    if (sendto(discoverySocket, payload.c_str(), payload.length(), MSG_DONTWAIT,
               reinterpret_cast<const sockaddr *>(&source), length) > 0) {
        lastDiscoveryMs = now;
        discoveryAnswered = true;
    }
}
void stream(Subscription &sub, uint32_t id, const C5Peak peaks[], uint8_t inside, int64_t now) {
    if (!sub.hz || !(sub.mask & 1))
        return;
    for (int i = 0; i < nodes(); ++i) {
        if (!peaks[i].lastUs)
            continue;
        if (!sub.peaks[i].lastUs)
            sub.peaks[i] = peaks[i];
        else
            sub.peaks[i].merge(peaks[i]);
    }
    if (now - sub.last < 1000000 / sub.hz || (id ? !wsTelemetryReady(id) : sse.avgPacketsWaiting() > 4))
        return;
    JsonDocument doc(&jsonAllocator);
    doc["type"] = "rssi";
    doc["us"] = now;
    doc["inMask"] = inside;
    for (int i = 0; i < nodes(); ++i) {
        const auto &p = sub.peaks[i];
        doc["raw"].add(p.value);
        doc["rssi"].add(nodes() == 8 ? p.level : p.value);
        doc["peakAge"].add(p.lastUs ? std::max<int32_t>(0, int32_t(uint32_t(now) - p.lastUs)) : 0);
    }
    String body = encode(doc);
    if (id ? ws.text(id, body) : sse.send(body, "rssi") == AsyncEventSource::ENQUEUED) {
        sub.last = now;
        for (auto &p : sub.peaks)
            p = {};
    }
}
void sendReplay(uint32_t id, Subscription &sub) {
    if (!ring || !sub.replaying)
        return;
    while (sub.replayNext <= sub.replayLast && ws.availableForWrite(id)) {
        const Record &record = ring[(sub.replayNext - 1) % 64];
        if (record.seq != sub.replayNext) {
            sub.lost = true;
            ++sub.replayNext;
            continue;
        }
        JsonDocument doc(&jsonAllocator);
        fields(doc.to<JsonObject>(), record);
        if (!ws.text(id, encode(doc)))
            return;
        ++sub.replayNext;
    }
    if (sub.replayNext > sub.replayLast && ws.availableForWrite(id)) {
        JsonDocument doc(&jsonAllocator);
        doc["type"] = "replayEnd";
        doc["latestSeq"] = sub.replayLast;
        doc["truncated"] = sub.lost;
        if (ws.text(id, encode(doc)))
            sub.replaying = false;
    }
}
void heat(JsonObject obj) {
    String group;
    int step = -1;
    if (director)
        director->timingHeat(group, step);
    obj["groupName"] = group;
    if (step >= 0)
        obj["activeStep"] = step;
    else
        obj["activeStep"] = nullptr;
}
void slotFields(JsonObject obj, int i) {
    auto s = conf->timingSlot(i);
    obj["slot"] = i;
    obj["frequencyMhz"] = s.frequency;
    obj["enabled"] = s.frequency != 0;
    obj["enter"] = s.enter;
    obj["exit"] = s.exit;
    obj["name"] = String(s.name);
    obj["phonetic"] = String(s.phonetic);
    char color[8];
    snprintf(color, sizeof(color), "#%06lX", (unsigned long)s.color);
    obj["color"] = String(color);
    obj["racing"] = s.racing;
    obj["inside"] = nodes() == 8 ? (multi && multi->signalInside(i)) : rxInside.load();
}
void info(AsyncWebServerRequest *req) {
    Lock lock(mutex);
    JsonDocument doc(&jsonAllocator);
    clockFields(doc);
    doc["schemaVersion"] = 1;
    identity(doc);
    doc["hostname"] = "fpvgate.local";
    doc["version"] = FPVGATE_VERSION_STRING();
    doc["board"] = FPVGATE_BOARD_ID;
    for (auto name : {"ws", "sse", "passes", "edges", "rssi", "replay", "volatileSlots", "raceResults",
                      "raceControl", "eventDirector", "diagnostics", "traces"})
        doc["capabilities"].add(name);
    auto r = doc["radio"].to<JsonObject>();
    bool c5 = nodes() == 8;
    r["type"] = c5 ? "c5" : conf->getReceiverRadio() == 1 ? "novacore" : "rx5808";
    r["id"] = conf->getReceiverRadio();
    r["nodesMax"] = nodes();
    r["rawMax"] = c5 ? 1023 : 255;
    r["rssiMax"] = 255;
    r["maxRssiHz"] = 50;
    r["minMhz"] = c5 ? C5_MIN_MHZ : 5645;
    r["maxMhz"] = c5 ? C5_MAX_MHZ : 5945;
    r["parkMhz"] = 0;
    if (c5) {
        r["gain"]["value"] = conf->getC5Gain();
        r["gain"]["min"] = 0;
        r["gain"]["max"] = 89;
    }
    r["filter"]["kind"] = c5 ? (C5MultiPilot::medianWindowMs() ? "shared-median" : "legacy-ema") : "rx5808";
    if (conf->getReceiverRadio() == 1)
        r["filter"]["kind"] = "novacore";
    if (c5)
        r["filter"]["medianMs"] = C5MultiPilot::medianWindowMs();
    r["maxSampleHz"] = 100;
    for (int i = 0; i < nodes(); ++i)
        slotFields(doc["slots"].add<JsonObject>(), i);
    doc["race"]["state"] = raceState;
    doc["race"]["eventMode"] = bool(conf->getEventMode());
    heat(doc["race"].as<JsonObject>());
    req->send(200, "application/json", encode(doc));
}
int slotUpdate(JsonVariant body, int single) {
    bool c5 = nodes() == 8;
    Config::TimingSlot slots[8]{};
    unsigned mask = 0;
    bool persist = body["persist"] | false;
    if (body["persist"].is<JsonVariant>() && !body["persist"].is<bool>())
        return 400;
    if (body["gain"].is<JsonVariant>() && (!c5 || !body["gain"].is<uint8_t>() || body["gain"].as<int>() > 89))
        return 400;
    auto parse = [&](JsonVariant obj, int i) {
        if (!obj.is<JsonObject>() || i < 0 || i >= nodes() || (mask & (1 << i)))
            return false;
        auto &s = slots[i];
        s = conf->timingSlot(i);
        for (auto key : {"enter", "exit"})
            if (obj[key].is<JsonVariant>() && !obj[key].is<uint8_t>())
                return false;
        if (obj["frequencyMhz"].is<JsonVariant>() && !obj["frequencyMhz"].is<uint16_t>())
            return false;
        s.frequency = obj["frequencyMhz"] | s.frequency;
        s.enter = obj["enter"] | s.enter;
        s.exit = obj["exit"] | s.exit;
        if (s.exit >= s.enter || (s.frequency && (s.frequency < (c5 ? C5_MIN_MHZ : 5645) ||
                                                  s.frequency > (c5 ? C5_MAX_MHZ : 5945))))
            return false;
        for (auto key : {"name", "phonetic"}) {
            if (!obj[key].is<JsonVariant>())
                continue;
            const char *text = obj[key].as<const char *>();
            if (!text || strlen(text) > 20)
                return false;
            strlcpy(strcmp(key, "name") == 0 ? s.name : s.phonetic, text, 21);
        }
        if (obj["color"].is<JsonVariant>()) {
            const char *color = obj["color"].as<const char *>();
            if (!color || color[0] != '#' || strlen(color) != 7 ||
                strspn(color + 1, "0123456789abcdefABCDEF") != 6)
                return false;
            s.color = strtoul(color + 1, nullptr, 16);
        }
        if (obj["racing"].is<JsonVariant>() && !obj["racing"].is<bool>())
            return false;
        s.racing = obj["racing"] | s.racing;
        mask |= 1 << i;
        return true;
    };
    if (single >= 0) {
        if ((body["slot"].is<JsonVariant>() &&
             (!body["slot"].is<int>() || body["slot"].as<int>() != single)) ||
            !parse(body, single))
            return 400;
    } else
        for (JsonVariant obj : body["slots"].as<JsonArray>()) {
            if (!obj["slot"].is<int>() || !parse(obj, obj["slot"]))
                return 400;
        }
    if (!mask)
        return 400;
    const int gain = body["gain"] | -1;
    const bool gainChanged = gain >= 0 && gain != conf->getC5Gain();
    conf->applyTimingBatch(slots, mask, gain, persist);
    observedGain = conf->getC5Gain();
    const bool saved = persist && conf->write();
    for (int i = 0; i < nodes(); ++i)
        if (gainChanged || (mask & (1 << i))) {
            observed[i] = conf->timingSlot(i);
            JsonDocument event(&jsonAllocator);
            slotFields(event.to<JsonObject>(), i);
            event["gain"] = conf->getC5Gain();
            event["persisted"] = saved;
            publish(SLOT, event);
        }
    return persist && !saved ? 503 : 200;
}
} // namespace

bool linked() { return rhLinkCurrent(millis(), leaseMs.load(), 15000); }
void pass(const C5Pass &p) {
    Lock lock(mutex);
    Record record{p, expand(p.crossingUs, esp_timer_get_time()), ++latest, uint8_t(nodes() == 8 ? 4 : 1)};
    if (ring) ring[(latest - 1) % RingCapacity] = record;
    JsonDocument doc(&jsonAllocator);
    fields(doc.to<JsonObject>(), record);
    publish(PASS, doc);
}
bool rhReplayAvailable() { return rhRing != nullptr; }

uint32_t recordRhPass(uint8_t node, int64_t us, uint8_t peak, int rawPeak, int64_t levelUs) {
    Lock lock(mutex);
    if (!rhRing) return 0;
    rhRing[rhLatest % RingCapacity] = {us, levelUs, static_cast<int16_t>(rawPeak), node, peak};
    return ++rhLatest;
}

void race(const char *state) {
    Lock lock(mutex);
    if (!timer)
        return;
    const char *next = strcmp(state, "started") == 0                                         ? "running"
                       : strcmp(state, "stopped") == 0                                       ? "finished"
                       : (strcmp(state, "countdown") == 0 || strcmp(state, "starting") == 0) ? "countdown"
                                                                                             : "idle";
    if (strcmp(next, raceState) == 0)
        return;
    raceState = next;
    JsonDocument doc(&jsonAllocator);
    doc["state"] = raceState;
    doc["us"] = esp_timer_get_time();
    doc["elapsedMs"] = timer->getElapsedRaceTimeMs();
    heat(doc.as<JsonObject>());
    publish(RACE, doc);
}
void update() {
    // parallelTask also services Wi-Fi and storage. Drain edge queues at most
    // once per millisecond, even when it runs several times in one tick.
    static uint32_t lastMs;
    uint32_t nowMs = millis();
    if (nowMs == lastMs)
        return;
    lastMs = nowMs;
    Lock lock(mutex);
    if (!conf)
        return;
    collectSamples(esp_timer_get_time());
    if (nowMs % 5 == 0)
        discover(nowMs);
    if (spectrum.active) {
        if (!receiverLink || !spectrum.values || (timer && timer->isRaceRunning()) || !ws.hasClient(spectrum.clientId)) {
            stopSpectrumScan();
        } else {
            const uint32_t elapsedBatch = nowMs - spectrum.batchSetMs;
            const uint32_t recDelta = receiverLink->scanRecords() - spectrum.batchBaseRecords;
            if ((recDelta >= 3 && elapsedBatch >= 12) || elapsedBatch >= 120) {
                for (uint8_t j = 0; j < spectrum.batchLen; ++j)
                    spectrum.values[spectrum.batchStart + j] = receiverLink->rssi(j);
                spectrum.batchStart += spectrum.batchLen;
                if (spectrum.batchStart >= spectrum.binCount) {
                    const uint32_t passMs = std::max<uint32_t>(1u, nowMs - spectrum.passStartMs);
                    spectrum.lastSweepHz = 1000.0f / float(passMs);
                    if (wsTelemetryReady(spectrum.clientId)) {
                        JsonDocument sdoc(&jsonAllocator);
                        sdoc["type"] = "scan";
                        sdoc["startMhz"] = spectrum.startMhz;
                        sdoc["stopMhz"] = spectrum.stopMhz;
                        sdoc["stepMhz"] = spectrum.stepMhz;
                        sdoc["passMs"] = passMs;
                        auto vals = sdoc["values"].to<JsonArray>();
                        for (uint16_t k = 0; k < spectrum.binCount; ++k)
                            vals.add(spectrum.values[k]);
                        ws.text(spectrum.clientId, encode(sdoc));
                    }
                    if (spectrum.live) {
                        spectrum.batchStart = 0;
                        spectrum.passStartMs = nowMs;
                        programSpectrumBatch(nowMs);
                    } else {
                        stopSpectrumScan();
                    }
                } else {
                    programSpectrumBatch(nowMs);
                }
            }
        }
    }
    if (receiverLink && nowMs - scanSampleMs >= 1000) {
        const uint32_t records = receiverLink->scanRecords();
        scanRateHz = uint64_t(records - scanSampleRecords) * 1000 / (nowMs - scanSampleMs);
        scanSampleMs = nowMs;
        scanSampleRecords = records;
    }
    uint32_t id;
    while (connections && xQueueReceive(connections, &id, 0) == pdTRUE)
        streams.emplace(id, Subscription{});
    for (auto it = streams.begin(); it != streams.end();) {
        if (!ws.hasClient(it->first))
            it = streams.erase(it);
        else
            ++it;
    }
    if (multi && nodes() == 8) {
        C5EdgeEvent e;
        while (multi->takeEdge(e))
            edge(e);
    }
    RxRecord rec;
    while (rxQueue && xQueueReceive(rxQueue, &rec, 0) == pdTRUE) {
        if (rec.pass)
            pass(rec.crossing);
        else
            edge(rec.edge);
    }
    if (streams.empty() && !sse.count())
        return;
    if (millis() - checkedSlots >= 100) {
        checkedSlots = millis();
        uint8_t gain = conf->getC5Gain();
        for (int i = 0; i < nodes(); ++i) {
            auto slot = conf->timingSlot(i);
            const auto &old = observed[i];
            if (observedReady && (slot.frequency != old.frequency || slot.enter != old.enter ||
                                  slot.exit != old.exit || gain != observedGain)) {
                JsonDocument doc(&jsonAllocator);
                slotFields(doc.to<JsonObject>(), i);
                doc["gain"] = gain;
                doc["persisted"] = true;
                publish(SLOT, doc);
            }
            observed[i] = slot;
        }
        observedReady = true;
        observedGain = gain;
    }
    const int64_t clock = esp_timer_get_time();
    auto due = [clock](const Subscription &sub) {
        return sub.hz && (sub.mask & 1) && clock - sub.last >= 1000000 / sub.hz;
    };
    bool sample = sse.count() && due(httpStream);
    for (auto &entry : streams) {
        sendReplay(entry.first, entry.second);
        sendSamples(entry.first, entry.second);
        sample |= due(entry.second);
    }
    if (!sample)
        return;
    C5Peak peaks[8]{};
    uint8_t mask = 0;
    for (int i = 0; i < nodes(); ++i) {
        if (nodes() == 8 && multi) {
            peaks[i] = multi->takeV1Peak(i);
            if (multi->signalInside(i))
                mask |= 1 << i;
        } else {
            portENTER_CRITICAL(&rxMux);
            peaks[i] = rxBucket;
            rxBucket = {};
            portEXIT_CRITICAL(&rxMux);
            if (rxInside)
                mask = 1;
        }
    }
    int64_t now = esp_timer_get_time();
    if (sse.count())
        stream(httpStream, 0, peaks, mask, now);
    for (auto &entry : streams) {
        stream(entry.second, entry.first, peaks, mask, now);
    }
}
void begin(AsyncWebServer &server, Config *config, LapTimer *lapTimer, C5MultiPilot *receiver,
           EventDirector *events, C5Link *link, BatteryMonitor *battery, RaceHistory *history,
           Storage *storage, EffectHandler effects) {
    conf = config;
    timer = lapTimer;
    multi = receiver;
    receiverLink = link;
    boardBattery = battery;
    effectHandler = effects;
    scanSampleMs = millis();
    scanSampleRecords = link ? link->scanRecords() : 0;
    raceState = timer->isRaceRunning() ? "running" : "idle";
    if (!ring) {
        ring = static_cast<Record *>(heap_caps_calloc(RingCapacity, sizeof(Record), MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT));
        if (!ring) ring = static_cast<Record *>(calloc(RingCapacity, sizeof(Record)));
    }
    if (!rhRing) {
        rhRing = static_cast<RhRecord *>(heap_caps_calloc(RingCapacity, sizeof(RhRecord), MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT));
        if (!rhRing) rhRing = static_cast<RhRecord *>(calloc(RingCapacity, sizeof(RhRecord)));
    }
    if (!samples) {
        sampleCapacity = 256;
        samples = static_cast<SampleRow *>(heap_caps_calloc(sampleCapacity, sizeof(SampleRow), MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT));
        if (!samples) {
            sampleCapacity = 64;
            samples = static_cast<SampleRow *>(calloc(sampleCapacity, sizeof(SampleRow)));
        }
    }
    if (!spectrum.values) {
        spectrum.values = static_cast<uint16_t *>(heap_caps_calloc(MaxSpectrumBins, sizeof(uint16_t), MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT));
        if (!spectrum.values) spectrum.values = static_cast<uint16_t *>(calloc(MaxSpectrumBins, sizeof(uint16_t)));
    }
    connections = xQueueCreate(16, sizeof(uint32_t));
    director = events;
    rxQueue = xQueueCreate(32, sizeof(RxRecord));
    if (rxQueue)
        timer->observeSamples(rxSample);
    snprintf(boot, sizeof(boot), "%08lx", (unsigned long)esp_random());
    snprintf(uid, sizeof(uid), "%012llx", ESP.getEfuseMac());
    snprintf(gate, sizeof(gate), "fpvgate-%s", uid);
    ws.onEvent(socketEvent);
    server.addHandler(&ws);
    sse.onConnect([](AsyncEventSourceClient *c) {
        Lock lock(mutex);
        refresh();
        c->send(hello(), "hello");
    });
    server.addHandler(&sse);
    server.on("/api/v1/race", HTTP_GET, [](AsyncWebServerRequest *request) {
        Lock lock(mutex);
        JsonDocument doc(&jsonAllocator);
        doc["state"] = raceState;
        doc["elapsedMs"] = timer->getElapsedRaceTimeMs();
        doc["maxLaps"] = conf->getMaxLaps();
        doc["timeLimitS"] = conf->getMaxHeatTime30s() * 30;
        heat(doc.as<JsonObject>());
        doc["heatStep"] = doc["activeStep"];
        auto slots = doc["slots"].to<JsonArray>();
        std::vector<uint32_t> single;
        if (nodes() == 1)
            timer->getLapTimesForSave(single);
        for (int i = 0; i < nodes(); ++i) {
            auto slot = slots.add<JsonObject>();
            slot["slot"] = i;
            auto laps = slot["laps"].to<JsonArray>();
            uint32_t times[C5MultiPilot::MAX_RACE_LAPS];
            const bool c5 = nodes() == 8;
            const size_t count =
                c5 && multi ? multi->copyLaps(i, times, C5MultiPilot::MAX_RACE_LAPS) : single.size();
            uint32_t best = 0, last = 0;
            // [0] is Gate 1 on every receiver: not a lap, so never listed.
            for (size_t n = 1; n < count; ++n) {
                last = c5 ? times[n] : single[n];
                laps.add(last);
                if (!best || last < best)
                    best = last;
            }
            slot["bestLapMs"] = best;
            slot["lastLapMs"] = last;
        }
        request->send(200, "application/json", encode(doc));
    });
    server.on("/api/v1/diagnostics", HTTP_GET, [link, battery](AsyncWebServerRequest *request) {
        Lock lock(mutex);
        JsonDocument doc(&jsonAllocator);
        health(doc);
        doc["scanRecords"] = link ? link->scanRecords() : 0;
        doc["scanRateHz"] = scanRateHz;
        if (link) {
            doc["uartErrors"]["frame"] = link->uartFrameErrors();
            doc["uartErrors"]["parity"] = link->uartParityErrors();
        }
        doc["passCounts"]["latestSeq"] = latest.load();
        doc["passCounts"]["c5QueueFull"] = multi ? multi->passQueueFull() : 0;
        doc["batteryV"] = battery ? battery->getBatteryVoltage() / 10.0f : 0.0f;
        doc["heapFree"] = ESP.getFreeHeap();
        doc["uptimeS"] = esp_timer_get_time() / 1000000;
        doc["linkedClients"]["ws"] = streams.size();
        doc["linkedClients"]["sse"] = sse.count();
        doc["linkedClients"]["lease"] = linked();
        request->send(200, "application/json", encode(doc));
    });
    server.on("/api/v1/event", HTTP_GET, [storage](AsyncWebServerRequest *request) {
        const auto lease = director ? director->readLease() : nullptr;
        if (!lease) {
            request->send(503, "application/json", "{\"error\":\"event storage busy or recovery required\"}");
            return;
        }
        size_t length = 0;
        if (!storage->fileSize(EventDirector::PATH, length) || !length) {
            request->send(404, "application/json", "{\"error\":\"no event\"}");
            return;
        }
        const String prefix = String("{\"schemaVersion\":1,\"gateId\":\"") + gate + "\",\"event\":";
        request->send(request->beginResponse(
            "application/json", prefix.length() + length + 1,
            [storage, lease, prefix, length](uint8_t *buffer, size_t max, size_t index) -> size_t {
                if (index < prefix.length()) {
                    const size_t count = std::min(max, size_t(prefix.length()) - index);
                    memcpy(buffer, prefix.c_str() + index, count);
                    return count;
                }
                index -= prefix.length();
                if (index < length)
                    return storage->readBinaryRange(EventDirector::PATH, index, buffer,
                                                    std::min(max, length - index));
                if (index == length && max) {
                    *buffer = '}';
                    return 1;
                }
                return 0;
            }));
    });
    server
        .on("/api/v1/traces", HTTP_GET,
            [history](AsyncWebServerRequest *request) {
                JsonDocument doc(&jsonAllocator);
                doc["schemaVersion"] = 1;
                doc["gateId"] = gate;
                if (!history->writeTraceIndex(doc["traces"].to<JsonArray>()) || doc.overflowed()) {
                    request->send(503, "application/json", "{\"error\":\"trace index unavailable\"}");
                    return;
                }
                request->send(200, "application/json", encode(doc));
            })
        .setFilter([](AsyncWebServerRequest *request) { return request->url() == "/api/v1/traces"; });
    server.on("/api/v1/info", HTTP_GET, info);
    server.on("/api/v1/clock", HTTP_GET, [](AsyncWebServerRequest *r) {
        Lock lock(mutex);
        refresh();
        JsonDocument doc(&jsonAllocator);
        clockFields(doc);
        r->send(200, "application/json", encode(doc));
    });
    server.on("/api/rh/passes", HTTP_GET, [](AsyncWebServerRequest *r) {
        String param = r->hasParam("since") ? r->getParam("since")->value() : String("0");
        uint64_t since = strtoull(param.c_str(), nullptr, 10);
        if (!param.length() || strspn(param.c_str(), "0123456789") != param.length() || since > UINT32_MAX) {
            r->send(400, "application/json", "{\"error\":\"invalid since parameter\"}");
            return;
        }
        Lock lock(mutex);
        if (!rhRing) {
            r->send(503, "application/json", "{\"error\":\"pass replay unavailable\"}");
            return;
        }
        const uint32_t oldest = rhLatest - std::min(rhLatest, RingCapacity);
        JsonDocument doc(&jsonAllocator);
        doc["bootId"] = boot;
        doc["latestSeq"] = rhLatest;
        doc["truncated"] = since < oldest;
        auto passes = doc["passes"].to<JsonArray>();
        for (uint32_t i = std::max(static_cast<uint32_t>(since), oldest); i < rhLatest; ++i) {
            const RhRecord &pass = rhRing[i % RingCapacity];
            auto entry = passes.add<JsonObject>();
            entry["seq"] = i + 1;
            entry["node"] = pass.node;
            entry["us"] = pass.us;
            entry["peak"] = pass.peak;
            if (pass.rawPeak >= 0) entry["rawPeak"] = pass.rawPeak;
            if (pass.levelUs >= 0) entry["levelUs"] = pass.levelUs;
        }
        if (doc.overflowed()) {
            r->send(503, "application/json", "{\"error\":\"pass replay response too large\"}");
            return;
        }
        r->send(200, "application/json", encode(doc));
    });
    server.on("/api/v1/passes", HTTP_GET, [](AsyncWebServerRequest *r) {
        Lock lock(mutex);
        String param = r->hasParam("since") ? r->getParam("since")->value() : String("0");
        uint64_t seq = strtoull(param.c_str(), nullptr, 10);
        if (!param.length() || strspn(param.c_str(), "0123456789") != param.length() || seq > UINT32_MAX) {
            r->send(400, "application/json", "{\"error\":\"invalid since parameter\"}");
            return;
        }
        JsonDocument doc(&jsonAllocator);
        doc["latestSeq"] = latest.load();
        doc["bootId"] = boot;
        doc["truncated"] = truncated(seq);
        auto arr = doc["passes"].to<JsonArray>();
        replay(seq, [&](const Record &rec) { fields(arr.add<JsonObject>(), rec); });
        if (doc.overflowed()) {
            r->send(503, "application/json", "{\"error\":\"pass replay response too large\"}");
            return;
        }
        r->send(200, "application/json", encode(doc));
    });
    for (int i = -1; i < 8; ++i) {
        String path = "/api/v1/slots";
        if (i >= 0)
            path += "/" + String(i);
        auto handler =
            new AsyncCallbackJsonWebHandler(path, [i](AsyncWebServerRequest *r, JsonVariant &json) {
                Lock lock(mutex);
                int status = slotUpdate(json, i);
                r->send(status, "application/json",
                        status == 503   ? "{\"error\":\"configuration write failed\"}"
                        : status == 200 ? "{\"ok\":true}"
                                        : "{\"error\":\"invalid slot configuration\"}");
            });
        handler->setFilter([path](AsyncWebServerRequest *r) { return r->url() == path; });
        handler->setMethod(HTTP_POST);
        server.addHandler(handler);
    }
    auto test = new AsyncCallbackJsonWebHandler("/api/v1/passes/test", [](AsyncWebServerRequest *r,
                                                                          JsonVariant &json) {
        Lock lock(mutex);
        if (!json["slot"].is<uint8_t>() || json["slot"].as<int>() >= nodes() || !json["peak"].is<uint8_t>()) {
            r->send(400, "application/json", "{\"error\":\"invalid slot or peak\"}");
            return;
        }
        uint8_t i = json["slot"], level = json["peak"];
        auto slot = conf->timingSlot(i);
        uint16_t peak = nodes() == 8 ? level * 4 : level;
        uint32_t us = micros();
        edge({i, slot.enter, true, us, peak, peak, slot.frequency});
        pass({i, us, us, peak, us, us, slot.frequency, UINT16_MAX});
        edge({i, slot.exit, false, us, 0, peak, slot.frequency});
        r->send(200, "application/json", "{\"ok\":true}");
    });
    test->setMethod(HTTP_POST);
    server.addHandler(test);
}
} // namespace ApiV1
