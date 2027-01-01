// Compile the production board header and Config load/default/receiver methods
// on the PC. JSON and EEPROM are stand-ins; no serial ports or boards are used.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const root = path.resolve(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'lib/CONFIG/config.cpp'), 'utf8');
const header = fs.readFileSync(path.join(root, 'lib/CONFIG/config.h'), 'utf8')
    .replace(/^#include <(?:ArduinoJson|AsyncJson)\.h>\r?\n/gm, '')
    .replace('private:', 'public:');
function method(signature) {
    const start = source.indexOf(signature);
    if (start < 0) throw new Error(`Missing production method ${signature}`);
    const lineEnd = source.indexOf('\n', start);
    if (source.slice(start, lineEnd).trimEnd().endsWith('}')) return source.slice(start, lineEnd);
    const end = source.indexOf('\n}', start);
    return source.slice(start, end + 2);
}
const helpers = source.slice(0, source.indexOf('void Config::init(void)'))
    .replace(/^#include .*$/gm, '');

test.each([
    ['FPVGATE_C5MK_AIO', 2, 'FPVGateC5MKAIO', 4, 5],
    ['SEEED_XIAO_ESP32S3', 0, 'SeeedXIAOESP32S3', 4, 5],
    ['FPVGATE_AIO', 0, 'FPVGateAIO', 4, 5],
    ['FPVGATE_SOLO', 0, 'FPVGateSolo', 4, 5],
    ['ESP32S3', 0, 'ESP32S3', 43, 44],
    ['WAVESHARE_S3_ETH', 0, 'WaveshareS3ETH', 43, 44]
])('%s preserves the correct receiver defaults, saved settings and setter behavior', (board, defaultRadio, boardId, tx, rx) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fpvgate-config-'));
    const exe = path.join(dir, 'config-test.exe');
    const cpp = `
#include <cassert>
#include <cstdio>
#include <cstring>
#include <initializer_list>
#include <algorithm>
using std::min; using std::max;
#define ${board} 1
#define DEBUG(...) ((void)0)
class JsonObject {}; class JsonDocument {}; class AsyncResponseStream {};
using SemaphoreHandle_t = void*;
constexpr int pdTRUE = 1, portMAX_DELAY = 1000;
int stateDepth = 0;
int xSemaphoreTakeRecursive(SemaphoreHandle_t, int) { ++stateDepth; return pdTRUE; }
void xSemaphoreGiveRecursive(SemaphoreHandle_t) { assert(stateDepth > 0); --stateDepth; }
int xSemaphoreTake(SemaphoreHandle_t, int) { return pdTRUE; }
void xSemaphoreGive(SemaphoreHandle_t) {}
struct portMUX_TYPE {};
#define portMUX_INITIALIZER_UNLOCKED {}
#define portENTER_CRITICAL(lock) ((void)(lock))
#define portEXIT_CRITICAL(lock) ((void)(lock))
${header}
static size_t testStrlcpy(char* dst, const char* src, size_t n) {
    size_t len = strlen(src); if (n) { size_t k = std::min(len, n - 1); memcpy(dst, src, k); dst[k] = 0; } return len;
}
struct Eeprom {
    laptimer_config_t image{};
    void (*duringCommit)() = nullptr;
    void get(int, laptimer_config_t& out) { out = image; }
    void put(int, const laptimer_config_t& snapshot) { image = snapshot; }
    bool commit() {
        assert(stateDepth == 0);
        if (duringCommit) duringCommit();
        return true;
    }
} EEPROM;
// Bind extracted firmware code to the fixture without shadowing host libc.
#define strlcpy testStrlcpy
${helpers}
${method('void Config::initC5PilotIdentity()')}
${method('void Config::initV25Fields()')}
${method('void Config::initV26Fields()')}
${method('void Config::setDefaults(void)')}
${method('void Config::load(void)')}
${method('void Config::sanitize()')}
${method('uint8_t Config::getReceiverRadio()')}
${method('void Config::setReceiverRadio(uint8_t radio)')}
${method('uint16_t Config::getC5Frequency')}
${method('uint8_t Config::getC5EnterRssi')}
${method('uint8_t Config::getC5ExitRssi')}
${method('uint8_t Config::getC5Gain')}
${method('void Config::setC5PilotCount')}
${method('void Config::setC5Profile')}
${method('void Config::setC5PilotIdentity')}
${method('void Config::setC5Gain')}
${method('void Config::setEnterRssi')}
${method('void Config::setExitRssi')}
${method('void Config::readC5TimingProfiles')}
${method('void Config::applyTimingBatch')}
${method('void Config::applyTimingSlot')}
${method('bool Config::write(void)')}
#undef strlcpy
static laptimer_config_t backup;
bool Config::saveToSD(const laptimer_config_t& snapshot) { backup = snapshot; return true; }
bool Config::loadFromSD() { return false; }
Config* editing = nullptr;
int main() {
    configWriteMutex = &EEPROM;
    configStateMutex = &backup;
    assert(strcmp(FPVGATE_BOARD_ID, "${boardId}") == 0);
    static_assert(C5_UART_TX_PIN == ${tx} && C5_UART_RX_PIN == ${rx}, "C5 wiring must match the board's documentation");
#ifdef FPVGATE_C5MK_AIO
    static_assert(C5_UART_TX_PIN == 4 && C5_UART_RX_PIN == 5, "AIO C5 UART pins");
    static_assert(PIN_RGB_LED == 44 && NUM_LEDS == 3 && PIN_BUZZER == 43, "AIO outputs");
    static_assert(PIN_SD_CS == 2 && PIN_SD_SCK == 7 && PIN_SD_MOSI == 8 && PIN_SD_MISO == 9, "AIO SD pins");
    static_assert(HAS_SD_CARD_SUPPORT == 1 && FIXED_RECEIVER_RADIO == 2, "C5-only board");
    assert(strcmp(FPVGATE_BOARD_ID, "FPVGateC5MKAIO") == 0);
#endif
    Config c{}; c.setDefaults();
    assert(c.getReceiverRadio() == ${defaultRadio});
    const auto baseline = c.conf;
    memset(&EEPROM.image, 0xff, sizeof(EEPROM.image));
    c.load();
    assert(c.getReceiverRadio() == ${defaultRadio});
    for (unsigned input = 0; input < 256; ++input) {
        c.conf = baseline; c.modified = false;
        c.setReceiverRadio(input);
        const unsigned expected = ${defaultRadio} == 2 ? 2 : input <= 2 ? input : ${defaultRadio};
        assert(c.getReceiverRadio() == expected);
        assert(c.modified == (expected != ${defaultRadio}));
    }
    for (unsigned saved : {0u, 1u, 2u, 255u}) {
        EEPROM.image = baseline; EEPROM.image.receiverRadio = saved;
        EEPROM.image.frequency = 5695;
        strcpy(EEPROM.image.pilotName, "Preserve");
        c.load();
        assert(c.getReceiverRadio() == (${defaultRadio} == 2 ? 2 : saved <= 2 ? saved : 0));
        assert(c.conf.frequency == 5695 && strcmp(c.conf.pilotName, "Preserve") == 0);
    }
    c.setReceiverRadio(2);
    c.modified = false;
    const auto savedProfile = c.conf;
    Config::TimingSlot slots[8]{};
    slots[0] = {5658, 80, 65, "Pilot A", "", 0, true};
    slots[1] = {0, 77, 62, "Pilot B", "", 0, false};
    c.applyTimingBatch(slots, 3, 40, false);
    Config::TimingProfile active[8]{};
    c.readC5TimingProfiles(active);
    assert(active[0].frequency == 5658 && active[0].enter == 80 && active[0].exit == 65);
    assert(active[1].frequency == 0 && active[1].enter == 77 && active[1].exit == 62);
    assert(c.getC5Gain() == 40);
    assert(!c.modified);
    assert(memcmp(&savedProfile, &c.conf, sizeof(c.conf)) == 0);
    EEPROM.image = baseline;
    EEPROM.image.version = 24U | CONFIG_MAGIC;
    EEPROM.image.ethStaticEnabled = 0xff;
    EEPROM.image.practiceMode = 0xff;
    strcpy(EEPROM.image.pilotName, "V24Pilot");
    c.load();
    assert((c.conf.version & ~CONFIG_MAGIC_MASK) == 26U);
    assert(strcmp(c.conf.pilotName, "V24Pilot") == 0);
    assert(c.conf.ethStaticEnabled == 0 && c.conf.ethIp[0] == 192 && c.conf.ethIp[1] == 168 && c.conf.ethIp[2] == 8 && c.conf.ethIp[3] == 1);
    assert(c.conf.ethDhcpTimeoutSec == 45 && c.conf.practiceMode == 0 && c.conf.gateName[0] == 0);
    assert(c.conf.webhookNames[0][0] == 0);
    c.setC5Gain(42);
    editing = &c;
    EEPROM.duringCommit = [] { editing->setC5Gain(65); };
    assert(c.write());
    assert(EEPROM.image.c5Gain == 42 && backup.c5Gain == 42);
    assert(c.conf.c5Gain == 65 && c.modified);
    EEPROM.duringCommit = nullptr;
    assert(c.write());
    assert(EEPROM.image.c5Gain == 65 && backup.c5Gain == 65 && !c.modified);
    puts("receiver defaults, 256 setter inputs, saved-config enforcement and pin map passed");
}
`;
    try {
        const build = spawnSync(process.env.CXX || 'g++', ['-std=c++17', '-x', 'c++', '-o', exe, '-'], { input: cpp, encoding: 'utf8', timeout: 20000 });
        expect({ status: build.status, stderr: build.stderr }).toEqual({ status: 0, stderr: '' });
        const result = spawnSync(exe, [], { encoding: 'utf8', timeout: 5000 });
        expect({ status: result.status, stderr: result.stderr }).toEqual({ status: 0, stderr: '' });
    } finally {
        // Only this test's newly-created temp directory is cleaned up.
        fs.rmSync(dir, { recursive: true, force: true });
    }
}, 30000);
