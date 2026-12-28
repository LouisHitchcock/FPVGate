# Calibration and timing guide (FPVGate v1.9.1)

Good calibration is the difference between perfect laps and missed or doubled
laps. This guide explains what the two thresholds mean, how FPVGate picks the
exact lap time, and how to calibrate an RX5808/Novacore gate and an ESP32-C5
multi-pilot gate. It ends with the Visual Marshal feedback loop and field
troubleshooting.

- [Enter, Exit and the timing point](#enter-exit-and-the-timing-point)
- [Before you calibrate](#before-you-calibrate)
- [RX5808 / Novacore](#rx5808--novacore)
- [ESP32-C5 multi-pilot](#esp32-c5-multi-pilot)
- [Live mid-race editing (C5)](#live-mid-race-editing-c5)
- [Visual Marshal feedback loop](#visual-marshal-feedback-loop)
- [Field troubleshooting](#field-troubleshooting)

## Enter, Exit and the timing point

FPVGate measures the **signal strength (RSSI)** of each quad's video
transmitter. As a quad approaches the gate the RSSI rises, peaks when it is
closest, and falls as it flies away.

- **Enter RSSI**: when the signal rises above Enter, a crossing starts.
- **Exit RSSI**: when the signal falls below Exit, the crossing ends.
- **Hysteresis**: Exit sits *below* Enter. The gap means a signal that
  wobbles around one level cannot start and end several crossings in a row.
  Without it, one noisy pass could be counted twice.
- **Noise floor**: the RSSI with the quad far away. Enter must be well above
  it; Exit should also be above it, or the crossing never ends.

The lap is **not** timed when the signal crosses Enter. It is timed at the
**peak**, the moment the quad was closest to the gate:

| Receiver | Timing point | Pass ends |
| --- | --- | --- |
| **ESP32-C5** | **Peak midpoint**: halfway between the first and last samples at the highest filtered value, exactly as RotorHazard nodes and its Marshal recalculation do. Each sample carries the C5's own timestamp, so network or UART delay does not affect the time. | After the RSSI has stayed below Exit for **300 ms** (a re-entry inside that window is the same pass). |
| **RX5808 / Novacore** | The first sample at the highest filtered RSSI between Enter and a confirmed Exit. | When two consecutive samples are below Exit. Entry needs 4 consecutive samples at or above Enter. |

Other rules every receiver applies:

- **Gate 1** is the time from the race start to the first pass. Laps then run
  pass to pass. Gate 1 never counts towards the lap limit.
- A pass sooner than **Minimum Lap Time** after the previous one is ignored.
- RX5808/Novacore only: the first crossing (Gate 1) may use a slightly relaxed
  threshold (Exit + 4) so a very high Enter does not lose the first pass; a
  peak must also be at least 5 above Exit (3 for Gate 1); and if the signal
  stays above Enter for more than 3 seconds the detector resets (drifting
  noise ceiling).

## Before you calibrate

1. Mount the gate where you will race, with the antenna you will race with.
2. Set every VTX to its **race power**. 25 mW and 400 mW produce very
   different RSSI; calibrate with the power you fly.
3. Set the correct **channel** for every pilot (RX5808: **Configuration >
   Pilot & channel**; C5: the Calibration tab or the 8-pilot board).
4. Keep other quads powered off or far away while the empty gate is measured.
5. Recalibrate after changing antenna, VTX power, location or (on a C5)
   receiver firmware.

## RX5808 / Novacore

Open the **Calibration** tab. You'll see Channel Selection, the **Live RSSI
Signal** chart and **Detection Thresholds**.

### Guided Wizard

The wizard is refused while a race is running.

1. Press **Wizard**. **Ambient noise** (5 s): keep the area clear of drones.
2. **Recording**: fly through the gate **3 or more times** with clear peaks,
   then press **Stop Recording**. It stops by itself after 100 seconds.
3. The wizard finds the peaks automatically (local maxima at least 2 s apart,
   above the noise ceiling). If it finds fewer than 3, it switches to
   **Mark Lap Peaks**: click the highest point of each pass on the chart
   (**Undo Last**, then **Calculate Thresholds**).
4. **Calibration Results** shows Enter RSSI, Exit RSSI, Min Lap Time, Peaks
   Detected, Noise Ceiling and Avg Peak. The suggestion is:
   - Noise Ceiling = 95th percentile of the ambient samples
   - Enter = Noise Ceiling + 60 % of (Avg Peak - Noise Ceiling)
   - Exit = Noise Ceiling + 30 % of (Avg Peak - Noise Ceiling)
   - Enter and Exit are never below 50, and Enter is always at least 5 above
     Exit. If that puts Enter above your passes, the wizard says the signal is
     too weak: record again closer to the gate.
   - Min Lap Time = 70 % of the shortest gap between peaks (1-5 s). Raise it by
     hand if your laps are much longer and one pass is counted twice.

### Ignore Regions and editable results

On the results chart, **drag** across a section to ignore it (a crash, a
hover, another quad); **right-click** a region to remove it. Thresholds
recalculate without that data. At least 3 peaks must remain, otherwise you'll
see *Not enough peaks!* and can **Re-record**. Every result field is editable
before you press **Apply All**. Then press **Save Thresholds** and fly a test
race.

### Manual sliders

Drag **Enter RSSI** ("trigger when signal rises above this") and **Exit RSSI**
("reset when signal drops below this") while watching live passes. Rules of
thumb:

- Enter: below the *weakest* real pass peak, clearly above the noise.
- Exit: below Enter (start with a gap of 10-20 % of the peak height) and above
  the noise floor.
- Defaults are Enter 72 / Exit 68: almost always too close for a real track.

### Auto-Threshold (Rolling Baseline): not active in v1.9.1

The configuration has two stored fields, `autoThresholdEnabled` (default 0) and
`autoThresholdOffset`, and they appear in the config JSON and backups.
**The v1.9.1 lap detector does not read them, and there is no UI control.**
Turning them on via the API has no effect on detection. Use the Wizard or the
manual sliders.

### Novacore filters

With **Receiver Module = Novacore**, tune the filter chain under
**Configuration > Receiver & battery > Signal Filtering** (Kalman strength,
Median-of-3, Moving Average, EMA alpha, Step Limiter). More filtering = smoother
but later peaks. Recalibrate after changing filters. See the
[Settings reference](SETTINGS_REFERENCE.md#receiver--battery).

## ESP32-C5 multi-pilot

Select **ESP32-C5 Multi-Pilot** in **Configuration > Receiver & battery**
(fixed on the C5MK AIO), save, then open **Calibration**. The status line
should read *C5 online · scanning N pilots* within a few seconds. Wiring and
firmware: [C5 multi-pilot guide](C5_MULTI_PILOT.md).

### 1. Channels: the 8-Pilot Pit-Board

Set up channels on **Configuration > Pilot & channel** (the 8-pilot board) or
directly on the Calibration card:

- **Raceband 8P** (R1-R8) is the best multi-pilot plan: 37 MHz spacing.
- **IMD6 (6P)** and **4P Spaced** give more separation for fewer pilots.
- Name each pilot, set **Phonetic (TTS)**, a colour, and tick **Race** for
  everyone who is racing.

### 2. Receiver Tuning waterfall

**Configuration > Receiver Tuning** shows a live spectrum and waterfall for
every pilot slot. Use it to confirm each VTX is on the channel you think,
to spot a pilot bleeding into a neighbour, and to check that nothing clips.

### 4. Auto-Calibrate with preview-before-save

1. Press **Auto-calibrate**. *Measuring the empty gate (5 s): keep every quad
   away…*
2. *Fly at least three separate passes per pilot, then calculate.* All tuned
   pilots can fly at the same time.
3. Press **Calculate thresholds**. A preview lists each pilot's suggestion
   (or *N passes · no suggestion* when it found fewer than 3 distinct passes).
4. Review, then **Apply suggestions**. Nothing is saved until you apply.
   Pilots without a clear suggestion keep their existing thresholds.

How the suggestion is made, per pilot: floor = median of the empty-gate
samples; noise = their 95th percentile; peak = 25th percentile of the pass
peaks; Enter = max(noise + 8, floor + 55 % of the range); Exit = max(noise + 3,
floor + 25 % of the range). A suggestion is only offered if re-detecting with
it gives exactly the same number of passes.

### 5. Fine-tune by hand

Click a pilot card, then drag its **Enter** / **Exit** lines on the chart or
use the sliders (Enter 1-255, Exit 0-254; Enter must be above Exit). Tick
*All thresholds* to compare pilots. Changes save automatically (*Synced ✓*).

## Live mid-race editing (C5)

New in v1.9.1: you no longer have to stop a race to fix a pilot whose
thresholds are wrong.

- While a race runs, the Calibration card shows **Live Edit (saves on stop)**.
- Edit any pilot's **Enter / Exit RSSI**, **Pilot Name**, and the race's
  **Min Lap (s)** (0.5-60 s). Changes apply **immediately** in RAM and on the
  C5 receiver. Saving to flash/NVS is **deferred until Stop**, so storage
  never stalls the race.
- To recalculate from the RSSI trace, stop and save the race, then open it in
  Visual Marshal. Older clients calling `POST /api/c5/race/recalculate` receive
  a conflict response.
- **Discard** a false or short lap with the **✕** next to it in the live race
  table (see [Discarding a lap](#discarding-a-lap)).
- **Click** a pilot's name on the Race screen (the lap table header or the
  standings) to open Visual Marshal on that pilot. During the race it opens
  the race so far; once the race has stopped it opens the saved race, so a
  race director can marshal a heat before pressing Next Heat. Double-clicking
  a lap column also opens the live editor. On a timed heat the chart marks
  where the time ran out (**Time up**), shades the overtime and draws a dashed
  line where the finish lap grace ends. Move, add or discard crossings, adjust
  Min Lap, refresh the trace, and **Save Changes** to replace that race's
  live laps (`POST /api/c5/race/setLaps`). The editor saves against the lap
  revision from `GET /api/c5/race`. If a crossing or another edit supersedes
  that revision, reopen the editor or edit the saved race. Once practice
  rolls its buffer, edit the saved session instead.
- Channels and which pilots race stay **locked** during a race.

### Discarding a lap

New in v1.9.1, and the same idea as RotorHazard's discard: a false or short
lap is kept on record but stops counting, so you can change your mind later.

- In the live race table, press **✕** next to the lap. It drops out of the lap
  count and the numbering, and its time folds into the next counted lap. The
  discarded time stays visible, struck through, under the lap it folded into.
- Press **Restore** on a discarded line to count it again.
- Discards made before the race is saved are kept with it. History, the race
  analysis and Visual Marshal show them as discarded rather than losing them.
- After the race, discard or restore laps in Visual Marshal or the race
  editor (see below).

The gate does this with `POST /api/c5/discardLap?pilot=0..7&index=N&discard=1|0`,
where `index` counts every recorded pass, discarded or not. It answers 409
when no C5 race is running. `GET /api/c5/race` adds `rawLaps` and `discarded`
for each pilot once a lap has been discarded.

Discard is available on the ESP32-C5 receiver. Saving the live Visual Marshal
(**Save Changes** mid-race) writes the counted laps only, so discards made
before that point become permanent.

## Visual Marshal feedback loop

Every saved C5 race with an SD card stores all eight RSSI channels. Use them to
improve your thresholds for next time:

1. Open **Race History**, pick a race and choose **Marshal** (races without a
   trace show **Edit**).
2. Select the pilot. The chart shows the RSSI trace, Enter/Exit lines and a
   marker per crossing. *Show all channel traces* overlays the other slots for
   reference.
3. Adjust **Enter RSSI**, **Exit RSSI** and **Min Lap (s)**, then press
   **Recalculate Laps** to preview the laps those values would have produced.
   These preview fields do not change the device on their own.
4. Fix individual crossings (move, add, **Discard Selected** / **Restore
   Selected**, or **Delete Selected**) and **Save Changes** to correct
   the saved race. A discarded pass stays on the chart as a dashed grey
   marker and is saved with the race; a deleted pass is gone.
5. When the preview looks right, press **Apply to Current Pilot** to save the
   Enter/Exit values to the matching pilot **and channel** in the current C5
   setup. Saved lap results are changed separately (step 4).

Review graphs are ~20 ms peak-held samples, not the full-rate detector input,
so a recalculated time can differ slightly from the live one.

## Field troubleshooting

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| **Double laps** | Exit too close to Enter; Min Lap Time too short; multipath | Widen the Enter-Exit gap, raise Min Lap Time to ~70 % of your fastest lap, check for reflections |
| **Missed laps** | Enter above some pass peaks (high or wide passes) | Lower Enter to below the weakest real peak; re-run the wizard with representative passes |
| **Laps while the quad sits on the pad** | Enter below the noise/near-field level | Raise Enter; move the pad away from the gate; never calibrate with a quad parked next to the gate |
| **Indoor multipath** (walls, metal, ceilings) | Reflections create several peaks per pass | Widen hysteresis, raise Min Lap Time, mount the antenna low and facing the opening, away from metal |
| **Close fly-bys vs high passes** | Peak height varies a lot by line | Calibrate with *both* kinds of pass; set Enter below the weaker one |
| **VTX power 25 mW vs 200 mW+** | High power raises the whole curve and the near-field floor | Calibrate at race power; with 200 mW+ indoors raise Enter and Exit or move the gate further from the pits |
| **One pilot triggers another's laps** (C5) | Neighbouring channels, strong near-field signal | Use Raceband / IMD6, raise that pilot's Enter, check Receiver Tuning |
| **Antenna placement** | Gate antenna pointing along the track or blocked | Point it across the gate opening, keep it clear of the frame and cables, same placement every session |
| **No suggestion after Auto-calibrate** | Fewer than 3 distinct passes, or passes not clear of the noise | Fly 3+ separate passes per pilot, closer to the gate, then calculate again |

More: [Troubleshooting](TROUBLESHOOTING.md#calibration),
[Settings reference](SETTINGS_REFERENCE.md#calibration-tab).
