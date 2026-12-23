#include <assert.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

typedef uint8_t u8_t;
typedef uint16_t u16_t;
typedef uint32_t u32_t;
typedef int err_t;
typedef struct { u32_t addr; } ip4_addr_t;
typedef ip4_addr_t ip_addr_t;
struct netif { int id; };
struct udp_pcb { int id; };
struct pbuf {
    void *payload;
    u16_t len, tot_len;
    struct pbuf *next;
};

#define byte_swap32(x) __builtin_bswap32(x)
#define htonl(x) byte_swap32(x)
#define ntohl(x) byte_swap32(x)
#define htons(x) __builtin_bswap16(x)
#define ip_2_ip4(x) (x)
#define ip4_addr_set(dst, src) (*(dst) = *(src))
#define IPADDR4_INIT(x) {x}
#define ip4_addr_netcmp(a, b, mask) (((a)->addr & (mask)->addr) == ((b)->addr & (mask)->addr))
#define ip4_addr1(ip) ((ip)->addr & 255)
#define ip4_addr2(ip) (((ip)->addr >> 8) & 255)
#define ip4_addr3(ip) (((ip)->addr >> 16) & 255)
#define ip4_addr4(ip) ((ip)->addr >> 24)
#define address(a,b,c,d) ((u32_t)(a) | (u32_t)(b) << 8 | (u32_t)(c) << 16 | (u32_t)(d) << 24)
#define PBUF_TRANSPORT 0
#define PBUF_RAM 0
#define ERR_OK 0
#define ERR_MEM -1
#define ERR_IF -12
#define DHCPS_COARSE_TIMER_SECS 1
#define DHCPS_LEASE_UNIT 60
#define MAX_STATION_NUM 2

struct dhcps_msg {
    u8_t op, htype, hlen, hops, xid[4];
    u16_t secs, flags;
    u8_t ciaddr[4], yiaddr[4], siaddr[4], giaddr[4], chaddr[16], sname[64], file[128], options[312];
};
struct dhcps_pool {
    ip4_addr_t ip;
    u8_t mac[6];
    u32_t lease_timer;
};
typedef struct _list_node {
    void *pnode;
    struct _list_node *pnext;
    bool bound, declined;
    u8_t id_len;
    u8_t id[];
} list_node;

static const u32_t magic_cookie = 0x63538263;
static ip4_addr_t server_address = { address(192,168,7,1) };
static ip4_addr_t broadcast_dhcps = { UINT32_MAX };
static ip4_addr_t s_dhcps_mask = { address(255,255,255,0) };
static const struct { ip4_addr_t start_ip, end_ip; } dhcps_poll = {
    { address(192,168,7,2) }, { address(192,168,7,101) }
};
static struct netif usb = { 7 }, *dhcps_netif = &usb;
static struct udp_pcb pcb = { 67 };
static list_node *plist;
static unsigned lease_count;
static const u32_t dhcps_lease_time = 120;
static void (*dhcps_cb)(u8_t *);
static struct dhcps_msg captured;
static ip_addr_t captured_destination;
static unsigned sends, rejected, tx_errors, received[256], transmitted[256];
static int send_result;
static unsigned fail_allocation;

static void *mem_malloc(size_t bytes) {
    if (fail_allocation && --fail_allocation == 0) return NULL;
    return malloc(bytes);
}
#define mem_free free

static struct pbuf *pbuf_alloc(int layer, u16_t length, int type) {
    assert(layer == PBUF_TRANSPORT && type == PBUF_RAM);
    struct pbuf *packet = malloc(sizeof(*packet) + length);
    assert(packet);
    *packet = (struct pbuf){ .payload = packet + 1, .len = length, .tot_len = length };
    return packet;
}
static void pbuf_free(struct pbuf *packet) {
    // Inbound pbuf chains are constructed on the test stack.
    if (packet->payload == packet + 1) free(packet);
}
static u16_t pbuf_copy_partial(const struct pbuf *packet, void *out, u16_t length, u16_t offset) {
    assert(offset == 0);
    u16_t copied = 0;
    for (; packet && copied < length; packet = packet->next) {
        u16_t available = length - copied;
        u16_t take = packet->len < available ? packet->len : available;
        memcpy((uint8_t *)out + copied, packet->payload, take);
        copied += take;
    }
    return copied;
}
static err_t udp_sendto_if(struct udp_pcb *socket, struct pbuf *reply,
                          const ip_addr_t *destination, u16_t port, struct netif *interface) {
    assert(socket == &pcb && interface == &usb && port == 68);
    assert(reply->tot_len == sizeof(captured));
    memcpy(&captured, reply->payload, sizeof(captured));
    captured_destination = *destination;
    ++sends;
    return send_result;
}
static void node_insert_to_list(list_node **head, list_node *node) {
    node->pnext = *head;
    *head = node;
}
static void node_remove_from_list(list_node **head, list_node *node) {
    while (*head != node) head = &(*head)->pnext;
    *head = node->pnext;
}
static void usb_dhcp_count_invalid(void) { ++rejected; }
static void usb_dhcp_count_rx(u8_t type) { ++received[type]; }
static void usb_dhcp_count_tx(u8_t type, int result, const struct dhcps_msg *reply) {
    (void)reply;
    if (result != ERR_OK) ++tx_errors;
    else ++transmitted[type];
}

#include "usb_dhcp_under_test.inc"

static struct dhcps_msg client(u8_t mac) {
    struct dhcps_msg message = { .op = 1, .htype = 1, .hlen = 6, .xid = {1, 77, 42, mac},
                                .chaddr = {2, 123, 25, 0, 0, mac} };
    memcpy(message.options, &magic_cookie, sizeof(magic_cookie));
    return message;
}

static void receive(struct dhcps_msg *message, const u8_t *options, size_t count, u16_t port) {
    assert(count <= sizeof(message->options) - 4);
    memcpy(message->options + 4, options, count);
    u8_t *wire = (u8_t *)message;
    u16_t length = offsetof(struct dhcps_msg, options) + 4 + count;
    // First option split across the second/third pbuf, remainder in the fourth.
    struct pbuf tail = {wire + 243, length - 243, length - 243, NULL};
    struct pbuf third = {wire + 240, 3, length - 240, &tail};
    struct pbuf second = {wire + 120, 120, length - 120, &third};
    struct pbuf head = {wire, 120, length, &second};
    handle_dhcp(NULL, &pcb, &head, NULL, port);
}

static void check_reply(u8_t type, u32_t destination, u32_t assigned) {
    struct usb_dhcp_request response = {0};
    assert(captured.op == DHCP_REPLY && wire_address(captured.yiaddr) == assigned);
    assert(captured_destination.addr == destination);
    assert(read_options(&response, captured.options + 4, sizeof(captured.options) - 4, true));
    assert(response.type == type && wire_address(response.server) == server_address.addr);
    const u8_t *option = captured.options + 4;
    while (*option != DHCP_OPTION_END) {
        assert(*option != DHCP_OPTION_ROUTER && *option != DHCP_OPTION_DNS_SERVER);
        option += option[1] + 2;
    }
}

int main(void) {
    struct dhcps_msg msg = client(1);
    const u8_t discover[] = {0, 53, 1, DHCPDISCOVER, 0, 61, 3, 255, 20, 21, 255};
    const u8_t select_usb[] = {54, 4, 192,168,7,1, 50, 4, 192,168,7,2, 0,
                             53, 1, DHCPREQUEST, 61, 3, 255,20,21, 255};
    const u8_t select_other[] = {53, 1, DHCPREQUEST, 54, 4, 192,168,7,99,
                                50, 4, 192,168,7,2, 61, 3, 255,20,21, 255};
    const u8_t cached[] = {53, 1, DHCPREQUEST, 50, 4, 192,168,7,2, 61, 3, 255,20,21, 255};
    const u8_t renew_options[] = {53, 1, DHCPREQUEST, 61, 3, 255,20,21, 255};
    const u8_t release[] = {53, 1, DHCPRELEASE, 54, 4, 192,168,7,1, 61, 3, 255,20,21, 255};
    const u8_t wrong_cached_address[] = {53, 1, DHCPREQUEST, 50, 4, 192,168,7,3,
                                         61, 3, 255,20,21, 255};
    const u8_t wrong_subnet[] = {53, 1, DHCPREQUEST, 50, 4, 10,0,0,2, 255};

    // A gate reboot loses the RAM leases. A host asking for the address it
    // already had is answered at once, whether rebooting or renewing.
    receive(&msg, cached, sizeof(cached), 68);
    check_reply(DHCPACK, UINT32_MAX, address(192,168,7,2));
    assert(sends == 1 && plist->bound);
    // Another client cannot take that address over.
    struct dhcps_msg rival = client(9);
    const u8_t rival_cached[] = {53, 1, DHCPREQUEST, 50, 4, 192,168,7,2, 255};
    receive(&rival, rival_cached, sizeof(rival_cached), 68);
    check_reply(DHCPNAK, UINT32_MAX, 0);
    assert(lease_count == 1 && plist->bound);
    free_lease(plist);
    struct dhcps_msg renewing = client(1);
    const u8_t held[] = {192,168,7,2}, outside_pool[] = {192,168,7,1};
    memcpy(renewing.ciaddr, held, 4);
    receive(&renewing, renew_options, sizeof(renew_options), 68);
    check_reply(DHCPACK, address(192,168,7,2), address(192,168,7,2));
    free_lease(plist);
    memcpy(renewing.ciaddr, outside_pool, 4);
    receive(&renewing, renew_options, sizeof(renew_options), 68);
    check_reply(DHCPNAK, UINT32_MAX, 0);
    assert(!plist);
    receive(&msg, wrong_subnet, sizeof(wrong_subnet), 68);
    check_reply(DHCPNAK, UINT32_MAX, 0);
    assert(!plist);
    receive(&msg, discover, sizeof(discover), 68);
    check_reply(DHCPOFFER, UINT32_MAX, address(192,168,7,2));
    assert(!plist->bound && captured.xid[1] == 77);
    assert(memcmp(captured.chaddr, msg.chaddr, 6) == 0);
    struct usb_dhcp_request echoed = {0};
    assert(read_options(&echoed, captured.options + 4, sizeof(captured.options) - 4, true));
    assert(echoed.id_len == 3 && memcmp(echoed.id, discover + 7, 3) == 0);
    list_node *lease = plist;

    unsigned previous_sends = sends;
    receive(&msg, select_other, sizeof(select_other), 68);
    assert(sends == previous_sends && plist == lease && !lease->bound);
    send_result = ERR_IF;
    receive(&msg, select_usb, sizeof(select_usb), 68);
    assert(tx_errors == 1 && !lease->bound);
    send_result = ERR_OK;
    receive(&msg, select_usb, sizeof(select_usb), 68);
    check_reply(DHCPACK, UINT32_MAX, address(192,168,7,2));
    assert(plist == lease && lease->bound);
    receive(&msg, wrong_cached_address, sizeof(wrong_cached_address), 68);
    check_reply(DHCPNAK, UINT32_MAX, 0);
    assert(plist == lease && lease->bound);
    receive(&msg, cached, sizeof(cached), 68);
    check_reply(DHCPACK, UINT32_MAX, address(192,168,7,2));

    const u8_t address_bytes[] = {192,168,7,2};
    memcpy(msg.ciaddr, address_bytes, 4);
    // Equal client ID keeps its lease even if link-layer identity changes.
    msg.chaddr[5] = 44;
    receive(&msg, renew_options, sizeof(renew_options), 68);
    check_reply(DHCPACK, address(192,168,7,2), address(192,168,7,2));
    assert(plist == lease && wire_address(captured.ciaddr) == address(192,168,7,2));
    previous_sends = sends;
    receive(&msg, release, sizeof(release), 68);
    receive(&msg, release, sizeof(release), 68);
    assert(sends == previous_sends && !plist);
    assert(received[DHCPRELEASE] == 2 && transmitted[DHCPACK] == 5);

    msg = client(2);
    const u8_t truncated[] = {53, 1, DHCPDISCOVER, 50, 4, 192, 255};
    const u8_t bad_type[] = {53, 2, DHCPDISCOVER, 0, 255};
    const u8_t no_end[] = {53, 1, DHCPDISCOVER, 0};
    receive(&msg, truncated, sizeof(truncated), 68);
    receive(&msg, bad_type, sizeof(bad_type), 68);
    receive(&msg, no_end, sizeof(no_end), 68);
    receive(&msg, discover, sizeof(discover), 67);
    u8_t short_datagram[] = {1, 1, 6};
    struct pbuf short_packet = {short_datagram, sizeof(short_datagram), sizeof(short_datagram), NULL};
    handle_dhcp(NULL, &pcb, &short_packet, NULL, 68);
    assert(rejected == 5 && plist == NULL && sends == previous_sends);

    // A maximum-length identifier is echoed safely after the offer options.
    u8_t long_id[261] = {53, 1, DHCPDISCOVER, 61, 255};
    for (unsigned i = 0; i < 255; ++i) long_id[5+i] = (u8_t)i;
    long_id[260] = 255;
    receive(&msg, long_id, sizeof(long_id), 68);
    check_reply(DHCPOFFER, UINT32_MAX, address(192,168,7,2));
    echoed = (struct usb_dhcp_request){0};
    assert(read_options(&echoed, captured.options + 4, sizeof(captured.options) - 4, true));
    assert(echoed.id_len == 255 && memcmp(echoed.id, long_id + 5, 255) == 0);
    free_lease(plist);

    // Option overload places the request message type in the BOOTP file field.
    const u8_t overload[] = {52, 1, 1, 255};
    const u8_t file_options[] = {0, 53, 1, DHCPDISCOVER, 255};
    memcpy(msg.file, file_options, sizeof(file_options));
    fail_allocation = 3;
    previous_sends = sends;
    receive(&msg, overload, sizeof(overload), 68);
    assert(!plist && sends == previous_sends);
    receive(&msg, overload, sizeof(overload), 68);
    check_reply(DHCPOFFER, UINT32_MAX, address(192,168,7,2));
    free_lease(plist);

    msg = client(3);
    receive(&msg, discover, sizeof(discover), 68);
    check_reply(DHCPOFFER, UINT32_MAX, address(192,168,7,2));
    receive(&msg, select_usb, sizeof(select_usb), 68);
    check_reply(DHCPACK, UINT32_MAX, address(192,168,7,2));
    lease = plist;
    // A different ID on the same link address gets its own reservation.
    receive(&msg, long_id, sizeof(long_id), 68);
    check_reply(DHCPOFFER, UINT32_MAX, address(192,168,7,3));
    previous_sends = sends;
    receive(&msg, overload, sizeof(overload), 68);
    assert(sends == previous_sends && lease->bound && lease_count == MAX_STATION_NUM);
    while (plist) free_lease(plist);
    assert(lease_count == 0);
}
