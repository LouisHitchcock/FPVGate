# Future FPVGate node transport

Keep IP for browsers, race control, integrations and firmware updates. Prototype an opt-in node link for split gates or remote pass observations only after baseline Wi-Fi qualification. No new transport runs in this patch.

## Radio ownership

The backpack sets the STA MAC to its binding UID, enables b/g/n plus LR on STA, listens on channel 1 and owns ESP-NOW initialisation, receive callback and shutdown. A second owner could unregister its callback or invalidate peers. Use one lifecycle manager with protocol dispatch, bounded queues, peer restoration after radio restart and separate identities for nodes and ELRS. Never assign the same binding MAC to multiple node peers. Validate the actual STA MAC after mode changes. Reject incompatible roles before arming.

All interfaces share one radio. Use channel 1 with ELRS and a fixed common channel for dedicated nodes. A router can dictate the STA channel. Refuse an incompatible channel combination and never hop mid-heat. Keep ordinary AP beacons b/g/n. Enabling LR capability does not establish the rate used by ESP-NOW. Test standard rates first, then SDK-supported 500 and 250 kbps LR on matched S3 endpoints. Lower raw rates increase airtime, queue contention and collision exposure. Compare observed loss, latency and phone responsiveness with concurrent backpack traffic.

## Delivery contract

Use authenticated paired unicast peers and a versioned frame carrying node identity, boot/session ID, heat ID, monotonic sequence, pilot, event type, original local crossing timestamp and clock-quality metadata. Keep frames within the older SDK's 250-byte payload. Estimate clock offset and drift before arming and track uncertainty. Never derive a lap from packet arrival time. Mark unsynchronised splits for review.

Callbacks only validate length and copy into a bounded queue. The consumer validates identity and session, commits once per event key and returns an application acknowledgement, including for duplicates. Sender retains a bounded replay window, retries with jitter and a deadline, and reports overflow and sequence gaps explicitly. Use sequence windows per node to accept reordering. Preserve local results for reconciliation over IP. MAC send success alone cannot confirm application delivery.

Bench-test duplicate ACKs, lost ACKs, node resets, sequence wrap, stale heats, peer exhaustion, interference and channel mismatch. Compare independent timestamp references, C5 UART counters, heap and p99 control latency with and without the transport. Require no duplicate scoring or silent gaps before a field trial.

References include the [ESP-NOW guide](https://docs.espressif.com/projects/esp-idf/en/v4.4.7/esp32s3/api-reference/network/esp_now.html) and [S3 LR guide](https://docs.espressif.com/projects/esp-idf/en/v4.4.7/esp32s3/api-guides/wifi.html).
