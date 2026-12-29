// FPVGate host LCD simulator.
//
// Compiles the real lib/LCD_UI/fpv_lcd_ui.cpp against host shims for
// Arduino/Arduino_GFX/CST820/QMI8658/buzzer/FreeRTOS and the real LVGL 8.4.
// The UI renders into the same 240x320 full-screen RGB565 buffer the board
// uses (LV_COLOR_16_SWAP=1); this program feeds it scripted data/touch, dumps
// BMP screenshots and prints object-tree / hit-test diagnostics.
//
// Script format: one command per line, '#' starts a comment, blank lines are
// ignored. Unknown commands and bad arguments count as failures (exit != 0).
#include "fpv_lcd_ui.h"

#include <lvgl.h>

#include "CST820.h"
#include "buzzer.h"
#include "sim_bridge.h"

#include <algorithm>
#include <cctype>
#include <cerrno>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <functional>
#include <limits.h>
#include <map>
#include <stdexcept>
#include <string>
#include <sys/stat.h>
#include <unistd.h>
#include <vector>

// ---------------------------------------------------------------------------
// Simulator state
// ---------------------------------------------------------------------------

static FpvLcdUI *g_lcdUi = nullptr;

// Pilots grid feed (8 seats). Values are the current feed snapshot; defaults
// are deterministic so `pilots 3` / `pilots 8` produce a realistic screen.
static const int SIM_PILOT_MAX = 8;
struct SimPilotFeed {
    int count = 1; // 1..8
    int sel = 0;   // requested selected seat 0..7
    uint8_t rssi[SIM_PILOT_MAX];
    uint16_t laps[SIM_PILOT_MAX];
    uint16_t mhz[SIM_PILOT_MAX];
    std::string name[SIM_PILOT_MAX]; // empty -> UI falls back to P<n>

    SimPilotFeed() {
        for (int i = 0; i < SIM_PILOT_MAX; ++i) {
            rssi[i] = (uint8_t)(210 - 20 * i);  // 210, 190, 170, ...
            laps[i] = (uint16_t)(3 - (i % 4));  // 3, 2, 1, 0, 3, 2, 1, 0
            mhz[i] = (uint16_t)(5658 + 37 * i); // Raceband-ish 5658 + 37*i
        }
    }
};

struct SimFeed {
    uint8_t rssi = 0;
    uint8_t sys = 0;
    uint8_t band = 0;
    uint8_t ch = 0;
    uint16_t freq = 5658;
    uint8_t enter = 120; // matches FpvLcdUI's initial pending thresholds
    uint8_t exit = 100;
    uint16_t batt = 0; // 0 = do not feed battery at all
    bool wifi = false;
    bool race = true;
    uint32_t raceMs = 0;
    uint32_t currentLapMs = 0;
    uint32_t fastestLapMs = 0;
    uint32_t fastest3Ms = 0;
    uint8_t cdMode = 1;
    SimPilotFeed pilots;
};

static SimFeed g_feed;

// Events consumed by the fake main loop (what src/main.cpp would act on).
struct SimStats {
    int startReq = 0;
    int stopReq = 0;
    int clearReq = 0;
    int deepSleepReq = 0;
    int countdownStartReq = 0;
    int countdownCancelReq = 0;
    int systemCount = 0, systemSum = 0, systemLast = 0;
    int bandCount = 0, bandSum = 0, bandLast = 0;
    int channelCount = 0, channelSum = 0, channelLast = 0;
    int enterCount = 0, enterSum = 0, enterLast = 0;
    int exitCount = 0, exitSum = 0, exitLast = 0;
    int buzzerTotal = 0;
    int buzzerLast = 0;
    int buzzerCount[16] = {0};
    int pilotSelectCallbacks = 0;
    int lastPilotSelect = -1;
};

static SimStats g_stats;
static bool g_grid = false;
static std::string g_outDir;
static int g_screenW = 240;
static int g_screenH = 320;
static int64_t g_nextFeedUs = 0;
static int g_checks = 0;
static int g_failures = 0;
static std::string g_goldensPath;
static std::map<std::string, uint64_t> g_goldens;
static bool g_goldensLoaded = false;
static bool g_updateGoldens = false;

// ---------------------------------------------------------------------------
// Errors / small helpers
// ---------------------------------------------------------------------------

struct SimError : std::runtime_error {
    explicit SimError(const std::string &m) : std::runtime_error(m) {}
};

static std::string trim(const std::string &s) {
    size_t a = 0, b = s.size();
    while (a < b && (s[a] == ' ' || s[a] == '\t' || s[a] == '\r' || s[a] == '\n')) ++a;
    while (b > a && (s[b - 1] == ' ' || s[b - 1] == '\t' || s[b - 1] == '\r' || s[b - 1] == '\n')) --b;
    return s.substr(a, b - a);
}

static std::vector<std::string> tokenize(const std::string &line) {
    std::vector<std::string> out;
    size_t i = 0;
    while (i < line.size()) {
        while (i < line.size() && (line[i] == ' ' || line[i] == '\t')) ++i;
        if (i >= line.size()) break;
        size_t j = i;
        while (j < line.size() && line[j] != ' ' && line[j] != '\t') ++j;
        out.push_back(line.substr(i, j - i));
        i = j;
    }
    return out;
}

static long argInt(const std::vector<std::string> &a, size_t idx, long lo, long hi,
                   const char *what) {
    const std::string &s = a[idx];
    int base = (s.size() > 2 && s[0] == '0' && (s[1] == 'x' || s[1] == 'X')) ? 16 : 10;
    errno = 0;
    char *end = nullptr;
    long v = strtol(s.c_str(), &end, base);
    if (errno != 0 || end == s.c_str() || *end != '\0') {
        throw SimError(std::string("invalid ") + what + " '" + s + "'");
    }
    if (v < lo || v > hi) {
        throw SimError(std::string(what) + " out of range [" + std::to_string(lo) + ".." +
                       std::to_string(hi) + "]: " + s);
    }
    return v;
}

static bool parseOnOff(const std::string &s, const char *what) {
    if (s == "on" || s == "1" || s == "true") return true;
    if (s == "off" || s == "0" || s == "false") return false;
    throw SimError(std::string(what) + " must be 'on' or 'off', got '" + s + "'");
}

static bool ensureDir(const std::string &path) {
    if (path.empty()) return false;
    std::string cur;
    for (size_t i = 0; i < path.size(); ++i) {
        cur += path[i];
        if (path[i] == '/' || i + 1 == path.size()) {
            if (cur == "/") continue;
            if (mkdir(cur.c_str(), 0755) != 0 && errno != EEXIST) return false;
        }
    }
    return true;
}

static std::string exeDir() {
    char buf[PATH_MAX];
    ssize_t n = readlink("/proc/self/exe", buf, sizeof(buf) - 1);
    if (n <= 0) return ".";
    buf[n] = '\0';
    std::string p(buf);
    size_t slash = p.find_last_of('/');
    return slash == std::string::npos ? "." : p.substr(0, slash);
}

static std::string escapeText(const char *t) {
    std::string out;
    if (!t) return out;
    for (const char *p = t; *p; ++p) {
        switch (*p) {
            case '"': out += "\\\""; break;
            case '\\': out += "\\\\"; break;
            case '\n': out += "\\n"; break;
            case '\r': out += "\\r"; break;
            case '\t': out += "\\t"; break;
            default: out += *p; break;
        }
    }
    return out;
}

// ---------------------------------------------------------------------------
// Virtual clock, UI pump, fake firmware feed
// ---------------------------------------------------------------------------

// One UI pass: the real FpvLcdUI::uiTick() (processes cross-core updates,
// overlays, lv_timer_handler(), repaint and the SPI blit).
static void ui_step() {
    g_lcdUi->uiTick();
}

// Feed the same values src/main.cpp feeds to the UI on core 1.
static void simFeed() {
    if (!g_lcdUi) return;
    g_lcdUi->updateRSSI(g_feed.rssi);
    g_lcdUi->setBandChannelDisplay(g_feed.sys, g_feed.band, g_feed.ch, g_feed.freq);
    g_lcdUi->setThresholdDisplay(g_feed.enter, g_feed.exit);
    if (g_feed.batt > 0) {
        g_lcdUi->setBatteryDisplay(g_feed.batt);
    }
    g_lcdUi->setStatusBarIndicators(g_feed.wifi);
    if (g_feed.race) {
        g_lcdUi->updateRaceTime(g_feed.raceMs);
        g_lcdUi->updateCurrentLapTime(g_feed.currentLapMs);
        g_lcdUi->updateFastestLap(g_feed.fastestLapMs);
        g_lcdUi->updateFastest3Laps(g_feed.fastest3Ms);
    } else {
        g_lcdUi->updateRaceTime(0);
        g_lcdUi->updateCurrentLapTime(0);
        g_lcdUi->updateFastestLap(0);
        g_lcdUi->updateFastest3Laps(0);
    }
    g_lcdUi->setCountdownMode(g_feed.cdMode);

    // Pilots grid feed (authoritative each tick, like src/main.cpp's feed).
    {
        uint8_t pr[SIM_PILOT_MAX];
        uint16_t pl[SIM_PILOT_MAX];
        uint16_t pm[SIM_PILOT_MAX];
        const char *pn[SIM_PILOT_MAX];
        for (int i = 0; i < SIM_PILOT_MAX; ++i) {
            pr[i] = g_feed.pilots.rssi[i];
            pl[i] = g_feed.pilots.laps[i];
            pm[i] = g_feed.pilots.mhz[i];
            pn[i] = g_feed.pilots.name[i].c_str();
        }
        int pc = g_feed.pilots.count;
        if (pc < 1) pc = 1;
        if (pc > SIM_PILOT_MAX) pc = SIM_PILOT_MAX;
        int ps = g_feed.pilots.sel;
        if (ps < 0) ps = 0;
        if (ps >= pc) ps = pc - 1;
        g_lcdUi->updatePilotGrid(pr, pl, pm, pn, (uint8_t)pc, (uint8_t)ps);
    }
}

// Consume the button/delta/buzzer requests like the real loop() does.
static void fakeMainLoopConsume() {
    if (!g_lcdUi) return;

    // Same order as src/main.cpp's loop(): countdown start/cancel first, then
    // the start/stop/clear button requests.
    if (g_lcdUi->consumeCountdownStartRequest()) g_stats.countdownStartReq++;
    if (g_lcdUi->consumeCountdownCancelRequest()) g_stats.countdownCancelReq++;
    if (g_lcdUi->consumeStartRequest()) g_stats.startReq++;
    if (g_lcdUi->consumeStopRequest()) g_stats.stopReq++;
    if (g_lcdUi->consumeClearRequest()) g_stats.clearReq++;

    int8_t d;
    if ((d = g_lcdUi->consumeSystemDelta()) != 0) {
        g_stats.systemCount++;
        g_stats.systemSum += d;
        g_stats.systemLast = d;
    }
    if ((d = g_lcdUi->consumeBandDelta()) != 0) {
        g_stats.bandCount++;
        g_stats.bandSum += d;
        g_stats.bandLast = d;
    }
    if ((d = g_lcdUi->consumeChannelDelta()) != 0) {
        g_stats.channelCount++;
        g_stats.channelSum += d;
        g_stats.channelLast = d;
    }
    if ((d = g_lcdUi->consumeEnterDelta()) != 0) {
        g_stats.enterCount++;
        g_stats.enterSum += d;
        g_stats.enterLast = d;
    }
    if ((d = g_lcdUi->consumeExitDelta()) != 0) {
        g_stats.exitCount++;
        g_stats.exitSum += d;
        g_stats.exitLast = d;
    }

    BuzzerCue cue = g_lcdUi->consumeBuzzerCue();
    if (cue != BUZZER_CUE_NONE) {
        int idx = (int)cue;
        if (idx >= 0 && idx < 16) g_stats.buzzerCount[idx]++;
        g_stats.buzzerLast = idx;
        g_stats.buzzerTotal++;
    }

    if (g_lcdUi->consumeDeepSleepRequest()) g_stats.deepSleepReq++;
}

// Advance the virtual clock in 5 ms steps. Every 100 ms the fake main loop
// feeds fresh values to the UI; after every step LVGL/UI work runs.
static void pump_ms(int ms) {
    if (ms < 0) return;
    const int64_t target = sim_now_us + (int64_t)ms * 1000;
    while (sim_now_us < target) {
        int64_t step = 5000;
        if (sim_now_us + step > target) step = target - sim_now_us;
        sim_now_us += step;

        fakeMainLoopConsume();

        if (sim_now_us >= g_nextFeedUs) {
            simFeed();
            g_nextFeedUs = sim_now_us + 100000;
        }
        ui_step();
    }
}

static void touchSet(bool down, int x, int y) {
    sim_touch_down = down;
    sim_touch_x = (int16_t)x;
    sim_touch_y = (int16_t)y;
    sim_touch_gesture = (uint8_t)(down ? GESTURE::SingleTap : GESTURE::None);
}

// FpvLcdUI pilot tile tap callback: record it and make the tap stick (the
// feed sends selected = sim sel every tick, and updatePilotGrid(selected) is
// authoritative).
static void onPilotSelect(uint8_t seat) {
    g_stats.pilotSelectCallbacks++;
    g_stats.lastPilotSelect = (int)seat;
    if (seat < SIM_PILOT_MAX) g_feed.pilots.sel = (int)seat;
}

// ---------------------------------------------------------------------------
// LVGL introspection helpers
// ---------------------------------------------------------------------------

static const char *className(lv_obj_t *obj) {
    if (!obj) return "null";
    static const struct {
        const lv_obj_class_t *cls;
        const char *name;
    } kClasses[] = {
        {&lv_obj_class, "obj"},
#if LV_USE_ARC
        {&lv_arc_class, "arc"},
#endif
#if LV_USE_BAR
        {&lv_bar_class, "bar"},
#endif
#if LV_USE_BTN
        {&lv_btn_class, "btn"},
#endif
#if LV_USE_BTNMATRIX
        {&lv_btnmatrix_class, "btnmatrix"},
#endif
#if LV_USE_CANVAS
        {&lv_canvas_class, "canvas"},
#endif
#if LV_USE_CHART
        {&lv_chart_class, "chart"},
#endif
#if LV_USE_CHECKBOX
        {&lv_checkbox_class, "checkbox"},
#endif
#if LV_USE_IMG
        {&lv_img_class, "img"},
#endif
#if LV_USE_LABEL
        {&lv_label_class, "label"},
#endif
#if LV_USE_LINE
        {&lv_line_class, "line"},
#endif
#if LV_USE_ROLLER
        {&lv_roller_class, "roller"},
#endif
#if LV_USE_SLIDER
        {&lv_slider_class, "slider"},
#endif
#if LV_USE_SWITCH
        {&lv_switch_class, "switch"},
#endif
#if LV_USE_TABLE
        {&lv_table_class, "table"},
#endif
#if LV_USE_TABVIEW
        {&lv_tabview_class, "tabview"},
#endif
#if LV_USE_TEXTAREA
        {&lv_textarea_class, "textarea"},
#endif
#if LV_USE_KEYBOARD
        {&lv_keyboard_class, "keyboard"},
#endif
#if LV_USE_LIST
        {&lv_list_class, "list"},
#endif
#if LV_USE_LED
        {&lv_led_class, "led"},
#endif
    };
    const lv_obj_class_t *c = obj->class_p;
    while (c) {
        for (const auto &e : kClasses) {
            if (e.cls == c) return e.name;
        }
        c = c->base_class;
    }
    return "?";
}

static std::string flagsToString(lv_obj_t *obj) {
    std::string s;
    auto add = [&](const char *n) {
        if (!s.empty()) s += "|";
        s += n;
    };
    if (lv_obj_has_flag(obj, LV_OBJ_FLAG_HIDDEN)) add("HIDDEN");
    if (lv_obj_has_flag(obj, LV_OBJ_FLAG_CLICKABLE)) add("CLICKABLE");
    if (lv_obj_has_flag(obj, LV_OBJ_FLAG_SCROLLABLE)) add("SCROLLABLE");
    if (lv_obj_has_flag(obj, LV_OBJ_FLAG_SCROLL_ELASTIC)) add("SCROLL_ELASTIC");
    if (lv_obj_has_flag(obj, LV_OBJ_FLAG_SCROLL_MOMENTUM)) add("SCROLL_MOMENTUM");
    if (lv_obj_has_flag(obj, LV_OBJ_FLAG_SCROLL_ONE)) add("SCROLL_ONE");
    if (lv_obj_has_flag(obj, LV_OBJ_FLAG_SCROLL_CHAIN)) add("SCROLL_CHAIN");
    if (lv_obj_has_flag(obj, LV_OBJ_FLAG_OVERFLOW_VISIBLE)) add("OVERFLOW_VISIBLE");
    if (lv_obj_has_flag(obj, LV_OBJ_FLAG_FLOATING)) add("FLOATING");
    if (lv_obj_has_flag(obj, LV_OBJ_FLAG_IGNORE_LAYOUT)) add("IGNORE_LAYOUT");
    if (lv_obj_has_flag(obj, LV_OBJ_FLAG_EVENT_BUBBLE)) add("EVENT_BUBBLE");
    if (lv_obj_has_state(obj, LV_STATE_DISABLED)) add("DISABLED");
    if (lv_obj_has_state(obj, LV_STATE_PRESSED)) add("PRESSED");
    if (lv_obj_has_state(obj, LV_STATE_CHECKED)) add("CHECKED");
    if (lv_obj_has_state(obj, LV_STATE_FOCUSED)) add("FOCUSED");
    return s.empty() ? std::string("-") : s;
}

// Visible rectangle of obj: its coords intersected with the screen and every
// clipping ancestor (ancestors without OVERFLOW_VISIBLE clip their children).
// Returns false when hidden or clipped away entirely.
static bool computeVisibleRect(lv_obj_t *obj, lv_area_t *out) {
    if (!obj) return false;
    lv_disp_t *disp = lv_disp_get_default();
    if (!disp) return false;

    lv_area_t clip;
    clip.x1 = 0;
    clip.y1 = 0;
    clip.x2 = lv_disp_get_hor_res(disp) - 1;
    clip.y2 = lv_disp_get_ver_res(disp) - 1;

    std::vector<lv_obj_t *> chain;
    for (lv_obj_t *o = obj; o; o = lv_obj_get_parent(o)) chain.push_back(o);

    for (auto it = chain.rbegin(); it != chain.rend(); ++it) {
        lv_obj_t *o = *it;
        if (lv_obj_has_flag(o, LV_OBJ_FLAG_HIDDEN)) return false;
        lv_area_t a;
        lv_obj_get_coords(o, &a);
        const bool isSelf = (o == obj);
        const bool clipsChildren = !lv_obj_has_flag(o, LV_OBJ_FLAG_OVERFLOW_VISIBLE);
        if (isSelf || clipsChildren) {
            if (!_lv_area_intersect(&clip, &clip, &a)) return false;
        }
    }
    if (clip.x1 > clip.x2 || clip.y1 > clip.y2) return false;
    *out = clip;
    return true;
}

static void appendPreOrder(lv_obj_t *obj, std::vector<lv_obj_t *> &out) {
    if (!obj) return;
    out.push_back(obj);
    uint32_t n = lv_obj_get_child_cnt(obj);
    for (uint32_t i = 0; i < n; ++i) {
        appendPreOrder(lv_obj_get_child(obj, (int32_t)i), out);
    }
}

// Paint order: active screen, then top layer, then system layer.
static std::vector<lv_obj_t *> buildPaintOrder() {
    std::vector<lv_obj_t *> out;
    lv_disp_t *disp = lv_disp_get_default();
    if (!disp) return out;
    appendPreOrder(lv_disp_get_scr_act(disp), out);
    appendPreOrder(lv_disp_get_layer_top(disp), out);
    appendPreOrder(lv_disp_get_layer_sys(disp), out);
    return out;
}

static const char *layerOf(lv_obj_t *obj) {
    lv_disp_t *disp = lv_disp_get_default();
    if (!disp || !obj) return "?";
    lv_obj_t *root = obj;
    while (lv_obj_get_parent(root)) root = lv_obj_get_parent(root);
    if (root == lv_disp_get_scr_act(disp)) return "scr";
    if (root == lv_disp_get_layer_top(disp)) return "top";
    if (root == lv_disp_get_layer_sys(disp)) return "sys";
    return "?";
}

// Is obj painted over by a fully opaque, later-painted object? Only used for
// dumps ("visible" labels): LVGL itself doesn't hide covered objects.
static bool isCoveredByOpaque(lv_obj_t *obj, const lv_area_t &vis,
                              const std::vector<lv_obj_t *> &order) {
    size_t idx = order.size();
    for (size_t i = 0; i < order.size(); ++i) {
        if (order[i] == obj) {
            idx = i;
            break;
        }
    }
    if (idx == order.size()) return false;

    for (size_t i = idx + 1; i < order.size(); ++i) {
        lv_obj_t *c = order[i];
        if (!c) continue;
        bool isDescendant = false;
        for (lv_obj_t *p = lv_obj_get_parent(c); p; p = lv_obj_get_parent(p)) {
            if (p == obj) {
                isDescendant = true;
                break;
            }
        }
        if (isDescendant) continue;
        lv_area_t cvis;
        if (!computeVisibleRect(c, &cvis)) continue;
        if (!(cvis.x1 <= vis.x1 && cvis.y1 <= vis.y1 && cvis.x2 >= vis.x2 &&
              cvis.y2 >= vis.y2)) {
            continue;
        }
        if (lv_obj_get_style_opa(c, LV_PART_MAIN) != LV_OPA_COVER) continue;
        if (lv_obj_get_style_bg_opa(c, LV_PART_MAIN) != LV_OPA_COVER) continue;
        return true;
    }
    return false;
}

static std::string firstLabelText(lv_obj_t *obj) {
    if (!obj) return "";
    if (lv_obj_has_class(obj, &lv_label_class)) {
        const char *t = lv_label_get_text(obj);
        return t ? std::string(t) : std::string();
    }
    uint32_t n = lv_obj_get_child_cnt(obj);
    for (uint32_t i = 0; i < n; ++i) {
        std::string t = firstLabelText(lv_obj_get_child(obj, (int32_t)i));
        if (!t.empty()) return t;
    }
    return "";
}

// ---------------------------------------------------------------------------
// Screenshot / BMP
// ---------------------------------------------------------------------------

static uint32_t fnv1a(const uint8_t *data, size_t n) {
    uint32_t h = 2166136261u;
    for (size_t i = 0; i < n; ++i) {
        h ^= data[i];
        h *= 16777619u;
    }
    return h;
}

// Read LVGL's active draw buffer (direct mode -> full-screen buffer) and
// expand to top-down RGB888 with LV_COLOR_16_SWAP unswapping.
static bool captureFrame(std::vector<uint8_t> &rgb, size_t *nonBlack, size_t *colors,
                         uint32_t *hash) {
    lv_disp_t *disp = lv_disp_get_default();
    if (!disp) return false;
    lv_disp_draw_buf_t *db = lv_disp_get_draw_buf(disp);
    if (!db || !db->buf_act) return false;

    const int w = lv_disp_get_hor_res(disp);
    const int h = lv_disp_get_ver_res(disp);
    const uint16_t *src = (const uint16_t *)db->buf_act;
    rgb.resize((size_t)w * (size_t)h * 3);

    std::vector<uint8_t> seen(65536, 0);
    size_t nb = 0, nc = 0;
    for (int i = 0; i < w * h; ++i) {
        uint16_t raw = src[i];
        // LV_COLOR_16_SWAP=1 stores each pixel byte-swapped relative to
        // standard RGB565 (same reason the firmware uses ...BeRGBBitmap).
        uint16_t c = (uint16_t)((raw >> 8) | (raw << 8));
        if (!seen[c]) {
            seen[c] = 1;
            nc++;
        }
        uint8_t r5 = (uint8_t)((c >> 11) & 0x1F);
        uint8_t g6 = (uint8_t)((c >> 5) & 0x3F);
        uint8_t b5 = (uint8_t)(c & 0x1F);
        uint8_t r8 = (uint8_t)((r5 << 3) | (r5 >> 2));
        uint8_t g8 = (uint8_t)((g6 << 2) | (g6 >> 4));
        uint8_t b8 = (uint8_t)((b5 << 3) | (b5 >> 2));
        if (r8 || g8 || b8) nb++;
        rgb[(size_t)i * 3 + 0] = r8;
        rgb[(size_t)i * 3 + 1] = g8;
        rgb[(size_t)i * 3 + 2] = b8;
    }
    if (nonBlack) *nonBlack = nb;
    if (colors) *colors = nc;
    if (hash) *hash = fnv1a((const uint8_t *)src, (size_t)w * (size_t)h * 2);
    return true;
}

static void putLE16(uint8_t *p, uint16_t v) {
    p[0] = (uint8_t)(v & 0xFF);
    p[1] = (uint8_t)((v >> 8) & 0xFF);
}

static void putLE32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFF);
    p[1] = (uint8_t)((v >> 8) & 0xFF);
    p[2] = (uint8_t)((v >> 16) & 0xFF);
    p[3] = (uint8_t)((v >> 24) & 0xFF);
}

static bool writeBmp24(const std::string &path, int w, int h,
                       const std::vector<uint8_t> &rgb) {
    const int rowBytes = w * 3;
    const int pad = (4 - (rowBytes % 4)) % 4;
    const int stride = rowBytes + pad;
    const uint32_t pixelBytes = (uint32_t)stride * (uint32_t)h;
    const uint32_t fileSize = 54u + pixelBytes;

    FILE *f = fopen(path.c_str(), "wb");
    if (!f) return false;

    uint8_t hdr[54];
    memset(hdr, 0, sizeof(hdr));
    hdr[0] = 'B';
    hdr[1] = 'M';
    putLE32(hdr + 2, fileSize);
    putLE32(hdr + 10, 54);
    putLE32(hdr + 14, 40);
    putLE32(hdr + 18, (uint32_t)w);
    putLE32(hdr + 22, (uint32_t)h); // positive height = bottom-up rows
    putLE16(hdr + 26, 1);
    putLE16(hdr + 28, 24);
    putLE32(hdr + 30, 0);
    putLE32(hdr + 34, pixelBytes);
    putLE32(hdr + 38, 2835);
    putLE32(hdr + 42, 2835);
    if (fwrite(hdr, 1, sizeof(hdr), f) != sizeof(hdr)) {
        fclose(f);
        return false;
    }

    std::vector<uint8_t> row((size_t)stride, 0);
    for (int y = h - 1; y >= 0; --y) {
        const uint8_t *src = &rgb[(size_t)y * (size_t)w * 3];
        for (int x = 0; x < w; ++x) {
            row[(size_t)x * 3 + 0] = src[(size_t)x * 3 + 2]; // B
            row[(size_t)x * 3 + 1] = src[(size_t)x * 3 + 1]; // G
            row[(size_t)x * 3 + 2] = src[(size_t)x * 3 + 0]; // R
        }
        if (fwrite(row.data(), 1, (size_t)stride, f) != (size_t)stride) {
            fclose(f);
            return false;
        }
    }
    fclose(f);
    return true;
}

// 20 px coordinate overlay, applied to the RGB copy at shot time only.
static void applyGrid(std::vector<uint8_t> &rgb, int w, int h) {
    for (int y = 0; y < h; ++y) {
        for (int x = 0; x < w; ++x) {
            if ((x % 20) != 0 && (y % 20) != 0) continue;
            const bool major = ((x % 100) == 0) || ((y % 100) == 0);
            uint8_t *p = &rgb[((size_t)y * (size_t)w + (size_t)x) * 3];
            const uint8_t tr = major ? 0 : 0;
            const uint8_t tg = major ? 255 : 200;
            const uint8_t tb = major ? 255 : 0;
            p[0] = (uint8_t)((p[0] + tr) / 2);
            p[1] = (uint8_t)((p[1] + tg) / 2);
            p[2] = (uint8_t)((p[2] + tb) / 2);
        }
    }
}

// ---------------------------------------------------------------------------
// Tree / label / click dumps
// ---------------------------------------------------------------------------

static void dumpTree(lv_obj_t *obj, int depth, int maxDepth) {
    if (!obj) return;
    if (maxDepth >= 0 && depth > maxDepth) return;

    std::string indent((size_t)std::min(depth * 2, 40), ' ');
    lv_area_t a;
    lv_obj_get_coords(obj, &a);
    const int w = a.x2 - a.x1 + 1;
    const int h = a.y2 - a.y1 + 1;
    const uint32_t kids = lv_obj_get_child_cnt(obj);

    std::string text;
    if (lv_obj_has_class(obj, &lv_label_class)) {
        const char *t = lv_label_get_text(obj);
        if (t && *t) text = " text=\"" + escapeText(t) + "\"";
    } else {
        std::string lt = firstLabelText(obj);
        if (!lt.empty()) text = " label=\"" + escapeText(lt.c_str()) + "\"";
    }

    printf("tree: %sclass=%s obj=%p x=%d y=%d w=%d h=%d kids=%u flags=%s%s\n",
           indent.c_str(), className(obj), (void *)obj, (int)a.x1, (int)a.y1, w, h,
           (unsigned)kids, flagsToString(obj).c_str(), text.c_str());

    if (maxDepth >= 0 && depth == maxDepth) {
        if (kids > 0) {
            printf("tree: %s  ... (%u children not shown)\n", indent.c_str(),
                   (unsigned)kids);
        }
        return;
    }
    for (uint32_t i = 0; i < kids; ++i) {
        dumpTree(lv_obj_get_child(obj, (int32_t)i), depth + 1, maxDepth);
    }
}

static void collectLabels(const std::vector<lv_obj_t *> &order,
                          const std::vector<lv_obj_t *> &paint) {
    for (lv_obj_t *obj : order) {
        if (!obj || !lv_obj_has_class(obj, &lv_label_class)) continue;
        const char *text = lv_label_get_text(obj);
        if (!text || !*text) continue;
        lv_area_t vis;
        if (!computeVisibleRect(obj, &vis)) continue;
        if (isCoveredByOpaque(obj, vis, paint)) continue;
        const int w = vis.x2 - vis.x1 + 1;
        const int h = vis.y2 - vis.y1 + 1;
        const std::string textEsc = escapeText(text);
        printf("label: layer=%s obj=%p x=%d y=%d w=%d h=%d text=\"%s\"\n", layerOf(obj),
               (void *)obj, (int)vis.x1, (int)vis.y1, w, h, textEsc.c_str());
    }
}

static void collectClicks(lv_obj_t *root, const std::vector<lv_obj_t *> &paint,
                          std::vector<lv_obj_t *> &out) {
    (void)paint;
    if (!root) return;
    if (lv_obj_get_parent(root) != nullptr && lv_obj_has_flag(root, LV_OBJ_FLAG_CLICKABLE)) {
        lv_area_t vis;
        if (computeVisibleRect(root, &vis)) {
            out.push_back(root);
        }
    }
    uint32_t n = lv_obj_get_child_cnt(root);
    // Skip hidden subtrees entirely (hidden hides children too).
    if (lv_obj_has_flag(root, LV_OBJ_FLAG_HIDDEN)) return;
    for (uint32_t i = 0; i < n; ++i) {
        collectClicks(lv_obj_get_child(root, (int32_t)i), paint, out);
    }
}

static void printClicks() {
    lv_disp_t *disp = lv_disp_get_default();
    if (!disp) return;
    std::vector<lv_obj_t *> paint = buildPaintOrder();
    std::vector<lv_obj_t *> roots = {lv_disp_get_scr_act(disp),
                                     lv_disp_get_layer_top(disp),
                                     lv_disp_get_layer_sys(disp)};
    for (lv_obj_t *root : roots) {
        if (!root) continue;
        // Do not print the layer root itself; start from its children.
        if (lv_obj_has_flag(root, LV_OBJ_FLAG_HIDDEN)) continue;
        uint32_t n = lv_obj_get_child_cnt(root);
        std::vector<lv_obj_t *> clicks;
        for (uint32_t i = 0; i < n; ++i) {
            collectClicks(lv_obj_get_child(root, (int32_t)i), paint, clicks);
        }
        for (lv_obj_t *c : clicks) {
            lv_area_t vis;
            if (!computeVisibleRect(c, &vis)) continue;
            const int x = vis.x1, y = vis.y1;
            const int w = vis.x2 - vis.x1 + 1;
            const int h = vis.y2 - vis.y1 + 1;
            const int cx = x + w / 2;
            const int cy = y + h / 2;
            std::string label = firstLabelText(c);
            std::string extra;
            if (!label.empty()) {
                extra = " label=\"" + escapeText(label.c_str()) + "\"";
            }
            printf("click: layer=%s obj=%p class=%s x=%d y=%d w=%d h=%d cx=%d cy=%d "
                   "disabled=%d%s\n",
                   layerOf(c), (void *)c, className(c), x, y, w, h, cx, cy,
                   lv_obj_has_state(c, LV_STATE_DISABLED) ? 1 : 0, extra.c_str());
        }
    }
}

// ---------------------------------------------------------------------------
// Checks: expect / waitfor / golden / diff
// ---------------------------------------------------------------------------

static void checkPass(const std::string &what) {
    g_checks++;
    printf("check: PASS %s\n", what.c_str());
}

static void checkFail(const std::string &what, const std::string &why) {
    g_checks++;
    g_failures++;
    if (why.empty()) {
        printf("check: FAIL %s\n", what.c_str());
    } else {
        printf("check: FAIL %s (%s)\n", what.c_str(), why.c_str());
    }
}

static uint64_t fnv1a64(const uint8_t *data, size_t n) {
    uint64_t h = 14695981039346656037ULL; // FNV-1a 64-bit offset basis
    for (size_t i = 0; i < n; ++i) {
        h ^= data[i];
        h *= 1099511628211ULL;
    }
    return h;
}

static std::string parentDir(const std::string &p) {
    size_t slash = p.find_last_of('/');
    if (slash == std::string::npos) return ".";
    if (slash == 0) return "/";
    return p.substr(0, slash);
}

static uint16_t rdLE16(const uint8_t *p) {
    return (uint16_t)((uint16_t)p[0] | ((uint16_t)p[1] << 8));
}

static uint32_t rdLE32(const uint8_t *p) {
    return (uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) |
           ((uint32_t)p[3] << 24);
}

static uint32_t parseHexColor(const std::string &s) {
    std::string t = s;
    if (!t.empty() && t[0] == '#') t.erase(0, 1);
    if (t.size() != 6) throw SimError("color must be RRGGBB, got '" + s + "'");
    for (char c : t) {
        if (!isxdigit((unsigned char)c)) {
            throw SimError("invalid hex color '" + s + "'");
        }
    }
    return (uint32_t)strtoul(t.c_str(), nullptr, 16);
}

static std::string validateName(const std::string &name, const char *what) {
    if (name.empty() || name.find('/') != std::string::npos ||
        name.find('\\') != std::string::npos ||
        name.find("..") != std::string::npos) {
        throw SimError(std::string("invalid ") + what + " name '" + name + "'");
    }
    return name;
}

// Capture the current frame as top-down RGB888 (pumps 20 ms first so pending
// LVGL invalidations have been rendered).
static bool captureCurrentRgb(std::vector<uint8_t> &rgb) {
    pump_ms(20);
    return captureFrame(rgb, nullptr, nullptr, nullptr);
}

// Minimal 24-bit uncompressed BMP reader (our own shot format; handles both
// bottom-up and top-down height).
static bool readBmp24(const std::string &path, int &w, int &h,
                      std::vector<uint8_t> &rgb) {
    FILE *f = fopen(path.c_str(), "rb");
    if (!f) return false;
    uint8_t fh[14];
    if (fread(fh, 1, 14, f) != 14 || fh[0] != 'B' || fh[1] != 'M') {
        fclose(f);
        return false;
    }
    const uint32_t dataOff = rdLE32(fh + 10);
    uint8_t ih[40];
    if (fread(ih, 1, 40, f) != 40) {
        fclose(f);
        return false;
    }
    if (rdLE32(ih) < 40) {
        fclose(f);
        return false;
    }
    const int32_t bw = (int32_t)rdLE32(ih + 4);
    const int32_t bh = (int32_t)rdLE32(ih + 8);
    const uint16_t planes = rdLE16(ih + 12);
    const uint16_t bpp = rdLE16(ih + 14);
    const uint32_t comp = rdLE32(ih + 16);
    if (planes != 1 || bpp != 24 || comp != 0 || bw <= 0 || bh == 0) {
        fclose(f);
        return false;
    }
    const bool topDown = bh < 0;
    const int absH = topDown ? -bh : bh;
    const int stride = ((bw * 3 + 3) / 4) * 4;
    if (fseek(f, (long)dataOff, SEEK_SET) != 0) {
        fclose(f);
        return false;
    }
    std::vector<uint8_t> row((size_t)stride);
    rgb.assign((size_t)bw * (size_t)absH * 3, 0);
    for (int y = 0; y < absH; ++y) {
        if (fread(row.data(), 1, (size_t)stride, f) != (size_t)stride) {
            fclose(f);
            return false;
        }
        const int dstY = topDown ? y : (absH - 1 - y);
        for (int x = 0; x < bw; ++x) {
            uint8_t *d = &rgb[((size_t)dstY * (size_t)bw + (size_t)x) * 3];
            d[0] = row[(size_t)x * 3 + 2]; // R
            d[1] = row[(size_t)x * 3 + 1]; // G
            d[2] = row[(size_t)x * 3 + 0]; // B
        }
    }
    fclose(f);
    w = bw;
    h = absH;
    return true;
}

// Visible, non-empty label texts: same visibility rules as the `labels` dump
// (clipped by ancestors, hidden/covered removed), including layer_top.
static std::vector<std::string> visibleLabelTexts() {
    std::vector<lv_obj_t *> paint = buildPaintOrder();
    std::vector<std::string> out;
    for (lv_obj_t *obj : paint) {
        if (!obj || !lv_obj_has_class(obj, &lv_label_class)) continue;
        const char *text = lv_label_get_text(obj);
        if (!text || !*text) continue;
        lv_area_t vis;
        if (!computeVisibleRect(obj, &vis)) continue;
        if (isCoveredByOpaque(obj, vis, paint)) continue;
        out.push_back(text);
    }
    return out;
}

static void loadGoldens() {
    if (g_goldensLoaded) return;
    g_goldensLoaded = true;
    g_goldens.clear();
    std::ifstream in(g_goldensPath);
    if (!in) return;
    std::string line;
    while (std::getline(in, line)) {
        if (!line.empty() && line.back() == '\r') line.pop_back();
        size_t hash = line.find('#');
        if (hash != std::string::npos) line.erase(hash);
        line = trim(line);
        if (line.empty()) continue;
        std::vector<std::string> t = tokenize(line);
        if (t.size() != 2) continue;
        errno = 0;
        char *end = nullptr;
        unsigned long long v = strtoull(t[1].c_str(), &end, 16);
        if (errno != 0 || end == t[1].c_str() || *end != '\0') continue;
        g_goldens[t[0]] = (uint64_t)v;
    }
}

static void saveGoldens() {
    if (!ensureDir(parentDir(g_goldensPath))) {
        throw SimError("cannot create goldens dir for " + g_goldensPath);
    }
    FILE *f = fopen(g_goldensPath.c_str(), "wb");
    if (!f) throw SimError("cannot write goldens file " + g_goldensPath);
    fprintf(f, "# FPVGate lcd_sim golden screen hashes (fnv1a64 of 240x320 RGB888 frame)\n");
    fprintf(f, "# Format: <name> <16 hex digits>. Regenerate with LCDSIM_UPDATE_GOLDENS=1\n");
    for (const auto &kv : g_goldens) {
        fprintf(f, "%s %016llx\n", kv.first.c_str(), (unsigned long long)kv.second);
    }
    fclose(f);
}

enum class CondKind {
    Page, Text, NoText, Px, Countdown, Finish, Boot, Sel, Callback,
    // extras beyond the required set (used by selfcheck for scroll/click asserts)
    Scroll, Start, Stop, Clear, DeepSleep, CountdownStart, CountdownCancel
};

struct Condition {
    CondKind kind = CondKind::Page;
    std::string str;
    long i1 = 0;
    long i2 = 0;
    uint32_t rgb = 0;
    bool on = false;
};

static std::string joinArgs(const std::vector<std::string> &a, size_t start) {
    std::string out;
    for (size_t i = start; i < a.size(); ++i) {
        if (!out.empty()) out += " ";
        out += a[i];
    }
    return out;
}

static Condition parseCondition(const std::vector<std::string> &a, size_t start) {
    if (start >= a.size()) throw SimError("missing condition");
    const std::string &k = a[start];
    const size_t n = a.size() - start - 1;
    Condition c;
    if (k == "page") {
        if (n != 1) throw SimError("usage: expect page NAME");
        c.kind = CondKind::Page;
        c.str = a[start + 1];
    } else if (k == "text" || k == "notext") {
        if (n < 1) throw SimError("usage: expect " + k + " SUBSTR");
        c.kind = (k == "text") ? CondKind::Text : CondKind::NoText;
        c.str = joinArgs(a, start + 1);
    } else if (k == "px") {
        if (n != 3) throw SimError("usage: expect px X Y RRGGBB");
        c.kind = CondKind::Px;
        c.i1 = argInt(a, start + 1, 0, 239, "x");
        c.i2 = argInt(a, start + 2, 0, 319, "y");
        c.rgb = parseHexColor(a[start + 3]);
    } else if (k == "countdown" || k == "finish" || k == "boot") {
        if (n != 1) throw SimError("usage: expect " + k + " on|off");
        c.kind = (k == "countdown") ? CondKind::Countdown
                 : (k == "finish")  ? CondKind::Finish
                                    : CondKind::Boot;
        c.on = parseOnOff(a[start + 1], k.c_str());
    } else if (k == "sel" || k == "selected") {
        if (n != 1) throw SimError("usage: expect sel N");
        c.kind = CondKind::Sel;
        c.i1 = argInt(a, start + 1, 0, 7, "sel");
    } else if (k == "callback") {
        if (n != 1) throw SimError("usage: expect callback N");
        c.kind = CondKind::Callback;
        c.i1 = argInt(a, start + 1, 0, 1000000, "callback count");
    } else if (k == "scroll") {
        if (n == 1) {
            c.kind = CondKind::Scroll;
            c.i1 = argInt(a, start + 1, 0, 100000, "scroll y");
            c.i2 = c.i1;
        } else if (n == 2) {
            c.kind = CondKind::Scroll;
            c.i1 = argInt(a, start + 1, 0, 100000, "scroll min");
            c.i2 = argInt(a, start + 2, 0, 100000, "scroll max");
            if (c.i2 < c.i1) throw SimError("scroll range max < min");
        } else {
            throw SimError("usage: expect scroll Y | MIN MAX");
        }
    } else if (k == "start" || k == "stop" || k == "clear" || k == "deepsleep" ||
               k == "countdownstart" || k == "countdowncancel") {
        if (n != 1) throw SimError("usage: expect " + k + " N");
        c.kind = (k == "start")           ? CondKind::Start
                 : (k == "stop")          ? CondKind::Stop
                 : (k == "clear")         ? CondKind::Clear
                 : (k == "deepsleep")     ? CondKind::DeepSleep
                 : (k == "countdownstart") ? CondKind::CountdownStart
                                           : CondKind::CountdownCancel;
        c.i1 = argInt(a, start + 1, 0, 1000000, k.c_str());
    } else {
        throw SimError("unknown condition '" + k +
                       "' (expected page|text|notext|px|countdown|finish|boot|sel|"
                       "selected|callback|scroll|start|stop|clear|deepsleep|"
                       "countdownstart|countdowncancel)");
    }
    return c;
}

static std::string describeCondition(const Condition &c) {
    char buf[80];
    switch (c.kind) {
        case CondKind::Page: return "page " + c.str;
        case CondKind::Text: return "text " + c.str;
        case CondKind::NoText: return "notext " + c.str;
        case CondKind::Px:
            snprintf(buf, sizeof(buf), "px %ld %ld %06X", c.i1, c.i2, c.rgb);
            return buf;
        case CondKind::Countdown: return std::string("countdown ") + (c.on ? "on" : "off");
        case CondKind::Finish: return std::string("finish ") + (c.on ? "on" : "off");
        case CondKind::Boot: return std::string("boot ") + (c.on ? "on" : "off");
        case CondKind::Sel: return "sel " + std::to_string(c.i1);
        case CondKind::Callback: return "callback " + std::to_string(c.i1);
        case CondKind::Scroll:
            if (c.i1 == c.i2) return "scroll " + std::to_string(c.i1);
            return "scroll " + std::to_string(c.i1) + ".." + std::to_string(c.i2);
        case CondKind::Start: return "start " + std::to_string(c.i1);
        case CondKind::Stop: return "stop " + std::to_string(c.i1);
        case CondKind::Clear: return "clear " + std::to_string(c.i1);
        case CondKind::DeepSleep: return "deepsleep " + std::to_string(c.i1);
        case CondKind::CountdownStart: return "countdownstart " + std::to_string(c.i1);
        case CondKind::CountdownCancel: return "countdowncancel " + std::to_string(c.i1);
    }
    return "?";
}

// Locate the tabview in the active screen tree and return the active page's
// vertical scroll offset (for the extra `scroll` condition / command).
static lv_obj_t *findTabview(lv_obj_t *root) {
    if (!root) return nullptr;
    if (lv_obj_has_class(root, &lv_tabview_class)) return root;
    const uint32_t n = lv_obj_get_child_cnt(root);
    for (uint32_t i = 0; i < n; ++i) {
        lv_obj_t *r = findTabview(lv_obj_get_child(root, (int32_t)i));
        if (r) return r;
    }
    return nullptr;
}

// Prefer the scrollable (page or descendant, e.g. the Racing page's inner
// content) with the largest vertical scroll range.
static void pickScrollable(lv_obj_t *obj, int *bestY, int *bestMax, int *bestScore) {
    if (!obj) return;
    const int sy = (int)lv_obj_get_scroll_y(obj);
    const int sb = (int)lv_obj_get_scroll_bottom(obj);
    const int mx = sy + (sb > 0 ? sb : 0);
    if (mx > *bestScore) {
        *bestScore = mx;
        *bestY = sy;
        *bestMax = mx;
    }
    const uint32_t n = lv_obj_get_child_cnt(obj);
    for (uint32_t i = 0; i < n; ++i) {
        pickScrollable(lv_obj_get_child(obj, (int32_t)i), bestY, bestMax, bestScore);
    }
}

static bool activePageScroll(int *y, int *max) {
    lv_disp_t *disp = lv_disp_get_default();
    if (!disp) return false;
    lv_obj_t *tv = findTabview(lv_disp_get_scr_act(disp));
    if (!tv) return false;
    lv_obj_t *cont = lv_tabview_get_content(tv);
    if (!cont) return false;
    const uint16_t act = lv_tabview_get_tab_act(tv);
    lv_obj_t *page = lv_obj_get_child(cont, (int32_t)act);
    if (!page) return false;
    int bestY = 0, bestMax = 0, bestScore = -1;
    pickScrollable(page, &bestY, &bestMax, &bestScore);
    if (y) *y = bestY;
    if (max) *max = bestMax;
    return true;
}

static bool evalCondition(const Condition &c, std::string *detail) {
    char buf[160];
    switch (c.kind) {
        case CondKind::Page: {
            const char *got = g_lcdUi->screenName();
            if (got && c.str == got) return true;
            if (detail) *detail = std::string("got page '") + (got ? got : "?") + "'";
            return false;
        }
        case CondKind::Text:
        case CondKind::NoText: {
            bool found = false;
            for (const auto &t : visibleLabelTexts()) {
                if (t.find(c.str) != std::string::npos) {
                    found = true;
                    break;
                }
            }
            const bool ok = (c.kind == CondKind::Text) ? found : !found;
            if (!ok && detail) *detail = found ? "text is visible" : "text not found";
            return ok;
        }
        case CondKind::Px: {
            std::vector<uint8_t> rgb;
            if (!captureFrame(rgb, nullptr, nullptr, nullptr)) {
                if (detail) *detail = "no framebuffer";
                return false;
            }
            const int x = (int)c.i1, y = (int)c.i2;
            const uint8_t *p = &rgb[((size_t)y * (size_t)g_screenW + (size_t)x) * 3];
            const int er = (int)((c.rgb >> 16) & 0xFF);
            const int eg = (int)((c.rgb >> 8) & 0xFF);
            const int eb = (int)(c.rgb & 0xFF);
            if (abs((int)p[0] - er) <= 8 && abs((int)p[1] - eg) <= 8 &&
                abs((int)p[2] - eb) <= 8) {
                return true;
            }
            if (detail) {
                snprintf(buf, sizeof(buf), "got %02X%02X%02X, want %06X (tol 8/ch)",
                         p[0], p[1], p[2], (unsigned)c.rgb);
                *detail = buf;
            }
            return false;
        }
        case CondKind::Countdown: {
            const bool v = g_lcdUi->countdownActive();
            if (v == c.on) return true;
            if (detail) *detail = std::string("countdown is ") + (v ? "on" : "off");
            return false;
        }
        case CondKind::Finish: {
            const bool v = g_lcdUi->finishActive();
            if (v == c.on) return true;
            if (detail) *detail = std::string("finish is ") + (v ? "on" : "off");
            return false;
        }
        case CondKind::Boot: {
            const bool v = g_lcdUi->bootOverlayActive();
            if (v == c.on) return true;
            if (detail) *detail = std::string("boot overlay is ") + (v ? "on" : "off");
            return false;
        }
        case CondKind::Sel: {
            const int v = (int)g_lcdUi->selectedPilot();
            if (v == (int)c.i1) return true;
            if (detail) *detail = "selectedPilot=" + std::to_string(v);
            return false;
        }
        case CondKind::Callback: {
            if (g_stats.pilotSelectCallbacks == (int)c.i1) return true;
            if (detail) {
                *detail = "callbacks=" + std::to_string(g_stats.pilotSelectCallbacks) +
                          " lastSeat=" + std::to_string(g_stats.lastPilotSelect);
            }
            return false;
        }
        case CondKind::Scroll: {
            int y = 0, maxY = 0;
            if (!activePageScroll(&y, &maxY)) {
                if (detail) *detail = "no tabview";
                return false;
            }
            if (y >= (int)c.i1 && y <= (int)c.i2) return true;
            if (detail) {
                *detail = "scroll y=" + std::to_string(y) + " max=" +
                          std::to_string(maxY);
            }
            return false;
        }
        case CondKind::Start:
        case CondKind::Stop:
        case CondKind::Clear:
        case CondKind::DeepSleep:
        case CondKind::CountdownStart:
        case CondKind::CountdownCancel: {
            int v = 0;
            const char *name = "start";
            if (c.kind == CondKind::Start) {
                v = g_stats.startReq;
                name = "start";
            } else if (c.kind == CondKind::Stop) {
                v = g_stats.stopReq;
                name = "stop";
            } else if (c.kind == CondKind::Clear) {
                v = g_stats.clearReq;
                name = "clear";
            } else if (c.kind == CondKind::DeepSleep) {
                v = g_stats.deepSleepReq;
                name = "deepsleep";
            } else if (c.kind == CondKind::CountdownStart) {
                v = g_stats.countdownStartReq;
                name = "countdownstart";
            } else {
                v = g_stats.countdownCancelReq;
                name = "countdowncancel";
            }
            if (v == (int)c.i1) return true;
            if (detail) *detail = std::string(name) + "=" + std::to_string(v);
            return false;
        }
    }
    return false;
}

// ---------------------------------------------------------------------------
// Command framework
// ---------------------------------------------------------------------------

struct Command {
    std::string name;
    int minArgs;
    int maxArgs;
    std::string usage;
    std::string help;
    std::function<void(const std::vector<std::string> &)> run;
};

static std::vector<Command> &commandTable() {
    static std::vector<Command> table;
    return table;
}

static void addCommand(const std::string &name, int minArgs, int maxArgs,
                       const std::string &usage, const std::string &help,
                       std::function<void(const std::vector<std::string> &)> run) {
    commandTable().push_back(Command{name, minArgs, maxArgs, usage, help, std::move(run)});
}

static const char *cueName(int idx) {
    switch (idx) {
        case BUZZER_CUE_NONE: return "BUZZER_CUE_NONE";
        case BUZZER_CUE_LOW_BATTERY: return "BUZZER_CUE_LOW_BATTERY";
        case BUZZER_CUE_RACE_START: return "BUZZER_CUE_RACE_START";
        case BUZZER_CUE_RACE_STOP: return "BUZZER_CUE_RACE_STOP";
        case BUZZER_CUE_LAP: return "BUZZER_CUE_LAP";
        case BUZZER_CUE_COUNTDOWN_TICK: return "BUZZER_CUE_COUNTDOWN_TICK";
        case BUZZER_CUE_COUNTDOWN_GO: return "BUZZER_CUE_COUNTDOWN_GO";
        case BUZZER_CUE_CALIB_START: return "BUZZER_CUE_CALIB_START";
        case BUZZER_CUE_CALIB_STOP: return "BUZZER_CUE_CALIB_STOP";
        case BUZZER_CUE_WEB_CHIRP: return "BUZZER_CUE_WEB_CHIRP";
        default: return "BUZZER_CUE_?";
    }
}

static void printUsage(FILE *f) {
    fprintf(f, "usage: lcdsim [--help] SCRIPT...\n");
    fprintf(f, "  Host simulator for lib/LCD_UI (240x320 RGB565 full-screen buffer).\n");
    fprintf(f, "  Script lines: one command per line; '#' starts a comment; blank lines ignored.\n");
    fprintf(f, "  Shots go to build/out/<NAME>.bmp (override with LCDSIM_OUT_DIR).\n");
}

static void printHelp(FILE *f) {
    fprintf(f, "commands:\n");
    for (const auto &c : commandTable()) {
        std::string left = "  " + c.name + (c.usage.empty() ? "" : " " + c.usage);
        fprintf(f, "%-36s %s\n", left.c_str(), c.help.c_str());
    }
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

static void registerCommands() {
    // --- clock / script ---
    addCommand("wait", 1, 1, "MS",
               "Advance the virtual clock by MS milliseconds (5 ms steps)",
               [](const std::vector<std::string> &a) {
                   int ms = (int)argInt(a, 0, 0, 3600000, "ms");
                   pump_ms(ms);
               });

    // --- scripted touch (CST820 stub) ---
    addCommand("down", 2, 2, "X Y",
               "Touch down at (X,Y); pumps 10 ms so the press is sampled",
               [](const std::vector<std::string> &a) {
                   int x = (int)argInt(a, 0, 0, 239, "x");
                   int y = (int)argInt(a, 1, 0, 319, "y");
                   touchSet(true, x, y);
                   pump_ms(10);
               });

    addCommand("move", 2, 2, "X Y",
               "Move the active touch to (X,Y); pumps 10 ms",
               [](const std::vector<std::string> &a) {
                   int x = (int)argInt(a, 0, 0, 239, "x");
                   int y = (int)argInt(a, 1, 0, 319, "y");
                   touchSet(sim_touch_down, x, y);
                   pump_ms(10);
               });

    addCommand("up", 0, 0, "",
               "Release touch; pumps 10 ms so the release is sampled",
               [](const std::vector<std::string> &) {
                   touchSet(false, sim_touch_x, sim_touch_y);
                   pump_ms(10);
               });

    addCommand("tap", 2, 3, "X Y [HOLD]",
               "Tap (X,Y), holding HOLD ms (default 60) before release",
               [](const std::vector<std::string> &a) {
                   int x = (int)argInt(a, 0, 0, 239, "x");
                   int y = (int)argInt(a, 1, 0, 319, "y");
                   int hold = a.size() > 2 ? (int)argInt(a, 2, 0, 10000, "hold") : 60;
                   touchSet(true, x, y);
                   pump_ms(hold > 0 ? hold : 5);
                   touchSet(false, x, y);
                   pump_ms(40);
               });

    addCommand("swipe", 4, 6, "X1 Y1 X2 Y2 [STEPS] [MS]",
               "Drag from (X1,Y1) to (X2,Y2) in STEPS moves (default 8) over MS ms (default 200)",
               [](const std::vector<std::string> &a) {
                   int x1 = (int)argInt(a, 0, 0, 239, "x1");
                   int y1 = (int)argInt(a, 1, 0, 319, "y1");
                   int x2 = (int)argInt(a, 2, 0, 239, "x2");
                   int y2 = (int)argInt(a, 3, 0, 319, "y2");
                   int steps = a.size() > 4 ? (int)argInt(a, 4, 1, 1000, "steps") : 8;
                   int dur = a.size() > 5 ? (int)argInt(a, 5, 10, 60000, "ms") : 200;
                   int stepMs = std::max(5, dur / steps);
                   touchSet(true, x1, y1);
                   pump_ms(10);
                   for (int i = 1; i <= steps; ++i) {
                       double t = (double)i / (double)steps;
                       int x = (int)std::lround(x1 + (x2 - x1) * t);
                       int y = (int)std::lround(y1 + (y2 - y1) * t);
                       touchSet(true, x, y);
                       pump_ms(stepMs);
                   }
                   touchSet(false, x2, y2);
                   pump_ms(60);
               });

    // --- screenshots ---
    addCommand("shot", 1, 1, "NAME",
               "Write build/out/NAME.bmp (pumps 20 ms first; grid overlay if grid on)",
               [](const std::vector<std::string> &a) {
                   pump_ms(20);
                   std::string name = a[0];
                   if (name.empty() || name.find('/') != std::string::npos ||
                       name.find('\\') != std::string::npos ||
                       name.find("..") != std::string::npos) {
                       throw SimError("invalid shot name '" + name + "'");
                   }
                   if (name.size() < 4 || name.substr(name.size() - 4) != ".bmp") {
                       name += ".bmp";
                   }
                   if (!ensureDir(g_outDir)) {
                       throw SimError("cannot create output dir " + g_outDir);
                   }
                   std::string path = g_outDir + "/" + name;
                   std::vector<uint8_t> rgb;
                   size_t nonBlack = 0, colors = 0;
                   uint32_t hash = 0;
                   if (!captureFrame(rgb, &nonBlack, &colors, &hash)) {
                       throw SimError("cannot read LVGL display buffer");
                   }
                   if (g_grid) applyGrid(rgb, g_screenW, g_screenH);
                   if (!writeBmp24(path, g_screenW, g_screenH, rgb)) {
                       throw SimError("cannot write " + path);
                   }
                   printf("bmp: wrote %s %dx%d nonblack=%zu colors=%zu fnv=0x%08x\n",
                          path.c_str(), g_screenW, g_screenH, nonBlack, colors, hash);
               });

    // --- feed values (what main.cpp writes on core 1) ---
    addCommand("boot", 0, 0, "",
               "Call setBootComplete(); next UI tick dismisses the boot overlay",
               [](const std::vector<std::string> &) {
                   g_lcdUi->setBootComplete();
                   pump_ms(10);
               });

    addCommand("rssi", 1, 1, "V", "Feed RSSI 0..255",
               [](const std::vector<std::string> &a) {
                   g_feed.rssi = (uint8_t)argInt(a, 0, 0, 255, "rssi");
                   simFeed();
                   pump_ms(10);
               });

    addCommand("race", 1, 1, "on|off",
               "Feed race state: on feeds the timing values, off feeds zeroed timers",
               [](const std::vector<std::string> &a) {
                   g_feed.race = parseOnOff(a[0], "race");
                   simFeed();
                   pump_ms(10);
               });

    addCommand("timing", 4, 4, "RACE CURRENT FASTEST BEST3",
               "Set race / current lap / fastest lap / best-3 timings in ms",
               [](const std::vector<std::string> &a) {
                   g_feed.raceMs = (uint32_t)argInt(a, 0, 0, 0x7FFFFFFFL, "race ms");
                   g_feed.currentLapMs =
                       (uint32_t)argInt(a, 1, 0, 0x7FFFFFFFL, "current lap ms");
                   g_feed.fastestLapMs =
                       (uint32_t)argInt(a, 2, 0, 0x7FFFFFFFL, "fastest lap ms");
                   g_feed.fastest3Ms =
                       (uint32_t)argInt(a, 3, 0, 0x7FFFFFFFL, "best-3 ms");
                   simFeed();
                   pump_ms(10);
               });

    addCommand("thr", 2, 2, "ENTER EXIT",
               "Set enter / exit RSSI thresholds 0..255",
               [](const std::vector<std::string> &a) {
                   g_feed.enter = (uint8_t)argInt(a, 0, 0, 255, "enter");
                   g_feed.exit = (uint8_t)argInt(a, 1, 0, 255, "exit");
                   simFeed();
                   pump_ms(10);
               });

    addCommand("band", 4, 4, "SYS BAND CH FREQ",
               "Set system/band/channel indices (0..255) and frequency MHz (0..65535)",
               [](const std::vector<std::string> &a) {
                   g_feed.sys = (uint8_t)argInt(a, 0, 0, 255, "system");
                   g_feed.band = (uint8_t)argInt(a, 1, 0, 255, "band");
                   g_feed.ch = (uint8_t)argInt(a, 2, 0, 255, "channel");
                   g_feed.freq = (uint16_t)argInt(a, 3, 0, 65535, "freq");
                   simFeed();
                   pump_ms(10);
               });

    addCommand("batt", 1, 1, "TENTHS",
               "Set battery voltage in tenths of a volt (42 = 4.2 V); 0 = do not feed battery",
               [](const std::vector<std::string> &a) {
                   g_feed.batt = (uint16_t)argInt(a, 0, 0, 65535, "battery tenths");
                   simFeed();
                   pump_ms(10);
               });

    addCommand("wifi", 1, 1, "on|off", "Set WiFi status-bar indicator",
               [](const std::vector<std::string> &a) {
                   g_feed.wifi = parseOnOff(a[0], "wifi");
                   simFeed();
                   pump_ms(10);
               });

    addCommand("cd", 1, 1, "0|1",
               "Set countdown style: 0 = classic 'Less than 5', 1 = visible 10..1..GO",
               [](const std::vector<std::string> &a) {
                   g_feed.cdMode = (uint8_t)argInt(a, 0, 0, 1, "cd mode");
                   simFeed();
                   pump_ms(10);
               });

    // --- pilot grid feed (updatePilotGrid) ---
    addCommand("pilots", 1, 1, "N",
               "Pilot grid count 1..8 (Pilots page skipped in swipe chain at <= 1); defaults: RSSI 210-20*i, laps 3-(i%4), mhz 5658+37*i, names P<n>",
               [](const std::vector<std::string> &a) {
                   int n = (int)argInt(a, 0, 1, 8, "pilot count");
                   g_feed.pilots.count = n;
                   if (g_feed.pilots.sel >= n) g_feed.pilots.sel = n - 1;
                   simFeed();
                   pump_ms(10);
               });

    addCommand("sel", 1, 1, "N",
               "Select pilot seat 0..7 (fed as updatePilotGrid selected; assert with 'expect sel N')",
               [](const std::vector<std::string> &a) {
                   g_feed.pilots.sel = (int)argInt(a, 0, 0, 7, "sel");
                   simFeed();
                   pump_ms(10);
               });

    addCommand("prssi", 2, 2, "SEAT V", "Set pilot seat RSSI 0..255",
               [](const std::vector<std::string> &a) {
                   int seat = (int)argInt(a, 0, 0, 7, "seat");
                   g_feed.pilots.rssi[seat] = (uint8_t)argInt(a, 1, 0, 255, "rssi");
                   simFeed();
                   pump_ms(10);
               });

    addCommand("plaps", 2, 2, "SEAT L", "Set pilot seat lap count 0..65535",
               [](const std::vector<std::string> &a) {
                   int seat = (int)argInt(a, 0, 0, 7, "seat");
                   g_feed.pilots.laps[seat] = (uint16_t)argInt(a, 1, 0, 65535, "laps");
                   simFeed();
                   pump_ms(10);
               });

    addCommand("pmhz", 2, 2, "SEAT MHZ", "Set pilot seat frequency MHz 0..65535",
               [](const std::vector<std::string> &a) {
                   int seat = (int)argInt(a, 0, 0, 7, "seat");
                   g_feed.pilots.mhz[seat] = (uint16_t)argInt(a, 1, 0, 65535, "mhz");
                   simFeed();
                   pump_ms(10);
               });

    addCommand("pname", 2, 6, "SEAT TEXT...",
               "Set pilot seat name (use '-' for empty -> P<n>); joined words, max 20 ASCII chars",
               [](const std::vector<std::string> &a) {
                   int seat = (int)argInt(a, 0, 0, 7, "seat");
                   std::string t = joinArgs(a, 1);
                   if (t == "-") t.clear();
                   if (t.size() > 20) t.resize(20);
                   g_feed.pilots.name[seat] = t;
                   simFeed();
                   pump_ms(10);
               });

    // --- overlays / lap list ---
    addCommand("countdown", 0, 2, "[trigger 0|1]",
               "Request countdown overlay; TRIGGER 1 (default) auto-starts the race after GO",
               [](const std::vector<std::string> &a) {
                   bool trigger = true;
                   if (a.size() == 1) {
                       if (a[0] == "trigger") {
                           trigger = true;
                       } else {
                           trigger = argInt(a, 0, 0, 1, "trigger") != 0;
                       }
                   } else if (a.size() == 2) {
                       if (a[0] != "trigger") {
                           throw SimError("usage: countdown [trigger 0|1]");
                       }
                       trigger = argInt(a, 1, 0, 1, "trigger") != 0;
                   }
                   g_lcdUi->requestCountdown(trigger);
                   pump_ms(10);
               });

    addCommand("finish", 0, 0, "", "Request the STOPPED finish overlay (requestShowFinish)",
               [](const std::vector<std::string> &) {
                   g_lcdUi->requestShowFinish();
                   pump_ms(10);
               });

    addCommand("extstate", 1, 1, "started|stopped|cleared",
               "Notify external race state (notifyRaceStarted/Stopped/Cleared) + pump uiTick",
               [](const std::vector<std::string> &a) {
                   if (a[0] == "started") {
                       g_lcdUi->notifyRaceStarted();
                   } else if (a[0] == "stopped") {
                       g_lcdUi->notifyRaceStopped();
                   } else if (a[0] == "cleared") {
                       g_lcdUi->notifyRaceCleared();
                   } else {
                       throw SimError("expected started|stopped|cleared, got '" + a[0] + "'");
                   }
                   pump_ms(10);
               });

    addCommand("lap", 1, 2, "[add] MS", "Add a lap time MS to the lap display",
               [](const std::vector<std::string> &a) {
                   long ms;
                   if (a.size() == 2) {
                       if (a[0] != "add") {
                           throw SimError("usage: lap [add] MS");
                       }
                       ms = argInt(a, 1, 0, 3600000, "lap ms");
                   } else {
                       ms = argInt(a, 0, 0, 3600000, "lap ms");
                   }
                   g_lcdUi->addLap((uint32_t)ms);
                   pump_ms(10);
               });

    addCommand("clearlaps", 0, 0, "", "Clear the lap display",
               [](const std::vector<std::string> &) {
                   g_lcdUi->clearLaps();
                   pump_ms(10);
               });

    // --- self-checks ---
    addCommand("expect", 2, 6, "<condition>",
               "Check: page NAME | text SUBSTR | notext SUBSTR | px X Y RRGGBB | countdown on|off | finish on|off | boot on|off | sel N | selected N | callback N | scroll Y|MIN MAX | start|stop|clear|deepsleep|countdownstart|countdowncancel N",
               [](const std::vector<std::string> &a) {
                   pump_ms(20);
                   Condition c = parseCondition(a, 0);
                   std::string what = "expect " + describeCondition(c);
                   std::string detail;
                   bool ok = evalCondition(c, &detail);
                   if (ok) checkPass(what);
                   else checkFail(what, detail);
               });

    addCommand("waitfor", 3, 7, "MS <condition>",
               "Pump up to MS ms until an expect condition holds (e.g. waitfor 3000 text GO!)",
               [](const std::vector<std::string> &a) {
                   int ms = (int)argInt(a, 0, 0, 600000, "ms");
                   size_t start = 1;
                   if (a.size() > 1 && a[1] == "expect") start = 2;
                   Condition c = parseCondition(a, start);
                   std::string what =
                       "waitfor " + std::to_string(ms) + " " + describeCondition(c);
                   std::string detail;
                   const int64_t t0 = sim_now_us;
                   bool ok = evalCondition(c, &detail);
                   while (!ok && (sim_now_us - t0) < (int64_t)ms * 1000) {
                       int64_t remainMs =
                           ((int64_t)ms * 1000 - (sim_now_us - t0)) / 1000;
                       if (remainMs <= 0) break;
                       int step = (int)std::min<int64_t>(10, remainMs);
                       pump_ms(step);
                       detail.clear();
                       ok = evalCondition(c, &detail);
                   }
                   if (ok) {
                       char buf[48];
                       snprintf(buf, sizeof(buf), "(after %lld ms)",
                                (long long)((sim_now_us - t0) / 1000));
                       checkPass(what + " " + buf);
                   } else {
                       checkFail(what, std::string("timeout") +
                                          (detail.empty() ? "" : ": " + detail));
                   }
               });

    addCommand("golden", 1, 2, "NAME [record]",
               "Compare frame fnv1a64 to goldens/screens.txt (missing records; mismatch fails + saves build/out/NAME.golden.bmp); 'record' or LCDSIM_UPDATE_GOLDENS=1 re-records",
               [](const std::vector<std::string> &a) {
                   std::string name = validateName(a[0], "golden");
                   bool forceRecord = false;
                   if (a.size() == 2) {
                       if (a[1] != "record") throw SimError("usage: golden NAME [record]");
                       forceRecord = true;
                   }
                   std::vector<uint8_t> rgb;
                   if (!captureCurrentRgb(rgb)) {
                       throw SimError("cannot read LVGL display buffer");
                   }
                   const uint64_t h = fnv1a64(rgb.data(), rgb.size());
                   loadGoldens();
                   auto it = g_goldens.find(name);
                   const bool exists = it != g_goldens.end();
                   if (g_updateGoldens || forceRecord || !exists) {
                       g_goldens[name] = h;
                       saveGoldens();
                       char buf[64];
                       snprintf(buf, sizeof(buf), "fnv=0x%016llx",
                                (unsigned long long)h);
                       std::string how = !exists ? "recorded (new)"
                                         : (g_updateGoldens || forceRecord)
                                             ? "updated"
                                             : "recorded";
                       checkPass("golden " + name + " " + how + " " + buf);
                       return;
                   }
                   if (it->second == h) {
                       char buf[64];
                       snprintf(buf, sizeof(buf), "fnv=0x%016llx",
                                (unsigned long long)h);
                       checkPass("golden " + name + " " + buf);
                       return;
                   }
                   if (!ensureDir(g_outDir)) {
                       throw SimError("cannot create output dir " + g_outDir);
                   }
                   std::string goldenBmp = g_outDir + "/" + name + ".golden.bmp";
                   writeBmp24(goldenBmp, g_screenW, g_screenH, rgb);
                   char buf[200];
                   snprintf(buf, sizeof(buf),
                            "expected=0x%016llx actual=0x%016llx (wrote %s)",
                            (unsigned long long)it->second, (unsigned long long)h,
                            goldenBmp.c_str());
                   checkFail("golden " + name, buf);
               });

    addCommand("diff", 1, 2, "NAME [MAXPX]",
               "Compare current frame with build/out/NAME.bmp; write NAME.diff.bmp; fail if differing px > MAXPX (default 0)",
               [](const std::vector<std::string> &a) {
                   std::string name = a[0];
                   if (name.size() >= 4 && name.substr(name.size() - 4) == ".bmp") {
                       name = name.substr(0, name.size() - 4);
                   }
                   name = validateName(name, "diff");
                   const long maxPx =
                       a.size() > 1 ? argInt(a, 1, 0, 240 * 320, "maxpx") : 0;
                   std::vector<uint8_t> cur;
                   if (!captureCurrentRgb(cur)) {
                       throw SimError("cannot read LVGL display buffer");
                   }
                   std::string refPath = g_outDir + "/" + name + ".bmp";
                   int rw = 0, rh = 0;
                   std::vector<uint8_t> ref;
                   if (!readBmp24(refPath, rw, rh, ref)) {
                       throw SimError("cannot read reference " + refPath +
                                      " (make one with 'shot " + name + "')");
                   }
                   if (rw != g_screenW || rh != g_screenH) {
                       throw SimError("reference size mismatch for " + refPath);
                   }
                   size_t diffs = 0;
                   std::vector<uint8_t> out(cur.size());
                   for (int i = 0; i < g_screenW * g_screenH; ++i) {
                       const uint8_t *c = &cur[(size_t)i * 3];
                       const uint8_t *r = &ref[(size_t)i * 3];
                       const bool same = c[0] == r[0] && c[1] == r[1] && c[2] == r[2];
                       if (!same) diffs++;
                       uint8_t *o = &out[(size_t)i * 3];
                       if (same) {
                           o[0] = (uint8_t)(c[0] / 3);
                           o[1] = (uint8_t)(c[1] / 3);
                           o[2] = (uint8_t)(c[2] / 3);
                       } else {
                           o[0] = 255;
                           o[1] = 0;
                           o[2] = 255;
                       }
                   }
                   if (!ensureDir(g_outDir)) {
                       throw SimError("cannot create output dir " + g_outDir);
                   }
                   std::string diffPath = g_outDir + "/" + name + ".diff.bmp";
                   if (!writeBmp24(diffPath, g_screenW, g_screenH, out)) {
                       throw SimError("cannot write " + diffPath);
                   }
                   char buf[160];
                   if ((long)diffs <= maxPx) {
                       snprintf(buf, sizeof(buf), "differing=%zu max=%ld (wrote %s)",
                                diffs, maxPx, diffPath.c_str());
                       checkPass("diff " + name + " " + buf);
                   } else {
                       snprintf(buf, sizeof(buf),
                                "differing=%zu exceeds max=%ld (wrote %s)", diffs,
                                maxPx, diffPath.c_str());
                       checkFail("diff " + name, buf);
                   }
               });

    // --- diagnostics ---
    addCommand("deltas", 0, 0, "",
               "Pump 10 ms and dump requests consumed by the fake main loop",
               [](const std::vector<std::string> &) {
                   pump_ms(10);
                   printf("deltas: start=%d stop=%d clear=%d deepsleep=%d "
                          "countdownstart=%d countdowncancel=%d\n",
                          g_stats.startReq, g_stats.stopReq, g_stats.clearReq,
                          g_stats.deepSleepReq, g_stats.countdownStartReq,
                          g_stats.countdownCancelReq);
                   printf("deltas: system count=%d sum=%d last=%d\n", g_stats.systemCount,
                          g_stats.systemSum, g_stats.systemLast);
                   printf("deltas: band count=%d sum=%d last=%d\n", g_stats.bandCount,
                          g_stats.bandSum, g_stats.bandLast);
                   printf("deltas: channel count=%d sum=%d last=%d\n",
                          g_stats.channelCount, g_stats.channelSum, g_stats.channelLast);
                   printf("deltas: enter count=%d sum=%d last=%d\n", g_stats.enterCount,
                          g_stats.enterSum, g_stats.enterLast);
                   printf("deltas: exit count=%d sum=%d last=%d\n", g_stats.exitCount,
                          g_stats.exitSum, g_stats.exitLast);
                   std::string cues;
                   for (int i = 0; i < 16; ++i) {
                       if (g_stats.buzzerCount[i] == 0) continue;
                       if (!cues.empty()) cues += ",";
                       cues += cueName(i);
                       cues += ":";
                       cues += std::to_string(g_stats.buzzerCount[i]);
                   }
                   printf("deltas: buzzer total=%d last=%s cues=%s\n", g_stats.buzzerTotal,
                          cueName(g_stats.buzzerLast),
                          cues.empty() ? "-" : cues.c_str());
                   printf("deltas: pilotsel callbacks=%d last=%d\n",
                          g_stats.pilotSelectCallbacks, g_stats.lastPilotSelect);
               });

    addCommand("probe", 2, 2, "X Y",
               "LVGL hit-test at (X,Y); print the deepest clickable object there",
               [](const std::vector<std::string> &a) {
                   int x = (int)argInt(a, 0, 0, 239, "x");
                   int y = (int)argInt(a, 1, 0, 319, "y");
                   lv_disp_t *disp = lv_disp_get_default();
                   if (!disp) throw SimError("no LVGL display");
                   lv_point_t p;
                   p.x = (lv_coord_t)x;
                   p.y = (lv_coord_t)y;
                   lv_obj_t *found = nullptr;
                   // Same search order as LVGL's indev press handling.
                   if (lv_disp_get_layer_sys(disp)) {
                       found = lv_indev_search_obj(lv_disp_get_layer_sys(disp), &p);
                   }
                   if (!found && lv_disp_get_layer_top(disp)) {
                       found = lv_indev_search_obj(lv_disp_get_layer_top(disp), &p);
                   }
                   if (!found) {
                       found = lv_indev_search_obj(lv_disp_get_scr_act(disp), &p);
                   }
                   if (!found) {
                       printf("probe: %d,%d none (no clickable object)\n", x, y);
                       return;
                   }
                   lv_area_t c;
                   lv_obj_get_coords(found, &c);
                   int w = c.x2 - c.x1 + 1;
                   int h = c.y2 - c.y1 + 1;
                   std::string label = firstLabelText(found);
                   printf("probe: %d,%d class=%s obj=%p x=%d y=%d w=%d h=%d cx=%d cy=%d "
                          "clickable=1 disabled=%d",
                          x, y, className(found), (void *)found, (int)c.x1, (int)c.y1, w,
                          h, (int)c.x1 + w / 2, (int)c.y1 + h / 2,
                          lv_obj_has_state(found, LV_STATE_DISABLED) ? 1 : 0);
                   if (!label.empty()) {
                       printf(" label=\"%s\"", escapeText(label.c_str()).c_str());
                   }
                   printf("\n");
               });

    addCommand("tree", 0, 1, "[MAXDEPTH]",
               "Dump the active screen object tree (coords, kids, flags); optional depth",
               [](const std::vector<std::string> &a) {
                   int maxDepth = a.empty() ? -1 : (int)argInt(a, 0, 0, 64, "depth");
                   lv_disp_t *disp = lv_disp_get_default();
                   if (!disp) throw SimError("no LVGL display");
                   dumpTree(lv_disp_get_scr_act(disp), 0, maxDepth);
                   lv_obj_t *top = lv_disp_get_layer_top(disp);
                   if (top && lv_obj_get_child_cnt(top) > 0) {
                       printf("tree: [layer_top] (%u children)\n",
                              (unsigned)lv_obj_get_child_cnt(top));
                       uint32_t n = lv_obj_get_child_cnt(top);
                       for (uint32_t i = 0; i < n; ++i) {
                           dumpTree(lv_obj_get_child(top, (int32_t)i), 1, maxDepth);
                       }
                   }
                   lv_obj_t *sys = lv_disp_get_layer_sys(disp);
                   if (sys && lv_obj_get_child_cnt(sys) > 0) {
                       printf("tree: [layer_sys] (%u children)\n",
                              (unsigned)lv_obj_get_child_cnt(sys));
                       uint32_t n = lv_obj_get_child_cnt(sys);
                       for (uint32_t i = 0; i < n; ++i) {
                           dumpTree(lv_obj_get_child(sys, (int32_t)i), 1, maxDepth);
                       }
                   }
               });

    addCommand("labels", 0, 0, "",
               "List visible labels with their on-screen boxes and text",
               [](const std::vector<std::string> &) {
                   std::vector<lv_obj_t *> paint = buildPaintOrder();
                   collectLabels(paint, paint);
               });

    addCommand("clicks", 0, 0, "",
               "List visible clickable objects with boxes and centres",
               [](const std::vector<std::string> &) { printClicks(); });

    addCommand("grid", 1, 1, "on|off",
               "Enable/disable the 20 px coordinate overlay (applied at shot time)",
               [](const std::vector<std::string> &a) {
                   g_grid = parseOnOff(a[0], "grid");
               });

    addCommand("time", 0, 0, "", "Print the current virtual time in ms",
               [](const std::vector<std::string> &) {
                   printf("time: %lld ms\n", (long long)(sim_now_us / 1000));
               });

    addCommand("scroll", 0, 0, "",
               "Print the active page's vertical scroll offset (y) and max",
               [](const std::vector<std::string> &) {
                   int y = 0, maxY = 0;
                   if (!activePageScroll(&y, &maxY)) {
                       printf("scroll: no tabview\n");
                       return;
                   }
                   printf("scroll: page=%s y=%d max=%d\n", g_lcdUi->screenName(), y,
                          maxY);
               });

    addCommand("help", 0, 0, "", "Show this command list",
               [](const std::vector<std::string> &) { printHelp(stdout); });
}

// ---------------------------------------------------------------------------
// Script runner / main
// ---------------------------------------------------------------------------

static void runScriptFile(const std::string &path, int &totalCmds) {
    std::ifstream in(path);
    if (!in) {
        fprintf(stderr, "lcdsim: cannot open script '%s'\n", path.c_str());
        g_failures++;
        return;
    }

    std::string line;
    int lineNo = 0;
    while (std::getline(in, line)) {
        lineNo++;
        if (!line.empty() && line.back() == '\r') line.pop_back();
        size_t hash = line.find('#');
        if (hash != std::string::npos) line.erase(hash);
        line = trim(line);
        if (line.empty()) continue;

        std::vector<std::string> tokens = tokenize(line);
        if (tokens.empty()) continue;
        totalCmds++;

        const std::string &name = tokens[0];
        std::vector<std::string> args(tokens.begin() + 1, tokens.end());

        const Command *cmd = nullptr;
        for (const auto &c : commandTable()) {
            if (c.name == name) {
                cmd = &c;
                break;
            }
        }
        if (!cmd) {
            fprintf(stderr, "%s:%d: unknown command '%s'\n", path.c_str(), lineNo,
                    name.c_str());
            g_failures++;
            continue;
        }
        int nargs = (int)args.size();
        if (nargs < cmd->minArgs || nargs > cmd->maxArgs) {
            fprintf(stderr, "%s:%d: %s: wrong number of arguments (%d); usage: %s %s\n",
                    path.c_str(), lineNo, name.c_str(), nargs, name.c_str(),
                    cmd->usage.c_str());
            g_failures++;
            continue;
        }
        try {
            cmd->run(args);
        } catch (const SimError &e) {
            fprintf(stderr, "%s:%d: %s: %s\n", path.c_str(), lineNo, name.c_str(),
                    e.what());
            g_failures++;
        } catch (const std::exception &e) {
            fprintf(stderr, "%s:%d: %s: internal error: %s\n", path.c_str(), lineNo,
                    name.c_str(), e.what());
            g_failures++;
        }
    }
}

int main(int argc, char **argv) {
    setvbuf(stdout, nullptr, _IOLBF, 0);
    registerCommands();

    if (argc >= 2 && (strcmp(argv[1], "--help") == 0 || strcmp(argv[1], "-h") == 0)) {
        printUsage(stdout);
        printHelp(stdout);
        return 0;
    }
    if (argc < 2) {
        printUsage(stderr);
        return 2;
    }

    const char *outEnv = getenv("LCDSIM_OUT_DIR");
    if (outEnv && *outEnv) {
        g_outDir = outEnv;
    } else {
        g_outDir = exeDir() + "/out";
    }

    const char *goldEnv = getenv("LCDSIM_GOLDENS_FILE");
    g_goldensPath = (goldEnv && *goldEnv)
                        ? std::string(goldEnv)
                        : parentDir(exeDir()) + "/goldens/screens.txt";
    const char *updEnv = getenv("LCDSIM_UPDATE_GOLDENS");
    g_updateGoldens = (updEnv && strcmp(updEnv, "1") == 0);

    g_lcdUi = new FpvLcdUI();
    if (!g_lcdUi || !g_lcdUi->begin()) {
        fprintf(stderr, "lcdsim: FpvLcdUI::begin() failed\n");
        return 1;
    }
    g_lcdUi->setPilotSelectCallback(onPilotSelect);

    lv_disp_t *disp = lv_disp_get_default();
    if (disp) {
        g_screenW = lv_disp_get_hor_res(disp);
        g_screenH = lv_disp_get_ver_res(disp);
    }

    // Prime the UI with the initial feed values, then start the 100 ms cadence.
    simFeed();
    ui_step();
    g_nextFeedUs = sim_now_us + 100000;

    int totalCmds = 0;
    for (int i = 1; i < argc; ++i) {
        if (strcmp(argv[i], "--help") == 0 || strcmp(argv[i], "-h") == 0) {
            printHelp(stdout);
            continue;
        }
        runScriptFile(argv[i], totalCmds);
    }

    printf("sim: %d check(s), %d failed\n", g_checks, g_failures);
    return g_failures ? 1 : 0;
}