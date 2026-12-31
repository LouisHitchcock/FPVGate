/*
 * The MIT License (MIT)
 *
 * Copyright (c) 2020 Jacob Berg Potter
 * Copyright (c) 2020 Peter Lawrence
 * Copyright (c) 2019 Ha Thach (tinyusb.org)
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in
 * all copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
 * THE SOFTWARE.
 *
 * Based on TinyUSB 0.16.0 src/class/net/ncm_device.c, see ../README.md.
 */

#include "tusb_option.h"

#if ( CFG_TUD_ENABLED && defined(FPVGATE_USB_NET) )

#include "device/dcd.h"
#include "device/usbd.h"
#include "device/usbd_pvt.h"

#include "class/net/net_device.h"
#include "../usbnet_drivers.h"
#include "ncm_ntb.h"
#include "portable/synopsys/dwc2/dwc2_type.h"

typedef struct TU_ATTR_PACKED {
  uint16_t wLength;
  uint16_t bmNtbFormatsSupported;
  uint32_t dwNtbInMaxSize;
  uint16_t wNdpInDivisor;
  uint16_t wNdpInPayloadRemainder;
  uint16_t wNdpInAlignment;
  uint16_t wReserved;
  uint32_t dwNtbOutMaxSize;
  uint16_t wNdpOutDivisor;
  uint16_t wNdpOutPayloadRemainder;
  uint16_t wNdpOutAlignment;
  uint16_t wNtbOutMaxDatagrams;
} ntb_parameters_t;

// Windows 11 refuses to start the device (Code 10) if a divisor is below 4.
CFG_TUSB_MEM_ALIGN tu_static const ntb_parameters_t ntb_parameters = {
  .wLength                 = sizeof(ntb_parameters_t),
  .bmNtbFormatsSupported   = 1, // 16-bit only
  .dwNtbInMaxSize          = NCM_NTB_MAX_SIZE,
  .wNdpInDivisor           = 4,
  .wNdpInPayloadRemainder  = (NCM_TX_HEADER_SIZE + 14) % 4,
  .wNdpInAlignment         = 4,
  .dwNtbOutMaxSize         = NCM_NTB_MAX_SIZE,
  .wNdpOutDivisor          = 4,
  .wNdpOutPayloadRemainder = 0,
  .wNdpOutAlignment        = 4,
  .wNtbOutMaxDatagrams     = 6,
};

typedef struct TU_ATTR_PACKED {
  tusb_control_request_t header;
  uint32_t downlink, uplink;
} notification_t;

typedef enum { NOTIFY_SPEED, NOTIFY_CONNECTED, NOTIFY_DONE } notify_state_t;

typedef struct {
  uint8_t itf_num;      // Management interface; the data interface is +1
  uint8_t itf_data_alt; // 0: inactive, 1: active
  uint8_t ep_notif;
  uint8_t ep_in;
  uint8_t ep_out;
  bool opened_before;   // the data interface has been active since the bus reset
  bool can_xmit;
  notify_state_t notify_state;
  uint16_t sequence;
  uint8_t *in_next;
  uint16_t in_remaining;
} netd_interface_t;

TU_VERIFY_STATIC(NCM_NTB_MAX_SIZE <= USBNET_RX_BUFFER_SIZE, "receive buffer too small");
TU_VERIFY_STATIC(NCM_TX_HEADER_SIZE + CFG_TUD_NET_MTU <= USBNET_TX_BUFFER_SIZE, "transmit buffer too small");

CFG_TUSB_MEM_ALIGN tu_static notification_t notification;
CFG_TUSB_MEM_ALIGN tu_static uint32_t ntb_input_size[2];
tu_static netd_interface_t _netd_itf;

static uint32_t rx_arm_failures, rx_errors, last_rx_length;
static uint32_t control_calls, report_calls;
static uint32_t in_xfer_fail, in_xfer_done;
static uint32_t in_submit_len, in_complete_len;

bool ncm_data_ready(void)
{
  return _netd_itf.itf_data_alt == 1;
}

bool ncm_was_activated(void)
{
  return _netd_itf.opened_before;
}

void ncm_driver_status(usbnet_driver_status_t *status)
{
  status->arm_failures = rx_arm_failures;
  status->rx_errors = rx_errors;
  status->last_rx_length = last_rx_length;
  status->endpoint_state = _netd_itf.ep_out << 8;
  if (_netd_itf.ep_out) {
    status->endpoint_state |= usbd_edpt_busy(0, _netd_itf.ep_out) ? 1 : 0;
    status->endpoint_state |= usbd_edpt_stalled(0, _netd_itf.ep_out) ? 2 : 0;
  }
  status->endpoint_state |= tud_ready() ? 4 : 0;
  status->endpoint_state |= _netd_itf.can_xmit ? 8 : 0;
  status->endpoint_state |= ncm_data_ready() ? 16 : 0;
  status->control_calls = control_calls;
  status->report_calls = report_calls;
  status->in_xfer_fail = in_xfer_fail;
  status->in_xfer_done = in_xfer_done;
  status->in_submit_len = in_submit_len;
  status->in_complete_len = in_complete_len;
  if (_netd_itf.ep_in) {
    status->in_busy = usbd_edpt_busy(0, _netd_itf.ep_in);
    status->in_stalled = usbd_edpt_stalled(0, _netd_itf.ep_in);
    // Read-only snapshot; never read the FIFO or pop the receive status.
    dwc2_regs_t *regs = (dwc2_regs_t *) 0x60080000UL /* ESP32-S3 DWC2_REG_BASE */;
    dwc2_epin_t *ep = &regs->epin[tu_edpt_number(_netd_itf.ep_in)];
    status->in_ctl = ep->diepctl;
    status->in_int = ep->diepint;
    status->in_size = ep->dieptsiz;
    status->in_fifo = ep->dtxfsts;
    uint8_t fifo = (ep->diepctl >> 22) & 15;
    if (fifo > 0 && fifo <= 4) status->in_fifo_config = regs->dieptxf[fifo - 1];
  }
}

static void recv_renew(void)
{
  if (!usbd_edpt_xfer(0, _netd_itf.ep_out, usbnet_rx_buffer, NCM_NTB_MAX_SIZE)) {
    ++rx_arm_failures;
  }
}

static void do_in_xfer(uint8_t *buf, uint16_t len)
{
  _netd_itf.can_xmit = false;
  // The bundled dcd_esp32sx multi-packet IN path can stop with bytes=0
  // but packets still pending. Keep each DCD submission to one USB packet.
  // Full packets do not terminate the host's bulk read; only the final
  // short packet (or a ZLP for an exact multiple) terminates the block.
  uint16_t chunk = tu_min16(len, CFG_TUD_NET_ENDPOINT_SIZE);
  _netd_itf.in_remaining = len - chunk;
  _netd_itf.in_next = buf ? buf + chunk : NULL;
  in_submit_len = chunk;
  if (!usbd_edpt_xfer(0, _netd_itf.ep_in, buf, chunk)) {
    // No completion callback will arrive, so release transmit here.
    ++in_xfer_fail;
    _netd_itf.in_remaining = 0;
    _netd_itf.in_next = NULL;
    _netd_itf.can_xmit = true;
  }
}

// The host needs both notifications, one after the other, to bring the link up.
static void notify_next(uint8_t rhport)
{
  if (_netd_itf.notify_state == NOTIFY_DONE || usbd_edpt_busy(rhport, _netd_itf.ep_notif)) return;

  bool const speed = _netd_itf.notify_state == NOTIFY_SPEED;
  notification = (notification_t) {
    .header = {
      .bmRequestType = 0xA1,
      .bRequest = speed ? CDC_NOTIF_CONNECTION_SPEED_CHANGE : CDC_NOTIF_NETWORK_CONNECTION,
      .wValue = speed ? 0 : 1,
      .wIndex = _netd_itf.itf_num,
      .wLength = speed ? 8 : 0,
    },
    .downlink = 12000000,
    .uplink = 12000000,
  };
  ++report_calls;
  if (usbd_edpt_xfer(rhport, _netd_itf.ep_notif, (uint8_t *) &notification,
                     speed ? sizeof(notification) : sizeof(notification.header))) {
    _netd_itf.notify_state = speed ? NOTIFY_CONNECTED : NOTIFY_DONE;
  }
}

//--------------------------------------------------------------------+
// USBD Driver API
//--------------------------------------------------------------------+
void ncmd_init(void)
{
  tu_memclr(&_netd_itf, sizeof(_netd_itf));
}

void ncmd_reset(uint8_t rhport)
{
  (void) rhport;
  ncmd_init();
}

uint16_t ncmd_open(uint8_t rhport, tusb_desc_interface_t const * itf_desc, uint16_t max_len)
{
  TU_VERIFY(TUSB_CLASS_CDC                          == itf_desc->bInterfaceClass &&
            CDC_COMM_SUBCLASS_NETWORK_CONTROL_MODEL == itf_desc->bInterfaceSubClass, 0);
  TU_ASSERT(0 == _netd_itf.ep_notif, 0);

  _netd_itf.itf_num = itf_desc->bInterfaceNumber;

  uint16_t drv_len = sizeof(tusb_desc_interface_t);
  uint8_t const * p_desc = tu_desc_next(itf_desc);

  while (TUSB_DESC_CS_INTERFACE == tu_desc_type(p_desc) && drv_len <= max_len) {
    drv_len += tu_desc_len(p_desc);
    p_desc   = tu_desc_next(p_desc);
  }

  TU_ASSERT(TUSB_DESC_ENDPOINT == tu_desc_type(p_desc), 0);
  TU_ASSERT(usbd_edpt_open(rhport, (tusb_desc_endpoint_t const *) p_desc), 0);
  _netd_itf.ep_notif = ((tusb_desc_endpoint_t const *) p_desc)->bEndpointAddress;
  drv_len += tu_desc_len(p_desc);
  p_desc   = tu_desc_next(p_desc);

  // The data interface has alternate 0 (no endpoints), then alternate 1.
  TU_ASSERT(TUSB_DESC_INTERFACE == tu_desc_type(p_desc), 0);
  do {
    TU_ASSERT(TUSB_CLASS_CDC_DATA == ((tusb_desc_interface_t const *) p_desc)->bInterfaceClass, 0);
    drv_len += tu_desc_len(p_desc);
    p_desc   = tu_desc_next(p_desc);
  } while (TUSB_DESC_INTERFACE == tu_desc_type(p_desc) && drv_len <= max_len);

  TU_ASSERT(TUSB_DESC_ENDPOINT == tu_desc_type(p_desc), 0);
  TU_ASSERT(usbd_open_edpt_pair(rhport, p_desc, 2, TUSB_XFER_BULK, &_netd_itf.ep_out, &_netd_itf.ep_in), 0);

  return drv_len + 2 * sizeof(tusb_desc_endpoint_t);
}

static void set_data_alt(uint8_t rhport, uint8_t alt)
{
  uint8_t const previous = _netd_itf.itf_data_alt;
  _netd_itf.itf_data_alt = alt;

  if (!alt) {
    _netd_itf.notify_state = NOTIFY_SPEED;
    return;
  }
  if (previous) return;

  if (_netd_itf.opened_before) {
    // The host restarts at DATA0 when it selects the interface again. Go
    // around usbd, which would also forget a transfer that is still armed.
    dcd_edpt_clear_stall(rhport, _netd_itf.ep_in);
    dcd_edpt_clear_stall(rhport, _netd_itf.ep_out);
  } else {
    _netd_itf.opened_before = true;
    _netd_itf.can_xmit = true;
    tud_network_init_cb();
  }
  if (!usbd_edpt_busy(rhport, _netd_itf.ep_out)) recv_renew();
  notify_next(rhport);
}

// Return false to stall an unsupported request.
bool ncmd_control_xfer_cb(uint8_t rhport, uint8_t stage, tusb_control_request_t const * request)
{
  ++control_calls;
  if (stage != CONTROL_STAGE_SETUP) return true;

  if (request->bmRequestType_bit.type == TUSB_REQ_TYPE_STANDARD) {
    TU_VERIFY(_netd_itf.itf_num + 1 == request->wIndex);
    switch (request->bRequest) {
      case TUSB_REQ_GET_INTERFACE:
        return tud_control_xfer(rhport, request, &_netd_itf.itf_data_alt, 1);

      case TUSB_REQ_SET_INTERFACE:
        TU_VERIFY(request->wValue < 2);
        set_data_alt(rhport, (uint8_t) request->wValue);
        return tud_control_status(rhport, request);

      default: return false;
    }
  }

  TU_VERIFY(request->bmRequestType_bit.type == TUSB_REQ_TYPE_CLASS);
  TU_VERIFY(_netd_itf.itf_num == request->wIndex);
  bool const in = request->bmRequestType_bit.direction == TUSB_DIR_IN;
  switch (request->bRequest) {
    case NCM_GET_NTB_PARAMETERS:
      TU_VERIFY(in);
      return tud_control_xfer(rhport, request, (void *)(uintptr_t) &ntb_parameters, sizeof(ntb_parameters));

    // Some hosts send this although the descriptor does not offer it.
    case NCM_SET_ETHERNET_PACKET_FILTER:
      TU_VERIFY(!in);
      return tud_control_status(rhport, request);

    case NCM_GET_NTB_INPUT_SIZE:
      TU_VERIFY(in);
      ntb_input_size[0] = NCM_NTB_MAX_SIZE;
      return tud_control_xfer(rhport, request, ntb_input_size, 4);

    // Nothing to apply: the smallest size a host may ask for already holds
    // the single frame that each transmitted block carries.
    case NCM_SET_NTB_INPUT_SIZE:
      TU_VERIFY(!in && (request->wLength == 4 || request->wLength == 8));
      return tud_control_xfer(rhport, request, ntb_input_size, request->wLength);

    default: return false;
  }
}

static void deliver(void *context, const uint8_t *frame, uint16_t len)
{
  (void) context;
  tud_network_recv_cb(frame, len);
}

bool ncmd_xfer_cb(uint8_t rhport, uint8_t ep_addr, xfer_result_t result, uint32_t xferred_bytes)
{
  if (ep_addr == _netd_itf.ep_out) {
    last_rx_length = xferred_bytes;
    if (result != XFER_RESULT_SUCCESS ||
        (xferred_bytes && !ncm_parse_ntb(usbnet_rx_buffer, xferred_bytes, CFG_TUD_NET_MTU, deliver, NULL))) {
      ++rx_errors;
    }
    // The callback copied every frame, so the buffer is free again.
    recv_renew();
  }
  else if (ep_addr == _netd_itf.ep_in) {
    ++in_xfer_done;
    in_complete_len = xferred_bytes;
    if (_netd_itf.in_remaining) {
      do_in_xfer(_netd_itf.in_next, _netd_itf.in_remaining);
    } else if (xferred_bytes && (0 == (xferred_bytes % CFG_TUD_NET_ENDPOINT_SIZE))) {
      do_in_xfer(NULL, 0); // a ZLP ends the block
    } else {
      _netd_itf.can_xmit = true;
    }
  }
  else if (ep_addr == _netd_itf.ep_notif) {
    notify_next(rhport);
  }

  return true;
}

bool ncm_can_xmit(uint16_t size)
{
  return _netd_itf.can_xmit && ncm_data_ready() && size <= CFG_TUD_NET_MTU;
}

void ncm_xmit(void *ref, uint16_t arg)
{
  if (!ncm_can_xmit(arg)) return;
  uint16_t const len = tud_network_xmit_cb(usbnet_tx_buffer + NCM_TX_HEADER_SIZE, ref, arg);
  do_in_xfer(usbnet_tx_buffer, ncm_build_header(usbnet_tx_buffer, _netd_itf.sequence++, len));
}

#endif
