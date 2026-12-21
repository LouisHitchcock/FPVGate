# Settings reference (FPVGate v1.9.1)

Every control in the FPVGate web app, in the order you see it. Open
**Configuration** from the top navigation bar. The sidebar (or the
**Settings category** menu on a phone) has 13 entries in four groups: twelve
settings pages plus the **Receiver Tuning** live view.

| Group | Pages |
| --- | --- |
| **Race setup** | [Race & timing](#race--timing) · [Pilot & channel](#pilot--channel) · [Audio & announcer](#audio--announcer) · [Tracks](#tracks) |
| **Device** | [Receiver & battery](#receiver--battery) · [Connections](#connections) · [Radio control (ELRS)](#radio-control-elrs) · [LEDs & gate control](#leds--gate-control) |
| **Interface** | [User Interface](#user-interface) · [Streaming & overlays](#streaming--overlays) |
| **Maintenance** | [Receiver Tuning](#receiver-tuning) (live view) · [Firmware & backup](#firmware--backup) · [Diagnostics](#diagnostics) |

Outside Configuration: the [Calibration tab](#calibration-tab) and the
[Event tab](#event-tab).

Paths in these docs are written as **Configuration > Page > Section**. The
groups (Race setup, Device, Interface, Maintenance) are only sidebar headings.

## How settings are saved

- **Save Configuration** (footer) writes device values to the gate. Wait for
  *Configuration saved* before starting a race or unplugging.
- Many controls apply immediately (LED presets, voice download, receiver
  updates). The footer note says so: *Preferences and device actions may apply
  immediately. Save Configuration stores device values.*
- **Applies to** in the tables below says where a value lives:
  **Gate** = stored on the device and shared by every browser;
  **This browser** = stored in the browser's local storage only.
- Invalid entries are highlighted and the page jumps to them; nothing is
  written until they are fixed.
- **Download Config** / **Import Config** live under
  [Firmware & backup](#firmware--backup).

---

## Race & timing

### Race limits

| Setting | Default | Range / options | Applies to | What it does / when to change it |
| --- | --- | --- | --- | --- |
| **Number of Laps** | 0 (Infinite) | 0-50 real laps | Gate | The race (or, on a C5, each racer) finishes after this many laps. Gate 1 does not count. 0 = no limit. Ignored in Practice Mode. On a C5 the controller accepts at most 63 real laps. |
| **Maximum Heat Time** | 0 (Unlimited) | 0-1800 s in 30 s steps (stored as 30-second blocks, 0-60) | Gate | Auto-stops the race after this duration, plus the finish lap grace. Set one for C5 heats so a pilot who never reaches the lap limit (DNF) cannot hold the race open. Ignored in Practice Mode. |
| **Finish Lap Grace** | 30 s | 0-120 s in 5 s steps | Gate | When the heat time runs out, each pilot's next lap still counts and ends their race. The race stops once every pilot has finished or the grace runs out. 0 stops the race at the horn. Event formats carry their own value (`finishGraceS`). |
| **Minimum Lap Time** | 2.0 s | UI: 1-20 s in 0.5 s steps (firmware accepts 0.1-20.0 s) | Gate | Crossings sooner than this after the previous one are ignored. Set below your fastest real lap but long enough to reject double triggers. On a C5 it can also be changed **during a race** from the Calibration tab's Live Edit bar (0.5-60 s). |

### Race start

| Setting | Default | Range / options | Applies to | What it does / when to change it |
| --- | --- | --- | --- | --- |
| **Race Countdown** | 10 Second Countdown | *Less than 5* (spoken "arm your quad", then a random 1-5 s delay) · *10 Second Countdown* (visible 10..1..GO overlay) | Gate | How a race starts. Practice Mode skips the countdown entirely. |

---

## Pilot & channel

With an **RX5808** or **Novacore** receiver this page shows the single pilot:

| Setting | Default | Range / options | Applies to | What it does / when to change it |
| --- | --- | --- | --- | --- |
| **System** | Analog | Analog · HDZero · Walksnail · DJI | Gate | Picks the band list below. FPVGate measures signal strength; it does not decode video. |
| **Band** / **Channel** | Raceband (R), channel 1 = 5658 MHz | Bands for the selected system; channels 1-8 | Gate | Must match the VTX. The frequency is shown below the selectors. |
| **Pilot Name** | Louis | up to 20 characters | Gate | Shown in the race table and history. |
| **Pilot Callsign** | Louis | up to 10 characters | Gate | Short display name. |
| **Phonetic Name** | Louie | up to 30 characters | Gate | How the announcer pronounces you, e.g. "Louie" for "Louis". |
| **Pilot Color** | Blue (#0080FF) | 15 colours | Gate | Chart line, race column and *Pilot Colour* LED preset. |

With the **ESP32-C5 Multi-Pilot** receiver, the page becomes the
**8-pilot board** (`#cfgC5PilotBoard`):

| Control | Default | Range / options | What it does |
| --- | --- | --- | --- |
| **Preset** chips | - | *Raceband 8P* (R1-R8) · *IMD6 (6P)* (5658, 5695, 5760, 5800, 5880, 5917) · *4P Spaced* (5658, 5732, 5843, 5917) | Fills all slots with a proven channel plan. |
| **Band** + **Fill 1-8** | Raceband | Every analog band, with *usable/8* count (C5 range 5180-5917 MHz) | Puts a band's channels into slots 1-8. |
| Per slot: **Color**, **Pilot Name**, **Phonetic (TTS)**, **Channel** | Empty slot | Name/phonetic up to 20 characters; Channel *Off*, any band channel, or *Other MHz…* | Identity and frequency for each of the 8 slots. *Off* parks the slot. |
| Per slot: **Enter / Exit** pill | 72 / 68 | - | Shows the thresholds; click to tune that pilot on the Calibration tab. |
| Per slot: **Race** | Slot 1 on | On / Off | Whether this slot's laps count in races. Unticked slots still scan and show on charts. |
| **Calibrate RSSI →** | - | - | Opens the Calibration tab. |

While a race runs the board shows *Race active - channels locked*: channel,
presets and Race ticks are locked. Thresholds and Min Lap Time stay
editable from the Calibration tab (see [Live editing](CALIBRATION_GUIDE.md#live-mid-race-editing-c5)).
With Event Mode on, a banner explains that heats temporarily load pilots into
these slots.

---

## Audio & announcer

All speech and beeps play in the **browser** that has the race page open.

### Announcements

| Setting | Default | Range / options | Applies to | What it does / when to change it |
| --- | --- | --- | --- | --- |
| **Announcer Type** | Lap Time | None · Beep · Lap Time · 2 Consecutive Laps Time · 3 Consecutive Laps Time | Gate | What is announced at each crossing. The 2/3-lap modes speak that pilot's rolling total once enough real laps exist (Gate 1 excluded). |
| **Prefix Before Time** (`#lapPrefixSelect`) | None on a new install (upgrades from the old "full" format keep Pilot Name) | **None** (no prefix) · **Pilot Name** (e.g. "Louis") · **Channel** (e.g. "R1") · **Pilot Number** (e.g. "Pilot 1") | Gate (`lapPrefix`) | Spoken before each lap so pilots know whose time it is. *Channel* is ideal for practice and multi-pilot heats where names are not set. *Pilot Name* uses **Phonetic (TTS)** / **Phonetic Name** when set. |
| **Time Detail** (`#lapFormatSelect`) | Time Only | **Lap # + Time** ("Lap 5, 12.34") · **Time Only** ("12.34") | Gate (`lapFormat`) | Whether the lap number is spoken. |
| **Sample Callout** + **Test Callout** | - | - | - | Live preview of the current Prefix + Time Detail, e.g. `"R1 Lap 5, 12.34"`. **Test Callout** speaks it. |

### Beeps

| Setting | Default | Range / options | Applies to | What it does |
| --- | --- | --- | --- | --- |
| **Browser Beep** + **Preview** | Classic | Classic · Soft · High · Low · Double · Muted | This browser | Crossing beep sound on this phone or computer. **Muted** silences every browser beep, including Beep Every Lap and Beep for Gate 1, while spoken announcements continue. |
| **Beep Every Lap** | Off | On / Off | This browser | Adds a beep at each crossing alongside any spoken announcement. |
| **Beep for Gate 1** | Off | On / Off | This browser | Short beep instead of the spoken Gate 1 call. |
| **Say Lap Time Too** | Off | On / Off | This browser | For the 2- and 3-lap announcers, also speak each individual lap. |

### Voice & playback

| Setting | Default | Range / options | Applies to | What it does / when to change it |
| --- | --- | --- | --- | --- |
| **Voice** | Sarah - Energetic, en | Sarah · Rachel · Adam · Antoni · Matilda (en) · German Pack · Spanish Pack · French Pack · Web Speech (Browser TTS) | Gate | Pre-recorded voices play MP3s from the SD card's `voice_*` folders; missing phrases fall back to Web Speech. |
| **Saved voice pack** | - | Download voice pack · Remove saved pack · Cancel download | This browser | Downloads the selected voice pack from the gate's SD card into this browser (not during a race). It stays across reloads; clearing site data removes it. |
| **Announcer Rate** | 1.0 | 0.1-2.0 | Gate | Speech speed. |
| **Voice playback** | Off until enabled | On / Off | This browser | Must be switched on (a tap/click) before the browser may play audio, especially on iOS. **Test Voice** plays a sample. |
| **Beep Volume** | 100 % | 0-100 % in 5 % steps | Gate | Volume of spoken announcements and beeps in the browser. It does not change the gate buzzer. |
| **Speaker Output (I2S)** | Hidden | - | Boards with an I2S DAC | Not available on any v1.9.1 shipping board (the MAX98357A path is disabled). |

Solo-mode note: v1.9.1 fixes `AudioAnnouncer.speakComplexWithPilot()` so the
Prefix/Time Detail choice is honoured for single-pilot races too.

---

## Tracks

| Setting | Default | Range / options | Applies to | What it does |
| --- | --- | --- | --- | --- |
| **Enable Track Feature** | On | On / Off | Gate | Enables track profiles and distance tracking. |
| **Create New Track** | - | Up to 50 tracks: name, distance, image, notes | Gate | Track library. |
| **Active Track** | None | Any saved track | Gate | Used for distance stats; frozen at race start on a C5. |

---

## Receiver & battery

### Receiver & signal filtering

| Setting | Default | Range / options | Applies to | What it does / when to change it |
| --- | --- | --- | --- | --- |
| **Receiver Module** | RX5808 (ESP32-C5 Multi-Pilot on the C5MK AIO, which is fixed to it) | RX5808 · Novacore · ESP32-C5 Multi-Pilot | Gate | Selects the receiver. Save once after choosing **ESP32-C5 Multi-Pilot**, then set pilots on the Calibration tab (**Open C5 calibration**). C5 selection forces the Multi race mode (no Master/Slave sync). |

**Novacore signal filtering** (shown only when *Novacore* is selected; does
not affect the RX5808 or C5):

| Filter | Default | Range | What it does |
| --- | --- | --- | --- |
| **Kalman Filter** + **Strength** | On, 2.0 | 1.0-15.0 (step 0.5; stored as Q × 100) | Predictive noise reduction. Higher = more smoothing. |
| **Median Filter** | Off | On / Off | Median of 3 samples; kills single-sample glitches. |
| **Moving Average** | Off | On / Off | Average of the last 7 samples; smooths spikes, adds latency. |
| **EMA Low-Pass** + **Alpha** | Off, 0.15 | 0.05-0.80 (step 0.05) | Exponential smoothing. Lower alpha = heavier smoothing. |
| **Step Limiter** + **Max Step** | On, 20 | 5-50 per sample | Clamps sudden jumps that cause false triggers. |
| **Restore Defaults** | - | - | Kalman on (2.0), Median off, MA off, EMA off (0.15), Step Limiter on (20). |

Fewer filters = lower latency but more noise. The RX5808 path uses a fixed
internal filter chain (a Kalman filter tuned for the RX5808 plus smoothing and
a step limiter) with no user controls.

### Battery monitoring

Shown on builds with battery monitoring compiled in: XIAO ESP32S3, XIAO S3
Plus, ESP32-S3 DevKitC-1, LilyGO T-Energy S3, Waveshare LCD-2.
See [Battery monitoring](BATTERY_MONITORING.md).

| Setting | Default | Range / options | What it does |
| --- | --- | --- | --- |
| **Battery Monitoring** | Off | On / Off | Shows the voltage and enables the browser low-battery alert. |
| **Battery Type** | LiPo | LiPo (3.0-4.2 V) · LiPoHV (3.0-4.35 V) · Li-Ion/18650 (2.5-4.2 V) | Chemistry for the per-cell display. |
| **Cell Count** | 4S | 1S-6S | Pack size. |
| **Voltage Divider Ratio** | 2.0 | 1.0-20.0 | Must equal (R1+R2)/R2 of your divider. 2.0 suits 1S only. |
| **Low Battery Alarm (per cell)** | 3.5 V | 2.5-4.35 V | Browser alert threshold. Needs the page open. |
| **Battery Voltage** | - | read-only | Total and per-cell voltage. |

---

## Connections

Wi-Fi network, Wi-Fi Region and Wi-Fi Performance are always open at the top.
The optional sections (Gate identity, Linked timers, LED controllers, Phone
notifications and Ethernet) start collapsed; click a heading to open it.

### Wi-Fi network

| Setting | Default | Range / options | What it does |
| --- | --- | --- | --- |
| **WiFi SSID** / **WiFi Password** | Empty (hotspot mode) | up to 32 characters each | Joins your network (station mode). If it cannot connect, the gate falls back to its own `FPVGate_XXXX` access point. |
| **Apply WiFi Settings** / **Reset** | - | - | Applies and **restarts** the gate. |

### Wi-Fi Region

> **It is your responsibility to select the region where the gate is used.** The region sets the Wi-Fi transmit power.

| Setting | Default | Range / options | What it does |
| --- | --- | --- | --- |
| **Region** | Worldwide | Worldwide (16 dBm), UK / EU (18 dBm), US (20 dBm), AU / NZ (20 dBm) | Sets the transmit power, capped by the board's tested limit: 20 dBm on the C5MK AIO, 11 dBm on every other board. Saves immediately and applies between races without a restart. See [Wi-Fi Performance](WIFI_PERFORMANCE.md#wi-fi-region). |

### Phone notifications (ntfy.sh)

Optional and off by default. See [Find the gate on an Android hotspot](NETWORKING.md#find-the-gate-on-an-android-hotspot).

| Setting | Default | Range | What it does |
| --- | --- | --- | --- |
| **ntfy topic** / **Save topic** | Blank (off) | up to 64 letters, digits, `_` or `-` | When the gate joins Wi-Fi and can reach the internet, it posts its IP address to this `ntfy.sh` topic, with a link that opens the gate. Use a long, hard-to-guess topic: unprotected topics are public. Save a blank topic to turn it off. The status line shows waiting, sending, sent or failed. |

### Gate identity

| Setting | Default | Range | Applies to | What it does |
| --- | --- | --- | --- | --- |
| **Gate Name** (`gateName`) | Blank ("FPVGate N" is reported) | up to 23 characters | Gate | Display name in multi-gate discovery and third-party timing apps (SlapRF, RotorHazard): API v1 `/info`, the WebSocket `hello` and the UDP discovery reply. |

### Ethernet (Wired LAN)

Shown on every board; it only does something on the **Waveshare ESP32-S3-ETH**
(other boards say *Wired Ethernet hardware not detected*). A live status line
shows link, address and whether it is DHCP or fixed. See
[Networking](NETWORKING.md#wired-ethernet-waveshare-esp32-s3-eth).

| Setting | Default | Range | What it does / when to change it |
| --- | --- | --- | --- |
| **Use Static IP** (`ethStaticEnabled`) | Off | On / Off | Off: DHCP first, then fall back to the IP below. On: skip DHCP and apply the IP below immediately on link-up (best for field use without a router). |
| **Static / Fallback IP** (`ethIp`) | 192.168.8.1 | IPv4 | Address used in Static mode or after the DHCP timeout. |
| **Subnet Mask** (`ethSubnet`) | 255.255.255.0 | IPv4 | |
| **Gateway (optional)** (`ethGateway`) | 0.0.0.0 | IPv4 | Only needed to reach other subnets. |
| **DNS (optional)** (`ethDns`) | 0.0.0.0 | IPv4 | |
| **DHCP Fallback Timeout (s)** (`ethDhcpTimeoutSec`) | 45 | 5-120 | Seconds to wait for DHCP before falling back. Disabled while Use Static IP is on. |

### Linked timers (Race Synchronization)

| Setting | Default | Range | What it does |
| --- | --- | --- | --- |
| **Sync Devices** list + role | Personal | Personal · Master · Slave, up to 5 linked timers | Synchronises start/stop across several single-pilot (RX5808/Novacore) gates on one network. Hidden in C5 mode: a C5 gate is always one 8-pilot Multi timer. |
| **Add Device** / **Test All Connections** | - | IP or hostname, up to 31 characters | Adds and checks peer timers. |

---

## Radio control (ELRS)

Start and stop races from a switch on an ExpressLRS radio through its
backpack, and show lap times in the goggles. Switch control needs the
**ESP32-C5 receiver**. Both need the gate in **hotspot mode**,
which moves to Wi-Fi channel 1. USB networking and Ethernet keep working.
See [ELRS race control](ELRS_RACE_CONTROL.md).

| Setting | Default | What it does |
| --- | --- | --- |
| **Enable ELRS backpack** | Off | Turns the backpack link on. |
| **Binding phrase** | Blank keeps the current pairing | Up to 63 characters. |
| **Forget pairing** | Off | Clears the pairing (turn the backpack off first). |
| **Start and stop races from the radio** | On | Switch on = start, switch off = stop. The gate beeps when a race starts; no beep means refused (the status explains why). |
| **Swap the Start and Stop positions** | Off | Inverts the switch. |
| **Show lap times in the pilot's goggles** (experimental) | Off | Sends one pilot's lap times to the goggle backpack on the same phrase. Works with either receiver. See [ELRS goggle lap times](ELRS_BACKPACK_OSD.md). |
| **Pilot slot** | 1 | 1-8. C5 receiver only; the built-in receiver shows the gate's own laps. |
| **Layout** | Two rows | Two rows, or a narrow four-line column. |
| **Top row** / **Left column** | 3 / 1 | Two rows: row 0-13, column 0-18. Narrow column: row 0-11, column 0-36. |
| **Show gate status and RSSI between races** | On | Ready, no pilot or no receiver, plus RSSI against the enter threshold. |
| **Hide lap times when the race stops** | Off | Otherwise the result stays until the next race. |
| **Send a display test** | - | Shows a test message in the goggles for 3 seconds. |
| **Save and restart** / **Refresh status** | - | Applies (restarts) / reads the backpack status. |

On the radio: ExpressLRS Lua script > Backpack > **DVR Rec** = your chosen
switch. Never use the arm switch.

---

## LEDs & gate control

### Device LEDs

| Setting | Default | Range / options | What it does |
| --- | --- | --- | --- |
| **LED Preset** | Color Fade | Off · Solid Colour · Rainbow Wave · Color Fade · Fire · Ocean · Police · Strobe · Comet · Pilot Colour | Idle effect on the board's WS2812 LEDs (1 on S3-ETH, 2 on most DIY boards, 3 on AIO / C5MK AIO, 5 on Solo, none on LCD-2). |
| **Solid / Fade / Strobe Color** | #DD00A5 / #0080FF / #FFFFFF | Colour picker | Shown for the matching preset. |
| **Animation Speed** | 5 | 1-20 | Rainbow, pulse and animation speed. |
| **LED Brightness** | 120 | 0-255 | |
| **Number of LEDs** | Board default | 1-64 | How many WS2812 LEDs are on the LED pin, for gates with a longer strip than the board's own LEDs. Applies straight away and is saved in config. A blank or out-of-range saved value falls back to the board default. |
| **Manual LED Control** | Off | On / Off | When on, race events do not change the LEDs. |

### Gate LED controllers

v1.9.1 splits LED controllers (other gates' LED boxes, WLED strips, anything
that answers HTTP) across two pages. **Connections > LED controllers** is the
list of controllers. **LEDs & gate control > Gate LED controllers** sets what
each one does.

| Setting | Default | Range / options | What it does |
| --- | --- | --- | --- |
| **Find devices** (Connections) | - | - | Lists devices on the gate's hotspot and devices that advertise themselves on the network (mDNS, e.g. WLED). Tags WLED and FPVGate devices, and says whether each one has a web server. **Add** puts it on the list. Not available while a race runs. |
| **IP address** + **Add** (Connections) | - | Up to 10 IPv4 addresses | Adds a controller the search can't see. |
| Controller name (Connections) | IP address | Up to 11 characters | Click the name to rename it, e.g. "Start gate". |
| **Flash** (both pages) | - | - | Sends `/flash` to one controller, or **Flash all**. The status dot then shows whether it answered. |
| Remove ✕ (Connections) | - | - | Click once to arm, again to remove. |
| **Light gates on race events** | Off | On / Off | Master switch for race start, stop, lap and leader colour. Replaces the old Enable Webhooks and Enable Gate LEDs switches. Flash, Light and Set colour work with it off. |
| Event chips per controller | All on | **Race start** (`/RaceStart`, 2 × green) · **Race stop** (`/RaceStop`, 2 × red) · **Every lap** (`/Lap`, white) · **Leader colour** (`/RaceColor`) | Choose which events each controller lights up for. |
| **Leader colour** | Off | Off · Most laps · Fastest lap · Fastest 3 consecutive · Most recent lap · Fastest average | Paints the controllers that have Leader colour ticked in the leading pilot's colour. Saved in this browser. |
| **Light** (per controller) / **Set colour** (all) | Solid, #0A84FF, brightness 200, speed 50 | Effect: Off · Solid · Rainbow · Colour fade · Pulse · Sparkle; brightness 0-255; speed 1-100 | Sends a manual effect to `/webhook` as JSON. **Turn off** sends `/off`. |

Status dots: green answered, red didn't answer or returned an error, grey not
tried yet. A controller that fails three race events in a row is skipped for
race events for 30 seconds, so a missing controller never delays lap timing.
All sends are queued, one at a time, and never block the web page.

Controllers are reached whenever the gate has a network path: Wi-Fi station,
a client connected to its hotspot, or Ethernet. On the hotspot, controllers
get addresses like 192.168.4.x.

---

## User Interface

| Setting | Default | Range / options | Applies to | What it does |
| --- | --- | --- | --- | --- |
| **Language** | Browser language | English · Français · Español · Deutsch · 简体中文 | This browser | Interface language (separate from the voice language). Newer Event/C5 text is not fully translated. |
| **Theme** | Material Oceanic | 23 built-in (Material ×10, Monokai Pro, Dracula, GitHub, GitHub Dark, SynthWave '84, Arc Dark, One Dark/Light, Solarized Dark/Light, Night Owl, Light Owl, Moonlight) + Custom | Gate and this browser | **Custom Theme Colors**: Background, Highlight, Text, Menu/Panel, Secondary; **Reset to Default**. |
| **Race Notes Button** | Off | On / Off | This browser | Shows the Race Notes button on the Race tab. |
| **Open Race Notes on Race End** | Off | On / Off | This browser | Opens notes automatically when a race stops. |
| **Advanced Filters** (Race History) | Off | On / Off | This browser | Full pilot/text/date/lap filter panel instead of just the sort dropdown. |
| **Consistency** / **Lap Times** charts | Off | On / Off | This browser | Adds chart tabs below the always-shown fastest lap, fastest 3 consecutive, best 3 and median stats. |
| **Event Director > Experience** | Guided | Guided · Club · Node Editor · Custom | This browser | Presentation of the Event tab. Node Editor is a node workspace for wiring groups into rounds. Changing any individual option selects Custom; **Reset to preset** restores it. |
| **Event Director > Layout** | Auto | Auto · Schedule dashboard · One race at a time · Full page (original layout) | This browser | |
| **Event Director > panels** | Per preset | Guided event setup · Pre-race timing checklist · Explanations and next-step prompts · Upcoming pilots and channels · Full schedule · Standings · Detailed race statistics · Advanced grouping and schedule tools | This browser | Show or hide each panel. |

### Race workflow

| Setting | Default | Range / options | Applies to | What it does / when to change it |
| --- | --- | --- | --- | --- |
| **Event Mode** | Off | On / Off | Gate; ESP32-C5 receiver | Adds the **Event** tab for club races: pilots, groups, heats and results. Saved on the gate, so every device sees it. Leave off for solo flying. See [Event tab](#event-tab). |
| **Practice Mode** (`#practiceMode`) | Off | On / Off | Gate; all receivers (ring buffer and Save action on ESP32-C5) | Starts immediately with **no countdown, no lap limit and no heat timer**. On a C5 the gate keeps Gate 1 plus the latest **63 laps per pilot** in a fixed ring buffer (zero RAM growth) while `totalLaps`, best lap and best 3 consecutive keep counting for the whole session. Stopping does **not** auto-save to race history; a **Save Practice Session** banner lets you keep it (`POST /api/c5/race/save`). A *Practice Mode* badge shows on the Race tab. |

---

## Streaming & overlays

OBS Browser Source overlays. Each has **Open** (preview in a new tab) and
**Copy URL**.

| Overlay | URL | OBS size |
| --- | --- | --- |
| **Horizontal OSD** | `http://<gate>/osd.html` | 1920 × 1080 |
| **Vertical OSD** | `http://<gate>/vert-osd.html` (also `/vert-OSD`) | 1080 × 1440 |
| **Handcam Overlay** (optional live RSSI panel) | `http://<gate>/handcamOverlay` | 1920 × 1080 |

In OBS: add a Browser Source, paste the URL and set the size. The legacy
overlays mainly follow single-pilot events; check them with your race mode
before going live.

---

## Receiver Tuning

A live, read-only view (loaded when you open it): a per-pilot channel spectrum
and a **waterfall** of recent RSSI, drawn from the C5's 125-second history.
On RX5808/Novacore boards it shows the single pilot. Use it to spot cross-talk
between neighbouring channels, a pilot whose VTX is on the wrong channel, or
strong adjacent-channel bleed. It has no settings and writes nothing.

---

## Firmware & backup

### Gate firmware

| Control | What it does |
| --- | --- |
| Device information | Board identity (e.g. `FPVGateC5MKAIO`), installed version and filesystem. |
| **Version** list + **Pre-release** | Stable releases from fpvgate.xyz's versioned firmware API, matched to this board; tick Pre-release to include test builds. **What's new** shows release notes. |
| **Install Update** | Your browser downloads the matching firmware **and** filesystem and passes them to the gate (the gate needs no internet). The confirmation shows board, installed and selected version, flags downgrades and checks both download sizes before writing. |
| **Use my own files** | Upload a local `firmware.bin` and `littlefs.bin` instead. |
| **Open Web Flasher** | First install or recovery over USB: <https://fpvgate.xyz/flasher.html>. |

### C5 receiver firmware

Shown once a C5 answers on the link. **Update C5** sends the selected C5MK
image to the C5 over the UART link in about half a minute (laps are not timed
meanwhile); **Use my own file** uploads a local image. The gate refuses an
image built for a different C5 board (for example a `xiaoc5` image on a
`c5mkaio` receiver). v1.9.1 is paired with **C5MK 1.3.1**.

### SD card setup

**Set up SD card** downloads the official voice packs in your browser and
sends them to the gate, which installs them on the mounted FAT32 card.
Existing files are kept, and an interrupted setup can be resumed. Needs
internet on the browser, not the gate, and is refused during a race. See
[SD card setup](SD_CARD_MIGRATION_GUIDE.md#prepare-a-card).

### Configuration backup

**Download Config** saves the gate configuration as JSON; **Import Config**
restores it. The export covers every 1.9 setting, including multi-pilot C5,
Event and Practice mode, Ethernet, filters, battery calibration, audio and
colours. A config export is not a backup of races, RSSI traces or events.

---

## Diagnostics

| Control | What it does |
| --- | --- |
| **Debug Mode** | Live RSSI overlay on the race screen; its ⧉ button opens the RSSI debug window (multi-pilot on a C5). |
| **Retry SD mount** | Re-mounts the SD card while the gate is idle (after reseating a card). |
| **Run System Self-Test** | 18 checks, each Pass / Fail / Skip by capability: RX5808, Lap timer, Audio (buzzer), Config, Race history, Web server, OTA, Storage, LittleFS, EEPROM, Wi-Fi, Battery, Track manager, Webhooks, Transport, RGB LED, SD card, USB. With a C5 selected a 19th **C5 identity** check reports the C5 serial, firmware version and board. Writes temporary files: run it between heats. Results appear in a full-width card, three checks per row, with **Copy results** for bug reports. |
| **Test buzzer** | Sounds the gate buzzer. |
| **Run C5 Checks** | A few seconds of live checks: connected, *hears the gate* (`hearsS3`, i.e. the S3 TX → C5 RX wire works), firmware version vs the paired 1.3.1, tuning ready, racing slots, RSSI samples, and link errors (sequence gaps, drops, bad records). Run with no race in progress. Results appear in their own full-width card with **Copy results**. |
| **Save Log to SD Card** / **Download log.txt** | One text file with gate and receiver status, the last crash, latest checks and the log, for bug reports. |
| **Run SPI Mod Test** | Sweeps Raceband to prove the RX5808 SPI mod: varied RSSI = modded; flat = not modded. |
| **System Monitor** | Live event stream (Wi-Fi, race events, RSSI changes, webhooks) with Start/Clear/Auto-scroll. |

---

## Calibration tab

**RX5808 / Novacore:** Channel Selection (System, Band, Channel), **Live RSSI
Signal** chart with **Wizard**, **Detection Thresholds** (**Enter RSSI**
default 72, **Exit RSSI** default 68) and **Save Thresholds**.

**ESP32-C5:** the **Multi-Pilot Calibration** card: Band + **Fill**,
**Auto-calibrate**, status line, live chart (10 s / 30 s / 60 s / 2 min,
*All thresholds*, *Pause*), the selected pilot's editor (Channel, Name, colour,
Spoken as, **Enter RSSI** 1-255, **Exit RSSI** 0-254, Race), a card per pilot
and **Receiver diagnostics**. During a race a **Live Edit (saves on stop)** bar
adds **Min Lap (s)**. C5 Gain is no longer on screen, to prevent accidental
mis-tuning; apps can still set it through the timing API.

Full procedures: [Calibration guide](CALIBRATION_GUIDE.md).

## Event tab

Appears when **Event Mode** is on (ESP32-C5 receiver). Pages: **Run event**,
**Pilots & setup** and **Results**. Build a roster, groups of up to eight,
race formats (most laps/fastest time, first to the lap limit, fastest lap,
fastest 3 consecutive) and a heat order; seed by roster order, random, Elo,
best 3 consecutive or fastest lap. The gate records each saved race against its
heat and, with automatic progression, prepares the next heat (it never starts
a race on its own). See [Event Director](EVENT_DIRECTOR_UI.md) and
[Gate-managed Event progression](GATE_EVENT_PROGRESSION.md).
