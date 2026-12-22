# Event Director layouts and workflow

Shipped in FPVGate v1.9.1. Install matching firmware and filesystem (the
in-app updater does both).

## Set up and run an event

Enable Event Mode under **Configuration > User Interface > Race workflow**
(ESP32-C5 receiver required). The Event tab has three
pages: Run event, Pilots & setup, and Results. Beside the page tabs, a bar
shows how many heats have been raced and the **Event** menu holds Restart
event, Export event, Import event, Reload from gate and New event, so they are
in reach from every page.

### Pilots & setup

Setup is split into five sections, listed down the side (across the top on a
phone), so only one is on screen at a time. Each entry shows a short summary,
and a warning mark when something needs attention. The **Step by step / One
page** switch beside the section title puts all five sections on a single
scrolling page with jump links at the top; the choice is remembered in this
browser (and is also under Extras in the display settings).

1. **Presets**: start from a ready-made plan or one you saved (see below).
2. **Pilots**: the roster. Paste one name per line under *Add several pilots
   at once*, or use Import. Each pilot is one row: colour, name, spoken name,
   channel, channel lock and Enter/Exit levels. The lock keeps a pilot on
   their channel: building groups and Reassign channels never move a locked
   pilot, and fill the rest of the group around them. Tick rows (or the header
   box for all) and use **Remove selected** to delete several at once;
   **Clear all pilots** empties the roster. Both ask first, and pilots in the
   running heat cannot be removed.
3. **Race rules**: one card per race format. Pick how a heat is won (first to
   the laps, most laps, fastest lap or best 3 in a row) and the card shows the
   limits that matter for it: a lap target with an optional time limit, or a
   heat length with an optional lap cap. Finish lap grace appears once there
   is a time limit. Switching to a kind of race that needs a limit fills in a
   starting one (3 laps or 2 minutes).
4. **Groups & heats**: three cards.
   - *Build groups and heats* (folds away, open by default): pilots per group,
     grouping method and channel band on one side; rounds per group and the
     order (*Take turns* gives A, B, A, B; *Back-to-back* gives A, A, B, B) on
     the other. The summary line says how many groups and heats it will make.
   - *Groups*: drag a pilot between group cards, or out to *Not in a group*
     and back. A group holds up to eight pilots, the racing group keeps its
     pilots until the race stops, and a channel clash after a move is named so
     it can be fixed. Each card still sets the group's format and channels.
   - *Heat order*: the numbered heats, with **Edit heat order** for the
     drag-and-drop editor. Drag a group into the order, or tap it to add it at
     the end; drop groups onto a Rotate block to cycle them. Drag a block to
     move it, or back to the group list to remove it. Dragging near the top
     or bottom of the window scrolls the page. **Quick fill** replaces the
     order (or the heats after the finished ones) with a ready-made pattern
     for the number of rounds you set: Take turns (A B A B), Back to back
     (A A B B), Snake (A B B A, the order flips every round) or Reverse
     (B A B A). **Running order** at the bottom shows every heat, boxed by
     round or by group, with raced and next heats marked.
5. **Event**: a ready check with counts and any problems, the shared race
   workflow switches, the event file actions and Start over, in two columns.

### Changing the plan mid-event

Heats that are finished, skipped or loaded on the gate are fixed; everything
after them can be changed. Rebuilding groups, applying a preset and editing
the heat order all keep the fixed heats in place, with their groups and
results, and replace only the heats after them. Groups that have raced keep
their names and pilots, so standings stay continuous. The heat order editor
refuses a move that would shift a fixed heat and says why. Pilots added
mid-event join the new groups.

### Start over

**Restart event** clears every result and goes back to heat 1, keeping
pilots, groups, formats and the heat order: use it after a practice run, or to
apply a preset to the whole event. **New event** removes everything. Both ask
first and wait for the race to stop. Race History keeps every saved race
either way; export the event first to keep its results.

### Event presets

A preset sets the race rules, group size, heat order and race workflow, then
builds groups from the pilots already in the event. Pilots are never removed.
Built-in presets: Club race night, Timed practice, Qualifying, Most laps
endurance and Back-to-back heats.

**Save this setup** stores the plan on the gate's SD card. Saved
presets are the same files as the Node Editor's Custom templates, so either
page can use them. **Export this setup as a file** and **Use a preset file** work
without an SD card. Presets that are one rotation or repeat over every group
regroup any roster size; bracket templates from the Node Editor keep their
groups and the roster fills the first stage.

Applied after racing has begun, a preset changes only the heats that have not
been raced (see Changing the plan mid-event). Each card pictures how races are
won and the order the groups fly in.

### Run event

Selecting a scheduled race previews it without retuning the receiver. The
race card shows its state (Up next, Currently loaded, Racing, Completed, Skipped),
the format, and one tile per pilot with their channel. Prepare this race
explicitly loads its pilots, channels and format. Go to Race screen opens the
existing live controls; preparing a race never starts it. Use Skip race to
explicitly omit a race without inventing a result. Skipped races remain
visible and can be selected and prepared later.

**Re-run from here** adds heats to the end of the schedule, starting with the
selected heat and continuing in order, repeated until the number of heats you
choose (up to 50). The new heats are listed before you confirm. Recorded and
skipped heats keep their numbers, so no result is replaced: results always
come from new heats. When the whole schedule is finished, the card offers
**Re-run heats** with a choice of starting heat. This is the way to add more
racing when an event runs faster than expected. In contrast, **Prepare race
again** on a completed heat records a second result for that same heat.

The timing checklist is a manual acknowledgement in this browser, not an RF
health measurement or a gate-side start interlock. A check is invalidated by
changes to the pilot's channel or Enter/Exit levels and resets on page reload.
Check timing in Calibration opens the normal calibration page.

### Results

Results has three views:

- **Standings**: a podium and a table across every race, ranked by best lap
  (the default), best 3 consecutive laps, total laps or Elo.
- **By group**: each pilot's best race in each group, by that group's format.
- **By heat**: every result in schedule order with the top three, a group
  filter, the full table, the **race flow** (each pilot's gap to the leader
  at every lap, as in Race History) and Remove this result.
- **Consistency**: every lap of the event, one row per pilot, most
  consistent first, with each pilot's best lap, median and spread. Laps much
  slower than the field sit at the right edge so one crash does not squash
  the rest.

Every table shows best lap, best 3 and (in Standings) Elo. The printable report
and CSV exports are at the top of the page. The FPVScores export is not on the
page while FPVScores upload is unsupported.

Select a pilot (their podium card, table row or name) to open their page: best lap, best 3 in a row, average
lap, consistency (the spread of their lap times), heats and laps flown, wins
and podiums, and Elo. A chart plots every lap they flew, heat by heat, with the
best one marked; hover a point for its heat, lap and time. Under it, **Heat
to heat** plots the best and average lap in each heat, **Lap time spread**
is a histogram of every lap (a tall, narrow stack is a consistent pilot), and
**Against the field** places their best lap among every pilot's. Below them, a table
lists each heat with their place, result and every lap time. Switch pilot from
the picker, or go back with All results.

## Choose a display

**Configuration > User Interface > Event Director** has three choices, each
shown as a picture:

- **Style**: Club or Node Editor. Club is the page-based setup and run
  screens described above. Node Editor turns the Event tab into a node workspace: add pilots, form
  groups, wire formats and groups into rounds, and watch the heat preview
  update as you rewire. Edits stay a draft until Apply, and you can switch
  back to Club at any time on the same event. Above the canvas,
  **Plan**, **Run** and **Results** switch between the workspace and the
  same Run event and Results pages as Club (Run is where you prepare each
  heat, go to the Race screen, skip or re-run heats and confirm results), and the **Event** menu has Re-run heats, Restart event and
  the event file actions. Pick a heat in the schedule preview to **Re-run
  from here**. **Clear nodes** empties the plan except the pilot roster.
  Loading a template, built-in or from a file, always clears the plan first;
  if the event already has results or a loaded heat, it offers to restart
  the event so the new plan starts at Heat 1.
- **Race-day screen** (Club): Dashboard puts the schedule beside
  the current race. One race at a time gives the current race the full width
  with the heats in a strip below. Classic restores the original single page
  editor with grouping and channel controls at the top, heats, groups and
  standings on the left, pilots on the right and race formats below;
  selecting a heat there loads it, as in the original editor.
- **Extras**: Timing checklist, Standings on the Run page, Tips and
  explanations, and Pilots & setup on one page. Only Standings is on by
  default; turn on Tips for short notes explaining each step. Changing one
  keeps the style and shows Reset to defaults. A browser that used the old
  Guided style opens as Club with its tips and checklist still on.

Preferences apply only to this browser. Preferences saved by earlier
versions are carried over. On a narrow screen the dashboard puts the
schedule below the current race. Storage errors, channel conflicts and
pending result review are always shown, whatever the extras.

In the Node Editor library, **Export event** downloads a JSON file with the
roster, race plan and recorded Event results. **Import event** replaces the
current event. Use Race History to transfer standalone race records.

Under **Custom templates**, save the current plan to the gate's SD card or
export it as a template JSON file. Templates carry formats, groups, heat
order, node layout and race workflow. When you load a saved template or
import a file, the existing roster stays and the plan becomes a draft. Press
**Apply** to save the event. Template files work without an SD card.

Temporary storage-busy responses are retried. A genuine revision conflict
requires an explicit reload so another director's edits are not overwritten.

## Shared race workflow

The Race workflow controls on Pilots & setup are saved in the Event document:

- `schedule.requireReview`: require acknowledgement of each saved race.
- `schedule.auto`: prepare the next heat when a result is confirmed from the
  Event tab. Start remains a separate action.
- `schedule.autoChannels`: assign channels when generating groups. Turning
  it off keeps the pilots' channels for manual review.

New events enable automatic channel assignment and leave review off, so the
Race tab's **Next Heat** loads the next group and clears the previous times.
Until then, the Race tab keeps the finished heat's pilots and times. Browser
display presets leave shared workflow settings in place.

With review enabled, the gate saves the race, records its result, advances
the schedule position and stores `schedule.reviewRaceId`. The gate refuses
another Start until confirmation clears that marker. The
marker survives reopening the browser and rebooting the gate. It also applies
to races loaded outside the schedule. Compatible gate firmware is required
for this protection when browsers are closed.

While a result is waiting, the Race tab button reads **Confirm & Next Heat**.
It lists the result, and on confirmation it runs the same checks as the Event
tab, then loads the next heat. Declining leaves the result pending.

Use Race History / Marshal for lap corrections. Refresh corrected results
copies saved laps into the Event by physical slot while retaining its frozen
pilot mapping. Confirmation checks saved race history again. If laps changed,
the corrected results are shown and require another confirmation. Missing
history or an incomplete slot mapping blocks confirmation. Revision conflicts
retain the draft; export it before explicitly reloading from the gate.

## Editing during a race

You can keep working on the event while a heat is flying: add or rename
pilots, re-seed, change groups and channels, and rearrange upcoming heats,
including in the Node Editor. The status line reads *Race running: changes
apply to upcoming heats and save when it stops.*

The gate does not write the event to flash mid-race, because flash writes
interrupt the C5 receiver's samples. Your edits are held in this browser and
the save indicator shows *Saves when the race stops*. When the race stops and
the gate has recorded the result, the browser takes the gate's updated event
and reapplies your edits on top, so the finished heat's result is kept. If
your edits added a race whose number the gate has since used, it is
renumbered.

These stay blocked until the race stops, because they would disturb the heat
in progress:

- New event, import event and reload from the gate
- Restart, deleting races and **Race now**
- Deleting the group that is racing, or a group that already has results
- Deleting a pilot who is in the running heat

Keep the browser tab that made the edits open until the race stops: held
edits are lost if that tab is closed or reloaded first. Bracket progression
still waits for the race to stop.

## Development checks

`npm test --prefix tests -- --runInBand` runs browser logic and configuration
regressions. `./tests/native/build_event_director.ps1` exercises the real gate
controller, including review blocking, skipped heats and reboot recovery.

`node tools/preview_event_director.cjs` serves a local UI sandbox at
http://127.0.0.1:8099 using the production Event scripts and an in-memory demo.
Add `--results` to start part-way through the day with three finished heats.
It does not emulate RF, live race controls, calibration or persistent storage.
Restarting discards the demo event. Physical RF accuracy and overnight
qualification remain separate from these UI checks.

## Bench verification, 26 October 2026

The attached C5MK AIO was updated over USB networking with matching app and
filesystem. A race driven by manual gate passes stopped at its lap target,
saved one Event result and held Group A for review. Another Start was rejected.
The production browser then confirmed the saved result and prepared Group B
without starting it. Desktop and 390px mobile views rendered with no page
JavaScript errors or horizontal overflow. The test race was removed and the
original configuration was read back and compared after restoration.

This validates the control/UI path on one board with manual passes; it does
not establish physical RF detection accuracy, multi-transmitter operation or
overnight stability. (This bench record predates the v1.9.1 release.)

Final checks: 139 automated tests pass, the native Event controller harness
passes, and three concurrent loads fetched all 39 of 39 startup assets
completely. The device self-test reported 16 passes and two expected skips
(the unused RX5808 and absent SD card). The final UI asset served by the board
was compared by SHA-256 with its source.
