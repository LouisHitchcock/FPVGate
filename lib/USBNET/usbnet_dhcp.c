#ifdef FPVGATE_USB_NET
#include "usbnet.h"
#include "freertos/FreeRTOS.h"
#include "freertos/portmacro.h"

struct dhcps_msg;
static void usb_dhcp_count_invalid(void);
static void usb_dhcp_count_rx(uint8_t type);
static void usb_dhcp_count_tx(uint8_t type, int result, const struct dhcps_msg *reply);

// IDF 4.4's DHCP implementation is a singleton. Compile a private copy for
// USB so WiFi AP start/stop cannot replace its interface or lease state.
#define dhcps_start usb_dhcps_start
#define dhcps_stop usb_dhcps_stop
#define dhcps_option_info usb_dhcps_option_info
#define dhcps_set_option_info usb_dhcps_set_option_info
#define dhcp_search_ip_on_mac usb_dhcp_search_ip_on_mac
#define dhcps_dns_setserver usb_dhcps_dns_setserver
#define dhcps_dns_getserver usb_dhcps_dns_getserver
#define dhcps_set_new_lease_cb usb_dhcps_set_new_lease_cb
#define dhcps_coarse_tmr usb_dhcps_coarse_tmr
#define dhcps_pbuf_alloc usb_dhcps_pbuf_alloc
#define node_remove_from_list usb_dhcps_node_remove_from_list
#include "idf/dhcpserver.inc"
#include "lwip/timeouts.h"

// DHCP runs on lwIP's task. The HTTP handler only takes a short snapshot
// and never calls into lwIP or the USB task.
static portMUX_TYPE stats_lock = portMUX_INITIALIZER_UNLOCKED;
static usbnet_dhcp_status_t stats;

void usbnet_dhcp_status(usbnet_dhcp_status_t *status) {
    portENTER_CRITICAL(&stats_lock);
    *status = stats;
    portEXIT_CRITICAL(&stats_lock);
}

static void usb_dhcp_count_invalid(void) {
    portENTER_CRITICAL(&stats_lock);
    ++stats.rejected;
    portEXIT_CRITICAL(&stats_lock);
}

static void usb_dhcp_count_rx(uint8_t type) {
    portENTER_CRITICAL(&stats_lock);
    if (type == DHCPDISCOVER) ++stats.discover;
    if (type == DHCPREQUEST) ++stats.request;
    if (type == DHCPRELEASE) ++stats.release;
    portEXIT_CRITICAL(&stats_lock);
}

static void usb_dhcp_count_tx(uint8_t type, int result, const struct dhcps_msg *reply) {
    portENTER_CRITICAL(&stats_lock);
    if (result != ERR_OK) {
        ++stats.tx_errors;
    } else if (type == DHCPOFFER) {
        ++stats.offer;
    } else if (type == DHCPACK) {
        ++stats.ack;
        memcpy(stats.client_ip, reply->yiaddr, sizeof(stats.client_ip));
        memcpy(stats.client_mac, reply->chaddr, sizeof(stats.client_mac));
    } else if (type == DHCPNAK) {
        ++stats.nak;
    }
    portEXIT_CRITICAL(&stats_lock);
}

static void set_ready(bool ready) {
    portENTER_CRITICAL(&stats_lock);
    stats.ready = ready;
    portEXIT_CRITICAL(&stats_lock);
}

static void lease_timer(void *arg) {
    usb_dhcps_coarse_tmr();
    sys_timeout(DHCPS_COARSE_TIMER_SECS * 1000, lease_timer, arg);
}

// Called on lwIP's TCP/IP task when the USB netif comes up.
esp_err_t usbnet_dhcp_start(struct netif *interface) {
    if (usb_dhcps_start(interface, *netif_ip4_addr(interface)) != ERR_OK) {
        usb_dhcps_stop(interface);
        return ESP_FAIL;
    }
    set_ready(true);
    sys_timeout(DHCPS_COARSE_TIMER_SECS * 1000, lease_timer, NULL);
    return ESP_OK;
}

// Called on lwIP's TCP/IP task when the USB netif goes down.
void usbnet_dhcp_stop(struct netif *interface) {
    set_ready(false);
    sys_untimeout(lease_timer, NULL);
    usb_dhcps_stop(interface);
}
#endif
