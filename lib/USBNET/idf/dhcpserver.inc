// Copyright 2015-2016 Espressif Systems (Shanghai) PTE LTD
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at

//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.
//#include "esp_common.h"
#include <stddef.h>
#include <stdlib.h>
#include <string.h>
#include "lwip/inet.h"
#include "lwip/err.h"
#include "lwip/pbuf.h"
#include "lwip/udp.h"
#include "lwip/mem.h"
#include "lwip/ip_addr.h"
#include "esp_netif.h"

#include "dhcpserver/dhcpserver.h"
#include "dhcpserver/dhcpserver_options.h"

#if ESP_DHCP

#define DHCP_REQUEST        1
#define DHCP_REPLY          2
#define DHCP_HTYPE_ETHERNET 1
#define DHCP_HLEN_ETHERNET  6
#define DHCP_MSG_LEN      236

#define DHCPS_SERVER_PORT  67
#define DHCPS_CLIENT_PORT  68

#define DHCPDISCOVER  1
#define DHCPOFFER     2
#define DHCPREQUEST   3
#define DHCPDECLINE   4
#define DHCPACK       5
#define DHCPNAK       6
#define DHCPRELEASE   7

#define DHCP_OPTION_SUBNET_MASK   1
#define DHCP_OPTION_ROUTER        3
#define DHCP_OPTION_DNS_SERVER    6
#define DHCP_OPTION_REQ_IPADDR   50
#define DHCP_OPTION_LEASE_TIME   51
#define DHCP_OPTION_MSG_TYPE     53
#define DHCP_OPTION_SERVER_ID    54
#define DHCP_OPTION_INTERFACE_MTU 26
#define DHCP_OPTION_PERFORM_ROUTER_DISCOVERY 31
#define DHCP_OPTION_BROADCAST_ADDRESS 28
#define DHCP_OPTION_REQ_LIST     55
#define DHCP_OPTION_END         255

//#define USE_CLASS_B_NET 1
#define DHCPS_DEBUG          0
#define DHCPS_LOG printf


#define IS_INVALID_SUBNET_MASK(x)  (((x-1) | x) != 0xFFFFFFFF)
/* Notes:
*  CIDR eliminates the traditional Class A, Class B and Class C addresses.
 */
#define IP_CLASS_HOST_NUM(mask)            (0xffffffff & ~mask)

#define DHCP_CHECK_SUBNET_MASK_IP(mask)                                                                   \
    do {                                                                                                  \
        if (IS_INVALID_SUBNET_MASK(mask)) {                                                               \
            DHCPS_LOG("dhcps: Illegal subnet mask.\n");                                                   \
            return ERR_ARG;                                                                               \
        }                                                                                                 \
    } while (0)

#define DHCP_CHECK_IP_MATCH_SUBNET_MASK(mask, ip)                           \
    u32_t start_ip = 0;                                                     \
    u32_t end_ip = 0;                                                       \
    do {                                                                    \
        start_ip = ip & mask;                                               \
        end_ip = start_ip | ~mask;                                          \
        if (ip == end_ip || ip == start_ip)                                 \
        {                                                                   \
            DHCPS_LOG("dhcps: ip address and subnet mask do not match.\n"); \
            return ERR_ARG;                                                 \
        }                                                                   \
    } while (0)

#define MAX_STATION_NUM CONFIG_LWIP_DHCPS_MAX_STATION_NUM


typedef struct _list_node {
	void *pnode;
	struct _list_node *pnext;
    bool bound;
    bool declined;
    u8_t id_len;
    u8_t id[];
} list_node;

////////////////////////////////////////////////////////////////////////////////////

static const u32_t magic_cookie  = 0x63538263;

static struct netif   *dhcps_netif = NULL;
static ip4_addr_t  broadcast_dhcps;
static ip4_addr_t server_address;
static ip4_addr_t dns_server = {0};
static ip4_addr_t s_dhcps_mask = {
#ifdef USE_CLASS_B_NET
        .addr = PP_HTONL(LWIP_MAKEU32(255, 240, 0, 0))
#else
        .addr = PP_HTONL(LWIP_MAKEU32(255, 255, 255, 0))
#endif
    };

static list_node *plist = NULL;
static unsigned lease_count;

static dhcps_lease_t dhcps_poll;
static dhcps_time_t dhcps_lease_time = DHCPS_LEASE_TIME_DEF;  //minute
static dhcps_offer_t dhcps_offer = 0xFF;
static dhcps_offer_t dhcps_dns = 0x00;
static dhcps_cb_t dhcps_cb;

/******************************************************************************
 * FunctionName : dhcps_option_info
 * Description  : get the DHCP message option info
 * Parameters   : op_id -- DHCP message option id
 *                opt_len -- DHCP message option length
 * Returns      : DHCP message option addr
*******************************************************************************/
void *dhcps_option_info(u8_t op_id, u32_t opt_len)
{
    void *option_arg = NULL;

    switch (op_id) {
        case IP_ADDRESS_LEASE_TIME:
            if (opt_len == sizeof(dhcps_time_t)) {
                option_arg = &dhcps_lease_time;
            }

            break;

        case REQUESTED_IP_ADDRESS:
            if (opt_len == sizeof(dhcps_lease_t)) {
                option_arg = &dhcps_poll;
            }

            break;

        case ROUTER_SOLICITATION_ADDRESS:
            if (opt_len == sizeof(dhcps_offer_t)) {
                option_arg = &dhcps_offer;
            }

            break;

        case DOMAIN_NAME_SERVER:
            if (opt_len == sizeof(dhcps_offer_t)) {
                option_arg = &dhcps_dns;
            }

            break;
        case SUBNET_MASK:
            if (opt_len == sizeof(s_dhcps_mask)) {
                option_arg = &s_dhcps_mask;
            }

            break;
        default:
            break;
    }

    return option_arg;
}

/******************************************************************************
 * FunctionName : dhcps_set_option_info
 * Description  : set the DHCP message option info
 * Parameters   : op_id -- DHCP message option id
 *                opt_info -- DHCP message option info
 *                opt_len -- DHCP message option length
 * Returns      : none
*******************************************************************************/
void dhcps_set_option_info(u8_t op_id, void *opt_info, u32_t opt_len)
{
    if (opt_info == NULL) {
        return;
    }
    switch (op_id) {
        case IP_ADDRESS_LEASE_TIME:
            if (opt_len == sizeof(dhcps_time_t)) {
                dhcps_lease_time = *(dhcps_time_t *)opt_info;
            }

            break;

        case REQUESTED_IP_ADDRESS:
            if (opt_len == sizeof(dhcps_lease_t)) {
                dhcps_poll = *(dhcps_lease_t *)opt_info;
            }

            break;

        case ROUTER_SOLICITATION_ADDRESS:
            if (opt_len == sizeof(dhcps_offer_t)) {
                dhcps_offer = *(dhcps_offer_t *)opt_info;
            }

            break;

        case DOMAIN_NAME_SERVER:
            if (opt_len == sizeof(dhcps_offer_t)) {
                dhcps_dns = *(dhcps_offer_t *)opt_info;
            }
            break;

        case SUBNET_MASK:
            if (opt_len == sizeof(s_dhcps_mask)) {
                s_dhcps_mask = *(ip4_addr_t *)opt_info;
            }


        default:
            break;
    }
    return;
}

/******************************************************************************
 * FunctionName : node_insert_to_list
 * Description  : insert the node to the list
 * Parameters   : phead -- the head node of the list
 *                pinsert -- the insert node of the list
 * Returns      : none
*******************************************************************************/
static void node_insert_to_list(list_node **phead, list_node *pinsert)
{
    list_node *plist = NULL;
    struct dhcps_pool *pdhcps_pool = NULL;
    struct dhcps_pool *pdhcps_node = NULL;

    if (*phead == NULL) {
        *phead = pinsert;
    } else {
        plist = *phead;
        pdhcps_node = pinsert->pnode;
        pdhcps_pool = plist->pnode;

        if (pdhcps_node->ip.addr < pdhcps_pool->ip.addr) {
            pinsert->pnext = plist;
            *phead = pinsert;
        } else {
            while (plist->pnext != NULL) {
                pdhcps_pool = plist->pnext->pnode;

                if (pdhcps_node->ip.addr < pdhcps_pool->ip.addr) {
                    pinsert->pnext = plist->pnext;
                    plist->pnext = pinsert;
                    break;
                }

                plist = plist->pnext;
            }

            if (plist->pnext == NULL) {
                plist->pnext = pinsert;
            }
        }
    }

//	pinsert->pnext = NULL;
}

/******************************************************************************
 * FunctionName : node_delete_from_list
 * Description  : remove the node from list
 * Parameters   : phead -- the head node of the list
 *                pdelete -- the remove node of the list
 * Returns      : none
*******************************************************************************/
void node_remove_from_list(list_node **phead, list_node *pdelete)
{
    list_node *plist = NULL;

    plist = *phead;

    if (plist == NULL) {
        *phead = NULL;
    } else {
        if (plist == pdelete) {
            // Note: Ignoring the "use after free" warnings, as it could only happen
            // if the linked list contains loops
            *phead = plist->pnext; // NOLINT(clang-analyzer-unix.Malloc)
            pdelete->pnext = NULL;
        } else {
            while (plist != NULL) {
                if (plist->pnext == pdelete) { // NOLINT(clang-analyzer-unix.Malloc)
                    plist->pnext = pdelete->pnext;
                    pdelete->pnext = NULL;
                }

                plist = plist->pnext;
            }
        }
    }
}

/******************************************************************************
 * FunctionName : add_msg_type
 * Description  : add TYPE option of DHCP message
 * Parameters   : optptr -- the addr of DHCP message option
 * Returns      : the addr of DHCP message option
*******************************************************************************/
static u8_t *add_msg_type(u8_t *optptr, u8_t type)
{
    *optptr++ = DHCP_OPTION_MSG_TYPE;
    *optptr++ = 1;
    *optptr++ = type;
    return optptr;
}

/******************************************************************************
 * FunctionName : add_offer_options
 * Description  : add OFFER option of DHCP message
 * Parameters   : optptr -- the addr of DHCP message option
 * Returns      : the addr of DHCP message option
*******************************************************************************/
static u8_t *add_offer_options(u8_t *optptr)
{
    ip4_addr_t ipadd;

    ipadd.addr = *((u32_t *) &server_address);

    *optptr++ = DHCP_OPTION_SUBNET_MASK;
    *optptr++ = 4;
    *optptr++ = ip4_addr1(&s_dhcps_mask);
    *optptr++ = ip4_addr2(&s_dhcps_mask);
    *optptr++ = ip4_addr3(&s_dhcps_mask);
    *optptr++ = ip4_addr4(&s_dhcps_mask);

    *optptr++ = DHCP_OPTION_LEASE_TIME;
    *optptr++ = 4;
    *optptr++ = ((dhcps_lease_time * DHCPS_LEASE_UNIT) >> 24) & 0xFF;
    *optptr++ = ((dhcps_lease_time * DHCPS_LEASE_UNIT) >> 16) & 0xFF;
    *optptr++ = ((dhcps_lease_time * DHCPS_LEASE_UNIT) >> 8) & 0xFF;
    *optptr++ = ((dhcps_lease_time * DHCPS_LEASE_UNIT) >> 0) & 0xFF;

    *optptr++ = DHCP_OPTION_SERVER_ID;
    *optptr++ = 4;
    *optptr++ = ip4_addr1(&ipadd);
    *optptr++ = ip4_addr2(&ipadd);
    *optptr++ = ip4_addr3(&ipadd);
    *optptr++ = ip4_addr4(&ipadd);

    // This USB-only server never advertises a gateway or resolver. Leave
    // the host's existing route and DNS alone, independent of the AP server.
    ip4_addr_t broadcast_addr = { .addr = (ipadd.addr & s_dhcps_mask.addr) | ~s_dhcps_mask.addr };
    *optptr++ = DHCP_OPTION_BROADCAST_ADDRESS;
    *optptr++ = 4;
    *optptr++ = ip4_addr1(&broadcast_addr);
    *optptr++ = ip4_addr2(&broadcast_addr);
    *optptr++ = ip4_addr3(&broadcast_addr);
    *optptr++ = ip4_addr4(&broadcast_addr);

    *optptr++ = DHCP_OPTION_INTERFACE_MTU;
    *optptr++ = 2;
    *optptr++ = 0x05;
    *optptr++ = 0xdc;

    *optptr++ = DHCP_OPTION_PERFORM_ROUTER_DISCOVERY;
    *optptr++ = 1;
    *optptr++ = 0x00;

    *optptr++ = 43;
    *optptr++ = 6;

    *optptr++ = 0x01;
    *optptr++ = 4;
    *optptr++ = 0x00;
    *optptr++ = 0x00;
    *optptr++ = 0x00;
    *optptr++ = 0x02;

    return optptr;
}

/******************************************************************************
 * FunctionName : add_end
 * Description  : add end option of DHCP message
 * Parameters   : optptr -- the addr of DHCP message option
 * Returns      : the addr of DHCP message option
*******************************************************************************/
static u8_t *add_end(u8_t *optptr)
{
    *optptr++ = DHCP_OPTION_END;
    return optptr;
}

struct pbuf *dhcps_pbuf_alloc(u16_t len)
{
    return pbuf_alloc(PBUF_TRANSPORT, len, PBUF_RAM);
}

// USB has no DHCP relay. Keep requests bounded to a single IPv4 MTU and
// flatten the entire lwIP chain before using any of its fields.
#define DHCP_MAX_REQUEST 1472
#define DHCP_OPTION_OVERLOAD 52
#define DHCP_OPTION_CLIENT_ID 61
#define DHCP_OFFER_SECONDS 60

struct usb_dhcp_request {
    u8_t type, overload, id_len;
    const u8_t *id;
    const u8_t *requested, *server;
};

// PAD and END are single-byte options. For every other option validate the
// complete TLV before looking at either the value or the next option.
static bool read_options(struct usb_dhcp_request *request, const u8_t *bytes,
                         size_t length, bool primary)
{
    while (length) {
        u8_t option = *bytes++;
        --length;
        if (option == 0) continue;
        if (option == DHCP_OPTION_END) return true;
        if (!length) return false;

        u8_t size = *bytes++;
        --length;
        if (size > length) return false;

        switch (option) {
            case DHCP_OPTION_MSG_TYPE:
                if (size != 1 || request->type || !bytes[0]) return false;
                request->type = bytes[0];
                break;
            case DHCP_OPTION_REQ_IPADDR:
                if (size != 4 || request->requested) return false;
                request->requested = bytes;
                break;
            case DHCP_OPTION_SERVER_ID:
                if (size != 4 || request->server) return false;
                request->server = bytes;
                break;
            case DHCP_OPTION_CLIENT_ID:
                if (size < 2 || request->id) return false;
                request->id = bytes;
                request->id_len = size;
                break;
            case DHCP_OPTION_OVERLOAD:
                if (!primary || size != 1 || request->overload || bytes[0] < 1 || bytes[0] > 3) {
                    return false;
                }
                request->overload = bytes[0];
                break;
        }
        bytes += size;
        length -= size;
    }
    return false;
}

static bool read_request(struct usb_dhcp_request *request, const struct dhcps_msg *message, size_t length)
{
    const size_t options_offset = offsetof(struct dhcps_msg, options);
    if (length <= options_offset + sizeof(magic_cookie) || message->op != DHCP_REQUEST ||
        message->htype != DHCP_HTYPE_ETHERNET || message->hlen != DHCP_HLEN_ETHERNET ||
        memcmp(message->giaddr, "\0\0\0\0", 4) != 0 ||
        memcmp(message->options, &magic_cookie, sizeof(magic_cookie)) != 0) {
        return false;
    }
    // The receive allocation may contain options beyond the SDK struct's
    // fixed options array. Address the complete wire buffer as bytes.
    const size_t first_option = options_offset + sizeof(magic_cookie);
    return read_options(request, (const u8_t *)message + first_option, length - first_option, true) &&
           (!(request->overload & 1) || read_options(request, message->file, sizeof(message->file), false)) &&
           (!(request->overload & 2) || read_options(request, message->sname, sizeof(message->sname), false)) &&
           request->type != 0;
}

static u32_t wire_address(const u8_t *bytes)
{
    u32_t address = 0;
    if (bytes) memcpy(&address, bytes, sizeof(address));
    return address;
}

static bool pool_address(u32_t address)
{
    return ntohl(address) >= ntohl(dhcps_poll.start_ip.addr) &&
           ntohl(address) <= ntohl(dhcps_poll.end_ip.addr);
}

static list_node *find_client(const struct dhcps_msg *message, const struct usb_dhcp_request *request)
{
    for (list_node *node = plist; node; node = node->pnext) {
        const struct dhcps_pool *lease = node->pnode;
        if (node->declined || node->id_len != request->id_len) continue;
        if (request->id ? memcmp(node->id, request->id, request->id_len) == 0
                        : memcmp(lease->mac, message->chaddr, sizeof(lease->mac)) == 0) {
            return node;
        }
    }
    return NULL;
}

static bool address_in_use(u32_t address)
{
    for (list_node *node = plist; node; node = node->pnext) {
        const struct dhcps_pool *lease = node->pnode;
        if (lease->ip.addr == address) return true;
    }
    return false;
}

static void free_lease(list_node *node)
{
    node_remove_from_list(&plist, node);
    --lease_count;
    mem_free(node->pnode);
    mem_free(node);
}

static list_node *reserve_lease(const struct dhcps_msg *message, const struct usb_dhcp_request *request,
                                u32_t address)
{
    // Exhaustion cannot revoke a lease from a client already using it.
    if (lease_count >= MAX_STATION_NUM) return NULL;
    if (!pool_address(address) || address_in_use(address)) {
        u32_t candidate = ntohl(dhcps_poll.start_ip.addr);
        u32_t end = ntohl(dhcps_poll.end_ip.addr);
        while (candidate <= end && address_in_use(htonl(candidate))) ++candidate;
        if (candidate > end) return NULL;
        address = htonl(candidate);
    }

    struct dhcps_pool *lease = mem_malloc(sizeof(*lease));
    if (!lease) return NULL;
    list_node *node = mem_malloc(sizeof(*node) + request->id_len);
    if (!node) {
        mem_free(lease);
        return NULL;
    }
    *node = (list_node) { .pnode = lease, .id_len = request->id_len };
    if (request->id_len) memcpy(node->id, request->id, request->id_len);
    lease->ip.addr = address;
    memcpy(lease->mac, message->chaddr, sizeof(lease->mac));
    lease->lease_timer = DHCP_OFFER_SECONDS / DHCPS_COARSE_TIMER_SECS;
    node_insert_to_list(&plist, node);
    ++lease_count;
    return node;
}

// Returns the message type to send, or zero for requests that should be ignored.
static u8_t select_reply(const struct dhcps_msg *message, const struct usb_dhcp_request *request,
                         list_node **selected)
{
    const u32_t ciaddr = wire_address(message->ciaddr);
    const u32_t requested = wire_address(request->requested);
    if (request->server && wire_address(request->server) != server_address.addr) return 0;

    list_node *node = find_client(message, request);
    struct dhcps_pool *lease = node ? node->pnode : NULL;
    switch (request->type) {
        case DHCPDISCOVER:
            if (ciaddr || request->server) return 0;
            if (!node) node = reserve_lease(message, request, requested);
            if (!node) return 0;
            if (!node->bound) {
                ((struct dhcps_pool *)node->pnode)->lease_timer = DHCP_OFFER_SECONDS / DHCPS_COARSE_TIMER_SECS;
            }
            *selected = node;
            return DHCPOFFER;

        case DHCPREQUEST:
            if (ciaddr && (request->server || request->requested)) return 0;
            if (!ciaddr && !requested) return 0;
            if (request->server) {
                // SELECTING, addressed to this DHCP server.
                if (!lease || lease->ip.addr != requested) return DHCPNAK;
            } else {
                // INIT-REBOOT, RENEWING or REBINDING. This is the only DHCP
                // server on the USB link, so answer as authoritative: leases
                // live in RAM, and staying silent after a gate reboot leaves
                // the host waiting out its retry timer before it rediscovers.
                const u32_t held = ciaddr ? ciaddr : requested;
                if (!node && pool_address(held) && !address_in_use(held)) {
                    node = reserve_lease(message, request, held);
                    if (!node) return 0;
                    lease = node->pnode;
                }
                if (!lease || lease->ip.addr != held) return DHCPNAK;
            }
            *selected = node;
            return DHCPACK;

        case DHCPRELEASE:
            if (ciaddr && request->server && !request->requested &&
                node && node->bound && lease->ip.addr == ciaddr) {
                free_lease(node);
            }
            return 0;

        case DHCPDECLINE:
            if (!ciaddr && request->server && requested && lease && lease->ip.addr == requested) {
                // Leave time for a conflicting address to clear before re-offering it.
                node->declined = true;
                lease->lease_timer = DHCP_OFFER_SECONDS / DHCPS_COARSE_TIMER_SECS;
            }
            return 0;

        default:
            return 0;
    }
}

static void send_reply(struct udp_pcb *pcb, const struct dhcps_msg *incoming,
                       const struct usb_dhcp_request *request, u8_t type, list_node *node)
{
    // PBUF_RAM stores the reply in one contiguous buffer. The largest option
    // 61 plus the fixed options (with router and DNS disabled) fits in 312 bytes.
    struct pbuf *reply = dhcps_pbuf_alloc(sizeof(struct dhcps_msg));
    if (!reply) {
        usb_dhcp_count_tx(type, ERR_MEM, NULL);
        return;
    }
    struct dhcps_msg *message = reply->payload;
    memset(message, 0, sizeof(*message));
    message->op = DHCP_REPLY;
    message->htype = incoming->htype;
    message->hlen = incoming->hlen;
    message->flags = incoming->flags;
    memcpy(message->xid, incoming->xid, sizeof(message->xid));
    memcpy(message->chaddr, incoming->chaddr, sizeof(message->chaddr));
    memcpy(message->options, &magic_cookie, sizeof(magic_cookie));

    struct dhcps_pool *lease = node ? node->pnode : NULL;
    if (lease) memcpy(message->yiaddr, &lease->ip.addr, sizeof(message->yiaddr));
    ip_addr_t destination = IPADDR4_INIT(0);
    u32_t ciaddr = wire_address(incoming->ciaddr);
    if (type == DHCPACK && ciaddr) {
        ip_2_ip4(&destination)->addr = ciaddr;
        memcpy(message->ciaddr, incoming->ciaddr, sizeof(message->ciaddr));
    } else {
        // No pre-ARP unicast path: use limited broadcast for initial replies.
        ip4_addr_set(ip_2_ip4(&destination), &broadcast_dhcps);
    }

    u8_t *end = add_msg_type(message->options + sizeof(magic_cookie), type);
    if (type == DHCPNAK) {
        *end++ = DHCP_OPTION_SERVER_ID;
        *end++ = 4;
        memcpy(end, &server_address.addr, 4);
        end += 4;
    } else {
        end = add_offer_options(end);
    }
    if (request->id) {
        *end++ = DHCP_OPTION_CLIENT_ID;
        *end++ = request->id_len;
        memcpy(end, request->id, request->id_len);
        end += request->id_len;
    }
    add_end(end);

    // Send from USB even for limited broadcast. Leave the AP's server and
    // the system default interface out of both ingress and egress.
    const err_t result = udp_sendto_if(pcb, reply, &destination, DHCPS_CLIENT_PORT, dhcps_netif);
    usb_dhcp_count_tx(type, result, message);
    if (result == ERR_OK && type == DHCPACK) {
        node->bound = true;
        lease->lease_timer = (dhcps_lease_time * DHCPS_LEASE_UNIT) / DHCPS_COARSE_TIMER_SECS;
        memcpy(lease->mac, incoming->chaddr, sizeof(lease->mac));
        if (dhcps_cb) dhcps_cb(message->yiaddr);
    }
    pbuf_free(reply);
}

static void handle_dhcp(void *arg, struct udp_pcb *pcb, struct pbuf *packet,
                        const ip_addr_t *addr, u16_t port)
{
    (void)arg;
    (void)addr;
    if (!packet) return;

    u16_t length = packet->tot_len;
    struct dhcps_msg *message = NULL;
    if (port == DHCPS_CLIENT_PORT && length > offsetof(struct dhcps_msg, options) + sizeof(magic_cookie) &&
        length <= DHCP_MAX_REQUEST) {
        message = mem_malloc(length < sizeof(*message) ? sizeof(*message) : length);
    }
    struct usb_dhcp_request request = {0};
    if (!message || pbuf_copy_partial(packet, message, length, 0) != length ||
        !read_request(&request, message, length)) {
        usb_dhcp_count_invalid();
    } else {
        usb_dhcp_count_rx(request.type);
        list_node *selected = NULL;
        u8_t type = select_reply(message, &request, &selected);
        if (type) send_reply(pcb, message, &request, type, selected);
    }
    if (message) mem_free(message);
    pbuf_free(packet);
}

/******************************************************************************
 * FunctionName : dhcps_poll_set
 * Description  : set ip poll from start to end for station
 * Parameters   : ip -- The current ip addr
 * Returns      : none
*******************************************************************************/
static void dhcps_poll_set(u32_t ip)
{
    u32_t server_ip = 0;
    u32_t start_ip = 0;
    u32_t end_ip = 0;
    u32_t range_start_ip = 0;
    u32_t range_end_ip = 0;

    if (dhcps_poll.enable == true) {
        server_ip = htonl(ip);
        start_ip = htonl(dhcps_poll.start_ip.addr);
        end_ip = htonl(dhcps_poll.end_ip.addr);

        /*config ip information can't contain local ip*/
        if ((server_ip >= start_ip) && (server_ip <= end_ip)) {
            dhcps_poll.enable = false;
        } else {
            /*config ip information must be in the same segment as the local ip*/
            if (!ip4_addr_netcmp(&dhcps_poll.start_ip, &server_address, &s_dhcps_mask)
                || !ip4_addr_netcmp(&dhcps_poll.end_ip, &server_address, &s_dhcps_mask)
                || (end_ip - start_ip + 1 > DHCPS_MAX_LEASE)) {
                dhcps_poll.enable = false;
            }
        }
    }

    if (dhcps_poll.enable == false) {
        server_ip = htonl(ip);
        range_start_ip = server_ip & htonl(s_dhcps_mask.addr);
        range_end_ip = range_start_ip | ~htonl(s_dhcps_mask.addr);

        if (server_ip - range_start_ip > range_end_ip - server_ip) {
            range_start_ip = range_start_ip + 1;
            range_end_ip = server_ip - 1;
        } else {
            range_start_ip = server_ip + 1;
            range_end_ip = range_end_ip - 1;
        }
        if (range_end_ip - range_start_ip + 1 > DHCPS_MAX_LEASE) {
            range_end_ip = range_start_ip + DHCPS_MAX_LEASE - 1;
        }
        bzero(&dhcps_poll, sizeof(dhcps_poll));
        dhcps_poll.start_ip.addr = range_start_ip;
        dhcps_poll.end_ip.addr = range_end_ip;
        dhcps_poll.start_ip.addr = htonl(dhcps_poll.start_ip.addr);
        dhcps_poll.end_ip.addr = htonl(dhcps_poll.end_ip.addr);
        dhcps_poll.enable = true;
    }

}


/******************************************************************************
 * FunctionName : dhcps_set_new_lease_cb
 * Description  : set callback for dhcp server when it assign an IP
 *                to the connected dhcp client
 * Parameters   : cb -- callback for dhcp server
 * Returns      : none
*******************************************************************************/
void dhcps_set_new_lease_cb(dhcps_cb_t cb)
{
    dhcps_cb = cb;
}

/******************************************************************************
 * FunctionName : dhcps_start
 * Description  : start dhcp server function
 * Parameters   : netif -- The current netif addr
 *              : info  -- The current ip info
 * Returns      : none
*******************************************************************************/
err_t dhcps_start(struct netif *netif, ip4_addr_t ip)
{
    if (netif == NULL) {
        return ERR_ARG;
    }
    dhcps_netif = netif;

    if (dhcps_netif->dhcps_pcb != NULL) {
        udp_remove(dhcps_netif->dhcps_pcb);
    }

    dhcps_netif->dhcps_pcb = udp_new();
    struct udp_pcb *pcb_dhcps = dhcps_netif->dhcps_pcb;

    if (pcb_dhcps == NULL || ip4_addr_isany_val(ip)) {
        DHCPS_LOG("dhcps_start(): could not obtain pcb\n");
        return ERR_ARG;
    }

    dhcps_netif->dhcps_pcb = pcb_dhcps;

    IP4_ADDR(&broadcast_dhcps, 255, 255, 255, 255);

    server_address.addr = ip.addr;
    DHCP_CHECK_SUBNET_MASK_IP(htonl(s_dhcps_mask.addr));
    DHCP_CHECK_IP_MATCH_SUBNET_MASK(htonl(s_dhcps_mask.addr), htonl(ip.addr));
    dhcps_poll_set(server_address.addr);


    // Local change: report bind failure to the USB startup wrapper.
    err_t bind_result = udp_bind(pcb_dhcps, &netif->ip_addr, DHCPS_SERVER_PORT);
    if (bind_result != ERR_OK) {
        return bind_result;
    }
    udp_bind_netif(pcb_dhcps, netif);
    udp_recv(pcb_dhcps, handle_dhcp, NULL);
#if DHCPS_DEBUG
    DHCPS_LOG("dhcps:dhcps_start->udp_recv function Set a receive callback handle_dhcp for UDP_PCB pcb_dhcps\n");
#endif
    return ERR_OK;
}

/******************************************************************************
 * FunctionName : dhcps_stop
 * Description  : stop dhcp server function
 * Parameters   : netif -- The current netif addr
 * Returns      : none
*******************************************************************************/
void dhcps_stop(struct netif *netif)
{
    struct netif *apnetif = netif;

    if (apnetif == NULL) {
        printf("dhcps_stop: apnetif == NULL\n");
        return;
    }

    if (apnetif->dhcps_pcb != NULL) {
        udp_disconnect(apnetif->dhcps_pcb);
        udp_remove(apnetif->dhcps_pcb);
        apnetif->dhcps_pcb = NULL;
    }

    while (plist) free_lease(plist);
}

/******************************************************************************
 * FunctionName : dhcps_coarse_tmr
 * Description  : the lease time count
 * Parameters   : none
 * Returns      : none
*******************************************************************************/
void dhcps_coarse_tmr(void)
{
    for (list_node *node = plist; node;) {
        list_node *next = node->pnext;
        struct dhcps_pool *lease = node->pnode;
        if (--lease->lease_timer == 0) free_lease(node);
        node = next;
    }
}

/******************************************************************************
 * FunctionName : dhcp_search_ip_on_mac
 * Description  : Search ip address based on mac address
 * Parameters   : mac -- The MAC addr
 *				  ip  -- The IP info
 * Returns      : true or false
*******************************************************************************/
bool dhcp_search_ip_on_mac(u8_t *mac, ip4_addr_t *ip)
{
    struct dhcps_pool *pdhcps_pool = NULL;
    list_node *pback_node = NULL;
    bool ret = false;

    for (pback_node = plist; pback_node != NULL; pback_node = pback_node->pnext) {
        pdhcps_pool = pback_node->pnode;

        if (memcmp(pdhcps_pool->mac, mac, sizeof(pdhcps_pool->mac)) == 0) {
            memcpy(&ip->addr, &pdhcps_pool->ip.addr, sizeof(pdhcps_pool->ip.addr));
            ret = true;
            break;
        }
    }

    return ret;
}

/******************************************************************************
 * FunctionName : dhcps_dns_setserver
 * Description  : set DNS server address for dhcpserver
 * Parameters   : dnsserver -- The DNS server address
 * Returns      : none
*******************************************************************************/
void
dhcps_dns_setserver(const ip_addr_t *dnsserver)
{
    if (dnsserver != NULL) {
        dns_server = *(ip_2_ip4(dnsserver));
    } else {
        dns_server = *(ip_2_ip4(IP_ADDR_ANY));
    }
}

/******************************************************************************
 * FunctionName : dhcps_dns_getserver
 * Description  : get DNS server address for dhcpserver
 * Parameters   : none
 * Returns      : ip4_addr_t
*******************************************************************************/
ip4_addr_t
dhcps_dns_getserver(void)
{
    return dns_server;
}
#endif // ESP_DHCP
