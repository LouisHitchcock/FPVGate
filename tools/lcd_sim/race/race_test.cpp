// The touchscreen driving real races: taps go through the real UI, src/main.cpp's
// own loop code and the real C5 race controller. No hardware.
#include <algorithm>
#include <cstdio>
#include <map>
#include <set>
#include "fakes.h"
#include "lcd_bands.h"
#include "freq_table.inc"

uint16_t Config::getFrequencyForBandChannel(uint8_t b, uint8_t c) { return b < 22 && c < 8 ? freqLookup[b][c] : 0; }

static int historyWrites = 0;
RaceHistory::RaceHistory() : storage(nullptr), rssiRecorder(nullptr) {}
uint32_t RaceHistory::latestTimestamp() const { return 1000; }
bool RaceHistory::saveRace(const RaceSession&) { ++historyWrites; return true; }

// The firmware's globals, under the names main.cpp uses.
static Config config;
static LapTimer timer;
static C5Link c5Link;
static C5MultiPilot c5MultiPilot;
static RaceHistory raceHistory;
static C5RaceControl c5RaceControl;
static Webserver ws;
static FakeBuzzer buzzer;
static FakeTransport transportManager;
static FakeElrs elrsBackpack;
static FpvLcdUI* g_lcdUi = nullptr;
static uint16_t g_lastKnownFreq = 0;
static uint8_t g_lastKnownEnter = 0, g_lastKnownExit = 0, g_currentSystem = 0;
static RaceSession s_pendingLcdRaceSave;
static bool s_pendingLcdRaceSaveFlag = false;
static uint32_t s_pendingLcdRaceKey = 0;
static LcdBands::SeatMemory g_lcdSeatBands;
static void flushLcdRaceSave() { s_pendingLcdRaceSaveFlag = false; }

#include "webserver_triggers.inc"
#include "main_helpers.inc"

static void mainLoop() {
    const uint32_t currentTimeMs = millis();
    c5MultiPilot.update(currentTimeMs);   // c5Task
    c5RaceControl.update();
#include "main_events.inc"
#include "main_lcd.inc"
    ws.flush();                           // core 0's broadcast
}

static int checks = 0, failures = 0;
static void check(bool ok, const std::string& what) {
    ++checks;
    if (!ok) { ++failures; printf("FAIL: %s\n", what.c_str()); }
}

// Both cores, at a chosen ratio: the loop can run several times per UI tick or
// fall behind it, as it does during SD writes.
static int loopEvery = 1, uiEvery = 1;
static void run(int ms) {
    static unsigned step = 0;
    for (int i = 0; i < ms; ++i, ++step) {
        sim_now_us += 1000;
        if (step % loopEvery == 0) mainLoop();
        if (step % uiEvery == 0) g_lcdUi->uiTick();
    }
}

static lv_obj_t* find(lv_obj_t* o, const std::string& text) {
    if (!o || lv_obj_has_flag(o, LV_OBJ_FLAG_HIDDEN)) return nullptr;
    if (lv_obj_check_type(o, &lv_label_class) && text == lv_label_get_text(o)) return o;
    for (uint32_t i = 0; i < lv_obj_get_child_cnt(o); ++i)
        if (lv_obj_t* hit = find(lv_obj_get_child(o, i), text)) return hit;
    return nullptr;
}
static lv_obj_t* visible(const std::string& text) {
    if (lv_obj_t* o = find(lv_layer_top(), text)) return o;
    return find(lv_scr_act(), text);
}
static void press(int x, int y) {
    sim_touch_x = (int16_t)x; sim_touch_y = (int16_t)y; sim_touch_gesture = 5; sim_touch_down = true;
    run(60);
    sim_touch_down = false; sim_touch_gesture = 0;
    run(60);
}
static bool tap(lv_obj_t* o) {
    if (!o) return false;
    lv_obj_scroll_to_view_recursive(o, LV_ANIM_OFF);
    run(300);
    lv_area_t a;
    lv_obj_get_coords(o, &a);
    press((a.x1 + a.x2) / 2, (a.y1 + a.y2) / 2);
    return true;
}
static lv_obj_t* tabview(lv_obj_t* o) {
    if (lv_obj_check_type(o, &lv_tabview_class)) return o;
    for (uint32_t i = 0; i < lv_obj_get_child_cnt(o); ++i) if (lv_obj_t* t = tabview(lv_obj_get_child(o, i))) return t;
    return nullptr;
}
static void showTab(int index) { lv_tabview_set_act(tabview(lv_scr_act()), index, LV_ANIM_OFF); run(100); }

static bool overlay() { return visible("Tap to cancel") != nullptr; }
static bool raceRunning() { return c5RaceControl.status().running; }
static bool told(const char* state) { return std::find(ws.states.begin(), ws.states.end(), state) != ws.states.end(); }
// The screen offers STOP exactly when a race is running.
static bool screenMatchesRace() {
    return raceRunning() == (visible("STOP") != nullptr) && raceRunning() == (visible("START RACE") == nullptr) &&
           raceRunning() == timer.running;
}
static void reset() {
    c5RaceControl.cancelCountdown();
    run(50);
    if (raceRunning()) c5RaceControl.requestStop();
    run(3000);   // STOPPED overlay clears itself
    c5RaceControl.requestClear();
    run(100);
    check(!raceRunning() && !overlay() && screenMatchesRace(), "reset to idle");
    timer.starts = 0;
    ws.states.clear();
}
static void setPilots(uint8_t mask) { config.raceMask = mask; }

// A browser countdown: the page asks the LCD to show one, and starts the race
// itself at 10.5 s unless it hears "cancelled".
static void browserRace(int cancelTapMs) {
    ws.setPendingLcdEvent(Webserver::PendingLcdEvent::Countdown);
    bool tapped = false;
    for (int t = 0; t < 10500; t += 100) {
        if (!tapped && t >= cancelTapMs && overlay()) { press(120, 160); tapped = true; t += 120; }
        run(100);
        if (told("cancelled")) return;
    }
    c5RaceControl.requestStart(0);
}

int main(int argc, char** argv) {
    const uint16_t raceband[8] = {5658, 5695, 5732, 5769, 5806, 5843, 5880, 5917};
    for (int i = 0; i < 8; ++i) config.frequencies[i] = raceband[i];
    ws.conf = &config; ws.timer = &timer; ws.c5RaceControl = &c5RaceControl;
    c5MultiPilot.begin(&config, &c5Link);
    c5RaceControl.begin(&config, &timer, &c5MultiPilot, &raceHistory);
    sim_now_us = 5000000;
    g_lcdUi = new FpvLcdUI();
    if (!g_lcdUi->begin()) { puts("FAIL: UI did not start"); return 1; }
    g_lcdUi->setBootComplete();
    run(500);

    const struct { int loop, ui; } rates[] = {{1, 5}, {20, 5}, {5, 33}};
    const int part = argc > 1 ? atoi(argv[1]) : -1;   // one rate per process, or 3 for the tabs
    for (int r = 0; r < 3; ++r) {
        if (part >= 0 && part != r) continue;
        const auto& rate = rates[r];
        loopEvery = rate.loop; uiEvery = rate.ui;
        const std::string at = " (loop " + std::to_string(rate.loop) + " ms, UI " + std::to_string(rate.ui) + " ms)";
        for (uint8_t mode = 0; mode < 2; ++mode) {
            config.countdown = mode;
            const std::string m = (mode ? " 10 s" : " less than 5") + at;
            showTab(0);
            reset();

            check(tap(visible("START RACE")), "START RACE is on screen" + m);
            check(overlay() && told("starting") && !raceRunning(), "START shows a countdown and tells web pages" + m);
            run(11500);
            check(raceRunning() && timer.starts == 1 && !overlay() && screenMatchesRace(), "LCD race starts once at GO" + m);
            check(tap(visible("STOP")), "STOP is on screen" + m);
            run(3000);
            check(!raceRunning() && screenMatchesRace(), "LCD STOP ends the race" + m);

            reset();
            tap(visible("START RACE"));
            run(3000);
            press(120, 160);
            check(!overlay() && told("cancelled"), "tap cancels an LCD countdown" + m);
            run(15000);
            check(timer.starts == 0 && screenMatchesRace(), "cancelled LCD race never starts" + m);

            reset();
            check(c5RaceControl.requestStartAfterCountdown(), "ELRS start accepted" + m);
            run(11500);
            check(raceRunning() && timer.starts == 1 && !overlay() && screenMatchesRace(), "ELRS race starts once and shows STOP" + m);

            reset();
            c5RaceControl.requestStartAfterCountdown();
            run(3000);
            check(overlay(), "ELRS countdown shows on the LCD" + m);
            press(120, 160);
            run(15000);
            check(timer.starts == 0 && told("cancelled") && screenMatchesRace(), "tap cancels an ELRS race" + m);
            check(c5RaceControl.requestStartAfterCountdown(), "ELRS can start again after a cancel" + m);
            run(11500);
            check(raceRunning() && screenMatchesRace(), "next ELRS race runs" + m);

            reset();
            browserRace(3000);
            run(15000);
            check(timer.starts == 0 && told("cancelled") && screenMatchesRace(), "tap cancels a browser race" + m);
            reset();
            browserRace(99999);
            run(1000);
            check(raceRunning() && timer.starts == 1 && !overlay() && screenMatchesRace(), "browser race starts once" + m);

            // Starting is refused with nobody racing; the countdown goes away.
            reset();
            setPilots(0);
            tap(visible("START RACE"));
            run(500);
            check(!overlay() && screenMatchesRace(), "no countdown when the gate refuses" + m);
            run(12000);
            check(timer.starts == 0, "refused race never starts" + m);
            setPilots(3);

            // The screen freezes past the gate's 13 s limit, then reaches GO late.
            reset();
            tap(visible("START RACE"));
            run(5000);
            const int normal = uiEvery;
            uiEvery = 1 << 30;
            run(9000);
            uiEvery = normal;
            run(5000);
            check(timer.starts == 0 && told("startFailed") && !overlay() && screenMatchesRace(), "a late GO starts nothing" + m);

            // Tap at any moment around GO: whatever wins, the screen is right
            // and the race started at most once.
            for (int source = 0; source < 2; ++source) {
                for (int ms = 9900; ms <= 10800; ms += 75) {
                    reset();
                    if (source) c5RaceControl.requestStartAfterCountdown();
                    else tap(visible("START RACE"));
                    run(source ? ms : ms - 60);
                    const bool shown = overlay();
                    if (shown) press(120, 160);
                    run(14000);
                    check(timer.starts <= 1 && !overlay() && screenMatchesRace(),
                          std::string(source ? "ELRS" : "LCD") + " tap near GO at " + std::to_string(ms) + m);
                }
            }
        }
    }

    if (part >= 0 && part != 3) {
        printf("race part %d: %d check(s), %d failed\n", part, checks, failures);
        return failures ? 1 : 0;
    }

    // System > on the Pilot tab, reading back what the gate would tune.
    loopEvery = 1; uiEvery = 5;
    reset();
    showTab(2);
    std::set<std::string> systems;
    std::string order;
    for (int i = 0; i < 4; ++i) {
        for (const char* name : {"Analog", "DJI", "HDZero", "WalkSnail"})
            if (visible(name)) { systems.insert(name); order += std::string(name) + " " + std::to_string(config.frequencies[g_lcdUi->selectedPilot()]) + "; "; }
        check(tap(visible(">")), "System > is on screen");
    }
    printf("System >: %s\n", order.c_str());
    check(systems.size() == 4, "System > reaches all four systems");

    // Laps on the Racing tab: one racer in a seat that is not selected, then
    // two racers, following the selected seat.
    auto pass = [](uint8_t seat, int afterMs) { run(afterMs); c5MultiPilot.requestManualLap(seat); run(300); };
    auto lapShown = [](int lap, float seconds) {
        for (int ms = -350; ms <= 350; ++ms) {
            char text[32];
            snprintf(text, sizeof(text), "Lap %d: %d.%03ds", lap, ((int)(seconds * 1000) + ms) / 1000, ((int)(seconds * 1000) + ms) % 1000);
            if (visible(text)) return true;
        }
        return false;
    };
    showTab(1);
    check(tap(visible("Ann")), "pilot 1 is on the Pilots tab");
    for (uint8_t mask : {2, 3}) {
        const std::string m = mask == 2 ? " (one racer)" : " (two racers)";
        showTab(0);
        reset();
        setPilots(mask);
        c5RaceControl.requestStart(0);
        run(200);
        const uint8_t seat = mask == 2 ? 1 : 0;
        pass(seat, 5000); pass(seat, 7000); pass(seat, 6000); pass(seat, 8000);
        check(lapShown(2, 7.3f) && lapShown(3, 6.3f) && lapShown(4, 8.3f) && !lapShown(5, 1), "laps show on the Racing tab" + m);
        if (mask == 3) {
            pass(1, 1000);
            check(lapShown(4, 8.3f), "another pilot's pass does not change this list");
            showTab(1);
            check(tap(visible("Bea")) && g_lcdUi->selectedPilot() == 1, "pilot 2 can be selected");
            showTab(0);
            run(300);
            check(!lapShown(2, 7.3f) && visible("1"), "list follows the selected pilot");
        }
        c5RaceControl.requestStop();
        run(3000);
        c5RaceControl.requestStart(0);
        run(300);
        check(!lapShown(2, 7.3f), "a new race starts with an empty list" + m);
    }

    printf("race: %d check(s), %d failed\n", checks, failures);
    return failures ? 1 : 0;
}
