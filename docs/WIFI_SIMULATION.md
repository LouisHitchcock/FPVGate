# Wi-Fi simulation results

Compared v1.9.1 b88c114b with local changes. Reproduce from the worktree in PowerShell.

```powershell
g++ -std=c++11 -O2 -Wall -Wextra tests/native/wifi_simulation.cpp -o "$env:TEMP/wifi-sim.exe"
& "$env:TEMP/wifi-sim.exe"
```

The harness calls the firmware Survey and Recovery classes. Browser, queue and old timer behaviour are models based on the source. No RF, hardware, TCP retries, DHCP, driver auto-reconnect, sampling or lap timing is simulated. Durations are relative to detection. STA and browser outages are independent scenarios. Negative STA results denote hotspot selection at the absolute time. SSE -1 denotes exhausted retries.

## Hotspot channels

Seed 191, 10,000 layouts of 12 APs, uniform channels 1 through 11, signal -90 through -40 dBm, independent activity 1 through 100%. Compare channel 6 with automatic selection. The independent interference estimate sums linear received power weighted by activity and squared channel overlap, including missed APs. Its units are relative. Real sites can have correlated activity, hidden transmitters and different spectral overlap.

| Survey miss probability | Better | Equal | Worse | Mean estimate fixed / automatic |
|---|---:|---:|---:|---:|
| 0% | 7989 | 655 | 1356 | 0.15953 / 0.03778 |
| 30% | 7533 | 781 | 1686 | 0.15953 / 0.05180 |
| 70% | 6572 | 1141 | 2287 | 0.15953 / 0.07913 |

No selection gain applies to Compatibility, a manually fixed channel or the ELRS channel 1 hotspot. Automatic adds a startup survey.

## C5 debug stream

One client, steady weak signal after adaptation, 118 arrival phases, 120 seconds per run, one critical event every two seconds, 7,080 critical messages per condition. A FIFO processes equal-cost messages. Debug frames wait when more than four messages are pending. Completion includes queue wait and message service. The model has no packet drops, so it cannot establish delivery reliability.

| Service time | Frames per run old / adaptive | p95 completion old / adaptive |
|---|---:|---:|
| 10 ms | 3000 / 1000 | 18 / 13 ms |
| 50 ms | 2344 / 1000 | 298 / 93 ms |
| 80 ms | 1444 / 1000 | 476 / 153 ms |
| 150 ms | 744 / 744 | 893 / 893 ms |

Without debug telemetry this source of contention is absent. At saturation both modes hit the existing queue guard.

## Recovery

For established STA, 1,200 outage lengths spaced by 100 ms up to 120 s, 10 ms polling, immediate success on first explicit attempt after availability, no race or authentication failure. Compared with the old WL_DISCONNECTED 30 s timer, 840 rejoined earlier, 260 later and 100 fell back. Old WL_CONNECTION_LOST instead requested a hotspot after just over 500 ms. Results cannot predict field probabilities. The new explicit retries fall at 2, 6, 14, 30, 46, 62, 78, 94 and 110 s. Initial joins retry at 8, 24 and 40 s before fallback at 45 s.

Active racing suppresses host retries as well as channel changes. An outage lasting 5 s with 60 s remaining in a race waits until 60 s to retry in this model. If the 120 s deadline expires during the race, the host can switch to hotspot directly after stop. Browser retries cannot restore an unavailable STA link.

Browser model assumes immediate failure callbacks and no background throttling. A 17 s outage recovers at 18 s old versus 30 s new. A 45 s outage exhausts the old schedule and recovers at 60 s new. The old EventSource could also retry internally. C5 snapshot reconciliation and real browser behaviour require bench testing.
