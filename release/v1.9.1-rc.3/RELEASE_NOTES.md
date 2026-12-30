# FPVGate v1.9.1-rc.3

The third release candidate for FPVGate 1.9.1 reworks the Event Director for race day: clearer Club pages, a heat order editor with ready-made patterns, results with pilot pages and charts, and a Node Editor that can now run and score an event on its own. It adds a multi-pilot broadcast overlay for streaming, makes the Marshal open from a pilot's name and load about ten times faster, and marks overtime on its chart. It pairs with C5MK 1.3.1.

This is a release candidate. Stable 1.9.0 stays the default update. Please flash rc.3, race with it and tell us what you find on [Discord](https://discord.gg/XwammuWCCj) or through [support](https://fpvgate.xyz/support.html).

## Events

- **Two styles:** the Event tab is either **Club** (pages for pilots, groups and heat order, then a run page for race day) or **Node Editor**. The old Guided style is gone; its tips and timing checklist are now switches under **Extras**, off by default. A browser that used Guided opens as Club with its extras kept.
- **Pilots & setup** is reorganised into presets, pilots, race rules, groups and a ready check. Built-in presets (club race night, timed practice, qualifying, most laps endurance and back-to-back heats) set the rules and heat order, and you can save your own to the SD card.
- **Heat order:** Quick fill builds the order for the number of rounds you set: Take turns (A B A B), Back to back (A A B B), Snake (A B B A) or Reverse. A running order view shows every heat, boxed by round, with raced and next heats marked. Drag groups and blocks to fine-tune it.
- **Change the plan mid-event:** finished heats stay fixed with their results; presets, regrouping and heat order edits replace only the heats after them.
- **Event menu:** re-run heats from any point, restart the event, and the event file actions, in one menu shared by Club and Node Editor.
- **Results:** standings with podium badges, by group, by heat and a consistency view. Click a pilot for their own page with lap, progress, spread and field charts. Each heat shows its race flow.
- **Node Editor** gains **Plan**, **Run** and **Results** tabs using the same run and results pages as Club, the Event menu, **Re-run from here** on a selected heat, and **Clear nodes**. Loading a preset or template clears the plan first, and offers to restart an event that already has results.
- **Defaults:** new gates and new event formats start with the **Less than 5** countdown. Results rank by best lap by default.

## Marshal

- **Click a pilot's name** in the lap table or the standings on the Race tab to open the Marshal on that pilot: the live editor while the race runs, the saved race once it stops. A race director can marshal a heat before pressing Next Heat.
- **Overtime marker:** on a heat with a time limit, the chart shows where the time ran out, with the overtime shaded after it, and a dashed line where the finish grace ends. Races saved before rc.3 don't record their heat time, so they show no marker.
- **Loads about ten times faster:** a typical 30-second heat's trace now loads in under half a second instead of about five. The gate was reopening the trace file on the SD card for every network packet. A 15-minute capture now loads in about 6 seconds.
- A pilot who has finished stays locked out, so flying past the gate to land near it adds no laps while others finish. This was already the case in rc.2 and is now covered by a test.

## Race History

- Restyled to match the Event pages: flat cards instead of outlines, filled tabs, place badges in the results, and the fastest lap and laps to review shown by colour.
- Race flow and Consistency use the same charts as the Event results, so labels stay readable at any screen width.

## Streaming overlays

- **Settings > Streaming & overlays** now has three groups.
- **Multi-pilot broadcast** (`/broadcast.html`): pilot tags, clock, timing tower, standings strip, callouts, lineup and results cards for a grid of up to eight feeds. Pick a preset, theme and feed area, with a live preview. A demo race lets you set up OBS scenes without flying.
- **Sponsor logos:** upload PNGs to the SD card and rotate them on the clock, between races or in a corner.
- **Custom overlays:** upload your own overlay pages to the SD card; the gate serves them at `/custom/<name>/`. A starter page shows how to read the race. Uploads and deletes are refused while a race runs. See the custom overlays guide.
- The single-pilot horizontal, vertical and handcam OSDs are unchanged.

## Smaller changes

- The Race tab's nav highlight now always follows the page that is showing.

## For app developers

- Saved races add `heatMs` and `graceMs` when the heat had a time limit.
- `/api/marshal/rssi` and `/api/v1/traces/<timestamp>` serve the same bytes, much faster.
- New endpoints: `/api/sponsors` for broadcast sponsor logos and `/api/overlays` for custom overlays, served at `/custom/<name>/`.

## Install

- **Over the air:** **Firmware & backup > Install Update**, with pre-releases turned on.
- **Web flasher:** choose your board and pre-release mode at [fpvgate.xyz](https://fpvgate.xyz/flasher.html).
- **From 1.7.x:** do a full wired flash. The partition layout changed in 1.8.
- **Back up first:** export your configuration and race history before installing a pre-release.

Boards: FPVGate C5MK AIO (with C5MK 1.3.1 `c5mkaio`), FPVGate Novacore AIO, FPVGate Solo, Seeed XIAO ESP32S3, ESP32-S3 DevKitC-1 and Waveshare ESP32-S3-ETH (with C5MK 1.3.1 `c5zero` for an external C5).
