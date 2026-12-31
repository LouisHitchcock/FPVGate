# FPVGate user guide (v1.9.1)

How to run FPVGate day to day. Start with [Getting started](GETTING_STARTED.md)
for wiring, flashing and SD preparation. Every control is listed in the
[Settings reference](SETTINGS_REFERENCE.md).

## Connecting to FPVGate

| Connection | Address and behaviour |
| --- | --- |
| Wi-Fi access point | Join `FPVGate_XXXX`, password `fpvgate1`; open `http://192.168.4.1` |
| Wi-Fi station | **Configuration > Connections > Wi-Fi network**, apply (the gate restarts), then use the router-assigned address or `http://fpvgate.local` |
| USB networking | Native USB on the six shipping boards; open `http://192.168.7.1` (macOS/Windows/Linux) |
| Ethernet (S3-ETH) | DHCP; after the fallback timeout (default 45 s) `192.168.8.1/24`; or a Static IP |

`http://fpvgate.local` needs mDNS. Use IP addresses when several gates share
a network or a phone can't resolve the name. The access point runs on Wi-Fi
channel 6 (channel 1 with the ELRS backpack enabled) and accepts four
clients: viewers and controllers, not timed pilots. If the gate can't join
your Wi-Fi at startup it falls back to its access point. Full details,
including direct-cable laptop setup: [Networking](NETWORKING.md).

## Web interface overview

The top bar has **Race**, **Race History**, **Calibration**, **Configuration**
and, with Event Mode on, **Event**. Configuration opens a dialog with 13 pages
in four groups (Race setup, Device, Interface, Maintenance); on a phone use the
**Settings category** menu.

![Multi-pilot race](../images/screenshots/v1.9.0/race-multi-pilot.png)

**Save Configuration** stores device values; wait for *Configuration saved*
before racing or unplugging. Wi-Fi changes, ELRS and firmware updates have
their own restart behaviour.

## Receiver and pilots

- **RX5808 / Novacore**: single receiver. Set band and channel on
  **Configuration > Pilot & channel**. Novacore adds filter controls under
  **Receiver & battery**.
- **ESP32-C5 Multi-Pilot**: up to eight slots, each with channel, name, spoken
  name, colour, Enter/Exit and a Race tick. Edit them on the 8-pilot board
  (**Pilot & channel**) or the Calibration tab. A slot without Race still scans
  for observation; channel *Off* parks it. The C5MK AIO is fixed to the C5.

C5 frequencies are 5180-5917 MHz (no Boscam E7/E8). See
[C5 multi-pilot](C5_MULTI_PILOT.md).

## Race setup

**Configuration > Race & timing**:

| Setting | Meaning |
| --- | --- |
| Number of Laps | 0 = unlimited; 0-50 real laps |
| Maximum Heat Time | 0 = unlimited; 30 s steps up to 30 minutes |
| Minimum Lap Time | 2.0 s default; UI 1-20 s |
| Race Countdown | *Less than 5* (spoken, random 1-5 s) or *10 Second Countdown* |

Gate 1 never counts towards the lap limit. On a C5 each pilot can log up to 63
real laps per race. A pilot who never finishes cannot end a lap-limited race:
set a heat limit or stop manually.

### Practice Mode

Turn on **Configuration > User Interface > Race workflow > Practice Mode**. A
*Practice Mode* badge appears on the Race tab. Start is immediate, and lap and
heat limits are ignored. On a C5 the gate keeps Gate 1 plus the latest 63
laps per pilot (older laps roll off without using more memory) while the total
lap count, best lap and best 3 consecutive keep counting. When you stop,
nothing is written to history; press **Save Practice Session** to keep it,
or **Clear**.

## Announcer and voice

**Configuration > Audio & announcer**:

- **Announcer Type**: None, Beep, Lap Time, 2 or 3 Consecutive Laps Time
  (rolling totals, Gate 1 excluded).
- **Prefix Before Time**: None · Pilot Name ("Louis") · Channel ("R1") ·
  Pilot Number ("Pilot 1"). Channel works well for practice and multi-pilot
  heats.
- **Time Detail**: *Lap # + Time* ("Lap 5, 12.34") or *Time Only* ("12.34").
- **Sample Callout** previews the combination; **Test Callout** speaks it.
- Beeps (style, every lap, Gate 1 beep, say lap time too) are saved per browser.
- **Voice**: Sarah, Rachel, Adam, Antoni, Matilda, German, Spanish, French
  packs (MP3s from the SD card) or Web Speech. Missing phrases fall back to Web
  Speech. **Download voice pack** keeps a copy in the browser.
- **Voice playback** must be switched on in each browser (a tap is required on
  iOS). **Beep Volume** controls browser audio, not the gate buzzer.

Keep a page open for spoken announcements. See [voice packs](MULTI_VOICE_SETUP.md).

## Calibration

Calibrate with the real antenna, mounting, VTX power and location. Enter must
be above the noise and below the weakest pass peak; Exit sits lower than Enter.
The lap is timed at the peak, the moment the quad is closest.

- RX5808/Novacore: the **Wizard** records the empty gate and your passes,
  supports ignore regions and editable results.
- C5: **Auto-calibrate** suggests per-pilot thresholds from distinct passes
  and previews them before you apply.

Full guide with diagram: [Calibration guide](CALIBRATION_GUIDE.md).

![C5 calibration](../images/screenshots/v1.9.0/calibration.png)

## Racing

1. Check the receiver is online, the right pilots/channels race, thresholds
   are calibrated and voice playback works.
2. **Start** and wait for the countdown (none in Practice Mode).
3. The first crossing is **Gate 1**; lap 1 runs from Gate 1 to the next pass.
4. Stop manually, or let the lap/heat limits stop the race.
5. Wait for the save to finish before Clear or power-down.

**C5 races are gate-managed:** each pilot stops at their own lap limit; the
race ends when all racers finish, at the heat limit or on Stop; and history is
saved by the gate even with every browser closed. A scored heat also stops
when a pilot reaches the 64 crossings the gate can record (Gate 1 plus 63
laps), with a banner saying why. Reopening the page picks the
race up from the gate.

**Live editing (C5):** during a race you can adjust a pilot's Enter/Exit, name
and the Min Lap Time from the Calibration tab, and click a pilot's name on
the Race screen to open Visual Marshal
on the race so far (or on the saved race, once it has stopped). Changes apply immediately and are saved to flash at Stop.
Channels stay locked.
See [Live mid-race editing](CALIBRATION_GUIDE.md#live-mid-race-editing-c5).

**Discarding a false lap (C5):** press **✕** next to a lap in the race table.
The lap stops counting and its time folds into the next lap, but it stays on
record, struck through, so **Restore** brings it back. Discarded laps are
saved with the race and shown in History and Visual Marshal. See
[Discarding a lap](CALIBRATION_GUIDE.md#discarding-a-lap).

**If the save fails** (usually the SD card), a banner offers **Retry Save** or
**Discard & Reset**. The race stays in RAM until one succeeds; Start and Clear
are blocked meanwhile. See [Troubleshooting](TROUBLESHOOTING.md#sd-cards).

Non-C5 races are stopped at their limits and saved by an open page. The gate
keeps the last race's laps until the next start or clear, so a race stopped
while no page was open is saved when one next connects. If the gate refuses a
save, the race stays in that browser and **Retry Save** appears. See
[gate race completion](GATE_RACE_COMPLETION.md).

## Race synchronization (multi-timer)

RX5808/Novacore gates can link as Personal, Master or Slave with up to five
peers (**Configuration > Connections > Linked timers**). Put them on one
network, use unique IP addresses and test start/stop/lap delivery before
flying. C5 gates always run in Multi mode and cannot be chained; RotorHazard
is a separate [plugin integration](ROTORHAZARD_INTEGRATION.md).

## Event Mode

Enable **Configuration > User Interface > Race workflow > Event Mode** with the
C5 selected. The **Event** tab has *Run event*, *Pilots & setup* and
*Results*. Build a roster, groups of up to eight, formats (most laps/fastest
time, first to the lap limit, fastest lap, fastest 3 consecutive) and a heat
order. Seed by roster order, random, Elo, best 3 consecutive or fastest lap.
Pick a display style (Club or Node Editor) under
**User Interface > Event Director**.

The gate records each saved race against its heat. **Next Heat** or **Confirm
& Next Heat** loads the next group and clears the displayed times. Start the
next race when the pilots are ready.
Editing and seeding need the page. Pilots, seeding, groups and upcoming heats
can be changed while a heat is running; the changes save when it stops (see
[Editing during a race](EVENT_DIRECTOR_UI.md#editing-during-a-race)). Export the event and history before a major
update. See [Event Director](EVENT_DIRECTOR_UI.md) and
[Event progression](GATE_EVENT_PROGRESSION.md).

## Race analysis

Fastest Lap and Fastest 3 Consecutive show the best eligible pilot; Best 3
Laps and Median Lap use the leader (most crossings, then lowest elapsed time).
Gate 1 is excluded. **User Interface > Race controls & charts** adds
Consistency and Lap Times chart tabs.

## Race history

History stores laps, pilot identities, notes/tags and statistics. An entirely
empty C5 race is not saved; racers without crossings remain in a non-empty
multi-pilot result.

After power-on the gate lists the races on the SD card in the background, and
Race History says it is busy until that is done. It takes a few seconds for a
few hundred races and grows faster than the count: about 3 minutes for 1,000
races on a C5MK AIO, because every file lookup reads the whole races folder.
Timing works throughout. Past a few hundred races, export your history and
clear it to keep start-up quick. The gate lists the newest 5,000 races (300 on
boards without PSRAM, such as the ESP32-S3 DevKit build); older files stay on
the card but are not shown.

### Visual Marshal (lap editing)

Open a race and choose **Marshal** (races with an RSSI trace) or **Edit**.
Select the pilot, then move, add, discard or delete crossings, or adjust
Enter/Exit/Min Lap and **Recalculate Laps** to preview. A discarded crossing
stays on the chart, dashed and grey, and is kept with the race; a deleted one
is removed. The race editor has the same **Discard** / **Restore** per lap.
**Save Changes** writes every pilot's edits. **Apply to Current Pilot** copies the Enter/Exit to the matching pilot
and channel in the current C5 setup. Review graphs are ~20 ms peak-held
samples, so recalculated times can differ slightly from the live ones.

On a heat with a time limit, a purple **Time up** line marks where the heat
time ran out, the overtime after it is shaded, and a dashed **Grace ends**
line shows where the finish lap grace closed. Zoomed in past the horn, the
chart labels the area **Overtime**. Races saved before v1.9.1-rc.3 do not
record their heat time, so they show no marker; nor does a heat with
**Max Heat Time** set to 0.

### Export, import and deletion

Export/import race JSON from History. JSON does not include the binary
`.rssi` traces: copy the SD card too if you want to marshal later. Deleting a
race is permanent unless you kept a backup.

## LEDs and gate LED controllers

**Configuration > LEDs & gate control**: ten presets, brightness, speed,
colours and Manual LED Control (race events leave the LEDs alone).

Gate LED controllers are other gates' LED boxes, WLED strips or anything else
that answers HTTP. Add up to ten under **Connections > LED controllers**:
press **Find devices** to list devices on the gate's hotspot and devices that
advertise themselves on the network, or type an IP. Click a name to rename it
and press **Flash** to check it answers.

Then, under **LEDs & gate control > Gate LED controllers**, turn on **Light
gates on race events** and tick what each controller does: race start (2 ×
green), race stop (2 × red), every lap (white) and leader colour. **Light**
sends a colour or effect to one controller and **Set colour** to all of them.
Controllers work over Wi-Fi station, the gate's hotspot or Ethernet.

## Overlays (OBS)

**Configuration > Streaming & overlays** has three groups:

- **Multi-pilot broadcast** (`/broadcast.html`): pilot tags, clock, timing
  tower, standings strip, callouts, lineup and results cards for a grid of up
  to eight feeds. Pick a preset, theme and feed area; the preview at the top
  updates as you go. Sponsor PNGs uploaded here (SD card) rotate on the clock,
  between races or in a corner. **Demo race in OBS** adds `demo=1` so scenes
  can be set up without flying.
- **Single-pilot overlays**: Horizontal OSD (`/osd.html`), Vertical OSD
  (`/vert-osd.html`) and Handcam Overlay (`/handcamOverlay`).
- **Custom overlays**: your own pages, uploaded to the SD card and served at
  `/custom/<name>/`. See [Custom overlays](CUSTOM_OVERLAYS.md).

Add them as OBS Browser Sources at 1920 × 1080 (1080 × 1440 vertical). Check
them with your race mode before going live.

## Battery monitoring

Fit the correct divider, enable **Receiver & battery > Battery Monitoring**,
set chemistry, cells and ratio, and compare with a meter. The low-battery
alert is browser-driven and needs the page open. See
[Battery monitoring](BATTERY_MONITORING.md).

## Tracks, themes and language

Tracks hold distance, image and notes (up to 50). **User Interface** sets the
theme (23 built in plus custom colours) and language (English, French,
Spanish, German, Simplified Chinese); voice language is separate.

## Backup and updates

- **Firmware & backup > Download Config / Import Config**: a config export is
  not a race, trace or event backup.
- **Install Update** downloads the matching stable firmware and filesystem in
  your browser and passes them to the gate; it shows board and versions and
  flags downgrades. **Use my own files** uploads local images.
- **C5 receiver firmware** updates the C5 over the link (about 30 s; no lap
  timing meanwhile).
- Don't update during a race; keep power stable. See
  [release process](RELEASE_PROCESS.md).

## Diagnostics

**Configuration > Diagnostics**: Debug Mode (RSSI overlay and pop-out window),
**Retry SD mount**, **Run System Self-Test** (18 checks, plus C5 identity),
**Test buzzer**, **Run C5 Checks**, logs (**Save Log to SD Card**,
**Download log.txt**), **SPI Mod Test** and the **System Monitor**. Run tests
between heats: the self-test writes temporary files and sounds the buzzer.

When reporting a problem include the firmware version, exact board,
connection type, C5 version, steps to reproduce and `log.txt`. See
[Troubleshooting](TROUBLESHOOTING.md).
