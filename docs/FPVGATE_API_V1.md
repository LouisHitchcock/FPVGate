# FPVGate timing API v1

Use `GET /api/v1/info` to discover the receiver, slot count, thresholds, frequencies and race state. Slots are zero-based. `gateId` identifies the hardware. `bootId` identifies the current boot. All event timestamps ending in `Us`, and `us` itself, use the gate's monotonic microsecond clock.

## Connecting a timing client

Connect to `ws://<gate>/api/v1/ws`. The first JSON text message is a `hello` containing `schemaVersion`, `gateId`, `bootId`, `us`, `latestPassSeq`, `nodesMax`, `rawMax`, `rssiHz` and `maxRssiHz`. Subscribe to the events your client needs.

```json
{"op":"subscribe","rssiHz":50,"events":["rssi","enter","exit","pass","race","slot"]}
```

The default subscription includes all six event types and 30 RSSI frames per second. Choose 1?50 Hz or use 0 to pause RSSI. Omitted subscription fields retain their current value.

Send `{"op":"ping","t":123456}` at least every 10 seconds while using the gate for external timing. The response echoes `t` and includes `type:"pong"`, `us`, `bootId` and `latestPassSeq`. Opening the stream starts a 15-second timing lease. Ping or `GET /api/v1/clock` renews it. For clock estimation, record the local send and receive times for each ping.

HTTP clients can open `GET /api/v1/events` with EventSource and poll `/api/v1/clock` for keepalive. Listen for named SSE events, including `hello`. Parse their JSON data using the same event decoder as WebSocket. The SSE RSSI rate is 30 Hz.

| Event | Fields and meaning |
| --- | --- |
| `rssi` | `us`, `rssi[]`, `raw[]`, `peakAge[]`, `inMask`. Each array index identifies a slot. On C5, raw is the highest admitted 10-bit sample and RSSI is raw divided by four, rounded down. Age is microseconds since the latest sample at that peak. Bit *n* is set during slot *n*'s threshold crossing. |
| `enter` | `bootId`, `slot`, `frequencyMhz`, `us`, `rssi`, `raw`, `threshold` at entry. |
| `exit` | Same fields at exit, plus `peak` and `rawPeak` for the crossing so far. |
| `pass` | `bootId`, `seq`, `slot`, `frequencyMhz`, `us`, `levelUs`, `enterUs`, `exitUs`, `peak`, `rawPeak`. The pass commits after 300 ms below exit. A re-entry during that interval can produce more edges for the same pass. `us` is the midpoint of the full-resolution peak and `levelUs` the midpoint at the 0?255 scale. |
| `race` | `state` (idle, countdown, running or finished), `us`, `elapsedMs`, `groupName`, `activeStep`. |
| `slot` | Slot settings including `slot`, `frequencyMhz`, `enter`, `exit`, `gain` and `persisted`. |

The single-pilot receiver reports one slot with native 8-bit filtered RSSI. Read `radio.rawMax` to select the display scale. RSSI delivery is best effort under backpressure. Each WebSocket subscriber accumulates its own peaks across skipped frames.

## Reconnecting and replay

Store the last accepted `(bootId, seq)`. After reconnecting to the same boot, send `{"op":"replay","since":40}`. The gate sends buffered pass events with sequence numbers greater than 40, then `{"type":"replayEnd","latestSeq":42,"truncated":false}`. Deduplicate live and replayed events by sequence number. A changed boot ID starts a fresh sequence.

The HTTP equivalent, `GET /api/v1/passes?since=40`, returns `bootId`, `latestSeq`, `truncated` and `passes[]`. Both transports retain the latest 64 finalized passes. A true `truncated` indicates a gap before the available records. Only passes are replayable.

## Tuning slots

POST JSON to `/api/v1/slots`. A batch accepts 1?8 distinct slots on C5 or slot 0 on a single-pilot receiver. Validate against `radio.minMhz`, `radio.maxMhz` and the C5 gain range from `/info`. Frequency 0 parks the receiver slot. Thresholds are 0?255 with enter strictly greater than exit.

```json
{"slots":[{"slot":0,"frequencyMhz":5658,"enter":72,"exit":68},{"slot":1,"frequencyMhz":0}],"gain":42}
```

Use `POST /api/v1/slots/0` with a single object such as `{"frequencyMhz":5695,"name":"Viper"}` for a partial update. Supported identity fields are `name`, `phonetic`, `color` (six-digit hex with a leading #), and boolean `racing`. Names are limited to 20 UTF-8 bytes.

Writes default to a RAM overlay. Reboot restores the saved profile. Explicit local profile changes can supersede an overlay. Set `"persist":true` to save the effective settings for the specified slots and any supplied gain. Invalid batches return HTTP 400 before applying any slot. A failed persistent write returns HTTP 503.

## Synthetic passes and results

`POST /api/v1/passes/test` with `{"slot":0,"peak":120}` publishes enter, pass and exit in that order. Peak uses the 0?255 scale. The synthetic pass takes a sequence number and appears in replay. Local laps and saved race results are unaffected.

Saved race results continue to use the existing paginated endpoint. [Race results API](RACE_RESULTS_API.md)
