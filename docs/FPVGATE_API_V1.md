# FPVGate timing API v1

Applies to FPVGate **v1.9.1**. External timing clients (SlapRF, Lapstream,
custom tools) use this API; RotorHazard uses the
[plugin](ROTORHAZARD_INTEGRATION.md) and saved results use the
[race results API](RACE_RESULTS_API.md).

## What's new in v1.9.1

| Change | Details |
| --- | --- |
| **Spectrum scan** | `{"cmd":"scan"}` on the API WebSocket (`/api/v1/ws`), modes `once` / `live` / `stop`, 5180-5917 MHz, up to 160 bins. Implemented on the S3: it works with **stock C5MK 1.3.1** firmware, no custom C5 build. See [Spectrum scan](#spectrum-scan-v191). |
| **Custom gate name** | `gateName` in `/api/v1/info`, the WebSocket `hello` and the UDP discovery reply comes from **Configuration > Connections > Gate identity > Gate Name** (up to 23 characters). |
| **Expanded CORS** | Every response carries `Access-Control-Allow-Origin: *`, `Access-Control-Allow-Methods: GET,POST,PUT,PATCH,DELETE,OPTIONS`, `Access-Control-Allow-Headers: *` and `Access-Control-Allow-Private-Network: true`, so browser-based timing apps on another origin can call the gate. |
| **Webhooks over every transport** | Gate LED webhooks fire when the gate has Wi-Fi station, an access-point client **or** an Ethernet address, not only in Wi-Fi station mode. |
| **Heat time in saved races** | Saved races carry `heatMs` and `graceMs` when the heat had a time limit (from v1.9.1-rc.3). See [Race completion](GATE_RACE_COMPLETION.md#api). |
| **SD card storage endpoints** | Event templates, sponsor logos and custom overlays are stored on the SD card. See [SD card storage endpoints](#sd-card-storage-endpoints). |
| **PSRAM-backed state** | The pass ring, RSSI sample rows and spectrum buffer are allocated in PSRAM on boards that have it, reclaiming about 10.5 KB of internal SRAM. |


Use `GET /api/v1/info` to discover the receiver, slot count, thresholds, frequencies and race state. Slots are zero-based. `gateId` identifies the hardware. `bootId` identifies the current boot. All event timestamps ending in `Us`, and `us` itself, use the gate's monotonic microsecond clock.

## Connecting a timing client

Connect to `ws://<gate>/api/v1/ws`. The first JSON text message is a `hello` containing `schemaVersion`, `gateId`, `bootId`, `us`, `latestPassSeq`, `nodesMax`, `rawMax`, `rssiHz` and `maxRssiHz`. Subscribe to the events your client needs.

```json
{"op":"subscribe","rssiHz":50,"events":["rssi","enter","exit","pass","race","slot"]}
```

The default subscription includes all six event types and 30 RSSI frames per second. Choose 1-50 Hz or use 0 to pause RSSI. Omitted subscription fields retain their current value.

Send `{"op":"ping","t":123456}` at least every 10 seconds while using the gate for external timing. The response echoes `t` and includes `type:"pong"`, `us`, `bootId` and `latestPassSeq`. Opening the stream starts a 15-second timing lease. Ping or `GET /api/v1/clock` renews it. For clock estimation, record the local send and receive times for each ping.

HTTP clients can open `GET /api/v1/events` with EventSource and poll `/api/v1/clock` for keepalive. Listen for named SSE events, including `hello`. Parse their JSON data using the same event decoder as WebSocket. The SSE RSSI rate is 30 Hz.

| Event | Fields and meaning |
| --- | --- |
| `rssi` | `us`, `rssi[]`, `raw[]`, `peakAge[]`, `inMask`. Each array index identifies a slot. On C5, raw is the highest admitted 10-bit sample and RSSI is raw divided by four, rounded down. Age is microseconds since the latest sample at that peak. Bit *n* is set during slot *n*'s threshold crossing. |
| `enter` | `bootId`, `slot`, `frequencyMhz`, `us`, `rssi`, `raw`, `threshold` at entry. |
| `exit` | Same fields at exit, plus `peak` and `rawPeak` for the crossing so far. |
| `pass` | `bootId`, `seq`, `slot`, `frequencyMhz`, `us`, `levelUs`, `enterUs`, `exitUs`, `peak`, `rawPeak`. The pass commits after 300 ms below exit. A re-entry during that interval can produce more edges for the same pass. `us` is the midpoint of the full-resolution peak and `levelUs` the midpoint at the 0-255 scale. |
| `race` | `state` (idle, countdown, running or finished), `us`, `elapsedMs`, `groupName`, `activeStep`. |
| `slot` | Slot settings including `slot`, `frequencyMhz`, `enter`, `exit`, `gain` and `persisted`. |

The single-pilot receiver reports one slot with native 8-bit filtered RSSI. Read `radio.rawMax` to select the display scale. RSSI delivery is best effort under backpressure. Each WebSocket subscriber accumulates its own peaks across skipped frames.

## Reconnecting and replay

Store the last accepted `(bootId, seq)`. After reconnecting to the same boot, send `{"op":"replay","since":40}`. The gate sends buffered pass events with sequence numbers greater than 40, then `{"type":"replayEnd","latestSeq":42,"truncated":false}`. Deduplicate live and replayed events by sequence number. A changed boot ID starts a fresh sequence.

The HTTP equivalent, `GET /api/v1/passes?since=40`, returns `bootId`, `latestSeq`, `truncated` and `passes[]`. Both transports retain the latest 64 finalized passes. A true `truncated` indicates a gap before the available records. Only passes are replayable.

## Tuning slots

POST JSON to `/api/v1/slots`. A batch accepts 1-8 distinct slots on C5 or slot 0 on a single-pilot receiver. Validate against `radio.minMhz`, `radio.maxMhz` and the C5 gain range from `/info`. Frequency 0 parks the receiver slot. Thresholds are 0-255 with enter strictly greater than exit. `gain` (and `radio.gain` in `/api/v1/info`) is an advanced/internal C5 receiver parameter (default `30`, not exposed in the web UI).

```json
{"slots":[{"slot":0,"frequencyMhz":5658,"enter":72,"exit":68},{"slot":1,"frequencyMhz":0}],"gain":42}
```

Use `POST /api/v1/slots/0` with a single object such as `{"frequencyMhz":5695,"name":"Viper"}` for a partial update. Supported identity fields are `name`, `phonetic`, `color` (six-digit hex with a leading #), and boolean `racing`. Names are limited to 20 UTF-8 bytes.

Writes default to a RAM overlay. Reboot restores the saved profile. Explicit local profile changes can supersede an overlay. Set `"persist":true` to save the effective settings for the specified slots and any supplied gain. Invalid batches return HTTP 400 before applying any slot. A failed persistent write returns HTTP 503.

## Synthetic passes and results

`POST /api/v1/passes/test` with `{"slot":0,"peak":120}` publishes enter, pass and exit in that order. Peak uses the 0-255 scale. The synthetic pass takes a sequence number and appears in replay. Local laps and saved race results are unaffected.

Saved race results continue to use the existing paginated endpoint. [Race results API](RACE_RESULTS_API.md)

## Race control, Event Director and RF diagnostics

| Endpoint | Response |
| --- | --- |
| `GET /api/v1/race` | Race state, elapsed time in milliseconds, lap and time limits, heat step, group name and per-slot laps, best lap and last lap in milliseconds. Gate 1 (start to first pass) is not a lap and is left out for every receiver. A finished race's laps stay listed until the next start or clear. |
| `POST /api/v1/race/countdown` | Request the gate countdown cue. Returns HTTP 200 `{"ok":true}`. |
| `POST /api/v1/race/start` | Start the gate race. Returns HTTP 200 `{"ok":true}` on single-pilot receivers, HTTP 202 `{"ok":true,"queued":true,"gateManaged":true}` on C5, or HTTP 409 `{"ok":false,"error":"..."}` if busy/blocked. Watch the race stream for the resulting state. |
| `POST /api/v1/race/stop` | Stop the race using the gate's normal result-saving path. Returns HTTP 200 `{"ok":true}` (or HTTP 202 `{"ok":true,"queued":true,"gateManaged":true}` on C5). |
| `POST /api/v1/race/clear` | Clear the live lap table. A C5 race must be stopped and saved first. Returns HTTP 200 `{"ok":true}`, HTTP 202 `{"ok":true,"queued":true,"gateManaged":true}` on C5, or HTTP 409 `{"ok":false,"error":"..."}`. |
| `GET /api/v1/event` | A JSON envelope with `schemaVersion`, `gateId` and the Event Director document in `event`. HTTP 404 returns `{"error":"no event"}`; HTTP 503 returns `{"error":"..."}`. |
| `GET /api/v1/diagnostics` | C5 link status, scan rate in records per second, UART errors, pass counters, battery voltage, free heap, uptime and active stream counts. |
| `GET /api/v1/traces` | Index of saved races with RSSI traces, keyed by race timestamp. |
| `GET /api/v1/traces/{timestamp}` | Saved Marshal RSSI trace. The response uses the receiver capture format, binary for v2 and JSON for legacy traces. Check Content-Type before decoding. Since v1.9.1-rc.3 the gate streams it with block reads from the SD card, so a 30-second heat loads in under half a second; the bytes are unchanged. |

The trace endpoint exports saved RSSI samples at the recorder's interval and resolution. The live WebSocket remains the source for 10-bit C5 peaks and threshold edges. All HTTP error responses on `/api/v1/*` and `/api/rh/passes` return structured JSON (`{"error":"..."}`).

## SD card storage endpoints

Writes need an SD card (HTTP 503 without one) and are refused while a race
runs (HTTP 409); the sponsor and overlay lists report
`sd: false` instead. Template and logo names are 1 to 40 letters, numbers,
spaces, `-` or `_`, and cannot start or end with a space.
The gate creates each folder on first use, so an SD card prepared for an
earlier version works unchanged.

| Request | Meaning |
| --- | --- |
| `GET /api/event-templates` | `{templates:[name, ...]}` for the saved Event presets in `/event-templates` (HTTP 503 without an SD card). Add `?name=<name>` to download one. |
| `POST /api/event-templates?name=<name>` | Saves a preset; the body is the JSON document, up to 64 KB, 50 presets at most. |
| `DELETE /api/event-templates?name=<name>` | Deletes a preset. |
| `GET /api/sponsors` | `{sd, maxBytes, maxCount, sponsors:[{name, bytes}]}` for the broadcast sponsor logos in `/sponsors`. |
| `GET /api/sponsor-image?name=<name>` | Serves one logo as PNG. |
| `POST /api/sponsors?name=<name>` | Saves a logo; the body is a PNG, up to 512 KB, 12 logos at most. |
| `DELETE /api/sponsors?name=<name>` | Deletes a logo. |
| `GET /api/overlays` | Custom overlays in `/overlays`, served at `/custom/<name>/`. See [Custom overlays](CUSTOM_OVERLAYS.md#api). |

## SlapRF WebSocket extensions

All commands use the same WebSocket and accept `op` or `cmd`. Send
`{"cmd":"ping","clientTs":12345}` to get `clientTs` echoed with `gateUs`,
`bootId` and the latest pass sequence. Existing `t` and `us` fields are
available. The gate disables Nagle's algorithm for WebSocket connections.
Measure clock offsets on the target network before relying on a sync tolerance.

Subscribe using `{"cmd":"subscribe","sampleHz":100,"batchSize":4,"rssiHz":0}`.
The sampled stream supports 50 Hz with two rows or 100 Hz with two to four rows
per frame. It is independent of the peak-bucket stream. Each `rssiBatch`
contains `seq`, `seqStep`, `bootId`, `gateUs`, nominal `dtUs`, measured
`offsetUs[]`, per-row `enabledMask[]` and `samples[][]`. Add each row's offset
to `gateUs` for its gate-clock timestamp. A row is a snapshot of the latest
filtered receiver values. Disabled slots report zero. Use `rawMax` to select
the scale.

Send `{"cmd":"rssi_replay","since":123}` after subscribing to the sampled
stream. The gate retains 256 rows, about 2.6 seconds at 100 Hz. The reply
ends with `rssiReplayEnd`. A batch with `truncated:true` indicates skipped
rows. Resume with the last row's sequence, computed from `seq` and `seqStep`.
Pass replay is independent of RSSI replay.

Send `set_nodes` with a `nodes` array containing one entry per receiver
slot (`nodesMax` entries). Each can specify `slot` (defaults to array index),
`freqMhz` (or `frequencyMhz`), `enabled`, `enter`, `exit`, `name`, `phonetic`,
`color` (`#RRGGBB`) and `racing`: the same slot fields as `POST /api/v1/slots`.
`enabled:false` or frequency zero parks a slot.
Top-level `gain` sets C5 gain. Settings are volatile unless `persist:true`.
The acknowledgement includes `ok` and an HTTP-style `status`. When present,
`id` is echoed on command acknowledgements. Antenna and dBm are unavailable.
Passes include `node`, `freqMhz`, `peakUs` and nullable `floorRaw` aliases
or additions to the existing event. C5 floor is an estimate from filtered
readings outside the crossing.

Hello and info include the stable MAC-derived `uid` and the gate's display
name (`gateName`: the custom **Gate Name** if set, otherwise `FPVGate N`). On the local subnet send UDP payload `FPVGATE_DISCOVER_V1` to port
39491. The gate unicasts a JSON reply with `uid`, `gateId`, `gateName`,
`bootId`, `version`, `board`, `nodesMax`, `rawMax`, `httpPort` and `wsPath`. Use the source address of the reply.

`{"cmd":"health"}` returns C5 connection and firmware status, scan-record
rate, Ethernet link, Wi-Fi station RSSI, battery millivolts, heap and uptime.
`sweepHz` is the rate of the running [spectrum scan](#spectrum-scan-v191),
or null when no scan is active.

`identify` with boolean `on` toggles local LED pulses and short buzzer chirps.
Identify expires after 15 seconds. `race_state` accepts `countdown`, `running`,
`finished` and `idle` to cue supported local hardware. `lap_fx` flashes the
lap LEDs and accepts optional `lapMs` (for audio), `slot` (0 to `nodesMax - 1`)
and `color` (`#RRGGBB`). When `color` is provided it overrides the flash colour;
otherwise if `slot` is provided the pilot's configured slot colour is used
(falling back to white when unset). These commands acknowledge
queue acceptance and leave lap counts and saved results under the race
controller's control. A timing client or WLED bridge can opt in to the `effect` subscription to
receive accepted identify, race and lap cue requests.

## Spectrum scan (v1.9.1)

A band sweep for channel planning and interference checks, driven by the S3
over the existing C5 link. It temporarily retunes the C5's eight slots in
batches across the requested range, then restores the normal pilot slots.
Requires the ESP32-C5 receiver online; refused while a race runs.

Send on `ws://<gate>/api/v1/ws` (`op` or `cmd`, optional `id` echoed back):

```json
{"cmd":"scan","mode":"once","startMhz":5180,"stopMhz":5917,"stepMhz":5,"id":7}
```

| Field | Default | Range / meaning |
| --- | --- | --- |
| `mode` | `once` | `once`: one sweep · `live`: repeat until stopped · `stop`: end the scan |
| `startMhz` | 5180 | Clamped to 5180 minimum |
| `stopMhz` | 5917 | Clamped to 5917 maximum |
| `stepMhz` | 5 | 1-50 MHz |
| bins | - | `(stopMhz - startMhz) / stepMhz + 1`, at most **160** (otherwise HTTP-style status 400) |

Acknowledgement: `{"type":"scan","ok":true,"status":200,"mode":"once","startMhz":5180,"stopMhz":5917,"stepMhz":5,"bins":148}`.
`status` 503 means the C5 is not online (or not an 8-slot receiver); 409 means a
race is running; 400 means an invalid range or mode.

Each completed sweep is sent only to the requesting client:

```json
{"type":"scan","startMhz":5180,"stopMhz":5917,"stepMhz":5,"passMs":1430,"values":[12,14,13,...]}
```

`values[i]` is the C5 RSSI at `startMhz + i * stepMhz`. In `live` mode sweeps
repeat until `{"cmd":"scan","mode":"stop"}`. The scan stops automatically if a
race starts, the client disconnects or the receiver goes away, and `health`
reports `sweepHz` while it runs.
