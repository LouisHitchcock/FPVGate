#pragma once
// The two USB network drivers. Both are registered; the descriptors that the
// host reads decide which one opens (usbnet_mode.cpp).
#include "device/usbd_pvt.h"
#include "usbnet_diagnostics.h"

#ifdef __cplusplus
extern "C" {
#endif

#define USBNET_RX_BUFFER_SIZE 2048
#define USBNET_TX_BUFFER_SIZE 1604
extern uint8_t usbnet_rx_buffer[USBNET_RX_BUFFER_SIZE];
extern uint8_t usbnet_tx_buffer[USBNET_TX_BUFFER_SIZE];

void ncmd_init(void);
void ncmd_reset(uint8_t rhport);
uint16_t ncmd_open(uint8_t rhport, tusb_desc_interface_t const *itf_desc, uint16_t max_len);
bool ncmd_control_xfer_cb(uint8_t rhport, uint8_t stage, tusb_control_request_t const *request);
bool ncmd_xfer_cb(uint8_t rhport, uint8_t ep_addr, xfer_result_t result, uint32_t xferred_bytes);
bool ncm_can_xmit(uint16_t size);
void ncm_xmit(void *ref, uint16_t arg);
bool ncm_data_ready(void);
// The host has turned the network interface on since the last bus reset.
bool ncm_was_activated(void);
void ncm_driver_status(usbnet_driver_status_t *status);

void rndisd_init(void);
void rndisd_reset(uint8_t rhport);
uint16_t rndisd_open(uint8_t rhport, tusb_desc_interface_t const *itf_desc, uint16_t max_len);
bool rndisd_control_xfer_cb(uint8_t rhport, uint8_t stage, tusb_control_request_t const *request);
bool rndisd_xfer_cb(uint8_t rhport, uint8_t ep_addr, xfer_result_t result, uint32_t xferred_bytes);
bool rndis_can_xmit(uint16_t size);
void rndis_xmit(void *ref, uint16_t arg);
void rndis_driver_status(usbnet_driver_status_t *status);

#ifdef __cplusplus
}
#endif
