# Wi-Fi Performance

## Wi-Fi region

> **It is your responsibility to select the region where the gate is used.** The region sets the Wi-Fi transmit power. FPVGate cannot check where it is being used or what antenna is fitted. If you are unsure, leave it on Worldwide.

Open Settings > Connections > Wi-Fi Region. The region is the only power control. There is no override.

| Region | Transmit power | Board limit applies |
| --- | --- | --- |
| Worldwide (default) | 16 dBm | Yes |
| UK / EU | 18 dBm | Yes |
| US | 20 dBm | Yes |
| AU / NZ | 20 dBm | Yes |

Each board also has a fixed ceiling, set when it is built and based on testing. The gate uses the lower of the region value and the board ceiling. The C5MK AIO ceiling is 20 dBm, from a one-hour sustained 20 dBm bench test ([report](engineering/WIFI_C5MK_20DBM_SUSTAINED.md)). Every other board stays at 11 dBm in every region until it has been tested at higher power. The settings page shows the power each region gives on that board.

New gates and upgrades start on Worldwide, so an upgraded C5MK AIO moves from 11 to 16 dBm. A region change saves straight away and applies without a restart, but not while a race is running. For the first 30 seconds after boot, and for the rest of a boot that followed a brownout or a failed radio start, the gate holds 11 dBm. It raises the power once that hold ends. The values are driver ceilings, not measured radiated power. The region does not change the Wi-Fi driver's country code or channel list.

## Performance profiles

Open Settings > Connections > Wi-Fi Performance. Leave SSID empty for the gate hotspot or supply the router credentials for station mode. Apply WiFi Settings saves and restarts the gate. Normal configuration saves persist the selection for the next start. Stop the race before changing credentials or profiles.

| Profile | Hotspot | Station | Live RSSI display |
| --- | --- | --- | --- |
| Compatibility (upgrade default) | Channel 6 | Minimum modem sleep | Standard |
| Extended Range | Automatic channel | Always awake | Adaptive |
| Custom | Automatic or 1 to 11 | Selectable sleep | Selectable |

Profiles do not set transmit power. The [region](#wi-fi-region) does. Extended Range can use more battery. It cannot guarantee more distance. An awake station reduces sleep delays without changing RF sensitivity. HT20 and b/g/n remain standard. With the ELRS backpack enabled, the hotspot uses channel 1 and the companion STA interface is reserved for ESP-NOW. Joining an infrastructure network does not activate backpack reception.

Automatic runs one asynchronous passive survey before opening the hotspot. A 115 ms dwell can miss beacons. Each observed network contributes a signal weight (1, 4, 12 or 32 at thresholds -80, -65 and -50 dBm) times an overlap factor decreasing from 5 on-channel to zero at five channels separation. Compare 1, 6 and 11. Prefer 6 on a three-way tie or scan failure. Results estimate nearby interference, not utilisation or non-Wi-Fi noise. The survey wait is capped at 2.2 s in normal startup. The driver country limits permitted channels further.

The station scans all channels for a suitable strong AP at association. New connections have 45 s to succeed and previously connected stations have 120 s to recover. Retries begin after 8 s or 2 s respectively, doubling to 16 s. Authentication failure imposes a 15 s minimum. During racing, the host defers new association attempts, scans and role changes. A long outage can therefore require waiting until the race ends for hotspot recovery. Saved credentials survive fallback. Restart to retry them.

Adaptive mode samples the weakest hotspot client or station link every 2.5 s when live RSSI is requested. Below -75 dBm or during STA loss it triples the display interval. Existing queue pressure checks still apply. Internal sampling and RotorHazard traffic are unchanged. Browser retries continue with 2, 4, 8, 16 and then 30 s waits. On open, the C5 interface replaces its lap arrays from /api/c5/race. Legacy single-receiver live events have no equivalent replay guarantee.

## Set the region over HTTP

Use GET /api/wifi first. `regions` lists each region `id`, its `label`, the region value `regionTxPowerDbm` and the power it gives on this board, `txPowerDbm`. Use the gate's own IP, for example the C5MK AIO USB address.

```powershell
$url = "http://192.168.7.1/api/wifi"
Invoke-RestMethod $url | Select-Object region,txPowerDbm,txPowerStatus,boardLimited
Invoke-RestMethod $url -Method Post -ContentType application/json -Body '{"region":"uk-eu"}'
Start-Sleep -Seconds 1
Invoke-RestMethod $url | Select-Object region,txPowerDbm,txPowerStatus,driverTxPowerDbm,driverQdBm
```

Region ids are `worldwide`, `uk-eu`, `us` and `au-nz`. POST accepts exactly one field, `region`. HTTP 202 queues the change. The main loop saves it to normal deferred configuration storage and applies it. Allow the configuration write to complete before disconnecting power. No reboot or channel change is needed. POST /config also accepts `wifiRegion` with the same ids, and GET /config reports it. Refresh open settings pages to see a change made from another client.

HTTP 400 means a missing, extra or unknown field or region. HTTP 409 means a race is running or another region change is still pending.

txPowerStatus values:

- `pending`: a change is queued.
- `applied`: the driver ceiling matches the region on this board.
- `limited`: the gate is holding a lower power after boot, a brownout or a failed radio start, or while a race runs.
- `failed`: the driver rejected the write and the previous ceiling was restored. The gate retries every 10 seconds.
- `off`: the radio is off.

txPowerDbm is the target nominal power. boardLimited is true when the board ceiling is below the region value. driverTxPowerDbm is the nominal driver ceiling and driverQdBm the raw driver value. Neither readback measures radiated power. As with other configuration routes, restrict access to trusted clients.

## Diagnostics

GET /api/wifi keeps the old mode label and adds radioMode (0 off, 1 STA, 2 AP, 3 both). targetQdBm and driverQdBm are requested and read-back ceilings in driver units, not measurements of radiated output. boardLimitQdBm is the build limit. wifiPolicy is the saved setting, which may be pending restart. country, channel, secondary (0 none, 1 above, 2 below), apMHz, staMHz, apProtocols and staProtocols report driver state. Protocol masks use bits 1/2/4/8 for b/g/n/LR. sleep is 0 for none and 1 for minimum modem sleep.

clientRssi is an unordered array of dBm readings for the current AP snapshot. rssi is for a connected station. Missing or null means unavailable. selection, scannedNetworks and cost1_6_11 describe the latest hotspot choice. retries counts host attempts this boot. disconnectReason is the most recent driver reason, including intentional disconnects. sseWaiting is the main stream mean queued packets. resetReason, brownout, startFailures, failedOperation and driverError help diagnose supply and setup issues. Error fields retain the last failure.

## Engineering assessment and implementation order

Baseline b88c114b on v1.9.1 used an ineffective power write while off, redundant AP-only 11 dBm writes for boot stability, HT20 after AP start, channel 6 or backpack 1, XIAO-only sleep control in the AP path and no STA power reapplication. Several status changes scheduled immediate hotspot fallback even after association. The separate timeout path retried established links indefinitely and restarted services on retries. The status handler used zero for missing RSSI. DeviceFinder already used the station list for discovery. Existing SSE backlog checks, C5 snapshot replacement and the separate RotorHazard stream provided the integration points.

1. Centralise driver setup and readbacks in lib/WEBSERVER/gate_wifi.h and expose diagnostics through webserver.cpp. Preserve the driver country policy and avoid user-controlled country overrides. The region table lives in lib/CONFIG/wifi_policy.h and is mirrored by WIFI_REGIONS in data/script.js. The region is stored in the zeroed `_reservedC5` byte with marker 0x5 in the high nibble, so older configurations read as Worldwide. Keep ELRS MAC and LR setup in elrs_backpack.cpp.
2. Isolate policy, scoring and retry decisions in lib/CONFIG/wifi_policy.h. Config reuses two zero-initialised reserved bytes with marker 0xA in the high nibble. No struct offsets or EEPROM version change. Invalid settings resolve to Compatibility. Bits 0-1 select the profile, 2-5 channel, 6 awake, 7-10 legacy power index and 11 adaptive. The power index is ignored now. New words store index 2 (11 dBm), so a gate downgraded to older firmware keeps its old default. Presets use only the profile bits. Old firmware may clear the selection.
3. Integrate role transitions, backoff and race guards before enabling the opt-in survey and adaptive display. Retain driver inactivity defaults (STA normally six seconds on IDF 4.4.7). Extending beacon loss detection could delay recovery. Measure before exposing a control. A b/g or b-only experiment would remove rate choices, increase airtime and potentially exclude clients. Keep those experiments on a bench. Avoid extra latency probes and per-packet diagnostic calls on the timing loop.
4. Integrate data/index.html, settings-ui.js, script.js and locales/en.json. Test with corresponding LittleFS assets. See [hardware validation](WIFI_VALIDATION.md) and [future transport](ESP_NOW_LR.md).

The pinned espressif32 6.9.0 targets use Arduino 2.0.17 and IDF 4.4.7 here. The LCD platform follows a floating pioarduino stable URL. Local packages identified Arduino 3.3.5 and IDF 5.5.1. Recheck installed versions on every LCD build. See [Espressif Wi-Fi driver](https://docs.espressif.com/projects/esp-idf/en/v4.4.7/esp32s3/api-reference/network/esp_wifi.html) and [S3 data sheet](https://documentation.espressif.com/esp32_s3_datasheet_en.pdf).
