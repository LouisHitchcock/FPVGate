#ifdef FPVGATE_USB_NET
#include "usbnet_mode.h"
#include "usbnet_drivers.h"
#include "class/net/net_device.h"
#include "esp32-hal-tinyusb.h"
#include "esp_timer.h"
#include "tusb.h"
#include <Arduino.h>
#include <atomic>
#include <cstdlib>
#include <cstring>

// Long enough for Windows 11 to load its driver, short enough to wait out.
static constexpr uint32_t NCM_WAIT_MS = 8000;
// An unplugged cable looks like a suspended bus. The next host gets NCM again.
static constexpr uint32_t RNDIS_SUSPEND_MS = 3000;
// How long to stay off the bus so that the host sees a new device.
static constexpr uint32_t OFFLINE_MS = 1000;
static constexpr uint32_t CHECK_MS = 250;

static std::atomic<bool> rndis{false};
static std::atomic<uint32_t> switches{0};
static uint8_t rndisFunction[TUD_RNDIS_DESC_LEN];
static uint8_t ncmSerial;

bool usbnet_is_rndis(void) { return rndis.load(); }
uint32_t usbnet_mode_switches(void) { return switches.load(); }

uint16_t usbnet_mode_descriptor(uint8_t *dst, uint8_t *itf) {
    const uint8_t notification = tinyusb_get_free_in_endpoint();
    const uint8_t data = tinyusb_get_free_duplex_endpoint();
    if (!notification || !data) return 0;
    const uint8_t name = tinyusb_add_string_descriptor("FPVGate USB Network");
    // The core keeps these pointers. The host adopts this MAC for its adapter.
    static char macText[13], serialText[24];
    const uint8_t *mac = tud_network_mac_address;
    snprintf(macText, sizeof(macText), "%02X%02X%02X%02X%02X%02X",
             mac[0], mac[1], mac[2], mac[3], mac[4], mac[5]);
    // Windows remembers a driver per serial number, so each mode needs its own.
    // RNDIS keeps the one that gates have always had.
    snprintf(serialText, sizeof(serialText), "%s-NCM", macText);
    ncmSerial = tinyusb_add_string_descriptor(serialText);
    const uint8_t macStr = tinyusb_add_string_descriptor(macText);

    const uint8_t notifyEp = 0x80 | notification, inEp = 0x80 | data;
    const uint8_t rndisDesc[] = {TUD_RNDIS_DESCRIPTOR(*itf, name, notifyEp, 8, data, inEp, 64)};
    memcpy(rndisFunction, rndisDesc, sizeof(rndisDesc));
    // Windows reads one notification packet at a time, so the longest
    // notification (16 bytes) has to fit in one.
    const uint8_t ncmDesc[] = {
        TUD_CDC_NCM_DESCRIPTOR(*itf, name, macStr, notifyEp, 64, data, inEp, 64, CFG_TUD_NET_MTU)};
    memcpy(dst, ncmDesc, sizeof(ncmDesc));
    *itf += 2;
    return sizeof(ncmDesc);
}

// The core builds the NCM descriptors. These wrappers (see the linker flags in
// the target files) swap in the RNDIS ones when that mode is on.
extern "C" uint8_t const *__real_tud_descriptor_device_cb(void);
extern "C" uint8_t const *__wrap_tud_descriptor_device_cb(void) {
    static tusb_desc_device_t device;
    memcpy(&device, __real_tud_descriptor_device_cb(), sizeof(device));
    if (!rndis && ncmSerial) device.iSerialNumber = ncmSerial;
    return reinterpret_cast<uint8_t const *>(&device);
}

extern "C" uint8_t const *__real_tud_descriptor_configuration_cb(uint8_t index);
extern "C" uint8_t const *__wrap_tud_descriptor_configuration_cb(uint8_t index) {
    uint8_t const *ncm = __real_tud_descriptor_configuration_cb(index);
    if (!rndis || !ncm) return ncm;
    static uint8_t *config = nullptr;
    if (!config) {
        // The network function comes first; whatever follows it stays as it is.
        const size_t head = TUD_CONFIG_DESC_LEN, ncmEnd = head + TUD_CDC_NCM_DESC_LEN;
        const size_t rest = tu_le16toh(reinterpret_cast<tusb_desc_configuration_t const *>(ncm)->wTotalLength) - ncmEnd;
        const uint16_t total = head + sizeof(rndisFunction) + rest;
        config = static_cast<uint8_t *>(malloc(total));
        if (!config) return ncm;
        memcpy(config, ncm, head);
        memcpy(config + head, rndisFunction, sizeof(rndisFunction));
        memcpy(config + head + sizeof(rndisFunction), ncm + ncmEnd, rest);
        reinterpret_cast<tusb_desc_configuration_t *>(config)->wTotalLength = tu_htole16(total);
    }
    return config;
}

static void check(void *) {
    static uint32_t waitingSince = 0, offlineSince = 0;
    const uint32_t now = millis();
    if (offlineSince) {
        if (now - offlineSince < OFFLINE_MS) return;
        offlineSince = 0;
        tud_connect();
        return;
    }
    const bool waiting = rndis ? tud_suspended()
                               : tud_mounted() && !tud_suspended() && !ncm_was_activated();
    if (!waiting) {
        waitingSince = 0;
        return;
    }
    if (!waitingSince) waitingSince = now | 1;
    if (now - waitingSince < (rndis ? RNDIS_SUSPEND_MS : NCM_WAIT_MS)) return;
    waitingSince = 0;
    offlineSince = now | 1;
    tud_disconnect();
    rndis = !rndis;
    ++switches;
}

void usbnet_mode_start(void) {
    static esp_timer_handle_t timer = nullptr;
    if (timer) return;
    esp_timer_create_args_t args = {};
    args.callback = check;
    args.name = "usbnet_mode";
    if (esp_timer_create(&args, &timer) == ESP_OK) esp_timer_start_periodic(timer, CHECK_MS * 1000);
}
#endif
