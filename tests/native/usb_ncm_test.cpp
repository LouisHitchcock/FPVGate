// NCM transfer blocks: what the gate sends, and what hosts may send it.
#include "../../lib/USBNET/tinyusb/ncm_ntb.h"
#include <cassert>
#include <cstdio>
#include <vector>

using Bytes = std::vector<uint8_t>;
static std::vector<Bytes> frames;
static void collect(void *, const uint8_t *data, uint16_t len) { frames.emplace_back(data, data + len); }
static void put16(Bytes &block, size_t at, uint16_t value) { block[at] = value & 0xff; block[at + 1] = value >> 8; }

static bool parse(const Bytes &block) {
    frames.clear();
    // An exact-size heap copy lets AddressSanitizer catch reads past the transfer.
    Bytes exact(block.begin(), block.end());
    exact.shrink_to_fit();
    return ncm_parse_ntb(exact.data(), exact.size(), 1514, collect, nullptr);
}

// Frames first and the pointer table last, as Windows lays a block out.
static Bytes hostBlock(const std::vector<Bytes> &payloads) {
    Bytes block(12);
    std::vector<uint16_t> table;
    for (const Bytes &payload : payloads) {
        while ((block.size() + 14) % 4) block.push_back(0);
        table.push_back(block.size());
        table.push_back(payload.size());
        block.insert(block.end(), payload.begin(), payload.end());
    }
    while (block.size() % 4) block.push_back(0);
    const size_t ndp = block.size();
    table.insert(table.end(), {0, 0});
    block.resize(ndp + 8 + table.size() * 2);
    memcpy(&block[0], "NCMH", 4);
    put16(block, 4, 12);
    put16(block, 8, block.size());
    put16(block, 10, ndp);
    memcpy(&block[ndp], "NCM0", 4);
    put16(block, ndp + 4, 8 + table.size() * 2);
    for (size_t i = 0; i < table.size(); ++i) put16(block, ndp + 8 + i * 2, table[i]);
    return block;
}

int main() {
    // A transmitted block parses back to the same frame at every size.
    for (uint16_t len = 14; len <= 1514; ++len) {
        Bytes block(NCM_TX_HEADER_SIZE + len);
        for (uint16_t i = 0; i < len; ++i) block[NCM_TX_HEADER_SIZE + i] = i * 7;
        assert(ncm_build_header(block.data(), len, len) == block.size());
        assert(parse(block) && frames.size() == 1);
        assert(frames[0] == Bytes(block.begin() + NCM_TX_HEADER_SIZE, block.end()));
    }

    const Bytes small(60, 1), large(1514, 2);
    Bytes block = hostBlock({small, large, small});
    assert(parse(block) && frames.size() == 3 && frames[1] == large);

    // Windows pads a block that would end on a USB packet boundary.
    block.push_back(0);
    assert(parse(block) && frames.size() == 3);

    // A zero block length means the length of the transfer.
    block = hostBlock({small});
    put16(block, 8, 0);
    assert(parse(block) && frames.size() == 1);

    // Two tables in one block, then a table that points back at itself.
    block = hostBlock({small});
    const size_t first = block[10] | block[11] << 8, second = block.size();
    block.insert(block.end(), block.begin() + first, block.begin() + second);
    put16(block, first + 6, second);
    put16(block, 8, block.size());
    assert(parse(block) && frames.size() == 2);
    put16(block, second + 6, second);
    assert(!parse(block));

    // Truncated and corrupted blocks never read outside the transfer.
    const Bytes good = hostBlock({small, small});
    for (size_t len = 0; len < good.size(); ++len) assert(!parse(Bytes(good.begin(), good.begin() + len)));
    for (size_t at = 0; at < good.size(); ++at)
        for (int value : {0, 1, 0x7f, 0xff}) {
            Bytes bad = good;
            bad[at] = value;
            parse(bad);
        }

    // A frame over the MTU is refused.
    assert(!parse(hostBlock({Bytes(1515, 3)})));
    puts("usb_ncm_test passed");
}
