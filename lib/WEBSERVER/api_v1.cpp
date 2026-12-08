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
#include <atomic>
#include <mutex>
#include <map>

namespace ApiV1 {
namespace {
AsyncWebSocket ws("/api/v1/ws");
AsyncEventSource sse("/api/v1/events");
Config *conf;
LapTimer *timer;
C5MultiPilot *multi;
C5Link *receiverLink;
uint32_t scanRateHz, scanSampleMs, scanSampleRecords;
EventDirector *director;
Config::TimingSlot observed[8]{};
uint8_t observedGain;
bool observedReady;
uint32_t checkedSlots;

char boot[9], gate[24];
HistorySnapshotAllocator jsonAllocator;
std::recursive_mutex mutex;
using Lock = std::lock_guard<std::recursive_mutex>;
std::atomic<uint32_t> leaseMs{0};
std::atomic<uint32_t> latest{0};
QueueHandle_t connections;
const char *raceState = "idle";
enum Kind { RSSI, ENTER, EXIT, PASS, RACE, SLOT };
const char *const names[] = {"rssi", "enter", "exit", "pass", "race", "slot"};
struct Subscription {
    uint8_t hz = 30, mask = 63;
    int64_t last = 0;
    String command;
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
Record ring[64];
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
    JsonDocument doc;
    clockFields(doc);
    doc["type"] = "hello";
    doc["schemaVersion"] = 1;
    doc["gateId"] = gate;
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
}
void edge(const C5EdgeEvent &e) {
    JsonDocument doc;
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
        rec.crossing = {0, peak.middleUs(), peak.middleUs(), peak.value, enterUs, exitUs, frequency};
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
        const Record &r = ring[(latest - count + i) % 64];
        if (r.seq > since)
            emit(r);
    }
}
void socketEvent(AsyncWebSocket *, AsyncWebSocketClient *client, AwsEventType type, void *arg, uint8_t *data,
                 size_t len) {
    auto id = client->id();
    if (type == WS_EVT_CONNECT) {
        if (!connections || xQueueSend(connections, &id, 0) != pdTRUE) {
            client->close(1013);
            return;
        }
        refresh();
        client->text(hello());
    } else if (type == WS_EVT_DATA) {
        Lock lock(mutex);
        auto frame = static_cast<AwsFrameInfo *>(arg);
        auto &message = streams[id].command;
        if (frame->opcode == WS_TEXT && frame->index == 0)
            message = "";
        if ((frame->opcode != WS_TEXT && frame->opcode != WS_CONTINUATION) || message.length() + len > 1024) {
            client->close(1003);
            return;
        }
        if (len && !message.concat(reinterpret_cast<const char *>(data), len)) {
            client->close(1013);
            return;
        }
        if (!frame->final || frame->index + len != frame->len)
            return;
        JsonDocument cmd, out;
        auto error = deserializeJson(cmd, message);
        message = "";
        if (error) {
            client->close(1007);
            return;
        }
        const String op = cmd["op"] | "";
        if (op == "ping") {
            refresh();
            clockFields(out);
            out["type"] = "pong";
            out["t"] = cmd["t"];
        } else if (op == "replay" && cmd["since"].is<uint32_t>()) {
            uint32_t since = cmd["since"];
            auto &sub = streams[id];
            sub.replaying = true;
            sub.lost = truncated(since);
            sub.replayLast = latest.load();
            sub.replayNext = sub.lost ? sub.replayLast - 63 : std::min(since, sub.replayLast) + 1;
            return;
        } else if (op == "subscribe") {
            auto &sub = streams[id];
            int hz = cmd["rssiHz"] | int(sub.hz);
            unsigned mask = sub.mask;
            bool valid = hz >= 0 && hz <= 50 && (!cmd["rssiHz"].is<JsonVariant>() || cmd["rssiHz"].is<int>());
            if (cmd["events"].is<JsonVariant>()) {
                mask = 0;
                valid &= cmd["events"].is<JsonArray>();
                for (JsonVariant event : cmd["events"].as<JsonArray>()) {
                    unsigned bit = 0;
                    for (; bit < 6 && event != names[bit]; ++bit) {
                    }
                    valid &= bit < 6;
                    mask |= 1 << bit;
                }
            }
            if (valid) {
                if (!hz || !(mask & 1))
                    for (auto &peak : sub.peaks)
                        peak = {};
                sub.mask = mask;
                sub.hz = hz;
                return;
            }
            out["type"] = "error";
        } else
            out["type"] = "error";
        client->text(encode(out));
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
    if (now - sub.last < 1000000 / sub.hz || (id ? !ws.availableForWrite(id) : sse.avgPacketsWaiting() > 4))
        return;
    JsonDocument doc;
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
    if (!sub.replaying)
        return;
    while (sub.replayNext <= sub.replayLast && ws.availableForWrite(id)) {
        const Record &record = ring[(sub.replayNext - 1) % 64];
        if (record.seq != sub.replayNext) {
            sub.lost = true;
            ++sub.replayNext;
            continue;
        }
        JsonDocument doc;
        fields(doc.to<JsonObject>(), record);
        if (!ws.text(id, encode(doc)))
            return;
        ++sub.replayNext;
    }
    if (sub.replayNext > sub.replayLast && ws.availableForWrite(id)) {
        JsonDocument doc;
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
    JsonDocument doc;
    clockFields(doc);
    doc["schemaVersion"] = 1;
    doc["gateId"] = gate;
    doc["hostname"] = "fpvgate.local";
    doc["version"] = FPVGATE_VERSION_STRING();
    doc["board"] = FPVGATE_BOARD_ID;
    for (auto name : {"ws", "sse", "passes", "edges", "rssi", "replay", "volatileSlots", "raceResults", "raceControl", "eventDirector", "diagnostics", "traces"})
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
    if (body["gain"].is<JsonVariant>())
        conf->applyTimingGain(body["gain"], persist);
    bool gainChanged = body["gain"].is<JsonVariant>() && observedGain != conf->getC5Gain();
    observedGain = conf->getC5Gain();
    for (int i = 0; i < nodes(); ++i)
        if (mask & (1 << i))
            conf->applyTimingSlot(i, slots[i], persist);
    const bool saved = persist && conf->write();
    for (int i = 0; i < nodes(); ++i)
        if (gainChanged || (mask & (1 << i))) {
            observed[i] = conf->timingSlot(i);
            JsonDocument event;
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
    ring[(latest - 1) % 64] = record;
    JsonDocument doc;
    fields(doc.to<JsonObject>(), record);
    publish(PASS, doc);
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
    JsonDocument doc;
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
                JsonDocument doc;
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
           EventDirector *events, C5Link *link, BatteryMonitor *battery, RaceHistory *history, Storage *storage) {
    conf = config;
    timer = lapTimer;
    multi = receiver;
    receiverLink = link;
    scanSampleMs = millis();
    scanSampleRecords = link ? link->scanRecords() : 0;
    raceState = timer->isRaceRunning() ? "running" : "idle";
    connections = xQueueCreate(16, sizeof(uint32_t));
    director = events;
    rxQueue = xQueueCreate(32, sizeof(RxRecord));
    if (rxQueue)
        timer->observeSamples(rxSample);
    snprintf(boot, sizeof(boot), "%08lx", (unsigned long)esp_random());
    snprintf(gate, sizeof(gate), "fpvgate-%012llx", ESP.getEfuseMac());
    ws.onEvent(socketEvent);
    server.addHandler(&ws);
    sse.onConnect([](AsyncEventSourceClient *c) {
        Lock lock(mutex);
        refresh();
        c->send(hello(), "hello");
    });
    server.addHandler(&sse);
    server.on("/api/v1/race", HTTP_GET, [](AsyncWebServerRequest* request) {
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
        if (nodes() == 1) timer->getLapTimesForSave(single);
        for (int i = 0; i < nodes(); ++i) {
            auto slot = slots.add<JsonObject>();
            slot["slot"] = i;
            auto laps = slot["laps"].to<JsonArray>();
            uint32_t times[C5MultiPilot::MAX_RACE_LAPS];
            const bool c5 = nodes() == 8;
            const size_t count = c5 && multi ? multi->copyLaps(i, times, C5MultiPilot::MAX_RACE_LAPS)
                                           : single.size();
            uint32_t best = 0, last = 0;
            for (size_t n = c5 ? 1 : 0; n < count; ++n) {
                last = c5 ? times[n] : single[n];
                laps.add(last);
                if (!best || last < best) best = last;
            }
            slot["bestLapMs"] = best;
            slot["lastLapMs"] = last;
        }
        request->send(200, "application/json", encode(doc));
    });
    server.on("/api/v1/diagnostics", HTTP_GET, [link,battery](AsyncWebServerRequest* request) {
        Lock lock(mutex);
        JsonDocument doc;
        doc["c5Online"] = link && link->online(millis());
        doc["c5Version"] = link ? link->version() : "";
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
    server.on("/api/v1/event", HTTP_GET, [storage](AsyncWebServerRequest* request) {
        const auto lease = director ? director->readLease() : nullptr;
        if (!lease) { request->send(503); return; }
        size_t length = 0;
        if (!storage->fileSize(EventDirector::PATH, length) || !length) { request->send(404); return; }
        const String prefix = String("{\"schemaVersion\":1,\"gateId\":\"") + gate + "\",\"event\":";
        request->send(request->beginResponse("application/json", prefix.length() + length + 1,
            [storage,lease,prefix,length](uint8_t* buffer, size_t max, size_t index) -> size_t {
                if (index < prefix.length()) {
                    const size_t count = std::min(max, size_t(prefix.length()) - index);
                    memcpy(buffer, prefix.c_str() + index, count);
                    return count;
                }
                index -= prefix.length();
                if (index < length)
                    return storage->readBinaryRange(EventDirector::PATH, index, buffer, std::min(max, length-index));
                if (index == length && max) { *buffer = '}'; return 1; }
                return 0;
            }));
    });
    server.on("/api/v1/traces", HTTP_GET, [history](AsyncWebServerRequest* request) {
        JsonDocument doc(&jsonAllocator);
        doc["schemaVersion"] = 1;
        doc["gateId"] = gate;
        if (!history->writeTraceIndex(doc["traces"].to<JsonArray>()) || doc.overflowed()) {
            request->send(503);
            return;
        }
        request->send(200, "application/json", encode(doc));
    }).setFilter([](AsyncWebServerRequest* request) { return request->url() == "/api/v1/traces"; });
    server.on("/api/v1/info", HTTP_GET, info);
    server.on("/api/v1/clock", HTTP_GET, [](AsyncWebServerRequest *r) {
        Lock lock(mutex);
        refresh();
        JsonDocument doc;
        clockFields(doc);
        r->send(200, "application/json", encode(doc));
    });
    server.on("/api/v1/passes", HTTP_GET, [](AsyncWebServerRequest *r) {
        Lock lock(mutex);
        String param = r->hasParam("since") ? r->getParam("since")->value() : String("0");
        uint64_t seq = strtoull(param.c_str(), nullptr, 10);
        if (!param.length() || strspn(param.c_str(), "0123456789") != param.length() || seq > UINT32_MAX) {
            r->send(400);
            return;
        }
        JsonDocument doc(&jsonAllocator);
        doc["latestSeq"] = latest.load();
        doc["bootId"] = boot;
        doc["truncated"] = truncated(seq);
        auto arr = doc["passes"].to<JsonArray>();
        replay(seq, [&](const Record &rec) { fields(arr.add<JsonObject>(), rec); });
        if (doc.overflowed()) {
            r->send(503);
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
            r->send(400);
            return;
        }
        uint8_t i = json["slot"], level = json["peak"];
        auto slot = conf->timingSlot(i);
        uint16_t peak = nodes() == 8 ? level * 4 : level;
        uint32_t us = micros();
        edge({i, slot.enter, true, us, peak, peak, slot.frequency});
        pass({i, us, us, peak, us, us, slot.frequency});
        edge({i, slot.exit, false, us, 0, peak, slot.frequency});
        r->send(200, "application/json", "{\"ok\":true}");
    });
    test->setMethod(HTTP_POST);
    server.addHandler(test);
}
} // namespace ApiV1
