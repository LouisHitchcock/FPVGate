#include <esp_task_wdt.h>
#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>
#include "c5profile.h"
#include "driver/uart.h"
#include "webserver.h"
#include "api_v1.h"
#include "elrs_backpack.h"
#include <esp_ota_ops.h>
#include <esp_partition.h>
#include <esp_timer.h>
#include <soc/gpio_reg.h>
#include <soc/gpio_sig_map.h>
#include <soc/gpio_periph.h>
#include <soc/io_mux_reg.h>
#include <soc/uart_reg.h>
#include <soc/rtc_io_reg.h>
#include <soc/rtc_cntl_reg.h>
#include <soc/sens_reg.h>
#include <soc/apb_saradc_reg.h>
#include "driver/gpio.h"
#include "driver/rtc_io.h"
#include <esp_core_dump.h>
#include "logring.h"
#ifdef FPVGATE_ETH_W5500
#include "ethnet.h"
#endif
#ifdef FPVGATE_USB_NET
#include "usbnet.h"
#endif
#include "version.h"
#include "race_rssi_recorder.h"
#include "history_snapshot.h"
#include <ElegantOTA.h>
#include <Update.h>

#include <DNSServer.h>
#include <ESPmDNS.h>
#include <LittleFS.h>
#include <lwip/priv/tcpip_priv.h>
#include <lwip/tcp.h>
#include <mbedtls/sha256.h>
#include <esp_wifi.h>
#include "gate_wifi.h"
#include <memory>
#include <array>
#include <vector>

#include "devicefinder.h"
#include "debug.h"
#include "storage.h"  // webAssetExists(): assets ship gzipped, see gzip_assets.py
#include "asset_manifest.h"
#include <esp_heap_caps.h>

namespace {
// Serves a streamed response from one file in large blocks. The async server
// asks for about one TCP segment per callback, and each readBinaryRange()
// opens, seeks and closes the file under the SD lock; in a /races folder with
// many races that open dominates, so a 32 KB RSSI trace took ~20 opens and
// several seconds. One block read covers many callbacks. The block lives in
// PSRAM where the board has it; without PSRAM a small internal block still
// cuts the opens, and if neither allocation succeeds it reads directly.
class ReadAhead {
   public:
    ReadAhead(Storage* storage, const String& path) : storage_(storage), path_(path) {
        buffer_ = static_cast<uint8_t*>(heap_caps_malloc(kPsramBlock, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT));
        capacity_ = buffer_ ? kPsramBlock : 0;
        if (!buffer_) {
            buffer_ = static_cast<uint8_t*>(heap_caps_malloc(kInternalBlock, MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT));
            capacity_ = buffer_ ? kInternalBlock : 0;
        }
    }
    ~ReadAhead() { heap_caps_free(buffer_); }

    // Reads the first block and the file size in one open. Returns false when
    // the file cannot be read or nothing could be buffered.
    bool prime(size_t& fileSize) {
        if (!buffer_) return false;
        start_ = 0;
        count_ = storage_->readBinaryRange(path_, 0, buffer_, capacity_, &fileSize);
        return count_ > 0;
    }
    const uint8_t* head() const { return buffer_; }
    ReadAhead(const ReadAhead&) = delete;
    ReadAhead& operator=(const ReadAhead&) = delete;

    size_t read(size_t offset, uint8_t* out, size_t len) {
        if (!buffer_) return storage_->readBinaryRange(path_, offset, out, len);
        if (offset < start_ || offset >= start_ + count_) {
            start_ = offset;
            count_ = storage_->readBinaryRange(path_, offset, buffer_, capacity_);
            if (!count_) return 0;
        }
        const size_t take = std::min(len, start_ + count_ - offset);
        memcpy(out, buffer_ + (offset - start_), take);
        return take;
    }

   private:
    static constexpr size_t kPsramBlock = 32 * 1024;
    static constexpr size_t kInternalBlock = 4 * 1024;
    Storage* storage_;
    String path_;
    uint8_t* buffer_ = nullptr;
    size_t capacity_ = 0, start_ = 0, count_ = 0;
};
}  // namespace

#ifdef HAS_RGB_LED
#include "rgbled.h"
extern RgbLed* g_rgbLed;
#endif
#ifdef HAS_I2S_AUDIO
#include "audio.h"
extern AudioAnnouncer* g_audioAnnouncer;
#endif

#ifdef HAS_SD_CARD_SUPPORT
#include <SD.h>
#endif

// Global storage pointer for static functions
static GateWifi::Radio radioPolicy;
static Storage* g_storage = nullptr;
static Config* g_config = nullptr;
// JSON is task-owned CPU data; use external RAM where present so live status
// serialization does not compete with lwIP's internal-only packet buffers.
static HistorySnapshotAllocator webJsonAllocator;

static const uint8_t DNS_PORT = 53;
static IPAddress netMsk(255, 255, 255, 0);
static DNSServer dnsServer;
static IPAddress ipAddress;
static AsyncWebServer server(80);
static AsyncEventSource events("/events");
// The RotorHazard plugin's own stream: passes and RSSI only. On /events it
// also got the browser's C5 diagnostics, several times its own traffic, which
// on USB networking (full speed, a few hundred KB/s) crowded out the rest.
static AsyncEventSource rhEvents("/api/rh/events");

// Hostname is always fpvgate.local (timerNumber-based hostnames removed for iOS compatibility)
static char wifi_hostname[16] = "fpvgate";
static const char *wifi_ap_ssid_prefix = "FPVGate";
static const char *wifi_ap_password = "fpvgate1";
static const char *wifi_ap_address = "192.168.4.1";
String wifi_ap_ssid;

static wifi_mode_t effectiveWifiModeForRole(bool primaryAp, Config* /*cfg*/) {
    // ESP-NOW to an ELRS backpack needs the station interface as well.
    return primaryAp ? (elrsBackpack.enabled() ? WIFI_AP_STA : WIFI_AP) : WIFI_STA;
}

bool Webserver::networkLocked() const {
    if (timer && timer->isRaceRunning()) return true;
    if (!c5RaceControl) return false;
    const auto state = c5RaceControl->status();
    return state.running || state.busy;
}

// Event templates: the plan of an event (formats, groups, heat order, node
// layout) without pilots or results, kept on the SD card so a club can reuse
// it. Plain names map straight to file names, so they show as they are on
// the card and need no index.
static constexpr const char* TEMPLATE_DIR = "/event-templates";
static constexpr const char* TEMPLATE_UPLOAD = "/event-templates/upload.tmp";
static constexpr size_t TEMPLATE_MAX_BYTES = 64u * 1024u;
static constexpr size_t TEMPLATE_MAX_COUNT = 50;

static bool validTemplateName(const String& name) {
    if (name.length() < 1 || name.length() > 40 || name[0] == ' ' || name[name.length() - 1] == ' ') return false;
    for (size_t i = 0; i < name.length(); ++i) {
        const char c = name[i];
        if (!isalnum(static_cast<unsigned char>(c)) && c != ' ' && c != '-' && c != '_') return false;
    }
    return true;
}

static String templatePath(const String& name) { return String(TEMPLATE_DIR) + "/" + name + ".json"; }

// Shared by the body and request handlers of a template save, so a refused
// save reports why. Returns 0 when the save may go ahead.
int Webserver::checkTemplateWrite(AsyncWebServerRequest* request, String& path, const char*& error) {
    const String name = request->hasParam("name") ? request->getParam("name")->value() : String();
    if (!validTemplateName(name)) { error = "Use a name of 1 to 40 letters, numbers, spaces, - or _"; return 400; }
    if (!storage->isSDAvailable()) { error = "Insert an SD card to save templates"; return 503; }
    // Writing to the card can delay lap processing.
    if (networkLocked()) { error = "Stop the race before saving templates"; return 409; }
    if (request->contentLength() == 0 || request->contentLength() > TEMPLATE_MAX_BYTES) { error = "Template is empty or larger than 64 KB"; return 413; }
    path = templatePath(name);
    return 0;
}

// Sponsor logos for the broadcast overlay: transparent PNGs on the SD card,
// named like templates. The overlay loads each one once and keeps it, so the
// card is not read again while a race runs.
static constexpr const char* SPONSOR_DIR = "/sponsors";
static constexpr const char* SPONSOR_UPLOAD = "/sponsors/upload.tmp";
static constexpr size_t SPONSOR_MAX_BYTES = 512u * 1024u;
static constexpr size_t SPONSOR_MAX_COUNT = 12;

static String sponsorPath(const String& name) { return String(SPONSOR_DIR) + "/" + name + ".png"; }

int Webserver::checkSponsorWrite(AsyncWebServerRequest* request, String& path, const char*& error) {
    const String name = request->hasParam("name") ? request->getParam("name")->value() : String();
    if (!validTemplateName(name)) { error = "Use a name of 1 to 40 letters, numbers, spaces, - or _"; return 400; }
    if (!storage->isSDAvailable()) { error = "Insert an SD card to save sponsor logos"; return 503; }
    if (networkLocked()) { error = "Stop the race before changing sponsor logos"; return 409; }
    if (request->contentLength() == 0 || request->contentLength() > SPONSOR_MAX_BYTES) { error = "Logo is empty or larger than 512 KB"; return 413; }
    path = sponsorPath(name);
    return 0;
}

// Custom overlays: the user's own OBS pages, one folder each under /overlays
// on the SD card, served at /custom/<name>/<file>. Files sit directly in the
// folder (no subfolders) and names allow no slashes or leading dots, so a
// request can never reach outside its overlay. A page served from the gate
// can call its API and event stream without any CORS setup.
static constexpr const char* OVERLAY_DIR = "/overlays";
static constexpr const char* OVERLAY_UPLOAD = "/overlays/upload.tmp";
static constexpr size_t OVERLAY_MAX_FILE_BYTES = 1024u * 1024u;
static constexpr size_t OVERLAY_MAX_FILES = 40;
static constexpr size_t OVERLAY_MAX_COUNT = 16;

// Only these types are stored and served; anything else is refused.
static const char* overlayMime(const String& file) {
    static const char* const types[][2] = {
        {".html", "text/html"}, {".htm", "text/html"}, {".css", "text/css"},
        {".js", "application/javascript"}, {".mjs", "application/javascript"}, {".json", "application/json"},
        {".png", "image/png"}, {".jpg", "image/jpeg"}, {".jpeg", "image/jpeg"}, {".gif", "image/gif"},
        {".webp", "image/webp"}, {".svg", "image/svg+xml"}, {".woff", "font/woff"}, {".woff2", "font/woff2"},
        {".ttf", "font/ttf"}, {".otf", "font/otf"}, {".mp3", "audio/mpeg"}, {".wav", "audio/wav"},
        {".ogg", "audio/ogg"}, {".mp4", "video/mp4"}, {".webm", "video/webm"}, {".txt", "text/plain"},
    };
    String lower = file;
    lower.toLowerCase();
    for (const auto& type : types) if (lower.endsWith(type[0])) return type[1];
    return nullptr;
}

static bool validOverlayFile(const String& file) {
    if (file.length() < 1 || file.length() > 64 || !isalnum(static_cast<unsigned char>(file[0]))) return false;
    for (size_t i = 0; i < file.length(); ++i) {
        const char c = file[i];
        if (!isalnum(static_cast<unsigned char>(c)) && c != '.' && c != '-' && c != '_') return false;
    }
    return file.indexOf("..") < 0 && overlayMime(file) != nullptr;
}

static String overlayFolder(const String& name) { return String(OVERLAY_DIR) + "/" + name; }
static String overlayPath(const String& name, const String& file) { return overlayFolder(name) + "/" + file; }

int Webserver::checkOverlayWrite(AsyncWebServerRequest* request, String& path, const char*& error) {
    const String name = request->hasParam("name") ? request->getParam("name")->value() : String();
    const String file = request->hasParam("file") ? request->getParam("file")->value() : String();
    if (!validTemplateName(name)) { error = "Use an overlay name of 1 to 40 letters, numbers, spaces, - or _"; return 400; }
    if (!validOverlayFile(file)) { error = "Unsupported file name or type"; return 400; }
    if (!storage->isSDAvailable()) { error = "Insert an SD card to save overlays"; return 503; }
    if (networkLocked()) { error = "Stop the race before changing overlays"; return 409; }
    if (request->contentLength() == 0 || request->contentLength() > OVERLAY_MAX_FILE_BYTES) { error = "File is empty or larger than 1 MB"; return 413; }
    path = overlayPath(name, file);
    return 0;
}

void Webserver::requestWifiStackReinit() {
    if (networkLocked() || radioPolicy.scanning) return;
    elrsBackpack.stop();
    WiFi.softAPdisconnect(true);
    WiFi.disconnect(true, true);
    wifiMode = WIFI_OFF;
    if (conf->getSsid()[0] == 0) {
        changeMode = WIFI_AP;
    } else {
        changeMode = WIFI_STA;
    }
    changeTimeMs = millis() - WIFI_RECONNECT_TIMEOUT_MS - 1;
    DEBUG("WiFi stack reinit requested\n");
}

// Lowest free internal heap since the last reset of this mark, sampled every
// 2 ms. ESP.getMinFreeHeap() covers the whole uptime and can't be reset, so
// it can't say which load took the heap down. /api/system/info reports it;
// ?resetHeapLow starts a new measurement.
static volatile uint32_t heapLow = UINT32_MAX;

// What was going on at the lowest point below WEB_HEAP_SNAPSHOT_BYTES: the
// sampler flags a new low, and handleWebUpdate() fills the rest in a few ms
// later (the stream counts take locks the timer task shouldn't wait on).
struct LowHeapSnapshot {
    uint32_t free = UINT32_MAX;   // at the low
    uint32_t largest = 0;         // largest free block, just after
    uint32_t atMs = 0;
    int requests = 0;             // HTTP requests in progress (event streams included)
    int files = 0;                // of those, not event streams or /api
    size_t eventClients = 0, eventWaiting = 0;   // /events: clients, avg messages queued
    size_t rhClients = 0, rhWaiting = 0;         // /api/rh/events
    int wifiRssi = 0;
};
static LowHeapSnapshot lowHeap;
static volatile uint32_t lowHeapPending = 0;   // the free value to record, 0 = none
static volatile int activeRequests = 0;
static volatile int activeFiles = 0;

static void sampleHeap(void *) {
    const uint32_t free = heap_caps_get_free_size(MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT);
    if (free < heapLow) heapLow = free;
    if (free < WEB_HEAP_SNAPSHOT_BYTES && free < lowHeap.free && (!lowHeapPending || free < lowHeapPending)) {
        lowHeapPending = free;
    }
}

// The last sign of life from a firmware or filesystem upload. After this long
// without one, a new update may take over.
static volatile uint32_t otaActivityMs = 0;
static constexpr uint32_t OTA_ABANDONED_MS = 15000;

// Requests refused because the heap was nearly gone (/api/system/info).
static volatile uint32_t busyRefusals = 0;

// A response is sent a TCP send buffer at a time (5760 bytes), and that much
// is held three times over until acknowledged: the web server's buffer,
// lwIP's copy, and over Wi-Fi the driver's frames. ~22 KB per file in
// flight, so a browser's six parallel requests ran the XIAO out of heap.
// Only admitted web assets use two segments, avoiding the delayed-ACK pause
// on each single-segment send. Control/API requests retain their original
// one-segment budget: a burst of startup polling must not inflate all TCP
// buffers at once. Uploads (OTA, C5 firmware, events) are unaffected.
struct SendBufferCap {
    struct tcpip_api_call_data call;
    AsyncClient *client;
    uint16_t limit;
};

static err_t applySendBufferCap(struct tcpip_api_call_data *data) {
    // On lwIP's thread, where the connection can't change under us.
    auto *cap = reinterpret_cast<SendBufferCap *>(data);
    tcp_pcb *pcb = cap->client->pcb();
    if (pcb && pcb->snd_buf > cap->limit) pcb->snd_buf = cap->limit;
    return ERR_OK;
}

static void capSendBuffer(AsyncWebServerRequest *request, uint16_t limit) {
    AsyncClient *client = request->client();
    if (!client || !client->pcb()) return;
    SendBufferCap cap = {};
    cap.client = client;
    cap.limit = limit;
    tcpip_api_call(applySendBufferCap, &cap.call);
}

void Webserver::init(Config *config, LapTimer *lapTimer, BatteryMonitor *batMonitor, Buzzer *buzzer, Led *l, RaceHistory *raceHist, Storage *stor, SelfTest *test, RX5808 *rx5808, TrackManager *trackMgr, WebhookManager *webhookMgr) {
    esp_timer_create_args_t heapTimer = {};
    heapTimer.callback = sampleHeap;
    heapTimer.name = "heapLow";
    esp_timer_handle_t heapTimerHandle = nullptr;
    if (esp_timer_create(&heapTimer, &heapTimerHandle) == ESP_OK) esp_timer_start_periodic(heapTimerHandle, 2000);

    ipAddress.fromString(wifi_ap_address);

    conf = config;
    g_config = config;  // Set global pointer for static functions
    timer = lapTimer;
    monitor = batMonitor;
    buz = buzzer;
    led = l;
    history = raceHist;
    storage = stor;
    g_storage = stor;  // Set global pointer for static functions
    selftest = test;
    
    // Hostname is always fpvgate.local
    strcpy(wifi_hostname, "fpvgate");
    gateSync_.begin(conf, wifi_hostname);
    DEBUG("Hostname: %s.local\n", wifi_hostname);
    rx = rx5808;
    trackManager = trackMgr;
    webhooks = webhookMgr;
    transportMgr = nullptr;

    wifi_ap_ssid = String(wifi_ap_ssid_prefix) + "_" + WiFi.macAddress().substring(WiFi.macAddress().length() - 6);
    wifi_ap_ssid.replace(":", "");
    DEBUG("WiFi AP SSID configured: %s\n", wifi_ap_ssid.c_str());

    WiFi.persistent(false);
    WiFi.disconnect();
    WiFi.mode(WIFI_OFF);
    ntfy_.begin();
    radioPolicy.listen();
    if (conf->getSsid()[0] == 0) {
        changeMode = WIFI_AP;
    } else {
        changeMode = WIFI_STA;
    }
    changeTimeMs = millis();
    lastStatus = WL_DISCONNECTED;
}

void Webserver::setTransportManager(TransportManager *tm) {
    transportMgr = tm;
}

void Webserver::setC5Receiver(C5Link *link, C5MultiPilot *multiPilot) {
    c5Link = link;
    c5MultiPilot = multiPilot;
}

void Webserver::recheckWifiMode() {
    // Re-evaluate WiFi mode based on current config
    // Called after config is restored from SD backup
    if (wifiMode == WIFI_AP && conf->getSsid()[0] != 0) {
        // Config now has SSID but we're in AP mode - switch to STA
        DEBUG("Config has SSID, switching from AP to STA mode\n");
        changeMode = WIFI_STA;
        changeTimeMs = millis();
    }
}

// TransportInterface implementation
void Webserver::sendLapEvent(uint32_t lapTimeMs) {
    if (!servicesStarted) return;
    char buf[16];
    snprintf(buf, sizeof(buf), "%u", lapTimeMs);
    events.send(buf, "lap");
}

// Live RSSI and status are superseded within 50-200 ms. While a stream's
// clients already have messages waiting (a busy network), skip them rather
// than queue more: AsyncEventSource keeps up to 32 copies per client, and
// three streams backed up behind page loads took the XIAO's heap to ~3 KB.
// Passes, laps, race state and config notices always go out.
static bool streamBusy(AsyncEventSource &stream) {
    return stream.count() && stream.avgPacketsWaiting() > WEB_SSE_BACKLOG;
}

void Webserver::sendRssiEvent(uint8_t rssi) {
    if (!servicesStarted || streamBusy(events)) return;
    char buf[16];
    snprintf(buf, sizeof(buf), "%u", rssi);
    events.send(buf, "rssi");
}

void Webserver::sendRaceStateEvent(const char* state) {
    ApiV1::race(state);
    if (!servicesStarted) {
        DEBUG("[SSE] sendRaceStateEvent SKIPPED (services not started)\n");
        return;
    }
    const int n = events.count();
    if (n > 0) {
        DEBUG("[SSE] sendRaceStateEvent: '%s' to %d client(s)\n", state, n);
    }
    events.send(state, "raceState");
}

void Webserver::sendSlaveLapEvent(uint32_t lapTimeMs, const char* pilotName, const char* pilotPhonetic, uint32_t pilotColor, const char* slaveHostname) {
    if (!servicesStarted) return;
    
    // Build JSON payload for SSE event
    JsonDocument doc(&webJsonAllocator);
    doc["lapTimeMs"] = lapTimeMs;
    doc["pilotName"] = pilotName;
    doc["pilotPhonetic"] = pilotPhonetic;
    doc["pilotColor"] = pilotColor;
    doc["slaveHostname"] = slaveHostname;
    
    String output;
    serializeJson(doc, output);
    events.send(output.c_str(), "slaveLap");
}

// Both only queue: the sender task does the network work (see gatesync.h).
void Webserver::sendLapToMaster(uint32_t lapTimeMs) {
    gateSync_.lap(lapTimeMs);
}

// Public triggers - called from main loop (core 1)
// Timer actions happen immediately; SSE broadcast is deferred to core 0
// via pendingRaceState, which handleWebUpdate() picks up.
bool Webserver::takeSdMountRetry() {
    if (sdSetup_.active()) return false;
    auto queued = SdRetry::Queued;
    return sdRetry_.compare_exchange_strong(queued, SdRetry::Mounting);
}

const char* Webserver::requestSdRetry() {
    if (sdSetup_.active() || timer->isRaceRunning() || (c5RaceControl && c5RaceControl->status().running) ||
        (c5Link && c5Link->updating())) return "busy";
    auto state = sdRetry_.load();
    while (state != SdRetry::Queued && state != SdRetry::Mounting &&
           !sdRetry_.compare_exchange_weak(state, SdRetry::Queued)) {}
    return "pending";
}

void Webserver::finishSdMountRetry(bool mounted, bool busy) {
    sdRetry_.store(busy ? SdRetry::Busy : mounted ? SdRetry::Mounted : SdRetry::Failed);
}

void Webserver::triggerStart() {
    if (sdRetry_.load() == SdRetry::Mounting || sdSetup_.active()) return;
    if (conf->getReceiverRadio() == 2 && c5RaceControl) {
        c5RaceControl->completeCountdownStart();
        return;
    }
    timer->start();
    gateSync_.command(GateSync::Command::Start);
    pendingRaceState = "started";
}

void Webserver::triggerStop() {
    if (conf->getReceiverRadio() == 2 && c5RaceControl) {
        c5RaceControl->requestStop();
        return;
    }
    timer->stop();
    gateSync_.command(GateSync::Command::Stop);
    pendingRaceState = "stopped";
}

void Webserver::triggerClearLaps() {
    if (conf->getReceiverRadio() == 2 && c5RaceControl) {
        c5RaceControl->requestClear();
        return;
    }
    timer->clearRaceLaps();
    gateSync_.command(GateSync::Command::Clear);
    pendingRaceState = "cleared";
}

void Webserver::soloRaceSaved(uint32_t key, uint32_t timestamp, bool byGate) {
    if (!key) return;
    SoloSave save;
    save.key = key;
    save.timestamp = timestamp;
    save.atMs = millis();
    save.byGate = byGate;
    portENTER_CRITICAL(&soloSaveMux_);
    soloSave_ = save;
    portEXIT_CRITICAL(&soloSaveMux_);
}

void Webserver::soloRaceSaveFailed(uint32_t key) {
    portENTER_CRITICAL(&soloSaveMux_);
    if (soloSave_.key == key) soloSave_ = SoloSave();
    portEXIT_CRITICAL(&soloSaveMux_);
}

Webserver::SoloSave Webserver::soloSave() {
    portENTER_CRITICAL(&soloSaveMux_);
    const SoloSave copy = soloSave_;
    portEXIT_CRITICAL(&soloSaveMux_);
    return copy;
}

void Webserver::triggerConfigUpdated() {
    pendingConfigUpdate = true;
}

bool Webserver::consumePendingLap(uint32_t& lapMs) {
    if (_hasLcdLap) {
        lapMs = _pendingLcdLap;
        _hasLcdLap = false;
        return true;
    }
    return false;
}

bool Webserver::consumePendingClear() {
    if (_pendingLcdClear) {
        _pendingLcdClear = false;
        return true;
    }
    return false;
}

void Webserver::setPendingLcdEvent(PendingLcdEvent ev) {
    if (ev == PendingLcdEvent::Countdown) ApiV1::race("countdown");
    _pendingLcdEvent = ev;
}

Webserver::PendingLcdEvent Webserver::consumePendingLcdEvent() {
    PendingLcdEvent ev = _pendingLcdEvent;
    _pendingLcdEvent = PendingLcdEvent::None;
    return ev;
}

bool Webserver::isConnected() {
    // WiFi transport is always "connected" if services are started
    // Individual clients connect/disconnect via SSE but that's transparent
    return servicesStarted;
}

void Webserver::update(uint32_t currentTimeMs) {
    handleWebUpdate(currentTimeMs);
}

// Called from loop(): LapTimer's crossings are in millis(), which is
// esp_timer's microseconds / 1000 cut to 32 bits.
void Webserver::queueRhPass(uint8_t slot, uint32_t crossingMs, uint8_t peak) {
    const int64_t now = esp_timer_get_time();
    const int64_t us = now - (int64_t)(uint32_t)((uint32_t)(now / 1000) - crossingMs) * 1000;
    portENTER_CRITICAL(&rhPassMux_);
    if (rhPassCount_ < RH_PASS_QUEUE) rhPasses_[rhPassCount_++] = {slot, us, peak};
    else rhPassCounts_.queueFull = rhPassCounts_.queueFull + 1;
    portEXIT_CRITICAL(&rhPassMux_);
}

void Webserver::sendRhPass(bool linked, uint8_t slot, int64_t us, uint8_t peak, int rawPeak, int64_t levelUs) {
    const uint32_t seq = ApiV1::recordRhPass(slot, us, peak, rawPeak, levelUs);
    if (!linked) return;
    char body[128];
    int n = snprintf(body, sizeof(body), "{\"seq\":%lu,\"node\":%u,\"us\":%lld,\"peak\":%u", (unsigned long)seq, slot,
                     (long long)us, peak);
    if (rawPeak >= 0) n += snprintf(body + n, sizeof(body) - n, ",\"rawPeak\":%d", rawPeak);
    if (levelUs >= 0) n += snprintf(body + n, sizeof(body) - n, ",\"levelUs\":%lld", (long long)levelUs);
    snprintf(body + n, sizeof(body) - n, "}");
    const AsyncEventSource::SendStatus status = rhEvents.send(body, "rhPass");
    if (status == AsyncEventSource::ENQUEUED) rhPassCounts_.sent = rhPassCounts_.sent + 1;
    else if (rhEvents.count() == 0) rhPassCounts_.noClient = rhPassCounts_.noClient + 1;
    else rhPassCounts_.discarded = rhPassCounts_.discarded + 1;
}

// Passes as they happen and every node's RSSI 20 times a second, while the
// RotorHazard plugin is linked. C5 RSSI is 0..1023; "rssi" and "peak" are
// 0..255, the scale of the enter and exit levels, and "raw" and "rawPeak"
// carry the full 0..1023 for plugins that show it (rawMax in /api/rh/info).
// A C5 pass's "us" is the middle of its peak at 0..1023 and "levelUs" at
// 0..255; each RSSI message's "us" is when it was taken, and "peakAge" and
// "levelPeakAge" hold, per node, how many us before that the first and last
// samples at its value were, so RotorHazard's history (and Marshal
// recalculation) has each peak at its sample time.
void Webserver::sendRhUpdates(uint32_t currentTimeMs) {
    const bool linked = servicesStarted && rhLinked(currentTimeMs);
    const bool c5 = c5MultiPilot && conf->getReceiverRadio() == 2;
    const bool timing = servicesStarted && (ApiV1::linked() || (c5 && c5MultiPilot->running()));
    // After the first RH heartbeat, retain passes even when its live lease
    // expires. Some installations leave the gate's own race stopped.
    const bool replaying = servicesStarted && rhLinkMs_ != 0 && ApiV1::rhReplayAvailable();
    const bool capture = c5 && (linked || timing || replaying);
    if (c5MultiPilot) c5MultiPilot->setPassStream(capture);
    if (capture) {
        C5Pass pass;
        while (c5MultiPilot->takePass(pass)) {
            if (linked || timing) ApiV1::pass(pass);
            const int64_t now = esp_timer_get_time();
            sendRhPass(linked, pass.pilot, now - (int64_t)(uint32_t)((uint32_t)now - pass.crossingUs), pass.peak / 4,
                       pass.peak, now - (int64_t)(uint32_t)((uint32_t)now - pass.levelUs));
        }
    }
    if (!linked && rhWasLinked_) rhPassCounts_.linkLost = rhPassCounts_.linkLost + 1;
    rhWasLinked_ = linked;
    // Record lap timer crossings and RH test passes for replay.
    RhPass pass;
    while (servicesStarted) {
        portENTER_CRITICAL(&rhPassMux_);
        const bool got = rhPassCount_ > 0;
        if (got) {
            pass = rhPasses_[0];
            for (uint8_t i = 1; i < rhPassCount_; ++i) rhPasses_[i - 1] = rhPasses_[i];
            --rhPassCount_;
        }
        portEXIT_CRITICAL(&rhPassMux_);
        if (!got) break;
        const int rawPeak = c5 ? pass.peak * 4 : -1;
        sendRhPass(linked, pass.slot, pass.us, pass.peak, rawPeak);
        if (!linked) rhPassCounts_.unlinked = rhPassCounts_.unlinked + 1;
    }
    if (!linked) return;
    if ((currentTimeMs - rhRssiSentMs_) < WEB_RH_RSSI_SEND_MS) return;
    // Before the peaks are taken: a skipped message's peaks go in the next.
    if (streamBusy(rhEvents)) return;
    rhRssiSentMs_ = currentTimeMs;
    // Worst case ~500 bytes: 32 ten-digit ages for slots not sampled lately.
    // Static: only parallelTask (8 KB stack) sends these.
    static char body[768];
    int n = snprintf(body, sizeof(body), "{\"rssi\":[");
    uint8_t inside = 0;
    if (c5) {
        // The highest value since the last message, so RotorHazard's RSSI
        // history (and its Marshal page) has every pass's peak, and when it was.
        C5Peak peaks[C5Link::C5_MAX_PILOTS];
        for (uint8_t i = 0; i < C5Link::C5_MAX_PILOTS; ++i) {
            peaks[i] = c5MultiPilot->takeRhPeak(i);
            n += snprintf(body + n, sizeof(body) - n, i ? ",%u" : "%u", peaks[i].level);
            if (c5MultiPilot->inside(i)) inside |= (uint8_t)(1u << i);
        }
        n += snprintf(body + n, sizeof(body) - n, "],\"raw\":[");
        for (uint8_t i = 0; i < C5Link::C5_MAX_PILOTS; ++i)
            n += snprintf(body + n, sizeof(body) - n, i ? ",%u" : "%u", peaks[i].value);
        // update() may collect newer samples while these snapshots are taken.
        // Read the clock afterwards so none of their unsigned ages wrap and
        // make the plugin fall back to message time instead of sample time.
        const int64_t now = esp_timer_get_time();
        const uint32_t nowUs = (uint32_t)now;
        n += snprintf(body + n, sizeof(body) - n, "],\"us\":%lld,\"peakAge\":[", (long long)now);
        for (uint8_t i = 0; i < C5Link::C5_MAX_PILOTS; ++i)
            n += snprintf(body + n, sizeof(body) - n, i ? ",%lu,%lu" : "%lu,%lu",
                          (unsigned long)(nowUs - peaks[i].firstUs), (unsigned long)(nowUs - peaks[i].lastUs));
        n += snprintf(body + n, sizeof(body) - n, "],\"levelPeakAge\":[");
        for (uint8_t i = 0; i < C5Link::C5_MAX_PILOTS; ++i)
            n += snprintf(body + n, sizeof(body) - n, i ? ",%lu,%lu" : "%lu,%lu",
                          (unsigned long)(nowUs - peaks[i].levelFirstUs), (unsigned long)(nowUs - peaks[i].levelLastUs));
    } else if (timer) {
        n += snprintf(body + n, sizeof(body) - n, "%u", timer->getRssi());
    }
    snprintf(body + n, sizeof(body) - n, "],\"in\":%u}", inside);
    rhEvents.send(body, "rhRssi");
}

// One piece of a C5 firmware upload. The image is an ESP-IDF application:
// byte 0 is 0xE9, bytes 12-13 the chip id (ESP32-C5 = 23), and its app
// description starts at byte 32 (magic 0xABCD5432) with the version, which
// FPVGateC5MK sets to "<version>+<board>", at byte 48.
void Webserver::c5ImageChunk(uint8_t *data, size_t len, size_t index, size_t total) {
    static File file;
    static mbedtls_sha256_context sha;
    static uint8_t head[80];
    auto fail = [&](const char *why) {
        if (file) file.close();
        LittleFS.remove(C5_IMAGE_TMP_PATH);
        strlcpy(c5Image_.error, why, sizeof(c5Image_.error));
        c5Image_.ok = false;
    };
    if (index == 0) {
        c5Image_ = C5Image();
        if (c5Link && c5Link->updating()) return fail("A C5 update is running");
        if (total < sizeof(head) || total > C5_IMAGE_MAX_BYTES) return fail("That isn't a C5 firmware file");
        LittleFS.remove(C5_IMAGE_PATH);   // room for the new one
        file = LittleFS.open(C5_IMAGE_TMP_PATH, "w");
        if (!file) return fail("Couldn't store the file");
        mbedtls_sha256_init(&sha);
        mbedtls_sha256_starts(&sha, 0);
    } else if (!file) {
        return;   // already failed
    }
    if (index < sizeof(head)) memcpy(head + index, data, min(len, sizeof(head) - index));
    if (file.write(data, len) != len) return fail("Not enough space for the file");
    mbedtls_sha256_update(&sha, data, len);
    if (index + len < total) return;

    file.close();
    mbedtls_sha256_finish(&sha, c5Image_.sha256);
    mbedtls_sha256_free(&sha);
    uint32_t magic;
    memcpy(&magic, head + 32, 4);
    const uint16_t chip = (uint16_t)(head[12] | head[13] << 8);
    char version[33] = {};
    memcpy(version, head + 48, 32);
    char *plus = strchr(version, '+');
    if (head[0] != 0xE9 || chip != 23 || magic != 0xABCD5432) return fail("That isn't ESP32-C5 firmware");
    if (!plus || !plus[1]) return fail("That firmware doesn't say which C5 board it is for");
    *plus++ = 0;
    if (strlen(plus) >= sizeof(c5Image_.board)) return fail("C5 board name too long");
    if (!LittleFS.rename(C5_IMAGE_TMP_PATH, C5_IMAGE_PATH)) return fail("Couldn't store the file");
    strlcpy(c5Image_.version, version, sizeof(c5Image_.version));
    strlcpy(c5Image_.board, c5HardwareProfile(version, plus), sizeof(c5Image_.board));
    c5Image_.size = (uint32_t)total;
    c5Image_.ok = true;
}

namespace {
enum class ApiEffect : uint8_t { IdentifyOn, IdentifyOff, Countdown, Start, Stop, Clear, Lap };
struct ApiEffectRequest {
    ApiEffect effect;
    bool hasColor;
    uint32_t lapMs;
    uint32_t color;
};
}

bool Webserver::queueApiEffect(const char* command, JsonVariantConst args) {
    ApiEffectRequest request{};
    if (strcmp(command, "identify") == 0) {
        if (!args["on"].is<bool>()) return false;
        request.effect = args["on"].as<bool>() ? ApiEffect::IdentifyOn : ApiEffect::IdentifyOff;
    } else if (strcmp(command, "lap_fx") == 0) {
        if (args["lapMs"].is<JsonVariantConst>() && !args["lapMs"].is<uint32_t>()) return false;
        const int maxNodes = (conf && conf->getReceiverRadio() == 2) ? 8 : 1;
        int slot = -1;
        if (args["slot"].is<JsonVariantConst>()) {
            if (!args["slot"].is<uint8_t>() || args["slot"].as<int>() >= maxNodes) return false;
            slot = args["slot"].as<int>();
        }
        if (args["color"].is<JsonVariantConst>()) {
            const char* color = args["color"].as<const char*>();
            if (!color || color[0] != '#' || strlen(color) != 7 ||
                strspn(color + 1, "0123456789abcdefABCDEF") != 6) {
                return false;
            }
            request.color = strtoul(color + 1, nullptr, 16);
            request.hasColor = true;
        } else if (slot >= 0 && conf) {
            const uint32_t slotColor = conf->timingSlot(slot).color;
            if (slotColor) {
                request.color = slotColor;
                request.hasColor = true;
            }
        }
        request.effect = ApiEffect::Lap;
        request.lapMs = args["lapMs"] | 0u;
    } else {
        const char* state = args["state"] | "";
        if (strcmp(state, "countdown") == 0) request.effect = ApiEffect::Countdown;
        else if (strcmp(state, "running") == 0) request.effect = ApiEffect::Start;
        else if (strcmp(state, "finished") == 0) request.effect = ApiEffect::Stop;
        else if (strcmp(state, "idle") == 0) request.effect = ApiEffect::Clear;
        else return false;
    }
    return apiEffects_ && xQueueSend(apiEffects_, &request, 0) == pdTRUE;
}

void Webserver::serviceApiEffects(uint32_t now) {
    static bool identifying;
    static uint32_t identifyStarted, lastSignal;
    ApiEffectRequest request;
    while (apiEffects_ && xQueueReceive(apiEffects_, &request, 0) == pdTRUE) {
        switch (request.effect) {
        case ApiEffect::IdentifyOn:
            identifying = true;
            identifyStarted = now;
            lastSignal = now - 500;
            break;
        case ApiEffect::IdentifyOff:
            identifying = false;
            break;
        case ApiEffect::Countdown:
            setPendingLcdEvent(PendingLcdEvent::Countdown);
            break;
        case ApiEffect::Start:
            if (led) led->on(200);
#ifdef HAS_RGB_LED
            if (g_rgbLed) g_rgbLed->flashGreen();
#endif
#ifdef HAS_I2S_AUDIO
            if (g_audioAnnouncer) g_audioAnnouncer->announceRaceStart();
#endif
            break;
        case ApiEffect::Stop:
            setPendingLcdEvent(PendingLcdEvent::ShowFinish);
#ifdef HAS_I2S_AUDIO
            if (g_audioAnnouncer) g_audioAnnouncer->announceRaceStop();
#endif
            break;
        case ApiEffect::Clear:
#ifdef HAS_RGB_LED
            if (g_rgbLed) g_rgbLed->flashReset();
#endif
            break;
        case ApiEffect::Lap:
            if (led) led->on(150);
#ifdef HAS_RGB_LED
            if (g_rgbLed) {
                const CRGB flash = request.hasColor
                    ? CRGB((request.color >> 16) & 0xFF, (request.color >> 8) & 0xFF, request.color & 0xFF)
                    : CRGB::White;
                g_rgbLed->flashLap(flash);
            }
#endif
#ifdef HAS_I2S_AUDIO
            if (g_audioAnnouncer && request.lapMs) g_audioAnnouncer->announceLap(request.lapMs);
#endif
            break;
        }
    }
    if (identifying && now - identifyStarted >= 15000) identifying = false;
    if (identifying && now - lastSignal >= 500) {
        lastSignal = now;
        if (led) led->on(170);
        if (buz) buz->beep(40);
#ifdef HAS_RGB_LED
        if (g_rgbLed) g_rgbLed->flashLap();
#endif
    }
}

void Webserver::handleWebUpdate(uint32_t currentTimeMs) {
    elrsBackpack.serviceOsd(currentTimeMs);
    ntfy_.update(currentTimeMs, !networkLocked() && !sdSetup_.active());
#ifdef FPVGATE_ETH_W5500
    if (pendingEthConfigure_ && !networkLocked() && pendingEthConfigure_.exchange(false)) {
        uint8_t eIp[4], eSub[4], eGw[4], eDns[4];
        conf->getEthIp(eIp); conf->getEthSubnet(eSub); conf->getEthGateway(eGw); conf->getEthDns(eDns);
        ethnet_configure(conf->getEthStaticEnabled() != 0, eIp, eSub, eGw, eDns, conf->getEthDhcpTimeoutSec());
    }
#endif
    if (const uint32_t free = lowHeapPending) {
        lowHeapPending = 0;
        if (free < lowHeap.free) {
            lowHeap.free = free;
            lowHeap.largest = heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT);
            lowHeap.atMs = currentTimeMs;
            lowHeap.requests = activeRequests;
            lowHeap.files = activeFiles;
            lowHeap.eventClients = events.count();
            lowHeap.eventWaiting = events.avgPacketsWaiting();
            lowHeap.rhClients = rhEvents.count();
            lowHeap.rhWaiting = rhEvents.avgPacketsWaiting();
            lowHeap.wifiRssi = WiFi.RSSI();
        }
    }
    if (servicesStarted) {
        ApiV1::update();
        serviceApiEffects(currentTimeMs);
    }
    sendRhUpdates(currentTimeMs);
    static uint32_t lastC5EventMs = 0;
    if (c5Link && c5MultiPilot && servicesStarted && conf->getReceiverRadio() == 2 &&
        (currentTimeMs - lastC5EventMs) >= WEB_C5_SEND_TIMEOUT_MS) {
        lastC5EventMs = currentTimeMs;
        // All 8 slots (frequency 0 = off), the filtered RSSI the lap
        // detector uses, who is in the gate, and the link's state. Skipped
        // while the stream is backed up; the laps below still go out.
        if (!streamBusy(events)) {
        JsonDocument rssiDoc(&webJsonAllocator);
        JsonArray values = rssiDoc["rssi"].to<JsonArray>();
        JsonArray freqs = rssiDoc["freq"].to<JsonArray>();
        JsonArray inside = rssiDoc["in"].to<JsonArray>();
        // The last values stay in memory when the link drops. Sending them
        // would draw a frozen trace that looks live, so send zero instead.
        const bool c5On = c5Link->online(currentTimeMs);
        for (uint8_t i = 0; i < C5Link::C5_MAX_PILOTS; ++i) {
            values.add(c5On ? c5MultiPilot->rssi(i) : 0);
            freqs.add(conf->getC5Frequency(i));
            inside.add(c5MultiPilot->inside(i) ? 1 : 0);
        }
        rssiDoc["on"] = c5On;
        // Online but not receiving the S3's commands (one-way link).
        rssiDoc["hears"] = c5Link->hearsS3();
        rssiDoc["deafEvents"] = c5Link->deafEvents();
        rssiDoc["echoLines"] = c5Link->echoLines();
        rssiDoc["started"] = c5Link->started();
        rssiDoc["st"] = c5On ? c5Link->state() : "OFFLINE";
        rssiDoc["mhz"] = c5Link->tunedFrequency();
        rssiDoc["gain"] = c5Link->reportedGain();
        rssiDoc["race"] = c5MultiPilot->running();
        rssiDoc["pilot"] = c5Link->currentPilot();
        rssiDoc["ready"] = c5Link->tuningReady();
        rssiDoc["samples"] = c5Link->acceptedSamples();
        rssiDoc["seqGaps"] = c5Link->sampleSequenceGaps();
        rssiDoc["queueDrops"] = c5Link->sampleQueueDrops();
        rssiDoc["scan"] = c5Link->scanMode();
        rssiDoc["racers"] = c5MultiPilot->racerMask();
        rssiDoc["multi"] = c5MultiPilot->multiRace();
        rssiDoc["records"] = c5Link->scanRecords();
        rssiDoc["badRecords"] = c5Link->badRecords();
        rssiDoc["badLengths"] = c5Link->badLengths();
        rssiDoc["badCrcs"] = c5Link->badCrcs();
        rssiDoc["badShapes"] = c5Link->badShapes();
        rssiDoc["uartFifoOverflows"] = c5Link->uartFifoOverflows();
        rssiDoc["uartBufferFull"] = c5Link->uartBufferFull();
        rssiDoc["uartFrameErrors"] = c5Link->uartFrameErrors();
        rssiDoc["uartParityErrors"] = c5Link->uartParityErrors();
        rssiDoc["uartBreaks"] = c5Link->uartBreaks();
        rssiDoc["pollGapMaxUs"] = c5Link->takePollGapMaxUs();
        rssiDoc["pollBytesMax"] = c5Link->takePollBytesMax();
        String payload;
        serializeJson(rssiDoc, payload);
        events.send(payload.c_str(), "c5Rssi");
        char timingPayload[128];
        snprintf(timingPayload, sizeof(timingPayload),
                 "{\"tuneToTuningUs\":%lu,\"tuningToReadyUs\":%lu,\"readyToFirstSampleUs\":%lu,\"tuneToFirstSampleUs\":%lu}",
                 (unsigned long)c5Link->tuneToTuningUs(),
                 (unsigned long)c5Link->tuningToReadyUs(),
                 (unsigned long)c5Link->readyToFirstSampleUs(),
                 (unsigned long)c5Link->tuneToFirstSampleUs());
        events.send(timingPayload, "c5Timing");
        }
        C5LapEvent lap;
        bool lapTaken = false;
        while (c5MultiPilot->takeLap(lap)) {
            JsonDocument lapDoc(&webJsonAllocator);
            lapDoc["pilot"] = lap.pilot;
            lapDoc["lap"] = lap.lap;   // 0 = Gate 1
            lapDoc["lapTimeMs"] = lap.lapTimeMs;
            lapDoc["racer"] = lap.racer;
            lapDoc["countedLap"] = lap.countedLap;   // after discarded laps drop out
            lapDoc["countedMs"] = lap.countedMs;     // including discarded laps folded in
            String lapPayload;
            serializeJson(lapDoc, lapPayload);
            events.send(lapPayload.c_str(), "c5Lap");
            lapTaken = true;
        }
        // The gate's own lap flash, as an RX5808 lap gives (LapTimer), with
        // or without a browser open. Once per batch: laps taken together are
        // one flash, and the webhook is not sent several times at once.
        if (lapTaken) {
            if (led) led->on(200);
#ifdef HAS_RGB_LED
            if (g_rgbLed) g_rgbLed->flashLap();
#endif
            if (webhooks && conf->getGateLEDsEnabled()) {
                webhooks->triggerLap();
            }
        }
    }
    // A reboot asked for over HTTP. Deferred rather than immediate so the
    // response reaches the client first; restarting inside the handler drops
    // the connection and the caller cannot tell success from a crash.
    if (_rebootRequestedMs && networkLocked()) _rebootRequestedMs = 0;
    if (_rebootRequestedMs != 0 && (currentTimeMs - _rebootRequestedMs) > 600) {
        DEBUG("Rebooting on request\n");
        // Settings are saved at most once a second, so a change made just
        // before the reboot would otherwise be lost.
        if (conf) conf->write();
        Serial.flush();
        ESP.restart();
    }

    // Process deferred race state events from LCD triggers (must run on core 0)
    if (pendingRaceState) {
        const char* state = (const char*)pendingRaceState;
        pendingRaceState = nullptr;
        DEBUG("[LCD->SSE] Deferred race state: '%s'\n", state);
        if (transportMgr) {
            transportMgr->broadcastRaceStateEvent(state);
        }
    }
    
    // Process deferred config update notification from LCD (must run on core 0)
    if (pendingConfigUpdate) {
        pendingConfigUpdate = false;
        if (servicesStarted) {
            DEBUG("[LCD->SSE] Config updated, notifying web clients\n");
            events.send("updated", "configUpdated");
        }
    }
    if (pendingC5RaceSync) {
        pendingC5RaceSync = false;
        if (servicesStarted) {
            events.send("sync", "c5RaceSync");
        }
    }

    const unsigned spacing = sendRssi ? radioPolicy.slowdown(currentTimeMs, wifiMode) : 1;
    if (sendRssi && conf->getReceiverRadio() == 2) {
        // RSSI debug popout on the C5: every slot's peak since the last frame
        // (0..1023) and who the race detector has in the gate, 25 a second.
        if (c5MultiPilot && servicesStarted && (currentTimeMs - rssiSentMs) >= spacing * WEB_C5_FAST_SEND_MS &&
            !streamBusy(events)) {   // before the peaks are taken
            rssiSentMs = currentTimeMs;
            char buf[96];
            int n = snprintf(buf, sizeof(buf), "{\"v\":[");
            uint8_t in = 0;
            for (uint8_t i = 0; i < C5Link::C5_MAX_PILOTS; ++i) {
                n += snprintf(buf + n, sizeof(buf) - n, i ? ",%u" : "%u", c5MultiPilot->takePeakHold(i));
                if (c5MultiPilot->inside(i)) in |= (uint8_t)(1u << i);
            }
            snprintf(buf + n, sizeof(buf) - n, "],\"in\":%u}", in);
            events.send(buf, "c5RssiFast");
        }
    } else if (sendRssi && ((currentTimeMs - rssiSentMs) > spacing * WEB_RSSI_SEND_TIMEOUT_MS)) {
        sendRssiEvent(timer->getRssi());
        rssiSentMs = currentTimeMs;
    }

    // Send SSE keepalive ping to prevent connection timeout
    if (servicesStarted && ((currentTimeMs - sseKeepaliveMs) > WEB_SSE_KEEPALIVE_MS)) {
        events.send("ping", "keepalive", millis());
        sseKeepaliveMs = currentTimeMs;
    }

    wl_status_t status = WiFi.status();

    if (status != lastStatus && wifiMode == WIFI_STA) {
        DEBUG("WiFi status = %u\n", status);
        switch (status) {
            case WL_CONNECTED:
                buz->playCue(BUZZER_CUE_WEB_CHIRP);
                led->off();

                DEBUG("WiFi connected successfully!\n");
                DEBUG("IP address: %s\n", WiFi.localIP().toString().c_str());
                DEBUG("SSID: %s\n", WiFi.SSID().c_str());
#ifdef HAS_RGB_LED
                if (g_rgbLed) g_rgbLed->setStatus(STATUS_USER_CONNECTED);
#endif
                break;
            default:
                break;
        }
        lastStatus = status;
    }
    const bool locked = networkLocked();
    radioPolicy.servicePower(*conf, locked, wifiMode != WIFI_OFF && changeMode == WIFI_OFF &&
                             WiFi.getMode() != WIFI_OFF, currentTimeMs);
    if (wifiMode == WIFI_STA) {
        auto action = radioPolicy.recovery.tick(currentTimeMs, status == WL_CONNECTED, locked,
                                                radioPolicy.reason == WIFI_REASON_AUTH_FAIL);
        if (status == WL_CONNECTED && changeMode == WIFI_AP) changeMode = WIFI_OFF;
        if (action == GateWifi::Recovery::Hotspot) changeMode = WIFI_AP;
        if (action == GateWifi::Recovery::Retry) {
            ++radioPolicy.retries;
            if (!WiFi.reconnect()) DEBUG("WiFi retry failed to start\n");
        }
    }
    if (wifiMode == WIFI_AP && changeMode == WIFI_OFF && !locked && elrsBackpack.hotspotLost(currentTimeMs)) {
        // ELRS is now suspended; bring the hotspot back without it.
        wifiMode = WIFI_OFF;
        changeMode = WIFI_AP;
        changeTimeMs = currentTimeMs;
    }
    if (!locked && changeMode != wifiMode && changeMode != WIFI_OFF &&
        (currentTimeMs - changeTimeMs) > radioPolicy.startupDelay()) {
        if (!radioPolicy.scanning) radioPolicy.active = GateWifi::Policy(conf->wifiPolicy());
        int channel = 6;
        switch (changeMode) {
            case WIFI_AP:
#ifdef BENCH_NO_WIFI
                // Bench only: leave the radio off to test its effect on the C5 link.
                WiFi.mode(WIFI_OFF);
                wifiMode = WIFI_AP;
                changeTimeMs = currentTimeMs;
                DEBUG("BENCH: WiFi AP skipped, radio off\n");
                break;
#endif
                if (!radioPolicy.scanning) {
                    elrsBackpack.stop();
                    WiFi.mode(WIFI_OFF);
                    wifiMode = WIFI_OFF;
                    WiFi.setHostname(wifi_hostname);
                }
                channel = radioPolicy.channel(elrsBackpack.enabled(), currentTimeMs);
                if (!channel) break;
                changeTimeMs = currentTimeMs;
                if (!WiFi.mode(effectiveWifiModeForRole(true, conf))) {
                    radioPolicy.failedStart("AP mode");
                    elrsBackpack.hotspotFailed();
                    break;
                }
                if (!radioPolicy.apply(WIFI_IF_AP)) {
                    radioPolicy.failedStart(nullptr);
                    elrsBackpack.hotspotFailed();
                    WiFi.mode(WIFI_OFF);
                    DEBUG("WiFi AP radio setup failed\n");
                    break;
                }
                elrsBackpack.afterModeSet();
                channel = radioPolicy.allowed(channel, elrsBackpack.enabled());
                if (!channel || !WiFi.softAPConfig(ipAddress, ipAddress, netMsk) ||
                    !WiFi.softAP(wifi_ap_ssid.c_str(), wifi_ap_password, channel, 0, 4)) {
                    radioPolicy.failedStart("hotspot");
                    elrsBackpack.hotspotFailed();
                    DEBUG("WiFi AP start failed\n");
                    WiFi.mode(WIFI_OFF);
                    break;
                }
                wifiMode = WIFI_AP;
                elrsBackpack.afterApStarted();
                startServices();
                buz->beep(1000);
                led->on(1000);
                break;
            case WIFI_STA:
                DEBUG("Connecting to WiFi network\n");
                elrsBackpack.stop();
                WiFi.mode(WIFI_OFF);
                WiFi.setHostname(wifi_hostname);
                changeTimeMs = currentTimeMs;
                if (!WiFi.mode(effectiveWifiModeForRole(false, conf)) || !radioPolicy.apply(WIFI_IF_STA)) {
                    radioPolicy.failedStart(WiFi.getMode() == WIFI_STA ? nullptr : "STA mode");
                    WiFi.mode(WIFI_OFF);
                    wifiMode = WIFI_OFF;
                    changeMode = WIFI_AP;
                    break;
                }
                wifiMode = WIFI_STA;
                lastStatus = WL_IDLE_STATUS;
                radioPolicy.recovery = GateWifi::Recovery();
                radioPolicy.recovery.since = radioPolicy.recovery.last = currentTimeMs;
                WiFi.setScanMethod(WIFI_ALL_CHANNEL_SCAN);
                WiFi.setSortMethod(WIFI_CONNECT_AP_BY_SIGNAL);
                WiFi.begin(conf->getSsid(), conf->getPassword());
                startServices();
                led->blink(200);
                break;
            default:
                break;
        }

        if (wifiMode == changeMode) changeMode = WIFI_OFF;
    }

    if (servicesStarted) {
        dnsServer.processNextRequest();
    }
}

/** Is this an IP? */
static boolean isIp(String str) {
    for (size_t i = 0; i < str.length(); i++) {
        int c = str.charAt(i);
        if (c != '.' && (c < '0' || c > '9')) {
            return false;
        }
    }
    return true;
}

/** IP to String? */
static String toStringIp(IPAddress ip) {
    String res = "";
    for (int i = 0; i < 3; i++) {
        res += String((ip >> (8 * i)) & 0xFF) + ".";
    }
    res += String(((ip >> 8 * 3)) & 0xFF);
    return res;
}

static bool captivePortal(AsyncWebServerRequest *request) {
    // Allow configured hostname.local, fpvgate.local, fpvgateN.local, IP addresses
    String host = request->host();
    
    if (isIp(host)) {
        return false;  // IP addresses always allowed
    }
    
    // Allow the configured hostname
    if (host == (String(wifi_hostname) + ".local") ||
        host == "www." + String(wifi_hostname) + ".local") {
        return false;
    }
    
    // Always allow fpvgate.local
    if (host == "fpvgate.local" || host == "www.fpvgate.local") {
        return false;
    }
    
    // LEGACY: timerNumber-based hostnames (fpvgate1-8.local) removed for iOS compatibility
    // for (int i = 1; i <= 8; i++) {
    //     String allowed = "fpvgate" + String(i) + ".local";
    //     if (host == allowed || host == "www." + allowed) {
    //         return false;
    //     }
    // }
    
    DEBUG("Request redirected to captive portal\n");
    request->redirect(String("http://") + toStringIp(request->client()->localIP()));
    return true;
}

// Result of the boot-time check of the UI files against /assets.manifest.
static AssetManifestResult webAssets;

// The check reads LittleFS through POSIX calls: Arduino's File goes through
// stdio with a 128-byte buffer and several path lookups per open, which made
// the check take ~9 s of boot.
class PosixAssetFile {
   public:
    PosixAssetFile() = default;
    PosixAssetFile(const PosixAssetFile&) = delete;
    PosixAssetFile& operator=(const PosixAssetFile&) = delete;
    PosixAssetFile(PosixAssetFile&& other) noexcept : fd_(other.fd_), size_(other.size_) { other.fd_ = -1; }
    ~PosixAssetFile() { close(); }
    explicit operator bool() const { return fd_ >= 0; }
    size_t size() const { return size_; }
    size_t read(uint8_t* buffer, size_t length) {
        const ssize_t got = fd_ >= 0 ? ::read(fd_, buffer, length) : -1;
        return got > 0 ? static_cast<size_t>(got) : 0;
    }
    void close() {
        if (fd_ >= 0) ::close(fd_);
        fd_ = -1;
    }
    static PosixAssetFile open(const char* path) {
        PosixAssetFile file;
        const String full = String("/littlefs") + path;
        file.fd_ = ::open(full.c_str(), O_RDONLY);
        struct stat st;
        if (file.fd_ >= 0 && ::fstat(file.fd_, &st) == 0 && S_ISREG(st.st_mode)) file.size_ = st.st_size;
        else file.close();
        return file;
    }

   private:
    int fd_ = -1;
    size_t size_ = 0;
};

struct PosixAssetFs {
    PosixAssetFile open(const char* path, const char*) { return PosixAssetFile::open(path); }
};

// Served from firmware when the UI files are incomplete, typically after an
// interrupted filesystem update. ElegantOTA's /update page is compiled into
// the firmware, so it works without LittleFS.
static const char ASSET_RECOVERY_PAGE[] PROGMEM = R"html(<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>FPVGate - web interface incomplete</title>
<style>body{font-family:sans-serif;max-width:40em;margin:2em auto;padding:0 1em;line-height:1.5}
code{background:#eee;padding:0 .3em}a.b{display:inline-block;padding:.6em 1.2em;background:#2563eb;color:#fff;border-radius:4px;text-decoration:none}</style>
</head><body><h1>Web interface files are incomplete</h1>
<p>The gate's firmware is running, but its web interface files did not pass their check.
This usually means a filesystem update was interrupted.</p>
<p>Upload the filesystem image (<code>littlefs.bin</code>) for this firmware version using the
built-in updater, choosing <b>LittleFS / SPIFFS</b> mode, then restart the gate.</p>
<p><a class="b" href="/update">Open the built-in updater</a></p>
<p>If the updater does not load, reflash the gate over USB as described in FLASH_INSTRUCTIONS.txt.</p>
</body></html>)html";

static void handleRoot(AsyncWebServerRequest *request) {
    if (captivePortal(request)) {  // If captive portal redirect instead of displaying the page.
        return;
    }
    
    // Redirect hostname requests to IP address for iOS Safari compatibility
    // iOS Safari has mDNS issues with SSE/fetch on .local hostnames
    String host = request->host();
    if (!isIp(host)) {
        // Get the device's IP address
        IPAddress deviceIP = (WiFi.getMode() & WIFI_AP) ? WiFi.softAPIP() : WiFi.localIP();
        String redirectUrl = "http://" + deviceIP.toString() + request->url();
        DEBUG("Redirecting %s to %s\n", host.c_str(), redirectUrl.c_str());
        request->redirect(redirectUrl);
        return;
    }
    
#ifdef HAS_RGB_LED
    // Flash green when user accesses web interface
    if (g_rgbLed) g_rgbLed->flashGreen();
#endif

    if (webAssets.state == AssetManifestResult::Failed) {
        AsyncWebServerResponse *response = request->beginResponse(503, "text/html", ASSET_RECOVERY_PAGE);
        response->addHeader("Cache-Control", "no-store");
        request->send(response);
        return;
    }

    // LittleFS is already mounted in startServices(), don't remount
    if (!webAssetExists("/index.html")) {
        request->send(500, "text/plain",
            "Web UI not found. LittleFS not mounted or /index.html missing.\n"
            "Did you add a LittleFS partition + run uploadfs?");
        return;
    }

    // This route opens its file after the middleware has run, so it must
    // apply the same bounded stdio buffer as serveStatic before the first read.
    File index = LittleFS.open("/index.html", FILE_READ);
    if (!index) index = LittleFS.open("/index.html.gz", FILE_READ);
    if (!index || !index.setBufferSize(WEB_FILE_BUFFER)) {
        request->send(500, "text/plain", "Could not open Web UI");
        return;
    }
    request->send(index, String("/index.html"), "text/html");
}

static void handleNotFound(AsyncWebServerRequest *request) {
    if (request->method() == HTTP_OPTIONS) {
        request->send(204);
        return;
    }

    if (captivePortal(request)) {  // If captive portal redirect instead of displaying the error page.
        return;
    }

    String path = request->url();

#ifdef HAS_SD_CARD_SUPPORT
    // Try SD card as a fallback for any unknown path (e.g. /voice_*/file.mp3 or /sounds_*/file.mp3)
    if (g_storage && g_storage->isSDAvailable() && g_storage->exists(path)) {
        const char* contentType = "application/octet-stream";
        if (path.endsWith(".mp3")) contentType = "audio/mpeg";
        else if (path.endsWith(".svg")) contentType = "image/svg+xml";
        else if (path.endsWith(".ico")) contentType = "image/x-icon";
        else if (path.endsWith(".json")) contentType = "application/json";
        else if (path.endsWith(".txt")) contentType = "text/plain";
        DEBUG("[404->SD] Serving from SD fallback: %s\n", path.c_str());
        request->send(SD, path, contentType);
        return;
    }
#endif

    String message = F("File Not Found\n\n");
    message += F("URI: ");
    message += path;
    message += F("\nMethod: ");
    message += (request->method() == HTTP_GET) ? "GET" : "POST";
    message += F("\nArguments: ");
    message += request->args();
    message += F("\n");

    for (uint8_t i = 0; i < request->args(); i++) {
        message += String(F(" ")) + request->argName(i) + F(": ") + request->arg(i) + F("\n");
    }
    AsyncWebServerResponse *response = request->beginResponse(404, "text/plain", message);
    response->addHeader("Cache-Control", "no-cache, no-store, must-revalidate");
    response->addHeader("Pragma", "no-cache");
    response->addHeader("Expires", "-1");
    request->send(response);
}

static bool startLittleFS() {
    Serial.println("[INFO] Attempting to mount LittleFS...");
    if (!LittleFS.begin(false)) {
        Serial.println("[WARN] LittleFS mount failed, attempting to format...");
        DEBUG("LittleFS mount failed, attempting to format...\n");
        if (!LittleFS.begin(true)) {
            Serial.println("[ERROR] LittleFS format failed!");
            DEBUG("LittleFS format failed\n");
            return false;
        }
        Serial.println("[INFO] LittleFS formatted and mounted");
        DEBUG("LittleFS formatted and mounted\n");
        return true;
    }
    Serial.println("[INFO] LittleFS mounted successfully");
    DEBUG("LittleFS mounted successfully\n");
    return true;
}

static void startMDNS() {
    DEBUG("Starting mDNS with hostname: %s\n", wifi_hostname);
    
    if (!MDNS.begin(wifi_hostname)) {
        DEBUG("ERROR: mDNS failed to start!\n");
        return;
    }

    String instance = String(wifi_hostname) + "_" + WiFi.macAddress();
    instance.replace(":", "");
    MDNS.setInstanceName(instance);
    MDNS.addService("http", "tcp", 80);
    
    DEBUG("mDNS started successfully\n");
    DEBUG("  Hostname: %s.local\n", wifi_hostname);
    DEBUG("  Instance: %s\n", instance.c_str());
    DEBUG("  HTTP service advertised on port 80\n");
}

void Webserver::startServices() {
    if (servicesStarted) {
        // Restart server and mDNS when WiFi mode changes
        // server.begin() must be called again after WiFi.mode(WIFI_OFF) kills the TCP socket
        server.begin();
        MDNS.end();
        delay(100);  // Give mDNS time to shut down
        startMDNS();
        DEBUG("Server and mDNS restarted for mode change\n");
        return;
    }

    // CORS headers - MUST be set before any handlers are registered
    // This is critical for iOS Safari which requires CORS for EventSource/SSE
    DefaultHeaders::Instance().addHeader("Access-Control-Allow-Origin", "*");
    DefaultHeaders::Instance().addHeader("Access-Control-Max-Age", "600");
    DefaultHeaders::Instance().addHeader("Access-Control-Allow-Methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS");
    DefaultHeaders::Instance().addHeader("Access-Control-Allow-Headers", "*");
    DefaultHeaders::Instance().addHeader("Access-Control-Allow-Private-Network", "true");
    DEBUG("CORS headers configured\n");

    if (startLittleFS()) {
        const uint32_t started = millis();
        constexpr size_t chunk = 4096;
        uint8_t* buffer = static_cast<uint8_t*>(malloc(chunk));
        if (buffer) {
            PosixAssetFs fs;
            webAssets = checkAssetManifest(fs, buffer, chunk);
            free(buffer);
        }
        // An interrupted upload can also leave LittleFS unmountable, which
        // startLittleFS() answers by formatting it empty. No manifest and no
        // index means there is no UI to serve: report it as failed too.
        if (webAssets.state == AssetManifestResult::NoManifest && !webAssetExists("/index.html")) {
            webAssets.state = AssetManifestResult::Failed;
            strncpy(webAssets.bad, "/index.html", sizeof(webAssets.bad) - 1);
        }
        Serial.printf("[INFO] Web assets %s (%u files, %lu ms)%s%s\n", webAssets.stateName(),
                      (unsigned)webAssets.files, (unsigned long)(millis() - started),
                      webAssets.bad[0] ? ": " : "", webAssets.bad);
    }
    elrsBackpack.registerRoutes(server);
    
    // Note: storage is already initialized in main.cpp before webserver starts
    // Do NOT call storage->init() here as it would reset the sdAvailable flag!
    
    // Note: race history is already initialized in main.cpp
    // Do NOT re-initialize it here

    // Every request, before its handler: keep what one response can hold
    // small, and refuse new work when the heap is nearly gone (see
    // capSendBuffer). Lap timing doesn't use this heap: the C5 and the pass
    // detector run on the other core from buffers set aside at startup.
    server.addMiddleware([](AsyncWebServerRequest *request, ArMiddlewareNext next) {
        // Answer CORS/PNA preflights immediately with 204 before any file-opening
        // or low-heap checks: preflights never need LittleFS/SD and must not reach
        // method-agnostic file handlers like handleRoot().
        if (request->method() == HTTP_OPTIONS) {
            request->send(204);
            return;
        }
        // Only file downloads are refused: they hold the heap, while API
        // calls (RotorHazard's clock polls, status checks) cost next to
        // nothing and failing them would break the things using them.
        const bool fileRequest = !request->url().startsWith("/api/") && !request->url().endsWith("/events");
        if (fileRequest && heap_caps_get_free_size(MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT) < WEB_LOW_HEAP_BYTES) {
            ++busyRefusals;
            AsyncWebServerResponse *busy = request->beginResponse(503, "text/plain", "Busy, try again");
            busy->addHeader("Retry-After", "1");
            request->send(busy);
            return;
        }
        // Not on event streams: their messages are small, and slowed down
        // they back up in AsyncEventSource's queue (up to 32 copies each),
        // which costs more heap than the cap saves.
        const bool stream = request->url().endsWith("/events") || request->url().endsWith("/ws");
        const String& url = request->url();
        // RSSI traces are file downloads under /api/: the Marshal waits on the
        // whole trace, and with one segment in flight every packet waits out
        // the browser's delayed ACK (~40 ms each, seconds per trace).
        const bool trace = request->method() == HTTP_GET &&
            (url == "/api/marshal/rssi" || url.startsWith("/api/v1/traces/"));
        const bool webAsset = trace || (request->method() == HTTP_GET && !url.startsWith("/api/") &&
            (url == "/" || url.lastIndexOf('.') > url.lastIndexOf('/')));
        if (!stream) capSendBuffer(request, webAsset ? WEB_TCP_FILE_SEND_BUFFER : WEB_TCP_SEND_BUFFER);
        // serveStatic has opened the file but not read it yet. Arduino gives
        // every file a 4 KB stdio buffer; with the send cap above, each read
        // is at most two segments, so 512 bytes (the LittleFS cache) loses
        // nothing and leaves 3.5 KB per file in flight for everything else.
        if (request->_tempFile) request->_tempFile.setBufferSize(WEB_FILE_BUFFER);
        // Counted for the low-heap snapshot.
        const bool file = !stream && !request->url().startsWith("/api/");
        ++activeRequests;
        if (file) ++activeFiles;
        request->onDisconnect([file]() {
            --activeRequests;
            if (file) --activeFiles;
        });
        next();
    });

    server.on("/", handleRoot);
    server.on("/generate_204", handleRoot);  // handle Andriod phones doing shit to detect if there is 'real' internet and possibly dropping conn.
    server.on("/gen_204", handleRoot);
    server.on("/library/test/success.html", handleRoot);
    server.on("/hotspot-detect.html", handleRoot);
    server.on("/connectivity-check.html", handleRoot);
    server.on("/check_network_status.txt", handleRoot);
    server.on("/ncsi.txt", handleRoot);
    server.on("/fwlink", handleRoot);
    // Android captive portal probe paths â€“ handle before serveStatic to avoid LittleFS open() errors
    server.on("/connecttest.txt", handleRoot);
    server.on("/connecttest.txt.gz", handleRoot);
    server.on("/connecttest.txt/index.htm", handleRoot);
    server.on("/connecttest.txt/index.htm.gz", handleRoot);

    server.on("/status", [this](AsyncWebServerRequest *request) {
        char buf[1536];
        const char *format =
            "\
Heap:\n\
\tFree:\t%i\n\
\tMin:\t%i\n\
\tSize:\t%i\n\
\tAlloc:\t%i\n\
Storage:\n\
\tType:\t%s\n\
\tUsed:\t%llu\n\
\tTotal:\t%llu\n\
\tFree:\t%llu\n\
Chip:\n\
\tModel:\t%s Rev %i, %i Cores, SDK %s\n\
\tFlashSize:\t%i\n\
\tFlashSpeed:\t%iMHz\n\
\tCPU Speed:\t%iMHz\n\
Network:\n\
\tIP:\t%s\n\
\tMAC:\t%s\n\
EEPROM:\n";

        snprintf(buf, sizeof(buf), format,
                 ESP.getFreeHeap(), ESP.getMinFreeHeap(), ESP.getHeapSize(), ESP.getMaxAllocHeap(),
                 storage->getStorageType().c_str(), storage->getUsedBytes(), storage->getTotalBytes(), storage->getFreeBytes(),
                 ESP.getChipModel(), ESP.getChipRevision(), ESP.getChipCores(), ESP.getSdkVersion(), ESP.getFlashChipSize(), ESP.getFlashChipSpeed() / 1000000, getCpuFrequencyMhz(),
                 WiFi.localIP().toString().c_str(), WiFi.macAddress().c_str());
        AsyncResponseStream *response = request->beginResponseStream("text/plain");
        response->print(buf);
        conf->toJsonString(*response);
        request->send(response);
        led->on(200);
    });

    // Vertical OSD route
    server.on("/vert-OSD", [this](AsyncWebServerRequest *request) {
        request->send(LittleFS, "/vert-osd.html", "text/html");
    });
    // Handcam overlay route
    server.on("/handcamOverlay", [this](AsyncWebServerRequest *request) {
        request->send(LittleFS, "/handcamOverlay.html", "text/html");
    });

    // Helper lambda for CORS response
    auto sendCorsResponse = [](AsyncWebServerRequest *request, const char* body) {
        AsyncWebServerResponse *response = request->beginResponse(200, "application/json", body);
        response->addHeader("Access-Control-Allow-Origin", "*");
        response->addHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
        request->send(response);
    };
    
    // OPTIONS handler for CORS preflight
    server.on("/timer/start", HTTP_OPTIONS, [](AsyncWebServerRequest *request) {
        AsyncWebServerResponse *response = request->beginResponse(204);
        response->addHeader("Access-Control-Allow-Origin", "*");
        response->addHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
        response->addHeader("Access-Control-Allow-Headers", "Content-Type");
        request->send(response);
    });
    
    // Countdown endpoint - triggers I2S speaker pre-race audio
    server.on("/timer/countdown", HTTP_OPTIONS, [](AsyncWebServerRequest *request) {
        AsyncWebServerResponse *response = request->beginResponse(204);
        response->addHeader("Access-Control-Allow-Origin", "*");
        response->addHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
        response->addHeader("Access-Control-Allow-Headers", "Content-Type");
        request->send(response);
    });
    
    // Shared race-control handlers: /timer/* keeps legacy {"status":"OK"} responses
    // while /api/v1/race/* returns the consistent Timing API v1 {"ok":true,...} envelope.
    auto handleCountdown = [this, sendCorsResponse](AsyncWebServerRequest *request, bool v1) {
        if (sdSetup_.active()) {
            request->send(409, "application/json", "{\"ok\":false,\"error\":\"SD card setup in progress\"}");
            return;
        }
        setPendingLcdEvent(PendingLcdEvent::Countdown);
        if (v1) {
            request->send(200, "application/json", "{\"ok\":true}");
        } else {
            sendCorsResponse(request, "{\"status\": \"OK\"}");
        }
    };
    auto handleStart = [this, sendCorsResponse](AsyncWebServerRequest *request, bool v1) {
        if (sdSetup_.active()) {
            request->send(409, "application/json", "{\"ok\":false,\"error\":\"SD card setup in progress\"}");
            return;
        }
        if (sdRetry_.load() == SdRetry::Mounting) {
            request->send(409, "application/json", v1
                ? "{\"ok\":false,\"error\":\"SD mount in progress\"}"
                : "{\"error\":\"SD mount in progress\"}");
            return;
        }
        if (conf->getReceiverRadio() == 2 && c5RaceControl) {
            const uint32_t timestamp = request->hasParam("timestamp") ? request->getParam("timestamp")->value().toInt() : 0;
            const bool accepted = c5RaceControl->requestStart(timestamp);
            if (v1) {
                request->send(accepted ? 202 : 409, "application/json", accepted
                    ? "{\"ok\":true,\"queued\":true,\"gateManaged\":true}"
                    : "{\"ok\":false,\"error\":\"Race busy, unsaved, no racers, or lap limit exceeds 63\"}");
            } else {
                request->send(accepted ? 202 : 409, "application/json", accepted
                    ? "{\"status\":\"OK\",\"gateManaged\":true}"
                    : "{\"status\":\"ERROR\",\"message\":\"Race busy, unsaved, no racers, or lap limit exceeds 63\"}");
            }
            return;
        }
        timer->start();
        gateSync_.command(GateSync::Command::Start);
        if (transportMgr) {
            transportMgr->broadcastRaceStateEvent("started");
        }
#ifdef HAS_I2S_AUDIO
        if (g_audioAnnouncer) {
            g_audioAnnouncer->announceRaceStart();
        }
#endif
        if (v1) {
            request->send(200, "application/json", "{\"ok\":true}");
        } else {
            sendCorsResponse(request, "{\"status\": \"OK\"}");
        }
    };
    auto handleStop = [this, sendCorsResponse](AsyncWebServerRequest *request, bool v1) {
        if (conf->getReceiverRadio() == 2 && c5RaceControl) {
            c5RaceControl->requestStop();
            request->send(202, "application/json", v1
                ? "{\"ok\":true,\"queued\":true,\"gateManaged\":true}"
                : "{\"status\":\"OK\",\"gateManaged\":true}");
            return;
        }
        timer->stop();
        gateSync_.command(GateSync::Command::Stop);
        if (transportMgr) {
            transportMgr->broadcastRaceStateEvent("stopped");
        }
        setPendingLcdEvent(PendingLcdEvent::ShowFinish);
#ifdef HAS_I2S_AUDIO
        if (g_audioAnnouncer) {
            g_audioAnnouncer->announceRaceStop();
        }
#endif
        if (v1) {
            request->send(200, "application/json", "{\"ok\":true}");
        } else {
            sendCorsResponse(request, "{\"status\": \"OK\"}");
        }
    };
    auto handleClear = [this, sendCorsResponse](AsyncWebServerRequest *request, bool v1) {
        if (conf->getReceiverRadio() == 2 && c5RaceControl) {
            const bool accepted = c5RaceControl->requestClear();
            if (v1) {
                request->send(accepted ? 202 : 409, "application/json", accepted
                    ? "{\"ok\":true,\"queued\":true,\"gateManaged\":true}"
                    : "{\"ok\":false,\"error\":\"Stop and save the race before clearing laps\"}");
            } else {
                request->send(accepted ? 202 : 409, "application/json", accepted
                    ? "{\"status\":\"OK\"}"
                    : "{\"status\":\"ERROR\",\"message\":\"Stop and save the race before clearing laps\"}");
            }
            return;
        }
        elrsBackpack.clearSolo();
        timer->clearRaceLaps();
        gateSync_.command(GateSync::Command::Clear);
        // Broadcast clearLaps event to all connected clients (including OSD)
        if (transportMgr) {
            transportMgr->broadcastRaceStateEvent("cleared");
        }
        // Forward to LCD
        _pendingLcdClear = true;
        if (v1) {
            request->send(200, "application/json", "{\"ok\":true}");
        } else {
            sendCorsResponse(request, "{\"status\": \"OK\"}");
        }
    };

    // Timing API v1 race-control routes (exact URL filters prevent prefix collisions).
    server.on("/api/v1/race/countdown", HTTP_POST, [handleCountdown](AsyncWebServerRequest *request) {
        handleCountdown(request, true);
    }).setFilter([](AsyncWebServerRequest *request) { return request->url() == "/api/v1/race/countdown"; });
    server.on("/api/v1/race/start", HTTP_POST, [handleStart](AsyncWebServerRequest *request) {
        handleStart(request, true);
    }).setFilter([](AsyncWebServerRequest *request) { return request->url() == "/api/v1/race/start"; });
    server.on("/api/v1/race/stop", HTTP_POST, [handleStop](AsyncWebServerRequest *request) {
        handleStop(request, true);
    }).setFilter([](AsyncWebServerRequest *request) { return request->url() == "/api/v1/race/stop"; });
    server.on("/api/v1/race/clear", HTTP_POST, [handleClear](AsyncWebServerRequest *request) {
        handleClear(request, true);
    }).setFilter([](AsyncWebServerRequest *request) { return request->url() == "/api/v1/race/clear"; });

    // Countdown: only set pending LCD event; audio starts when LCD countdown actually starts (keeps them in sync)
    server.on("/timer/countdown", HTTP_POST, [handleCountdown](AsyncWebServerRequest *request) {
        handleCountdown(request, false);
    });
    
    server.on("/timer/start", HTTP_POST, [handleStart](AsyncWebServerRequest *request) {
        handleStart(request, false);
    });
    
    server.on("/timer/stop", HTTP_OPTIONS, [](AsyncWebServerRequest *request) {
        AsyncWebServerResponse *response = request->beginResponse(204);
        response->addHeader("Access-Control-Allow-Origin", "*");
        response->addHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
        response->addHeader("Access-Control-Allow-Headers", "Content-Type");
        request->send(response);
    });

    server.on("/timer/stop", HTTP_POST, [handleStop](AsyncWebServerRequest *request) {
        handleStop(request, false);
    });

    // The current or last RX5808 race, so a page that missed laps, or a stop
    // made elsewhere, can catch up before it saves.
    server.on("/timer/race", HTTP_GET, [this](AsyncWebServerRequest *request) {
        JsonDocument doc(&webJsonAllocator);
        if (conf->getReceiverRadio() == 2) {
            doc["gateManaged"] = true;
        } else {
            char gate[13];
            snprintf(gate, sizeof(gate), "%012llx", ESP.getEfuseMac());
            const uint32_t key = timer->getRaceKey();
            const SoloSave saved = soloSave();
            doc["gate"] = gate;
            doc["key"] = key;
            doc["running"] = timer->isRaceRunning();
            doc["elapsedMs"] = timer->getElapsedRaceTimeMs();
            doc["lapElapsedMs"] = timer->getCurrentLapTimeMs();
            doc["total"] = timer->getRaceLapTotal();
            doc["savedTimestamp"] = key && saved.key == key ? saved.timestamp : 0;
            std::vector<uint32_t> kept;
            timer->getLapTimesForSave(kept);
            auto laps = doc["laps"].to<JsonArray>();
            for (uint32_t ms : kept) laps.add(ms);
        }
        String body;
        serializeJson(doc, body);
        request->send(200, "application/json", body);
    });

    server.on("/timer/lap", HTTP_POST, [this](AsyncWebServerRequest *request) {
#ifdef HAS_RGB_LED
        if (g_rgbLed) {
            g_rgbLed->flashLap();
        }
#endif
        request->send(200, "application/json", "{\"status\": \"OK\"}");
    });

    // Manual lap addition - broadcasts lap event to all clients
    AsyncCallbackJsonWebHandler *addLapHandler = new AsyncCallbackJsonWebHandler("/timer/addLap", [this](AsyncWebServerRequest *request, JsonVariant &json) {
        JsonObject jsonObj = json.as<JsonObject>();
        if (!jsonObj["lapTime"].isNull()) {
            uint32_t lapTimeMs = jsonObj["lapTime"].as<uint32_t>();
            if (conf->getReceiverRadio() != 2 && timer && timer->isRaceRunning())
                elrsBackpack.onSoloLap(timer->getRaceStartMs(), lapTimeMs);
            if (transportMgr) {
                transportMgr->broadcastLapEvent(lapTimeMs);
            }
            // Forward to LCD
            _pendingLcdLap = lapTimeMs;
            _hasLcdLap = true;
#ifdef HAS_RGB_LED
            if (g_rgbLed) {
                g_rgbLed->flashLap();
            }
#endif
#ifdef HAS_I2S_AUDIO
            if (g_audioAnnouncer) {
                g_audioAnnouncer->announceLap(lapTimeMs);
            }
#endif
            // Trigger lap webhook if Gate LEDs enabled and Lap enabled
            if (webhooks && conf->getGateLEDsEnabled()) {
                webhooks->triggerLap();
            }
            // Send lap to master if in slave mode
            if (conf->getRaceSyncMode() == 2) {
                DEBUG("[Slave] Manual lap - sending to master: %u ms\n", lapTimeMs);
                sendLapToMaster(lapTimeMs);
            }
        }
        request->send(200, "application/json", "{\"status\": \"OK\"}");
    });
    server.addHandler(addLapHandler);

    // Playback endpoints - replay saved races to the overlays and LEDs. The
    // "playback" event goes out just before each replayed one, so the race
    // page does not take it for a real start, lap or stop.
    auto playbackBlocked = [this](AsyncWebServerRequest *request) {
        if (!timer->isRaceRunning()) {
            events.send("1", "playback");
            return false;
        }
        request->send(409, "application/json", "{\"status\":\"ERROR\",\"message\":\"A race is running\"}");
        return true;
    };
    AsyncCallbackJsonWebHandler *playbackStartHandler = new AsyncCallbackJsonWebHandler("/timer/playbackStart", [this, playbackBlocked](AsyncWebServerRequest *request, JsonVariant &json) {
        if (playbackBlocked(request)) return;
        if (transportMgr) {
            transportMgr->broadcastRaceStateEvent("started");
        }
        // Trigger race start webhook if Gate LEDs enabled
        if (webhooks && conf->getGateLEDsEnabled()) {
            webhooks->triggerRaceStart();
        }
        request->send(200, "application/json", "{\"status\": \"OK\"}");
    });
    server.addHandler(playbackStartHandler);

    AsyncCallbackJsonWebHandler *playbackLapHandler = new AsyncCallbackJsonWebHandler("/timer/playbackLap", [this, playbackBlocked](AsyncWebServerRequest *request, JsonVariant &json) {
        if (json["lapTime"].isNull()) {
            request->send(400, "application/json", "{\"status\":\"ERROR\",\"message\":\"Missing lapTime\"}");
            return;
        }
        if (playbackBlocked(request)) return;
        JsonObject jsonObj = json.as<JsonObject>();
        if (!jsonObj["lapTime"].isNull()) {
            uint32_t lapTimeMs = jsonObj["lapTime"].as<uint32_t>();
            if (transportMgr) {
                transportMgr->broadcastLapEvent(lapTimeMs);
            }
#ifdef HAS_RGB_LED
            if (g_rgbLed) {
                g_rgbLed->flashLap();
            }
#endif
            // Trigger lap webhook if Gate LEDs enabled and Lap enabled
            if (webhooks && conf->getGateLEDsEnabled()) {
                webhooks->triggerLap();
            }
        }
        request->send(200, "application/json", "{\"status\": \"OK\"}");
    });
    server.addHandler(playbackLapHandler);

    AsyncCallbackJsonWebHandler *playbackStopHandler = new AsyncCallbackJsonWebHandler("/timer/playbackStop", [this, playbackBlocked](AsyncWebServerRequest *request, JsonVariant &json) {
        if (playbackBlocked(request)) return;
        if (transportMgr) {
            transportMgr->broadcastRaceStateEvent("stopped");
        }
        // Trigger race stop webhook if Gate LEDs enabled
        if (webhooks && conf->getGateLEDsEnabled()) {
            webhooks->triggerRaceStop();
        }
        request->send(200, "application/json", "{\"status\": \"OK\"}");
    });
    server.addHandler(playbackStopHandler);

    server.on("/timer/clearLaps", HTTP_OPTIONS, [](AsyncWebServerRequest *request) {
        AsyncWebServerResponse *response = request->beginResponse(204);
        response->addHeader("Access-Control-Allow-Origin", "*");
        response->addHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
        response->addHeader("Access-Control-Allow-Headers", "Content-Type");
        request->send(response);
    });
    
    server.on("/api/c5/race/discard", HTTP_POST, [this](AsyncWebServerRequest *request) {
        if (conf->getReceiverRadio() != 2 || !c5RaceControl) {
            request->send(404, "application/json", "{\"status\":\"ERROR\",\"message\":\"C5 race control unavailable\"}");
            return;
        }
        const bool accepted = c5RaceControl->requestDiscard();
        request->send(accepted ? 202 : 409, "application/json", accepted
            ? "{\"status\":\"OK\"}" : "{\"status\":\"ERROR\",\"message\":\"Cannot discard while race is running or busy\"}");
    });

    server.on("/api/c5/race/save", HTTP_POST, [this](AsyncWebServerRequest *request) {
        if (conf->getReceiverRadio() != 2 || !c5RaceControl) {
            request->send(404, "application/json", "{\"status\":\"ERROR\",\"message\":\"C5 race control unavailable\"}");
            return;
        }
        const bool accepted = c5RaceControl->requestSavePractice();
        request->send(accepted ? 202 : 409, "application/json", accepted
            ? "{\"status\":\"OK\"}" : "{\"status\":\"ERROR\",\"message\":\"No unsaved practice session\"}");
    });

    server.on("/timer/clearLaps", HTTP_POST, [handleClear](AsyncWebServerRequest *request) {
        handleClear(request, false);
    });

    // Race sync endpoints
    server.on("/timer/syncStatus", HTTP_GET, [this](AsyncWebServerRequest *request) {
        JsonDocument doc(&webJsonAllocator);
        doc["timerNumber"] = conf->getTimerNumber();
        doc["raceSyncMode"] = conf->getRaceSyncMode();
        doc["hostname"] = wifi_hostname;
        
        String output;
        serializeJson(doc, output);
        request->send(200, "application/json", output);
    });

    server.on("/timer/ping", HTTP_GET, [this](AsyncWebServerRequest *request) {
        // Simple ping endpoint for master to verify slave connectivity
        JsonDocument doc(&webJsonAllocator);
        doc["status"] = "OK";
        doc["hostname"] = wifi_hostname;
        doc["raceSyncMode"] = conf->getRaceSyncMode();
        
        String output;
        serializeJson(doc, output);
        
        // Add CORS headers for cross-origin sync requests
        AsyncWebServerResponse *response = request->beginResponse(200, "application/json", output);
        response->addHeader("Access-Control-Allow-Origin", "*");
        response->addHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
        request->send(response);
    });
    
    // Test endpoint to manually trigger slave-to-master lap send
    server.on("/timer/testSlaveToMaster", HTTP_POST, [this](AsyncWebServerRequest *request) {
        DEBUG("[Slave] testSlaveToMaster endpoint called\n");
        
        // Force call sendLapToMaster with a test lap time
        uint32_t testLapTime = 12345; // Test lap time in ms
        sendLapToMaster(testLapTime);
        
        JsonDocument doc(&webJsonAllocator);
        doc["status"] = "OK";
        doc["raceSyncMode"] = conf->getRaceSyncMode();
        doc["masterHostname"] = conf->getMasterHostname();
        doc["testLapTime"] = testLapTime;
        
        String output;
        serializeJson(doc, output);
        
        AsyncWebServerResponse *response = request->beginResponse(200, "application/json", output);
        response->addHeader("Access-Control-Allow-Origin", "*");
        request->send(response);
    });

    // Remote lap endpoint - receives lap data from slave devices
    server.on("/timer/remoteLap", HTTP_OPTIONS, [](AsyncWebServerRequest *request) {
        AsyncWebServerResponse *response = request->beginResponse(204);
        response->addHeader("Access-Control-Allow-Origin", "*");
        response->addHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
        response->addHeader("Access-Control-Allow-Headers", "Content-Type");
        request->send(response);
    });
    
    AsyncCallbackJsonWebHandler *remoteLapHandler = new AsyncCallbackJsonWebHandler("/timer/remoteLap", [this](AsyncWebServerRequest *request, JsonVariant &json) {
        if (conf->getReceiverRadio() == 2) {
            request->send(409, "application/json", "{\"status\":\"ERROR\",\"message\":\"C5 Multi does not accept chained timers\"}");
            return;
        }
        JsonObject jsonObj = json.as<JsonObject>();
        
        uint32_t lapTimeMs = jsonObj["lapTimeMs"] | 0;
        const char* pilotName = jsonObj["pilotName"] | "Unknown";
        const char* pilotPhonetic = jsonObj["pilotPhonetic"] | pilotName;
        uint32_t pilotColor = jsonObj["pilotColor"] | 0x0080FF;
        const char* slaveHostname = jsonObj["slaveHostname"] | "unknown";
        
        DEBUG("[Master] Received remote lap from %s: %u ms (pilot: %s)\n", slaveHostname, lapTimeMs, pilotName);
        
        // Broadcast to all connected clients via SSE
        if (transportMgr) {
            transportMgr->broadcastSlaveLapEvent(lapTimeMs, pilotName, pilotPhonetic, pilotColor, slaveHostname);
        }
        
        // Add CORS headers for cross-origin requests from slave devices
        AsyncWebServerResponse *response = request->beginResponse(200, "application/json", "{\"status\": \"OK\"}");
        response->addHeader("Access-Control-Allow-Origin", "*");
        request->send(response);
    });
    server.addHandler(remoteLapHandler);

    server.on("/timer/rssiStart", HTTP_POST, [this](AsyncWebServerRequest *request) {
        sendRssi = true;
        request->send(200, "application/json", "{\"status\": \"OK\"}");
        led->on(200);
    });

    server.on("/timer/rssiStop", HTTP_POST, [this](AsyncWebServerRequest *request) {
        sendRssi = false;
        request->send(200, "application/json", "{\"status\": \"OK\"}");
        led->on(200);
    });

    server.on("/config", HTTP_GET, [this](AsyncWebServerRequest *request) {
        std::shared_ptr<char> json;
        size_t length = 0;
        if (!conf->tryToJsonSnapshot(json, length, monitor)) {
            request->send(503, "application/json", "{\"error\":\"Configuration snapshot unavailable\"}");
            return;
        }
        request->send(request->beginResponse("application/json", length,
            [json, length](uint8_t* buffer, size_t maxLen, size_t index) -> size_t {
                if (index >= length) return 0;
                const size_t count = std::min(maxLen, length - index);
                memcpy(buffer, json.get() + index, count);
                return count;
            }));
        led->on(200);
    });

    server.on("/version", HTTP_GET, [this](AsyncWebServerRequest *request) {
        String versionStr = FPVGATE_VERSION_STRING();
        request->send(200, "text/plain", versionStr);
    });

    // Everything an updater needs to decide whether a given image belongs on
    // this device, and whether it will fit.
    //
    // /version alone is not enough. Nothing else reports which board this is,
    // and flashing another board's binary bricks it, so an updater would be
    // guessing from the chip model - which several boards share. Partition
    // sizes are reported as measured rather than as a layout version number,
    // so an updater can simply compare an image against the space that exists
    // instead of tracking which layout shipped when.
    // The current (or last) C5 race: every slot's laps so far, so a page
    // opened or reloaded mid-race can rebuild the lap table.
    server.on("/api/c5/race", HTTP_GET, [this](AsyncWebServerRequest *request) {
        if (!c5MultiPilot) {
            request->send(404, "application/json", "{\"error\":\"no C5 receiver\"}");
            return;
        }
        JsonDocument doc(&webJsonAllocator);
        doc["lapRevision"] = c5MultiPilot->lapRevision();
        doc["running"] = c5MultiPilot->running();
        doc["racers"] = c5MultiPilot->racerMask();
        doc["multi"] = c5MultiPilot->multiRace();
        C5RaceControl::Status raceState;
        if (c5RaceControl) {
            const auto state = c5RaceControl->status();
            raceState = state;
            doc["gateManaged"] = true;
            doc["eventManaged"] = state.eventManaged;
            doc["eventFailed"] = state.eventFailed;
            doc["error"] = state.error;
            doc["running"] = state.running;
            doc["busy"] = state.busy;
            doc["timestamp"] = state.timestamp;
            doc["savedTimestamp"] = state.savedTimestamp;
            doc["saveFailed"] = state.saveFailed;
            doc["practiceMode"] = state.practiceMode;
            doc["practiceUnsaved"] = state.practiceUnsaved;
            doc["stopReason"] = state.reason;
            doc["finished"] = c5MultiPilot->finishedMask();
        }
        JsonArray pilots = doc["pilots"].to<JsonArray>();
        uint32_t laps[C5MultiPilot::MAX_RACE_LAPS];
        for (uint8_t i = 0; i < C5Link::C5_MAX_PILOTS; ++i) {
            JsonObject p = pilots.add<JsonObject>();
            p["slot"] = i;
            p["frequency"] = conf->getC5Frequency(i);
            if (raceState.timestamp) {
                const auto& identity = raceState.roster[i];
                p["frequency"] = identity.frequency;
                p["name"] = identity.name;
                p["phonetic"] = identity.phonetic;
                p["color"] = identity.color;
            }
            p["totalLaps"] = c5MultiPilot->totalLaps(i);
            p["bestLapMs"] = c5MultiPilot->bestLapMs(i);
            p["best3Ms"] = c5MultiPilot->best3ConsecMs(i);
            JsonArray a = p["laps"].to<JsonArray>();
            const uint8_t n = c5MultiPilot->copyLaps(i, laps, C5MultiPilot::MAX_RACE_LAPS);
            for (uint8_t k = 0; k < n; ++k) a.add(laps[k]);
            // Every pass with the discarded ones marked, for the race screen.
            uint64_t discarded = 0;
            const uint8_t raw = c5MultiPilot->copyRawLaps(i, laps, C5MultiPilot::MAX_RACE_LAPS, &discarded);
            if (discarded) {
                JsonArray r = p["rawLaps"].to<JsonArray>();
                for (uint8_t k = 0; k < raw; ++k) r.add(laps[k]);
                JsonArray d = p["discarded"].to<JsonArray>();
                for (uint8_t k = 0; k < raw; ++k) if ((discarded >> k) & 1) d.add(k);
            }
        }
        String out;
        serializeJson(doc, out);
        request->send(200, "application/json", out);
    });

#ifdef C5_TIMING_TRACE
    server.on("/api/c5/trace", HTTP_POST, [this](AsyncWebServerRequest *request) {
        const int pilot = request->hasParam("node") ? request->getParam("node")->value().toInt() : 0;
        const int duration = request->hasParam("ms") ? request->getParam("ms")->value().toInt() : 140000;
        if (!c5MultiPilot || pilot < 0 || pilot >= 8 || duration < 1 || duration > 180000 ||
            !c5MultiPilot->startTrace(pilot, duration)) {
            request->send(409, "text/plain", "Trace busy, invalid, or no PSRAM");
            return;
        }
        request->send(200, "text/plain", "Armed");
    });
    server.on("/api/c5/trace", HTTP_DELETE, [this](AsyncWebServerRequest *request) {
        if (c5MultiPilot) c5MultiPilot->stopTrace();
        request->send(200, "text/plain", "Stopped");
    });
    server.on("/api/c5/trace", HTTP_GET, [this](AsyncWebServerRequest *request) {
        if (!c5MultiPilot) { request->send(404); return; }
        const auto info = c5MultiPilot->traceInfo();
        JsonDocument doc(&webJsonAllocator);
        doc["active"] = info.active; doc["full"] = info.full;
        doc["count"] = info.count; doc["firstUs"] = info.firstUs; doc["pilot"] = info.pilot;
        doc["recordBytes"] = sizeof(C5MultiPilot::TraceSample);
        String body; serializeJson(doc, body);
        request->send(200, "application/json", body);
    });
    server.on("/api/c5/trace.bin", HTTP_GET, [this](AsyncWebServerRequest *request) {
        size_t bytes = 0;
        const auto samples = c5MultiPilot ? c5MultiPilot->beginTraceRead(bytes) : nullptr;
        if (!samples) { request->send(409, "text/plain", "Stop the trace first, or no samples"); return; }
        request->onDisconnect([this]() { c5MultiPilot->endTraceRead(); });
        auto response = request->beginResponse(200, "application/octet-stream",
            reinterpret_cast<const uint8_t*>(samples), bytes);
        response->addHeader("Connection", "close");
        request->send(response);
    });
#endif

    // Manual lap for one C5 slot in the running race (?pilot=0..7). It goes
    // out as a normal "c5Lap" event and counts in the race like a pass.
    server.on("/api/c5/addLap", HTTP_POST, [this](AsyncWebServerRequest *request) {
        if (!c5MultiPilot || !request->hasParam("pilot")) {
            request->send(400, "application/json", "{\"error\":\"pilot required\"}");
            return;
        }
        const long pilot = request->getParam("pilot")->value().toInt();
        if (pilot < 0 || !c5MultiPilot->requestManualLap((uint8_t)pilot)) {
            request->send(409, "application/json", "{\"error\":\"no race running for that pilot\"}");
            return;
        }
        request->send(200, "application/json", "{\"status\":\"OK\"}");
    });

    // Mark a lap false, or restore it, during a running race
    // (?pilot=0..7&index=0..63&discard=1|0). The pass stays recorded.
    server.on("/api/c5/discardLap", HTTP_POST, [this](AsyncWebServerRequest *request) {
        if (!c5MultiPilot || !request->hasParam("pilot") || !request->hasParam("index")) {
            request->send(400, "application/json", "{\"error\":\"pilot and index required\"}");
            return;
        }
        const long pilot = request->getParam("pilot")->value().toInt();
        const long index = request->getParam("index")->value().toInt();
        const bool discard = !request->hasParam("discard") || request->getParam("discard")->value() != "0";
        if (pilot < 0 || pilot >= 8 || index < 0 || index >= C5MultiPilot::MAX_RACE_LAPS ||
            !c5MultiPilot->setLapDiscarded((uint8_t)pilot, (uint8_t)index, discard)) {
            request->send(409, "application/json", "{\"error\":\"no running race or lap for that pilot\"}");
            return;
        }
        request->send(200, "application/json", "{\"status\":\"OK\"}");
    });

    // Delete a single lap for one C5 slot during a running race (?pilot=0..7&index=0..63&merge=0|1).
    server.on("/api/c5/deleteLap", HTTP_POST, [this](AsyncWebServerRequest *request) {
        if (!c5MultiPilot || !request->hasParam("pilot") || !request->hasParam("index")) {
            request->send(400, "application/json", "{\"error\":\"pilot and index required\"}");
            return;
        }
        const long pilot = request->getParam("pilot")->value().toInt();
        const long index = request->getParam("index")->value().toInt();
        const bool merge = request->hasParam("merge") && request->getParam("merge")->value().toInt() != 0;
        if (pilot < 0 || pilot >= 8 || index < 0 || index >= C5MultiPilot::MAX_RACE_LAPS ||
            !c5MultiPilot->deleteLap((uint8_t)pilot, (uint8_t)index, merge)) {
            request->send(409, "application/json", "{\"error\":\"unable to delete lap\"}");
            return;
        }
        broadcastC5RaceSync();
        request->send(200, "application/json", "{\"status\":\"OK\"}");
    });

    // Keep a structured response for clients with older Calibration assets.
    server.on("/api/c5/race/recalculate", HTTP_POST, [](AsyncWebServerRequest *request) {
        request->send(409, "application/json",
                      "{\"error\":\"Live trace recalculation is unavailable. Use Visual Marshal on the saved race.\"}");
    });

    // Replace laps for one or more C5 slots during a running race (from mid-race Visual Marshal).
    auto *setLiveLapsHandler = new AsyncCallbackJsonWebHandler("/api/c5/race/setLaps", [this](AsyncWebServerRequest *request, JsonVariant &json) {
        if (!c5MultiPilot || !timer || !timer->isRaceRunning()) {
            request->send(409, "application/json", "{\"error\":\"no race running\"}");
            return;
        }
        JsonObject obj = json.as<JsonObject>();
        if (!obj["lapRevision"].is<uint32_t>()) {
            request->send(409, "application/json", "{\"error\":\"Reopen Visual Marshal to load the current laps\"}");
            return;
        }
        const JsonArray pilots = obj["pilots"].as<JsonArray>();
        if (!pilots.size() || pilots.size() > C5Link::C5_MAX_PILOTS) {
            request->send(400, "application/json", "{\"error\":\"invalid pilots array\"}");
            return;
        }
        C5MultiPilot::LapEdit edits[C5Link::C5_MAX_PILOTS];
        uint8_t count = 0;
        for (JsonVariant pilot : pilots) {
            const JsonArray times = pilot["lapTimes"].as<JsonArray>();
            if (!pilot["slot"].is<uint8_t>() || times.isNull() ||
                times.size() > C5MultiPilot::MAX_RACE_LAPS ||
                (!pilot["discarded"].isNull() && !pilot["discarded"].is<JsonArray>())) {
                request->send(400, "application/json", "{\"error\":\"invalid lap edit\"}");
                return;
            }
            auto& edit = edits[count++];
            edit.pilot = pilot["slot"].as<uint8_t>();
            edit.count = 0;
            edit.discarded = 0;
            for (JsonVariant ms : times) {
                if (!ms.is<uint32_t>() || ms.as<uint32_t>() == 0) {
                    request->send(400, "application/json", "{\"error\":\"invalid lap time\"}");
                    return;
                }
                edit.lapMs[edit.count++] = ms.as<uint32_t>();
            }
            for (JsonVariant index : pilot["discarded"].as<JsonArray>()) {
                if (!index.is<uint8_t>() || index.as<uint8_t>() >= edit.count) {
                    request->send(400, "application/json", "{\"error\":\"invalid discard index\"}");
                    return;
                }
                edit.discarded |= 1ULL << index.as<uint8_t>();
            }
        }
        if (!c5MultiPilot->replaceLapEdits(obj["lapRevision"].as<uint32_t>(), edits, count)) {
            request->send(409, "application/json", "{\"error\":\"Live laps changed or the practice buffer rolled. Reopen Visual Marshal or edit the saved race.\"}");
            return;
        }
        const uint32_t minLap = obj["minLapMs"] | 0u;
        if (minLap >= 500 && minLap <= 60000) {
            conf->setRaceLimits(conf->getMaxLaps(), (uint16_t)(minLap / 100u), conf->getMaxHeatTime30s());
            c5MultiPilot->setMinLapMs(minLap);
        }
        if (c5RaceControl) c5RaceControl->requestSyncRoster();
        broadcastC5RaceSync();
        request->send(200, "application/json", "{\"status\":\"OK\"}");
    });
    setLiveLapsHandler->setMaxContentLength(8192);
    server.addHandler(setLiveLapsHandler);

    // C5 firmware: an application image from FPVGateC5MK as the raw body.
    // It is checked as it arrives (c5ImageChunk) and kept in LittleFS until
    // POST /api/c5/update sends it to the C5 over the link.
    server.on("/api/c5/firmware", HTTP_POST,
        [this](AsyncWebServerRequest *request) {
            JsonDocument doc(&webJsonAllocator);
#ifdef FPVGATE_C5MK_AIO
            // Collect the HTTP body in request-owned PSRAM. Disconnecting before
            // completion frees the buffer without touching flash or the receiver.
            if (c5Upload_ != request) {
                request->send(409, "text/plain", "Another upload is active or the body is missing");
                return;
            }
            c5Upload_ = nullptr;
            if (!request->_tempObject || !request->contentLength()) {
                request->send(400, "text/plain", "Missing, oversized or unbuffered C5 firmware");
                return;
            }
            if (!c5Link || !c5Link->online(millis()) || timer->isRaceRunning() ||
                (c5RaceControl && c5RaceControl->status().busy) || !c5Link->pauseForStorage()) {
                request->send(409, "text/plain", "C5 receiver busy or pause unacknowledged");
                return;
            }
            const size_t total = request->contentLength();
            const bool watched = esp_task_wdt_status(nullptr) == ESP_OK;
            auto *body = static_cast<uint8_t *>(request->_tempObject);
            for (size_t offset = 0; offset < total; offset += 4096) {
                const size_t count = min(size_t(4096), total - offset);
                c5ImageChunk(body + offset, count, offset, total);
                if (c5Image_.error[0]) break;
                if (watched) esp_task_wdt_reset();
                vTaskDelay(1);
            }
            c5Link->resumeAfterStorage();
#endif
            if (!c5Image_.ok) {
                doc["error"] = c5Image_.error[0] ? c5Image_.error : "No file received";
            } else {
                doc["version"] = c5Image_.version;
                doc["board"] = c5Image_.board;
                doc["size"] = c5Image_.size;
            }
            String out;
            serializeJson(doc, out);
            request->send(c5Image_.ok ? 200 : 400, "application/json", out);
        },
        nullptr,
        [this](AsyncWebServerRequest *request, uint8_t *data, size_t len, size_t index, size_t total) {
#ifdef FPVGATE_C5MK_AIO
            if (!index && !c5Upload_) {
                c5Upload_ = request;
                request->onDisconnect([this, request]() {
                    if (c5Upload_ == request) c5Upload_ = nullptr;
                });
                if (total >= 80 && total <= C5_IMAGE_MAX_BYTES)
                    request->_tempObject = heap_caps_malloc(total, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
            }
            if (c5Upload_ == request && request->_tempObject && index <= total && len <= total - index)
                memcpy(static_cast<uint8_t *>(request->_tempObject) + index, data, len);
#else
            c5ImageChunk(data, len, index, total);
#endif
        });

    server.on("/api/c5/update", HTTP_POST, [this](AsyncWebServerRequest *request) {
        const char *why = nullptr;
        if (sdSetup_.active()) why = "Wait for SD card setup to finish";
        else if (!c5Link || !c5Link->online(millis())) why = "The C5 isn't connected";
        else if (c5Link->firmware() < 3) why = "This C5's firmware can't be updated over the link. Flash it over USB once.";
        else if (!c5Image_.ok) why = "Choose a C5 firmware file first";
        else if (strcmp(c5Image_.board, c5Link->board()) != 0) why = "That firmware is for a different C5 board";
        else if (timer->isRaceRunning()) why = "Stop the race first";
        else if (!c5Link->requestUpdate(C5_IMAGE_PATH, c5Image_.size, c5Image_.sha256, c5Image_.version))
            why = "An update is already running";
        if (why) {
            JsonDocument doc(&webJsonAllocator);
            doc["error"] = why;
            String out;
            serializeJson(doc, out);
            request->send(409, "application/json", out);
            return;
        }
        request->send(200, "application/json", "{\"status\":\"OK\"}");
    });

    server.on("/api/c5/restoreUart", HTTP_POST, [this](AsyncWebServerRequest *request) {
        const char *why = nullptr;
        if (!c5Link || !c5Link->started()) why = "The C5 link is not enabled";
        else if (networkLocked()) why = "Stop the race first";
        else if (c5Link->updating()) why = "Wait for the C5 update to finish";
        if (why) {
            JsonDocument doc(&webJsonAllocator);
            doc["error"] = why;
            String out;
            serializeJson(doc, out);
            request->send(409, "application/json", out);
            return;
        }
#ifdef FPVGATE_BENCH_RH_PROBE
        if (request->hasParam("probeRh")) {
            c5Link->requestRhProbe();
            request->send(200, "application/json", "{\"status\":\"OK\",\"action\":\"probeRh\"}");
            return;
        }
#endif
        c5Link->requestRestoreUart();
        request->send(200, "application/json", "{\"status\":\"OK\"}");
    });

    // The C5's firmware, the image waiting to be sent, and update progress.
    server.on("/api/c5/monitor", HTTP_GET, [this](AsyncWebServerRequest *request) {
        JsonDocument doc(&webJsonAllocator);
        const uint32_t nowMs = millis();
        const bool enabled = conf && conf->getReceiverRadio() == 2;
        doc["enabled"] = enabled;
        doc["present"] = (c5Link != nullptr && c5Link->started());
        if (c5Link && c5Link->started()) {
            const bool isOnline = c5Link->online(nowMs);
            if (isOnline && !c5Link->updating()) {
                c5Link->requestHealth();
            }
            const C5Link::Identity id = c5Link->identity(nowMs);
            const C5Link::Health h = c5Link->health(nowMs);
            doc["online"] = isOnline;
            doc["hearsS3"] = c5Link->hearsS3();
            doc["hearingKnown"] = c5Link->hearingKnown();
            // state() keeps the last status the C5 sent, which is stale once
            // the link has dropped.
            doc["state"] = isOnline ? c5Link->state() : "OFFLINE";
            doc["scanMode"] = c5Link->scanMode();
            doc["firmware"] = c5Link->firmware();
            doc["version"] = id.version[0] ? id.version : c5Link->version();
            doc["board"] = id.board[0] ? id.board : c5Link->board();
            doc["serial"] = id.serial;
            doc["gain"] = c5Link->reportedGain();
            doc["enabledPilots"] = c5Link->enabledCount();
            doc["heartbeatAgeMs"] = c5Link->lastHeartbeatMs() ? (nowMs - c5Link->lastHeartbeatMs()) : 0;

            JsonObject link = doc["link"].to<JsonObject>();
            link["rxBytes"] = c5Link->rxBytes();
            link["txBytes"] = c5Link->txBytes();
            link["acceptedSamples"] = c5Link->acceptedSamples();
            link["scanRecords"] = c5Link->scanRecords();
            link["sampleSequenceGaps"] = c5Link->sampleSequenceGaps();
            link["sampleQueueDrops"] = c5Link->sampleQueueDrops();
            link["badRecords"] = c5Link->badRecords();
            link["badCrcs"] = c5Link->badCrcs();
            link["badLengths"] = c5Link->badLengths();
            link["badShapes"] = c5Link->badShapes();
            link["uartFifoOverflows"] = c5Link->uartFifoOverflows();
            link["uartBufferFull"] = c5Link->uartBufferFull();
            link["uartFrameErrors"] = c5Link->uartFrameErrors();
            link["maxPollGapUs"] = c5Link->maxPollGapUs();
            link["deafEvents"] = c5Link->deafEvents();
            link["echoLines"] = c5Link->echoLines();

            JsonArray rssiArr = doc["rssi"].to<JsonArray>();
            for (uint8_t i = 0; i < C5Link::C5_MAX_PILOTS; ++i) {
                rssiArr.add(isOnline ? c5Link->rssi(i) : 0);
            }

            JsonObject health = doc["health"].to<JsonObject>();
            health["supported"] = h.valid;
            if (h.valid) {
                health["uptimeSec"] = h.uptimeSec;
                health["freeHeap"] = h.freeHeap;
                health["minFreeHeap"] = h.minFreeHeap;
                health["largestBlock"] = h.largestBlock;
                if (h.tempC10 != -999) health["tempC"] = h.tempC10 / 10.0f;
                else health["tempC"] = nullptr;
                health["resetReason"] = h.resetReason;
                health["cycles"] = h.cycles;
                health["abortedCycles"] = h.abortedCycles;
                health["radioTimeouts"] = h.radioTimeouts;
                health["radioIncomplete"] = h.radioIncomplete;
                health["uartBadLines"] = h.uartBadLines;
                health["uartDriverErrors"] = h.uartDriverErrors;
                health["ageMs"] = h.ageMs;
            }
        }
        String result;
        serializeJson(doc, result);
        request->send(200, "application/json", result);
    });
    server.on("/api/c5/update", HTTP_GET, [this](AsyncWebServerRequest *request) {
        static const char *const states[] = {"idle", "starting", "sending", "finishing", "restarting", "done", "failed"};
        JsonDocument doc(&webJsonAllocator);
        if (c5Link) {
            JsonObject link = doc["link"].to<JsonObject>();
            link["commandsSent"] = c5Link->commandsSent();
            link["bytesWritten"] = c5Link->commandBytesWritten();
            link["writeFailures"] = c5Link->commandWriteFailures();
            link["txBytes"] = c5Link->txBytes();
            link["chunkWriteFailures"] = c5Link->chunkWriteFailures();
            link["maxPollGapUs"] = c5Link->maxPollGapUs();
            link["fifoOverflows"] = c5Link->uartFifoOverflows();
            link["bufferFull"] = c5Link->uartBufferFull();
            link["frameErrors"] = c5Link->uartFrameErrors();
            link["badRecords"] = c5Link->badRecords();
            link["lastHeartbeatMs"] = c5Link->lastHeartbeatMs();
            link["lastPollUs"] = c5Link->lastPollUs();
            link["lastRxMs"] = c5Link->lastRxMs();
            link["lastValidMs"] = c5Link->lastValidMs();
            link["rxBytes"] = c5Link->rxBytes();
            link["driverInstalled"] = uart_is_driver_installed(UART_NUM_1);
            link["portAssigned"] = c5Link->started();
            link["txPin"] = C5_UART_TX_PIN;
            link["rxPin"] = C5_UART_RX_PIN;
            link["txSignal"] = REG_READ(GPIO_FUNC0_OUT_SEL_CFG_REG + 4 * C5_UART_TX_PIN) & GPIO_FUNC0_OUT_SEL;
            link["expectedTxSignal"] = U1TXD_OUT_IDX;
            if (TaskHandle_t task = xTaskGetHandle("c5Task"))
                link["taskPriority"] = (unsigned)uxTaskPriorityGet(task);
            link["sampleQueueBytes"] = c5Link->sampleQueueBytes();
            link["sampleQueueExternal"] = c5Link->sampleQueueExternal();
            // Commands the C5 reports hearing; absent for firmware without it.
            if (c5Link->hearingKnown()) link["c5Heard"] = c5Link->c5Heard();
            link["deafEvents"] = c5Link->deafEvents();
            link["echoLines"] = c5Link->echoLines();
            // Read-only pad and UART routing, to see what the RX pin really
            // listens to. A software restart keeps the GPIO matrix, so this
            // also shows state left by the image before.
            JsonObject pads = link["pads"].to<JsonObject>();
            auto outSel = [](int pin) { return REG_READ(GPIO_FUNC0_OUT_SEL_CFG_REG + 4 * pin); };
            const uint32_t rxOut = outSel(C5_UART_RX_PIN);
            const uint32_t enable = REG_READ(GPIO_ENABLE_REG), level = REG_READ(GPIO_IN_REG);
            pads["rxOutSignal"] = rxOut & GPIO_FUNC0_OUT_SEL;                  // 256 = plain GPIO
            pads["rxOenBySoftware"] = (rxOut & GPIO_FUNC0_OEN_SEL) != 0;
            pads["rxOutputEnabled"] = (enable >> C5_UART_RX_PIN) & 1;
            pads["txOutputEnabled"] = (enable >> C5_UART_TX_PIN) & 1;
            pads["rxLevel"] = (level >> C5_UART_RX_PIN) & 1;
            pads["txLevel"] = (level >> C5_UART_TX_PIN) & 1;
            const uint32_t rxMux = REG_READ(GPIO_PIN_MUX_REG[C5_UART_RX_PIN]);
            pads["rxMuxFunc"] = (rxMux >> MCU_SEL_S) & MCU_SEL;                // 1 = GPIO matrix
            pads["rxInputEnabled"] = (rxMux & FUN_IE) != 0;
            pads["rxPullUp"] = (rxMux & FUN_PU) != 0;
            const uint32_t inSel = REG_READ(GPIO_FUNC0_IN_SEL_CFG_REG + 4 * U1RXD_IN_IDX);
            pads["u1rxFromPin"] = inSel & GPIO_FUNC0_IN_SEL;                   // expect C5_UART_RX_PIN
            pads["u1rxViaMatrix"] = (inSel & GPIO_SIG0_IN_SEL) != 0;
            const uint32_t conf0 = REG_READ(UART_CONF0_REG(1));
            pads["uartLoopback"] = (conf0 & UART_LOOPBACK) != 0;
            pads["uartRxInverted"] = (conf0 & UART_RXD_INV) != 0;
            pads["uartTxInverted"] = (conf0 & UART_TXD_INV) != 0;
            // Every pad whose matrix output is UART1 TX (GPIO 0-48).
            uint64_t u1tx = 0;
            for (int pin = 0; pin < SOC_GPIO_PIN_COUNT; ++pin)
                if (GPIO_IS_VALID_OUTPUT_GPIO(pin) && (outSel(pin) & GPIO_FUNC0_OUT_SEL) == U1TXD_OUT_IDX) u1tx |= 1ULL << pin;
            char mask[19];
            snprintf(mask, sizeof(mask), "0x%012llx", (unsigned long long)u1tx);
            pads["u1txPads"] = mask;
            // Raw registers that can join or drive pads outside the digital
            // matrix: RTC IO (touch/analog mux), touch scan, SAR ADC, IO_MUX
            // and pad driver for TX and RX. Decoded by hand.
            JsonObject raw = pads["raw"].to<JsonObject>();
            auto hex = [&](const char *name, uint32_t v) {
                char b[11];
                snprintf(b, sizeof(b), "0x%08lx", (unsigned long)v);
                raw[name] = b;
            };
            hex("rtcTouchPad4", REG_READ(RTC_IO_TOUCH_PAD4_REG));
            hex("rtcTouchPad5", REG_READ(RTC_IO_TOUCH_PAD5_REG));
            hex("rtcGpioEnable", REG_READ(RTC_GPIO_ENABLE_REG));
            hex("rtcGpioOut", REG_READ(RTC_GPIO_OUT_REG));
            hex("rtcGpioIn", REG_READ(RTC_GPIO_IN_REG));
            hex("touchCtrl2", REG_READ(RTC_CNTL_TOUCH_CTRL2_REG));
            hex("touchScanCtrl", REG_READ(RTC_CNTL_TOUCH_SCAN_CTRL_REG));
            hex("sensTouchConf", REG_READ(SENS_SAR_TOUCH_CONF_REG));
            hex("sensMeas1Ctrl1", REG_READ(SENS_SAR_MEAS1_CTRL1_REG));
            hex("sensMeas1Ctrl2", REG_READ(SENS_SAR_MEAS1_CTRL2_REG));
            hex("sensMeas1Mux", REG_READ(SENS_SAR_MEAS1_MUX_REG));
            hex("sensPeriClkGate", REG_READ(SENS_SAR_PERI_CLK_GATE_CONF_REG));
            hex("saradcCtrl", REG_READ(APB_SARADC_CTRL_REG));
            hex("saradcCtrl2", REG_READ(APB_SARADC_CTRL2_REG));
            hex("ioMux4", REG_READ(GPIO_PIN_MUX_REG[C5_UART_TX_PIN]));
            hex("ioMux5", REG_READ(GPIO_PIN_MUX_REG[C5_UART_RX_PIN]));
            hex("gpioPin4", REG_READ(GPIO_PIN0_REG + 4 * C5_UART_TX_PIN));
            hex("gpioPin5", REG_READ(GPIO_PIN0_REG + 4 * C5_UART_RX_PIN));
            hex("outSel4", outSel(C5_UART_TX_PIN));
            hex("outSel5", outSel(C5_UART_RX_PIN));
            // Pad hold latches a pad's output regardless of its registers.
            hex("rtcPadHold", REG_READ(RTC_CNTL_PAD_HOLD_REG));
            hex("digPadHold", REG_READ(RTC_CNTL_DIG_PAD_HOLD_REG));
            hex("digIso", REG_READ(RTC_CNTL_DIG_ISO_REG));
        }
        JsonObject c5 = doc["c5"].to<JsonObject>();
        c5["online"] = c5Link && c5Link->online(millis());
        c5["hearsS3"] = !c5Link || c5Link->hearsS3();
        c5["firmware"] = c5Link ? c5Link->firmware() : 0;
        c5["version"] = c5Link ? c5Link->version() : "";
        c5["board"] = c5Link ? c5Link->board() : "";
        if (c5Image_.ok) {
            JsonObject image = doc["image"].to<JsonObject>();
            image["version"] = c5Image_.version;
            image["board"] = c5Image_.board;
            image["size"] = c5Image_.size;
            char digest[65];
            for (size_t i = 0; i < sizeof(c5Image_.sha256); ++i)
                snprintf(digest + 2 * i, 3, "%02x", c5Image_.sha256[i]);
            image["sha256"] = digest;
        }
        if (c5Link) {
            doc["state"] = states[(uint8_t)c5Link->updateState()];
            doc["sent"] = c5Link->updateAcked();
            doc["size"] = c5Link->updateSize();
            doc["error"] = c5Link->updateError();
        }
        String out;
        serializeJson(doc, out);
        request->send(200, "application/json", out);
    });

    server.on("/api/system/info", HTTP_GET, [this](AsyncWebServerRequest *request) {
        JsonDocument doc(&webJsonAllocator);
        doc["version"] = FPVGATE_VERSION_STRING();
        doc["board"] = FPVGATE_BOARD_ID;
        doc["chip"] = ESP.getChipModel();
        doc["chipRevision"] = ESP.getChipRevision();
        doc["flashSize"] = ESP.getFlashChipSize();
        doc["sdkVersion"] = ESP.getSdkVersion();
        doc["uptimeSec"] = (uint32_t)(millis() / 1000UL);
        const float s3TempC = temperatureRead();
        if (isfinite(s3TempC) && s3TempC > -40.0f && s3TempC < 130.0f) {
            doc["tempC"] = roundf(s3TempC * 10.0f) / 10.0f;
        } else {
            doc["tempC"] = nullptr;
        }
        doc["heapFree"] = heap_caps_get_free_size(MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT);
        doc["heapLow"] = heapLow;
        doc["heapLargest"] = heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT);
        doc["psramSize"] = ESP.getPsramSize();
        doc["psramFree"] = ESP.getFreePsram();
        doc["busyRefusals"] = busyRefusals;
        doc["requestsNow"] = activeRequests;
        JsonObject rhPasses = doc["rhPasses"].to<JsonObject>();
        rhPasses["sent"] = rhPassCounts_.sent;
        rhPasses["discarded"] = rhPassCounts_.discarded;
        rhPasses["noClient"] = rhPassCounts_.noClient;
        rhPasses["queueFull"] = rhPassCounts_.queueFull;
        rhPasses["unlinked"] = rhPassCounts_.unlinked;
        rhPasses["linkLost"] = rhPassCounts_.linkLost;
        rhPasses["c5QueueFull"] = c5MultiPilot ? c5MultiPilot->passQueueFull() : 0;
        if (lowHeap.free != UINT32_MAX) {
            JsonObject low = doc["lowHeap"].to<JsonObject>();
            low["free"] = lowHeap.free;
            low["largest"] = lowHeap.largest;
            low["agoMs"] = millis() - lowHeap.atMs;
            low["requests"] = lowHeap.requests;
            low["files"] = lowHeap.files;
            low["eventClients"] = lowHeap.eventClients;
            low["eventWaiting"] = lowHeap.eventWaiting;
            low["rhClients"] = lowHeap.rhClients;
            low["rhWaiting"] = lowHeap.rhWaiting;
            low["wifiRssi"] = lowHeap.wifiRssi;
        }
        if (request->hasParam("resetHeapLow")) {
            heapLow = UINT32_MAX;
            lowHeap = LowHeapSnapshot();
        }
#ifdef FPVGATE_ETH_W5500
        doc["ethSupported"] = true;
        JsonObject ethernet = doc["ethernet"].to<JsonObject>();
        char ethIp[16];
        ethnet_ip_string(ethIp, sizeof(ethIp));
        ethernet["link"] = ethnet_link_up();
        ethernet["ip"] = ethIp;
        ethernet["fixed"] = ethnet_is_static();
        ethernet["mbps"] = ethnet_speed_mbps();
        ethernet["fullDuplex"] = ethnet_full_duplex();
        ethnet_w5500_stats_t w5500;
        ethnet_w5500_stats(&w5500);
        JsonObject counters = ethernet["w5500"].to<JsonObject>();
        counters["rxFrames"] = w5500.rx_frames;
        counters["rxTcp80"] = w5500.rx_tcp80;
        counters["rxBufKb"] = ethnet_w5500_rxbuf_kb();
        counters["rxErrors"] = w5500.rx_errors;
        counters["rxNoMem"] = w5500.rx_nomem;
        counters["rxMissedEdges"] = w5500.rx_missed_edges;
        counters["txFrames"] = w5500.tx_frames;
        counters["txFull"] = w5500.tx_full;
        counters["txTimeout"] = w5500.tx_timeout;
        counters["txErrors"] = w5500.tx_errors;
        counters["phycfgrBoot"] = ethnet_boot_phycfgr();
        counters["phycfgr"] = ethnet_w5500_phycfgr();
#else
        doc["ethSupported"] = false;
#endif

        // Which application slot is running, and how much room the other one
        // has. An over-the-air application update is written to the inactive
        // slot, so that is the size a firmware image must fit into.
        const esp_partition_t *running = esp_ota_get_running_partition();
        const esp_partition_t *next = esp_ota_get_next_update_partition(NULL);
        JsonObject app = doc["app"].to<JsonObject>();
        if (running) {
            app["running"] = running->label;
            app["size"] = running->size;
        }
        app["used"] = ESP.getSketchSize();
        if (next) {
            app["updateSlot"] = next->label;
            app["updateSize"] = next->size;
        }

        // The filesystem partition is written in place, so its actual size is
        // the hard limit on a filesystem image. This is what stops a device on
        // the old 1MB table being offered a 3.875MB image it cannot hold.
        const esp_partition_t *fs = esp_partition_find_first(
            ESP_PARTITION_TYPE_DATA, ESP_PARTITION_SUBTYPE_DATA_SPIFFS, NULL);
        if (fs) {
            JsonObject f = doc["filesystem"].to<JsonObject>();
            f["offset"] = fs->address;
            f["size"] = fs->size;
            // "verified", "failed" (interrupted filesystem update; see
            // asset_manifest.h) or "unverified" (image without a manifest).
            f["assets"] = webAssets.stateName();
            if (webAssets.state == AssetManifestResult::Failed) f["assetError"] = webAssets.bad;
        }

        // Present only on the newer table. Its absence tells an updater the
        // device is still on the original layout without needing a version.
        const esp_partition_t *core = esp_partition_find_first(
            ESP_PARTITION_TYPE_DATA, ESP_PARTITION_SUBTYPE_DATA_COREDUMP, NULL);
        doc["hasCoredumpPartition"] = core != NULL;

        String out;
        serializeJson(doc, out);
        request->send(200, "application/json", out);
    });

    // Reboot on request. Needed because ElegantOTA's auto-reboot is disabled:
    // a full update is a filesystem upload followed by a firmware upload, and
    // restarting between the two would leave new firmware running against the
    // old filesystem. The caller reboots once both have landed.
    //
    // The reply is sent first and the restart deferred, so the client sees a
    // response rather than a dropped connection.
#ifdef C5_UART_TRACE
    server.on("/api/c5/diagState", HTTP_GET, [this](AsyncWebServerRequest *request) {
        JsonDocument doc(&webJsonAllocator);
        if (eventDirector) {
            doc["eventError"] = eventDirector->error();
            doc["eventLocked"] = eventDirector->debugLocked();
            doc["eventActive"] = eventDirector->debugActive();
        }
        for (const char* name : {"loopTask", "c5Task", "async_tcp", "rssi_write"}) {
            if (TaskHandle_t task = xTaskGetHandle(name)) {
                doc[name]["priority"] = (unsigned)uxTaskPriorityGet(task);
                doc[name]["state"] = (int)eTaskGetState(task);
            }
        }
        String result; serializeJson(doc, result);
        request->send(200, "application/json", result);
    });
    // Bench-only A/B control. Never present in a normal firmware build.
    server.on("/api/c5/diagPriority", HTTP_POST, [this](AsyncWebServerRequest *request) {
        if (timer->isRaceRunning() || (c5RaceControl && c5RaceControl->status().busy)) {
            request->send(409, "text/plain", "Stop the race first"); return;
        }
        if (!request->hasParam("priority", true)) {
            request->send(400, "text/plain", "priority required"); return;
        }
        const String value = request->getParam("priority", true)->value();
        if (value != "3" && value != "12") {
            request->send(400, "text/plain", "Only diagnostic priorities 3 and 12 are supported"); return;
        }
        TaskHandle_t task = xTaskGetHandle("c5Task");
        if (!task) { request->send(409, "text/plain", "Receiver task missing"); return; }
        vTaskPrioritySet(task, value.toInt());
        char result[48];
        snprintf(result, sizeof(result), "{\"priority\":%u}", (unsigned)uxTaskPriorityGet(task));
        request->send(200, "application/json", result);
    });
#endif
    server.on("/api/system/reboot", HTTP_POST, [this](AsyncWebServerRequest *request) {
        if (sdSetup_.active()) {
            request->send(409, "text/plain", "Wait for SD card setup to finish");
            return;
        }
        if (networkLocked()) {
            request->send(409, "text/plain", "Stop the race first");
            return;
        }
        request->send(200, "application/json", "{\"status\":\"OK\",\"message\":\"Rebooting\"}");
        _rebootRequestedMs = millis();
    });

    AsyncCallbackJsonWebHandler *configJsonHandler = new AsyncCallbackJsonWebHandler("/config", [this](AsyncWebServerRequest *request, JsonVariant &json) {
        JsonObject jsonObj = json.as<JsonObject>();
        if (timer->isRaceRunning() && conf->getReceiverRadio() == 2) {
            // Allow mid-race threshold, minLap, gain, channel, and pilot roster edits
            // (flash persistence is deferred until Stop); only reject switching receiver hardware.
            if (!jsonObj["receiverRadio"].isNull() && jsonObj["receiverRadio"].as<int>() != 2) {
                request->send(409, "application/json", "{\"status\":\"ERROR\",\"message\":\"Stop the race before switching receiver type\"}");
                return;
            }
        }
#ifdef DEBUG_OUT
        serializeJsonPretty(jsonObj, DEBUG_OUT);
        DEBUG("\n");
#endif
        if (!jsonObj["wifiPolicy"].isNull() && (!jsonObj["wifiPolicy"].is<uint16_t>() ||
            !GateWifi::valid(jsonObj["wifiPolicy"].as<uint16_t>()))) {
            request->send(400, "application/json", "{\"message\":\"Invalid Wi-Fi policy\"}");
            return;
        }
        if (!jsonObj["wifiRegion"].isNull() && GateWifi::regionFromId(jsonObj["wifiRegion"].as<const char*>()) < 0) {
            request->send(400, "application/json", "{\"message\":\"Invalid Wi-Fi region\"}");
            return;
        }
        // The stored fields hold 32 characters. A longer value would be cut
        // short and the gate could no longer join its network.
        if (strlen(jsonObj["ssid"] | "") > 32 || strlen(jsonObj["pwd"] | "") > 32) {
            request->send(400, "application/json", "{\"message\":\"Wi-Fi name and password can be up to 32 characters\"}");
            return;
        }
        if (networkLocked() && ((!jsonObj["wifiPolicy"].isNull() && jsonObj["wifiPolicy"] != conf->wifiPolicy()) ||
            (!jsonObj["wifiRegion"].isNull() && GateWifi::regionFromId(jsonObj["wifiRegion"].as<const char*>()) != (int)conf->wifiRegion()) ||
            (!jsonObj["ssid"].isNull() && strcmp(jsonObj["ssid"] | "", conf->getSsid())) ||
            (!jsonObj["pwd"].isNull() && strcmp(jsonObj["pwd"] | "", conf->getPassword())))) {
            request->send(409, "application/json", "{\"message\":\"Stop the race first\"}");
            return;
        }
        conf->fromJson(jsonObj);
#ifdef HAS_RGB_LED
        if (g_rgbLed && !jsonObj["ledCount"].isNull()) {
            g_rgbLed->setLedCount(conf->getLedCount());
        }
#endif
        if (timer->isRaceRunning() && conf->getReceiverRadio() == 2 && c5MultiPilot) {
            c5MultiPilot->setMinLapMs(conf->getMinLapMs());
            c5MultiPilot->updateLiveRoster();
            if (c5RaceControl) c5RaceControl->requestSyncRoster();
            broadcastC5RaceSync();
        }
#ifdef FPVGATE_ETH_W5500
        if (!jsonObj["ethStaticEnabled"].isNull() || !jsonObj["ethIp"].isNull() ||
            !jsonObj["ethSubnet"].isNull() || !jsonObj["ethGateway"].isNull() ||
            !jsonObj["ethDns"].isNull() || !jsonObj["ethDhcpTimeoutSec"].isNull()) {
            pendingEthConfigure_ = true;
        }
        const bool ethDeferred = pendingEthConfigure_ && networkLocked();
#else
        const bool ethDeferred = false;
#endif
        
        // Update battery monitor voltage divider if it changed
#ifdef HAS_BATTERY_MONITOR
        if (!jsonObj["batteryVoltageDivider"].isNull() && monitor) {
            float ratio = conf->getBatteryVoltageDivider();
            monitor->setVoltageDivider(ratio);
            DEBUG("Battery voltage divider updated to %.1f\n", ratio);
        }
#endif
        
        // Always notify other connected clients (and the LCD) that config has
        // been touched so they can refresh. We accept the minor extra SSE
        // traffic from no-op POSTs in return for reliable multi-client live
        // sync (e.g. RSSI threshold sliders across two browsers).
        triggerConfigUpdated();
        
        request->send(200, "application/json", ethDeferred
            ? "{\"status\": \"OK\", \"ethernetDeferred\": true}"
            : "{\"status\": \"OK\"}");
        led->on(200);
    });

    // Serve audio files from canonical voice_* directories with legacy fallback routes.
    auto handleAudioFileRequest = [this](AsyncWebServerRequest *request) {
        String path = request->url();
        DEBUG("Audio request: %s\n", path.c_str());

#ifdef HAS_SD_CARD_SUPPORT
        if (storage->isSDAvailable() && storage->exists(path)) {
            DEBUG("Serving from SD: %s\n", path.c_str());
            request->send(SD, path, "audio/mpeg");
            return;
        }
#endif
        if (LittleFS.exists(path)) {
            DEBUG("Serving from LittleFS: %s\n", path.c_str());
            request->send(LittleFS, path, "audio/mpeg");
            return;
        }

        DEBUG("Audio file not found: %s\n", path.c_str());
        request->send(404, "text/plain", "Audio file not found");
    };

    const char* audioRoutes[] = {
        "/voice_default_en/*",
        "/voice_rachel_en/*",
        "/voice_adam_en/*",
        "/voice_antoni_en/*",
        "/voice_matilda_en/*",
        "/voice_german_de/*",
        "/voice_spanish_es/*",
        "/voice_french_fr/*",
        "/voice_en/*",
        "/voice_de/*",
        "/voice_es/*",
        "/voice_fr/*",
        "/sounds_default/*",
        "/sounds_rachel/*",
        "/sounds_adam/*",
        "/sounds_antoni/*",
        "/sounds_matilda/*",
        "/sounds/*",
    };
    for (const char* route : audioRoutes) {
        server.on(route, HTTP_GET, handleAudioFileRequest);
    }
    
    // RotorHazard plugin 2. The plugin reads the slots here, keeps its clock
    // in step through /api/rh/clock (which also keeps the link alive), tunes
    // slots through /api/rh/node and listens for "rhPass" and "rhRssi" on
    // /events. Times are esp_timer microseconds since boot.
    server.on("/api/rh/info", HTTP_GET, [this](AsyncWebServerRequest *request) {
        JsonDocument doc(&webJsonAllocator);
        const bool c5 = conf->getReceiverRadio() == 2;
        doc["api"] = 2;   // 2: passes and RSSI on /api/rh/events
        doc["passSeq"] = ApiV1::rhReplayAvailable();
        doc["version"] = FPVGATE_VERSION_STRING();
        doc["board"] = FPVGATE_BOARD_ID;
        doc["radio"] = conf->getReceiverRadio();
        doc["rssiMax"] = 255;
        if (c5) doc["rawMax"] = 1023;
        if (c5) {
            JsonObject filter = doc["filter"].to<JsonObject>();
            filter["kind"] = C5MultiPilot::medianWindowMs() ? "shared-median" : "legacy-ema";
            filter["medianMs"] = C5MultiPilot::medianWindowMs();
            filter["extraHostEma"] = C5MultiPilot::medianWindowMs() == 0;
        }   // rhRssi "raw" and rhPass "rawPeak"; levels are raw / 4
        doc["minMhz"] = c5 ? C5_MIN_MHZ : 5645;
        doc["maxMhz"] = c5 ? C5_MAX_MHZ : 5945;
        JsonArray nodes = doc["nodes"].to<JsonArray>();
        for (uint8_t i = 0; i < (c5 ? C5Link::C5_MAX_PILOTS : 1); ++i) {
            JsonObject node = nodes.add<JsonObject>();
            node["frequency"] = c5 ? conf->getC5Frequency(i) : conf->getFrequency();
            node["enter"] = c5 ? conf->getC5EnterRssi(i) : conf->getEnterRssi();
            node["exit"] = c5 ? conf->getC5ExitRssi(i) : conf->getExitRssi();
            node["name"] = c5 ? conf->getC5PilotName(i) : conf->getPilotName();
        }
        doc["us"] = esp_timer_get_time();
        String output;
        serializeJson(doc, output);
        request->send(200, "application/json", output);
    });

#ifdef FPVGATE_USB_NET
    // USB networking health, readable over Wi-Fi when USB itself has stalled.
    // Counters only: no lwIP or USB calls, so it can't block on either.
    // ?repair=0 / ?repair=1 switches the TX-FIFO-empty repair for bench A/B
    // tests (not saved; it is on after every boot).
    server.on("/api/usbnet/status", HTTP_GET, [](AsyncWebServerRequest *request) {
        if (request->hasParam("repair")) usbnet_txfe_set_enabled(request->getParam("repair")->value() != "0");
        usbnet_counters_t c = {};
        usbnet_counters(&c);
        usbnet_dhcp_status_t d = {};
        usbnet_dhcp_status(&d);
        usbnet_txfe_status_t t = {};
        usbnet_txfe_status(&t);
        JsonDocument doc(&webJsonAllocator);
        doc["uptimeS"] = millis() / 1000;
        doc["resetReason"] = (int)esp_reset_reason();
        doc["poolBytes"] = c.pool_bytes;
        doc["poolExternal"] = c.pool_external;
        doc["heap"] = ESP.getFreeHeap();
        doc["heapMin"] = ESP.getMinFreeHeap();
        doc["rx"] = c.rx;
        doc["rxBeforeReady"] = c.rx_before_ready;
        doc["mode"] = c.rndis ? "rndis" : "ncm";
        doc["modeSwitches"] = c.mode_switches;
        doc["dataReady"] = c.data_ready;
        doc["queued"] = c.queued;
        doc["sent"] = c.sent;
        doc["dropped"] = c.dropped;
        doc["deferLost"] = c.defer_lost;
        doc["poolFree"] = c.pool_free;
        doc["poolLow"] = c.pool_low;
        JsonObject dhcp = doc["dhcp"].to<JsonObject>();
        dhcp["ready"] = d.ready;
        dhcp["discover"] = d.discover;
        dhcp["offer"] = d.offer;
        dhcp["request"] = d.request;
        dhcp["ack"] = d.ack;
        dhcp["nak"] = d.nak;
        dhcp["release"] = d.release;
        dhcp["rejected"] = d.rejected;
        dhcp["txErrors"] = d.tx_errors;
        if (d.ack) {
            char ip[16], mac[18];
            snprintf(ip, sizeof(ip), "%u.%u.%u.%u", d.client_ip[0], d.client_ip[1], d.client_ip[2], d.client_ip[3]);
            snprintf(mac, sizeof(mac), "%02x:%02x:%02x:%02x:%02x:%02x",
                     d.client_mac[0], d.client_mac[1], d.client_mac[2],
                     d.client_mac[3], d.client_mac[4], d.client_mac[5]);
            dhcp["lastClientIp"] = ip;
            dhcp["lastClientMac"] = mac;
        }
        JsonObject txfe = doc["txfe"].to<JsonObject>();
        txfe["running"] = t.running;
        txfe["enabled"] = t.enabled;
        txfe["detections"] = t.detections;
        txfe["passes"] = t.passes;
        txfe["repairs"] = t.total;
        JsonArray perEp = txfe["perEp"].to<JsonArray>();
        for (uint8_t i = 0; i < 7; ++i) perEp.add(t.repairs[i]);
        txfe["lastRepairMs"] = t.last_repair_ms;
        txfe["emptyMask"] = t.empty_mask;
        txfe["stuckNow"] = t.stuck_now;
        String output;
        serializeJson(doc, output);
        request->send(200, "application/json", output);
    });

    // Controller events and registers (hex), for a stalled USB link.
    server.on("/api/usbnet/regs", HTTP_GET, [](AsyncWebServerRequest *request) {
        usbnet_usb_snapshot_t s = {};
        usbnet_usb_snapshot(&s);
        JsonDocument doc(&webJsonAllocator);
        char hex[12];
        auto put = [&](JsonVariant v, uint32_t value) {
            snprintf(hex, sizeof(hex), "%08lx", (unsigned long)value);
            v.set(hex);
        };
        doc["uptimeMs"] = millis();
        doc["lastEventMs"] = s.last_event_ms;
        JsonObject isr = doc["isr"].to<JsonObject>();
        isr["entries"] = s.isr_entries;
        isr["usbrst"] = s.isr_rst;
        isr["resetdet"] = s.isr_rstdet;
        isr["enumdone"] = s.isr_enum;
        isr["suspend"] = s.isr_susp;
        isr["earlySuspend"] = s.isr_esusp;
        isr["wakeup"] = s.isr_wkup;
        isr["disconnect"] = s.isr_disc;
        isr["lastUsbrstMs"] = s.last_rst_ms;
        isr["lastResetdetMs"] = s.last_rstdet_ms;
        isr["lastEnumdoneMs"] = s.last_enum_ms;
        isr["unknown15"] = s.unknown15_total;
        JsonArray u15 = isr["unknown15PerEp"].to<JsonArray>();
        for (uint8_t i = 0; i < 7; ++i) u15.add(s.unknown15[i]);
        isr["lastUnknown15Ms"] = s.last_unknown15_ms;
        JsonObject half = doc["halfReset"].to<JsonObject>();
        half["collapses"] = s.collapses;
        half["restores"] = s.restores;
        half["lastMs"] = s.last_collapse_ms;
        JsonArray events = doc["events"].to<JsonArray>();
        for (uint8_t i = 0; i < 10; ++i) events.add(s.events[i]);
        JsonArray xin = doc["xferIn"].to<JsonArray>();
        JsonArray xout = doc["xferOut"].to<JsonArray>();
        for (uint8_t i = 0; i < 8; ++i) {
            xin.add(s.xfer_in[i]);
            xout.add(s.xfer_out[i]);
        }
        // A missing key isn't created by converting doc["key"] to a
        // JsonVariant, so assign these by name.
        auto putKey = [&](const char *key, uint32_t value) {
            snprintf(hex, sizeof(hex), "%08lx", (unsigned long)value);
            doc[key] = hex;   // char[]: copied
        };
        putKey("dcfg", s.dcfg);
        putKey("collapseDcfg", s.collapse_dcfg);
        putKey("collapseGintsts", s.collapse_gintsts);
        putKey("gintsts", s.gintsts);
        putKey("gintmsk", s.gintmsk);
        putKey("gotgctl", s.gotgctl);
        putKey("gahbcfg", s.gahbcfg);
        putKey("dctl", s.dctl);
        putKey("dsts", s.dsts);
        putKey("daint", s.daint);
        putKey("daintmsk", s.daintmsk);
        putKey("emptyMask", s.empty_mask);
        putKey("pcgctrl", s.pcgctrl);
        JsonArray in = doc["in"].to<JsonArray>();
        JsonArray out = doc["out"].to<JsonArray>();
        for (uint8_t n = 0; n < 7; ++n) {
            JsonArray e = in.add<JsonArray>();
            put(e.add<JsonVariant>(), s.in_ctl[n]);
            put(e.add<JsonVariant>(), s.in_int[n]);
            put(e.add<JsonVariant>(), s.in_siz[n]);
            put(e.add<JsonVariant>(), s.in_fifo[n]);
            JsonArray o = out.add<JsonArray>();
            put(o.add<JsonVariant>(), s.out_ctl[n]);
            put(o.add<JsonVariant>(), s.out_int[n]);
            put(o.add<JsonVariant>(), s.out_siz[n]);
        }
        String output;
        serializeJson(doc, output);
        request->send(200, "application/json", output);
    });
#endif

    // The core dump left in flash by the last crash or watchdog reset, so a
    // crash can be diagnosed over Wi-Fi without a serial bootloader session.
    // Decode backtrace addresses with addr2line against the ELF of the
    // build that crashed (app_elf_sha256 says which).
    server.on("/api/coredump/summary", HTTP_GET, [](AsyncWebServerRequest *request) {
        JsonDocument doc(&webJsonAllocator);
        size_t addr = 0, size = 0;
        esp_err_t found = esp_core_dump_image_get(&addr, &size);
        doc["present"] = found == ESP_OK;
        doc["resetReason"] = (int)esp_reset_reason();
        if (found == ESP_OK) {
            doc["size"] = size;
            esp_core_dump_summary_t *s = (esp_core_dump_summary_t *)calloc(1, sizeof(esp_core_dump_summary_t));
            esp_err_t err = s ? esp_core_dump_get_summary(s) : ESP_ERR_NO_MEM;
            doc["summary"] = esp_err_to_name(err);
            if (err == ESP_OK) {
                char hex[12];
                doc["task"] = s->exc_task;
                snprintf(hex, sizeof(hex), "0x%08lx", (unsigned long)s->exc_pc);
                doc["pc"] = hex;
                snprintf(hex, sizeof(hex), "0x%08lx", (unsigned long)s->ex_info.exc_cause);
                doc["cause"] = hex;
                snprintf(hex, sizeof(hex), "0x%08lx", (unsigned long)s->ex_info.exc_vaddr);
                doc["vaddr"] = hex;
                doc["btCorrupted"] = s->exc_bt_info.corrupted;
                JsonArray bt = doc["backtrace"].to<JsonArray>();
                for (uint32_t i = 0; i < s->exc_bt_info.depth && i < 16; ++i) {
                    snprintf(hex, sizeof(hex), "0x%08lx", (unsigned long)s->exc_bt_info.bt[i]);
                    bt.add(hex);
                }
                char sha[APP_ELF_SHA256_SZ + 1] = {};
                memcpy(sha, s->app_elf_sha256, APP_ELF_SHA256_SZ);
                doc["elfSha256"] = sha;
            }
            free(s);
        }
        String output;
        serializeJson(doc, output);
        request->send(200, "application/json", output);
    });

    server.on("/api/coredump", HTTP_GET, [](AsyncWebServerRequest *request) {
        size_t addr = 0, size = 0;
        if (esp_core_dump_image_get(&addr, &size) != ESP_OK) {
            request->send(404, "application/json", "{\"error\":\"no core dump\"}");
            return;
        }
        const esp_partition_t *part = esp_partition_find_first(ESP_PARTITION_TYPE_DATA, ESP_PARTITION_SUBTYPE_DATA_COREDUMP, nullptr);
        if (!part || addr < part->address) {
            request->send(500, "application/json", "{\"error\":\"no core dump partition\"}");
            return;
        }
        const size_t offset = addr - part->address;
        AsyncWebServerResponse *response = request->beginResponse("application/octet-stream", size,
            [part, offset, size](uint8_t *buffer, size_t maxLen, size_t index) -> size_t {
                size_t n = size - index < maxLen ? size - index : maxLen;
                if (n && esp_partition_read(part, offset + index, buffer, n) != ESP_OK) return 0;
                return n;
            });
        response->addHeader("Content-Disposition", "attachment; filename=coredump.elf");
        request->send(response);
    });

    server.on("/api/coredump/erase", HTTP_POST, [](AsyncWebServerRequest *request) {
        esp_err_t err = esp_core_dump_image_erase();
        char body[64];
        snprintf(body, sizeof(body), "{\"erased\":\"%s\"}", esp_err_to_name(err));
        request->send(200, "application/json", body);
    });

    server.on("/api/rh/clock", HTTP_GET, [this](AsyncWebServerRequest *request) {
        rhLinkMs_ = millis() | 1;   // 0 means never linked
        char body[48];
        snprintf(body, sizeof(body), "{\"us\":%lld}", (long long)esp_timer_get_time());
        request->send(200, "application/json", body);
    });

    // ?node=n (0-based): a pass on node n now, sent to RotorHazard exactly as
    // a real one, for checking a setup (a split gate, say) without flying.
    // It doesn't touch the gate's own race. Only while the plugin is linked.
    server.on("/api/rh/testPass", HTTP_POST, [this](AsyncWebServerRequest *request) {
        const bool c5 = conf->getReceiverRadio() == 2;
        const long node = request->hasParam("node") ? request->getParam("node")->value().toInt() : -1;
        if (node < 0 || node >= (c5 ? C5Link::C5_MAX_PILOTS : 1)) {
            request->send(400, "application/json", "{\"error\":\"no such node\"}");
            return;
        }
        if (!rhLinked(millis())) {
            request->send(409, "application/json", "{\"error\":\"RotorHazard plugin not connected\"}");
            return;
        }
        const uint8_t peak = c5 ? conf->getC5EnterRssi((uint8_t)node) : conf->getEnterRssi();
        portENTER_CRITICAL(&rhPassMux_);
        const bool queued = rhPassCount_ < RH_PASS_QUEUE;
        if (queued) rhPasses_[rhPassCount_++] = {(uint8_t)node, esp_timer_get_time(), peak};
        else rhPassCounts_.queueFull = rhPassCounts_.queueFull + 1;
        portEXIT_CRITICAL(&rhPassMux_);
        request->send(queued ? 200 : 503, "application/json", queued ? "{\"status\":\"OK\"}" : "{\"error\":\"busy\"}");
    });

    // {"node": n, "frequency": MHz (0 = off), "enter": 0..255, "exit": 0..255};
    // any field may be left out. Replies with the slot as stored, so the
    // plugin sees a frequency the receiver can't tune come back as 0.
    AsyncCallbackJsonWebHandler *rhNodeHandler = new AsyncCallbackJsonWebHandler("/api/rh/node", [this](AsyncWebServerRequest *request, JsonVariant &json) {
        JsonObject obj = json.as<JsonObject>();
        const bool c5 = conf->getReceiverRadio() == 2;
        const uint8_t node = obj["node"] | 0;
        if (node >= (c5 ? C5Link::C5_MAX_PILOTS : 1)) {
            request->send(400, "application/json", "{\"error\":\"no such node\"}");
            return;
        }
        uint16_t frequency;
        uint8_t enter, exit;
        if (c5) {
            frequency = obj["frequency"] | conf->getC5Frequency(node);
            enter = obj["enter"] | conf->getC5EnterRssi(node);
            exit = obj["exit"] | conf->getC5ExitRssi(node);
            conf->setC5Profile(node, frequency, enter, exit);
            uint8_t count = 0;
            for (uint8_t i = 0; i < C5Link::C5_MAX_PILOTS; ++i)
                if (conf->getC5Frequency(i)) count = i + 1;
            conf->setC5PilotCount(count);
            frequency = conf->getC5Frequency(node);
            enter = conf->getC5EnterRssi(node);
            exit = conf->getC5ExitRssi(node);
        } else {
            if (!obj["frequency"].isNull() && obj["frequency"].as<uint16_t>()) conf->setFrequency(obj["frequency"].as<uint16_t>());
            if (!obj["enter"].isNull()) conf->setEnterRssi(obj["enter"].as<uint8_t>());
            if (!obj["exit"].isNull()) conf->setExitRssi(obj["exit"].as<uint8_t>());
            frequency = conf->getFrequency();
            enter = conf->getEnterRssi();
            exit = conf->getExitRssi();
        }
        char body[96];
        snprintf(body, sizeof(body), "{\"node\":%u,\"frequency\":%u,\"enter\":%u,\"exit\":%u}", node, frequency, enter, exit);
        request->send(200, "application/json", body);
    });
    server.addHandler(rhNodeHandler);

    // WiFi status endpoint (register before serveStatic to prevent VFS errors)
    auto *wifiPowerHandler = new AsyncCallbackJsonWebHandler("/api/wifi", [this](AsyncWebServerRequest *request, JsonVariant &json) {
        const int region = json.is<JsonObject>() && json.size() == 1 && json["region"].is<const char*>() ?
            GateWifi::regionFromId(json["region"].as<const char*>()) : -1;
        if (region < 0) {
            request->send(400, "application/json", "{\"error\":\"Use one region id from GET /api/wifi regions\"}");
            return;
        }
        if (networkLocked() || !radioPolicy.requestRegion(region)) {
            request->send(409, "application/json", "{\"error\":\"Race active or change pending\"}");
            return;
        }
        request->send(202, "application/json", "{\"txPowerStatus\":\"pending\"}");
    });
    wifiPowerHandler->setMethod(HTTP_POST);
    wifiPowerHandler->setMaxContentLength(128);
    server.addHandler(wifiPowerHandler);

    server.on("/api/wifi", HTTP_GET, [this](AsyncWebServerRequest *request) {
        JsonDocument doc(&webJsonAllocator);
        
        // Get WiFi mode
        wifi_mode_t mode = WiFi.getMode();
        if (mode & WIFI_AP) {
            doc["mode"] = "AP";
            doc["ssid"] = WiFi.softAPSSID();
            doc["ip"] = WiFi.softAPIP().toString();
            doc["clients"] = nullptr;
            doc["rssi"] = nullptr;
        } else if (mode == WIFI_STA) {
            doc["mode"] = "STA";
            doc["ssid"] = WiFi.SSID();
            doc["ip"] = WiFi.localIP().toString();
            doc["clients"] = 0;
            if (WiFi.isConnected()) doc["rssi"] = WiFi.RSSI();
            else doc["rssi"] = nullptr;
            doc["connected"] = WiFi.status() == WL_CONNECTED;
        } else {
            doc["mode"] = "OFF";
            doc["ssid"] = "";
            doc["ip"] = "";
            doc["clients"] = 0;
            doc["rssi"] = nullptr;
            doc["connected"] = false;
        }
        radioPolicy.describe(doc, mode);
        doc["sseWaiting"] = events.count() ? events.avgPacketsWaiting() : 0;
        doc["wifiPolicy"] = conf->wifiPolicy();
#ifdef FPVGATE_ETH_W5500
        // The header's connection indicator shows Ethernet first when it is up.
        JsonObject ethernet = doc["ethernet"].to<JsonObject>();
        char ethIp[16];
        ethnet_ip_string(ethIp, sizeof(ethIp));
        ethernet["link"] = ethnet_link_up();
        ethernet["ip"] = ethIp;
        ethernet["fixed"] = ethnet_is_static();
        ethernet["mbps"] = ethnet_speed_mbps();
        ethernet["fullDuplex"] = ethnet_full_duplex();
#endif

        String output;
        serializeJson(doc, output);
        request->send(200, "application/json", output);
        led->on(200);
    });
    
    // Keep local settings within the web interface's own origin even though
    // the Timing API supports cross-origin clients.
    auto localSettingsOriginAllowed = [](AsyncWebServerRequest* request) {
        const auto* header = request->getHeader("Origin");
        return !header || header->value() == "http://" + request->host() ||
               header->value() == "https://" + request->host();
    };
    server.on("/api/ntfy", HTTP_GET, [this, localSettingsOriginAllowed](AsyncWebServerRequest* request) {
        if (!localSettingsOriginAllowed(request)) {
            request->send(403);
            return;
        }
        const auto status = ntfy_.status();
        const char* state = "disabled";
        switch (status.state) {
            case NtfyNotifier::State::Waiting: state = "waiting"; break;
            case NtfyNotifier::State::Pending: state = "sending"; break;
            case NtfyNotifier::State::Sent: state = "sent"; break;
            case NtfyNotifier::State::Failed: state = "failed"; break;
            default: break;
        }
        JsonDocument doc;
        doc["topic"] = status.topic;
        doc["state"] = state;
        if (status.code > 0) doc["httpStatus"] = status.code;
        String out;
        serializeJson(doc, out);
        auto* response = request->beginResponse(200, "application/json", out);
        response->addHeader("Cache-Control", "no-store");
        request->send(response);
    });
    auto* ntfySettings = new AsyncCallbackJsonWebHandler("/api/ntfy",
        [this, localSettingsOriginAllowed](AsyncWebServerRequest* request, JsonVariant& json) {
            if (!localSettingsOriginAllowed(request)) {
                request->send(403);
                return;
            }
            const auto topic = json["topic"].as<JsonString>();
            if (!NtfyNotifier::validTopic(topic.c_str(), topic.size())) {
                request->send(400, "application/json", "{\"error\":\"Use up to 64 letters, numbers, underscores or hyphens.\"}");
            } else if (!ntfy_.setTopic(topic.c_str())) {
                request->send(503, "application/json", "{\"error\":\"Could not save the ntfy topic.\"}");
            } else {
                request->send(200, "application/json", "{\"ok\":true}");
            }
        });
    ntfySettings->setMethod(HTTP_POST);
    ntfySettings->setMaxContentLength(128);
    ntfySettings->setFilter([](AsyncWebServerRequest* request) { return request->url() == "/api/ntfy"; });
    server.addHandler(ntfySettings);

    // ---------------------------------------------------------- custom overlays
    // Registered before serveStatic so /custom/... never probes LittleFS.
    server.on("/api/overlays", HTTP_GET, [this](AsyncWebServerRequest *request) {
        JsonDocument doc;
        const bool sd = storage->isSDAvailable();
        doc["sd"] = sd;
        doc["maxFileBytes"] = OVERLAY_MAX_FILE_BYTES;
        doc["maxFiles"] = OVERLAY_MAX_FILES;
        doc["maxCount"] = OVERLAY_MAX_COUNT;
        JsonArray list = doc["overlays"].to<JsonArray>();
        std::vector<String> folders;
        if (sd && storage->listDir(OVERLAY_DIR, folders, true)) {
            for (const String& name : folders) {
                if (!validTemplateName(name)) continue;
                std::vector<String> files;
                if (!storage->listDir(overlayFolder(name), files)) continue;
                JsonObject item = list.add<JsonObject>();
                item["name"] = name;
                size_t total = 0;
                bool index = false;
                JsonArray names = item["files"].to<JsonArray>();
                for (const String& file : files) {
                    if (!validOverlayFile(file)) continue;
                    size_t bytes = 0;
                    storage->fileSize(overlayPath(name, file), bytes);
                    total += bytes;
                    if (file == "index.html") index = true;
                    names.add(file);
                }
                item["bytes"] = total;
                item["index"] = index;
            }
        }
        String out;
        serializeJson(doc, out);
        request->send(200, "application/json", out);
    });

    server.on("/api/overlays", HTTP_POST,
        [this](AsyncWebServerRequest *request) {
            String path;
            const char* error = nullptr;
            const int status = checkOverlayWrite(request, path, error);
            if (status) {
                JsonDocument result; result["error"] = error;
                String out; serializeJson(result, out);
                if (overlayUploadRequest_ == request && storage->isSDAvailable()) storage->deleteFile(OVERLAY_UPLOAD);
                request->send(status, "application/json", out);
            } else if (overlayUploadRequest_ != request) {
                request->send(409, "application/json", "{\"error\":\"Another file is being saved, or the overlay or file limit is reached\"}");
            } else if (!overlayUploadOk_ || overlayUploadBytes_ != request->contentLength() ||
                       !storage->replaceFileSafely(OVERLAY_UPLOAD, overlayUploadPath_)) {
                storage->deleteFile(OVERLAY_UPLOAD);
                request->send(500, "application/json", "{\"error\":\"Could not write the file to the SD card\"}");
            } else {
                request->send(200, "application/json", "{\"status\":\"OK\"}");
            }
            if (overlayUploadRequest_ == request) overlayUploadRequest_ = nullptr;
        },
        nullptr,
        [this](AsyncWebServerRequest *request, uint8_t *data, size_t len, size_t index, size_t total) {
            if (index == 0) {
                String path;
                const char* error = nullptr;
                if (overlayUploadRequest_ || checkOverlayWrite(request, path, error)) return;
                const String name = request->getParam("name")->value();
                const String folder = overlayFolder(name);
                storage->mkdir(OVERLAY_DIR);
                std::vector<String> entries;
                if (!storage->exists(folder)) {
                    if (storage->listDir(OVERLAY_DIR, entries, true) && entries.size() >= OVERLAY_MAX_COUNT) return;
                    if (!storage->mkdir(folder)) return;
                } else if (!storage->exists(path)) {
                    if (storage->listDir(folder, entries) && entries.size() >= OVERLAY_MAX_FILES) return;
                }
                overlayUploadRequest_ = request;
                overlayUploadPath_ = path;
                overlayUploadBytes_ = 0;
                overlayUploadOk_ = storage->writeBinaryFile(OVERLAY_UPLOAD, nullptr, 0);
                request->onDisconnect([this, request]() {
                    if (overlayUploadRequest_ == request) overlayUploadRequest_ = nullptr;
                });
            }
            if (overlayUploadRequest_ != request) return;
            if (index != overlayUploadBytes_ || overlayUploadBytes_ + len > OVERLAY_MAX_FILE_BYTES) overlayUploadOk_ = false;
            if (overlayUploadOk_) overlayUploadOk_ = storage->appendBinaryFile(OVERLAY_UPLOAD, data, len);
            overlayUploadBytes_ += len;
        });

    // ?name= removes the whole overlay; adding &file= removes one file.
    server.on("/api/overlays", HTTP_DELETE, [this](AsyncWebServerRequest *request) {
        const String name = request->hasParam("name") ? request->getParam("name")->value() : String();
        const String file = request->hasParam("file") ? request->getParam("file")->value() : String();
        const String folder = overlayFolder(name);
        if (!validTemplateName(name) || (file.length() && !validOverlayFile(file))) {
            request->send(400, "application/json", "{\"error\":\"invalid overlay or file name\"}");
        } else if (!storage->isSDAvailable()) {
            request->send(503, "application/json", "{\"error\":\"Insert an SD card to use overlays\"}");
        } else if (networkLocked()) {
            request->send(409, "application/json", "{\"error\":\"Stop the race before changing overlays\"}");
        } else if (!storage->exists(file.length() ? overlayPath(name, file) : folder)) {
            request->send(404, "application/json", "{\"error\":\"overlay not found\"}");
        } else {
            bool ok = true;
            if (file.length()) {
                ok = storage->deleteFile(overlayPath(name, file));
            } else {
                std::vector<String> files;
                storage->listDir(folder, files);
                for (const String& f : files) ok = storage->deleteFile(folder + "/" + f) && ok;
                ok = ok && storage->removeDir(folder);
            }
            if (ok) request->send(200, "application/json", "{\"status\":\"OK\"}");
            else request->send(500, "application/json", "{\"error\":\"Could not delete the overlay\"}");
        }
    });

    // /custom/<name>/<file>. "/custom" also claims every path below it.
    server.on("/custom", HTTP_GET, [this](AsyncWebServerRequest *request) {
        const String& url = request->url();  // already URL-decoded
        const int slash = url.indexOf('/', 8);
        const String name = slash < 0 ? url.substring(8) : url.substring(8, slash);
        String file = slash < 0 ? String() : url.substring(slash + 1);
        if (url.length() <= 8 || !validTemplateName(name)) {
            request->send(404, "text/plain", "Overlay not found");
            return;
        }
        if (slash < 0) {
            // Relative links in the page need the trailing slash.
            request->redirect("/custom/" + name + "/");
            return;
        }
        if (!file.length()) file = "index.html";
        const String path = overlayPath(name, file);
        size_t bytes = 0;
        if (!validOverlayFile(file) || !storage->isSDAvailable() || !storage->exists(path) ||
            !storage->fileSize(path, bytes) || bytes > OVERLAY_MAX_FILE_BYTES) {
            request->send(404, "text/plain", "Overlay file not found");
            return;
        }
        AsyncWebServerResponse* response = request->beginResponse(overlayMime(file), bytes,
            [this, path](uint8_t *buffer, size_t maxLen, size_t index) -> size_t {
                return storage->readBinaryRange(path, index, buffer, maxLen);
            });
        // Edits should show on the next OBS refresh.
        response->addHeader("Cache-Control", "no-cache");
        request->send(response);
    });

    // Serve other static files from LittleFS only
    // "no-cache" means revalidate, not "do not cache". The browser keeps the
    // file and asks whether it has changed; the server answers 304 and sends
    // nothing when it has not, so repeat loads stay cheap.
    //
    // max-age=600 was actively wrong once updates could be installed from the
    // web UI: after an update the browser would serve the previous script.js
    // against the new index.html for up to ten minutes, which presents as a
    // broken page rather than a stale one. Correctness beats saving a
    // conditional request on a link this short.
    server.serveStatic("/", LittleFS, "/").setCacheControl("no-cache");

    events.onConnect([this](AsyncEventSourceClient *client) {
        if (client->lastId()) {
            DEBUG("Client reconnected! Last message ID that it got is: %u\n", client->lastId());
        }
        client->send("start", NULL, millis(), 1000);
        led->on(200);
    });

    // CORS headers set at start of startServices()

    server.onNotFound(handleNotFound);

    server.addHandler(&events);
    apiEffects_ = xQueueCreate(8, sizeof(ApiEffectRequest));
    ApiV1::begin(server, conf, timer, c5MultiPilot, eventDirector, c5Link, monitor, history, storage,
        [this](const char* command, JsonVariantConst args) { return queueApiEffect(command, args); });
    server.addHandler(&rhEvents);
    server.addHandler(configJsonHandler);

    // Race history endpoints
    // Use /api/marshal/rssi (NOT under /races/*). ESPAsyncWebServer can treat
    // /races as a prefix match, so /races/rssi previously returned the race list.
    auto sendTrace = [this](AsyncWebServerRequest* request, uint32_t timestamp) {
        // Fast path: an indexed race with a trace keeps it at the timestamp's
        // sidecar path. One open gives the header, the size and the first
        // block, where the full lookup below costs four opens of the card.
        if (history->hasTrace(timestamp)) {
            auto reader = std::make_shared<ReadAhead>(storage, RaceRssiRecorder::sidecarPathForTimestamp(timestamp));
            size_t bytes = 0;
            const uint8_t* h = reader->prime(bytes) ? reader->head() : nullptr;
            if (h && bytes >= RACE_RSSI_HEADER_SIZE && h[0] == 'F' && h[1] == 'G' && h[2] == 'R' && h[3] == 'H' && h[4] == 2) {
                request->send(request->beginResponse("application/octet-stream", bytes,
                    [reader](uint8_t* buffer, size_t maxLen, size_t index) -> size_t {
                        return reader->read(index, buffer, maxLen);
                    }));
                return;
            }
        }
        RaceSession race{};
        const auto lookup = history->getRaceByTimestamp(timestamp, race);
        if (lookup == RaceHistory::Lookup::Unavailable) {
            request->send(503, "application/json", "{\"error\":\"Race history is busy; retry shortly\"}");
            return;
        }
        if (lookup == RaceHistory::Lookup::Missing || !race.rssiMeta.hasHistory) {
            DEBUG("[Marshal] RSSI lookup miss ts=%u hasHistory=%d\n", timestamp, race.rssiMeta.hasHistory ? 1 : 0);
            request->send(404, "application/json", "{\"status\":\"ERROR\",\"message\":\"No RSSI history\"}");
            return;
        }
        RaceRssiMeta meta;
        String file = race.rssiMeta.file;
        String tracePath = file.startsWith("/") ? file : String("/races/") + file;
        if (!RaceRssiRecorder::readMetaFromFile(storage, tracePath, meta)) {
            tracePath = RaceRssiRecorder::sidecarPathForTimestamp(timestamp);
            RaceRssiRecorder::readMetaFromFile(storage, tracePath, meta);
        }
        if (meta.version == 2) {
            size_t bytes = 0;
            if (!storage->fileSize(tracePath, bytes) || bytes < 12) {
                request->send(404, "application/json", "{\"error\":\"RSSI file missing\"}");
                return;
            }
            // Bounded reads: a full eight-channel race never occupies device heap.
            auto reader = std::make_shared<ReadAhead>(storage, tracePath);
            request->send(request->beginResponse("application/octet-stream", bytes,
                [reader](uint8_t* buffer, size_t maxLen, size_t index) -> size_t {
                    return reader->read(index, buffer, maxLen);
                }));
            return;
        }
        size_t bytes = 0;
        if (!meta.hasHistory || !storage->fileSize(tracePath, bytes) || bytes <= RACE_RSSI_HEADER_SIZE) {
            request->send(404, "application/json", "{\"status\":\"ERROR\",\"message\":\"RSSI file missing\"}");
            return;
        }
        const uint32_t count = std::min<uint32_t>(meta.sampleCount, bytes - RACE_RSSI_HEADER_SIZE);
        DEBUG("[Marshal] Serving %u RSSI samples for ts=%u\n", (unsigned)count, timestamp);

        // Stream the sample array instead of building it in one String. A
        // 15-minute capture is 45000 samples, which as "255," text is ~180 KB
        // and as bytes is still more than the largest free block may hold. The
        // chunk callback emits a few hundred bytes at a time from the file.
        auto stream = std::make_shared<MarshalRssiStream>();
        auto reader = std::make_shared<ReadAhead>(storage, tracePath);
        stream->sampleCount = count;
        stream->read = [reader](size_t index, uint8_t* out, size_t len) -> size_t {
            return reader->read(RACE_RSSI_HEADER_SIZE + index, out, len);
        };
        stream->head = String("{\"timestamp\":") + String(timestamp) +
                       ",\"intervalMs\":" + String(meta.intervalMs) +
                       ",\"sampleCount\":" + String(count) +
                       ",\"truncated\":" + (meta.truncated ? "true" : "false") +
                       ",\"samples\":[";
        request->send(request->beginChunkedResponse(
            "application/json",
            [stream](uint8_t *buffer, size_t maxLen, size_t) -> size_t {
                return stream->fill(buffer, maxLen);
            }));
        led->on(200);
    };
    server.on("/api/marshal/rssi", HTTP_GET, [this, sendTrace](AsyncWebServerRequest* request) {
        if (request->hasParam("live")) {
            RaceRssiRecorder* rec = timer ? timer->getRssiRecorder() : nullptr;
            if (!rec || !timer->isRaceRunning()) {
                request->send(409, "application/json", "{\"error\":\"no live race recording\"}");
                return;
            }
            rec->flushActive(pdMS_TO_TICKS(1500));
            size_t fileBytes = 0;
            if (!storage->fileSize(RACE_RSSI_ACTIVE_PATH, fileBytes) || fileBytes < RACE_RSSI_HEADER_SIZE) {
                request->send(404, "application/json", "{\"error\":\"no live RSSI samples yet\"}");
                return;
            }
            if (rec->getChannels() == 8) {
                uint32_t frames = (uint32_t)((fileBytes - RACE_RSSI_HEADER_SIZE) / 12u);
                if (frames > RACE_RSSI_MAX_SAMPLES) frames = RACE_RSSI_MAX_SAMPLES;
                const size_t totalBytes = RACE_RSSI_HEADER_SIZE + (size_t)frames * 12u;
                const uint16_t iv = rec->getIntervalMs() ? rec->getIntervalMs() : RACE_RSSI_INTERVAL_MS;
                const uint8_t truncFlag = rec->pendingTruncated() ? 1 : 0;
                std::shared_ptr<std::array<uint8_t, 12>> hdr(new std::array<uint8_t, 12>{
                    'F', 'G', 'R', 'H', 2,
                    (uint8_t)(iv & 0xFFu), (uint8_t)((iv >> 8) & 0xFFu),
                    (uint8_t)(frames & 0xFFu), (uint8_t)((frames >> 8) & 0xFFu),
                    (uint8_t)((frames >> 16) & 0xFFu), (uint8_t)((frames >> 24) & 0xFFu),
                    truncFlag
                });
                // The recorder keeps appending past totalBytes; everything below it is
                // already flushed, so blocks read ahead stay valid.
                auto reader = std::make_shared<ReadAhead>(storage, String(RACE_RSSI_ACTIVE_PATH));
                request->send(request->beginResponse("application/octet-stream", totalBytes,
                    [hdr, totalBytes, reader](uint8_t* buffer, size_t maxLen, size_t index) -> size_t {
                        if (index >= totalBytes) return 0;
                        size_t avail = totalBytes - index;
                        size_t want = maxLen < avail ? maxLen : avail;
                        size_t written = 0;
                        if (index < 12) {
                            size_t hTake = 12 - index;
                            if (hTake > want) hTake = want;
                            memcpy(buffer, hdr->data() + index, hTake);
                            written += hTake;
                            index += hTake;
                            want -= hTake;
                        }
                        if (want > 0) {
                            // A block can end mid-request; keep filling from the next one.
                            while (want > 0) {
                                const size_t got = reader->read(index, buffer + written, want);
                                if (!got) break;
                                written += got; index += got; want -= got;
                            }
                        }
                        return written;
                    }));
                return;
            }
            request->send(404, "application/json", "{\"error\":\"live trace requires multi-channel recording\"}");
            return;
        }
        if (!request->hasParam("timestamp")) {
            request->send(400, "application/json", "{\"status\":\"ERROR\",\"message\":\"Missing timestamp\"}");
            return;
        }
        sendTrace(request, request->getParam("timestamp")->value().toInt());
    });
    server.on("/api/v1/traces/*", HTTP_GET, [sendTrace](AsyncWebServerRequest* request) {
        const String timestamp = request->url().substring(sizeof("/api/v1/traces/") - 1);
        const uint64_t value = strtoull(timestamp.c_str(), nullptr, 10);
        if (!value || value > UINT32_MAX || strspn(timestamp.c_str(), "0123456789") != timestamp.length()) {
            request->send(400, "application/json", "{\"error\":\"invalid timestamp\"}");
            return;
        }
        sendTrace(request, value);
    });

    auto sendRaceSnapshot = [this](AsyncWebServerRequest *request) {
        std::shared_ptr<char> json;
        size_t length = 0;
        auto view = RaceHistory::SnapshotView::History;
        if (request->url() == "/api/v1/race-results") view = RaceHistory::SnapshotView::ResultsV1;
        else if (request->hasParam("page") || request->hasParam("before")) view = RaceHistory::SnapshotView::HistoryPage;
        uint32_t before = 0;
        if (request->hasParam("before")) {
            String value = request->getParam("before")->value();
            if (view == RaceHistory::SnapshotView::ResultsV1 &&
                strspn(value.c_str(), "0123456789") != value.length()) {
                request->send(400, "application/json", "{\"error\":\"Invalid history cursor\"}");
                return;
            }
            char* end = nullptr;
            unsigned long long cursor = strtoull(value.c_str(), &end, 10);
            if (!value.length() || value[0] == '-' || !end || *end || cursor > UINT32_MAX) {
                request->send(400, "application/json", "{\"error\":\"Invalid history cursor\"}");
                return;
            }
            before = static_cast<uint32_t>(cursor);
        }
        if (!history->tryToJsonSnapshot(json, length, before, view)) {
            auto* response = request->beginResponse(503, "application/json", "{\"error\":\"Race history is busy; retry shortly\"}");
            response->addHeader("Retry-After", "1");
            request->send(response);
            return;
        }
        request->send(request->beginChunkedResponse("application/json",
            [json, length](uint8_t* buffer, size_t maxLen, size_t index) -> size_t {
                if (index >= length) return 0;
                const size_t count = std::min(maxLen, length - index);
                memcpy(buffer, json.get() + index, count);
                return count;
            }));
        led->on(200);
    };
    server.on("/api/v1/race-results", HTTP_GET, sendRaceSnapshot).setFilter([](AsyncWebServerRequest *request) {
        return request->url() == "/api/v1/race-results";
    });
    server.on("/races", HTTP_GET, sendRaceSnapshot).setFilter([](AsyncWebServerRequest *request) {
        // The pinned server also matches child paths. Do not intercept
        // /races/download or /races/downloadOne before their own handlers.
        return request->url() == "/races";
    });

    // Not under /api/event/: that handler also matches every path below it.
    server.on("/api/event-templates", HTTP_GET, [this](AsyncWebServerRequest *request) {
        if (!storage->isSDAvailable()) {
            request->send(503, "application/json", "{\"error\":\"Insert an SD card to use saved templates\"}");
            return;
        }
        if (request->hasParam("name")) {
            const String name = request->getParam("name")->value();
            const String path = templatePath(name);
            size_t bytes = 0;
            if (!validTemplateName(name) || !storage->exists(path) || !storage->fileSize(path, bytes) || bytes == 0 || bytes > TEMPLATE_MAX_BYTES) {
                request->send(404, "application/json", "{\"error\":\"template not found\"}");
                return;
            }
            request->send(request->beginResponse("application/json", bytes,
                [this, path](uint8_t *buffer, size_t maxLen, size_t index) -> size_t {
                    return storage->readBinaryRange(path, index, buffer, maxLen);
                }));
            return;
        }
        std::vector<String> files;
        JsonDocument doc;
        JsonArray list = doc["templates"].to<JsonArray>();
        if (storage->listDir(TEMPLATE_DIR, files)) {
            for (const String& file : files) {
                if (!file.endsWith(".json")) continue;
                const String name = file.substring(0, file.length() - 5);
                if (validTemplateName(name)) list.add(name);
            }
        }
        String out;
        serializeJson(doc, out);
        request->send(200, "application/json", out);
    });

    server.on("/api/event-templates", HTTP_POST,
        [this](AsyncWebServerRequest *request) {
            String path;
            const char* error = nullptr;
            const int status = checkTemplateWrite(request, path, error);
            if (status) {
                JsonDocument result; result["error"] = error;
                String out; serializeJson(result, out);
                if (templateUploadRequest_ == request && storage->isSDAvailable()) storage->deleteFile(TEMPLATE_UPLOAD);
                request->send(status, "application/json", out);
            } else if (templateUploadRequest_ != request) {
                request->send(409, "application/json", "{\"error\":\"Another template is being saved, or the limit of 50 is reached\"}");
            } else if (!templateUploadOk_ || templateUploadBytes_ != request->contentLength() ||
                       !storage->replaceFileSafely(TEMPLATE_UPLOAD, templateUploadPath_)) {
                storage->deleteFile(TEMPLATE_UPLOAD);
                request->send(500, "application/json", "{\"error\":\"Could not write the template to the SD card\"}");
            } else {
                request->send(200, "application/json", "{\"status\":\"OK\"}");
            }
            if (templateUploadRequest_ == request) templateUploadRequest_ = nullptr;
        },
        nullptr,
        [this](AsyncWebServerRequest *request, uint8_t *data, size_t len, size_t index, size_t total) {
            if (index == 0) {
                String path;
                const char* error = nullptr;
                if (templateUploadRequest_ || checkTemplateWrite(request, path, error)) return;
                storage->mkdir(TEMPLATE_DIR);
                if (!storage->exists(path)) {
                    std::vector<String> files;
                    size_t count = 0;
                    if (storage->listDir(TEMPLATE_DIR, files))
                        for (const String& file : files) if (file.endsWith(".json")) ++count;
                    if (count >= TEMPLATE_MAX_COUNT) return;
                }
                templateUploadRequest_ = request;
                templateUploadPath_ = path;
                templateUploadBytes_ = 0;
                // A template is a JSON object; anything else is not stored.
                templateUploadOk_ = len > 0 && data[0] == '{' && storage->writeBinaryFile(TEMPLATE_UPLOAD, nullptr, 0);
                request->onDisconnect([this, request]() {
                    if (templateUploadRequest_ == request) templateUploadRequest_ = nullptr;
                });
            }
            if (templateUploadRequest_ != request) return;
            if (index != templateUploadBytes_ || templateUploadBytes_ + len > TEMPLATE_MAX_BYTES) templateUploadOk_ = false;
            if (templateUploadOk_) templateUploadOk_ = storage->appendBinaryFile(TEMPLATE_UPLOAD, data, len);
            templateUploadBytes_ += len;
        });

    server.on("/api/event-templates", HTTP_DELETE, [this](AsyncWebServerRequest *request) {
        const String name = request->hasParam("name") ? request->getParam("name")->value() : String();
        if (!validTemplateName(name)) {
            request->send(400, "application/json", "{\"error\":\"invalid template name\"}");
        } else if (!storage->isSDAvailable()) {
            request->send(503, "application/json", "{\"error\":\"Insert an SD card to use saved templates\"}");
        } else if (networkLocked()) {
            request->send(409, "application/json", "{\"error\":\"Stop the race before deleting templates\"}");
        } else if (!storage->exists(templatePath(name))) {
            request->send(404, "application/json", "{\"error\":\"template not found\"}");
        } else if (!storage->deleteFile(templatePath(name))) {
            request->send(500, "application/json", "{\"error\":\"Could not delete the template\"}");
        } else {
            request->send(200, "application/json", "{\"status\":\"OK\"}");
        }
    });

    server.on("/api/sponsors", HTTP_GET, [this](AsyncWebServerRequest *request) {
        JsonDocument doc;
        const bool sd = storage->isSDAvailable();
        doc["sd"] = sd;
        doc["maxBytes"] = SPONSOR_MAX_BYTES;
        doc["maxCount"] = SPONSOR_MAX_COUNT;
        JsonArray list = doc["sponsors"].to<JsonArray>();
        std::vector<String> files;
        if (sd && storage->listDir(SPONSOR_DIR, files)) {
            for (const String& file : files) {
                if (!file.endsWith(".png")) continue;
                const String name = file.substring(0, file.length() - 4);
                size_t bytes = 0;
                if (!validTemplateName(name) || !storage->fileSize(sponsorPath(name), bytes)) continue;
                JsonObject item = list.add<JsonObject>();
                item["name"] = name;
                item["bytes"] = bytes;
            }
        }
        String out;
        serializeJson(doc, out);
        request->send(200, "application/json", out);
    });

    // A separate path: "/api/sponsors" would also claim "/api/sponsors/...".
    server.on("/api/sponsor-image", HTTP_GET, [this](AsyncWebServerRequest *request) {
        const String name = request->hasParam("name") ? request->getParam("name")->value() : String();
        const String path = sponsorPath(name);
        size_t bytes = 0;
        if (!validTemplateName(name) || !storage->isSDAvailable() || !storage->exists(path) ||
            !storage->fileSize(path, bytes) || bytes == 0 || bytes > SPONSOR_MAX_BYTES) {
            request->send(404, "application/json", "{\"error\":\"logo not found\"}");
            return;
        }
        AsyncWebServerResponse* response = request->beginResponse("image/png", bytes,
            [this, path](uint8_t *buffer, size_t maxLen, size_t index) -> size_t {
                return storage->readBinaryRange(path, index, buffer, maxLen);
            });
        // The overlay asks with ?v=<size>, so a replaced logo gets a new URL.
        response->addHeader("Cache-Control", "max-age=86400");
        request->send(response);
    });

    server.on("/api/sponsors", HTTP_POST,
        [this](AsyncWebServerRequest *request) {
            String path;
            const char* error = nullptr;
            const int status = checkSponsorWrite(request, path, error);
            if (status) {
                JsonDocument result; result["error"] = error;
                String out; serializeJson(result, out);
                if (sponsorUploadRequest_ == request && storage->isSDAvailable()) storage->deleteFile(SPONSOR_UPLOAD);
                request->send(status, "application/json", out);
            } else if (sponsorUploadRequest_ != request) {
                request->send(409, "application/json", "{\"error\":\"Another logo is being saved, the limit of 12 is reached, or the file is not a PNG\"}");
            } else if (!sponsorUploadOk_ || sponsorUploadBytes_ != request->contentLength() ||
                       !storage->replaceFileSafely(SPONSOR_UPLOAD, sponsorUploadPath_)) {
                storage->deleteFile(SPONSOR_UPLOAD);
                request->send(500, "application/json", "{\"error\":\"Could not write the logo to the SD card\"}");
            } else {
                request->send(200, "application/json", "{\"status\":\"OK\"}");
            }
            if (sponsorUploadRequest_ == request) sponsorUploadRequest_ = nullptr;
        },
        nullptr,
        [this](AsyncWebServerRequest *request, uint8_t *data, size_t len, size_t index, size_t total) {
            if (index == 0) {
                String path;
                const char* error = nullptr;
                // PNG files start with this signature; anything else is refused.
                static const uint8_t png[8] = {0x89, 'P', 'N', 'G', 0x0d, 0x0a, 0x1a, 0x0a};
                if (sponsorUploadRequest_ || checkSponsorWrite(request, path, error) || len < 8 || memcmp(data, png, 8) != 0) return;
                storage->mkdir(SPONSOR_DIR);
                if (!storage->exists(path)) {
                    std::vector<String> files;
                    size_t count = 0;
                    if (storage->listDir(SPONSOR_DIR, files))
                        for (const String& file : files) if (file.endsWith(".png")) ++count;
                    if (count >= SPONSOR_MAX_COUNT) return;
                }
                sponsorUploadRequest_ = request;
                sponsorUploadPath_ = path;
                sponsorUploadBytes_ = 0;
                sponsorUploadOk_ = storage->writeBinaryFile(SPONSOR_UPLOAD, nullptr, 0);
                request->onDisconnect([this, request]() {
                    if (sponsorUploadRequest_ == request) sponsorUploadRequest_ = nullptr;
                });
            }
            if (sponsorUploadRequest_ != request) return;
            if (index != sponsorUploadBytes_ || sponsorUploadBytes_ + len > SPONSOR_MAX_BYTES) sponsorUploadOk_ = false;
            if (sponsorUploadOk_) sponsorUploadOk_ = storage->appendBinaryFile(SPONSOR_UPLOAD, data, len);
            sponsorUploadBytes_ += len;
        });

    server.on("/api/sponsors", HTTP_DELETE, [this](AsyncWebServerRequest *request) {
        const String name = request->hasParam("name") ? request->getParam("name")->value() : String();
        if (!validTemplateName(name)) {
            request->send(400, "application/json", "{\"error\":\"invalid logo name\"}");
        } else if (!storage->isSDAvailable()) {
            request->send(503, "application/json", "{\"error\":\"Insert an SD card to use sponsor logos\"}");
        } else if (networkLocked()) {
            request->send(409, "application/json", "{\"error\":\"Stop the race before changing sponsor logos\"}");
        } else if (!storage->exists(sponsorPath(name))) {
            request->send(404, "application/json", "{\"error\":\"logo not found\"}");
        } else if (!storage->deleteFile(sponsorPath(name))) {
            request->send(500, "application/json", "{\"error\":\"Could not delete the logo\"}");
        } else {
            request->send(200, "application/json", "{\"status\":\"OK\"}");
        }
    });

    // Editor uploads and gate-owned result/progression commits share a lease.
    // The GET response retains its lease until the stream is destroyed, so a
    // concurrent replacement cannot splice two document revisions together.
    server.on("/api/event", HTTP_GET, [this](AsyncWebServerRequest *request) {
        auto lease = eventDirector ? eventDirector->readLease() : nullptr;
        if (!lease) {
            request->send(503, "application/json", "{\"error\":\"event storage busy or recovery required\"}");
            return;
        }
        size_t bytes = 0;
        if (!storage->exists(EVENT_PATH) || !storage->fileSize(EVENT_PATH, bytes) || bytes == 0) {
            request->send(404, "application/json", "{\"error\":\"no event\"}");
            return;
        }
        request->send(request->beginResponse("application/json", bytes,
            [this, lease](uint8_t *buffer, size_t maxLen, size_t index) -> size_t {
                return storage->readBinaryRange(EVENT_PATH, index, buffer, maxLen);
            }));
    });

    server.on("/api/event", HTTP_POST,
        [this](AsyncWebServerRequest *request) {
            uint32_t revision = 0;
            if (request->contentLength() > EVENT_MAX_BYTES) {
                request->send(413, "application/json", "{\"error\":\"event too large\"}");
            } else if (eventUploadRequest_ != request) {
                request->send(409, "application/json", "{\"error\":\"event busy or race not saved; retry after Stop\"}");
            } else if (!eventUploadOk_ || eventUploadBytes_ != request->contentLength()) {
                request->send(500, "application/json", "{\"error\":\"incomplete event upload; old document retained\"}");
            } else if (!eventDirector->commitUpload(revision)) {
                JsonDocument result; result["error"] = eventDirector->error();
                String out; serializeJson(result, out);
                request->send(eventDirector->errorStatus(), "application/json", out);
            } else {
                request->send(200, "application/json", String("{\"status\":\"OK\",\"revision\":") + String(revision) + "}");
            }
            if (eventUploadRequest_ == request) {
                eventUploadRequest_ = nullptr;
                eventUploadLease_.reset();
            }
        },
        nullptr,
        [this](AsyncWebServerRequest *request, uint8_t *data, size_t len, size_t index, size_t total) {
            if (total > EVENT_MAX_BYTES) return;
            if (index == 0) {
                if (eventUploadRequest_ || !eventDirector) return;
                auto lease = eventDirector->editLease();
                if (!lease) return;
                eventUploadLease_ = lease;
                eventUploadRequest_ = request;
                eventUploadBytes_ = 0;
                eventUploadOk_ = storage->writeBinaryFile(EventDirector::UPLOAD, nullptr, 0);
                request->onDisconnect([this, request]() {
                    if (eventUploadRequest_ == request) {
                        eventUploadRequest_ = nullptr;
                        eventUploadLease_.reset();
                    }
                });
            }
            if (eventUploadRequest_ != request) return;
            if (index != eventUploadBytes_) eventUploadOk_ = false;
            if (eventUploadOk_) eventUploadOk_ = storage->appendBinaryFile(EventDirector::UPLOAD, data, len);
            eventUploadBytes_ += len;
        });

    server.on("/races/download", HTTP_GET, [this](AsyncWebServerRequest *request) {
        std::shared_ptr<char> json;
        size_t length = 0;
        if (!history->tryToJsonSnapshot(json, length)) {
            auto* response = request->beginResponse(503, "application/json", "{\"error\":\"Race history is busy; retry shortly\"}");
            response->addHeader("Retry-After", "1");
            request->send(response);
            return;
        }
        auto* response = request->beginChunkedResponse("application/octet-stream",
            [json, length](uint8_t* buffer, size_t maxLen, size_t index) -> size_t {
                if (index >= length) return 0;
                const size_t bytes = std::min(maxLen, length - index);
                memcpy(buffer, json.get() + index, bytes);
                return bytes;
            });
        response->addHeader("Content-Disposition", "attachment; filename=\"races.json\"");
        response->addHeader("Content-Type", "application/json");
        request->send(response);
        led->on(200);
    });

    AsyncCallbackJsonWebHandler *raceSaveHandler = new AsyncCallbackJsonWebHandler("/races/save", [this](AsyncWebServerRequest *request, JsonVariant &json) {
        // Current C5 races have exactly one writer: the gate. This also
        // prevents older browser tabs from saving a second copy on stop.
        if (conf->getReceiverRadio() == 2 && c5RaceControl) {
            const auto state = c5RaceControl->status();
            JsonDocument reply;
            reply["status"] = state.savedTimestamp ? "OK" : "ERROR";
            reply["gateManaged"] = true;
            reply["timestamp"] = state.savedTimestamp;
            String body;
            serializeJson(reply, body);
            request->send(state.savedTimestamp ? 200 : 409, "application/json", body);
            return;
        }
        JsonObject jsonObj = json.as<JsonObject>();
        
        RaceSession race;
        race.timestamp = jsonObj["timestamp"];
        const uint32_t raceKey = jsonObj["raceKey"] | 0u;
        if (raceKey) {
            const SoloSave saved = soloSave();
            if (saved.key == raceKey) {
                // The LCD's save has only the laps. A page that stopped with it
                // adds the notes, track and other pilots to the same record; a
                // page that wakes up later must not undo edits made since.
                constexpr uint32_t REPLACE_GATE_SAVE_MS = 30000;
                if (!saved.byGate || millis() - saved.atMs > REPLACE_GATE_SAVE_MS) {
                    char body[72];
                    snprintf(body, sizeof(body), "{\"status\":\"OK\",\"timestamp\":%lu,\"duplicate\":true}", (unsigned long)saved.timestamp);
                    request->send(200, "application/json", body);
                    return;
                }
                race.timestamp = saved.timestamp;
            }
        }
        race.fastestLap = jsonObj["fastestLap"];
        race.medianLap = jsonObj["medianLap"];
        race.best3LapsTotal = jsonObj["best3LapsTotal"];
        race.pilotName = jsonObj["pilotName"] | "";
        race.pilotCallsign = jsonObj["pilotCallsign"] | "";
        race.frequency = jsonObj["frequency"] | 0;
        race.band = jsonObj["band"] | "";
        race.channel = jsonObj["channel"] | 0;
        race.notes = jsonObj["notes"] | "";
        race.name = jsonObj["name"] | "";   // e.g. a race director heat and round
        race.tag = jsonObj["tag"] | "";

        DEBUG("Parsing race save: trackId=%u\n", (uint32_t)(jsonObj["trackId"] | 0));
        race.trackId = jsonObj["trackId"] | 0;
        race.trackName = jsonObj["trackName"] | "";
        DEBUG("Parsing totalDistance...\n");
        race.totalDistance = jsonObj["totalDistance"] | 0.0;
        DEBUG("Parsed totalDistance=%.2f\n", race.totalDistance);
        
        // Sync mode
        race.syncMode = jsonObj["syncMode"] | 0;
        race.minLapMs = conf->getMinLapMs();
        race.heatMs = jsonObj["heatMs"] | 0u;
        race.graceMs = race.heatMs ? (jsonObj["graceMs"] | 0u) : 0u;
        
        JsonArray lapsArray = jsonObj["lapTimes"];
        for (uint32_t lap : lapsArray) {
            race.lapTimes.push_back(lap);
        }
        
        // Parse pilots array if present (multi-pilot races)
        if (!jsonObj["pilots"].isNull()) {
            JsonArray pilotsArray = jsonObj["pilots"];
            for (JsonObject pilotObj : pilotsArray) {
                if (race.pilots.size() >= MAX_PILOTS) break;
                PilotData pilot;
                pilot.name = pilotObj["name"] | "";
                pilot.callsign = pilotObj["callsign"] | "";
                pilot.color = pilotObj["color"] | 0x0080FF;
                pilot.fastestLap = pilotObj["fastestLap"] | 0;
                pilot.isLocal = pilotObj["isLocal"] | false;
                pilot.slot = pilotObj["slot"] | -1;
                pilot.frequency = pilotObj["frequency"] | 0;
                pilot.enter = pilotObj["enter"] | 120;
                pilot.exit = pilotObj["exit"] | 100;
                JsonArray pilotLaps = pilotObj["lapTimes"];
                for (uint32_t lap : pilotLaps) {
                    pilot.lapTimes.push_back(lap);
                }
                readDiscardedPasses(pilotObj, pilot);
                race.pilots.push_back(pilot);
            }
            DEBUG("Parsed %d pilots\n", race.pilots.size());
        }
        
        bool success = history->saveRace(race);
        if (success) soloRaceSaved(raceKey, race.timestamp, false);
        char body[48];
        snprintf(body, sizeof(body), "{\"status\":\"%s\",\"timestamp\":%lu}", success ? "OK" : "ERROR", (unsigned long)race.timestamp);
        request->send(200, "application/json", body);
        led->on(200);
    });

    AsyncCallbackJsonWebHandler *raceUploadHandler = new AsyncCallbackJsonWebHandler("/races/upload", [this](AsyncWebServerRequest *request, JsonVariant &json) {
        // The handler already parsed this document; do not duplicate the full
        // upload into a String and a second JSON tree.
        bool success = history->fromJson(json);
        request->send(200, "application/json", success ? "{\"status\": \"OK\"}" : "{\"status\": \"ERROR\"}");
        led->on(200);
    });

    server.on("/races/delete", HTTP_POST, [this](AsyncWebServerRequest *request) {
        if (request->hasParam("timestamp", true)) {
            uint32_t timestamp = request->getParam("timestamp", true)->value().toInt();
            bool success = history->deleteRace(timestamp);
            request->send(200, "application/json", success ? "{\"status\": \"OK\"}" : "{\"status\": \"ERROR\", \"message\": \"storage error\"}");
        } else {
            request->send(400, "application/json", "{\"status\": \"ERROR\", \"message\": \"Missing timestamp\"}");
        }
        led->on(200);
    });

    server.on("/races/clear", HTTP_POST, [this](AsyncWebServerRequest *request) {
        bool success = history->clearAll();
        request->send(200, "application/json", success ? "{\"status\": \"OK\"}" : "{\"status\": \"ERROR\", \"message\": \"storage busy or not ready\"}");
        led->on(200);
    });

    server.on("/races/update", HTTP_POST, [this](AsyncWebServerRequest *request) {
        if (request->hasParam("timestamp", true) && 
            request->hasParam("name", true) && 
            request->hasParam("tag", true)) {
            uint32_t timestamp = request->getParam("timestamp", true)->value().toInt();
            String name = request->getParam("name", true)->value();
            String tag = request->getParam("tag", true)->value();
            float totalDistance = -1.0f;
            if (request->hasParam("totalDistance", true)) {
                totalDistance = request->getParam("totalDistance", true)->value().toFloat();
            }
            String notes = request->hasParam("notes", true) ? request->getParam("notes", true)->value() : "";
            bool success = history->updateRace(timestamp, name, tag, totalDistance, notes);
            request->send(200, "application/json", success ? "{\"status\": \"OK\"}" : "{\"status\": \"ERROR\"}");
        } else {
            request->send(400, "application/json", "{\"status\": \"ERROR\", \"message\": \"Missing parameters\"}");
        }
        led->on(200);
    });

    AsyncCallbackJsonWebHandler *updateLapsHandler = new AsyncCallbackJsonWebHandler("/races/updateLaps", [this](AsyncWebServerRequest *request, JsonVariant &json) {
        JsonObject jsonObj = json.as<JsonObject>();
        
        if (!!jsonObj["timestamp"].isNull() || !!jsonObj["lapTimes"].isNull()) {
            if (jsonObj["timestamp"].is<uint32_t>() && jsonObj["pilots"].is<JsonArray>()) {
                JsonArray entries = jsonObj["pilots"];
                std::vector<std::vector<uint32_t>> edited, discarded;
                bool valid = entries.size() > 0 && entries.size() <= MAX_PILOTS;
                for (JsonObject p : entries) {
                    if (!p["lapTimes"].is<JsonArray>()) { valid = false; break; }
                    JsonArray times = p["lapTimes"];
                    if (times.size() > 255) { valid = false; break; }
                    edited.emplace_back();
                    for (JsonVariant t : times) {
                        if (!t.is<uint32_t>() || t.as<uint32_t>() == 0) { valid = false; break; }
                        edited.back().push_back(t.as<uint32_t>());
                    }
                    // Discarded passes (ms from the start) stay with the race.
                    discarded.emplace_back();
                    JsonArray passes = p["discardedPasses"];
                    if (passes.size() > MAX_DISCARDED_PASSES) { valid = false; break; }
                    for (JsonVariant t : passes) {
                        if (!t.is<uint32_t>() || t.as<uint32_t>() == 0) { valid = false; break; }
                        discarded.back().push_back(t.as<uint32_t>());
                    }
                }
                bool ok = valid && history->updatePilotLaps(jsonObj["timestamp"], edited, &discarded);
                request->send(ok ? 200 : 400, "application/json", ok ? "{\"status\":\"OK\"}" : "{\"status\":\"ERROR\"}");
                return;
            }
            request->send(400, "application/json", "{\"status\": \"ERROR\", \"message\": \"Missing parameters\"}");
            return;
        }
        
        uint32_t timestamp = jsonObj["timestamp"];
        JsonArray lapsArray = jsonObj["lapTimes"];
        
        std::vector<uint32_t> lapTimes;
        for (JsonVariant lap : lapsArray) {
            lapTimes.push_back(lap.as<uint32_t>());
        }
        
        bool success = history->updateLaps(timestamp, lapTimes);
        request->send(200, "application/json", success ? "{\"status\": \"OK\"}" : "{\"status\": \"ERROR\"}");
        led->on(200);
    });

    server.on("/races/downloadOne", HTTP_GET, [this](AsyncWebServerRequest *request) {
        if (request->hasParam("timestamp")) {
            uint32_t timestamp = request->getParam("timestamp")->value().toInt();
            
            // Find the race
            RaceSession race;
            const auto lookup = history->getRaceByTimestamp(timestamp, race);
            if (lookup == RaceHistory::Lookup::Unavailable) {
                request->send(503, "application/json", "{\"error\":\"Race history is busy; retry shortly\"}");
                return;
            }
            if (lookup == RaceHistory::Lookup::Found) {
                    // Create JSON for single race
                    JsonDocument doc(&webJsonAllocator);  // Increased for multi-pilot
                    JsonArray racesArray = doc["races"].to<JsonArray>();
                    JsonObject raceObj = racesArray.add<JsonObject>();
                    raceObj["timestamp"] = race.timestamp;
                    raceObj["importedAt"] = race.importedAt;
                    raceObj["fastestLap"] = race.fastestLap;
                    raceObj["medianLap"] = race.medianLap;
                    raceObj["best3LapsTotal"] = race.best3LapsTotal;
                    raceObj["name"] = race.name;
                    raceObj["tag"] = race.tag;
                    raceObj["pilotName"] = race.pilotName;
                    raceObj["pilotCallsign"] = race.pilotCallsign;
                    raceObj["frequency"] = race.frequency;
                    raceObj["band"] = race.band;
                    raceObj["channel"] = race.channel;
                    raceObj["notes"] = race.notes;
                    raceObj["syncMode"] = race.syncMode;
                    raceObj["minLapMs"] = race.minLapMs;
                    if (race.heatMs) {
                        raceObj["heatMs"] = race.heatMs;
                        raceObj["graceMs"] = race.graceMs;
                    }
                    JsonArray lapsArray = raceObj["lapTimes"].to<JsonArray>();
                    for (uint32_t lap : race.lapTimes) {
                        lapsArray.add(lap);
                    }
                    
                    // Include pilots if present
                    if (!race.pilots.empty()) {
                        JsonArray pilotsArray = raceObj["pilots"].to<JsonArray>();
                        for (const auto& pilot : race.pilots) {
                            JsonObject pilotObj = pilotsArray.add<JsonObject>();
                            pilotObj["name"] = pilot.name;
                            pilotObj["callsign"] = pilot.callsign;
                            pilotObj["color"] = pilot.color;
                            pilotObj["fastestLap"] = pilot.fastestLap;
                            pilotObj["isLocal"] = pilot.isLocal;
                            pilotObj["slot"] = pilot.slot;
                            pilotObj["frequency"] = pilot.frequency;
                            pilotObj["enter"] = pilot.enter;
                            pilotObj["exit"] = pilot.exit;
                            JsonArray pilotLaps = pilotObj["lapTimes"].to<JsonArray>();
                            for (uint32_t lap : pilot.lapTimes) {
                                pilotLaps.add(lap);
                            }
                            writeDiscardedPasses(pilotObj, pilot);
                        }
                    }
                    
                    String json;
                    serializeJson(doc, json);
                    
                    String filename = "race_" + String(timestamp) + ".json";
                    AsyncWebServerResponse *response = request->beginResponse(200, "application/octet-stream", json);
                    response->addHeader("Content-Disposition", "attachment; filename=\"" + filename + "\"");
                    response->addHeader("Content-Type", "application/json");
                    request->send(response);
                    led->on(200);
                    return;
                }
            request->send(404, "application/json", "{\"status\": \"ERROR\", \"message\": \"Race not found\"}");
        } else {
            request->send(400, "application/json", "{\"status\": \"ERROR\", \"message\": \"Missing timestamp\"}");
        }
        led->on(200);
    });

    server.addHandler(raceSaveHandler);
    // Browser imports send one complete race per request. Long multi-pilot
    // races may exceed the library's 16 KB default; retain that bound on boards
    // without PSRAM rather than admitting a large internal-memory allocation.
    raceUploadHandler->setMaxContentLength(
        heap_caps_get_total_size(MALLOC_CAP_SPIRAM) ? 256 * 1024 : 16 * 1024);
    server.addHandler(raceUploadHandler);
    server.addHandler(updateLapsHandler);

    // Track endpoints
    server.on("/tracks", HTTP_GET, [this](AsyncWebServerRequest *request) {
        String json = trackManager->toJsonString();
        request->send(200, "application/json", json);
        led->on(200);
    });

    AsyncCallbackJsonWebHandler *trackCreateHandler = new AsyncCallbackJsonWebHandler("/tracks/create", [this](AsyncWebServerRequest *request, JsonVariant &json) {
        if (networkLocked()) {
            request->send(409, "application/json", "{\"status\": \"ERROR\", \"message\": \"Stop the race before changing tracks\"}");
            return;
        }
        JsonObject jsonObj = json.as<JsonObject>();
        
        Track track;
        track.trackId = jsonObj["trackId"];
        track.name = jsonObj["name"] | "";
        track.tags = jsonObj["tags"] | "";
        track.distance = jsonObj["distance"] | 0.0f;
        track.notes = jsonObj["notes"] | "";
        track.imagePath = "";
        
        bool success = trackManager->createTrack(track);
        request->send(200, "application/json", success ? "{\"status\": \"OK\"}" : "{\"status\": \"ERROR\"}");
        led->on(200);
    });

    AsyncCallbackJsonWebHandler *trackUpdateHandler = new AsyncCallbackJsonWebHandler("/tracks/update", [this](AsyncWebServerRequest *request, JsonVariant &json) {
        if (networkLocked()) {
            request->send(409, "application/json", "{\"status\": \"ERROR\", \"message\": \"Stop the race before changing tracks\"}");
            return;
        }
        JsonObject jsonObj = json.as<JsonObject>();
        
        if (!!jsonObj["trackId"].isNull()) {
            request->send(400, "application/json", "{\"status\": \"ERROR\", \"message\": \"Missing trackId\"}");
            return;
        }
        
        uint32_t trackId = jsonObj["trackId"];
        Track updatedTrack;
        updatedTrack.trackId = trackId;
        updatedTrack.name = jsonObj["name"] | "";
        updatedTrack.tags = jsonObj["tags"] | "";
        updatedTrack.distance = jsonObj["distance"] | 0.0f;
        updatedTrack.notes = jsonObj["notes"] | "";
        
        bool success = trackManager->updateTrack(trackId, updatedTrack);
        if (success) timer->refreshTrack(updatedTrack);
        request->send(200, "application/json", success ? "{\"status\": \"OK\"}" : "{\"status\": \"ERROR\"}");
        led->on(200);
    });

    server.on("/tracks/delete", HTTP_POST, [this](AsyncWebServerRequest *request) {
        if (networkLocked()) {
            request->send(409, "application/json", "{\"status\": \"ERROR\", \"message\": \"Stop the race before changing tracks\"}");
            return;
        }
        if (request->hasParam("trackId", true)) {
            uint32_t trackId = request->getParam("trackId", true)->value().toInt();
            bool success = trackManager->deleteTrack(trackId);
            
            // If deleted track was selected, deselect it
            if (success && conf->getSelectedTrackId() == trackId) {
                conf->setSelectedTrackId(0);
                timer->setTrack(nullptr);
            }
            
            request->send(200, "application/json", success ? "{\"status\": \"OK\"}" : "{\"status\": \"ERROR\"}");
        } else {
            request->send(400, "application/json", "{\"status\": \"ERROR\", \"message\": \"Missing trackId\"}");
        }
        led->on(200);
    });

    server.on("/tracks/select", HTTP_POST, [this](AsyncWebServerRequest *request) {
        if (networkLocked()) {
            request->send(409, "application/json", "{\"status\": \"ERROR\", \"message\": \"Stop the race before changing tracks\"}");
            return;
        }
        if (request->hasParam("trackId", true)) {
            uint32_t trackId = request->getParam("trackId", true)->value().toInt();
            
            if (trackId == 0) {
                // Deselect track
                conf->setSelectedTrackId(0);
                timer->setTrack(nullptr);
                request->send(200, "application/json", "{\"status\": \"OK\"}");
            } else {
                Track track;
                if (trackManager->getTrack(trackId, track)) {
                    conf->setSelectedTrackId(trackId);
                    timer->setTrack(&track);
                    request->send(200, "application/json", "{\"status\": \"OK\"}");
                } else {
                    request->send(404, "application/json", "{\"status\": \"ERROR\", \"message\": \"Track not found\"}");
                }
            }
        } else {
            request->send(400, "application/json", "{\"status\": \"ERROR\", \"message\": \"Missing trackId\"}");
        }
        led->on(200);
    });

    server.on("/tracks/clear", HTTP_POST, [this](AsyncWebServerRequest *request) {
        if (networkLocked()) {
            request->send(409, "application/json", "{\"status\": \"ERROR\", \"message\": \"Stop the race before changing tracks\"}");
            return;
        }
        bool success = trackManager->clearAll();
        
        // Clear selected track if any
        if (success && conf->getSelectedTrackId() != 0) {
            conf->setSelectedTrackId(0);
            timer->setTrack(nullptr);
        }
        
        request->send(200, "application/json", success ? "{\"status\": \"OK\"}" : "{\"status\": \"ERROR\"}");
        led->on(200);
    });

    server.on("/timer/distance", HTTP_GET, [this](AsyncWebServerRequest *request) {
        JsonDocument doc(&webJsonAllocator);
        doc["totalDistance"] = timer->getTotalDistance();
        doc["distanceRemaining"] = timer->getDistanceRemaining();
        
        const Track selectedTrack = timer->getSelectedTrack();
        doc["trackId"] = selectedTrack.trackId;
        doc["trackName"] = selectedTrack.name;
        doc["trackDistance"] = selectedTrack.distance;
        
        String json;
        serializeJson(doc, json);
        request->send(200, "application/json", json);
    });

    server.addHandler(trackCreateHandler);
    server.addHandler(trackUpdateHandler);

    // (The detailed self-test endpoint is registered further below; this
    // earlier duplicate registration was removed because AsyncWebServer
    // dispatches to the first matching handler and it was masking the
    // newer PASS/FAIL/SKIP implementation.)
    
    // Recent log lines for the System Monitor, newest last. They come from the
    // ring that survives a crash, so lines from before a reset can appear first;
    // "seq" orders lines across boots, where timestamps restart from zero.
    server.on("/api/debuglog", HTTP_GET, [this](AsyncWebServerRequest *request) {
        std::unique_ptr<char[]> text(new (std::nothrow) char[DebugLogger::RECENT_BYTES + 1]);
        if (!text) {
            request->send(503, "application/json", "{\"error\":\"busy\"}");
            return;
        }
        const uint32_t seq = DebugLogger::getInstance().copyRecent(text.get(), DebugLogger::RECENT_BYTES + 1);
        JsonDocument doc(&webJsonAllocator);
        JsonArray logs = doc["logs"].to<JsonArray>();
        char *line = text.get();
        while (*line) {
            char *end = strchr(line, '\n');
            const uint32_t lineSeq = seq + (uint32_t)(line - text.get());
            if (end) *end = '\0';
            unsigned long timestamp = 0;
            const char *message = line;
            if (line[0] == '[') {
                char *close = strchr(line, ']');
                if (close) {
                    timestamp = strtoul(line + 1, nullptr, 10);
                    message = close[1] == ' ' ? close + 2 : close + 1;
                }
            }
            if (*message) {
                JsonObject entry = logs.add<JsonObject>();
                entry["seq"] = lineSeq;
                entry["timestamp"] = timestamp;
                entry["message"] = message;
            }
            if (!end) break;
            line = end + 1;
        }
        String json;
        serializeJson(doc, json);
        request->send(200, "application/json", json);
        led->on(200);
    });

    // The whole ring as text, for Download log.txt without an SD card. Copied
    // once (PSRAM when the board has it) and streamed, so the ring is not held.
    server.on("/api/log/recent", HTTP_GET, [](AsyncWebServerRequest *request) {
        const size_t size = logring::RING_BYTES + 1;
        char *raw = (char *)heap_caps_malloc(size, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
        if (!raw) raw = (char *)malloc(size);
        if (!raw) {
            request->send(503, "application/json", "{\"error\":\"busy\"}");
            return;
        }
        DebugLogger::getInstance().copyRecent(raw, size);
        std::shared_ptr<char> text(raw, free);
        const size_t length = strlen(raw);
        AsyncWebServerResponse *response = request->beginChunkedResponse(
            "text/plain", [text, length](uint8_t *buffer, size_t maxLen, size_t index) -> size_t {
                if (index >= length) return 0;
                const size_t n = length - index < maxLen ? length - index : maxLen;
                memcpy(buffer, text.get() + index, n);
                return n;
            });
        request->send(response);
    });

    // The log on the SD card (off by default): state, switch and download.
    server.on("/api/log/status", HTTP_GET, [this](AsyncWebServerRequest *request) {
        const DebugLogger::Status s = DebugLogger::getInstance().status();
        JsonDocument doc(&webJsonAllocator);
        const bool sd = storage && storage->isSDAvailable();
        doc["sdAvailable"] = sd;
        doc["sdEnabled"] = s.sdEnabled;
        doc["boot"] = s.boots;
        doc["recoveredPrevious"] = s.recoveredPrevious;
        doc["unsaved"] = s.unsaved;
        doc["lost"] = s.lost;
        doc["savedBytes"] = s.savedBytes;
        doc["writeFailures"] = s.writeFailures;
        doc["lastWriteAgoMs"] = s.lastWriteMs ? (long)(millis() - s.lastWriteMs) : -1L;
        size_t bytes = 0;
        doc["fileBytes"] = sd && storage->fileSize(DebugLogger::LOG_PATH, bytes) ? bytes : 0;
        bytes = 0;
        doc["oldFileBytes"] = sd && storage->fileSize(DebugLogger::OLD_LOG_PATH, bytes) ? bytes : 0;
        String json;
        serializeJson(doc, json);
        request->send(200, "application/json", json);
    });

    server.on("/api/log/sd", HTTP_POST, [this](AsyncWebServerRequest *request) {
        if (!request->hasParam("enabled")) {
            request->send(400, "application/json", "{\"error\":\"enabled=0 or 1 required\"}");
            return;
        }
        if (!storage || !storage->isSDAvailable()) {
            request->send(409, "application/json", "{\"error\":\"no SD card\"}");
            return;
        }
        const bool on = request->getParam("enabled")->value() == "1";
        if (!DebugLogger::getInstance().setSdEnabled(on)) {
            request->send(500, "application/json", "{\"error\":\"could not write to the SD card\"}");
            return;
        }
        request->send(200, "application/json", on ? "{\"sdEnabled\":true}" : "{\"sdEnabled\":false}");
    });

    // part=0: the current file, part=1: the previous one after rotation.
    server.on("/api/log/file", HTTP_GET, [this](AsyncWebServerRequest *request) {
        const bool old = request->hasParam("part") && request->getParam("part")->value() == "1";
        const String path = old ? DebugLogger::OLD_LOG_PATH : DebugLogger::LOG_PATH;
        size_t size = 0;
        if (!storage || !storage->isSDAvailable() || !storage->fileSize(path, size) || size == 0) {
            request->send(404, "application/json", "{\"error\":\"no log file\"}");
            return;
        }
        Storage *store = storage;
        AsyncWebServerResponse *response = request->beginChunkedResponse(
            "text/plain", [store, path, size](uint8_t *buffer, size_t maxLen, size_t index) -> size_t {
                if (index >= size) return 0;
                size_t n = size - index;
                if (n > maxLen) n = maxLen;
                if (n > 1024) n = 1024;
                return store->readBinaryRange(path, index, buffer, n);
            });
        response->addHeader("Content-Disposition", old ? "attachment; filename=log.1.txt" : "attachment; filename=log.txt");
        request->send(response);
    });
    
    // Reboot endpoint
    server.on("/reboot", HTTP_POST, [this](AsyncWebServerRequest *request) {
        if (networkLocked()) {
            request->send(409, "text/plain", "Stop the race first");
            return;
        }
        request->send(200, "application/json", "{\"status\": \"OK\", \"message\": \"Rebooting...\"}");
        led->on(200);
        // Use the deferred path so pending settings are saved first and the
        // response reaches the browser before the restart.
        _rebootRequestedMs = millis();
    });

    // SD card initialization endpoint
    server.on("/storage/initsd", HTTP_POST, [this](AsyncWebServerRequest *request) {
        // The main loop mounts the card. Doing it here as well could run both
        // at once on the same bus.
        const char* state = requestSdRetry();
        const bool busy = !strcmp(state, "busy");
        request->send(busy ? 409 : 202, "application/json", busy
            ? "{\"status\":\"ERROR\",\"message\":\"Stop the race first\"}"
            : "{\"status\":\"OK\",\"message\":\"SD card mount requested; see /api/storage/sd-retry\"}");
        led->on(200);
    });
    
    // SD card test endpoint - list files
    server.on("/storage/sdtest", HTTP_GET, [this](AsyncWebServerRequest *request) {
#ifdef HAS_SD_CARD_SUPPORT
        String response = "SD Card Test:\n\n";
        response += "Available: " + String(storage->isSDAvailable() ? "YES" : "NO") + "\n";
        response += "Storage Type: " + storage->getStorageType() + "\n";
        
        if (storage->isSDAvailable()) {
            Storage::SdGuard sdGuard(pdMS_TO_TICKS(2000));
            response += "\nRoot directories:\n";
            File root = sdGuard.locked ? SD.open("/") : File();
            if (root) {
                File entry = root.openNextFile();
                while (entry) {
                    if (entry.isDirectory()) {
                        response += "  [DIR] " + String(entry.name()) + "\n";
                        
                        // List first 5 files in voice_* and legacy sounds_* directories
                        String entryName = String(entry.name());
                        if (entryName.startsWith("/voice_") || entryName.startsWith("/sounds_")) {
                            File subdir = SD.open(entry.name());
                            if (subdir) {
                                int count = 0;
                                File file = subdir.openNextFile();
                                while (file && count < 5) {
                                    response += "    - " + String(file.name()) + " (" + String(file.size()) + " bytes)\n";
                                    file = subdir.openNextFile();
                                    count++;
                                }
                                if (count == 5) response += "    ... (more files)\n";
                                subdir.close();
                            }
                        }
                    } else {
                        response += "  [FILE] " + String(entry.name()) + " (" + String(entry.size()) + " bytes)\n";
                    }
                    entry = root.openNextFile();
                }
                root.close();
            } else {
                response += "ERROR: Could not open root directory\n";
            }
            
            // Test specific file
            response += "\nTest file access:\n";
            const char* testFiles[] = {
                "/voice_default_en/gate_1.mp3",
                "/voice_en/gate_1.mp3",
                "/sounds_default/gate_1.mp3",
            };
            for (const char* testFile : testFiles) {
                response += "  " + String(testFile) + ": ";
                if (SD.exists(testFile)) {
                    File f = SD.open(testFile);
                    if (f) {
                        response += "EXISTS, size=" + String(f.size()) + " bytes\n";
                        f.close();
                    } else {
                        response += "EXISTS but CANNOT OPEN\n";
                    }
                } else {
                    response += "NOT FOUND\n";
                }
            }
        } else {
            response += "\nSD card not available!\n";
        }
        
        request->send(200, "text/plain", response);
#else
        request->send(200, "text/plain", "SD card not supported on this platform");
#endif
        led->on(200);
    });

    // A standalone, nonblocking hardware check; keep race audio undisturbed.
    server.on("/api/buzzer/test", HTTP_POST, [this](AsyncWebServerRequest *request) {
        const bool timerRunning = timer && timer->isRaceRunning();
        const auto state = c5RaceControl ? c5RaceControl->status() : C5RaceControl::Status{};
        if (timerRunning || state.running || state.busy) {
            request->send(409, "application/json", "{\"error\":\"Stop the race before testing the buzzer\"}");
            return;
        }
        if (!buz) {
            request->send(503, "application/json", "{\"error\":\"Buzzer unavailable\"}");
            return;
        }
        buz->beep(200);
        request->send(200, "application/json", "{\"status\":\"OK\"}");
    });

    // Beep volume control endpoint
    server.on("/buzzer/volume", HTTP_POST, [this](AsyncWebServerRequest *request) {
        if (request->hasParam("volume", true)) {
            uint8_t volume = request->getParam("volume", true)->value().toInt();
            if (volume > 100) volume = 100;
            buz->setVolume(volume);
            conf->setBeepVolume(volume);
            request->send(200, "application/json", "{\"status\": \"OK\"}");
        } else {
            request->send(400, "application/json", "{\"status\": \"ERROR\", \"message\": \"Missing volume\"}");
        }
        led->on(200);
    });

#ifdef HAS_RGB_LED
    // LED control endpoints
    server.on("/led/color", HTTP_POST, [this](AsyncWebServerRequest *request) {
        if (request->hasParam("color", true)) {
            String colorStr = request->getParam("color", true)->value();
            uint32_t color = strtol(colorStr.c_str(), NULL, 16);
            if (g_rgbLed) {
                g_rgbLed->setManualColor(color);
            }
            conf->setLedColor(color);
            request->send(200, "application/json", "{\"status\": \"OK\"}");
        } else {
            request->send(400, "application/json", "{\"status\": \"ERROR\", \"message\": \"Missing color\"}");
        }
        led->on(200);
    });

    server.on("/led/mode", HTTP_POST, [this](AsyncWebServerRequest *request) {
        if (request->hasParam("mode", true)) {
            uint8_t mode = request->getParam("mode", true)->value().toInt();
            if (g_rgbLed) {
                if (mode == 0) {
                    g_rgbLed->off();
                } else if (mode == 1) {
                    g_rgbLed->setManualMode(RGB_SOLID);
                } else if (mode == 2) {
                    g_rgbLed->setManualMode(RGB_PULSE);
                } else if (mode == 3) {
                    g_rgbLed->setRainbowWave();
                }
            }
            request->send(200, "application/json", "{\"status\": \"OK\"}");
        } else {
            request->send(400, "application/json", "{\"status\": \"ERROR\", \"message\": \"Missing mode\"}");
        }
        led->on(200);
    });

    server.on("/led/brightness", HTTP_POST, [this](AsyncWebServerRequest *request) {
        if (request->hasParam("brightness", true)) {
            uint8_t brightness = request->getParam("brightness", true)->value().toInt();
            if (g_rgbLed) {
                g_rgbLed->setBrightness(brightness);
            }
            conf->setLedBrightness(brightness);
            request->send(200, "application/json", "{\"status\": \"OK\"}");
        } else {
            request->send(400, "application/json", "{\"status\": \"ERROR\", \"message\": \"Missing brightness\"}");
        }
        led->on(200);
    });

    server.on("/led/preset", HTTP_POST, [this](AsyncWebServerRequest *request) {
        if (request->hasParam("preset", true)) {
            uint8_t preset = request->getParam("preset", true)->value().toInt();
            if (g_rgbLed) {
                g_rgbLed->setPreset((led_preset_e)preset);
            }
            conf->setLedPreset(preset);
            request->send(200, "application/json", "{\"status\": \"OK\"}");
        } else {
            request->send(400, "application/json", "{\"status\": \"ERROR\", \"message\": \"Missing preset\"}");
        }
        led->on(200);
    });

    server.on("/led/override", HTTP_POST, [this](AsyncWebServerRequest *request) {
        if (request->hasParam("enable", true)) {
            bool enable = request->getParam("enable", true)->value() == "1";
            if (g_rgbLed) {
                g_rgbLed->enableManualOverride(enable);
            }
            conf->setLedManualOverride(enable ? 1 : 0);
            request->send(200, "application/json", "{\"status\": \"OK\"}");
        } else {
            request->send(400, "application/json", "{\"status\": \"ERROR\", \"message\": \"Missing enable\"}");
        }
        led->on(200);
    });

    server.on("/led/error", HTTP_POST, [this](AsyncWebServerRequest *request) {
        if (request->hasParam("code", true)) {
            uint8_t code = request->getParam("code", true)->value().toInt();
            if (g_rgbLed) {
                g_rgbLed->showErrorCode(code);
            }
            request->send(200, "application/json", "{\"status\": \"OK\"}");
        } else {
            request->send(400, "application/json", "{\"status\": \"ERROR\", \"message\": \"Missing code\"}");
        }
        led->on(200);
    });

    server.on("/led/speed", HTTP_POST, [this](AsyncWebServerRequest *request) {
        if (request->hasParam("speed", true)) {
            uint8_t speed = request->getParam("speed", true)->value().toInt();
            if (g_rgbLed) {
                g_rgbLed->setEffectSpeed(speed);
            }
            conf->setLedSpeed(speed);
            request->send(200, "application/json", "{\"status\": \"OK\"}");
        } else {
            request->send(400, "application/json", "{\"status\": \"ERROR\", \"message\": \"Missing speed\"}");
        }
        led->on(200);
    });

    server.on("/led/count", HTTP_POST, [this](AsyncWebServerRequest *request) {
        if (request->hasParam("count", true)) {
            int raw = request->getParam("count", true)->value().toInt();
            uint8_t count = (raw < 1) ? 1 : (raw > MAX_RGB_LEDS ? MAX_RGB_LEDS : (uint8_t)raw);
            conf->setLedCount(count);
            if (g_rgbLed) {
                g_rgbLed->setLedCount(count);
            }
            request->send(200, "application/json", "{\"status\": \"OK\"}");
        } else {
            request->send(400, "application/json", "{\"status\": \"ERROR\", \"message\": \"Missing count\"}");
        }
        led->on(200);
    });

    server.on("/led/fadecolor", HTTP_POST, [this](AsyncWebServerRequest *request) {
        if (request->hasParam("color", true)) {
            String colorStr = request->getParam("color", true)->value();
            uint32_t color = strtol(colorStr.c_str(), NULL, 16);
            if (g_rgbLed) {
                g_rgbLed->setFadeColor(color);
            }
            conf->setLedFadeColor(color);
            request->send(200, "application/json", "{\"status\": \"OK\"}");
        } else {
            request->send(400, "application/json", "{\"status\": \"ERROR\", \"message\": \"Missing color\"}");
        }
        led->on(200);
    });

    server.on("/led/strobecolor", HTTP_POST, [this](AsyncWebServerRequest *request) {
        if (request->hasParam("color", true)) {
            String colorStr = request->getParam("color", true)->value();
            uint32_t color = strtol(colorStr.c_str(), NULL, 16);
            if (g_rgbLed) {
                g_rgbLed->setStrobeColor(color);
            }
            conf->setLedStrobeColor(color);
            request->send(200, "application/json", "{\"status\": \"OK\"}");
        } else {
            request->send(400, "application/json", "{\"status\": \"ERROR\", \"message\": \"Missing color\"}");
        }
        led->on(200);
    });

    // Race color endpoint - sets solid color for race duration, auto-restores on race stop
    server.on("/led/racecolor", HTTP_POST, [this](AsyncWebServerRequest *request) {
        if (request->hasParam("color", true)) {
            String colorStr = request->getParam("color", true)->value();
            uint32_t color = strtol(colorStr.c_str(), NULL, 16);
            if (g_rgbLed) {
                g_rgbLed->setRaceColor(color);
            }
            // Forward to external LED controllers via webhook
            if (webhooks && conf->getGateLEDsEnabled()) {
                webhooks->triggerRaceColor(color);
            }
            request->send(200, "application/json", "{\"status\": \"OK\"}");
        } else {
            request->send(400, "application/json", "{\"status\": \"ERROR\", \"message\": \"Missing color\"}");
        }
        led->on(200);
    });

    // LED debug status endpoint
    server.on("/led/debug", HTTP_GET, [this](AsyncWebServerRequest *request) {
        char buf[256];
        if (g_rgbLed) {
            snprintf(buf, sizeof(buf),
                "{\"preset\":%d,\"mode\":%d,\"override\":%s,\"color\":\"#%06X\"}",
                (int)conf->getLedPreset(),
                (int)g_rgbLed->getCurrentMode(),
                g_rgbLed->isManualOverride() ? "true" : "false",
                (unsigned int)((g_rgbLed->getCurrentColor().r << 16) | (g_rgbLed->getCurrentColor().g << 8) | g_rgbLed->getCurrentColor().b)
            );
        } else {
            snprintf(buf, sizeof(buf), "{\"error\":\"RGB LED not available\"}");
        }
        request->send(200, "application/json", buf);
    });
#endif

    // Calibration wizard endpoints
    server.on("/calibration/start", HTTP_POST, [this](AsyncWebServerRequest *request) {
        if (conf->getReceiverRadio() == 2) {
            request->send(409, "application/json", "{\"error\":\"C5 mode uses the multi-pilot calibration screen\"}");
            return;
        }
        if (!timer->startCalibrationWizard()) {
            const bool racing = timer->isRaceRunning();
            request->send(racing ? 409 : 503, "application/json", racing
                ? "{\"error\":\"Stop the race before calibrating\"}"
                : "{\"error\":\"Not enough memory to record\"}");
            return;
        }
        request->send(200, "application/json", "{\"status\": \"OK\"}");
        led->on(200);
    });

    server.on("/calibration/stop", HTTP_POST, [this](AsyncWebServerRequest *request) {
        timer->stopCalibrationWizard();
        request->send(200, "application/json", "{\"status\": \"OK\"}");
        led->on(200);
    });

    server.on("/calibration/data", HTTP_GET, [this](AsyncWebServerRequest *request) {
        const uint16_t count = timer->getCalibrationRssiCount();
        char head[56];
        const int headLen = snprintf(head, sizeof(head), "{\"count\":%u,\"max\":%u,\"data\":[", count, (unsigned)LAPTIMER_CALIBRATION_HISTORY);
        // The wizard polls for the count while recording; the samples
        // themselves are only wanted once, at the end.
        if (request->hasParam("count")) {
            request->send(200, "application/json", String(head) + "]}");
            return;
        }
        // 5000 samples are about 150 KB of JSON, so send them a piece at a time.
        const String prefix(head, headLen);
        auto next = std::make_shared<int>(-1);   // -1: the head; count: the tail
        auto* response = request->beginChunkedResponse("application/json",
            [this, count, prefix, next](uint8_t* buffer, size_t maxLen, size_t) -> size_t {
                size_t used = 0;
                char item[48];
                while (*next <= count) {
                    int bytes;
                    if (*next < 0) bytes = snprintf(item, sizeof(item), "%s", prefix.c_str());
                    else if (*next == count) bytes = snprintf(item, sizeof(item), "]}");
                    else bytes = snprintf(item, sizeof(item), "%s{\"rssi\":%u,\"time\":%lu}", *next ? "," : "",
                                          timer->getCalibrationRssi(*next), (unsigned long)timer->getCalibrationTimestamp(*next));
                    if (used + bytes > maxLen) return used ? used : RESPONSE_TRY_AGAIN;
                    memcpy(buffer + used, item, bytes);
                    used += bytes;
                    ++*next;
                }
                return used;
            });
        request->send(response);
        led->on(200);
    });

    server.on("/api/storage/sd-setup", HTTP_GET, [this](AsyncWebServerRequest *request) {
        JsonDocument doc;
#ifdef HAS_SD_CARD_SUPPORT
        doc["supported"] = true;
#else
        doc["supported"] = false;
#endif
        doc["mounted"] = storage->isSDAvailable();
        doc["state"] = sdSetup_.status();
        doc["progress"] = sdSetup_.progress();
        if (const char* error = sdSetup_.error()) doc["error"] = error;
        String out;
        serializeJson(doc, out);
        request->send(200, "application/json", out);
    });

#ifdef HAS_SD_CARD_SUPPORT
    auto sdSetupBlocked = [this]() {
        const auto mount = sdRetry_.load();
        return networkLocked() || mount == SdRetry::Mounting || mount == SdRetry::Queued ||
               Update.isRunning() || (c5Link && c5Link->updating());
    };
    server.on("/api/storage/sd-setup", HTTP_POST,
        [this, localSettingsOriginAllowed, sdSetupBlocked](AsyncWebServerRequest *request) {
            int status = 0;
            const char* error = nullptr;
            if (!localSettingsOriginAllowed(request)) {
                status = 403; error = "Open SD setup on the gate itself.";
            } else if (!request->contentType().equalsIgnoreCase("application/octet-stream")) {
                status = 415; error = "Upload the SD archive as binary data.";
            } else if (request->contentLength() != SdSetup::ArchiveSize) {
                status = 400; error = "Unexpected SD archive size.";
            } else if (!storage->isSDAvailable()) {
                status = 503; error = "Mount a FAT32 SD card first.";
            } else if (sdSetupBlocked() || (sdSetup_.active() && sdSetupUpload_ != request)) {
                status = 409; error = "Stop the race or wait for the current operation to finish.";
            } else if (sdSetupUpload_ != request || !sdSetup_.finishUpload()) {
                status = 503; error = sdSetup_.error();
            }
            if (sdSetupUpload_ == request) {
                if (status) sdSetup_.cancelUpload(error);
                sdSetupUpload_ = nullptr;
            }
            if (status) {
                JsonDocument doc;
                doc["error"] = error ? error : "Could not start SD card setup.";
                String out;
                serializeJson(doc, out);
                request->send(status, "application/json", out);
            } else {
                request->send(202, "application/json", "{\"state\":\"installing\"}");
            }
        }, nullptr,
        [this, localSettingsOriginAllowed, sdSetupBlocked](AsyncWebServerRequest *request,
            uint8_t *data, size_t len, size_t index, size_t total) {
            if (index == 0 && !sdSetupUpload_ && localSettingsOriginAllowed(request) &&
                request->contentType().equalsIgnoreCase("application/octet-stream") &&
                total == SdSetup::ArchiveSize && storage->isSDAvailable() &&
                !sdSetupBlocked() && sdSetup_.beginUpload(*storage)) {
                sdSetupUpload_ = request;
                request->onDisconnect([this, request]() {
                    if (sdSetupUpload_ == request) {
                        const char* reason = sdSetup_.error();
                        sdSetup_.cancelUpload(reason ? reason : "The browser disconnected during upload.");
                        sdSetupUpload_ = nullptr;
                    }
                });
            }
            if (sdSetupUpload_ == request) sdSetup_.writeUpload(data, len, index);
        });
#else
    server.on("/api/storage/sd-setup", HTTP_POST, [](AsyncWebServerRequest *request) {
        request->send(501, "application/json", "{\"error\":\"This board does not support an SD card.\"}");
    });
#endif

    server.on("/api/storage/sd-retry", HTTP_POST, [this](AsyncWebServerRequest *request) {
#ifdef HAS_SD_CARD_SUPPORT
        // Also when the card counts as mounted: the main loop checks that it
        // still answers.
        const char* state = requestSdRetry();
        request->send(!strcmp(state, "busy") ? 409 : 202, "application/json", String("{\"state\":\"") + state + "\"}");
#else
        request->send(501, "application/json", "{\"state\":\"unsupported\"}");
#endif
    });
    server.on("/api/storage/sd-retry", HTTP_GET, [this](AsyncWebServerRequest *request) {
        const auto state = sdRetry_.load();
        const char* status = "idle";
        if (state == SdRetry::Queued || state == SdRetry::Mounting) status = "pending";
        else if (state == SdRetry::Busy) status = "busy";
        else if (storage->isSDAvailable()) status = "mounted";
        else if (state == SdRetry::Failed || state == SdRetry::Mounted) status = "failed";
        request->send(200, "application/json", String("{\"state\":\"") + status + "\"}");
    });

    // Self-test endpoint. All tests are called unconditionally; each one
    // reports PASS / FAIL / SKIP based on RUNTIME capability detection so
    // adding a new board variant never silently causes tests to disappear
    // or falsely fail.
    server.on("/api/selftest", HTTP_GET, [this](AsyncWebServerRequest *request) {
        // Storage, SD and receiver checks write to shared media and retune
        // hardware. Run them between heats only.
        if (networkLocked()) {
            request->send(409, "application/json", "{\"error\":\"Stop the race before running diagnostics\"}");
            return;
        }
#ifdef HAS_RGB_LED
        RgbLed* rgbForTest = g_rgbLed;
#else
        RgbLed* rgbForTest = nullptr;
#endif
        std::vector<TestResult> tests;
        tests.push_back(selftest->testRX5808(conf->getReceiverRadio() == 2 ? nullptr : rx));
        C5Link::Identity c5Identity;
        const bool usesC5 = conf->getReceiverRadio() == 2;
        if (usesC5) {
            TestResult c5Test;
            c5Test.name = "C5 identity";
            if (c5Link && !c5Link->updating()) c5Identity = c5Link->identity(millis());
            if (!c5Identity.version[0] || !c5Identity.board[0]) {
                c5Test.details = "C5 firmware status unavailable";
            } else if (!c5Identity.serial[0]) {
                c5Test.details = String("C5 serial unavailable (firmware ") + c5Identity.version + ")";
            } else {
                c5Test.status = TestStatus::Pass;
                c5Test.details = String(c5Identity.serial) + " | " + c5Identity.version + " | " + c5Identity.board;
            }
            tests.push_back(c5Test);
        }
        tests.push_back(selftest->testLapTimer(timer));
        tests.push_back(selftest->testAudio(buz));
        tests.push_back(selftest->testConfig(conf));
        tests.push_back(selftest->testRaceHistory(history));
        tests.push_back(selftest->testWebServer());
        tests.push_back(selftest->testOTA());
        // Pause C5 streaming before SPI flash writes (LittleFS, EEPROM, and
        // LittleFS-backed Storage) so flash cache disable cannot overflow the
        // non-IRAM UART RX FIFO.
        const bool pausedC5ForFlash = usesC5 && c5Link && c5Link->pauseForStorage();
        tests.push_back(selftest->testStorage());
        tests.push_back(selftest->testLittleFS());
        tests.push_back(selftest->testEEPROM());
        if (pausedC5ForFlash) c5Link->resumeAfterStorage();
        tests.push_back(selftest->testWiFi());
        tests.push_back(selftest->testBattery());
        tests.push_back(selftest->testTrackManager());
        tests.push_back(selftest->testWebhooks());
        tests.push_back(selftest->testTransport());
        tests.push_back(selftest->testRGBLED(rgbForTest));
        tests.push_back(selftest->testSDCard());
        tests.push_back(selftest->testUSB());

        // Escape backslashes and double quotes so embedded card sizes,
        // file paths, etc. don't break the JSON response.
        auto jsonEscape = [](const String& in) -> String {
            String out;
            out.reserve(in.length() + 8);
            for (size_t i = 0; i < in.length(); i++) {
                char c = in[i];
                if (c == '\\' || c == '"') { out += '\\'; out += c; }
                else if (c == '\n') { out += "\\n"; }
                else if (c == '\r') { out += "\\r"; }
                else if (c == '\t') { out += "\\t"; }
                else { out += c; }
            }
            return out;
        };

        String json = "{\"tests\":[";
        for (size_t i = 0; i < tests.size(); i++) {
            const TestResult& t = tests[i];
            if (i > 0) json += ",";
            json += "{\"name\":\""    + jsonEscape(t.name)    + "\"";
            json += ",\"status\":\""  + String(t.statusString()) + "\"";
            json += ",\"passed\":"    + String(t.skipped() ? "null" : (t.passed() ? "true" : "false"));
            json += ",\"skipped\":"   + String(t.skipped() ? "true" : "false");
            json += ",\"details\":\"" + jsonEscape(t.details) + "\"";
            json += ",\"duration\":"  + String(t.duration_ms);
            json += "}";
        }
        json += "]";
        if (usesC5) {
            json += ",\"c5\":{\"serial\":\"" + jsonEscape(String(c5Identity.serial)) + "\"";
            json += ",\"firmware\":\"" + jsonEscape(String(c5Identity.version)) + "\"";
            json += ",\"board\":\"" + jsonEscape(String(c5Identity.board)) + "\"}";
        }
        json += "}";

        request->send(200, "application/json", json);
        led->on(200);
    });

    // SPI mod test endpoint
    server.on("/api/spitest", HTTP_GET, [this](AsyncWebServerRequest *request) {
        if (networkLocked()) {
            request->send(409, "application/json", "{\"error\":\"Stop the race before running diagnostics\"}");
            return;
        }
        if (conf->getReceiverRadio() == 2) {
            request->send(409, "application/json", "{\"error\":\"RX5808 is disabled in C5 mode\"}");
            return;
        }
        if (!rx) {
            request->send(500, "application/json", "{\"error\":\"RX5808 not initialized\"}");
            return;
        }

        static const uint16_t testFreqs[] = {5658, 5695, 5732, 5769, 5806, 5843, 5880, 5917};
        static const char* chanLabels[] = {"R1", "R2", "R3", "R4", "R5", "R6", "R7", "R8"};
        static const uint8_t numFreqs = 8;
        static const uint8_t samplesPerFreq = 10;
        static const uint8_t settleMs = 50;

        uint8_t rssiValues[numFreqs];
        uint8_t maxRssi = 0;
        uint8_t minRssi = 255;

        for (uint8_t i = 0; i < numFreqs; i++) {
            rx->setFrequency(testFreqs[i]);
            delay(settleMs);
            rx->handleFrequencyChange(millis(), testFreqs[i]);

            uint16_t sum = 0;
            for (uint8_t s = 0; s < samplesPerFreq; s++) {
                sum += rx->readRssi();
                delay(2);
            }
            rssiValues[i] = sum / samplesPerFreq;
            if (rssiValues[i] > maxRssi) maxRssi = rssiValues[i];
            if (rssiValues[i] < minRssi) minRssi = rssiValues[i];
        }

        // Restore configured frequency
        rx->setFrequency(conf->getFrequency());
        delay(settleMs);
        rx->handleFrequencyChange(millis(), conf->getFrequency());

        uint8_t spread = maxRssi - minRssi;
        bool passed = (spread >= 10);

        String json = "{\"passed\":" + String(passed ? "true" : "false") +
                     ",\"spread\":" + String(spread) +
                     ",\"min\":" + String(minRssi) +
                     ",\"max\":" + String(maxRssi) +
                     ",\"channels\":[";
        for (uint8_t i = 0; i < numFreqs; i++) {
            if (i > 0) json += ",";
            json += "{\"label\":\"" + String(chanLabels[i]) +
                   "\",\"freq\":" + String(testFreqs[i]) +
                   ",\"rssi\":" + String(rssiValues[i]) + "}";
        }
        json += "]}";

        request->send(200, "application/json", json);
        led->on(200);
    });

    // Webhook management endpoints
    // ---- Gate LED controllers (webhooks) ----
    // Race events go to each controller that chose them (WEBHOOK_EV_*), while
    // "Light gates on race events" (webhooksEnabled + gateLEDsEnabled) is on.
    // Flash, Off and effects are manual and work either way. Everything is
    // queued for the main loop, so a missing controller never stalls a request.
    auto webhookNetworkJson = [this](JsonObject net) {
        const wifi_mode_t mode = WiFi.getMode();
        const bool ap = mode & WIFI_MODE_AP;
        const bool sta = (mode & WIFI_MODE_STA) && WiFi.status() == WL_CONNECTED;
        net["hotspot"] = ap;
        if (ap) {
            net["hotspotSsid"] = WiFi.softAPSSID();
            net["hotspotIp"] = WiFi.softAPIP().toString();
            net["hotspotClients"] = WiFi.softAPgetStationNum();
        }
        net["wifi"] = sta;
        if (sta) {
            net["wifiSsid"] = WiFi.SSID();
            net["wifiIp"] = WiFi.localIP().toString();
        }
#ifdef FPVGATE_ETH_W5500
        net["ethernet"] = ethnet_has_ip();
#endif
        net["ready"] = WebhookManager::networkReady();
    };
    auto raceBusy = [this]() {
        return timer->isRaceRunning() || (c5RaceControl && c5RaceControl->status().running);
    };
    auto parseEvents = [](AsyncWebServerRequest* request) -> int16_t {
        if (!request->hasParam("events", true)) return -1;
        return (int16_t)(request->getParam("events", true)->value().toInt() & WEBHOOK_EV_ALL);
    };
    auto validIp = [](const String& ip) {
        IPAddress a;
        return ip.length() >= 7 && ip.length() <= 15 && a.fromString(ip) && a != IPAddress(0, 0, 0, 0);
    };
    auto sendStatus = [](AsyncWebServerRequest* request, int code, const char* status, const char* message) {
        JsonDocument doc;
        doc["status"] = status;
        doc["message"] = message;
        String out;
        serializeJson(doc, out);
        request->send(code, "application/json", out);
    };

    server.on("/webhooks", HTTP_GET, [this, webhookNetworkJson](AsyncWebServerRequest *request) {
        JsonDocument doc;
        doc["enabled"] = conf->getWebhooksEnabled() == 1 && conf->getGateLEDsEnabled() == 1;
        JsonArray ips = doc["webhooks"].to<JsonArray>();  // kept for older pages and tools
        JsonArray list = doc["devices"].to<JsonArray>();
        const uint32_t now = millis();
        if (webhooks) {
            for (uint8_t i = 0; i < webhooks->getWebhookCount(); i++) {
                WebhookDevice device;
                if (!webhooks->getDevice(i, device)) continue;
                ips.add(String(device.ip));
                JsonObject o = list.add<JsonObject>();
                o["ip"] = String(device.ip);
                o["name"] = String(device.name);
                o["events"] = device.events;
                const char* state = "unknown";
                if (WebhookManager::isBackedOff(device, now)) state = "backoff";
                else if (device.lastOkMs && (!device.lastFailMs || (int32_t)(device.lastOkMs - device.lastFailMs) > 0)) state = "ok";
                else if (device.lastFailMs) state = "fail";
                o["state"] = state;
                if (device.lastOkMs) o["okAgoMs"] = now - device.lastOkMs;
                if (device.lastFailMs) o["failAgoMs"] = now - device.lastFailMs;
                o["lastCode"] = device.lastCode;
            }
        }
        webhookNetworkJson(doc["network"].to<JsonObject>());
        String out;
        serializeJson(doc, out);
        request->send(200, "application/json", out);
        led->on(200);
    });

    server.on("/webhooks/add", HTTP_POST, [this, parseEvents, validIp, sendStatus](AsyncWebServerRequest *request) {
        if (!request->hasParam("ip", true)) return sendStatus(request, 400, "ERROR", "Missing ip");
        const String ip = request->getParam("ip", true)->value();
        if (!validIp(ip)) return sendStatus(request, 400, "ERROR", "Enter an IP address like 192.168.4.12");
        const String name = request->hasParam("name", true) ? request->getParam("name", true)->value() : String();
        const int16_t ev = parseEvents(request);
        const uint8_t events = ev < 0 ? WEBHOOK_EV_ALL : (uint8_t)ev;
        if (!webhooks) return sendStatus(request, 400, "ERROR", "Webhooks not initialized");
        if (webhooks->indexOf(ip.c_str()) >= 0) return sendStatus(request, 409, "ERROR", "That controller is already in the list");
        if (webhooks->getWebhookCount() >= MAX_WEBHOOKS) return sendStatus(request, 409, "ERROR", "The list is full (10 controllers)");
        if (!webhooks->addWebhook(ip.c_str(), name.c_str(), events)) return sendStatus(request, 400, "ERROR", "Failed to add controller");
        conf->addWebhookIP(ip.c_str(), name.c_str(), events);
        sendStatus(request, 200, "OK", "Controller added");
        led->on(200);
    });

    server.on("/webhooks/update", HTTP_POST, [this, parseEvents, sendStatus](AsyncWebServerRequest *request) {
        if (!request->hasParam("ip", true)) return sendStatus(request, 400, "ERROR", "Missing ip");
        const String ip = request->getParam("ip", true)->value();
        const bool hasName = request->hasParam("name", true);
        const String name = hasName ? request->getParam("name", true)->value() : String();
        const int16_t ev = parseEvents(request);
        if (!webhooks || !webhooks->setDeviceMeta(ip.c_str(), hasName ? name.c_str() : nullptr, ev)) {
            return sendStatus(request, 404, "ERROR", "Controller not found");
        }
        conf->setWebhookMeta(ip.c_str(), hasName ? name.c_str() : nullptr, ev);
        sendStatus(request, 200, "OK", "Controller updated");
        led->on(200);
    });

    server.on("/webhooks/remove", HTTP_POST, [this, sendStatus](AsyncWebServerRequest *request) {
        if (!request->hasParam("ip", true)) return sendStatus(request, 400, "ERROR", "Missing ip");
        const String ip = request->getParam("ip", true)->value();
        if (!webhooks || !webhooks->removeWebhook(ip.c_str())) return sendStatus(request, 404, "ERROR", "Controller not found");
        conf->removeWebhookIP(ip.c_str());
        sendStatus(request, 200, "OK", "Controller removed");
        led->on(200);
    });

    server.on("/webhooks/clear", HTTP_POST, [this, sendStatus](AsyncWebServerRequest *request) {
        if (!webhooks) return sendStatus(request, 400, "ERROR", "Webhooks not initialized");
        webhooks->clearWebhooks();
        conf->clearWebhookIPs();
        sendStatus(request, 200, "OK", "All controllers removed");
        led->on(200);
    });

    // The one switch in the UI: "Light gates on race events". Older firmware
    // needed both Enable Webhooks and Enable Gate LEDs; this sets both.
    server.on("/webhooks/enable", HTTP_POST, [this, sendStatus](AsyncWebServerRequest *request) {
        if (!request->hasParam("enabled", true)) return sendStatus(request, 400, "ERROR", "Missing enabled");
        const bool enabled = request->getParam("enabled", true)->value() == "1";
        if (!webhooks) return sendStatus(request, 400, "ERROR", "Webhooks not initialized");
        webhooks->setEnabled(enabled);
        conf->setWebhooksEnabled(enabled ? 1 : 0);
        conf->setGateLEDsEnabled(enabled ? 1 : 0);
        sendStatus(request, 200, "OK", enabled ? "Race events on" : "Race events off");
        led->on(200);
    });

    // Effect for one controller or all ({"ip":"all"|ip,"effect","color":[r,g,b],"brightness","speed"}),
    // sent to the controller's /webhook endpoint from the main loop.
    AsyncCallbackJsonWebHandler *webhookSendHandler = new AsyncCallbackJsonWebHandler("/webhooks/send", [this, sendStatus](AsyncWebServerRequest *request, JsonVariant &json) {
        if (!webhooks) return sendStatus(request, 400, "ERROR", "Webhooks not initialized");
        JsonObject jsonObj = json.as<JsonObject>();
        String targetIP = jsonObj["ip"] | "all";
        JsonDocument fwdDoc;
        if (!jsonObj["effect"].isNull()) fwdDoc["effect"] = jsonObj["effect"];
        if (!jsonObj["brightness"].isNull()) fwdDoc["brightness"] = jsonObj["brightness"];
        if (!jsonObj["speed"].isNull()) fwdDoc["speed"] = jsonObj["speed"];
        if (!jsonObj["color"].isNull()) {
            JsonArray dstColor = fwdDoc["color"].to<JsonArray>();
            for (JsonVariant v : jsonObj["color"].as<JsonArray>()) dstColor.add(v);
        }
        String payload;
        serializeJson(fwdDoc, payload);
        if (!WebhookManager::networkReady()) return sendStatus(request, 409, "ERROR", "No network can reach the controllers");
        const uint8_t queued = webhooks->queueJSON(targetIP.c_str(), payload.c_str());
        if (!queued) return sendStatus(request, 404, "ERROR", "No matching controller");
        char buf[64];
        snprintf(buf, sizeof(buf), "{\"status\":\"OK\",\"queued\":%u}", queued);
        request->send(202, "application/json", buf);
        led->on(200);
    });
    server.addHandler(webhookSendHandler);

    // Manual test flash / off for one controller (?ip=) or all of them.
    auto manualTrigger = [this, sendStatus](AsyncWebServerRequest *request, bool flash) {
        if (!webhooks) return sendStatus(request, 400, "ERROR", "Webhooks not initialized");
        if (webhooks->getWebhookCount() == 0) return sendStatus(request, 400, "ERROR", "No controllers added");
        if (!WebhookManager::networkReady()) return sendStatus(request, 409, "ERROR", "No network can reach the controllers");
        String ip = "all";
        if (request->hasParam("ip", true)) ip = request->getParam("ip", true)->value();
        else if (request->hasParam("ip")) ip = request->getParam("ip")->value();
        const uint8_t queued = flash ? webhooks->triggerFlash(ip.c_str()) : webhooks->triggerOff(ip.c_str());
        if (!queued) return sendStatus(request, 404, "ERROR", "No matching controller");
        char buf[64];
        snprintf(buf, sizeof(buf), "{\"status\":\"OK\",\"message\":\"Sent\",\"queued\":%u}", queued);
        request->send(200, "application/json", buf);
        led->on(200);
    };
    server.on("/webhooks/trigger/flash", HTTP_POST, [manualTrigger](AsyncWebServerRequest *request) { manualTrigger(request, true); });
    server.on("/webhooks/trigger/off", HTTP_POST, [manualTrigger](AsyncWebServerRequest *request) { manualTrigger(request, false); });

    // Find devices: hotspot clients and mDNS advertisers. Never during a race.
    server.on("/api/network/devices/scan", HTTP_POST, [raceBusy, sendStatus](AsyncWebServerRequest *request) {
        if (raceBusy()) return sendStatus(request, 409, "ERROR", "Searching is paused while a race runs");
        if (DeviceFinder::state() == FINDER_SCANNING) return sendStatus(request, 202, "OK", "Already searching");
        if (!DeviceFinder::start()) return sendStatus(request, 503, "ERROR", "Could not start the search");
        sendStatus(request, 202, "OK", "Searching");
    });

    server.on("/api/network/devices", HTTP_GET, [this, webhookNetworkJson](AsyncWebServerRequest *request) {
        JsonDocument doc;
        const FinderState st = DeviceFinder::state();
        doc["state"] = st == FINDER_SCANNING ? "scanning" : (st == FINDER_DONE ? "done" : "idle");
        if (st == FINDER_DONE) doc["ageMs"] = millis() - DeviceFinder::finishedAtMs();
        JsonArray list = doc["devices"].to<JsonArray>();
        for (uint8_t i = 0; i < DeviceFinder::count(); i++) {
            const FoundDevice* d = DeviceFinder::at(i);
            if (!d) continue;
            JsonObject o = list.add<JsonObject>();
            o["ip"] = d->ip;
            if (d->mac[0]) o["mac"] = d->mac;
            if (d->name[0]) o["name"] = d->name;
            if (d->service[0]) o["service"] = d->service;
            o["hotspot"] = (d->sources & FINDER_FROM_HOTSPOT) != 0;
            o["mdns"] = (d->sources & FINDER_FROM_MDNS) != 0;
            if (d->web >= 0) o["web"] = d->web == 1;
            o["added"] = webhooks && webhooks->indexOf(d->ip) >= 0;
        }
        webhookNetworkJson(doc["network"].to<JsonObject>());
        String out;
        serializeJson(doc, out);
        request->send(200, "application/json", out);
    });

    // Rebooting automatically after each upload would restart the device
    // between the filesystem and the firmware, leaving it briefly running new
    // firmware against the old filesystem. A full update is two uploads, so the
    // UI decides when it is finished and calls /api/system/reboot itself.
    const auto otaBlocked = [this]() -> const char* {
        if (sdSetup_.active()) return "Wait for SD card setup to finish";
        // Flash writes stall timing, and a filesystem update replaces the page
        // that stops the race.
        if (networkLocked()) return "Stop the race before updating";
        if (Update.isRunning() && millis() - otaActivityMs < OTA_ABANDONED_MS) return "Another update is in progress";
        return nullptr;
    };
    server.on("/ota/start", HTTP_GET, [otaBlocked](AsyncWebServerRequest *request) {
        const char* reason = otaBlocked();
        request->send(409, "text/plain", reason ? reason : "Try again");
    }).setFilter([otaBlocked](AsyncWebServerRequest *request) {
        return request->url() == "/ota/start" && otaBlocked();
    });
    server.on("/ota/upload", HTTP_POST, [](AsyncWebServerRequest *request) {
        request->send(409, "text/plain", "Stop the race before updating");
    }).setFilter([this](AsyncWebServerRequest *request) {
        return request->url() == "/ota/upload" && networkLocked();
    });
    // An upload that lost its connection leaves the updater open, and the next
    // one would be added to the end of it. Runs just before every new start.
    ElegantOTA.onStart([]() {
        if (Update.isRunning()) Update.abort();
        otaActivityMs = millis();
    });
    ElegantOTA.onProgress([](size_t, size_t) { otaActivityMs = millis(); });
    ElegantOTA.setAutoReboot(false);
    ElegantOTA.begin(&server);

    server.begin();

    dnsServer.start(DNS_PORT, "*", ipAddress);
    dnsServer.setErrorReplyCode(DNSReplyCode::NoError);

    startMDNS();
    servicesStarted = true;
}
