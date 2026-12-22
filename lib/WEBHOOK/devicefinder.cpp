#include "devicefinder.h"

#include <WiFi.h>
#include <esp_heap_caps.h>
#include <esp_wifi.h>
#if __has_include(<esp_wifi_ap_get_sta_list.h>)
#include <esp_wifi_ap_get_sta_list.h>
#else
#include <esp_netif_sta_list.h>
#endif
#include <mdns.h>

#include "debug.h"

#define FINDER_MDNS_TIMEOUT_MS 1500
#define FINDER_PROBE_TIMEOUT_MS 400

static FoundDevice* found = nullptr;  // PSRAM when available
static volatile uint8_t foundCount = 0;
static volatile FinderState finderState = FINDER_IDLE;
static volatile uint32_t finishedMs = 0;

static FoundDevice* findOrAdd(const char* ip) {
    for (uint8_t i = 0; i < foundCount; i++) {
        if (strcmp(found[i].ip, ip) == 0) return &found[i];
    }
    if (foundCount >= FINDER_MAX_DEVICES) return nullptr;
    FoundDevice* d = &found[foundCount];
    memset(d, 0, sizeof(*d));
    strlcpy(d->ip, ip, sizeof(d->ip));
    d->web = -1;
    foundCount = foundCount + 1;
    return d;
}

static bool isOwnAddress(const char* ip) {
    if (WiFi.softAPIP().toString() == ip) return true;
    if (WiFi.status() == WL_CONNECTED && WiFi.localIP().toString() == ip) return true;
    return false;
}

static void collectHotspotClients() {
    if (!(WiFi.getMode() & WIFI_MODE_AP)) return;
    wifi_sta_list_t wifiList{};
    if (esp_wifi_ap_get_sta_list(&wifiList) != ESP_OK) return;
#if __has_include(<esp_wifi_ap_get_sta_list.h>)
    wifi_sta_mac_ip_list_t ipList{};
    if (esp_wifi_ap_get_sta_list_with_ip(&wifiList, &ipList) != ESP_OK) return;
#else
    esp_netif_sta_list_t ipList{};
    if (esp_netif_get_sta_list(&wifiList, &ipList) != ESP_OK) return;
#endif
    for (int i = 0; i < ipList.num; i++) {
        const auto& s = ipList.sta[i];
        if (s.ip.addr == 0) continue;  // associated but no DHCP lease yet
        char ip[16];
        snprintf(ip, sizeof(ip), IPSTR, IP2STR(&s.ip));
        FoundDevice* d = findOrAdd(ip);
        if (!d) return;
        snprintf(d->mac, sizeof(d->mac), "%02X:%02X:%02X:%02X:%02X:%02X",
                 s.mac[0], s.mac[1], s.mac[2], s.mac[3], s.mac[4], s.mac[5]);
        d->sources |= FINDER_FROM_HOTSPOT;
    }
}

static void collectMdns(const char* service, const char* tag) {
    mdns_result_t* results = nullptr;
    if (mdns_query_ptr(service, "_tcp", FINDER_MDNS_TIMEOUT_MS, FINDER_MAX_DEVICES, &results) != ESP_OK) return;
    for (mdns_result_t* r = results; r; r = r->next) {
        for (mdns_ip_addr_t* a = r->addr; a; a = a->next) {
            if (a->addr.type != ESP_IPADDR_TYPE_V4) continue;
            char ip[16];
            snprintf(ip, sizeof(ip), IPSTR, IP2STR(&a->addr.u_addr.ip4));
            if (isOwnAddress(ip)) continue;
            FoundDevice* d = findOrAdd(ip);
            if (!d) break;
            d->sources |= FINDER_FROM_MDNS;
            if (!d->name[0]) {
                const char* n = (r->hostname && r->hostname[0]) ? r->hostname : r->instance_name;
                if (n) strlcpy(d->name, n, sizeof(d->name));
            }
            if (tag && !d->service[0]) strlcpy(d->service, tag, sizeof(d->service));
            if (!d->service[0] && d->name[0] && strncasecmp(d->name, "fpvgate", 7) == 0) {
                strlcpy(d->service, "FPVGate", sizeof(d->service));
            }
            if (r->port == 80) d->web = 1;
            break;  // first IPv4 address is enough
        }
    }
    mdns_query_results_free(results);
}

static void probeWeb() {
    for (uint8_t i = 0; i < foundCount; i++) {
        if (found[i].web == 1) continue;
        IPAddress addr;
        if (!addr.fromString(found[i].ip)) continue;
        WiFiClient client;
        found[i].web = client.connect(addr, 80, FINDER_PROBE_TIMEOUT_MS) ? 1 : 0;
        client.stop();
    }
}

static void finderTask(void*) {
    foundCount = 0;
    collectHotspotClients();
    collectMdns("_wled", "WLED");
    collectMdns("_http", nullptr);
    probeWeb();
    DEBUG("Device finder: %u device(s)\n", foundCount);
    finishedMs = millis() | 1;
    finderState = FINDER_DONE;
    vTaskDelete(nullptr);
}

namespace DeviceFinder {

bool start() {
    if (finderState == FINDER_SCANNING) return false;
    if (!found) {
        found = (FoundDevice*)heap_caps_calloc(FINDER_MAX_DEVICES, sizeof(FoundDevice),
                                               MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
        if (!found) found = (FoundDevice*)calloc(FINDER_MAX_DEVICES, sizeof(FoundDevice));
        if (!found) return false;
    }
    finderState = FINDER_SCANNING;
    if (xTaskCreate(finderTask, "devfind", 6144, nullptr, 1, nullptr) != pdPASS) {
        finderState = FINDER_IDLE;
        return false;
    }
    return true;
}

FinderState state() { return finderState; }

uint32_t finishedAtMs() { return finishedMs; }

uint8_t count() { return finderState == FINDER_DONE ? foundCount : 0; }

const FoundDevice* at(uint8_t index) {
    if (finderState != FINDER_DONE || index >= foundCount) return nullptr;
    return &found[index];
}

}  // namespace DeviceFinder
