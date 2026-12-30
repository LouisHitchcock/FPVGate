#include "c5racecontrol.h"
#include "trackmanager.h"
#include <algorithm>
#include <time.h>
#include <cstdio>

void C5RaceControl::begin(Config* config, LapTimer* timer, C5MultiPilot* detector, RaceHistory* history) {
    config_ = config;
    timer_ = timer;
    detector_ = detector;
    history_ = history;
}

C5RaceControl::Status C5RaceControl::status() {
    portENTER_CRITICAL(&mux_);
    Status result = status_;
    result.eventManaged = events_ != nullptr;
    portEXIT_CRITICAL(&mux_);
    return result;
}

bool C5RaceControl::requestStart(uint32_t timestamp) {
    if (!config_ || config_->getReceiverRadio() != 2) return false;
    // Every configured lap must fit, including Gate 1.
    const bool eventStart = events_ && config_->getEventMode();
    if (!eventStart && config_->getMaxLaps() >= C5MultiPilot::MAX_RACE_LAPS) return false;
    bool racer = false;
    for (uint8_t i = 0; i < 8; ++i)
        racer |= config_->getC5Frequency(i) && ((config_->getC5RaceMask() >> i) & 1);
    if (!eventStart && !racer) return false;
    portENTER_CRITICAL(&mux_);
    const bool accepted = !status_.running && !status_.busy && !status_.saveFailed;
    if (accepted) {
        status_ = {};
        status_.busy = true;
        command_ = Command::Start;
        requestedTimestamp_ = timestamp;
    }
    portEXIT_CRITICAL(&mux_);
    return accepted;
}

bool C5RaceControl::requestStartAfterCountdown(uint32_t timestamp) {
    if (!config_) return false;
    if (config_->getPracticeMode() != 0) return requestStart(timestamp);
    const uint32_t deadline = millis() + (config_->getRaceCountdownMode() == 0
        ? 5000u + (uint32_t)random(0, 4001) : 10600u);
    portENTER_CRITICAL(&mux_);
    const bool accepted = !status_.running && !status_.busy && !status_.saveFailed;
    if (accepted) {
        countdownRequested_ = true;
        countdownActive_ = true;
        countdownLcdOwned_ = false;
        // As requestStart(): the last race's timestamp would make Stop ignore
        // the countdown, and its roster would pass for the coming race's.
        status_ = {};
        status_.busy = true;
        requestedTimestamp_ = timestamp;
        countdownUntilMs_ = deadline;
        event_ = "starting";
    }
    portEXIT_CRITICAL(&mux_);
    return accepted;
}

bool C5RaceControl::requestLcdCountdownStart(uint32_t timestamp) {
    if (!config_ || config_->getReceiverRadio() != 2) return false;
    const bool eventStart = events_ && config_->getEventMode();
    if (!eventStart && config_->getMaxLaps() >= C5MultiPilot::MAX_RACE_LAPS) return false;
    bool racer = false;
    for (uint8_t i = 0; i < 8; ++i)
        racer |= config_->getC5Frequency(i) && ((config_->getC5RaceMask() >> i) & 1);
    if (!eventStart && !racer) return false;
    portENTER_CRITICAL(&mux_);
    const bool accepted = !status_.running && !status_.busy && !status_.saveFailed;
    if (accepted) {
        status_ = {};
        status_.busy = true;
        countdownRequested_ = false;   // LCD is already showing its own countdown
        countdownActive_ = true;
        countdownLcdOwned_ = true;
        requestedTimestamp_ = timestamp;
        // Safety ceiling only: completeCountdownStart() moves the deadline to
        // now when the LCD reaches GO; this deadline cancels a lost countdown.
        countdownUntilMs_ = millis() + 13000u;
        event_ = "starting";
    }
    portEXIT_CRITICAL(&mux_);
    return accepted;
}

bool C5RaceControl::cancelCountdown() {
    portENTER_CRITICAL(&mux_);
    const bool accepted = countdownActive_ && !status_.running;
    if (accepted) {
        countdownActive_ = false;
        countdownRequested_ = false;
        countdownLcdOwned_ = false;
        stopAfterStart_ = false;
        status_.busy = false;
        event_ = "cancelled";
    }
    portEXIT_CRITICAL(&mux_);
    return accepted;
}

bool C5RaceControl::consumeCountdownRequest() {
    portENTER_CRITICAL(&mux_);
    const bool requested = countdownRequested_;
    countdownRequested_ = false;
    portEXIT_CRITICAL(&mux_);
    return requested;
}

bool C5RaceControl::completeCountdownStart() {
    portENTER_CRITICAL(&mux_);
    const bool accepted = countdownActive_ && !status_.running && status_.busy && !status_.saveFailed;
    if (accepted) {
        countdownUntilMs_ = millis();
        countdownLcdOwned_ = false;   // countdown confirmed: start on the next update()
    }
    portEXIT_CRITICAL(&mux_);
    return accepted;
}

bool C5RaceControl::requestStop() {
    portENTER_CRITICAL(&mux_);
    // A repeated stop is harmless, including while the first is being saved.
    if (!status_.busy && (status_.running || status_.saveFailed)) {
        status_.busy = true;
        command_ = Command::Stop;
    } else if (status_.busy && !status_.running && !status_.timestamp) {
        stopAfterStart_ = true;
    }
    portEXIT_CRITICAL(&mux_);
    return true;
}

bool C5RaceControl::requestClear() {
    portENTER_CRITICAL(&mux_);
    const bool accepted = !status_.running && !status_.busy && !status_.saveFailed;
    if (accepted) {
        status_.busy = true;
        command_ = Command::Clear;
    }
    portEXIT_CRITICAL(&mux_);
    return accepted;
}

bool C5RaceControl::requestDiscard() {
    portENTER_CRITICAL(&mux_);
    const bool accepted = !status_.running && !status_.busy;
    if (accepted) {
        status_.busy = true;
        command_ = Command::Discard;
    }
    portEXIT_CRITICAL(&mux_);
    return accepted;
}

bool C5RaceControl::requestSavePractice() {
    portENTER_CRITICAL(&mux_);
    const bool accepted = !status_.running && !status_.busy && status_.practiceUnsaved;
    if (accepted) {
        status_.busy = true;
        command_ = Command::SavePractice;
    }
    portEXIT_CRITICAL(&mux_);
    return accepted;
}

bool C5RaceControl::requestSyncRoster() {
    portENTER_CRITICAL(&mux_);
    const bool accepted = status_.running;
    if (accepted) syncRosterRequested_ = true;
    portEXIT_CRITICAL(&mux_);
    return accepted;
}

bool C5RaceControl::consumeSyncNotice() {
    portENTER_CRITICAL(&mux_);
    const bool pending = syncNoticePending_;
    syncNoticePending_ = false;
    portEXIT_CRITICAL(&mux_);
    return pending;
}

void C5RaceControl::update() {
    const uint32_t now = millis();
    Command command;
    uint32_t timestamp;
    portENTER_CRITICAL(&mux_);
    if (countdownActive_) {
        if ((int32_t)(now - countdownUntilMs_) < 0) {
            portEXIT_CRITICAL(&mux_);
            return;
        }
        countdownActive_ = false;
        countdownRequested_ = false;
        const bool lcdOwned = countdownLcdOwned_;
        countdownLcdOwned_ = false;
        if (lcdOwned) {
            // The LCD never reached GO (hung): free the gate instead of
            // starting a race nobody confirmed.
            status_ = {};
            status_.error = "Start was not confirmed";
            stopAfterStart_ = false;
            event_ = "startFailed";
            portEXIT_CRITICAL(&mux_);
            return;
        }
        command_ = Command::Start;
    }
    command = command_;
    timestamp = requestedTimestamp_;
    command_ = Command::None;
    portEXIT_CRITICAL(&mux_);
    if (command == Command::Clear || command == Command::Discard) {
        if (command == Command::Discard || (practiceMode_ && !historySaved_)) {
            if (events_ && command == Command::Discard) events_->cancel();
            if (timer_) timer_->discardRssiPending();
        }
        detector_->clear();
        race_ = {};
        historySaved_ = false;
        practiceMode_ = false;
        portENTER_CRITICAL(&mux_);
        status_ = {};
        event_ = "cleared";
        portEXIT_CRITICAL(&mux_);
    } else if (command == Command::Start) start(timestamp);
    else if (command == Command::Stop) {
        if (status().running) finish("manual");
        else save();
    } else if (command == Command::SavePractice) {
        save();
    }
    portENTER_CRITICAL(&mux_);
    const bool stopAfterStart = stopAfterStart_;
    stopAfterStart_ = false;
    const bool syncRoster = syncRosterRequested_;
    syncRosterRequested_ = false;
    portEXIT_CRITICAL(&mux_);
    if (syncRoster && status().running) syncLiveRoster();
    if (stopAfterStart && status().running) finish("manual");
    if (status().running) {
        const uint32_t elapsed = millis() - timer_->getRaceStartMs();
        // Allow an in-window peak to close through the detector's merge and
        // filter delay. New peaks past the sample-clock cutoff cannot score.
        const uint32_t drainMs = C5MultiPilot::PASS_MERGE_MS + C5MultiPilot::medianWindowMs() + 100;
        if (detector_->allFinished()) finish(detector_->finishedInGrace() ? "heatTime" : "maxLaps");
        else if (detector_->lapCapacityReached()) finish("lapCapacity");
        else if (heatMs_ && elapsed >= heatMs_ + graceMs_ + drainMs) finish("heatTime");
    }
}

void C5RaceControl::start(uint32_t timestamp) {
    race_ = {};
    // Preserve chronological, collision-free IDs even without an RTC/browser.
    lastTimestamp_ = std::max(lastTimestamp_, history_->latestTimestamp());
    const time_t wall = time(nullptr);
    if (!timestamp) timestamp = wall > 0 ? (uint32_t)wall : millis() / 1000u;
    if (practiceMode_ && !historySaved_ && timer_) timer_->discardRssiPending();
    race_.timestamp = lastTimestamp_ = std::max(timestamp, lastTimestamp_ + 1);
    historySaved_ = false;
    practiceMode_ = config_->getPracticeMode() != 0;
    // Bind identities and rules to the loaded heat before starting the timer.
    if (events_ && !events_->prepare(race_)) {
        portENTER_CRITICAL(&mux_);
        status_ = {};
        status_.error = events_->error();
        event_ = "startFailed";
        portEXIT_CRITICAL(&mux_);
        return;
    }
    // A loaded Event heat may restore a different roster after reboot. Check
    // the resulting live settings, not just the pre-prepare browser settings.
    bool racer = false;
    for (uint8_t i = 0; i < 8; ++i)
        racer |= config_->getC5Frequency(i) && ((config_->getC5RaceMask() >> i) & 1);
    if (!racer || (!practiceMode_ && config_->getMaxLaps() >= C5MultiPilot::MAX_RACE_LAPS)) {
        const bool cancelled = !events_ || events_->cancel();
        portENTER_CRITICAL(&mux_);
        status_ = {};
        status_.saveFailed = status_.eventFailed = !cancelled;
        status_.error = cancelled ? "No racing pilots or invalid lap limit" : events_->error();
        event_ = "startFailed";
        portEXIT_CRITICAL(&mux_);
        return;
    }
    // Serialize against an in-progress background save, and persist changed
    // heat settings while sampling is still allowed to pause, before timing.
    if (!config_->write()) {
        const bool cancelled = !events_ || events_->cancel();
        portENTER_CRITICAL(&mux_);
        status_ = {};
        status_.saveFailed = status_.eventFailed = !cancelled;
        status_.error = cancelled ? "Configuration could not be saved; retry Start" : events_->error();
        event_ = "startFailed";
        portEXIT_CRITICAL(&mux_);
        return;
    }
    race_.minLapMs = config_->getMinLapMs();
    race_.syncMode = 3;
    heatMs_ = practiceMode_ ? 0u : (uint32_t)config_->getMaxHeatTime30s() * 30000u;
    graceMs_ = heatMs_ ? (uint32_t)config_->getFinishGraceS() * 1000u : 0u;
    race_.heatMs = heatMs_;
    race_.graceMs = graceMs_;
    const Track track = timer_->getSelectedTrack();
    race_.trackId = track.trackId;
    race_.trackName = track.name;
    trackLength_ = track.distance;
    for (uint8_t i = 0; i < 8; ++i) {
        if (!config_->getC5Frequency(i) || !((config_->getC5RaceMask() >> i) & 1)) continue;
        PilotData pilot = {};
        pilot.slot = i;
        pilot.name = config_->getC5PilotName(i);
        if (!pilot.name.length()) pilot.name = String("Pilot ") + String(i + 1);
        pilot.callsign = config_->getC5PilotPhonetic(i);
        pilot.color = config_->getC5PilotColor(i);
        pilot.frequency = config_->getC5Frequency(i);
        pilot.enter = config_->getC5EnterRssi(i);
        pilot.exit = config_->getC5ExitRssi(i);
        race_.pilots.push_back(pilot);
    }
    timer_->start();
    detector_->start(timer_->getRaceStartMs(), heatMs_, graceMs_);
    Status started;
    started.running = true;
    started.practiceMode = practiceMode_;
    started.timestamp = race_.timestamp;
    for (const auto& pilot : race_.pilots) {
        auto& identity = started.roster[pilot.slot];
        std::snprintf(identity.name, sizeof(identity.name), "%s", pilot.name.c_str());
        std::snprintf(identity.phonetic, sizeof(identity.phonetic), "%s", pilot.callsign.c_str());
        identity.color = pilot.color;
        identity.frequency = pilot.frequency;
    }
    portENTER_CRITICAL(&mux_);
    status_ = started;
    event_ = "started";
    portEXIT_CRITICAL(&mux_);
}

void C5RaceControl::syncLiveRoster() {
    if (!config_ || !detector_) return;
    race_.minLapMs = config_->getMinLapMs();
    uint32_t tmpLaps[C5MultiPilot::MAX_RACE_LAPS];
    // Refresh existing pilots; drop unchecked ones only if they have 0 laps.
    for (auto it = race_.pilots.begin(); it != race_.pilots.end(); ) {
        const uint8_t s = it->slot;
        const bool active = s < 8 && config_->getC5Frequency(s) && ((config_->getC5RaceMask() >> s) & 1);
        const uint8_t n = s < 8 ? detector_->copyLaps(s, tmpLaps, C5MultiPilot::MAX_RACE_LAPS) : 0;
        if (!active && n == 0) {
            it = race_.pilots.erase(it);
            continue;
        }
        if (s < 8) {
            String nm = config_->getC5PilotName(s);
            if (!nm.length()) nm = String("Pilot ") + String(s + 1);
            it->name = nm;
            it->callsign = config_->getC5PilotPhonetic(s);
            it->color = config_->getC5PilotColor(s);
            if (config_->getC5Frequency(s)) it->frequency = config_->getC5Frequency(s);
            it->enter = config_->getC5EnterRssi(s);
            it->exit = config_->getC5ExitRssi(s);
        }
        ++it;
    }
    // Append newly enabled racing slots.
    for (uint8_t i = 0; i < 8; ++i) {
        if (!config_->getC5Frequency(i) || !((config_->getC5RaceMask() >> i) & 1)) continue;
        bool exists = false;
        for (const auto& p : race_.pilots) {
            if (p.slot == i) { exists = true; break; }
        }
        if (exists) continue;
        PilotData pilot = {};
        pilot.slot = i;
        pilot.name = config_->getC5PilotName(i);
        if (!pilot.name.length()) pilot.name = String("Pilot ") + String(i + 1);
        pilot.callsign = config_->getC5PilotPhonetic(i);
        pilot.color = config_->getC5PilotColor(i);
        pilot.frequency = config_->getC5Frequency(i);
        pilot.enter = config_->getC5EnterRssi(i);
        pilot.exit = config_->getC5ExitRssi(i);
        race_.pilots.push_back(pilot);
    }
    PilotIdentity freshRoster[8] = {};
    for (const auto& pilot : race_.pilots) {
        if (pilot.slot >= 8) continue;
        auto& identity = freshRoster[pilot.slot];
        std::snprintf(identity.name, sizeof(identity.name), "%s", pilot.name.c_str());
        std::snprintf(identity.phonetic, sizeof(identity.phonetic), "%s", pilot.callsign.c_str());
        identity.color = pilot.color;
        identity.frequency = pilot.frequency;
    }
    portENTER_CRITICAL(&mux_);
    if (status_.running) {
        for (uint8_t i = 0; i < 8; ++i) status_.roster[i] = freshRoster[i];
        syncNoticePending_ = true;
    }
    portEXIT_CRITICAL(&mux_);
}

void C5RaceControl::finish(const char* reason) {
    portENTER_CRITICAL(&mux_);
    status_.running = false;
    status_.busy = true;
    status_.reason = reason;
    event_ = "stopped";
    portEXIT_CRITICAL(&mux_);
    // Stop detection before taking the snapshot or doing any storage work.
    detector_->stop();
    uint32_t laps[C5MultiPilot::MAX_RACE_LAPS];
    PilotData* leader = nullptr;
    uint64_t leaderTotal = 0;
    for (auto& pilot : race_.pilots) {
        const uint8_t n = detector_->copyLaps(pilot.slot, laps, C5MultiPilot::MAX_RACE_LAPS);
        pilot.lapTimes.assign(laps, laps + n);
        // Keep the passes the marshal discarded, as times from the start.
        {
            uint32_t raw[C5MultiPilot::MAX_RACE_LAPS];
            uint64_t discarded = 0;
            const uint8_t rawN = detector_->copyRawLaps(pilot.slot, raw, C5MultiPilot::MAX_RACE_LAPS, &discarded);
            pilot.discardedPasses.clear();
            uint32_t at = 0;
            for (uint8_t k = 0; k < rawN; ++k) {
                at += raw[k];
                if ((discarded >> k) & 1) pilot.discardedPasses.push_back(at);
            }
        }
        uint64_t total = 0;
        for (uint8_t k = 0; k < n; ++k) {
            total += laps[k];
            if (k && (!pilot.fastestLap || laps[k] < pilot.fastestLap)) pilot.fastestLap = laps[k];
        }
        const uint32_t detBest = detector_->bestLapMs(pilot.slot);
        if (detBest && (!pilot.fastestLap || detBest < pilot.fastestLap)) pilot.fastestLap = detBest;
        if (!leader || n > leader->lapTimes.size() || (n == leader->lapTimes.size() && total < leaderTotal)) {
            leader = &pilot;
            leaderTotal = total;
        }
    }
    if (leader) {
        race_.lapTimes = leader->lapTimes;
        race_.pilotName = leader->name;
        race_.pilotCallsign = leader->callsign;
        race_.frequency = leader->frequency;
        race_.fastestLap = leader->fastestLap;
        std::vector<uint32_t> sorted;
        if (race_.lapTimes.size() > 1) sorted.assign(race_.lapTimes.begin() + 1, race_.lapTimes.end());
        std::sort(sorted.begin(), sorted.end());
        if (!sorted.empty()) {
            const size_t mid = sorted.size() / 2;
            race_.medianLap = sorted.size() % 2 ? sorted[mid] : ((uint64_t)sorted[mid - 1] + sorted[mid]) / 2;
        }
        if (sorted.size() >= 3) race_.best3LapsTotal = sorted[0] + sorted[1] + sorted[2];
        race_.totalDistance = trackLength_ * (race_.lapTimes.empty() ? 0 : race_.lapTimes.size() - 1);
    }
    timer_->stop(); // finalizes the RSSI sidecar before history attaches it
    if (practiceMode_) {
        const bool hasLaps = !race_.lapTimes.empty();
        portENTER_CRITICAL(&mux_);
        status_.busy = false;
        status_.saveFailed = false;
        status_.eventFailed = false;
        status_.practiceUnsaved = hasLaps;
        status_.savedTimestamp = 0;
        status_.error = "";
        portEXIT_CRITICAL(&mux_);
    } else {
        save();
    }
}

void C5RaceControl::save() {
    // An empty race doesn't create history. Failed saves remain available for
    // retry, and block a new start from discarding their laps/RSSI capture.
    const bool hasLaps = !race_.lapTimes.empty();
    const bool historyOk = !hasLaps || historySaved_ || history_->saveRace(race_);
    historySaved_ = historyOk && hasLaps;
    bool eventOk = true;
    if (historyOk && events_) {
        if (hasLaps) eventOk = events_->complete(race_);
        else eventOk = events_->cancel();
    }
    const bool ok = historyOk && eventOk;
    portENTER_CRITICAL(&mux_);
    status_.busy = false;
    status_.saveFailed = !ok;
    status_.eventFailed = !eventOk;
    status_.error = !eventOk ? events_->error() : !historyOk ? "Race history save failed" : "";
    status_.savedTimestamp = historySaved_ ? race_.timestamp : 0;
    if (ok) status_.practiceUnsaved = false;
    portEXIT_CRITICAL(&mux_);
}

const char* C5RaceControl::takeStateEvent() {
    portENTER_CRITICAL(&mux_);
    const char* event = event_;
    event_ = nullptr;
    portEXIT_CRITICAL(&mux_);
    return event;
}
