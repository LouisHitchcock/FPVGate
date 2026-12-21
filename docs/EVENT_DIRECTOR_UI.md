# Event Director layouts and workflow

Shipped in FPVGate v1.9.1. Install matching firmware and filesystem (the
in-app updater does both).

## Set up and run an event

Enable Event Mode under **Configuration > User Interface > Race workflow**
(ESP32-C5 receiver required). The Event tab has three
pages: Run event, Pilots & setup, and Results.

Guided setup walks through pilots, race rules, groups and a schedule preview.
Paste one pilot name per line or use the existing roster import. Choose the
number flying together, a channel band and rounds per group. One round gives
each group one race. Rebuilding replaces the schedule after confirmation;
existing results are retained. Review group membership and channels afterwards.

Selecting a scheduled race previews it without retuning the receiver. Prepare
this race explicitly loads its pilots, channels and format. Continue to Race
screen opens the existing live controls; preparing a race never starts it.
Use Skip race to explicitly omit a race without inventing a result. Skipped
races remain visible and can be selected and prepared later.

The timing checklist is a manual acknowledgement in this browser, not an RF
health measurement or a gate-side start interlock. A check is invalidated by
changes to the pilot's channel or Enter/Exit levels and resets on page reload.
Check timing in Calibration opens the normal calibration page.

## Choose a display

**Configuration > User Interface > Event Director** offers Guided, Club,
**Node Editor** and Custom. Node Editor turns the Event tab into a node
workspace: add pilots, form groups, wire formats and groups into rounds, and
watch the heat preview update as you rewire. Edits stay a draft until Apply,
and you can switch back to Guided or Club at any time on the same event.
Guided enables the setup wizard, explanations and timing checklist. Club uses
the schedule dashboard with fewer prompts. Changing an individual preference
selects Custom. Reset to preset restores the selected preset, or Guided when
Custom is selected. Preferences apply only to this browser.

In the Node Editor library, **Export event** downloads a JSON file with the
roster, race plan and recorded Event results. **Import event** replaces the
current event. Use Race History to transfer standalone race records.

Under **Custom templates**, save the current plan to the gate's SD card or
export it as a template JSON file. Templates carry formats, groups, heat order
and node layout. When you load a saved template or import a file, the existing
roster stays and the plan becomes a draft. Press **Apply** to save the event.
Template files work without an SD card.

Saved templates live in `/event-templates/` on the card, up to 50 files of
64 KB each. Apps can use `GET /api/event-templates` (list as `{"templates":[...]}`,
or one template with `?name=`), `POST /api/event-templates?name=` with the
template JSON as the body, and `DELETE /api/event-templates?name=`. Names are
1 to 40 letters, numbers, spaces, `-` or `_`. Without a card the gate returns
503; saving or deleting during a race returns 409.

Layout can be Auto, Schedule dashboard, One race at a time, or Full page
(original layout). Full page restores the single editor with grouping/channel
controls at the top, heats/groups/standings on the left, pilots on the right
and race formats below. Selecting a heat in this view loads it, as in the
original editor. Pending result review and shared workflow controls remain
available. Switching back restores the guided/dashboard presentation without
changing the Event. The choice is remembered in this browser.

Auto moves the
schedule below the current race on a narrow screen. The focused layout uses
that order at every size. Hide the full schedule for a current-race-only view.
Upcoming pilots, standings, detailed statistics and advanced schedule tools
can be shown independently. Setup and Results remain available in every view.
Storage errors, channel conflicts and pending result review cannot be hidden
by turning off explanations or standings.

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
