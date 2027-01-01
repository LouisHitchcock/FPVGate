#pragma once
// NCM transfer blocks (NTB16), kept free of USB calls so the host tests can
// build them. All fields are little-endian, as is the ESP32.
#include <stdbool.h>
#include <stdint.h>
#include <string.h>

#define NCM_NTB_MAX_SIZE 2048 // the smallest size NCM 1.0 allows
#define NCM_NTH16_SIGNATURE 0x484D434EUL  // "NCMH"
#define NCM_NDP16_SIGNATURE 0x304D434EUL  // "NCM0", frames without a CRC

typedef struct __attribute__((packed)) {
  uint32_t dwSignature;
  uint16_t wHeaderLength;
  uint16_t wSequence;
  uint16_t wBlockLength;
  uint16_t wNdpIndex;
} ncm_nth16_t;

typedef struct __attribute__((packed)) {
  uint32_t dwSignature;
  uint16_t wLength;
  uint16_t wNextNdpIndex;
} ncm_ndp16_t;

typedef struct __attribute__((packed)) {
  uint16_t wDatagramIndex;
  uint16_t wDatagramLength;
} ncm_datagram16_t;

// A transmitted block holds one frame: NTH, NDP, its pointer and the terminator.
#define NCM_TX_HEADER_SIZE \
  (sizeof(ncm_nth16_t) + sizeof(ncm_ndp16_t) + 2 * sizeof(ncm_datagram16_t))

// Fills in the headers in front of a frame at NCM_TX_HEADER_SIZE. Returns the
// block length.
static inline uint16_t ncm_build_header(uint8_t *block, uint16_t sequence, uint16_t frame_len)
{
  uint16_t const total = (uint16_t) (NCM_TX_HEADER_SIZE + frame_len);
  ncm_nth16_t const nth = {NCM_NTH16_SIGNATURE, sizeof(ncm_nth16_t), sequence, total, sizeof(ncm_nth16_t)};
  ncm_ndp16_t const ndp = {NCM_NDP16_SIGNATURE, NCM_TX_HEADER_SIZE - sizeof(ncm_nth16_t), 0};
  ncm_datagram16_t const table[2] = {{NCM_TX_HEADER_SIZE, frame_len}, {0, 0}};
  memcpy(block, &nth, sizeof(nth));
  memcpy(block + sizeof(nth), &ndp, sizeof(ndp));
  memcpy(block + sizeof(nth) + sizeof(ndp), table, sizeof(table));
  return total;
}

typedef void (*ncm_frame_cb_t)(void *context, const uint8_t *frame, uint16_t len);

// Hands every frame in a received block to the callback. Returns false at the
// first malformed field; frames before it have been delivered.
static inline bool ncm_parse_ntb(const uint8_t *block, uint32_t received, uint16_t max_frame,
                                 ncm_frame_cb_t deliver, void *context)
{
  ncm_nth16_t nth;
  if (received < sizeof(nth)) return false;
  memcpy(&nth, block, sizeof(nth));
  // A zero block length means "as long as the transfer".
  uint32_t const end = nth.wBlockLength ? nth.wBlockLength : received;
  if (nth.dwSignature != NCM_NTH16_SIGNATURE || nth.wHeaderLength != sizeof(nth) || end > received) return false;

  uint32_t ndp_at = nth.wNdpIndex;
  uint32_t previous = 0;
  while (ndp_at) {
    ncm_ndp16_t ndp;
    // Only moving forward keeps a chain that loops from hanging the USB task.
    if (ndp_at < sizeof(nth) || ndp_at <= previous || ndp_at + sizeof(ndp) > end) return false;
    memcpy(&ndp, block + ndp_at, sizeof(ndp));
    if (ndp.dwSignature != NCM_NDP16_SIGNATURE || ndp.wLength < sizeof(ndp) || ndp_at + ndp.wLength > end) return false;

    for (uint32_t at = ndp_at + sizeof(ndp); at + sizeof(ncm_datagram16_t) <= ndp_at + ndp.wLength;
         at += sizeof(ncm_datagram16_t)) {
      ncm_datagram16_t datagram;
      memcpy(&datagram, block + at, sizeof(datagram));
      if (!datagram.wDatagramIndex || !datagram.wDatagramLength) break;
      if (datagram.wDatagramIndex < sizeof(nth) || datagram.wDatagramLength > max_frame ||
          (uint32_t) datagram.wDatagramIndex + datagram.wDatagramLength > end) return false;
      deliver(context, block + datagram.wDatagramIndex, datagram.wDatagramLength);
    }
    previous = ndp_at;
    ndp_at = ndp.wNextNdpIndex;
  }
  return true;
}
