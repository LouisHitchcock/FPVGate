let eventSource = null;
let eventSourceReconnectTimer = null;
let eventSourceReconnectAttempts = 0;
const MAX_RECONNECT_DELAY_MS = 30000;
const RECONNECT_DELAY_MS = 2000;
let connectionStatusUpdateInterval = null;

const bcf = document.getElementById("bandChannelFreq");
const systemSelect = document.getElementById("systemSelect");
const bandSelect = document.getElementById("bandSelect");
const channelSelect = document.getElementById("channelSelect");
const freqOutput = document.getElementById("freqOutput");

// Calibration tab band/channel selectors
const calibSystemSelect = document.getElementById("calibSystemSelect");
const calibBandSelect = document.getElementById("calibBandSelect");
const calibChannelSelect = document.getElementById("calibChannelSelect");
const calibFreqOutput = document.getElementById("calibFreqOutput");
const announcerSelect = document.getElementById("announcerSelect");
const announcerRateInput = document.getElementById("rate");
const enterRssiInput = document.getElementById("enter");
const exitRssiInput = document.getElementById("exit");
const enterRssiSpan = document.getElementById("enterSpan");
const exitRssiSpan = document.getElementById("exitSpan");
const pilotNameInput = document.getElementById("pname");
const raceNotesInput = document.getElementById("raceNotesInput");
const raceNotesIndicator = document.getElementById("raceNotesIndicator");
const ssidInput = document.getElementById("ssid");
const pwdInput = document.getElementById("pwd");
const minLapInput = document.getElementById("minLap");
const maxLapsInput = document.getElementById("maxLaps");
const maxHeatTimeInput = document.getElementById("maxHeatTime");

const freqLookup = [
  [5865, 5845, 5825, 5805, 5785, 5765, 5745, 5725], // A
  [5733, 5752, 5771, 5790, 5809, 5828, 5847, 5866], // B
  [5705, 5685, 5665, 5645, 5885, 5905, 5925, 5945], // E
  [5740, 5760, 5780, 5800, 5820, 5840, 5860, 5880], // F
  [5658, 5695, 5732, 5769, 5806, 5843, 5880, 5917], // R (RaceBand)
  [5362, 5399, 5436, 5473, 5510, 5547, 5584, 5621], // L (LowBand)
  [5660, 5695, 5735, 5770, 5805, 5878, 5914, 5839], // DJIv1-25
  [5735, 5770, 5805, 0, 0, 0, 0, 5839],             // DJIv1-25CE
  [5695, 5770, 5878, 0, 0, 0, 0, 5839],             // DJIv1_50
  [5669, 5705, 5768, 5804, 5839, 5876, 5912, 0],    // DJI03/04-20
  [5768, 5804, 5839, 0, 0, 0, 0, 0],                // DJI03/04-20CE
  [5677, 5794, 5902, 0, 0, 0, 0, 0],                // DJI03/04-40
  [5794, 0, 0, 0, 0, 0, 0, 0],                      // DJI03/04-40CE
  [5658, 5695, 5732, 5769, 5806, 5843, 5880, 5917], // DJI04-R
  [5658, 5695, 5732, 5769, 5806, 5843, 5880, 5917], // HDZero-R
  [5707, 0, 0, 0, 0, 0, 0, 0],                      // HDZero-E
  [5740, 5760, 0, 5800, 0, 0, 0, 0],                // HDZero-F
  [5732, 5769, 5806, 5843, 0, 0, 0, 0],             // HDZero-CE
  [5658, 5659, 5732, 5769, 5806, 5843, 5880, 5917], // WalkSnail-R
  [5660, 5695, 5735, 5770, 5805, 5878, 5914, 5839], // WalkSnail-25
  [5735, 5770, 5805, 0, 0, 0, 0, 5839],             // WalkSnail-25CE
  [5695, 5770, 5878, 0, 0, 0, 0, 5839],             // WalkSnail-50
];

// Band definitions with display names and system
const bandDefinitions = [
  { index: 0, value: "A", label: "A (Boscam A / TBS / IRC)", system: "analog" },
  { index: 1, value: "B", label: "B (Boscam B)", system: "analog" },
  { index: 2, value: "E", label: "E (Boscam E / DJI)", system: "analog" },
  { index: 3, value: "F", label: "F (IRC / Immersion)", system: "analog" },
  { index: 4, value: "R", label: "R (Raceband)", system: "analog" },
  { index: 5, value: "L", label: "L (Lowband)", system: "analog" },
  { index: 6, value: "DJIv1-25", label: "DJI FPV v1 (25mW)", system: "dji" },
  { index: 7, value: "DJIv1-25CE", label: "DJI FPV v1 (25mW CE)", system: "dji" },
  { index: 8, value: "DJIv1_50", label: "DJI FPV v1 (50mW+)", system: "dji" },
  { index: 9, value: "DJI03/04-20", label: "DJI O3/Air Unit (20MHz)", system: "dji" },
  { index: 10, value: "DJI03/04-20CE", label: "DJI O3/Air Unit (20MHz CE)", system: "dji" },
  { index: 11, value: "DJI03/04-40", label: "DJI O3/Air Unit (40MHz)", system: "dji" },
  { index: 12, value: "DJI03/04-40CE", label: "DJI O3/Air Unit (40MHz CE)", system: "dji" },
  { index: 13, value: "DJI04-R", label: "DJI O3 (Raceband)", system: "dji" },
  { index: 14, value: "HDZero-R", label: "HDZero (Raceband)", system: "hdzero" },
  { index: 15, value: "HDZero-E", label: "HDZero (E-band)", system: "hdzero" },
  { index: 16, value: "HDZero-F", label: "HDZero (F-band)", system: "hdzero" },
  { index: 17, value: "HDZero-CE", label: "HDZero (CE)", system: "hdzero" },
  { index: 18, value: "WalkSnail-R", label: "Walksnail (Raceband)", system: "walksnail" },
  { index: 19, value: "WalkSnail-25", label: "Walksnail (25mW)", system: "walksnail" },
  { index: 20, value: "WalkSnail-25CE", label: "Walksnail (25mW CE)", system: "walksnail" },
  { index: 21, value: "WalkSnail-50", label: "Walksnail (50mW+)", system: "walksnail" },
];

// System selection state
let currentSystem = "analog";

const config = document.getElementById("config");
const race = document.getElementById("race");
const calib = document.getElementById("calib");
const ota = document.getElementById("ota");

var enterRssi = 120,
  exitRssi = 100;
var frequency = 0;
var announcerRate = 1.0;
// Pre-race countdown mode: 0 = "Less than 5" (classic random TTS+beep),
// 1 = "10 Second Countdown" (visible 10..1..GO overlay)
var raceCountdownMode = 0;


var lapNo = -1;
var lapTimes = [];
var maxLaps = 0;
// Maximum heat time in 30-second blocks (0 = unlimited, 1 = 30s, 2 = 1 min, ...
// 60 = 30 min). When >0, the race auto-stops via a setTimeout scheduled in
// startRace().
var maxHeatTime30s = 0;
var finishGraceS = 30;     // seconds to finish the current lap after the heat time
var heatGraceActive = false;
var heatTimeoutId = null;
// The heat limit and finish grace the current race started with (0 = none),
// saved with the race so the Marshal can mark where overtime began.
var raceHeatMs = 0, raceGraceMs = 0;
var currentRaceSessionTimestamp = null;
var pendingRaceSavePromise = null;
var openRaceNotesOnRaceEnd = localStorage.getItem("openRaceNotesOnRaceEnd") === "1";

// Track data for current race
var currentTrackId = 0;
var currentTrackName = "";
var currentTotalDistance = 0;
var currentDistanceRemaining = 0;
var distancePollingInterval = null;

// Per-lap distance tracking
var currentLapDistance = 0.0; // Distance travelled in current lap (meters)
var currentLapStartTime = 0; // When current lap started (ms)
var lastCompletedLapTime = 0; // Duration of previous lap (ms)
var trackLapLength = 0.0; // Length of one lap (meters)

// Race sync state
var timerNumber = 0; // LEGACY: Timer number (no longer used for hostname)
var raceSyncMode = 0; // 0=personal, 1=master, 2=slave, 3=C5 multi
var syncedTimers = []; // Array of synced timer hostnames (for master mode)
var masterHostname = ""; // Master hostname for slave mode
var configLoaded = false; // Flag to prevent saving before initial config load
var _refreshingFromDevice = false; // Flag to suppress auto-save during device-initiated refresh

// Unified sync devices list (new UI)
// Each device: { address: string, role: 'disabled'|'master'|'slave', isThisDevice: boolean }
var syncDevices = [];
var thisDeviceAddress = ""; // This device's IP address

// Remote pilots state (for master mode - tracks laps from slave devices)
var remotePilots = {}; // { slaveHostname: { pilotName, pilotPhonetic, pilotColor, lapTimes: [], lapNo: -1 } }
var remotePilotsCollapsed = false;

var timerInterval;
var lapTimerStartMs = 0; // Start time for current lap timer
var currentLapStartMs = 0; // Start time for current lap (resets each lap)
const timer = document.getElementById("timer");
const lapCounter = document.getElementById("lapCounter");
const startRaceButton = document.getElementById("startRaceButton");
const stopRaceButton = document.getElementById("stopRaceButton");
const addLapButton = document.getElementById("addLapButton");

const batteryVoltageDisplay = document.getElementById("bvolt");

const rssiBuffer = [];
var rssiValue = 0;
var rssiSending = false;
var rssiChart;
var crossing = false;
var rssiSeries = new TimeSeries();
var rssiCrossingSeries = new TimeSeries();
var maxRssiValue = enterRssi + 10;
var minRssiValue = exitRssi - 10;

// Debug mode state
var debugMode = localStorage.getItem('debugMode') === '1';
var debugRssiChart = null;
var debugRssiSeries = new TimeSeries();
var debugCrossingSeries = new TimeSeries();

// RSSI calibration threshold sync model:
//  - Device is the single source of truth for enterRssi / exitRssi.
//  - Dragging the calibration sliders is a UI preview only: updateEnterRssi /
//    updateExitRssi mutate the in-memory `enterRssi` / `exitRssi` vars and
//    the span next to the slider. Nothing touches the device.
//  - Clicking "Save Thresholds" calls saveConfig(), which POSTs /config.
//  - The backend persists the new values, then broadcasts configUpdated.
//  - Every client (including the sender) listens for configUpdated and calls
//    refreshConfigFromDevice(), which fetches /config and writes the
//    authoritative values back into the UI via applyThresholdsToUI().
//  - On page load, onload also calls applyThresholdsToUI() immediately after
//    fetching /config, before any other config work, so the sliders always
//    show the saved device value even if later steps in onload throw.
function applyThresholdsToUI(cfg) {
  if (!cfg) return;
  if (typeof cfg.enterRssi === "number") {
    enterRssi = cfg.enterRssi;
    if (enterRssiInput) enterRssiInput.value = enterRssi;
    if (enterRssiSpan) enterRssiSpan.textContent = enterRssi;
  }
  if (typeof cfg.exitRssi === "number") {
    exitRssi = cfg.exitRssi;
    if (exitRssiInput) exitRssiInput.value = exitRssi;
    if (exitRssiSpan) exitRssiSpan.textContent = exitRssi;
  }
}

// Same "device is the source of truth" pattern for system/band/channel.
// Called immediately after /config fetches (onload + refreshConfigFromDevice)
// so the selectors always match the persisted device state, even if some
// later step in onload throws.
function applyBandChannelToUI(cfg) {
  if (!cfg) return;
  // Always set the authoritative frequency first so any display code below
  // that reads `frequency` sees the right value.
  if (typeof cfg.freq === "number") {
    frequency = cfg.freq;
  }
  const hasIdx = typeof cfg.bandIndex === "number" && typeof cfg.channelIndex === "number";
  if (hasIdx) {
    const bandDef = bandDefinitions[cfg.bandIndex];
    if (!bandDef) return;
    currentSystem = bandDef.system;
    if (systemSelect) systemSelect.value = currentSystem;
    if (calibSystemSelect) calibSystemSelect.value = currentSystem;
    // Repopulate both band <select>s for the correct system, then pick the
    // right option by matching the band's global index.
    populateBandsBySystem(currentSystem, bandSelect);
    populateBandsBySystem(currentSystem, calibBandSelect);
    const filtered = bandDefinitions.filter(b => b.system === currentSystem);
    const localBandIdx = filtered.findIndex(b => b.index === cfg.bandIndex);
    if (localBandIdx >= 0) {
      if (bandSelect) bandSelect.selectedIndex = localBandIdx;
      if (calibBandSelect) calibBandSelect.selectedIndex = localBandIdx;
    }
    updateChannelAvailability(bandSelect);
    updateChannelAvailability(calibBandSelect);
    if (channelSelect) channelSelect.selectedIndex = cfg.channelIndex;
    if (calibChannelSelect) calibChannelSelect.selectedIndex = cfg.channelIndex;
  } else if (typeof cfg.freq === "number") {
    // Fallback: find band/channel purely from frequency.
    setBandChannelIndex(cfg.freq);
  }
  // Refresh the "R1 5658MHz"-style readouts in both tabs.
  try { populateFreqOutput(); } catch (e) { /* ignore */ }
  try { populateCalibFreqOutput(); } catch (e) { /* ignore */ }
}

// Clean up any corrupt saved debug RSSI overlay position from earlier builds
// (NaN -> null from parseInt("") caused off-screen positioning)
(function sanitizeDebugRssiPos() {
  try {
    var raw = localStorage.getItem('debugRssiPos');
    if (!raw) return;
    var pos = JSON.parse(raw);
    if (!pos || typeof pos !== 'object' ||
        !Number.isFinite(pos.top) || !Number.isFinite(pos.left)) {
      localStorage.removeItem('debugRssiPos');
      console.log('[DebugOverlay] Cleared corrupt debugRssiPos from localStorage');
    }
  } catch (e) {
    localStorage.removeItem('debugRssiPos');
  }
})();

// Fetch and display version
async function fetchVersion() {
  try {
    const response = await fetch('/version');
    if (response.ok) {
      const version = await response.text();
      const footerVersion = document.getElementById('footerVersion');
      if (footerVersion) {
        footerVersion.textContent = `FPVGate v${version}`;
      }
    }
  } catch (err) {
    console.error('Failed to fetch version:', err);
  }
}

// Load initial sync state on page load (determines badge and race view)
async function loadInitialSyncState() {
  try {
    const response = await fetch('/config');
    if (response.ok) {
      const config = await response.json();
      
      // Set sync mode from config
      loadFormFromGate(() => {
        if (config.raceSyncMode !== undefined) {
          raceSyncMode = config.raceSyncMode;
        }
        if (config.syncedTimers && Array.isArray(config.syncedTimers)) {
          syncedTimers = config.syncedTimers.slice();
        }
        if (config.masterHostname !== undefined) {
          masterHostname = config.masterHostname;
        }
      });
      
      // Initialize sync devices and update UI
      initSyncDevicesFromConfig();
      updateSlaveModelUI();
      
      console.log('[Init] Loaded sync state - mode:', raceSyncMode);
    }
  } catch (err) {
    console.error('[Init] Failed to load initial sync state:', err);
  }
}

// Add localized validation message for IP pattern
// The preload skeleton is inlined in index.html so it can paint before
// style.css and the head scripts arrive. It is removed once the real shell is
// ready. A skeleton that never clears is worse than no skeleton at all, so this
// is deliberately hard to get stuck: it runs on DOMContentLoaded, again on
// window load, and behind a timeout, and any one of them is enough.
function onAppReady(callback) {
  if (window.whenFPVGateReady) window.whenFPVGateReady(callback);
  else if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", callback, { once: true });
  else callback();
}
let skeletonCleared = false;

// The theme lives on the device and arrives with /config, so the page used to
// paint in the default theme and then repaint once the fetch landed. Caching it
// here lets the inline script in index.html apply it before first paint. The
// device stays the source of truth; this is only a hint for the next load.
function cacheThemeForPreload(theme) {
  try {
    if (!theme) return;
    localStorage.setItem("theme", theme);
    if (theme === "custom") {
      // Read the resolved custom-* variables rather than the settings inputs.
      // --custom-primary-dark is derived at apply time and --custom-border is
      // not an input at all, so reading the inputs would miss both.
      const cs = getComputedStyle(document.documentElement);
      const custom = {};
      ["--custom-background", "--custom-primary", "--custom-primary-dark",
       "--custom-secondary", "--custom-menu", "--custom-text",
       "--custom-border"].forEach((name) => {
        const value = cs.getPropertyValue(name).trim();
        if (value) custom[name] = value;
      });
      localStorage.setItem("themeCustomColors", JSON.stringify(custom));
    } else {
      localStorage.removeItem("themeCustomColors");
    }
    // Cache the resolved surface colours so the preload skeleton can match the
    // theme instead of using its hardcoded neutrals.
    const cs = getComputedStyle(document.documentElement);
    const surfaces = {
      bg: cs.getPropertyValue("--background-color").trim(),
      panel: cs.getPropertyValue("--tabcontent-bg").trim(),
      border: cs.getPropertyValue("--border-color").trim(),
    };
    if (surfaces.bg) localStorage.setItem("themeSurfaces", JSON.stringify(surfaces));
  } catch (e) {
    // localStorage can throw in private browsing. A flash is not worth an error.
  }
}

function hideAppSkeleton() {
  if (skeletonCleared) return;
  const el = document.getElementById("appSkeleton");
  if (!el) return;
  skeletonCleared = true;
  el.classList.add("is-hidden");
  // Remove rather than leave it hidden, so its fixed overlay cannot intercept
  // clicks if the fade is interrupted.
  setTimeout(() => el.remove(), 300);
}

onAppReady( hideAppSkeleton);
window.addEventListener("load", hideAppSkeleton);
// Backstop: if an init step throws before either listener fires, the user still
// gets a usable page rather than staring at a shimmer.
setTimeout(hideAppSkeleton, 8000);

onAppReady( () => {
  // Fetch version on page load
  fetchVersion();
  
  // Fetch this device's address for sync UI
  fetchThisDeviceAddress();
  
  // Load initial sync state (for badge and race view)
  loadInitialSyncState();
  
  const webhookIP = document.getElementById("webhookIP");
  if (webhookIP) {
    const updateValidity = () => {
      if (webhookIP.validity.patternMismatch) {
        webhookIP.setCustomValidity(i18n.t("messages.invalid_ip"));
      } else {
        webhookIP.setCustomValidity("");
      }
    };
    webhookIP.addEventListener("input", updateValidity);
    webhookIP.addEventListener("invalid", updateValidity);
  }
});

// Release the SSE socket + stop RSSI streaming before the page is torn down.
// Without this the ESP32 AsyncTCP keeps the old TCP PCB around until its own
// timeout, which can starve the new page of connection slots on reload and
// leave us waiting ~8 minutes for things like /version, /timer/ping, etc.
// Uses `keepalive: true` so the stop request survives the unload.
function _releaseWifiResourcesOnUnload() {
  try {
    if (eventSource) {
      try { eventSource.close(); } catch (e) { /* ignore */ }
      eventSource = null;
    }
  } catch (e) { /* ignore */ }
  if (eventSourceReconnectTimer) {
    clearTimeout(eventSourceReconnectTimer);
    eventSourceReconnectTimer = null;
  }
  if (connectionStatusUpdateInterval) {
    clearInterval(connectionStatusUpdateInterval);
    connectionStatusUpdateInterval = null;
  }
  // Best-effort request to stop the RSSI stream if we had it running so the
  // device isn't still transmitting into a dead TCP connection.
  if (rssiSending) {
    try {
      fetch("/timer/rssiStop", {
        method: "POST",
        headers: { Accept: "application/json", "Content-Type": "application/json" },
        keepalive: true,
      }).catch(function() {});
    } catch (e) { /* ignore */ }
  }
}
window.addEventListener("beforeunload", _releaseWifiResourcesOnUnload);
window.addEventListener("pagehide", _releaseWifiResourcesOnUnload);

var audioEnabled = false;
var speakObjsQueue = [];
var lapFormat = "laptime"; // 'laptime', 'timeonly' (legacy 'full' maps to lapPrefix=1 + laptime)
var lapPrefix = 1; // 0=none, 1=pilot, 2=channel ("R1"), 3=number ("Pilot 1")
var selectedVoice = "default";
const legacyVoiceAliases = {
  piper: "default",
  german: "de",
  spanish: "es",
  french: "fr",
  voice_de: "de",
  voice_es: "es",
  voice_fr: "fr",
};

function normalizeVoiceSelectionValue(value) {
  const normalized = legacyVoiceAliases[value] || value || "default";
  const voiceSelect = document.getElementById("voiceSelect");
  if (!voiceSelect) return normalized;
  const optionValues = Array.from(voiceSelect.options).map((option) => option.value);
  return optionValues.includes(normalized) ? normalized : "default";
}

// Initialize hybrid audio announcer
const audioAnnouncer = new AudioAnnouncer();

// Transport initialization
async function initializeTransport() {
  setupWiFiEvents();
  updateConnectionStatus("WiFi", true);
}

function pauseLiveForVoiceDownload() {
  window.voicePackTransferPaused = true;
  if (eventSource) { eventSource.close(); eventSource = null; }
  if (eventSourceReconnectTimer) { clearTimeout(eventSourceReconnectTimer); eventSourceReconnectTimer = null; }
  if (connectionStatusUpdateInterval) { clearInterval(connectionStatusUpdateInterval); connectionStatusUpdateInterval = null; }
  let resumed = false;
  return () => {
    if (resumed) return;
    resumed = true;
    window.voicePackTransferPaused = false;
    setupWiFiEvents();
  };
}

function setupWiFiEvents() {
  if (window.voicePackTransferPaused) return;
  // Clear any pending reconnect timer
  if (eventSourceReconnectTimer) {
    clearTimeout(eventSourceReconnectTimer);
    eventSourceReconnectTimer = null;
  }

  if (eventSource) {
    eventSource.close();
  }

  if (window.EventSource) {
    console.log("[SSE] Creating EventSource connection to /events...");
    console.log("[SSE] Page origin:", window.location.origin, "host:", window.location.host);
    
    eventSource = new EventSource("/events");
    
    // Track last event time for debugging
    window.lastSSEEvent = Date.now();

    eventSource.addEventListener(
      "open",
      function (e) {
        console.log("[SSE] Connection OPEN - readyState:", eventSource.readyState);
        eventSourceReconnectAttempts = 0; // Reset counter on successful connect
        if (c5ReceiverSelected()) c5RaceResync();
        else catchUpSoloRace();
        updateConnectionStatus("WiFi", true);
        window.lastSSEEvent = Date.now();

        // Update connection info every 5 seconds
        if (connectionStatusUpdateInterval) {
          clearInterval(connectionStatusUpdateInterval);
        }
        connectionStatusUpdateInterval = setInterval(() => {
          updateConnectionStatus("WiFi", true);
          // Log SSE health
          const timeSinceLastEvent = Math.round((Date.now() - window.lastSSEEvent) / 1000);
          console.log("[SSE] Health check - seconds since last event:", timeSinceLastEvent, "readyState:", eventSource?.readyState);
        }, 5000);
      },
      false
    );
    
    // Listen for keepalive pings from server
    eventSource.addEventListener(
      "keepalive",
      function (e) {
        window.lastSSEEvent = Date.now();
        // Don't log every keepalive, just track it
      },
      false
    );

    eventSource.addEventListener(
      "error",
      function (e) {
        console.log("[SSE] ERROR event - readyState:", e.target.readyState, "EventSource.OPEN:", EventSource.OPEN);
        if (e.target.readyState != EventSource.OPEN) {
          console.log("[SSE] Connection CLOSED/CONNECTING - attempting reconnect...");
          updateConnectionStatus("WiFi", false);

          if (e.target !== eventSource || eventSourceReconnectTimer) return;
          eventSource.close();
          const delay = Math.min(MAX_RECONNECT_DELAY_MS, RECONNECT_DELAY_MS * 2 ** eventSourceReconnectAttempts);
          eventSourceReconnectAttempts = Math.min(5, eventSourceReconnectAttempts + 1);
          eventSourceReconnectTimer = setTimeout(setupWiFiEvents, delay);
        }
      },
      false
    );

    eventSource.addEventListener(
      "rssi",
      function (e) {
        rssiBuffer.push(e.data);
        if (rssiBuffer.length > 10) {
          rssiBuffer.shift();
        }
        console.log("rssi", e.data, "buffer size", rssiBuffer.length);
      },
      false
    );

    // ESP32-C5 multi-pilot: live RSSI and laps (data/c5-multipilot.js).
    eventSource.addEventListener("c5Rssi", function (e) {
      const data = JSON.parse(e.data);
      // The C5 wire value is 10-bit (0..1023); keep the public/UI calibration
      // scale at 0..255 with quarter-step resolution.
      window.c5PilotRssi = (data.rssi || []).map(v => Number(v) / 4);
      if (typeof C5UI !== "undefined") C5UI.onRssi(data);
      // A multi-pilot race already running when this page opened.
      if (data.race && !c5Race.active && c5RacePilotsNow().length >= 1) {
        c5RaceReset(true);
        c5RaceResync();
      }
    }, false);

    eventSource.addEventListener("c5Lap", function (e) {
      const data = JSON.parse(e.data);
      if (typeof C5UI !== "undefined") C5UI.onLap(data);
      handleC5RaceLap(data);
      console.log(`[C5] Pilot ${Number(data.pilot) + 1} ${+data.lap === 0 ? "Gate 1" : "lap " + data.lap}: ${(data.lapTimeMs / 1000).toFixed(2)}s`);
    }, false);

    eventSource.addEventListener("c5RaceSync", function () {
      if (c5ReceiverSelected()) c5RaceResync();
    }, false);


    eventSource.addEventListener(
      "lap",
      function (e) {
        window.lastSSEEvent = Date.now();
        var lap = (parseFloat(e.data) / 1000).toFixed(2);
        console.log("[SSE] LAP EVENT RECEIVED - raw:", e.data, "formatted:", lap);
        if (takePlaybackEcho()) return;
        if (c5ReceiverSelected()) return;
        // Already in the laps just fetched from the gate.
        if (Date.now() - soloLapsFetchedAt < 3000 && lapTimes.length &&
            Math.round(lapTimes[lapTimes.length - 1] * 1000) === Number(e.data)) return;
        addLap(lap);
      },
      false
    );
    
    eventSource.addEventListener(
      "raceState",
      function (e) {
        console.log("[SSE] raceState event:", e.data);
        if (takePlaybackEcho()) return;
        handleRaceStateEvent(e.data);
      },
      false
    );

    // Sent just before each start, lap and stop of a replayed race. Those are
    // for the overlays and LEDs, not for this page's own race.
    eventSource.addEventListener("playback", function () { playbackEcho = true; }, false);
    
    eventSource.addEventListener(
      "slaveLap",
      function (e) {
        window.lastSSEEvent = Date.now();
        console.log("[SSE] slaveLap event:", e.data);
        try {
          const data = JSON.parse(e.data);
          handleSlaveLapEvent(data);
        } catch (err) {
          console.error("[SSE] Error parsing slaveLap event:", err);
        }
      },
      false
    );
    
    eventSource.addEventListener(
      "configUpdated",
      function (e) {
        window.lastSSEEvent = Date.now();
        console.log("[SSE] configUpdated event - refreshing config from device");
        refreshConfigFromDevice();
        if (typeof RaceEvent !== "undefined" && c5EventManaged && !raceRunning) RaceEvent.reload();
      },
      false
    );
  }
}

// A local stop is echoed by the gate's stopped event. Announce the transition
// once, without clearing speech queued after the first announcement.
var raceStopAnnouncementQueued = false;
function announceRaceStoppedOnce() {
  if (raceStopAnnouncementQueued) return;
  raceStopAnnouncementQueued = true;
  if (audioAnnouncer) audioAnnouncer.clearQueue();
  queueSpeak(`<p>${i18n.t("settings.tts.race_stopped")}</p>`);
}

// Handle race state changes from SSE (for slave mode sync)
function handleRaceStateEvent(state) {
  console.log("[Sync] Handling race state:", state);
  // Remote (LCD/ELRS) countdown overlay: mirror the device-side 10..1..GO!
  // countdown on the open page; GO! is held until the "started" event.
  const rc = window.__fpvRemoteCountdown || (window.__fpvRemoteCountdown = { interval: null, timeout: null, soonTimeout: null, active: false, visible: false });
  const clearRcTimers = () => {
    if (rc.interval) { clearInterval(rc.interval); rc.interval = null; }
    if (rc.timeout) { clearTimeout(rc.timeout); rc.timeout = null; }
  };
  const clearRcSoon = () => {
    if (rc.soonTimeout) { clearTimeout(rc.soonTimeout); rc.soonTimeout = null; }
  };
  const stopRemoteCountdownOverlay = (showGo) => {
    clearRcTimers();
    if (!rc.active && !rc.visible && !showGo) return;
    rc.active = false;
    const el = document.getElementById("raceCountdownOverlay");
    const num = document.getElementById("raceCountdownNumber");
    if (!el || !num) { rc.visible = false; return; }
    if (showGo && rc.visible) {
      num.textContent = "GO!";
      num.classList.add("go");
      rc.timeout = setTimeout(() => {
        el.style.display = "none";
        num.classList.remove("go");
        rc.visible = false;
        rc.timeout = null;
      }, 500);
    } else {
      el.style.display = "none";
      num.classList.remove("go");
      rc.visible = false;
    }
  };
  const startRemoteCountdownOverlay = () => {
    if (raceCountdownMode === 0) return;
    const el = document.getElementById("raceCountdownOverlay");
    const num = document.getElementById("raceCountdownNumber");
    if (!el || !num) return;
    clearRcTimers();
    el.style.display = "flex";
    num.classList.remove("go");
    let s = 10;
    num.textContent = String(s);
    rc.active = true;
    rc.visible = true;
    rc.interval = setInterval(() => {
      s--;
      if (s >= 1) {
        num.textContent = String(s);
        return;
      }
      clearInterval(rc.interval);
      rc.interval = null;
      // Hold at 1 until the "started" event shows GO!; hide if it never comes.
      rc.timeout = setTimeout(() => stopRemoteCountdownOverlay(false), 3000);
    }, 1000);
  };
  if (state === "starting") {
    raceStopAnnouncementQueued = false;
    // The LCD/ELRS starts the device-side countdown. Mirror its speech and
    // visible countdown here; do not call startRace() or send /timer/start.
    window.elrsRemoteStarting = true;
    clearRcSoon();
    startRemoteCountdownOverlay();
    queueSpeak(`<p>${i18n.t("settings.tts.arm_quad")}</p>`);
    if (raceCountdownMode === 0) {
      queueSpeak(`<p>${i18n.t("settings.tts.starting_soon")}</p>`);
    } else {
      rc.soonTimeout = setTimeout(() => {
        rc.soonTimeout = null;
        queueSpeak(`<p>${i18n.t("settings.tts.starting_soon")}</p>`);
      }, 5000);
    }
    return;
  }
  
  if (state === "started") {
    raceStopAnnouncementQueued = false;
    clearRcSoon();
    if (rc.active || rc.visible) stopRemoteCountdownOverlay(true);
    if (window.elrsRemoteStarting) {
      window.elrsRemoteStarting = false;
      beep(1, 1, "square");
      beep(500, 880, "square");
      if (navigator.vibrate) navigator.vibrate(500);
    }
    // An RX5808 race started from ELRS, the LCD, the API or another page: the
    // last race's laps must not count towards this one.
    const soloStart = !c5ReceiverSelected();
    if (soloStart && lapTimes.length) {
      if (!currentRaceSessionTimestamp && raceSyncMode !== 2) saveCurrentRace();
      beginFreshLaps();
    }
    currentRaceSessionTimestamp = null;
    // Race started (from master or local)
    raceRunning = true;
    if (!c5Race.active || c5HasRaceLaps()) {
      c5RaceReset(c5MultiMode() ? c5RacePilotsNow().length >= 1 : c5RacePilotsNow().length >= 2);
      renderUnifiedRaceView();
    }
    if (audioAnnouncer?.beginRacePlayback) audioAnnouncer.beginRacePlayback();
    c5RaceLabel = typeof RaceEvent !== "undefined" ? RaceEvent.raceLabel(c5Race.racers) : {};
    lapTimerStartMs = Date.now();
    startRaceTimer();
    updateRaceButtons();
    clearRaceLeader();
    if (soloStart) {
      armHeatLimit();
      syncSoloRace();   // learns the race's key for saving
    }
    console.log("[Sync] Race started via SSE");
    if (c5ReceiverSelected()) c5RaceResync().then((d) => { if (d && d.timestamp) c5ObservedTimestamp = d.timestamp; });
  } else if (state === "stopped") {
    // Race stopped (e.g. from LCD): stop timer and reset displays like stopRace()
    clearRcSoon();
    stopRemoteCountdownOverlay(false);
    raceRunning = false;
    cancelHeatLimit();
    if (audioAnnouncer?.endRacePlayback) audioAnnouncer.endRacePlayback();
    stopRaceTimer();
    timer.innerHTML = i18n.t("race.timer_default");
    currentLapStartMs = 0;
    var currentLapTimerEl = document.getElementById("currentLapTimer");
    if (currentLapTimerEl) currentLapTimerEl.textContent = "00:00:00s";
    stopDistancePolling();
    updateRaceButtons();
    clearRaceLeader();
    console.log("[Sync] Race stopped via SSE");
    announceRaceStoppedOnce();
    if (c5ReceiverSelected()) {
      completeC5RaceInBrowser().catch((err) => { console.error("[C5] Save status:", err); alert(err.message); });
    } else if (!stopRequest) {
      // Stopped from ELRS, the LCD, the API or another page. That page saves
      // first if it can (it may hold notes); this one makes sure.
      setTimeout(() => { if (!raceRunning && !stopRequest) catchUpSoloRace(); }, 1500);
    }
  } else if (state === "cleared") {
    clearRcSoon();
    stopRemoteCountdownOverlay(false);
    // Laps cleared - reset UI. The gate can clear an RX5808 race's laps
    // without stopping it, so keep Stop and the clock while it still runs.
    if (c5ReceiverSelected() || !raceRunning) {
      raceRunning = false;
      if (audioAnnouncer?.endRacePlayback) audioAnnouncer.endRacePlayback();
      stopRaceTimer();
    }
    soloRace.key = 0;
    resetLapDisplay();
    updateRaceButtons();
    console.log("[Sync] Laps cleared via SSE");
  } else if (state === "cancelled") {
    // A countdown was cancelled on the LCD before GO. startRace() may be
    // counting down on this page; it must not go on to start the race.
    if (typeof raceCountdownCancel === "function") raceCountdownCancel();
    clearRcSoon();
    stopRemoteCountdownOverlay(false);
    window.elrsRemoteStarting = false;
    if (audioAnnouncer) audioAnnouncer.clearQueue();
    raceStopAnnouncementQueued = false;
    console.log("[Sync] Race countdown cancelled via SSE");
  } else if (state === "startFailed") {
    clearRcSoon();
    stopRemoteCountdownOverlay(false);
    window.elrsRemoteStarting = false;
    if (c5ReceiverSelected()) {
      c5RaceResync().then((d) => { if (d && d.error) alert(d.error); });
    }
  }
}

// Reset lap display without sending commands
function resetLapDisplay() {
  lapSession = {};
  lapNo = -1;
  lapTimes = [];
  updateLapCounter();
  if (raceNotesInput) {
    raceNotesInput.value = "";
  }
  updateRaceNotesIndicator();
  currentRaceSessionTimestamp = null;
  unsavedRaceTimestamp = 0;
  
  // Clear lap analysis
  const analysisContent = document.getElementById("analysisContent");
  if (analysisContent) {
    analysisContent.innerHTML = `<p class="no-data">${i18n.t("analysis.no_data")}</p>`;
  }
  
  // Clear race analysis
  const raceAnalysisContent = document.getElementById("raceAnalysisContent");
  if (raceAnalysisContent) {
    raceAnalysisContent.innerHTML = `<p class="no-data">${i18n.t("analysis.race_no_tab")}</p>`;
  }
  
  // Clear remote pilots data
  remotePilots = {};
  c5RaceReset(false);

  // Re-render unified view (will show empty state)
  renderUnifiedRaceView();
}

// ============================================
// Remote Pilots Functions (Master Mode)
// ============================================

// Handle slave lap event from SSE
function handleSlaveLapEvent(data) {
  const { lapTimeMs, pilotName, pilotPhonetic, pilotColor, slaveHostname } = data;
  
  console.log(`[Remote] Lap from ${slaveHostname}: ${pilotName} - ${lapTimeMs}ms`);
  
  // Initialize pilot if not exists
  if (!remotePilots[slaveHostname]) {
    remotePilots[slaveHostname] = {
      pilotName: pilotName,
      pilotPhonetic: pilotPhonetic || pilotName,
      pilotColor: pilotColor || 0x0080FF,
      lapTimes: [],
      lapNo: -1
    };
  }
  
  // Update pilot info (in case it changed)
  remotePilots[slaveHostname].pilotName = pilotName;
  remotePilots[slaveHostname].pilotPhonetic = pilotPhonetic || pilotName;
  remotePilots[slaveHostname].pilotColor = pilotColor;
  
  // Add lap
  const lapTime = (lapTimeMs / 1000).toFixed(2);
  remotePilots[slaveHostname].lapNo += 1;
  remotePilots[slaveHostname].lapTimes.push(parseFloat(lapTime));
  
  // Show remote pilots section if in master mode
  updateRemotePilotsVisibility();
  
  // Render the updated pilot list
  renderRemotePilotsList();
  
  // Update race analysis charts (in master mode)
  if (raceSyncMode === 1) {
    updateRaceAnalysisView();
  }
  
  // Update race leader color on gate LEDs
  const remotePilotHex = "#" + ("000000" + pilotColor.toString(16)).slice(-6);
  updateRaceLeader(remotePilotHex);

  // Announce via TTS
  announceRemotePilotLap(remotePilots[slaveHostname], lapTime);
}

// Announce remote pilot lap via TTS
function announceRemotePilotLap(pilot, lapTime) {
  if (!audioEnabled) return;
  
  const name = pilot.pilotPhonetic || pilot.pilotName;
  
  // Simple "Pilot, Time" format for multi-pilot sync
  const text = `<p>${name}, ${lapTime}</p>`;
  
  console.log(`[TTS] Remote pilot announcement: ${text}`);
  queueSpeak(text);
}

// Update visibility of remote pilots section based on sync mode
function updateRemotePilotsVisibility() {
  const section = document.getElementById("remotePilotsSection");
  if (!section) return;
  
  // Show in master mode when there are remote pilots
  const hasRemotePilots = Object.keys(remotePilots).length > 0;
  section.style.display = (raceSyncMode === 1 && hasRemotePilots) ? "block" : "none";
}

// Toggle remote pilots collapse
function toggleRemotePilots() {
  remotePilotsCollapsed = !remotePilotsCollapsed;
  const content = document.getElementById("remotePilotsContent");
  const icon = document.getElementById("remotePilotsIcon");
  
  if (content) {
    content.style.display = remotePilotsCollapsed ? "none" : "block";
  }
  if (icon) {
    icon.innerHTML = remotePilotsCollapsed ? "&#9654;" : "&#9660;";
  }
}

// Render the remote pilots list (LEGACY - now uses unified view)
function renderRemotePilotsList() {
  // Trigger unified view render instead
  renderUnifiedRaceView();
}

// ============================================
// Unified Multi-Pilot Race View
// ============================================

// Get local pilot info
function getLocalPilotInfo() {
  const callsignInput = document.getElementById("pcallsign");
  const colorInput = document.getElementById("pilotColor");
  const pilotName = callsignInput && callsignInput.value ? callsignInput.value : (pilotNameInput.value || "Local");
  let pilotColor = 0x0080FF; // Default blue
  if (colorInput && colorInput.value) {
    pilotColor = parseInt(colorInput.value.replace("#", ""), 16);
  }
  return { pilotName, pilotColor, lapTimes: lapTimes.slice(), lapNo: lapNo };
}

// ============================================
// ESP32-C5 multi-pilot races (one C5 timing several pilots)
// ============================================
//
// The C5 slots with Race on (Calibration tab, C5UI.getRacePilots()) are the
// pilots. Two or more racers make a multi-pilot race: the firmware times
// every racer (Gate 1 from the start, then pass to pass, minimum lap) and
// sends "c5Lap" { pilot, lap, lapTimeMs, racer }; GET /api/c5/race returns
// the race so far. One racer stays a single-pilot race through LapTimer and
// the normal "lap" event.

// racers: the C5UI.getRacePilots() list when the race started.
// laps[slot]: seconds, [0] = Gate 1. finished: slots past max laps.
let c5Race = { active: false, racers: [], laps: {}, finished: {} };
let c5RaceResyncing = false;
let c5RaceRequest = null;
let c5GateManaged = false;
let c5EventManaged = false;
let c5ObservedTimestamp = 0;
let c5CompletedTimestamp = 0;
let c5CompletionPromise = null;
let c5RaceLabel = {};
let c5StopReason = "";

function c5ReceiverSelected() {
  const sel = document.getElementById("receiverRadio");
  return !!sel && sel.value === "2" && typeof C5UI !== "undefined";
}

function c5MultiMode() {
  return c5ReceiverSelected() || raceSyncMode === 3;
}

// Race director Event tab (event.js), off unless "Event mode" is on.
function applyEventMode(on) {
  const link = document.getElementById("nav-link-event");
  if (link) link.parentElement.style.display = on ? "" : "none";
  const tab = document.getElementById("raceEvent");
  if (!on && tab && tab.style.display !== "none") document.getElementById("nav-link-race").click();
  if (typeof RaceEvent !== "undefined") RaceEvent.setEnabled(on);
}

var practiceMode = false;

function applyPracticeMode(enabled) {
  practiceMode = !!enabled;
  const box = typeof document !== "undefined" ? document.getElementById("practiceMode") : null;
  if (box) box.checked = practiceMode;
  const badge = typeof document !== "undefined" ? document.getElementById("practiceModeBadge") : null;
  if (badge) badge.style.display = practiceMode ? "flex" : "none";
}

function loadPracticeMode(raw) {
  if (raw === undefined) return;
  applyPracticeMode(Number(raw) === 1 || raw === true);
}

function loadEventMode(value) {
  const box = document.getElementById("eventMode");
  if (value === undefined || !box) return;
  if (box.checked !== !!+value) box.checked = !!+value;
  applyEventMode(box.checked);
}

function updateEthernetFieldVisibility() {
  const staticBox = document.getElementById("ethStaticEnabled");
  const timeoutEl = document.getElementById("ethDhcpTimeoutSec");
  if (staticBox && timeoutEl) timeoutEl.disabled = !!staticBox.checked;
}

function applyEthernetSectionVisibility(supported) {
  if (typeof window !== "undefined" && supported !== undefined) {
    window.fpvgateHasEthernet = !!supported;
  }
  if (typeof document === "undefined" || supported === undefined) return;
  const grp = document.querySelector('[data-cfg-group="ethernet"]');
  if (grp) grp.hidden = !supported;
}

function loadNetworkV25Fields(configData) {
  if (!configData || typeof document === "undefined") return;
  if (typeof window !== "undefined" && configData.board) {
    window.fpvgateBoard = String(configData.board);
  }
  if (configData.hasEthernet !== undefined) {
    applyEthernetSectionVisibility(!!+configData.hasEthernet);
  }
  const setVal = (id, val) => {
    const el = document.getElementById(id);
    if (el && val !== undefined && document.activeElement !== el) el.value = String(val);
  };
  setVal("gateName", configData.gateName ?? "");
  const ethBox = document.getElementById("ethStaticEnabled");
  if (ethBox && configData.ethStaticEnabled !== undefined) ethBox.checked = !!+configData.ethStaticEnabled;
  setVal("ethIp", configData.ethIp || "192.168.8.1");
  setVal("ethSubnet", configData.ethSubnet || "255.255.255.0");
  setVal("ethGateway", configData.ethGateway || "0.0.0.0");
  setVal("ethDns", configData.ethDns || "0.0.0.0");
  setVal("ethDhcpTimeoutSec", configData.ethDhcpTimeoutSec ?? 45);
  updateEthernetFieldVisibility();
}

function refreshEthernetLiveStatus() {
  if (typeof document === "undefined") return;
  const el = document.getElementById("ethLiveStatus");
  if (!el) return;
  fetch("/api/system/info")
    .then((r) => (r.ok ? r.json() : null))
    .then((info) => {
      if (!info) return;
      if (typeof window !== "undefined" && info.board) {
        window.fpvgateBoard = String(info.board);
      }
      const eth = info.ethernet;
      const supported = info.ethSupported !== undefined ? !!info.ethSupported : !!eth;
      applyEthernetSectionVisibility(supported);
      if (!eth) {
        el.textContent = "Wired Ethernet hardware not detected on this board (settings still saved for backups).";
        return;
      }
      if (!eth.link) {
        el.textContent = "Ethernet: Cable unplugged (Link down)";
        return;
      }
      const mode = eth.fixed ? "Static / Fallback" : "DHCP";
      const duplex = eth.fullDuplex ? "Full Duplex" : "Half Duplex";
      const speed = eth.mbps ? `${eth.mbps} Mbps ${duplex}` : "";
      const ip = eth.ip || "Waiting for DHCP...";
      el.textContent = `Ethernet: Connected — ${ip} (${mode})${speed ? " • " + speed : ""}`;
    })
    .catch(() => {});
}

function c5RacePilotsNow() {
  return c5ReceiverSelected() ? C5UI.getRacePilots() : [];
}

// A multi-pilot C5 race is running, or would be if one started now.
function c5MultiRaceView() {
  return c5Race.active || c5MultiMode();
}

function c5RaceRacers() {
  return c5Race.active ? c5Race.racers : c5RacePilotsNow();
}

function c5ColorInt(hex) {
  return parseInt(String(hex || "#0080ff").replace("#", ""), 16);
}

function c5RaceReset(active) {
  c5Race = { active: !!active, racers: active ? c5RacePilotsNow() : [], laps: {}, raw: {}, finished: {}, pilotStats: {}, practiceMode: !!(typeof practiceMode !== "undefined" && practiceMode), practiceUnsaved: false };
}

function c5HasRaceLaps() {
  return Object.values(c5Race.laps).some((l) => l && l.length > 0);
}

// Laps in the race table and history, whichever kind of race this is.
function hasRaceLaps() {
  return lapTimes.length > 0 || c5HasRaceLaps();
}

// The racer with most laps, then the shortest total time: the race's
// legacy single-pilot fields in history are theirs.
function c5RaceLeader() {
  let best = null;
  for (const r of c5Race.racers) {
    const laps = c5Race.laps[r.slot] || [];
    const total = laps.reduce((s, t) => s + t, 0);
    if (!best || laps.length > best.laps.length || (laps.length === best.laps.length && total < best.total)) {
      best = { racer: r, laps, total };
    }
  }
  return best;
}

// Rebuild the laps from the device (page opened mid-race, or a lap event
// arrived out of order).
function c5RaceResync() {
  if (c5RaceResyncing) return c5RaceRequest;
  c5RaceResyncing = true;
  const targetRace = c5Race;
  c5RaceRequest = fetch("/api/c5/race")
    .then((r) => r.json())
    .then((d) => {
      if (c5Race !== targetRace || !c5ReceiverSelected()) return d;
      c5GateManaged = d.gateManaged === true;
      c5EventManaged = d.eventManaged === true;
      const hasSession = !!(d.running || d.timestamp || d.racers);
      if (hasSession && !c5Race.active) c5RaceReset(true);
      else if (!hasSession && !c5HasRaceLaps()) c5RaceReset(false);
      if (d.timestamp && (d.pilots || []).some((p) => typeof p.name === "string")) {
        // The device may already have loaded the next heat into config. The
        // current race still belongs to its frozen roster, including on reload.
        c5Race.racers = d.pilots.filter((p) => (d.racers >> p.slot) & 1).map((p) => ({
          slot: p.slot, name: p.name, label: p.name || `Pilot ${p.slot + 1}`,
          spoken: p.phonetic || p.name || `Pilot ${p.slot + 1}`,
          color: `#${(p.color >>> 0).toString(16).padStart(6, "0")}`, freq: p.frequency,
          channel: typeof C5UI !== "undefined" ? C5UI.channelName(p.frequency) : String(p.frequency),
        }));
      }
      c5Race.practiceMode = !!d.practiceMode;
      c5Race.practiceUnsaved = !!d.practiceUnsaved;
      if (!c5Race.pilotStats) c5Race.pilotStats = {};
      for (const p of d.pilots || []) {
        if (!((d.racers >> p.slot) & 1)) continue;
        c5Race.laps[p.slot] = (p.laps || []).map((ms) => ms / 1000);
        // laps count; rawLaps/discarded (only sent once a lap is discarded)
        // are every pass, for showing the discarded ones in the table.
        if (!c5Race.raw) c5Race.raw = {};
        if (Array.isArray(p.rawLaps) && Array.isArray(p.discarded) && p.discarded.length) {
          c5Race.raw[p.slot] = { laps: p.rawLaps.map(Number), discarded: new Set(p.discarded.map(Number)) };
        } else delete c5Race.raw[p.slot];
        c5Race.pilotStats[p.slot] = {
          totalLaps: Number(p.totalLaps) || (p.laps ? p.laps.length : 0),
          bestLapMs: Number(p.bestLapMs) || 0,
          best3Ms: Number(p.best3Ms) || 0,
        };
      }
      if (c5GateManaged) {
        currentRaceSessionTimestamp = d.savedTimestamp || null;
        c5StopReason = d.stopReason || "";
        const capacityBanner = typeof document !== "undefined" ? document.getElementById("c5LapCapacityBanner") : null;
        if (capacityBanner) capacityBanner.style.display = c5StopReason === "lapCapacity" ? "" : "none";
        const wasRunning = raceRunning;
        raceRunning = !!d.running;
        if (d.running) c5ObservedTimestamp = d.timestamp;
        if (raceRunning && !wasRunning) {
          startRaceTimer();
          if (typeof audioAnnouncer !== 'undefined' && audioAnnouncer.beginRacePlayback) audioAnnouncer.beginRacePlayback();
        }
        if (!raceRunning && wasRunning && typeof audioAnnouncer !== 'undefined' && audioAnnouncer.endRacePlayback) audioAnnouncer.endRacePlayback();
        if (!raceRunning) stopRaceTimer();
        updateRaceButtons();
        if (d.busy || d.saveFailed) {
          startRaceButton.disabled = true;
          stopRaceButton.disabled = !d.saveFailed;
        }
        const saveBanner = typeof document !== "undefined" ? document.getElementById("c5SaveFailedBanner") : null;
        if (saveBanner) {
          saveBanner.style.display = d.saveFailed ? "" : "none";
          const msgEl = document.getElementById("c5SaveFailedMessage");
          if (msgEl && d.saveFailed) {
            msgEl.textContent = (d.error || "Race history could not be saved to SD.") + " Retry saving or discard to reset the timer.";
          }
        }
        const practiceBanner = typeof document !== "undefined" ? document.getElementById("c5PracticeSaveBanner") : null;
        if (practiceBanner) {
          practiceBanner.style.display = (d.practiceUnsaved && !d.running && !d.busy && !d.saveFailed) ? "" : "none";
        }
        if (!raceRunning) {
          timer.innerHTML = i18n.t("race.timer_default");
          currentLapStartMs = 0;
          stopDistancePolling();
        }
      }
      // The manual-lap buttons must render from the newly confirmed state.
      renderUnifiedRaceView();
      updateAnalysisSectionVisibility();
      return d;
    })
    .catch((e) => console.warn("[C5] race resync failed", e))
    .finally(() => { c5RaceResyncing = false; c5RaceRequest = null; });
  return c5RaceRequest;
}

async function retryC5RaceSave() {
  try {
    await fetch("/timer/stop", { method: "POST" });
    await completeC5RaceInBrowser();
  } catch (e) {
    alert(e.message || "Retry save failed");
  }
}

async function saveC5PracticeSession() {
  const btn = document.getElementById("c5SavePracticeButton");
  if (btn) btn.disabled = true;
  try {
    const r = await fetch("/api/c5/race/save", { method: "POST" });
    if (!r.ok) {
      const err = await r.json().catch(() => ({}));
      throw new Error(err.message || err.error || ("HTTP " + r.status));
    }
    for (let i = 0; i < 60; ++i) {
      const st = await c5RaceResync();
      if (st && !st.busy) {
        if (st.saveFailed) throw new Error(st.error || "Save failed");
        break;
      }
      await new Promise((res) => setTimeout(res, 150));
    }
  } catch (e) {
    alert(e.message || "Failed to save practice session");
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function discardC5Race() {
  if (!confirm("Discard unsaved laps from this race and reset the timer?")) return;
  try {
    const r = await fetch("/api/c5/race/discard", { method: "POST" });
    if (!r.ok) {
      const err = await r.json().catch(() => ({}));
      throw new Error(err.message || `HTTP ${r.status}`);
    }
    await c5RaceResync();
    if (typeof clearC5RaceViewState === "function") clearC5RaceViewState();
  } catch (e) {
    alert(e.message || "Discard failed");
  }
}

async function waitForC5RaceSave() {
  // A stop is queued to loop(); SD writes can outlive the HTTP response.
  for (let attempt = 0; attempt < 100; ++attempt) {
    const state = await c5RaceResync();
    if (!state) throw new Error("Cannot read C5 race status");
    if (!state.gateManaged) return null; // older firmware keeps browser saving
    if (!state.busy && !state.running) {
      if (state.saveFailed) throw new Error(state.error || "Gate could not save race; press Stop to retry before starting another race");
      return state.savedTimestamp || null;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("Gate is still finishing the race; refresh to check saved history");
}

function completeC5RaceInBrowser() {
  if (c5CompletionPromise) return c5CompletionPromise;
  c5CompletionPromise = (async () => {
    const timestamp = await waitForC5RaceSave();
    if (!timestamp || timestamp === c5CompletedTimestamp) return timestamp;
    const races = await loadRaceHistory();
    const saved = (races || []).find((r) => r.timestamp === timestamp);
    if (!saved) throw new Error("Race is saved on the gate, but history could not be loaded. Retry Stop to refresh it.");
    // Older firmware still uses browser Events. New firmware binds and saves
    // the heat itself; browser notes must not overwrite that frozen label.
    if (saved && timestamp === c5ObservedTimestamp) {
      const notes = raceNotesInput ? raceNotesInput.value.trim() : "";
      if (notes || c5RaceLabel.name || c5RaceLabel.tag) {
        const form = new URLSearchParams({ timestamp: String(timestamp),
          name: c5EventManaged ? saved.name || "" : c5RaceLabel.name || saved.name || "",
          tag: c5EventManaged ? saved.tag || "" : c5RaceLabel.tag || saved.tag || "", notes: notes || saved.notes || "" });
        const response = await fetch("/races/update", { method: "POST", body: form });
        const result = await response.json();
        if (!response.ok || result.status !== "OK") throw new Error("Could not update race notes");
        await loadRaceHistory();
      }
      if (typeof RaceEvent !== "undefined" && !c5EventManaged) RaceEvent.recordRace(saved);
    }
    if (c5EventManaged && typeof RaceEvent !== "undefined" && typeof RaceEvent.reload === "function") {
      await RaceEvent.reload();
      if (typeof refreshConfigFromDevice === "function") await refreshConfigFromDevice();
    }
    c5CompletedTimestamp = timestamp;
    if (timestamp === c5ObservedTimestamp && ["maxLaps", "heatTime", "lapCapacity"].includes(c5StopReason))
      queueSpeak(`<p>${i18n.t("settings.tts.race_complete")}</p>`);
    if (openRaceNotesOnRaceEnd && timestamp === c5ObservedTimestamp) openRaceNotesModal();
    return timestamp;
  })().finally(() => { c5CompletionPromise = null; });
  return c5CompletionPromise;
}

function handleC5RaceLap(d) {
  if (!d.racer) return;
  if (!c5Race.active) {
    // A race we didn't see start (another client, the LCD, a reload).
    if (!raceRunning || c5RacePilotsNow().length < (c5MultiMode() ? 1 : 2)) return;
    c5RaceReset(true);
    c5RaceResync();
    return;
  }
  const racer = c5Race.racers.find((r) => r.slot === +d.pilot);
  if (!racer) return;   // Race switched on after the start
  const laps = c5Race.laps[racer.slot] || (c5Race.laps[racer.slot] = []);
  // The lap as it counts: discarded laps drop out of the numbering and their
  // time folds into this one (older firmware sends only lap/lapTimeMs).
  const idx = d.countedLap != null ? +d.countedLap : +d.lap;
  const lapMs = d.countedMs != null ? +d.countedMs : +d.lapTimeMs;
  const lapSec = lapMs / 1000;
  const inPractice = !!(c5Race.practiceMode || (typeof practiceMode !== "undefined" && practiceMode));
  if (inPractice && idx >= 64) {
    // Ring-buffer wrap: keep Gate 1 at [0], roll latest 63 laps in [1..63].
    if (laps.length >= 64) {
      for (let k = 1; k < 63; ++k) laps[k] = laps[k + 1];
      laps[63] = lapSec;
    } else {
      laps.push(lapSec);
    }
  } else if (idx > laps.length) {   // missed an event
    c5RaceResync();
    return;
  } else {
    laps[idx] = lapSec;
  }
  if (!c5Race.pilotStats) c5Race.pilotStats = {};
  const st = c5Race.pilotStats[racer.slot] || (c5Race.pilotStats[racer.slot] = { totalLaps: 0, bestLapMs: 0, best3Ms: 0 });
  if (idx + 1 > st.totalLaps) st.totalLaps = idx + 1;
  if (idx > 0 && (!st.bestLapMs || lapMs < st.bestLapMs)) st.bestLapMs = lapMs;
  renderUnifiedRaceView();
  // With discards the table also shows every pass; fetch them again.
  if (c5Race.raw && c5Race.raw[racer.slot]) c5RaceResync();
  updateAnalysisSectionVisibility();
  updateRaceLeader(racer.color);
  announceC5RaceLap(racer, idx, lapSec);

  // Max laps: each racer finishes on their own; the race stops when all have.
  if (!inPractice && maxLaps > 0 && idx >= maxLaps && !c5Race.finished[racer.slot]) {
    c5Race.finished[racer.slot] = true;
    queueSpeak(`<p>${racer.spoken} finished</p>`);
    if (!c5GateManaged && c5Race.racers.every((r) => c5Race.finished[r.slot])) {
      setTimeout(function () {
        if (!stopRaceButton.disabled) {
          stopRace({ automatic: true });
        }
      }, 500);
    }
  }
}

// For the live table: which recorded pass each counted lap is, the
// discarded passes folded into it, and any discarded after the last one.
function c5LapMap(slot) {
  const raw = c5Race.raw && c5Race.raw[slot];
  if (!raw) return { rawOf: (c) => c, folded: () => [], trailing: [] };
  const rawOf = [], folded = [];
  let pending = [];
  raw.laps.forEach((ms, k) => {
    if (raw.discarded.has(k)) { pending.push({ k, ms }); return; }
    rawOf.push(k);
    folded.push(pending);
    pending = [];
  });
  return { rawOf: (c) => (rawOf[c] ?? c), folded: (c) => folded[c] || [], trailing: pending };
}

// Mark a lap false, as RotorHazard does: it stays recorded and can be
// restored, but stops counting and its time folds into the next lap.
function discardC5LiveLap(slot, rawIdx, discard, button) {
  if (!raceRunning) return;
  if (button) button.disabled = true;
  const stEl = document.getElementById("raceLiveStatus");
  fetch(`/api/c5/discardLap?pilot=${encodeURIComponent(slot)}&index=${encodeURIComponent(rawIdx)}&discard=${discard ? 1 : 0}`, { method: "POST" })
    .then((r) => { if (!r.ok) throw new Error("HTTP " + r.status); return c5RaceResync(); })
    .then(() => {
      const racer = c5Race.racers.find((r) => r.slot === slot);
      if (stEl) stEl.textContent = `${discard ? "Discarded" : "Restored"} a lap for ${racer ? racer.label : `Pilot ${slot + 1}`}`;
    })
    .catch((err) => {
      console.error("[C5] discardLap failed:", err);
      if (stEl) stEl.textContent = discard ? "Discard failed" : "Restore failed";
      if (button) button.disabled = false;
    });
}

function addC5ManualLap(slot, button) {
  if (button) button.disabled = true;
  fetch(`/api/c5/addLap?pilot=${slot}`, { method: "POST" })
    .then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); })
    .catch((e) => console.warn("[C5] manual lap failed", e))
    .finally(() => { if (button) setTimeout(() => { button.disabled = !raceRunning; }, 400); });
}

// Resolve the spoken prefix (0=none, 1=pilot, 2=channel "R1", 3=number "Pilot 1").
function resolveSpokenPrefix(prefixMode, racer) {
  const m = Number(prefixMode);
  if (m === 0) return "";
  if (m === 2) return (racer && racer.channel) || (racer && racer.spoken) || "";
  if (m === 3) return racer && typeof racer.slot === "number" ? `Pilot ${racer.slot + 1}` : ((racer && racer.spoken) || "");
  return (racer && racer.spoken) || "";
}

// C5 heat announcements honor both prefix (None / Pilot / Channel / Number) and time detail.
function announceC5RaceLap(racer, idx, seconds) {
  const mode = announcerSelect.options[announcerSelect.selectedIndex].value;
  const extras = announcerExtras();
  if (extras.beepEveryLap && mode !== "beep") beep(100, 330, "square");
  if (mode === "beep") {
    beep(100, 330, "square");
    return;
  }
  if (mode === "none" || mode === "") return;
  const hasPrefixSetting = typeof lapPrefix !== "undefined" && lapPrefix !== null;
  const prefixMode = hasPrefixSetting ? Number(lapPrefix) : (lapFormat === "full" ? 1 : 0);
  const pickPrefix = (m) => {
    if (m === 0) return "";
    if (m === 2) return racer.channel || racer.spoken || "";
    if (m === 3) return typeof racer.slot === "number" ? `Pilot ${racer.slot + 1}` : (racer.spoken || "");
    return racer.spoken || "";
  };
  const prefix = pickPrefix(prefixMode);
  const identity = prefix || (hasPrefixSetting ? "" : racer.spoken);
  const t = seconds.toFixed(2);
  if (idx === 0) {
    if (extras.gate1Beep) {
      if (!extras.beepEveryLap) beep(100, 330, "square");
      return;
    }
    const g1 = i18n.t("settings.tts.gate1", { n: t });
    queueSpeak(`<p>${identity ? `${identity} ${g1}` : g1}</p>`);
    return;
  }
  // 2- and 3-lap modes: this pilot's last 2 or 3 laps, once they have that many.
  const count = mode === "2lap" ? 2 : mode === "3lap" ? 3 : 0;
  if (count) {
    const total = lastLapsTotal((c5Race.laps[racer.slot] || []).slice(0, idx + 1), count);
    const parts = extras.withLapTime ? [t] : [];
    if (total) parts.push(`${count} laps ${total}`);
    if (parts.length) {
      const body = parts.join(", ");
      const who = hasPrefixSetting ? prefix : racer.spoken;
      queueSpeak(`<p>${who ? `${who} ${body}` : body}</p>`);
    }
    return;
  }
  const lap = i18n.t("race.lap_counter", { n: idx });
  const isTimeOnly = lapFormat === "timeonly";
  const text = isTimeOnly
    ? (prefix ? `${prefix}, ${t}` : t)
    : (prefix ? `${prefix} ${lap}, ${t}` : `${lap}, ${t}`);
  queueSpeak(`<p>${text}</p>`);
}

// Render the race view - switches between personal (single) and multi-pilot view
function renderUnifiedRaceView() {
  const multi = c5MultiRaceView();
  document.getElementById("lapCounter").style.display = multi ? "none" : "";
  document.getElementById("addLapButton").style.display = c5ReceiverSelected() ? "none" : "";
  if (c5MultiRaceView()) {
    renderMultiPilotRaceView();
    return;
  }
  // Use personal (single-pilot) view when sync is disabled
  if (raceSyncMode === 0 && !c5MultiMode()) {
    renderPersonalRaceView();
    return;
  }
  
  // Use multi-pilot view for master/slave sync modes
  renderMultiPilotRaceView();
}

// Render classic single-pilot race view (Personal mode)
function renderPersonalRaceView() {
  const summary = document.getElementById("multiPilotRaceSummary");
  if (summary) summary.innerHTML = "";
  const thead = document.getElementById("lapTableHead");
  const tbody = document.getElementById("lapTableBody");
  if (!thead || !tbody) return;
  
  // Build classic header
  thead.innerHTML = `<tr>
    <th>${i18n.t("race.table.lap_no") || "Lap No"}</th>
    <th>${i18n.t("race.table.lap_time") || "Lap Time"}</th>
    <th>${i18n.t("race.table.gap") || "Gap"}</th>
    <th>${i18n.t("race.table.total_time") || "Total Time"}</th>
  </tr>`;
  
  // Build body rows
  let bodyHtml = '';
  let totalTime = 0;
  let fastestIdx = -1;
  let fastestTime = Infinity;
  
  // Find fastest lap (excluding gate 1)
  for (let i = 1; i < lapTimes.length; i++) {
    if (lapTimes[i] < fastestTime) {
      fastestTime = lapTimes[i];
      fastestIdx = i;
    }
  }
  
  for (let i = 0; i < lapTimes.length; i++) {
    const lapTime = lapTimes[i];
    totalTime += lapTime;
    const lapLabel = i === 0 ? '0' : i;
    const isFastest = i === fastestIdx && i > 0;
    
    // Calculate gap from previous lap
    let gap = '-';
    if (i > 0) {
      const diff = (lapTime - lapTimes[i - 1]).toFixed(2);
      gap = (diff > 0 ? '+' : '') + diff + 's';
    }
    
    // Format lap time display
    let lapTimeDisplay;
    if (i === 0) {
      lapTimeDisplay = i18n.t("race.gate1_table", { s: lapTime.toFixed(2) }) || `Gate 1: ${lapTime.toFixed(2)}s`;
    } else {
      lapTimeDisplay = lapTime.toFixed(2) + 's';
    }
    
    bodyHtml += `<tr class="${isFastest ? 'fastest-lap' : ''}">
      <td>${lapLabel}</td>
      <td>${lapTimeDisplay}</td>
      <td>${gap}</td>
      <td>${totalTime.toFixed(2)}s</td>
    </tr>`;
  }
  
  if (lapTimes.length === 0) {
    bodyHtml = `<tr><td colspan="4" class="no-pilots-message">${i18n.t("race.no_laps") || "No laps recorded yet"}</td></tr>`;
  }
  
  tbody.innerHTML = bodyHtml;
}

// Render multi-pilot race view (Master/Slave sync modes)
function renderMultiPilotRaceView() {
  const thead = document.getElementById("lapTableHead");
  const tbody = document.getElementById("lapTableBody");
  if (!thead || !tbody) return;
  
  // Collect all pilots
  const pilots = [];

  if (c5MultiRaceView()) {
    // One column per C5 racer.
    for (const r of c5RaceRacers()) {
      const laps = c5Race.laps[r.slot] || [];
      pilots.push({ id: 'c5-' + r.slot, name: r.label, color: c5ColorInt(r.color), lapTimes: laps,
                    lapNo: laps.length - 1, isLocal: false });
    }
  } else {
  // Add local pilot first
  const localPilot = getLocalPilotInfo();
  pilots.push({
    id: 'local',
    name: localPilot.pilotName,
    color: localPilot.pilotColor,
    lapTimes: localPilot.lapTimes,
    lapNo: localPilot.lapNo,
    isLocal: true
  });
  }

  // Add remote pilots
  for (const hostname of (c5MultiRaceView() ? [] : Object.keys(remotePilots))) {
    const pilot = remotePilots[hostname];
    pilots.push({
      id: hostname,
      name: pilot.pilotName,
      color: pilot.pilotColor || 0x0080FF,
      lapTimes: pilot.lapTimes,
      lapNo: pilot.lapNo,
      isLocal: false
    });
  }
  
  // C5 racers' discarded passes, and a row for any after their last lap.
  const slotOf = (pilot) => (pilot.id && pilot.id.startsWith("c5-") ? parseInt(pilot.id.slice(3), 10) : -1);
  const lapMaps = {};
  for (const pilot of pilots) if (slotOf(pilot) >= 0) lapMaps[pilot.id] = c5LapMap(slotOf(pilot));
  const discardedHtml = (slot, passes) => passes.map((f) => `<div class="lap-discarded" title="Discarded: recorded, but not counted">
      <s>${(f.ms / 1000).toFixed(3)}s</s>${raceRunning ? `<button type="button" class="lap-restore-btn" onclick="event.stopPropagation(); discardC5LiveLap(${slot}, ${f.k}, false, this)" ondblclick="event.stopPropagation()">Restore</button>` : ""}
    </div>`).join("");

  // Find max laps across all pilots
  let maxLapCount = 0;
  for (const pilot of pilots) {
    const rows = pilot.lapTimes.length + (lapMaps[pilot.id]?.trailing.length ? 1 : 0);
    if (rows > maxLapCount) {
      maxLapCount = rows;
    }
  }

  const summaryHost = document.getElementById("multiPilotRaceSummary");
  if (summaryHost) {
    const ranked = pilots.slice().sort((a, b) => b.lapTimes.length - a.lapTimes.length ||
      a.lapTimes.reduce((s, v) => s + v, 0) - b.lapTimes.reduce((s, v) => s + v, 0));
    const inPracticeView = !!(c5Race.practiceMode || (typeof practiceMode !== "undefined" && practiceMode));
    const rows = ranked.map(pilot => {
      const valid = pilot.lapTimes.slice(1).filter(t => Number.isFinite(t) && t > 0);
      const slot = pilot.id && pilot.id.startsWith("c5-") ? parseInt(pilot.id.slice(3), 10) : -1;
      const pStats = (slot >= 0 && c5Race.pilotStats && c5Race.pilotStats[slot]) || null;
      const completedCount = (pStats && pStats.totalLaps > 0) ? Math.max(valid.length, pStats.totalLaps - 1) : valid.length;
      let best = valid.length ? Math.min(...valid) : null;
      if (pStats && pStats.bestLapMs > 0) {
        const sBest = pStats.bestLapMs / 1000;
        if (best === null || sBest < best) best = sBest;
      }
      return { pilot, valid, completedCount, total: pilot.lapTimes.reduce((a, b) => a + b, 0), best };
    });
    const leader = rows.find(r => r.pilot.lapTimes.length);
    const overallBest = Math.min(...rows.map(r => r.best ?? Infinity));
    const manual = c5MultiRaceView();   // C5 racers can be given a lap by hand
    summaryHost.innerHTML = `<table class="multi-pilot-standings-table">
      <thead><tr><th>Pos</th><th class="mps-pilot">Pilot</th><th>Laps</th><th>Last</th><th>Best</th><th>Total</th><th>Gap</th><th>Status</th>${manual ? "<th></th>" : ""}</tr></thead>
      <tbody>${rows.map((r, i) => {
        const started = r.pilot.lapTimes.length > 0;
        const colorHex = '#' + ((r.pilot.color || 0) >>> 0).toString(16).padStart(6, '0');
        const last = r.valid.length ? r.valid[r.valid.length - 1].toFixed(3) + "s" : "--";
        let gap = "--";
        if (started && r === leader) gap = "Leader";
        else if (started && leader) {
          const lapsDown = leader.pilot.lapTimes.length - r.pilot.lapTimes.length;
          gap = lapsDown > 0 ? `+${lapsDown} lap${lapsDown === 1 ? "" : "s"}` : `+${(r.total - leader.total).toFixed(3)}s`;
        }
        const [status, statusClass] = (!inPracticeView && maxLaps > 0 && r.completedCount >= maxLaps) ? ["Finished", "finished"]
          : started ? (raceRunning ? [inPracticeView ? "Practicing" : "Racing", "racing"] : ["Stopped", ""]) : ["Awaiting Gate 1", ""];
        const rowSlot = r.pilot.id && r.pilot.id.startsWith("c5-") ? parseInt(r.pilot.id.slice(3), 10) : -1;
        const rowDbl = (rowSlot >= 0 && raceRunning)
          ? ` ondblclick="openLiveMarshalEditor(${rowSlot})" class="mps-row-marshal" title="Double-click to open live RSSI marshal editor"`
          : "";
        return `<tr${rowDbl}>
          <td class="mps-pos">${started ? i + 1 : "-"}</td>
          <td class="mps-pilot">${rowSlot >= 0
            ? `<button type="button" class="mps-name mps-name-marshal" onclick="openMarshalForSlot(${rowSlot})" title="Open ${escapeHtml(r.pilot.name || `Pilot ${i + 1}`)} in the marshal editor">`
            : `<span class="mps-name">`}<span class="multi-pilot-dot" style="--pilot-color:${colorHex}"></span>${escapeHtml(r.pilot.name || `Pilot ${i + 1}`)}${rowSlot >= 0 ? "</button>" : "</span>"}</td>
          <td>${r.completedCount}</td>
          <td>${last}</td>
          <td${r.best !== null && r.best === overallBest ? ' class="mps-fastest"' : ""}>${r.best !== null ? r.best.toFixed(3) + "s" : "--"}</td>
          <td>${started ? r.total.toFixed(3) + "s" : "--"}</td>
          <td class="mps-gap">${gap}</td>
          <td><span class="multi-pilot-status ${statusClass}">${status}</span></td>
          ${manual ? `<td><button class="mps-add-lap" onclick="addC5ManualLap(${r.pilot.id.slice(3)}, this)"${raceRunning ? "" : " disabled"}
            title="Give ${escapeHtml(r.pilot.name || "this pilot")} a lap now">+ Lap</button></td>` : ""}
        </tr>`;
      }).join("")}</tbody></table>`;
  }
  
  // Find fastest lap for each pilot (excluding gate 1 / lap 0)
  const fastestLaps = {};
  for (const pilot of pilots) {
    let fastest = Infinity;
    let fastestIdx = -1;
    for (let i = 1; i < pilot.lapTimes.length; i++) {
      if (pilot.lapTimes[i] < fastest) {
        fastest = pilot.lapTimes[i];
        fastestIdx = i;
      }
    }
    fastestLaps[pilot.id] = fastestIdx;
  }
  
  // Build header row
  let headerHtml = '<tr><th class="lap-header">' + (i18n.t("race.table.lap_no") || "Lap") + '</th>';
  for (const pilot of pilots) {
    const colorHex = '#' + (pilot.color).toString(16).padStart(6, '0');
    const localBadge = pilot.isLocal ? ' \u2605' : '';
    const hdrSlot = pilot.id && pilot.id.startsWith("c5-") ? parseInt(pilot.id.slice(3), 10) : -1;
    const hdrDbl = hdrSlot >= 0
      ? ` onclick="openMarshalForSlot(${hdrSlot})" class="pilot-header pilot-header-marshal" title="Open ${escapeHtml(pilot.name)} in the marshal editor" style="border-top: 4px solid ${colorHex};"`
      : ` class="pilot-header" style="border-top: 4px solid ${colorHex};"`;
    headerHtml += `<th${hdrDbl}>${escapeHtml(pilot.name)}${localBadge}</th>`;
  }
  headerHtml += '</tr>';
  thead.innerHTML = headerHtml;
  
  // Build body rows
  let bodyHtml = '';
  for (let lapIdx = 0; lapIdx < maxLapCount; lapIdx++) {
    const lapLabel = lapIdx === 0 ? 'G1' : lapIdx;
    
    bodyHtml += `<tr><td class="lap-number">${lapLabel}</td>`;
    
    for (const pilot of pilots) {
      const colorHex = '#' + (pilot.color).toString(16).padStart(6, '0');
      
      if (lapIdx < pilot.lapTimes.length) {
        const lapTime = pilot.lapTimes[lapIdx];
        const isFastest = lapIdx === fastestLaps[pilot.id] && lapIdx > 0;
        
        // Calculate gap from previous lap
        let gapHtml = '';
        if (lapIdx > 1 && lapIdx < pilot.lapTimes.length) {
          const prevTime = pilot.lapTimes[lapIdx - 1];
          const diff = (lapTime - prevTime).toFixed(2);
          const gapClass = diff > 0 ? 'positive' : (diff < 0 ? 'negative' : '');
          gapHtml = `<div class="lap-gap ${gapClass}">${diff > 0 ? '+' : ''}${diff}s</div>`;
        }
        
        const c5Slot = slotOf(pilot);
        const cellDbl = (c5Slot >= 0 && raceRunning)
          ? ` ondblclick="openLiveMarshalEditor(${c5Slot})" title="Double-click to open live RSSI marshal editor"`
          : '';
        const map = lapMaps[pilot.id];
        const lapName = lapIdx === 0 ? "Gate 1" : `Lap ${lapIdx}`;
        const discardBtn = (map && raceRunning)
          ? `<button type="button" class="lap-discard-btn" onclick="event.stopPropagation(); discardC5LiveLap(${c5Slot}, ${map.rawOf(lapIdx)}, true, this)" ondblclick="event.stopPropagation()" title="Discard ${lapName}: it stays recorded but stops counting" aria-label="Discard ${lapName}">✕</button>`
          : '';
        bodyHtml += `
          <td class="pilot-lap${isFastest ? ' fastest' : ''}" style="border-left: 3px solid ${colorHex};"${cellDbl}>
            <div class="lap-time"><span>${lapTime.toFixed(3)}s</span>${discardBtn}</div>
            ${gapHtml}
            ${map ? discardedHtml(c5Slot, map.folded(lapIdx)) : ''}
          </td>
        `;
      } else if (lapIdx === pilot.lapTimes.length && lapMaps[pilot.id]?.trailing.length) {
        bodyHtml += `<td class="pilot-lap" style="border-left: 3px solid ${colorHex};">${discardedHtml(slotOf(pilot), lapMaps[pilot.id].trailing)}</td>`;
      } else {
        bodyHtml += `<td class="pilot-lap" style="border-left: 3px solid ${colorHex}; opacity: 0.3;">-</td>`;
      }
    }
    
    bodyHtml += '</tr>';
  }
  
  // Show message if no laps
  if (maxLapCount === 0) {
    bodyHtml = `<tr><td colspan="${pilots.length + 1}" class="no-pilots-message">${i18n.t("race.no_laps") || "No laps recorded yet"}</td></tr>`;
  }
  
  tbody.innerHTML = bodyHtml;
}

// Save master hostname
function saveMasterHostname() {
  const input = document.getElementById("masterHostname");
  if (!input) return;
  
  masterHostname = input.value.trim();
  console.log("[Sync] Saving master hostname:", masterHostname);
  autoSaveConfig();
}

// Race running state
var raceRunning = false;

// Start race timer display (no HTTP call). The elapsed times are for a race
// that was already running when this page caught up with it.
function startRaceTimer(elapsedMs = 0, lapElapsedMs = elapsedMs) {
  if (timerInterval) {
    clearInterval(timerInterval);
  }

  // Read the clock on every tick instead of counting ticks: browsers slow
  // timers down in background tabs and on busy phones.
  const startedAt = Date.now() - elapsedMs;
  currentLapStartMs = Date.now() - lapElapsedMs;

  timerInterval = setInterval(function () {
    const centis = Math.floor((Date.now() - startedAt) / 10);
    const two = (n) => String(n).padStart(2, "0");
    timer.innerHTML = `${two(Math.floor(centis / 6000) % 60)}:${two(Math.floor(centis / 100) % 60)}:${two(centis % 100)}` + i18n.t("race.table.seconds_short");
    updateCurrentLapTimer();
  }, 10);
}

// Stop race timer display (no HTTP call)
function stopRaceTimer() {
  if (timerInterval) {
    clearInterval(timerInterval);
    timerInterval = null;
  }
}

// ============================================
// RX5808 race: catching up with the gate and keeping unsaved races
// ============================================

var playbackEcho = false;       // the next start, lap or stop is a replay's
var soloRace = { gate: "", key: 0 };
var stopRequest = null;         // promise while a Stop is waiting on the gate
var unsavedRaceTimestamp = 0;   // the shown race's save failed; retry as this
var unsavedRaceKept = true;     // whether that race is stored in this browser
var lapSession = {};            // replaced whenever the lap table starts afresh
var soloLapsFetchedAt = 0;
var soloRaceReady = false;      // settings loaded, so a save has the pilot's name
const UNSAVED_RACES_KEY = "fpvgate.unsavedRaces";

function takePlaybackEcho() {
  const echo = playbackEcho;
  playbackEcho = false;
  return echo;
}

async function fetchJsonWithin(ms, url, options = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), ms);
  try {
    const response = await fetch(url, { ...options, signal: controller.signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.json();
  } finally {
    clearTimeout(timeout);
  }
}

// Empty lap table for the next race. Notes typed before the first race of a
// session are for the coming race, so they stay; notes on finished laps go.
function beginFreshLaps() {
  const notes = !lapTimes.length && raceNotesInput ? raceNotesInput.value : "";
  resetLapDisplay();
  if (notes) {
    raceNotesInput.value = notes;
    updateRaceNotesIndicator();
  }
  soloRace.key = 0;
}

// Take over the gate's own record of the RX5808 race. The gate has every lap;
// a page that slept, reloaded or lost Wi-Fi does not. Returns null when there
// is no answer or a C5 is in charge.
async function syncSoloRace() {
  let state;
  try {
    state = await fetchJsonWithin(5000, "/timer/race", { cache: "no-store" });
  } catch (err) {
    console.warn("[Race] Could not read the race from the gate:", err);
    return null;
  }
  if (!state || state.gateManaged || !Array.isArray(state.laps) || c5ReceiverSelected()) return null;

  // The laps shown belong to a race before the gate's: this page missed the
  // change. Save them before they are replaced.
  if (soloRace.key && state.key && state.key !== soloRace.key && lapTimes.length && !currentRaceSessionTimestamp && raceSyncMode !== 2) {
    await saveCurrentRace();
    beginFreshLaps();
  }
  soloRace = { gate: state.gate || "", key: state.key || 0 };

  // A lap can reach this page while the answer is on its way, so during a
  // race never go back to fewer laps.
  const complete = state.laps.length >= state.total;
  if (soloRace.key && complete && (!state.running || state.laps.length >= lapTimes.length)) {
    const changed = state.laps.length !== lapTimes.length;
    lapTimes = state.laps.map((ms) => ms / 1000);
    lapNo = lapTimes.length - 1;
    if (changed) {
      soloLapsFetchedAt = Date.now();
      updateLapCounter();
      renderUnifiedRaceView();
      updateAnalysisSectionVisibility();
    }
  }
  if (state.running && !raceRunning) {
    raceRunning = true;
    currentRaceSessionTimestamp = null;
    startRaceTimer(state.elapsedMs, state.lapElapsedMs);
    armHeatLimit(state.elapsedMs);
    updateRaceButtons();
  } else if (!state.running) {
    if (raceRunning && !stopRequest) showSoloRaceStopped();
    if (state.savedTimestamp && lapTimes.length) currentRaceSessionTimestamp = state.savedTimestamp;
  }
  const practising = typeof practiceMode !== "undefined" && practiceMode;
  if (state.running && !practising && maxLaps > 0 && lapNo >= maxLaps) stopRace({ automatic: true });
  return state;
}

// After a reconnect, a reload or a stop made elsewhere: catch up, then save
// the race if nobody has.
async function catchUpSoloRace() {
  if (!soloRaceReady) return;
  const state = await syncSoloRace();
  if (!state || state.running || raceRunning || raceSyncMode === 2) return;
  if (state.savedTimestamp) loadRaceHistory();
  else if (lapTimes.length && !currentRaceSessionTimestamp) await saveCurrentRace();
  await retryUnsavedRaces();
}

function showSoloRaceStopped() {
  raceRunning = false;
  cancelHeatLimit();
  if (audioAnnouncer?.endRacePlayback) audioAnnouncer.endRacePlayback();
  stopRaceTimer();
  timer.innerHTML = i18n.t("race.timer_default");
  currentLapStartMs = 0;
  const currentLapTimerEl = document.getElementById("currentLapTimer");
  if (currentLapTimerEl) currentLapTimerEl.textContent = "00:00:00s";
  stopDistancePolling();
  updateRaceButtons();
}

function setRaceNotice(id, text) {
  const banner = document.getElementById(id);
  if (!banner) return;
  banner.style.display = text ? "" : "none";
  const message = banner.querySelector("[data-message]");
  if (message) message.textContent = text || "";
}

// Races the gate did not accept, kept in this browser until it does.
function readUnsavedRaces() {
  try {
    const races = JSON.parse(localStorage.getItem(UNSAVED_RACES_KEY) || "[]");
    return Array.isArray(races) ? races : [];
  } catch (_) {
    return [];
  }
}

function writeUnsavedRaces(races) {
  let kept = true;
  try {
    if (races.length) localStorage.setItem(UNSAVED_RACES_KEY, JSON.stringify(races));
    else localStorage.removeItem(UNSAVED_RACES_KEY);
  } catch (err) {
    console.error("[Race] Could not keep the unsaved race in this browser:", err);
    kept = false;
  }
  return kept;
}

function showUnsavedRaces() {
  const count = readUnsavedRaces().length;
  const lost = unsavedRaceTimestamp && !unsavedRaceKept;
  setRaceNotice("raceSaveFailedBanner", lost ? i18n.t("race.save_failed_not_kept") : count ? i18n.t("race.save_failed", { n: count }) : "");
}

function keepUnsavedRace(race) {
  const races = readUnsavedRaces().filter((r) => r.timestamp !== race.timestamp);
  races.push(race);
  return writeUnsavedRaces(races);
}

function dropUnsavedRace(timestamp) {
  const races = readUnsavedRaces();
  const left = races.filter((r) => r.timestamp !== timestamp);
  if (left.length !== races.length) writeUnsavedRaces(left);
}

function postRace(race) {
  return fetchJsonWithin(20000, "/races/save", {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify(race),
  }).then((data) => {
    if (!data || data.status !== "OK") throw new Error("Race save failed");
    return data;
  });
}

// Retry Save button: the race on screen first, in case it is only there.
async function retryRaceSave() {
  if (unsavedRaceTimestamp && !raceRunning) await saveCurrentRace();
  await retryUnsavedRaces();
}

let retryingRaces = false;
async function retryUnsavedRaces() {
  if (retryingRaces || raceRunning || pendingRaceSavePromise || c5ReceiverSelected()) return;
  retryingRaces = true;
  let saved = 0;
  try {
    for (const race of readUnsavedRaces()) {
      // Every gate's hotspot has the same address, so this may be another one.
      if (race.gate && soloRace.gate && race.gate !== soloRace.gate) continue;
      const data = await postRace(race);
      if (data.gateManaged) break;   // a C5 gate answers for its own race
      dropUnsavedRace(race.timestamp);
      if (race.timestamp === unsavedRaceTimestamp) {
        currentRaceSessionTimestamp = data.timestamp || race.timestamp;
        unsavedRaceTimestamp = 0;
      }
      saved++;
    }
  } catch (err) {
    console.warn("[Race] Unsaved race still not accepted:", err);
  } finally {
    retryingRaces = false;
    showUnsavedRaces();
  }
  if (saved) loadRaceHistory();
}

// Update race control buttons based on race state
function updateRaceButtons() {
  document.querySelectorAll(".mps-add-lap").forEach((b) => { b.disabled = !raceRunning; });
  if (typeof RaceEvent !== "undefined") RaceEvent.refreshRaceTab();   // Next Heat button
  if (raceRunning) {
    startRaceButton.disabled = true;
    stopRaceButton.disabled = false;
    addLapButton.disabled = false;
  } else {
    // Check slave mode - keep buttons disabled if slave
    if (raceSyncMode === 2) {
      startRaceButton.disabled = true;
      stopRaceButton.disabled = true;
      addLapButton.disabled = true;
    } else {
      startRaceButton.disabled = false;
      stopRaceButton.disabled = true;
      addLapButton.disabled = true;
    }
  }
}

async function updateConnectionStatus(mode, connected) {
  // Update header indicator
  const indicator = document.getElementById("connectionIndicator");
  if (indicator) {
    const dot = indicator.querySelector(".status-dot");
    const modeEl = indicator.querySelector(".connection-mode");
    const detailsEl = document.getElementById("connectionDetails");

    // Update connection state
    if (connected) {
      dot.classList.add("connected");
    } else {
      dot.classList.remove("connected");
    }

    // Update mode text
    if (modeEl) {
      modeEl.textContent = connected ? i18n.t("race.connected", { mode: mode }) : i18n.t("race.disconnected");
    }

    // Build detailed info for slide-out panel
    let details = "";

    if (mode === "WiFi" && connected) {
      try {
        const response = await fetch("/api/wifi");
        if (response.ok) {
          const wifiData = await response.json();
          if (wifiData.mode === "AP") {
            details = i18n.t("race.wifi_ap_details", { ssid: wifiData.ssid, ip: wifiData.ip, clients: wifiData.clients });
          } else if (wifiData.mode === "STA") {
            const signalQuality = wifiData.rssi == null ? "Offline" : wifiData.rssi > -50 ? i18n.t("messages.wifi_excellent") : wifiData.rssi > -60 ? i18n.t("messages.wifi_good") : wifiData.rssi > -70 ? i18n.t("messages.wifi_fair") : i18n.t("messages.wifi_weak");
            details = i18n.t("race.wifi_sta_details", { ssid: wifiData.ssid, ip: wifiData.ip, quality: signalQuality, rssi: wifiData.rssi ?? "?" });
          }
          // Ethernet boards: the wired connection first, Wi-Fi below it.
          const eth = wifiData.ethernet;
          if (eth && eth.link) {
            if (modeEl) modeEl.textContent = i18n.t("race.connected", { mode: "Ethernet" });
            const ethDetails = eth.ip
              ? i18n.t("race.eth_details", { ip: eth.ip, how: eth.fixed ? i18n.t("race.eth_fixed") : "DHCP" })
              : i18n.t("race.eth_no_ip");
            details = details ? ethDetails + "<br><br>" + details : ethDetails;
          } else if (eth) {
            details = i18n.t("race.eth_unplugged") + (details ? "<br><br>" + details : "");
          }
        }
      } catch (err) {
        console.error("Failed to fetch WiFi info:", err);
        details = i18n.t("messages.wifi_error");
      }
    } else if (mode === "USB" && connected) {
      details = i18n.t("race.usb_details");
    } else if (!connected) {
      details = i18n.t("race.connection_lost");
    }

    if (detailsEl) {
      detailsEl.innerHTML = details;
    }
  }
}

async function initializeApp(e) {
  // Load dark mode preference
  loadDarkMode();
  syncOpenRaceNotesOnRaceEndToggle();
  applyRaceNotesButton();
  applyHistoryAdvancedFilters();
  syncRaceAnalyticsToggleUI();

  config.style.display = "none";
  race.style.display = "block";
  calib.style.display = "none";

  // Create the RSSI chart up front so it always exists, even if a later step
  // in this handler throws. addRssiPoint() bails out when rssiChart is
  // undefined, so we want it initialised before any awaits.
  try {
    if (typeof createRssiChart === "function" && !rssiChart) {
      createRssiChart();
    }
  } catch (err) {
    console.error("[Script] createRssiChart failed:", err);
  }

  // Initialize transport (USB/WiFi)
  await initializeTransport();

  // Fetch config using appropriate transport
  let configData;
  try {
    const response = await fetch("/config");
    configData = await response.json();
    console.log(configData);
  } catch (err) {
    console.error("[Script] Failed to fetch config:", err);
    // Set defaults if config fetch fails
    configData = {};
  }

  // Wait for the catalogue before hydrating translated labels, but keep the
  // wait bounded: a stalled request must not freeze the whole interface. The
  // chart, transport and /config request above are already running.
  let localeReady = !i18n.ready;
  if (i18n.ready) {
    localeReady = await Promise.race([
      i18n.ready.then(() => true).catch(() => false),
      new Promise((resolve) => setTimeout(() => resolve(false), 3000)),
    ]);
  }

  // Apply the authoritative slices of config to the UI FIRST, before the big
  // config-apply block below. Keeps hydration bulletproof - any later failure
  // in this handler can't leave these fields stuck at their HTML defaults.
  // Band selectors must be populated before applyBandChannelToUI so its
  // populateBandsBySystem()/selectedIndex calls have something to work with.
  populateBandsBySystem("analog", bandSelect);
  populateBandsBySystem("analog", calibBandSelect);
  applyBandChannelToUI(configData);
  applyThresholdsToUI(configData);
  // Suppress autoSaveConfig calls from the rest of the load (updateMinLap
  // etc.) so onload doesn't write the just-fetched config back to the device.
  _refreshingFromDevice = true;
  try {
    // System/band/channel and RSSI thresholds are already hydrated above via
    // applyBandChannelToUI() / applyThresholdsToUI(). Everything below is
    // additional config that isn't part of the cross-client live-sync path.
    if (configData.minLap !== undefined) {
      minLapInput.value = (parseFloat(configData.minLap) / 10).toFixed(1);
      updateMinLap(minLapInput, minLapInput.value);
    }
    if (configData.anType !== undefined) announcerSelect.selectedIndex = configData.anType;
    if (configData.anRate !== undefined) {
      announcerRateInput.value = (parseFloat(configData.anRate) / 10).toFixed(1);
      updateAnnouncerRate(announcerRateInput, announcerRateInput.value);
    }
    // enterRssi / exitRssi are hydrated up-front via applyThresholdsToUI().
    if (configData.raceCountdownMode !== undefined) {
      raceCountdownMode = parseInt(configData.raceCountdownMode) === 0 ? 0 : 1;
      var rcEl = document.getElementById("raceCountdownMode");
      if (rcEl) rcEl.value = String(raceCountdownMode);
    }
    if (configData.name !== undefined) pilotNameInput.value = configData.name;
    loadWifiProfile(configData);
    if (configData.ssid !== undefined) ssidInput.value = configData.ssid;
    if (configData.pwd !== undefined) pwdInput.value = configData.pwd;
    maxLapsInput.value = configData.maxLaps !== undefined ? configData.maxLaps : 0;
    updateMaxLaps(maxLapsInput, maxLapsInput.value);
    if (configData.finishGraceS !== undefined) loadFinishGrace(configData.finishGraceS);
    if (maxHeatTimeInput) {
      maxHeatTimeInput.value = configData.maxHeatTime30s !== undefined ? configData.maxHeatTime30s : 0;
      updateMaxHeatTime(maxHeatTimeInput, maxHeatTimeInput.value);
    }

    // Load beep volume from device config (falling back to localStorage for older firmware)
    const beepVolumeInput = document.getElementById("beepVolume");
    const savedBeepVolume = localStorage.getItem('beepVolume');
    const deviceBeepVolume = configData.beepVolume !== undefined && Number.isFinite(Number(configData.beepVolume))
      ? Math.max(0, Math.min(100, parseInt(configData.beepVolume, 10)))
      : null;
    if (beepVolumeInput) {
      const vol = deviceBeepVolume !== null
        ? deviceBeepVolume
        : (savedBeepVolume !== null ? parseInt(savedBeepVolume, 10) : 100);
      beepVolumeInput.value = vol;
      $(beepVolumeInput).parent().find("span").text(vol + "%");
      setBeepVolume(vol / 100);
      localStorage.setItem('beepVolume', String(vol));
    }

    // Load pilot callsign, phonetic name, and color from device config
    const callsignInput = document.getElementById("pcallsign");
    const phoneticInput = document.getElementById("pphonetic");
    const colorInput = document.getElementById("pilotColor");
    if (callsignInput && configData.pilotCallsign !== undefined) {
      callsignInput.value = configData.pilotCallsign;
    }
    if (phoneticInput && configData.pilotPhonetic !== undefined) {
      phoneticInput.value = configData.pilotPhonetic;
    }
    if (colorInput && configData.pilotColor !== undefined) {
      const hexColor = "#" + ("000000" + configData.pilotColor.toString(16)).slice(-6).toUpperCase();
      colorInput.value = hexColor;
      updateColorPreview();
    }
    populateFreqOutput();
    populateCalibFreqOutput(); // Also update calibration tab frequency display
    stopRaceButton.disabled = true;
    startRaceButton.disabled = false;
    addLapButton.disabled = true;
    clearInterval(timerInterval);
    timer.innerHTML = i18n.t("race.timer_default");
    // Only this page's table: opening a page must not clear the laps of a
    // race that is running, or of one still waiting to be saved.
    resetLapDisplay();
    soloRaceReady = true;
    if (c5ReceiverSelected()) c5RaceResync();
    else catchUpSoloRace();
    showUnsavedRaces();
    // Already created up-front; keep call site as a safety net in case the
    // early createRssiChart() above failed for any reason.
    if (!rssiChart) createRssiChart();
    // Restore debug mode toggle from localStorage
    var debugToggle = document.getElementById("debugModeToggle");
    if (debugToggle) debugToggle.checked = debugMode;
    updateDebugOverlay();
    // Auto-enable voice on load
    enableAudioLoop();
    // Setup pilot color preview
    const colorSelect = document.getElementById("pilotColor");
    if (colorSelect) {
      colorSelect.addEventListener("change", updateColorPreview);
      updateColorPreview();
    }

    // Load lap prefix, time detail, and voice selection from device config
    applyAnnouncementConfig(configData);
    selectedVoice = normalizeVoiceSelectionValue(configData.selectedVoice || "default");
    const voiceSelect = document.getElementById("voiceSelect");
    if (voiceSelect) voiceSelect.value = selectedVoice;
    if (audioAnnouncer) audioAnnouncer.setVoice(selectedVoice);

    // Load speaker setting from device config
    const speakerSection = document.getElementById("speakerSection");
    const speakerNote = document.getElementById("speakerNote");
    const speakerToggle = document.getElementById("speakerEnabled");
    if (configData.hasI2SAudio === 1) {
      // Device supports I2S speaker - show the toggle
      if (speakerSection) speakerSection.style.display = "";
      if (speakerNote) speakerNote.style.display = "";
      if (speakerToggle && configData.speakerEnabled !== undefined) {
        speakerToggle.checked = configData.speakerEnabled === 1;
      }
    } else {
      // No I2S support - hide the toggle
      if (speakerSection) speakerSection.style.display = "none";
      if (speakerNote) speakerNote.style.display = "none";
    }

    // Load and apply theme from device config
    if (configData.theme) {
      const savedTheme = configData.theme;
      const themeSelect = document.getElementById("themeSelect");
      const customSection = document.getElementById("customThemeSection");
      
      if (themeSelect) themeSelect.value = savedTheme;
      
      // Load custom theme colors from browser localStorage (with legacy config fallback)
      let storedCustom = {};
      try { storedCustom = JSON.parse(localStorage.getItem("themeCustomColors") || "{}"); } catch (_) {}
      const customBg = storedCustom["--custom-background"] || configData.customBgColor;
      const customPrimary = storedCustom["--custom-primary"] || configData.customPrimaryColor;
      const customText = storedCustom["--custom-text"] || configData.customTextColor;
      const customMenu = storedCustom["--custom-menu"] || configData.customMenuColor;
      const customSecondary = storedCustom["--custom-secondary"] || configData.customSecondaryColor;
      if (customBg) {
        const bgInput = document.getElementById("customBgColor");
        if (bgInput) bgInput.value = customBg;
      }
      if (customPrimary) {
        const primaryInput = document.getElementById("customPrimaryColor");
        if (primaryInput) primaryInput.value = customPrimary;
      }
      if (customText) {
        const textInput = document.getElementById("customTextColor");
        if (textInput) textInput.value = customText;
      }
      if (customMenu) {
        const menuInput = document.getElementById("customMenuColor");
        if (menuInput) menuInput.value = customMenu;
      }
      if (customSecondary) {
        const secondaryInput = document.getElementById("customSecondaryColor");
        if (secondaryInput) secondaryInput.value = customSecondary;
      }
      
      // Show/hide custom section and apply theme
      if (customSection) {
        customSection.style.display = savedTheme === "custom" ? "block" : "none";
      }
      
      if (savedTheme === "custom") {
        document.documentElement.setAttribute("data-theme", "custom");
        loadCustomThemeColors();
      } else if (savedTheme !== "lighter") {
        document.documentElement.setAttribute("data-theme", savedTheme);
      }
      
      updateThemeLogos(savedTheme);
      cacheThemeForPreload(savedTheme);
    }

    // Load LED settings from config (if available)
    const ledPresetSelect = document.getElementById("ledPreset");
    const ledBrightnessInput = document.getElementById("ledBrightness");
    const ledColorInput = document.getElementById("ledColor");
    const ledManualOverrideToggle = document.getElementById("ledManualOverride");
    const customColorSection = document.getElementById("customColorSection");

    // Load ledPreset from backend config
    if (configData.ledPreset !== undefined && ledPresetSelect) {
      ledPresetSelect.value = configData.ledPreset;
    }

    if (configData.ledBrightness !== undefined && ledBrightnessInput) {
      ledBrightnessInput.value = configData.ledBrightness;
      updateLedBrightness(ledBrightnessInput, configData.ledBrightness);
    }

    const ledCountInput = document.getElementById("ledCount");
    if (configData.ledCount !== undefined && ledCountInput) {
      ledCountInput.value = configData.ledCount;
      ledCountInput.dispatchEvent(new Event("input", { bubbles: true }));
    }

    if (configData.ledColor !== undefined && ledColorInput) {
      // Convert color integer to hex string
      const hexColor = "#" + ("000000" + configData.ledColor.toString(16)).slice(-6).toUpperCase();
      ledColorInput.value = hexColor;
    }

    // Initialize LED preset UI on page load (UI only, no command sent)
    if (ledPresetSelect) {
      updateLedPresetUI();
    }

    // Gate LED controllers (gate-leds.js) load their own state from /webhooks
    window.GateLeds?.refresh();

    // Initialize battery monitoring UI on page load
    const batterySection = document.getElementById("batteryMonitoringSection");
    const batteryToggle = document.getElementById("batteryMonitorToggle");
    const batteryTypeSelect = document.getElementById("batteryType");
    const batteryCellsSelect = document.getElementById("batteryCells");
    const lowBatteryAlarmPerCellInput = document.getElementById("lowBatteryAlarmPerCell");
    const batteryVoltageDividerInput = document.getElementById("batteryVoltageDivider");
    
    // Load battery settings from config
    if (batteryToggle && configData.batteryAlarmEnabled !== undefined) {
      batteryToggle.checked = configData.batteryAlarmEnabled === 1;
    }
    if (batteryTypeSelect && configData.batteryType !== undefined) {
      batteryTypeSelect.value = configData.batteryType;
    }
    if (batteryCellsSelect && configData.batteryCells !== undefined) {
      batteryCellsSelect.value = configData.batteryCells;
    }
    if (lowBatteryAlarmPerCellInput && configData.lowBatteryAlarmPerCell !== undefined) {
      lowBatteryAlarmPerCellInput.value = configData.lowBatteryAlarmPerCell.toFixed(2);
      updateLowBatteryAlarmPerCell(configData.lowBatteryAlarmPerCell);
    }
    if (batteryVoltageDividerInput && configData.batteryVoltageDivider !== undefined) {
      batteryVoltageDividerInput.value = configData.batteryVoltageDivider.toFixed(1);
      updateBatteryVoltageDivider(configData.batteryVoltageDivider);
    }
    
    if (batterySection && batteryToggle) {
      batterySection.style.display = batteryToggle.checked ? "block" : "none";
    }

    // Load receiver radio setting
    const receiverRadioSelect = document.getElementById("receiverRadio");
    if (receiverRadioSelect && configData.receiverRadio !== undefined) {
      receiverRadioSelect.value = configData.receiverRadio;
    }
    loadEventMode(configData.eventMode);
    loadPracticeMode(configData.practiceMode);
    loadNetworkV25Fields(configData);
    loadC5Profiles(configData.c5Pilots || [], configData.c5Gain);
    if (c5ReceiverSelected()) c5RaceResync();
    toggleNovaFilterSection();

    // Load Novacore filter settings
    const filterFields = [
      { id: "novaFilterKalman", key: "novaFilterKalman", type: "toggle" },
      { id: "novaFilterMedian", key: "novaFilterMedian", type: "toggle" },
      { id: "novaFilterMA", key: "novaFilterMA", type: "toggle" },
      { id: "novaFilterEMA", key: "novaFilterEMA", type: "toggle" },
      { id: "novaFilterStepLimiter", key: "novaFilterStepLimiter", type: "toggle" },
      { id: "novaKalmanQ", key: "novaKalmanQ", type: "range", display: "novaKalmanQValue", fmt: function(v){ return (v/100).toFixed(1); } },
      { id: "novaEmaAlpha", key: "novaEmaAlpha", type: "range", display: "novaEmaAlphaValue", fmt: function(v){ return (v/100).toFixed(2); } },
      { id: "novaStepMax", key: "novaStepMax", type: "range", display: "novaStepMaxValue", fmt: function(v){ return v; } },
    ];
    filterFields.forEach(function(f) {
      var el = document.getElementById(f.id);
      if (!el || configData[f.key] === undefined) return;
      if (f.type === "toggle") {
        el.checked = configData[f.key] === 1;
      } else {
        el.value = configData[f.key];
        var disp = document.getElementById(f.display);
        if (disp) disp.textContent = f.fmt(configData[f.key]);
      }
    });
    toggleNovaFilterSection();

    updateSlaveModelUI();

    // Mark config as loaded so saves from calibration tab work
    markConfigLoaded();
  } catch (err) {
    // Surface any silent failure in the config-application block instead of
    // letting the async onload promise swallow it. The RSSI chart has already
    // been created above, so we still get a usable UI.
    console.error("[Script] onload config block failed:", err);
    markConfigLoaded();
  } finally {
    _refreshingFromDevice = false;
  }

  // If the catalogue arrived after the bounded wait, refresh the labels that
  // were built while it was still loading.
  if (!localeReady && i18n.ready) {
    i18n.ready.then(() => {
      const wasRefreshing = _refreshingFromDevice;
      _refreshingFromDevice = true;
      try {
        updateLapCounter();
        updateSlaveModelUI();
        if (maxLapsInput) updateMaxLaps(maxLapsInput, maxLapsInput.value);
        if (maxHeatTimeInput) updateMaxHeatTime(maxHeatTimeInput, maxHeatTimeInput.value);
        if (minLapInput) updateMinLap(minLapInput, minLapInput.value);
        renderSyncDevicesList();
      } finally {
        _refreshingFromDevice = wasRefreshing;
      }
    }).catch(() => {});
  }
}
onAppReady(initializeApp);

let batteryVoltageInterval = null;
let batteryAlarmActive = false;
let batteryAlarmDismissed = false;
let batteryAlarmDismissTime = 0;
const BATTERY_ALARM_HYSTERESIS = 0.1; // 0.1V hysteresis above threshold
const BATTERY_ALARM_DISMISS_DURATION = 30000; // 30 seconds in milliseconds

async function getBatteryVoltage() {
  // Only fetch if battery monitoring is enabled
  const batteryToggle = document.getElementById("batteryMonitorToggle");
  const batteryIndicator = document.getElementById("batteryIndicator");
  const batteryVoltageHeaderText = document.getElementById("batteryVoltageHeaderText");
  const batteryIcon = document.getElementById("batteryIcon");
  
  if (!batteryToggle || !batteryToggle.checked) {
    if (batteryVoltageDisplay) {
      batteryVoltageDisplay.innerText = "--";
      batteryVoltageDisplay.style.color = "";
    }
    // Hide battery indicator when monitoring disabled
    if (batteryIndicator) {
      batteryIndicator.style.display = "none";
    }
    return;
  }
  
  try {
    let configData = null;
    const resp = await fetch("/config");
    configData = await resp.json();

    if (configData && configData.batteryVoltage !== undefined) {
      const totalVoltage = configData.batteryVoltage;
      const batteryCells = configData.batteryCells || 4;
      const perCellVoltage = totalVoltage / batteryCells;
      const alarmThreshold = configData.lowBatteryAlarmPerCell || 3.5;
      const batteryAlarmEnabled = configData.batteryAlarmEnabled || 0;
      
      // Display format: "16.8V (4.2V/cell)"
      const displayText = totalVoltage.toFixed(1) + "V (" + perCellVoltage.toFixed(2) + "V/cell)";
      
      if (batteryVoltageDisplay) {
        batteryVoltageDisplay.innerText = displayText;
        
        // Color coding based on per-cell voltage vs alarm threshold
        if (batteryAlarmEnabled === 1 && perCellVoltage < alarmThreshold) {
          batteryVoltageDisplay.style.color = "#e74c3c"; // Red for low battery
        } else if (batteryAlarmEnabled === 1 && perCellVoltage < alarmThreshold + 0.1) {
          batteryVoltageDisplay.style.color = "#f39c12"; // Orange for warning
        } else {
          batteryVoltageDisplay.style.color = "#2ecc71"; // Green for good
        }
      }
      
      // Update battery indicator with appropriate SVG icon
      if (batteryIndicator && batteryVoltageHeaderText && batteryIcon) {
        batteryIndicator.style.display = "flex";
        batteryVoltageHeaderText.innerText = totalVoltage.toFixed(1) + "V";
        
        // Determine battery type voltage range
        const batteryType = configData.batteryType || 0; // 0=LiPo, 1=LiPoHV, 2=Li-Ion
        let maxVoltage, halfVoltage, criticalVoltage;
        
        if (batteryType === 0) { // LiPo
          maxVoltage = 4.2;
          halfVoltage = 3.7;
          criticalVoltage = alarmThreshold + 0.15;
        } else if (batteryType === 1) { // LiPoHV
          maxVoltage = 4.35;
          halfVoltage = 3.8;
          criticalVoltage = alarmThreshold + 0.15;
        } else { // Li-Ion
          maxVoltage = 4.2;
          halfVoltage = 3.6;
          criticalVoltage = alarmThreshold + 0.15;
        }
        
        // Switch battery icon based on voltage level
        if (perCellVoltage >= halfVoltage) {
          batteryIcon.src = "bat-full-svg.svg";
          batteryIcon.className = "battery-icon battery-full"; // Green for full charge
        } else if (perCellVoltage >= criticalVoltage) {
          batteryIcon.src = "bat-mid-svg.svg";
          batteryIcon.className = "battery-icon battery-mid"; // Yellow/Orange for half charge
        } else {
          batteryIcon.src = "bat-low-svg.svg";
          batteryIcon.className = "battery-icon battery-low"; // Red for critical
        }
      }
      
      // Alarm logic with hysteresis
      if (batteryAlarmEnabled === 1) {
        // Check if dismiss period has expired
        if (batteryAlarmDismissed && Date.now() > batteryAlarmDismissTime) {
          batteryAlarmDismissed = false;
        }
        
        if (!batteryAlarmActive && !batteryAlarmDismissed && perCellVoltage < alarmThreshold) {
          // Trigger alarm when below threshold
          triggerBatteryAlarm(displayText);
        } else if (batteryAlarmActive && perCellVoltage >= alarmThreshold + BATTERY_ALARM_HYSTERESIS) {
          // Clear alarm when voltage rises above threshold + hysteresis
          batteryAlarmDismissed = false;
          batteryAlarmDismissTime = 0;
        }
      }
    } else {
      if (batteryVoltageDisplay) {
        batteryVoltageDisplay.innerText = "--";
        batteryVoltageDisplay.style.color = "";
      }
      if (batteryIndicator) {
        batteryIndicator.style.display = "none";
      }
    }
  } catch (err) {
    // Silently fail - battery monitoring is optional
    if (batteryVoltageDisplay) {
      batteryVoltageDisplay.innerText = "--";
      batteryVoltageDisplay.style.color = "";
    }
    if (batteryIndicator) {
      batteryIndicator.style.display = "none";
    }
  }
}

// Trigger battery alarm
function triggerBatteryAlarm(voltageText) {
  batteryAlarmActive = true;
  const alarmModal = document.getElementById("lowBatteryAlarmModal");
  const alarmVoltageEl = document.getElementById("batteryAlarmVoltage");
  
  if (alarmModal && alarmVoltageEl) {
    // The modal starts with a translated placeholder; once a real reading is
    // written, drop the binding so a later translatePage() cannot replace it.
    alarmVoltageEl.removeAttribute("data-i18n");
    alarmVoltageEl.textContent = voltageText;
    alarmModal.style.display = "flex";
    
    // Play beep sound
    if (beepAudioContext) {
      beep(500, 800, "sine");
    }
    
    // Audio announcement
    if (audioEnabled && audioAnnouncer) {
      audioAnnouncer.speak(i18n.t("battery_alarm.critical"));
    }
  }
}

// Dismiss battery alarm
function dismissBatteryAlarm() {
  batteryAlarmActive = false;
  batteryAlarmDismissed = true;
  batteryAlarmDismissTime = Date.now() + BATTERY_ALARM_DISMISS_DURATION;
  const alarmModal = document.getElementById("lowBatteryAlarmModal");
  
  if (alarmModal) {
    alarmModal.style.display = "none";
  }
}

// Start battery voltage polling (will only run when enabled)
batteryVoltageInterval = setInterval(getBatteryVoltage, 2000);

function addRssiPoint() {
  if (!rssiChart) return; // Chart not initialized yet

  var calibVisible = calib.style.display != "none";
  var raceVisible = race.style.display != "none";
  var debugActive = debugMode && raceVisible && debugRssiChart;

  if (calibVisible || debugActive) {
    // Consume RSSI data from buffer
    if (rssiBuffer.length > 0) {
      rssiValue = parseInt(rssiBuffer.shift());
      if (crossing && rssiValue < exitRssi) {
        crossing = false;
      } else if (!crossing && rssiValue > enterRssi) {
        crossing = true;
      }
      maxRssiValue = Math.max(maxRssiValue, rssiValue);
      minRssiValue = Math.min(minRssiValue, rssiValue);
    }

    var now = Date.now();

    // Feed calibration chart (when visible)
    if (calibVisible) {
      rssiChart.start();
      rssiChart.options.horizontalLines = [
        { color: "hsl(8.2, 86.5%, 53.7%)", lineWidth: 1.7, value: enterRssi },
        { color: "hsl(25, 85%, 55%)", lineWidth: 1.7, value: exitRssi },
      ];
      rssiChart.options.maxValue = Math.max(maxRssiValue, enterRssi + 10);
      rssiChart.options.minValue = Math.max(0, Math.min(minRssiValue, exitRssi - 10));
      rssiSeries.append(now, rssiValue);
      if (crossing) {
        rssiCrossingSeries.append(now, 256);
      } else {
        rssiCrossingSeries.append(now, -10);
      }
    } else {
      rssiChart.stop();
    }

    // Feed debug overlay chart (when race tab visible + debug mode on)
    if (debugActive) {
      debugRssiSeries.append(now, rssiValue);
      if (crossing) {
        debugCrossingSeries.append(now, 256);
      } else {
        debugCrossingSeries.append(now, -10);
      }
      debugRssiChart.options.horizontalLines = [
        { color: "hsl(8.2, 86.5%, 53.7%)", lineWidth: 1.7, value: enterRssi },
        { color: "hsl(25, 85%, 55%)", lineWidth: 1.7, value: exitRssi },
      ];
      debugRssiChart.options.maxValue = Math.max(maxRssiValue, enterRssi + 10);
      debugRssiChart.options.minValue = Math.max(0, Math.min(minRssiValue, exitRssi - 10));
      // Update RSSI readout
      var dbgVal = document.getElementById("debugRssiValue");
      if (dbgVal) dbgVal.textContent = rssiValue > 0 ? rssiValue : "--";
    }
  } else {
    rssiChart.stop();
    maxRssiValue = enterRssi + 10;
    minRssiValue = exitRssi - 10;
  }
}

setInterval(addRssiPoint, 200);

function createRssiChart() {
  rssiChart = new SmoothieChart({
    responsive: true,
    millisPerPixel: 50,
    grid: {
      strokeStyle: "rgba(255,255,255,0.25)",
      sharpLines: true,
      verticalSections: 0,
      borderVisible: false,
    },
    labels: {
      precision: 0,
    },
    maxValue: 1,
    minValue: 0,
  });
  rssiChart.addTimeSeries(rssiSeries, {
    lineWidth: 1.7,
    strokeStyle: "hsl(214, 53%, 60%)",
    fillStyle: "hsla(214, 53%, 60%, 0.4)",
  });
  rssiChart.addTimeSeries(rssiCrossingSeries, {
    lineWidth: 1.7,
    strokeStyle: "none",
    fillStyle: "hsla(136, 71%, 70%, 0.3)",
  });
  rssiChart.streamTo(document.getElementById("rssiChart"), 200);

  // Create debug overlay chart
  createDebugRssiChart();
}

function createDebugRssiChart() {
  debugRssiChart = new SmoothieChart({
    responsive: true,
    millisPerPixel: 80,
    grid: {
      strokeStyle: "rgba(255,255,255,0.15)",
      sharpLines: true,
      verticalSections: 0,
      borderVisible: false,
    },
    labels: {
      precision: 0,
      fontSize: 9,
    },
    maxValue: 1,
    minValue: 0,
  });
  debugRssiChart.addTimeSeries(debugRssiSeries, {
    lineWidth: 1.2,
    strokeStyle: "hsl(214, 53%, 60%)",
    fillStyle: "hsla(214, 53%, 60%, 0.3)",
  });
  debugRssiChart.addTimeSeries(debugCrossingSeries, {
    lineWidth: 1,
    strokeStyle: "none",
    fillStyle: "hsla(136, 71%, 70%, 0.25)",
  });
  debugRssiChart.streamTo(document.getElementById("debugRssiChart"), 200);
}

function toggleNovaFilterSection() {
  var sel = document.getElementById("receiverRadio");
  var section = document.getElementById("novaFilterSection");
  if (!sel || !section) return;
  section.style.display = sel.value === "1" ? "block" : "none";
  var c5 = document.getElementById("c5PilotSection");
  if (c5) c5.style.display = sel.value === "2" ? "block" : "none";
  var c5Calib = document.getElementById("c5CalibrationSection");
  if (c5Calib) c5Calib.style.display = sel.value === "2" ? "block" : "none";
  if (sel.value === "2") {
    updateRaceSyncMode(3, true);
    if (typeof initSyncDevicesFromConfig === "function") initSyncDevicesFromConfig();
    if (typeof renderSyncDevicesList === "function") renderSyncDevicesList();
  } else if (raceSyncMode === 3) {
    updateRaceSyncMode(0, true);
    initSyncDevicesFromConfig();
    renderSyncDevicesList();
  }
  var legacyChannel = document.getElementById("legacyCalibrationChannelCard");
  if (legacyChannel) legacyChannel.style.display = sel.value === "2" ? "none" : "block";
  var legacyThresholds = document.getElementById("legacyCalibrationThresholdCard");
  if (legacyThresholds) legacyThresholds.style.display = sel.value === "2" ? "none" : "block";
  var legacyGraph = document.getElementById("legacyCalibrationGraphCard");
  if (legacyGraph) legacyGraph.style.display = sel.value === "2" ? "none" : "block";
  if (typeof C5UI !== "undefined") C5UI.setVisible(sel.value === "2");
  updateDebugOverlay();   // the overlay's chart depends on the receiver
  // Sync slider visibility with toggle state
  toggleNovaFilterSlider("kalman");
  toggleNovaFilterSlider("ema");
  toggleNovaFilterSlider("step");
}

// ESP32-C5 pilots, gain and thresholds live in data/c5-multipilot.js (the
// Calibration tab); these keep the rest of script.js unaware of its layout.
function loadC5Profiles(profiles, gain) {
  if (typeof C5UI !== "undefined") C5UI.load(profiles || [], gain);
}

function getC5ProfilesForSave() {
  return typeof C5UI !== "undefined" ? C5UI.getProfilesForSave() : undefined;
}

function getC5GainForSave() {
  return typeof C5UI !== "undefined" ? C5UI.getGain() : undefined;
}

function openC5Calibration() {
  if (typeof closeSettingsModal === "function") closeSettingsModal();
  const link = document.getElementById("nav-link-calib");
  if (link) link.click();
}

function restoreDefaultNovaFilters() {
  document.getElementById("novaFilterKalman").checked = true;
  document.getElementById("novaFilterMedian").checked = false;
  document.getElementById("novaFilterMA").checked = false;
  document.getElementById("novaFilterEMA").checked = false;
  document.getElementById("novaFilterStepLimiter").checked = true;
  document.getElementById("novaKalmanQ").value = 200;
  document.getElementById("novaKalmanQValue").textContent = "2.0";
  document.getElementById("novaEmaAlpha").value = 15;
  document.getElementById("novaEmaAlphaValue").textContent = "0.15";
  document.getElementById("novaStepMax").value = 20;
  document.getElementById("novaStepMaxValue").textContent = "20";
  toggleNovaFilterSlider("kalman");
  toggleNovaFilterSlider("ema");
  toggleNovaFilterSlider("step");
  autoSaveConfig();
}

function toggleNovaFilterSlider(filter) {
  var map = {
    kalman: { toggle: "novaFilterKalman", slider: "novaKalmanSlider" },
    ema: { toggle: "novaFilterEMA", slider: "novaEmaSlider" },
    step: { toggle: "novaFilterStepLimiter", slider: "novaStepSlider" },
  };
  var entry = map[filter];
  if (!entry) return;
  var tog = document.getElementById(entry.toggle);
  var slider = document.getElementById(entry.slider);
  if (tog && slider) {
    slider.style.display = tog.checked ? "block" : "none";
  }
}

function toggleDebugMode(enabled) {
  debugMode = enabled;
  localStorage.setItem('debugMode', enabled ? '1' : '0');
  updateDebugOverlay();
}

function updateDebugOverlay() {
  var overlay = document.getElementById("debugRssiOverlay");
  if (!overlay) return;
  var raceVisible = race.style.display != "none";
  // The C5 sends no single-channel RSSI; its overlay is the 8-pilot chart.
  var c5 = c5ReceiverSelected();
  document.getElementById("debugRssiChart").style.display = c5 ? "none" : "block";
  document.getElementById("debugC5Chart").style.display = c5 ? "block" : "none";
  overlay.style.width = c5 ? "460px" : "320px";
  overlay.style.height = c5 ? "220px" : "120px";
  if (debugMode && raceVisible) {
    overlay.style.display = "block";
    // Restore saved position (only if it's a valid, in-viewport numeric pair)
    var saved = localStorage.getItem('debugRssiPos');
    if (saved) {
      try {
        var pos = JSON.parse(saved);
        if (pos && typeof pos === 'object' &&
            Number.isFinite(pos.top) && Number.isFinite(pos.left)) {
          var w = overlay.offsetWidth || 320;
          var h = overlay.offsetHeight || 120;
          var maxLeft = Math.max(0, window.innerWidth - w);
          var maxTop = Math.max(0, window.innerHeight - h);
          var clampedLeft = Math.max(0, Math.min(pos.left, maxLeft));
          var clampedTop = Math.max(0, Math.min(pos.top, maxTop));
          overlay.style.top = clampedTop + 'px';
          overlay.style.left = clampedLeft + 'px';
          overlay.style.bottom = 'auto';
          overlay.style.right = 'auto';
        } else {
          // Corrupt entry - nuke it so we fall back to the default bottom/right anchor
          localStorage.removeItem('debugRssiPos');
        }
      } catch(e) {
        localStorage.removeItem('debugRssiPos');
      }
    }
    if (debugRssiChart && !c5) debugRssiChart.start();
    // Ensure RSSI streaming is active
    if (!rssiSending) startRssiStreaming();
  } else {
    overlay.style.display = "none";
    if (debugRssiChart) debugRssiChart.stop();
  }
}

// --- Debug RSSI Overlay Drag ---
(function() {
  var dragHandle, overlay, offsetX, offsetY, dragging = false, moved = false;

  function persistPosition() {
    // Only persist if the overlay was actually dragged to new coordinates.
    // Guards against click-only interactions poisoning localStorage with NaN.
    if (!overlay || !moved) return;
    var top = parseInt(overlay.style.top, 10);
    var left = parseInt(overlay.style.left, 10);
    if (!Number.isFinite(top) || !Number.isFinite(left)) return;
    localStorage.setItem('debugRssiPos', JSON.stringify({ top: top, left: left }));
  }

  function onMouseDown(e) {
    if (e.button !== 0) return;
    overlay = document.getElementById('debugRssiOverlay');
    if (!overlay) return;
    dragging = true;
    moved = false;
    var rect = overlay.getBoundingClientRect();
    offsetX = e.clientX - rect.left;
    offsetY = e.clientY - rect.top;
    dragHandle.style.cursor = 'grabbing';
    e.preventDefault();
  }

  function onMouseMove(e) {
    if (!dragging) return;
    var newLeft = e.clientX - offsetX;
    var newTop = e.clientY - offsetY;
    // Clamp to viewport
    var w = overlay.offsetWidth, h = overlay.offsetHeight;
    newLeft = Math.max(0, Math.min(newLeft, window.innerWidth - w));
    newTop = Math.max(0, Math.min(newTop, window.innerHeight - h));
    overlay.style.left = newLeft + 'px';
    overlay.style.top = newTop + 'px';
    overlay.style.bottom = 'auto';
    overlay.style.right = 'auto';
    moved = true;
  }

  function onMouseUp() {
    if (!dragging) return;
    dragging = false;
    dragHandle.style.cursor = 'grab';
    persistPosition();
    moved = false;
  }

  // Touch support
  function onTouchStart(e) {
    var t = e.touches[0];
    overlay = document.getElementById('debugRssiOverlay');
    if (!overlay) return;
    dragging = true;
    moved = false;
    var rect = overlay.getBoundingClientRect();
    offsetX = t.clientX - rect.left;
    offsetY = t.clientY - rect.top;
    e.preventDefault();
  }

  function onTouchMove(e) {
    if (!dragging) return;
    var t = e.touches[0];
    var newLeft = t.clientX - offsetX;
    var newTop = t.clientY - offsetY;
    var w = overlay.offsetWidth, h = overlay.offsetHeight;
    newLeft = Math.max(0, Math.min(newLeft, window.innerWidth - w));
    newTop = Math.max(0, Math.min(newTop, window.innerHeight - h));
    overlay.style.left = newLeft + 'px';
    overlay.style.top = newTop + 'px';
    overlay.style.bottom = 'auto';
    overlay.style.right = 'auto';
    moved = true;
    e.preventDefault();
  }

  function onTouchEnd() {
    if (!dragging) return;
    dragging = false;
    persistPosition();
    moved = false;
  }

  dragHandle = document.getElementById('debugRssiDragHandle');
  if (dragHandle) {
    dragHandle.addEventListener('mousedown', onMouseDown);
    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseup', onMouseUp);
    dragHandle.addEventListener('touchstart', onTouchStart, { passive: false });
    document.addEventListener('touchmove', onTouchMove, { passive: false });
    document.addEventListener('touchend', onTouchEnd);
  }
})();

function startRssiStreaming() {
  if (rssiSending) return;
  fetch("/timer/rssiStart", { method: "POST", headers: { Accept: "application/json", "Content-Type": "application/json" } })
    .then(function(r) { if (r.ok) rssiSending = true; });
}

function stopRssiStreaming() {
  if (!rssiSending) return;
  fetch("/timer/rssiStop", { method: "POST", headers: { Accept: "application/json", "Content-Type": "application/json" } })
    .then(function(r) { if (r.ok) rssiSending = false; });
}
function updateRaceNotesIndicator() {
  if (!raceNotesIndicator || !raceNotesInput) return;
  const hasNotes = raceNotesInput.value.trim().length > 0;
  raceNotesIndicator.style.display = hasNotes ? "inline-flex" : "none";
}

function syncOpenRaceNotesOnRaceEndToggle() {
  const notesToggle = document.getElementById("openRaceNotesOnRaceEnd");
  if (notesToggle) {
    notesToggle.checked = openRaceNotesOnRaceEnd;
  }
}

function toggleOpenRaceNotesOnRaceEnd(enabled) {
  openRaceNotesOnRaceEnd = !!enabled;
  localStorage.setItem("openRaceNotesOnRaceEnd", openRaceNotesOnRaceEnd ? "1" : "0");
  syncOpenRaceNotesOnRaceEndToggle();
}

// Race Notes button on the Race tab, shown unless turned off on this device.
function toggleShowRaceNotesButton(show) {
  localStorage.setItem("showRaceNotesButton", show ? "1" : "0");
  applyRaceNotesButton();
}

function applyRaceNotesButton() {
  const show = localStorage.getItem("showRaceNotesButton") !== "0";
  const btn = document.getElementById("raceNotesButton");
  if (btn) btn.style.display = show ? "" : "none";
  const toggle = document.getElementById("showRaceNotesButton");
  if (toggle) toggle.checked = show;
}

function updateSavedRaceNotes(timestamp, notes) {
  const existingRace = raceHistoryData.find((race) => race.timestamp === timestamp) || {};
  const formData = new URLSearchParams();
  formData.append("timestamp", String(timestamp));
  formData.append("name", existingRace.name || "");
  formData.append("tag", existingRace.tag || "");
  formData.append("notes", notes);
  if (typeof existingRace.totalDistance === "number") {
    formData.append("totalDistance", existingRace.totalDistance);
  }
  return fetch("/races/update", {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: formData,
  })
    .then((response) => response.json())
    .then((data) => {
      if (!data || data.status !== "OK") {
        throw new Error("Race update failed");
      }
      return true;
    });
}

function saveRaceNotes() {
  if (!raceNotesInput) {
    closeRaceNotesModal();
    return;
  }

  const notes = raceNotesInput.value.trim();
  updateRaceNotesIndicator();

  const raceInProgress = stopRaceButton && !stopRaceButton.disabled;
  if (raceInProgress) {
    closeRaceNotesModal();
    return;
  }

  const timestampPromise = currentRaceSessionTimestamp ? Promise.resolve(currentRaceSessionTimestamp) : pendingRaceSavePromise;
  if (!timestampPromise) {
    closeRaceNotesModal();
    return;
  }

  timestampPromise
    .then((timestamp) => {
      if (!timestamp) {
        return false;
      }
      return updateSavedRaceNotes(timestamp, notes);
    })
    .then((saved) => {
      if (saved) {
        loadRaceHistory();
      }
      closeRaceNotesModal();
    })
    .catch((error) => {
      console.error("Error saving race notes:", error);
      alert(i18n.t("messages.race_update_error"));
    });
}

function openRaceNotesModal() {
  const modal = document.getElementById("raceNotesModal");
  if (!modal) return;
  modal.classList.add("active");
  if (raceNotesInput) {
    setTimeout(() => raceNotesInput.focus(), 50);
  }
}

function closeRaceNotesModal() {
  const modal = document.getElementById("raceNotesModal");
  if (!modal) return;
  modal.classList.remove("active");
}

if (raceNotesInput) {
  raceNotesInput.addEventListener("input", updateRaceNotesIndicator);
}

function openTab(evt, tabName) {
  // Declare all variables
  var i, tabcontent, tablinks;

  // Get all elements with class="tabcontent" and hide them
  tabcontent = document.getElementsByClassName("tabcontent");
  for (i = 0; i < tabcontent.length; i++) {
    tabcontent[i].style.display = "none";
  }

  // Get all elements with class="tablinks" and remove the class "active"
  tablinks = document.getElementsByClassName("tablinks");
  for (i = 0; i < tablinks.length; i++) {
    tablinks[i].className = tablinks[i].className.replace(" active", "");
  }

  // Show the current tab, and add an "active" class to the button that opened the tab
  document.getElementById(tabName).style.display = "block";
  evt.currentTarget.className += " active";

  // Refresh config from device when opening config or calib tabs
  // This ensures touchscreen-set values are always reflected in the web UI
  if (tabName === "config" || tabName === "calib") {
    refreshConfigFromDevice();
  }

  // Start/stop RSSI streaming based on tab and debug mode
  if (tabName === "calib" || (tabName === "race" && debugMode)) {
    startRssiStreaming();
  } else if (rssiSending && !(tabName === "race" && debugMode)) {
    // Only stop if not needed by debug overlay on race tab
    var needsRssi = (debugMode && document.getElementById("race").style.display != "none");
    if (!needsRssi) stopRssiStreaming();
  }

  // Update debug overlay visibility
  updateDebugOverlay();

  // Notes modal only applies to race tab
  if (tabName !== "race") {
    closeRaceNotesModal();
  }

  if (tabName === "raceEvent" && typeof RaceEvent !== "undefined") {
    RaceEvent.show();
  }

  // Load race history when opening history tab
  if (tabName === "history") {
    // Close any open race details to ensure clean state
    closeRaceDetails();
    // Small delay to ensure DOM is ready after tab switch
    setTimeout(() => {
      loadRaceHistory();
    }, 50);
  }
}

// The highlighted nav tab follows whichever page is showing, so code that
// shows a page directly (startup does for Race) can never leave the wrong
// tab lit or none at all.
const NAV_LINK_FOR_TAB = { race: "nav-link-race", raceEvent: "nav-link-event", history: "nav-link-history", calib: "nav-link-calib" };
function syncNavHighlight() {
  const shown = [...document.getElementsByClassName("tabcontent")].find((t) => t.style.display !== "none");
  const linkId = shown && NAV_LINK_FOR_TAB[shown.id];
  if (!linkId) return;
  for (const link of document.getElementsByClassName("tablinks")) link.classList.toggle("active", link.id === linkId);
}
(() => {
  const observer = new MutationObserver(syncNavHighlight);
  for (const panel of document.getElementsByClassName("tabcontent")) observer.observe(panel, { attributes: true, attributeFilter: ["style"] });
  syncNavHighlight();
})();

function updateEnterRssi(obj, value) {
  enterRssi = parseInt(value);
  enterRssiSpan.textContent = enterRssi;
  if (enterRssi <= exitRssi) {
    exitRssi = Math.max(50, enterRssi - 1);
    exitRssiInput.value = exitRssi;
    exitRssiSpan.textContent = exitRssi;
  }
  // No save here - the user must press "Save Thresholds" to persist + broadcast.
}

function updateExitRssi(obj, value) {
  exitRssi = parseInt(value);
  exitRssiSpan.textContent = exitRssi;
  if (exitRssi >= enterRssi) {
    enterRssi = Math.min(255, exitRssi + 1);
    enterRssiInput.value = enterRssi;
    enterRssiSpan.textContent = enterRssi;
  }
  // No save here - the user must press "Save Thresholds" to persist + broadcast.
}


// Debounced auto-save to prevent excessive API calls
let saveTimeout = null;

// What the gate is known to hold, in the shape readConfigForm() returns. Saves
// send only the fields this page changed: the form also carries every other
// setting as it was when the page loaded, and posting those would undo changes
// made since from another phone, the LCD or an event.
let gateConfig = null;
let configSaveInFlight = Promise.resolve();

const sameConfigValue = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// Runs a function that writes the gate's settings into the form, and records
// the fields it changed as saved. A field it leaves alone keeps its unsaved edit.
function loadFormFromGate(apply) {
  if (!gateConfig) {   // The page is still loading; markConfigLoaded() follows
    apply();
    return;
  }
  const before = readConfigForm();
  try {
    apply();
  } finally {
    const after = readConfigForm();
    for (const key of Object.keys(after)) {
      if (!sameConfigValue(before[key], after[key])) gateConfig[key] = after[key];
    }
  }
}

// From here on the form shows the gate's settings and saves are allowed. If
// the settings could not be read, it shows defaults, which are never sent.
function markConfigLoaded() {
  gateConfig = readConfigForm();
  configLoaded = true;
}

// For controls that post their own field instead of going through saveConfig().
function noteConfigSaved(fields) {
  if (gateConfig) Object.assign(gateConfig, fields);
}

// A settings change waits a second before it is sent. Reading the gate's
// settings into the form inside that second would lose it, so send it first.
async function flushPendingConfigSave() {
  const pending = saveTimeout !== null;
  clearTimeout(saveTimeout);
  saveTimeout = null;
  if (pending && configLoaded) {
    await saveConfig().catch(error => console.error("Configuration save failed:", error));
  }
  await configSaveInFlight;
}
function autoSaveConfig() {
  if (_refreshingFromDevice) return; // Suppress saves during device-initiated refresh
  clearTimeout(saveTimeout);
  saveTimeout = setTimeout(() => {
    saveTimeout = null;
    saveConfig().catch(error => console.error("Configuration save failed:", error));
  }, 1000); // Wait 1 second after last change before saving
}

// Every setting on the page, as the gate's /config expects it.
function readConfigForm() {
  // Get pilot settings
  const callsignInput = document.getElementById("pcallsign");
  const phoneticInput = document.getElementById("pphonetic");
  const colorInput = document.getElementById("pilotColor");
  const themeSelect = document.getElementById("themeSelect");
  const voiceSelect = document.getElementById("voiceSelect");
  const lapFormatSelect = document.getElementById("lapFormatSelect");
  const normalizedSelectedVoice = normalizeVoiceSelectionValue(
    voiceSelect ? voiceSelect.value : selectedVoice
  );
  selectedVoice = normalizedSelectedVoice;
  if (voiceSelect) voiceSelect.value = normalizedSelectedVoice;

  // Convert hex color to integer
  let pilotColorInt = 0x0080ff; // default
  if (colorInput && colorInput.value) {
    pilotColorInt = parseInt(colorInput.value.replace("#", ""), 16);
  }

  // Save all settings to device
  const receiverRadioSelect = document.getElementById("receiverRadio");
  
  // Save band and channel indices along with frequency for accurate restoration
  // Get the actual band index from the dataset. With both selectors empty there
  // is nothing to say about the channel, so the fields stay undefined (not sent).
  let selectedBandIndex;
  let selectedChannelIndex;
  if (bandSelect && bandSelect.selectedIndex !== -1) {
    const selectedOption = bandSelect.options[bandSelect.selectedIndex];
    if (selectedOption && selectedOption.dataset.bandIndex) {
      selectedBandIndex = parseInt(selectedOption.dataset.bandIndex);
    }
    selectedChannelIndex = channelSelect ? channelSelect.selectedIndex : 0;
  } else if (calibBandSelect && calibBandSelect.selectedIndex !== -1) {
    // Fallback: bandSelect is in an invalid state (e.g. was corrupted by a stale
    // openSettingsModal fetch). Use calibBandSelect which is always reliable.
    const calibOption = calibBandSelect.options[calibBandSelect.selectedIndex];
    if (calibOption && calibOption.dataset.bandIndex) {
      selectedBandIndex = parseInt(calibOption.dataset.bandIndex);
    }
    selectedChannelIndex = calibChannelSelect ? calibChannelSelect.selectedIndex : 0;
  }
  
  // Get battery settings
  const batteryTypeSelect = document.getElementById("batteryType");
  const batteryCellsSelect = document.getElementById("batteryCells");
  const lowBatteryAlarmPerCellInput = document.getElementById("lowBatteryAlarmPerCell");
  const batteryMonitorToggle = document.getElementById("batteryMonitorToggle");
  const batteryVoltageDividerInput = document.getElementById("batteryVoltageDivider");
  
  const configData = {
    freq: selectedBandIndex === undefined ? undefined : frequency,
    bandIndex: selectedBandIndex,
    channelIndex: selectedChannelIndex,
    minLap: Math.round(minLapInput.value * 10),  // 4.1 * 10 is 40.99...
    alarm: 0,  // Legacy alarm field (no longer used)
    anType: announcerSelect.selectedIndex,
    anRate: Math.round(announcerRate * 10),
    beepVolume: (function() {
      const el = document.getElementById("beepVolume");
      const v = el ? parseInt(el.value, 10) : Math.round(beepVolume * 100);
      return Number.isFinite(v) ? Math.max(0, Math.min(100, v)) : 100;
    })(),
    enterRssi: enterRssi,
    exitRssi: exitRssi,
    maxLaps: maxLaps,
    maxHeatTime30s: maxHeatTime30s,
    finishGraceS: finishGraceS,
    receiverRadio: receiverRadioSelect ? parseInt(receiverRadioSelect.value) : 0,
    eventMode: document.getElementById("eventMode")?.checked ? 1 : 0,
    practiceMode: document.getElementById("practiceMode")?.checked ? 1 : 0,
    gateName: (document.getElementById("gateName")?.value || "").trim(),
    ethStaticEnabled: document.getElementById("ethStaticEnabled")?.checked ? 1 : 0,
    ethIp: (document.getElementById("ethIp")?.value || "192.168.8.1").trim(),
    ethSubnet: (document.getElementById("ethSubnet")?.value || "255.255.255.0").trim(),
    ethGateway: (document.getElementById("ethGateway")?.value || "0.0.0.0").trim(),
    ethDns: (document.getElementById("ethDns")?.value || "0.0.0.0").trim(),
    ethDhcpTimeoutSec: Math.max(5, Math.min(120, parseInt(document.getElementById("ethDhcpTimeoutSec")?.value || "45", 10) || 45)),
    c5Gain: getC5GainForSave(),
    c5Pilots: getC5ProfilesForSave(),
    novaFilterKalman: document.getElementById("novaFilterKalman") ? (document.getElementById("novaFilterKalman").checked ? 1 : 0) : 1,
    novaFilterMedian: document.getElementById("novaFilterMedian") ? (document.getElementById("novaFilterMedian").checked ? 1 : 0) : 0,
    novaFilterMA: document.getElementById("novaFilterMA") ? (document.getElementById("novaFilterMA").checked ? 1 : 0) : 0,
    novaFilterEMA: document.getElementById("novaFilterEMA") ? (document.getElementById("novaFilterEMA").checked ? 1 : 0) : 0,
    novaFilterStepLimiter: document.getElementById("novaFilterStepLimiter") ? (document.getElementById("novaFilterStepLimiter").checked ? 1 : 0) : 1,
    novaKalmanQ: parseInt(document.getElementById("novaKalmanQ")?.value || 200),
    novaEmaAlpha: parseInt(document.getElementById("novaEmaAlpha")?.value || 15),
    novaStepMax: parseInt(document.getElementById("novaStepMax")?.value || 20),
    name: pilotNameInput.value,
    pilotCallsign: callsignInput ? callsignInput.value : "",
    pilotPhonetic: phoneticInput ? phoneticInput.value : "",
    pilotColor: pilotColorInt,
    theme: themeSelect ? themeSelect.value : "oceanic",
    selectedVoice: normalizedSelectedVoice,
    lapFormat: lapFormatSelect ? lapFormatSelect.value : (lapFormat === "timeonly" ? "timeonly" : "laptime"),
    lapPrefix: (function() {
      const el = document.getElementById("lapPrefixSelect");
      const v = el ? parseInt(el.value, 10) : Number(lapPrefix);
      return Number.isFinite(v) && v >= 0 && v <= 3 ? v : 1;
    })(),
    wifiPolicy: changedWifiProfile(),
    wifiRegion: changedWifiRegion(),
    ssid: ssidInput.value,
    pwd: pwdInput.value,
    batteryType: batteryTypeSelect ? parseInt(batteryTypeSelect.value) : 0,
    batteryCells: batteryCellsSelect ? parseInt(batteryCellsSelect.value) : 4,
    lowBatteryAlarmPerCell: lowBatteryAlarmPerCellInput ? parseFloat(lowBatteryAlarmPerCellInput.value) : 3.5,
    batteryAlarmEnabled: batteryMonitorToggle ? (batteryMonitorToggle.checked ? 1 : 0) : 0,
    batteryVoltageDivider: batteryVoltageDividerInput ? parseFloat(batteryVoltageDividerInput.value) : 2.0,
    timerNumber: timerNumber,
    raceSyncMode: raceSyncMode,
    syncedTimers: syncedTimers,
    masterHostname: masterHostname,
    speakerEnabled: document.getElementById("speakerEnabled") ? (document.getElementById("speakerEnabled").checked ? 1 : 0) : 1,
    ledCount: (function() {
      var el = document.getElementById("ledCount");
      if (!el) return undefined;
      var v = parseInt(el.value, 10);
      return Number.isFinite(v) && v >= 1 && v <= 64 ? v : undefined;
    })(),
    raceCountdownMode: (function() {
      var el = document.getElementById("raceCountdownMode");
      if (!el) return raceCountdownMode;
      var v = parseInt(el.value);
      return v === 0 ? 0 : 1;
    })(),
  };
  // A copy, so later edits to the live lists do not change what was read.
  if (configData.syncedTimers) configData.syncedTimers = [...configData.syncedTimers];
  return configData;
}

async function saveConfig() {
  // Don't save until initial config has been loaded from device
  if (!configLoaded || !gateConfig) {
    console.log("[Config] Skipping save - config not yet loaded from device");
    throw new Error("Configuration has not loaded yet");
  }

  const form = readConfigForm();
  const configData = {};
  for (const key of Object.keys(form)) {
    if (form[key] === undefined) continue;
    // The Wi-Fi power and region fields are only filled in when they changed.
    const changed = key === "wifiPolicy" || key === "wifiRegion" || !sameConfigValue(form[key], gateConfig[key]);
    if (changed) configData[key] = form[key];
  }
  // The gate reads the frequency and its band and channel as one choice, and
  // checks Exit against Enter.
  for (const group of [["freq", "bandIndex", "channelIndex"], ["enterRssi", "exitRssi"]]) {
    if (group.some((key) => key in configData)) group.forEach((key) => { configData[key] = form[key]; });
  }
  if (Object.keys(configData).length === 0) return { status: "OK" };

  const save = postConfig(configData);
  configSaveInFlight = save.catch(() => {});
  return save;
}

function postConfig(configData) {
  return fetch("/config", {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
    },
    body: JSON.stringify(configData),
  })
    .then(async response => {
      const data = await response.json();
      if (!response.ok || data.status === "ERROR") throw new Error(data.message || "Configuration save failed");
      if (configData.wifiPolicy !== undefined) {
        document.getElementById("wifiProfile").dataset.savedPolicy = String(configData.wifiPolicy);
      }
      if (configData.wifiRegion !== undefined) {
        document.getElementById("wifiRegion").dataset.savedRegion = configData.wifiRegion;
      }
      // Later edits still differ from what was sent, so they stay unsaved.
      noteConfigSaved(configData);
      return data;
    });
}

// Populate band selector based on selected system
function populateBandsBySystem(system, targetBandSelect, maintainSelection = false) {
  if (!targetBandSelect) return;
  
  const previousValue = targetBandSelect.value;
  const filteredBands = bandDefinitions.filter(b => b.system === system);
  
  targetBandSelect.innerHTML = '';
  filteredBands.forEach(band => {
    const option = document.createElement('option');
    option.value = band.value;
    option.textContent = band.label;
    option.dataset.bandIndex = band.index;
    targetBandSelect.appendChild(option);
  });
  
  // Try to maintain previous selection if possible
  if (maintainSelection && previousValue) {
    const matchingOption = Array.from(targetBandSelect.options).find(opt => opt.value === previousValue);
    if (matchingOption) {
      targetBandSelect.value = previousValue;
    }
  }
  
  // If no selection or couldn't maintain, select first option
  if (targetBandSelect.selectedIndex === -1 && targetBandSelect.options.length > 0) {
    targetBandSelect.selectedIndex = 0;
  }
  
  updateChannelAvailability(targetBandSelect);
}

// Update channel selector based on selected band (disable unused channels)
function updateChannelAvailability(targetBandSelect) {
  // Determine which channel selector to use
  let targetChannelSelect;
  if (targetBandSelect && targetBandSelect.id === 'bandSelect') {
    targetChannelSelect = document.getElementById('channelSelect');
  } else if (targetBandSelect && targetBandSelect.id === 'calibBandSelect') {
    targetChannelSelect = document.getElementById('calibChannelSelect');
  }
  
  if (!targetChannelSelect || !targetBandSelect || targetBandSelect.selectedIndex === -1) return;
  
  const selectedOption = targetBandSelect.options[targetBandSelect.selectedIndex];
  if (!selectedOption) return;
  
  const bandIndex = parseInt(selectedOption.dataset.bandIndex);
  const frequencies = freqLookup[bandIndex];
  
  // Enable/disable channels based on whether they have non-zero frequencies
  for (let i = 0; i < targetChannelSelect.options.length; i++) {
    if (i < frequencies.length && frequencies[i] > 0) {
      targetChannelSelect.options[i].disabled = false;
    } else {
      targetChannelSelect.options[i].disabled = true;
    }
  }
  
  // If current selection is disabled, select first available channel
  if (targetChannelSelect.options[targetChannelSelect.selectedIndex]?.disabled) {
    for (let i = 0; i < targetChannelSelect.options.length; i++) {
      if (!targetChannelSelect.options[i].disabled) {
        targetChannelSelect.selectedIndex = i;
        break;
      }
    }
  }
}

// Handle system selection change (settings)
function onSystemChange() {
  if (!systemSelect) return;
  currentSystem = systemSelect.value;
  populateBandsBySystem(currentSystem, bandSelect);
  
  // Sync to calibration
  if (calibSystemSelect) {
    calibSystemSelect.value = currentSystem;
    populateBandsBySystem(currentSystem, calibBandSelect);
  }
  
  populateFreqOutput();
  autoSaveConfig();
}

// Handle system selection change (calibration)
function onCalibSystemChange() {
  if (!calibSystemSelect) return;
  currentSystem = calibSystemSelect.value;
  populateBandsBySystem(currentSystem, calibBandSelect);
  
  // Sync to settings
  if (systemSelect) {
    systemSelect.value = currentSystem;
    populateBandsBySystem(currentSystem, bandSelect);
  }
  
  populateCalibFreqOutput();
  autoSaveConfig();
}

// Handle band selection change - update channels
function onBandChange() {
  updateChannelAvailability(bandSelect);
  populateFreqOutput();
  syncSettingsToCalib();
  autoSaveConfig();
}

function onCalibBandChange() {
  updateChannelAvailability(calibBandSelect);
  populateCalibFreqOutput();
  autoSaveConfig();
}

function populateFreqOutput() {
  if (!bandSelect || bandSelect.selectedIndex === -1) return;
  const selectedOption = bandSelect.options[bandSelect.selectedIndex];
  if (!selectedOption) return;
  
  const bandIndex = parseInt(selectedOption.dataset.bandIndex);
  const band = selectedOption.value;
  const chan = channelSelect.options[channelSelect.selectedIndex].value;
  frequency = freqLookup[bandIndex][channelSelect.selectedIndex];
  freqOutput.textContent = band + chan + " " + frequency;
}

function populateCalibFreqOutput() {
  if (!calibBandSelect || !calibChannelSelect || !calibFreqOutput) return;
  if (calibBandSelect.selectedIndex === -1) return;
  
  const selectedOption = calibBandSelect.options[calibBandSelect.selectedIndex];
  if (!selectedOption) return;
  
  const bandIndex = parseInt(selectedOption.dataset.bandIndex);
  const band = selectedOption.value;
  const chan = calibChannelSelect.options[calibChannelSelect.selectedIndex].value;
  frequency = freqLookup[bandIndex][calibChannelSelect.selectedIndex];
  calibFreqOutput.textContent = band + chan + " " + frequency + "MHz";
  
  // Sync to settings (without triggering another update)
  if (systemSelect && bandSelect && channelSelect) {
    // Ensure settings system matches calib system
    if (systemSelect.value !== currentSystem) {
      systemSelect.value = currentSystem;
      populateBandsBySystem(currentSystem, bandSelect);
    }
    
    // Sync band and channel by index (both selects have the same options in the same order)
    bandSelect.selectedIndex = calibBandSelect.selectedIndex;
    channelSelect.selectedIndex = calibChannelSelect.selectedIndex;
    updateChannelAvailability(bandSelect);
    populateFreqOutput();
  }
}

// Sync settings band/channel changes to calibration tab
function syncSettingsToCalib() {
  if (!bandSelect || !calibBandSelect) return;
  
  // Sync system first
  if (systemSelect && calibSystemSelect) {
    calibSystemSelect.value = systemSelect.value;
  }
  
  // Sync band and channel by index (both selects have the same options in the same order)
  calibBandSelect.selectedIndex = bandSelect.selectedIndex;
  updateChannelAvailability(calibBandSelect);
  
  // Sync channel
  if (calibChannelSelect && channelSelect) {
    calibChannelSelect.selectedIndex = channelSelect.selectedIndex;
  }
}

// Initialize event listeners after DOM is ready
function initializeBandSelectors() {
  // System selector event listeners
  if (systemSelect) {
    systemSelect.addEventListener("change", onSystemChange);
  }
  if (calibSystemSelect) {
    calibSystemSelect.addEventListener("change", onCalibSystemChange);
  }

  // Band/channel selector event listeners
  if (bandSelect) {
    bandSelect.addEventListener("change", onBandChange);
  }
  if (channelSelect) {
    channelSelect.addEventListener("change", function() {
      populateFreqOutput();
      syncSettingsToCalib();
      autoSaveConfig();
    });
  }

  // Calibration tab band/channel change handlers
  if (calibBandSelect) {
    calibBandSelect.addEventListener("change", onCalibBandChange);
  }
  if (calibChannelSelect) {
    calibChannelSelect.addEventListener("change", function() {
      populateCalibFreqOutput();
      autoSaveConfig();
    });
  }
}

// Call initialization when script loads
initializeBandSelectors();

// Refresh band/channel/frequency from device config (called on SSE configUpdated and tab switch)
async function refreshConfigFromDevice() {
  await flushPendingConfigSave();
  _refreshingFromDevice = true;
  try {
    let configData;
    const response = await fetch("/config");
    configData = await response.json();
    loadFormFromGate(() => applyLiveConfig(configData));
    
    console.log("[Config] Refreshed from device: band=" + configData.bandIndex + " ch=" + configData.channelIndex + " freq=" + configData.freq);
  } catch (err) {
    console.error("[Config] Failed to refresh from device:", err);
  } finally {
    _refreshingFromDevice = false;
  }
}

// The settings that other clients, the LCD and events change while a page is open.
function applyLiveConfig(configData) {
  // Device is authoritative for system/band/channel + frequency; write
  // them straight into the UI via the shared applier. Any unsaved local
  // selector tweak is expected to be overwritten - user saves to make
  // their change win.
  applyBandChannelToUI(configData);

  // Device is the source of truth; write the fetched thresholds straight
  // into the UI. Any local drag that hasn't been saved is expected to be
  // overwritten - user must click Save Thresholds to make their change win.
  applyThresholdsToUI(configData);
  // Receiver type and the C5 pilots, so a page that stays open shows what
  // the device has (the C5 panel keeps its own edits until they're saved).
  const receiverRadioSelect = document.getElementById("receiverRadio");
  if (receiverRadioSelect && configData.receiverRadio !== undefined &&
      String(configData.receiverRadio) !== receiverRadioSelect.value) {
    receiverRadioSelect.value = configData.receiverRadio;
    toggleNovaFilterSection();
  }
  loadEventMode(configData.eventMode);
  loadPracticeMode(configData.practiceMode);
  loadNetworkV25Fields(configData);
  if (configData.c5Pilots && typeof C5UI !== "undefined" && !/^(pending|saving)$/.test(C5UI.saveState())) {
    loadC5Profiles(configData.c5Pilots, configData.c5Gain);
    if (!raceRunning && !c5Race.active) renderUnifiedRaceView();
  }
  if (configData.raceCountdownMode !== undefined) {
    raceCountdownMode = parseInt(configData.raceCountdownMode) === 0 ? 0 : 1;
    const rcEl = document.getElementById("raceCountdownMode");
    if (rcEl) rcEl.value = String(raceCountdownMode);
  }
  if (configData.finishGraceS !== undefined) loadFinishGrace(configData.finishGraceS);
  if (configData.maxHeatTime30s !== undefined && maxHeatTimeInput) {
    maxHeatTimeInput.value = configData.maxHeatTime30s;
    updateMaxHeatTime(maxHeatTimeInput, maxHeatTimeInput.value);
  }
  if (configData.maxLaps !== undefined && maxLapsInput) {
    maxLapsInput.value = configData.maxLaps;
    updateMaxLaps(maxLapsInput, maxLapsInput.value);
  }
}

// Add auto-save listeners for other inputs
if (announcerSelect) {
  announcerSelect.addEventListener("change", autoSaveConfig);
}
["announcerBeepEveryLap", "announcerWithLapTime", "announcerGate1Beep"].forEach((id) => {
  const box = document.getElementById(id);
  if (!box) return;
  box.checked = localStorage.getItem(id) === "1";
  box.addEventListener("change", () => localStorage.setItem(id, box.checked ? "1" : "0"));
});
const browserBeepStyleSelect = document.getElementById("browserBeepStyle");
if (browserBeepStyleSelect) {
  const saved = localStorage.getItem("browserBeepStyle") || "classic";
  browserBeepStyleSelect.value = ["classic", "soft", "high", "low", "double", "muted"].includes(saved) ? saved : "classic";
  browserBeepStyleSelect.addEventListener("change", () => {
    localStorage.setItem("browserBeepStyle", browserBeepStyleSelect.value);
  });
}
if (pilotNameInput) {
  pilotNameInput.addEventListener("input", autoSaveConfig);
}
const callsignInput = document.getElementById("pcallsign");
if (callsignInput) {
  callsignInput.addEventListener("input", autoSaveConfig);
}
const phoneticInput = document.getElementById("pphonetic");
if (phoneticInput) {
  phoneticInput.addEventListener("input", autoSaveConfig);
}
const colorInput = document.getElementById("pilotColor");
if (colorInput) {
  colorInput.addEventListener("change", autoSaveConfig);
}
const batteryToggle = document.getElementById("batteryMonitorToggle");
if (batteryToggle) {
  batteryToggle.addEventListener("change", autoSaveConfig);
}

function updateAnnouncerRate(obj, value) {
  announcerRate = parseFloat(value);
  $(obj).parent().find("span").text(announcerRate.toFixed(1));
  audioAnnouncer.setRate(announcerRate);
  // Auto-save when changed
  autoSaveConfig();
}

function updateMinLap(obj, value) {
  $(obj)
    .parent()
    .find("span")
    .text(parseFloat(value).toFixed(1) + "s");
  // Auto-save when changed
  autoSaveConfig();
}

function updateBeepVolume(obj, value) {
  const vol = Math.max(0, Math.min(100, parseInt(value, 10) || 0));
  $(obj).parent().find("span").text(vol + "%");
  // Set browser audio volume (0-100 -> 0.0-1.0)
  setBeepVolume(vol / 100);
  // Persist both locally (fast startup) and on device EEPROM
  localStorage.setItem('beepVolume', String(vol));
  autoSaveConfig();
}

function updateAlarmThreshold(obj, value) {
  $(obj)
    .parent()
    .find("span")
    .text(parseFloat(value).toFixed(1) + "v");
  // Auto-save when changed
  autoSaveConfig();
}

function updateMaxLaps(obj, value) {
  maxLaps = parseInt(value);
  let displayText;
  if (maxLaps === 0) {
    displayText = i18n.t("settings.race_setup.infinite_label");
  } else if (maxLaps === 1) {
    displayText = i18n.t("race.table.lap_singular");
  } else {
    displayText = i18n.t("race.table.lap_plural", { n: maxLaps });
  }
  $(obj).parent().find("span").text(displayText);
  // Auto-save when changed
  autoSaveConfig();
}

function loadFinishGrace(value) {
  const n = Number(value);
  finishGraceS = Number.isFinite(n) ? Math.min(Math.max(Math.round(n), 0), 120) : 30;
  const el = document.getElementById("finishGrace");
  if (el) {
    el.value = String(finishGraceS);
    $(el).parent().find("span").text(finishGraceS ? `${finishGraceS}s` : i18n.t("settings.race_setup.finish_grace_off"));
  }
}

function updateFinishGrace(obj, value) {
  loadFinishGrace(value);
  autoSaveConfig();
}

function updateMaxHeatTime(obj, value) {
  maxHeatTime30s = parseInt(value);
  let displayText;
  if (maxHeatTime30s === 0) {
    displayText = i18n.t("settings.race_setup.unlimited_label");
  } else {
    // Format N 30-second blocks as M:SS (e.g. 1 -> "0:30", 2 -> "1:00", 3 -> "1:30")
    const totalSeconds = maxHeatTime30s * 30;
    const mm = Math.floor(totalSeconds / 60);
    const ss = totalSeconds % 60;
    displayText = `${mm}:${ss < 10 ? "0" + ss : ss}`;
  }
  $(obj).parent().find("span").text(displayText);
  // Auto-save when changed
  autoSaveConfig();
}

// function getAnnouncerVoices() {
//   $().articulate("getVoices", "#voiceSelect", "System Default Announcer Voice");
// }

// Shared AudioContext for beeps (reused to avoid iOS issues)
var beepAudioContext = null;
var beepGainNode = null;
var browserAudioUnlocked = false;

// Browser policy requires Web Audio to be created/resumed from a user gesture.
// ELRS start events arrive via SSE, so unlock the shared beep context on the
// first interaction with the race page; later remote starts can then play the
// tone without attempting an autoplay-violating AudioContext start.
function unlockBrowserBeepAudio() {
  if (browserAudioUnlocked) return;
  try {
    if (!beepAudioContext) {
      beepAudioContext = new AudioContext();
      beepGainNode = beepAudioContext.createGain();
      beepGainNode.gain.value = beepVolume;
      beepGainNode.connect(beepAudioContext.destination);
    }
    const resume = beepAudioContext.resume ? beepAudioContext.resume() : Promise.resolve();
    Promise.resolve(resume).then(() => {
      browserAudioUnlocked = beepAudioContext.state === "running";
    }).catch(() => {});
  } catch (_) {}
}

document.addEventListener("pointerdown", unlockBrowserBeepAudio, { once: true, passive: true });
document.addEventListener("keydown", unlockBrowserBeepAudio, { once: true, passive: true });
var beepVolume = 1.0;  // 0.0 to 1.0

function setBeepVolume(volume) {
  beepVolume = Math.max(0, Math.min(1, volume));
  if (beepGainNode) {
    beepGainNode.gain.value = beepVolume;
  }
  // Also set audio announcer volume
  if (typeof audioAnnouncer !== 'undefined' && audioAnnouncer) {
    audioAnnouncer.setVolume(beepVolume);
  }
  console.log("[Audio] Volume set to " + (beepVolume * 100).toFixed(0) + "%");
}

function beep(duration, frequency, type) {
  if (typeof localStorage !== "undefined" && localStorage.getItem("browserBeepStyle") === "muted") return;
  if (typeof navigator !== "undefined" && navigator.userActivation && !navigator.userActivation.isActive && !browserAudioUnlocked) return;
  // Create or reuse AudioContext
  if (!beepAudioContext) {
    beepAudioContext = new AudioContext();
    // Create gain node for volume control
    beepGainNode = beepAudioContext.createGain();
    beepGainNode.gain.value = beepVolume;
    beepGainNode.connect(beepAudioContext.destination);
  }

  // iOS/Safari: ensure AudioContext is running
  if (beepAudioContext.state === "suspended") {
    beepAudioContext
      .resume()
      .then(() => {
        playBeepTone(duration, frequency, type);
      })
      .catch((err) => {
        console.warn("[Beep] AudioContext resume failed:", err);
      });
  } else {
    playBeepTone(duration, frequency, type);
  }
}

// Only crossing beeps use this browser preference; start and warning tones keep
// their existing sound. Schedule double tones on the audio clock, not timers.
function browserBeepPattern(duration, frequency, type) {
  if (typeof localStorage !== "undefined" && localStorage.getItem("browserBeepStyle") === "muted") return [];
  const original = [[duration, frequency, type, 0]];
  if (duration !== 100 || frequency !== 330 || type !== "square") return original;
  switch (localStorage.getItem("browserBeepStyle")) {
    case "soft": return [[120, 660, "sine", 0]];
    case "high": return [[90, 1100, "sine", 0]];
    case "low": return [[140, 220, "triangle", 0]];
    case "double": return [[65, 660, "sine", 0], [65, 880, "sine", 110]];
    default: return original;
  }
}

function playBeepTone(duration, frequency, type) {
  const now = beepAudioContext.currentTime;
  for (const [length, pitch, waveform, delay] of browserBeepPattern(duration, frequency, type)) {
    const oscillator = beepAudioContext.createOscillator();
    oscillator.type = waveform;
    oscillator.frequency.value = pitch;
    oscillator.connect(beepGainNode);
    oscillator.onended = () => oscillator.disconnect();
    const start = now + delay / 1000;
    oscillator.start(start);
    oscillator.stop(start + length / 1000);
  }
}

// The total of the last `count` laps, Gate 1 ([0]) excluded, to 2 decimals;
// "" until there are that many. laps: seconds, [0] = Gate 1.
function lastLapsTotal(laps, count) {
  const real = laps.slice(1);
  if (real.length < count) return "";
  return real.slice(-count).reduce((sum, t) => sum + t, 0).toFixed(2);
}

// Per-browser additions to the announcer. The gate stores only the mode
// (anType 0-4), so these live in localStorage like the beep volume: a beep on
// every lap alongside the chosen mode, and the lap time spoken with the 2- and
// 3-lap totals.
function announcerExtras() {
  return {
    beepEveryLap: localStorage.getItem("announcerBeepEveryLap") === "1",
    withLapTime: localStorage.getItem("announcerWithLapTime") === "1",
    gate1Beep: localStorage.getItem("announcerGate1Beep") === "1",
  };
}

function addLap(lapStr) {
  // Use phonetic name for TTS if available, otherwise use regular pilot name
  const phoneticInput = document.getElementById("pphonetic");
  const pilotName = phoneticInput && phoneticInput.value ? phoneticInput.value : pilotNameInput.value;

  const newLap = parseFloat(lapStr);
  lapNo += 1;
  lapTimes.push(newLap);
  // For the 2- and 3-lap announcers. Their declarations went with the old lap
  // table in v1.1.0, so reading them threw and ended addLap: no announcement,
  // and no max-laps stop, after Gate 1.
  const last2lapStr = lastLapsTotal(lapTimes, 2);
  const last3lapStr = lastLapsTotal(lapTimes, 3);

  // Track lap timing for distance estimation
  lastCompletedLapTime = newLap * 1000; // Convert to milliseconds
  currentLapStartTime = Date.now(); // Reset lap start time
  lapTimerStartMs = Date.now(); // Reset lap timer
  currentLapDistance = 0.0; // Reset distance counter
  
  // Reset current lap timer display
  resetCurrentLapTimer();

  // Render unified multi-pilot view
  renderUnifiedRaceView();

  // Respect both lapPrefix (None / Pilot / Channel / Number) and lapFormat (laptime / timeonly).
  const effectiveLapFormat = lapFormat;
  const hasPrefixSetting = typeof lapPrefix !== "undefined" && lapPrefix !== null;
  const prefixMode = hasPrefixSetting ? Number(lapPrefix) : (effectiveLapFormat === "full" ? 1 : 0);
  let soloChannel = "";
  if (typeof bandSelect !== "undefined" && bandSelect && typeof channelSelect !== "undefined" && channelSelect) {
    const b = bandSelect.value || "";
    const ch = channelSelect.value || "";
    if (b && ch) soloChannel = b + ch;
  }
  const soloPrefix = prefixMode === 0 ? ""
    : prefixMode === 2 ? (soloChannel || pilotName)
    : prefixMode === 3 ? ("Pilot " + (typeof timerNumber === "number" && timerNumber > 0 ? timerNumber : 1))
    : pilotName;
  const gate1Prefix = hasPrefixSetting
    ? ((raceSyncMode === 1 || raceSyncMode === 2) ? (soloPrefix || pilotName) : soloPrefix)
    : ((raceSyncMode === 1 || raceSyncMode === 2) ? pilotName : "");

  const announceMode = announcerSelect.options[announcerSelect.selectedIndex].value;
  const extras = announcerExtras();
  if (extras.beepEveryLap && announceMode !== "beep") beep(100, 330, "square");
  const gate1Beep = lapNo === 0 && extras.gate1Beep && ["1lap", "2lap", "3lap"].includes(announceMode);
  if (gate1Beep && !extras.beepEveryLap) beep(100, 330, "square");
  switch (gate1Beep ? "none" : announceMode) {
    case "beep":
      beep(100, 330, "square");
      break;
    case "1lap":
      if (lapNo == 0) {
        const g1 = i18n.t("settings.tts.gate1", { n: lapStr });
        queueSpeak(`<p>${gate1Prefix ? `${gate1Prefix} ${g1}` : g1}</p>`);
      } else {
        const isTimeOnly = effectiveLapFormat === "timeonly";
        const lapLabel = i18n.t("race.lap_counter", { n: lapNo });
        const text = isTimeOnly
          ? (soloPrefix ? `${soloPrefix}, ${lapStr}` : lapStr)
          : (soloPrefix ? `${soloPrefix} ${lapLabel}, ${lapStr}` : `${lapLabel}, ${lapStr}`);
        queueSpeak(`<p>${text}</p>`);
      }
      break;
    case "2lap":
      if (lapNo == 0) {
        const g1 = i18n.t("settings.tts.gate1", { n: lapStr });
        queueSpeak(`<p>${gate1Prefix ? `${gate1Prefix} ${g1}` : g1}</p>`);
      } else if (last2lapStr != "" || extras.withLapTime) {
        const parts = extras.withLapTime ? [lapStr] : [];
        if (last2lapStr != "") parts.push(i18n.t("settings.tts.laps_2", { n: "", time: last2lapStr }).trim());
        const who = hasPrefixSetting ? soloPrefix : pilotName;
        queueSpeak(`<p>${who ? `${who} ${parts.join(", ")}` : parts.join(", ")}</p>`);
      }
      break;
    case "3lap":
      if (lapNo == 0) {
        const g1 = i18n.t("settings.tts.gate1", { n: lapStr });
        queueSpeak(`<p>${gate1Prefix ? `${gate1Prefix} ${g1}` : g1}</p>`);
      } else if (last3lapStr != "" || extras.withLapTime) {
        const parts = extras.withLapTime ? [lapStr] : [];
        if (last3lapStr != "") parts.push(i18n.t("settings.tts.laps_3", { n: "", time: last3lapStr }).trim());
        const who = hasPrefixSetting ? soloPrefix : pilotName;
        queueSpeak(`<p>${who ? `${who} ${parts.join(", ")}` : parts.join(", ")}</p>`);
      }
      break;
    default:
      break;
  }

  // Update lap counter
  updateLapCounter();

  // Update lap analysis (mode-dependent)
  updateAnalysisSectionVisibility();

  // Update race leader color on gate LEDs
  const localPilotColor = document.getElementById("pilotColor")?.value || "#0080FF";
  updateRaceLeader(localPilotColor);

  // Auto-stop race if max laps reached (excluding hole shot, and if maxLaps > 0),
  // or on the first lap after the heat time ran out (the finish grace lap).
  if ((heatGraceActive && lapNo >= 0) ||
      (!(typeof practiceMode !== "undefined" && practiceMode) && maxLaps > 0 && lapNo > 0 && lapNo >= maxLaps)) {
    heatGraceActive = false;
    setTimeout(function () {
      if (!stopRaceButton.disabled) {
        stopRace({ automatic: true });
      }
    }, 500); // Small delay to allow lap announcement
  }
}

async function startC5RaceTimer() {
  const response = await fetch("/timer/start?timestamp=" + Math.floor(Date.now() / 1000), {
    method: "POST", headers: { Accept: "application/json", "Content-Type": "application/json" },
  });
  if (!response.ok) throw new Error("Race start rejected by gate");
  await response.json();
  // HTTP 202 means queued, not armed. Config/SD preparation must finish before
  // the local GO cue, otherwise an immediate first crossing is lost.
  for (let attempt = 0; attempt < 150; ++attempt) {
    const state = await c5RaceResync();
    if (!state) throw new Error("Cannot confirm that the gate has started");
    if (state.running) return state;
    if (!state.busy) throw new Error(state.error || "Gate could not start the race");
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  throw new Error("Gate is still preparing the race; check its status before starting again");
}

function startTimer() {
  if (c5ReceiverSelected() && c5GateManaged) return startC5RaceTimer();
  startRaceTimer();

  return fetch("/timer/start?timestamp=" + Math.floor(Date.now() / 1000), {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
    },
  })
    .then((response) => {
      if (!response.ok) throw new Error("Race start rejected by gate");
      return response.json();
    })
    .then((response) => console.log("/timer/start:" + JSON.stringify(response)));
}

function queueSpeak(obj) {
  if (!audioEnabled) {
    return;
  }
  audioAnnouncer.queueSpeak(obj);
}

function toggleSpeaker(enabled) {
  console.log("Speaker output:", enabled ? "enabled" : "disabled");
  autoSaveConfig();
}

function applyAnnouncementConfig(cfg) {
  const rawFormat = (cfg && cfg.lapFormat) || "laptime";
  if (cfg && cfg.lapPrefix !== undefined && cfg.lapPrefix !== null) {
    const p = parseInt(cfg.lapPrefix, 10);
    lapPrefix = Number.isFinite(p) && p >= 0 && p <= 3 ? p : 1;
  } else if (rawFormat === "full") {
    lapPrefix = 1;
  } else if (rawFormat === "laptime" || rawFormat === "timeonly") {
    lapPrefix = 0;
  } else {
    lapPrefix = 1;
  }
  lapFormat = rawFormat === "timeonly" ? "timeonly" : "laptime";
  const lapPrefixSelect = document.getElementById("lapPrefixSelect");
  const lapFormatSelect = document.getElementById("lapFormatSelect");
  if (lapPrefixSelect) lapPrefixSelect.value = String(lapPrefix);
  if (lapFormatSelect) lapFormatSelect.value = lapFormat;
  updateLapAnnouncementPreview();
}

function buildSampleAnnouncementText() {
  const pname = (document.getElementById("pphonetic")?.value || document.getElementById("pname")?.value || "Louis").trim() || "Louis";
  const b = document.getElementById("bandSelect")?.value || "R";
  const ch = document.getElementById("channelSelect")?.value || "1";
  const sampleRacer = { slot: 0, spoken: pname, channel: `${b}${ch}` };
  const prefix = resolveSpokenPrefix(lapPrefix, sampleRacer);
  const lapLabel = typeof i18n !== "undefined" ? i18n.t("race.lap_counter", { n: 5 }) : "Lap 5";
  if (lapFormat === "timeonly") {
    return prefix ? `${prefix}, 12.34` : "12.34";
  }
  return prefix ? `${prefix} ${lapLabel}, 12.34` : `${lapLabel}, 12.34`;
}

function updateLapAnnouncementPreview() {
  const el = document.getElementById("lapAnnouncementPreview");
  if (!el) return;
  el.textContent = `"${buildSampleAnnouncementText()}"`;
}

function previewLapAnnouncement() {
  const text = buildSampleAnnouncementText();
  if (audioAnnouncer) {
    audioAnnouncer.queueSpeak(`<p>${text}</p>`);
  }
}

function saveLapPrefix() {
  const lapPrefixSelect = document.getElementById("lapPrefixSelect");
  if (lapPrefixSelect) {
    const v = parseInt(lapPrefixSelect.value, 10);
    lapPrefix = Number.isFinite(v) && v >= 0 && v <= 3 ? v : 1;
    updateLapAnnouncementPreview();
    console.log("Lap prefix saved:", lapPrefix);
    autoSaveConfig(); // Save to device
  }
}

function saveLapFormat() {
  const lapFormatSelect = document.getElementById("lapFormatSelect");
  if (lapFormatSelect) {
    lapFormat = lapFormatSelect.value === "timeonly" ? "timeonly" : "laptime";
    updateLapAnnouncementPreview();
    console.log("Lap format saved:", lapFormat);
    autoSaveConfig(); // Save to device
  }
}

function saveVoiceSelection() {
  const voiceSelect = document.getElementById("voiceSelect");
  if (voiceSelect) {
    selectedVoice = normalizeVoiceSelectionValue(voiceSelect.value);
    voiceSelect.value = selectedVoice;
    console.log("Voice selection saved:", selectedVoice);

    // Update audioAnnouncer voice (this clears cache and updates voice directory)
    if (audioAnnouncer) {
      audioAnnouncer.setVoice(selectedVoice);
    }

    autoSaveConfig(); // Save to device
  }
}

function updateVoiceButtons() {
  const enableBtn = document.getElementById("EnableAudioButton");
  const disableBtn = document.getElementById("DisableAudioButton");

  if (audioEnabled) {
    enableBtn.style.backgroundColor = "#f39c12";
    enableBtn.style.opacity = "1";
    disableBtn.style.backgroundColor = "";
    disableBtn.style.opacity = "0.5";
  } else {
    enableBtn.style.backgroundColor = "";
    enableBtn.style.opacity = "0.5";
    disableBtn.style.backgroundColor = "#f39c12";
    disableBtn.style.opacity = "1";
  }
}

async function enableAudioLoop() {
  console.log("[Script] Enabling audio...");
  audioEnabled = true;
  audioAnnouncer.enable();
  updateVoiceButtons();
  console.log("[Script] Audio enabled, audioEnabled:", audioEnabled);
}

function disableAudioLoop() {
  audioEnabled = false;
  audioAnnouncer.disable();
  updateVoiceButtons();
}

// Pilot color preview
function updateColorPreview() {
  const colorSelect = document.getElementById("pilotColor");
  const colorPreview = document.getElementById("colorPreview");
  if (colorSelect && colorPreview) {
    colorPreview.style.backgroundColor = colorSelect.value;
  }
}

// Battery monitoring toggle
function toggleBatteryMonitor(enabled) {
  const batterySection = document.getElementById("batteryMonitoringSection");
  if (batterySection) {
    batterySection.style.display = enabled ? "block" : "none";
  }
}

// Battery type change handler
function updateBatteryType() {
  const batteryTypeSelect = document.getElementById("batteryType");
  const alarmSlider = document.getElementById("lowBatteryAlarmPerCell");
  if (batteryTypeSelect && alarmSlider) {
    const batteryType = parseInt(batteryTypeSelect.value);
    // Adjust alarm slider range based on battery type
    if (batteryType === 0) { // LiPo
      alarmSlider.min = "3.0";
      alarmSlider.max = "4.2";
    } else if (batteryType === 1) { // LiPoHV
      alarmSlider.min = "3.0";
      alarmSlider.max = "4.35";
    } else if (batteryType === 2) { // Li-Ion
      alarmSlider.min = "2.5";
      alarmSlider.max = "4.2";
    }
    // Clamp current value to new range
    const currentValue = parseFloat(alarmSlider.value);
    const minVal = parseFloat(alarmSlider.min);
    const maxVal = parseFloat(alarmSlider.max);
    if (currentValue < minVal) alarmSlider.value = minVal.toFixed(2);
    if (currentValue > maxVal) alarmSlider.value = maxVal.toFixed(2);
    updateLowBatteryAlarmPerCell(alarmSlider.value);
  }
  autoSaveConfig();
}

// Battery cells change handler
function updateBatteryCells() {
  autoSaveConfig();
}

// Low battery alarm per cell slider update
function updateLowBatteryAlarmPerCell(value) {
  const displaySpan = document.getElementById("lowBatteryAlarmPerCellValue");
  if (displaySpan) {
    displaySpan.textContent = parseFloat(value).toFixed(2) + "v";
  }
  autoSaveConfig();
}

// Voltage divider ratio slider update
function updateBatteryVoltageDivider(value) {
  const displaySpan = document.getElementById("batteryVoltageDividerValue");
  if (displaySpan) {
    displaySpan.textContent = parseFloat(value).toFixed(1);
  }
  autoSaveConfig();
}

// Fetch wrapper that decodes JSON or text based on the Accept header
async function transportFetch(url, options = {}) {
  const response = await fetch(url, options);
  if (options.headers && options.headers["Accept"] === "application/json") {
    return response.json();
  } else {
    return response.text();
  }
}

// Helper function for LED commands
async function sendLedCommand(endpoint, params) {
  const body = Object.entries(params)
    .map(([k, v]) => `${k}=${v}`)
    .join("&");
  const response = await fetch(`/led/${endpoint}`, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: body,
  });
  return response.json();
}

// LED control functions
// Update LED preset UI only (show/hide color sections, speed settings)
function updateLedPresetUI() {
  const presetSelect = document.getElementById("ledPreset");
  const solidColorSection = document.getElementById("solidColorSection");
  const fadeColorSection = document.getElementById("fadeColorSection");
  const strobeColorSection = document.getElementById("strobeColorSection");
  const speedSection = document.getElementById("ledSpeedSection");
  const speedNote = document.getElementById("ledSpeedNote");
  const preset = parseInt(presetSelect.value);

  // Show/hide color pickers based on preset
  if (solidColorSection) {
    solidColorSection.style.display = preset === 1 ? "flex" : "none";
  }
  if (fadeColorSection) {
    fadeColorSection.style.display = preset === 3 ? "flex" : "none";
  }
  if (strobeColorSection) {
    strobeColorSection.style.display = preset === 7 ? "flex" : "none";
  }

  // Hide animation speed for Solid Colour (preset 1), Off (preset 0), and Pilot Colour (preset 9)
  const hideSpeed = preset === 0 || preset === 1 || preset === 9;
  if (speedSection) {
    speedSection.style.display = hideSpeed ? "none" : "flex";
  }
  if (speedNote) {
    speedNote.style.display = hideSpeed ? "none" : "block";
  }
}

// Change LED preset (UI update + send command to device)
function changeLedPreset() {
  const presetSelect = document.getElementById("ledPreset");
  const preset = parseInt(presetSelect.value);

  // Update UI
  updateLedPresetUI();

  // If Pilot Colour preset (9) is selected, use pilot color
  if (preset === 9) {
    const pilotColor = document.getElementById("pilotColor")?.value || "#0080FF";
    const color = pilotColor.substring(1); // Remove #
    sendLedCommand("color", { color }).catch((err) => console.error("Failed to set pilot color:", err));
  }

  // Send preset command to device
  sendLedCommand("preset", { preset })
    .then((data) => console.log("LED preset changed:", data))
    .catch((err) => console.error("Failed to change LED preset:", err));
}

function setSolidColor() {
  const colorInput = document.getElementById("ledSolidColor");
  const color = colorInput.value.substring(1);

  sendLedCommand("color", { color })
    .then((data) => console.log("LED solid color changed:", data))
    .catch((err) => console.error("Failed to change LED solid color:", err));
}

function setFadeColor() {
  const colorInput = document.getElementById("ledFadeColor");
  const color = colorInput.value.substring(1);

  sendLedCommand("fadecolor", { color })
    .then((data) => console.log("LED fade color changed:", data))
    .catch((err) => console.error("Failed to change LED fade color:", err));
}

function setStrobeColor() {
  const colorInput = document.getElementById("ledStrobeColor");
  const color = colorInput.value.substring(1);

  sendLedCommand("strobecolor", { color })
    .then((data) => console.log("LED strobe color changed:", data))
    .catch((err) => console.error("Failed to change LED strobe color:", err));
}

function updateLedBrightness(obj, value) {
  const brightness = parseInt(value);
  $(obj).parent().find("span").text(brightness);

  sendLedCommand("brightness", { brightness })
    .then((data) => console.log("LED brightness changed:", data))
    .catch((err) => console.error("Failed to change LED brightness:", err));
}

function updateLedSpeed(obj, value) {
  const speed = parseInt(value);
  $(obj).parent().find("span").text(speed);

  sendLedCommand("speed", { speed })
    .then((data) => console.log("LED speed changed:", data))
    .catch((err) => console.error("Failed to change LED speed:", err));
}

function updateLedCount(value) {
  const count = Math.max(1, Math.min(64, parseInt(value, 10) || 1));
  const inp = document.getElementById("ledCount");
  if (inp && String(inp.value) !== String(count)) inp.value = String(count);
  sendLedCommand("count", { count })
    .then((data) => console.log("LED count changed:", data))
    .catch((err) => console.error("Failed to change LED count:", err));
}

function toggleLedManualOverride(enabled) {
  const enable = enabled ? 1 : 0;

  sendLedCommand("override", { enable })
    .then((data) => console.log("LED manual override:", enabled ? "enabled" : "disabled", data))
    .catch((err) => console.error("Failed to toggle LED manual override:", err));
}

function generateAudio() {
  if (!audioEnabled) {
    return;
  }

  const pilotName = pilotNameInput.value;
  const phoneticName = document.getElementById("pphonetic")?.value || pilotName;
  queueSpeak(`<div>${i18n.t("settings.tts.testing_sound", { name: phoneticName })}</div>`);
  for (let i = 1; i <= 3; i++) {
    queueSpeak("<div>" + i + "</div>");
  }
}

function doSpeak(obj) {
  audioAnnouncer.queueSpeak(obj);
}

function updateLapCounter() {
  const lapCounterText = document.getElementById("lapCounterText");
  if (!lapCounterText) return;
  
  if (maxLaps === 0) {
    lapCounterText.textContent = i18n.t("race.lap_counter", { n: Math.max(0, lapNo) });
  } else {
    lapCounterText.textContent = i18n.t("race.lap_counter", { n: Math.max(0, lapNo) }) + " / " + maxLaps;
  }
}

// Update current lap timer display
function updateCurrentLapTimer() {
  const currentLapTimerEl = document.getElementById("currentLapTimer");
  if (!currentLapTimerEl || !currentLapStartMs) return;
  
  const elapsed = Date.now() - currentLapStartMs;
  const totalCentis = Math.floor(elapsed / 10);
  const minutes = Math.floor(totalCentis / 6000);
  const seconds = Math.floor((totalCentis % 6000) / 100);
  const centis = totalCentis % 100;
  
  const m = minutes < 10 ? "0" + minutes : minutes;
  const s = seconds < 10 ? "0" + seconds : seconds;
  const ms = centis < 10 ? "0" + centis : centis;
  
  currentLapTimerEl.textContent = `${m}:${s}:${ms}` + i18n.t("race.table.seconds_short");
}

// Reset current lap timer (called when lap is recorded)
function resetCurrentLapTimer() {
  currentLapStartMs = Date.now();
}

function highlightFastestLap() {
  if (lapTimes.length === 0) return;

  // Find fastest lap (excluding gate 1 at index 0)
  let fastestTime = Infinity;
  let fastestIndex = -1;

  for (let i = 1; i < lapTimes.length; i++) {
    // Start from 1 to skip gate 1
    if (lapTimes[i] < fastestTime) {
      fastestTime = lapTimes[i];
      fastestIndex = i;
    }
  }

  // Remove highlight from all rows
  const table = document.getElementById("lapTable");
  for (let i = 1; i < table.rows.length; i++) {
    table.rows[i].classList.remove("fastest-lap");
  }

  // Add highlight to fastest lap row
  if (fastestIndex >= 0) {
    for (let i = 1; i < table.rows.length; i++) {
      const row = table.rows[i];
      const lapIndex = parseInt(row.getAttribute("data-lap-index"));
      if (lapIndex === fastestIndex) {
        row.classList.add("fastest-lap");
        break;
      }
    }
  }
}

function onRaceCountdownModeChange(el) {
  if (el) {
    var v = parseInt(el.value);
    raceCountdownMode = (v === 0) ? 0 : 1;
  }
  autoSaveConfig();
}

// Open the RSSI debug view in a dedicated popout window so it can stay
// visible while the user navigates other tabs or the settings modal.
function openRssiDebugPopout(event) {
  if (event) {
    event.preventDefault();
    event.stopPropagation();
  }
  try {
    var url = window.location.origin + "/rssi-debug.html";
    var features = "popup=yes,width=900,height=400,menubar=no,toolbar=no,location=no,status=no";
    var win = window.open(url, "fpvgateRssiDebug", features);
    if (win && !win.closed) {
      try { win.focus(); } catch (e) { /* ignore cross-origin focus errors */ }
    } else {
      // Popup was blocked - fall back to a normal tab
      window.open(url, "_blank");
    }
  } catch (err) {
    console.error("[RSSI Debug] Failed to open popout:", err);
  }
}

// Set while this page counts down to a race; ends that countdown without a start.
var raceCountdownCancel = null;

async function startRace() {
  if (audioAnnouncer?.packDownloadActive) {
    alert(i18n.t("settings.tts.pack_finish_download"));
    return;
  }
  if (typeof RaceEvent !== "undefined" && RaceEvent.pendingReview?.()) {
    alert("Confirm the saved Event results before starting another race.");
    document.getElementById("nav-link-event")?.click();
    return;
  }
  if (c5CompletionPromise) {
    try { await c5CompletionPromise; }
    catch (err) { alert(err.message); return; }
  }
  if (c5ReceiverSelected() && (!c5RacePilotsNow().length || /^(pending|saving|error)$/.test(C5UI.saveState()))) {
    alert("Enable at least one pilot for Race and wait for the calibration settings to save.");
    return;
  }
  if (c5ReceiverSelected()) {
    if (typeof RaceEvent !== "undefined" && typeof RaceEvent.flush === "function") {
      try { await RaceEvent.flush(); }
      catch (err) { alert(err.message); return; }
    }
    const state = await c5RaceResync();
    if (!state || state.busy || state.running || state.saveFailed) {
      alert("The gate is busy or has an unsaved race. Stop/retry the save before starting another race.");
      return;
    }
  }
  // If slave mode, don't allow local race control
  if (raceSyncMode === 2) {
    console.log("[Race] Slave mode - race control disabled");
    return;
  }

  if (!c5ReceiverSelected()) {
    if (raceRunning || stopRequest) return;
    startRaceButton.disabled = true;
    // The last race's laps are normally saved by now. If not, try again, and
    // only ask when they would really be lost.
    if (lapTimes.length && !currentRaceSessionTimestamp && !(await saveCurrentRace()) && !unsavedRaceKept &&
        !confirm(i18n.t("messages.race_unsaved_discard"))) {
      startRaceButton.disabled = false;
      return;
    }
    beginFreshLaps();
  }

  raceStopAnnouncementQueued = false;

  // Always read the current dropdown value at start, so a just-changed mode
  // applies immediately even before autoSaveConfig() has synced to the device.
  var _rcEl = document.getElementById("raceCountdownMode");
  if (_rcEl) {
    var _rcVal = parseInt(_rcEl.value);
    raceCountdownMode = (_rcVal === 0) ? 0 : 1;
  }
  console.log("[Race] startRace() mode=", raceCountdownMode);

  const RACE_COUNTDOWN_SECONDS = 10;  // Must match device LCD countdown (10.6s total: 10..1 + GO!)
  const raceCountdownEl = document.getElementById("raceCountdownOverlay");
  const raceCountdownNumberEl = document.getElementById("raceCountdownNumber");

  updateLapCounter();
  currentRaceSessionTimestamp = null;
  startRaceButton.disabled = true;
  startRaceButton.classList.add("active");
  // C5 racers are fixed for the race at the start.
  c5RaceReset(c5MultiMode() ? c5RacePilotsNow().length >= 1 : c5RacePilotsNow().length >= 2);
  renderUnifiedRaceView();

  if (beepAudioContext && beepAudioContext.state === "suspended") {
    beepAudioContext.resume().catch((err) => console.warn("[Race] AudioContext resume failed:", err));
  }
  if (audioEnabled && audioAnnouncer && !audioAnnouncer.audioUnlocked && !audioAnnouncer.isPlaying) {
    audioAnnouncer.unlockAudioContextMobile().catch(() => {});
  }

  const isPractice = !!(typeof practiceMode !== "undefined" && practiceMode);
  const gateOwnsStart = c5ReceiverSelected() && c5GateManaged;
  // Practice Mode starts immediately with no countdown.
  if (!isPractice) {
  let countdownCancelled = false;
  const cancelled = new Promise((resolve) => {
    raceCountdownCancel = () => { countdownCancelled = true; resolve(); };
  });
  const countdownWait = (ms) => Promise.race([new Promise((r) => setTimeout(r, ms)), cancelled]);
  // Fire countdown immediately so device LCD + I2S start right away.
  // Backend picks the right flow (visible 10s overlay vs. classic "less than 5"
  // audio-only) from the saved raceCountdownMode.
  fetch("/timer/countdown", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
  }).catch((err) => console.log("[Race] Countdown endpoint not available:", err));

  // Branch on countdown mode
  if (raceCountdownMode === 0) {
    // Classic "Less than 5": queue TTS, wait for announcements, then random 1-5s delay
    queueSpeak(`<p>${i18n.t("settings.tts.arm_quad")}</p>`);
    queueSpeak(`<p>${i18n.t("settings.tts.starting_soon")}</p>`);

    // Wait for announcements to finish playing (bounded so we never hang)
    const waitStart = Date.now();
    while (audioAnnouncer && (audioAnnouncer.isSpeaking?.() || (audioAnnouncer.audioQueue && audioAnnouncer.audioQueue.length > 0))) {
      if (countdownCancelled || Date.now() - waitStart > 10000) break;  // safety cap
      await countdownWait(100);
    }

    // Random 1-5s pre-start delay
    const delayTime = Math.random() * (5000 - 1000) + 1000;
    await countdownWait(delayTime);
  } else {
    // Visible 10-second countdown (matches device LCD); total 10.5s so beep aligns with device "GO!"
    queueSpeak(`<p>${i18n.t("settings.tts.arm_quad")}</p>`);
    if (raceCountdownEl && raceCountdownNumberEl) {
      raceCountdownEl.style.display = "flex";
      raceCountdownNumberEl.classList.remove("go");
      for (let s = RACE_COUNTDOWN_SECONDS; s >= 1 && !countdownCancelled; s--) {
        raceCountdownNumberEl.textContent = String(s);
        // "Starting in less than 5" only when we actually show 5 (not at start)
        if (s === 5) queueSpeak(`<p>${i18n.t("settings.tts.starting_soon")}</p>`);
        await countdownWait(1000);
      }
      if (!countdownCancelled) {
      raceCountdownNumberEl.textContent = gateOwnsStart ? i18n.t("race.preparing_start") : "GO!";
      if (!gateOwnsStart) raceCountdownNumberEl.classList.add("go");
      await countdownWait(500);
      }
      if (!gateOwnsStart || countdownCancelled) raceCountdownEl.style.display = "none";
    } else {
      await countdownWait(RACE_COUNTDOWN_SECONDS * 1000 + 500);
    }
  }

  raceCountdownCancel = null;
  if (countdownCancelled) {
    startRaceButton.classList.remove("active");
    startRaceButton.disabled = false;
    updateRaceButtons();
    return;
  }

  } // end if (!isPractice)

  const announceGo = () => {
    beep(500, 880, "square");
    if (navigator.vibrate) navigator.vibrate(500);
    if (raceCountdownEl && raceCountdownNumberEl && raceCountdownMode !== 0) {
      raceCountdownNumberEl.textContent = "GO!";
      raceCountdownNumberEl.classList.add("go");
      setTimeout(() => { raceCountdownEl.style.display = "none"; }, 500);
    }
  };
  if (!gateOwnsStart) announceGo();

  try {
    await startTimer();
    if (gateOwnsStart) announceGo();
  } catch (err) {
    clearInterval(timerInterval);
    if (raceCountdownEl) raceCountdownEl.style.display = "none";
    handleRaceStateEvent("stopped");
    startRaceButton.classList.remove("active");
    alert(err.message);
    return;
  }
  startRaceButton.classList.remove("active");
  if (!c5ReceiverSelected()) raceRunning = true;   // even if the started event is lost
  stopRaceButton.disabled = false;
  addLapButton.disabled = false;

  // Initialize lap timing for distance estimation
  currentLapStartTime = Date.now();
  lapTimerStartMs = Date.now();
  lastCompletedLapTime = 0;
  currentLapDistance = 0.0;

  // Start polling distance if tracks enabled
  startDistancePolling();

  armHeatLimit();

  // Note: Sync commands now sent by master device directly (device-to-device)
}

function cancelHeatLimit() {
  if (heatTimeoutId) {
    clearTimeout(heatTimeoutId);
    heatTimeoutId = null;
  }
  heatGraceActive = false;
}

// Auto-stop the race after maxHeatTime30s * 30 seconds (0 = unlimited), plus
// the finish grace. elapsedMs: how long the race had already been running.
function armHeatLimit(elapsedMs = 0) {
  cancelHeatLimit();
  if (raceSyncMode === 2) return;   // the master stops the race
  const isPractice = !!(typeof practiceMode !== "undefined" && practiceMode);
  raceHeatMs = !isPractice && maxHeatTime30s > 0 ? maxHeatTime30s * 30 * 1000 : 0;
  raceGraceMs = raceHeatMs ? finishGraceS * 1000 : 0;
  if (!raceHeatMs) return;
  // A gate-managed C5 race stops itself; the browser only announces.
  const browserStops = !c5ReceiverSelected() || !c5GateManaged;
  const finishHeat = () => {
    heatTimeoutId = null;
    heatGraceActive = false;
    if (browserStops && !stopRaceButton.disabled) {
      console.log("[Race] Heat time and finish grace over - stopping race");
      stopRace({ automatic: true });
    }
  };
  console.log(`[Race] Heat time limit ${maxHeatTime30s * 30}s, finish grace ${finishGraceS}s`);
  heatTimeoutId = setTimeout(function () {
    heatTimeoutId = null;
    if (stopRaceButton.disabled) return;
    if (finishGraceS > 0) {
      heatGraceActive = true;
      queueSpeak(`<p>${i18n.t("settings.tts.finish_lap")}</p>`);
      heatTimeoutId = setTimeout(finishHeat, Math.max(0, raceGraceMs - Math.max(0, elapsedMs - raceHeatMs)));
    } else finishHeat();
  }, Math.max(0, raceHeatMs - elapsedMs));
}

// automatic: a lap or heat limit ended the race, not a button press.
// Resolves once the race is stopped and saved, or the gate did not answer.
function stopRace({ automatic = false } = {}) {
  // If slave mode, don't allow local race control
  if (raceSyncMode === 2) {
    console.log("[Race] Slave mode - race control disabled");
    return;
  }
  if (stopRequest) return stopRequest;
  stopRaceButton.disabled = true;
  stopRequest = requestStop(automatic).finally(() => { stopRequest = null; });
  return stopRequest;
}

async function requestStop(automatic) {
  try {
    await fetchJsonWithin(8000, "/timer/stop", {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
    });
  } catch (err) {
    console.error("Failed to stop timer:", err);
    if (c5ReceiverSelected()) {
      stopRaceButton.disabled = false;
      c5RaceResync();
      alert(err.message);
      return;
    }
    // The reply can be lost after the gate has stopped; its stopped event
    // says so. Otherwise it is still timing: keep the clock, laps and limits
    // going and leave Stop usable.
    if (raceRunning) {
      stopRaceButton.disabled = false;
      setRaceNotice("raceStopFailedBanner", i18n.t("race.stop_failed"));
      if (automatic) setTimeout(() => { if (raceRunning) stopRace({ automatic: true }); }, 2000);
      return;
    }
  }
  setRaceNotice("raceStopFailedBanner", "");
  cancelHeatLimit();
  announceRaceStoppedOnce();
  if (automatic) queueSpeak(`<p>${i18n.t("settings.tts.race_complete")}</p>`);
  clearInterval(timerInterval);
  timer.innerHTML = i18n.t("race.timer_default");

  // Reset current lap timer display
  currentLapStartMs = 0;
  const currentLapTimerEl = document.getElementById("currentLapTimer");
  if (currentLapTimerEl) currentLapTimerEl.textContent = "00:00:00s";

  startRaceButton.disabled = false;
  addLapButton.disabled = true;

  // Stop distance polling
  stopDistancePolling();

  // The laps stay on screen for the lap analysis until the next race starts
  // or Clear Laps is pressed.
  const shouldOpenRaceNotes = openRaceNotesOnRaceEnd;
  if (c5ReceiverSelected()) {
    try {
      await c5RaceResync();
      if (c5GateManaged) {
        currentRaceSessionTimestamp = await completeC5RaceInBrowser();
        return;
      }
    } catch (err) {
      console.error("Failed to finish the C5 race:", err);
      c5RaceResync();
      alert(err.message);
      return;
    }
  } else {
    raceRunning = false;
    updateRaceButtons();
    await syncSoloRace();
  }
  // Auto-save after stop so the device can finalize its RSSI capture before
  // saveCurrentRace attaches the sidecar to the race.
  if (hasRaceLaps()) await saveCurrentRace();
  if (shouldOpenRaceNotes) openRaceNotesModal();
}

async function clearLaps({ beforeHeat = false } = {}) {
  if (c5ReceiverSelected()) {
    const state = await c5RaceResync();
    if (!state || (state.gateManaged && (state.running || state.busy || state.saveFailed))) {
      alert("Stop and save the race before clearing laps.");
      return false;
    }
  }
  // If slave mode, don't allow local race control
  if (raceSyncMode === 2) {
    console.log("[Race] Slave mode - race control disabled");
    return false;
  }
  if (!c5ReceiverSelected() && raceRunning) {
    alert(i18n.t("messages.race_stop_before_clear"));
    return false;
  }
  const requestClear = () => fetch("/timer/clearLaps", {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
  });
  if (beforeHeat) {
    try {
      if (!(await requestClear()).ok) throw new Error("Clear refused");
    } catch (error) {
      alert("Could not clear the previous heat. Try loading this heat again.");
      return false;
    }
  }
  // Cancel pending heat-time auto-stop (idempotent)
  if (heatTimeoutId) {
    clearTimeout(heatTimeoutId);
    heatTimeoutId = null;
  }
  // Auto-save race if there are laps before clearing (only if it wasn't already saved on stopRace)
  if (c5ReceiverSelected()) {
    if (hasRaceLaps() && !currentRaceSessionTimestamp && !pendingRaceSavePromise) {
      // Builds the race from the current state before its fetch, so the C5
      // race can be reset straight after.
      saveCurrentRace({ setAsCurrentSession: false }).catch((err) => console.error("[C5] Save status:", err));
    }
  } else if (lapTimes.length && !currentRaceSessionTimestamp) {
    if (!(await saveCurrentRace()) && !unsavedRaceKept && !confirm(i18n.t("messages.race_unsaved_discard"))) return false;
    if (raceRunning) return false;   // started elsewhere meanwhile
  }
  c5RaceReset(false);

  var tableHeaderRowCount = 1;
  var rowCount = lapTable.rows.length;
  for (var i = tableHeaderRowCount; i < rowCount; i++) {
    lapTable.deleteRow(tableHeaderRowCount);
  }
  lapNo = -1;
  lapTimes = [];
  updateLapCounter();
  if (raceNotesInput) {
    raceNotesInput.value = "";
  }
  updateRaceNotesIndicator();
  currentRaceSessionTimestamp = null;
  unsavedRaceTimestamp = 0;
  soloRace.key = 0;
  lapSession = {};
  
  // Reset current lap timer display
  currentLapStartMs = 0;
  const currentLapTimerEl = document.getElementById("currentLapTimer");
  if (currentLapTimerEl) currentLapTimerEl.textContent = "00:00:00s";

  // Clear lap analysis
  document.getElementById("analysisContent").innerHTML = `<p class="no-data">${i18n.t("analysis.no_data")}</p>`;
  document.getElementById("statFastest").textContent = "--";
  document.getElementById("statFastestLapNo").textContent = "";
  document.getElementById("statFastest3Consec").textContent = "--";
  document.getElementById("statFastest3ConsecLaps").textContent = "";
  document.getElementById("statMedian").textContent = "--";
  document.getElementById("statBest3").textContent = "--";
  document.getElementById("statBest3Laps").textContent = "";
  renderUnifiedRaceView();

  if (!beforeHeat) {
    requestClear().then(response => response.json())
      .then(response => console.log("/timer/clearLaps:" + JSON.stringify(response)));
  }
  return true;
}

// ============================================
// Race Sync Functions
// ============================================

// Send HTTP POST to all synced timers
async function sendCommandToSyncedTimers(endpoint) {
  if (syncedTimers.length === 0) return;
  
  console.log(`[Sync] Sending ${endpoint} to ${syncedTimers.length} synced timers`);
  
  for (const timer of syncedTimers) {
    try {
      const url = `http://${timer}${endpoint}`;
      console.log(`[Sync] -> ${url}`);
      
      // Use fetch with timeout - CORS headers are set on the server
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 5000); // 5 second timeout
      
      const response = await fetch(url, {
        method: "POST",
        signal: controller.signal
      });
      
      clearTimeout(timeoutId);
      
      if (response.ok) {
        console.log(`[Sync] OK: ${timer}`);
      } else {
        console.warn(`[Sync] ${timer} returned status ${response.status}`);
      }
    } catch (err) {
      if (err.name === 'AbortError') {
        console.warn(`[Sync] Timeout reaching ${timer} (5s)`);
      } else {
        console.warn(`[Sync] Failed to reach ${timer}:`, err.message);
      }
      // Continue to next timer - don't block on errors
    }
  }
}

// Update timer number in config
function updateTimerNumber() {
  const select = document.getElementById("timerNumber");
  if (select) {
    timerNumber = parseInt(select.value);
    console.log("[Sync] Timer number set to:", timerNumber);
    autoSaveConfig();  // Save immediately when timer address changes
  }
}

// Update race sync mode
function updateRaceSyncMode(mode, skipSave = false) {
  if (c5ReceiverSelected()) mode = 3;
  else if (mode === 3) mode = 0;
  raceSyncMode = mode;
  console.log("[Sync] Race sync mode set to:", mode);
  
  // Update UI visibility
  const masterOptions = document.getElementById("masterSyncOptions");
  const slaveIndicator = document.getElementById("slaveModeIndicator");
  
  if (masterOptions) {
    masterOptions.style.display = mode === 1 ? "block" : "none";
  }
  if (slaveIndicator) {
    slaveIndicator.style.display = mode === 2 ? "block" : "none";
  }
  
  // Update race tab UI for slave mode
  updateSlaveModelUI();
  
  // Save config when user changes mode (not when loading from config)
  if (!skipSave) {
    autoSaveConfig();
  }
}

// Update race buttons and banner for slave/master/personal mode
function updateSlaveModelUI() {
  const personalBanner = document.getElementById("personalModeRaceBanner");
  const slaveBanner = document.getElementById("slaveModeRaceBanner");
  const masterBanner = document.getElementById("masterModeRaceBanner");
  const multiBanner = document.getElementById("multiModeRaceBanner");
  const startBtn = document.getElementById("startRaceButton");
  const stopBtn = document.getElementById("stopRaceButton");
  const clearBtn = document.getElementById("clearLapsButton");
  
  if (raceSyncMode === 3) {
    if (personalBanner) personalBanner.style.display = "none";
    if (slaveBanner) slaveBanner.style.display = "none";
    if (masterBanner) masterBanner.style.display = "none";
    if (multiBanner) multiBanner.style.display = "block";
    if (startBtn) { startBtn.disabled = false; startBtn.style.opacity = "1"; }
    if (clearBtn) { clearBtn.disabled = false; clearBtn.style.opacity = "1"; }
  } else if (raceSyncMode === 2) {
    // Slave mode - disable buttons and show slave banner
    if (personalBanner) personalBanner.style.display = "none";
    if (slaveBanner) slaveBanner.style.display = "block";
    if (masterBanner) masterBanner.style.display = "none";
    if (multiBanner) multiBanner.style.display = "none";
    if (startBtn) {
      startBtn.disabled = true;
      startBtn.style.opacity = "0.5";
    }
    if (clearBtn) {
      clearBtn.disabled = true;
      clearBtn.style.opacity = "0.5";
    }
  } else if (raceSyncMode === 1) {
    // Master mode - enable buttons and show master banner
    if (personalBanner) personalBanner.style.display = "none";
    if (slaveBanner) slaveBanner.style.display = "none";
    if (masterBanner) masterBanner.style.display = "block";
    if (multiBanner) multiBanner.style.display = "none";
    if (startBtn) {
      startBtn.disabled = false;
      startBtn.style.opacity = "1";
    }
    if (clearBtn) {
      clearBtn.disabled = false;
      clearBtn.style.opacity = "1";
    }
  } else {
    // Personal mode - enable buttons
    if (slaveBanner) slaveBanner.style.display = "none";
    if (masterBanner) masterBanner.style.display = "none";
    if (multiBanner) multiBanner.style.display = "none";
    if (personalBanner) personalBanner.style.display = "block";
    if (startBtn) {
      startBtn.disabled = false;
      startBtn.style.opacity = "1";
    }
    if (clearBtn) {
      clearBtn.disabled = false;
      clearBtn.style.opacity = "1";
    }
  }
  
  // Re-render the race view when mode changes
  renderUnifiedRaceView();
  
  // Toggle between Lap Analysis and Race Analysis sections
  updateAnalysisSectionVisibility();
}

// Add a synced timer to the list
function addSyncedTimer() {
  const input = document.getElementById("syncTimerInput");
  if (!input) return;
  
  let hostname = input.value.trim();
  if (!hostname) {
    alert(i18n.t("messages.enter_timer_hostname") || "Please enter a timer hostname");
    return;
  }
  
  // Add .local if not present
  if (!hostname.includes(".")) {
    hostname += ".local";
  }
  
  // Check if already in list
  if (syncedTimers.includes(hostname)) {
    alert(i18n.t("messages.timer_already_added") || "Timer already added");
    return;
  }
  
  // Max 5 timers
  if (syncedTimers.length >= 5) {
    alert(i18n.t("messages.max_timers_reached") || "Maximum 5 synced timers allowed");
    return;
  }
  
  syncedTimers.push(hostname);
  input.value = "";
  renderSyncedTimersList();
  console.log("[Sync] Added timer:", hostname, "Total:", syncedTimers.length);
}

// Remove a synced timer from the list
function removeSyncedTimer(hostname) {
  syncedTimers = syncedTimers.filter(t => t !== hostname);
  renderSyncedTimersList();
  console.log("[Sync] Removed timer:", hostname, "Remaining:", syncedTimers.length);
}

// Test connection to a synced timer
async function testSyncedTimer(hostname) {
  const statusSpan = document.getElementById(`status-${hostname.replace(/\./g, '-')}`);
  if (statusSpan) {
    statusSpan.textContent = i18n.t("messages.status_testing");
    statusSpan.style.color = "var(--secondary-color)";
  }
  
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 5000); // 5 second timeout for test
    
    const response = await fetch(`http://${hostname}/timer/ping`, {
      method: "GET",
      signal: controller.signal
    });
    
    clearTimeout(timeoutId);
    
    if (response.ok) {
      const data = await response.json();
      if (statusSpan) {
        statusSpan.textContent = i18n.t("messages.status_online_host", { host: data.hostname || i18n.t("messages.status_online") });
        statusSpan.style.color = "#2ecc71";
      }
      console.log(`[Sync] Ping OK: ${hostname}`, data);
    } else {
      if (statusSpan) {
        statusSpan.textContent = i18n.t("messages.status_error", { msg: "HTTP " + response.status });
        statusSpan.style.color = "#e74c3c";
      }
    }
  } catch (err) {
    console.warn(`[Sync] Ping failed for ${hostname}:`, err.message);
    if (statusSpan) {
      if (err.name === 'AbortError') {
        statusSpan.textContent = i18n.t("messages.status_timeout_5s");
      } else {
        statusSpan.textContent = i18n.t("messages.status_unreachable");
      }
      statusSpan.style.color = "#e74c3c";
    }
  }
}

// Test all synced timers
async function testAllSyncedTimers() {
  for (const timer of syncedTimers) {
    await testSyncedTimer(timer);
  }
}

// Test connection from slave to master
async function testMasterConnection() {
  const masterInput = document.getElementById("masterHostname");
  const statusDiv = document.getElementById("masterConnectionStatus");
  
  if (!masterInput || !statusDiv) return;
  
  let masterHostname = masterInput.value.trim();
  if (!masterHostname) {
    statusDiv.style.display = "block";
    statusDiv.style.backgroundColor = "rgba(231, 76, 60, 0.2)";
    statusDiv.style.color = "#e74c3c";
    statusDiv.textContent = i18n.t("messages.enter_master_hostname") || "Please enter master hostname/IP first";
    return;
  }
  
  // Add .local if not present and not an IP address
  if (!masterHostname.includes(".") || (!masterHostname.includes(":") && !masterHostname.match(/^\d+\.\d+\.\d+\.\d+$/))) {
    if (!masterHostname.includes(".")) {
      masterHostname += ".local";
    }
  }
  
  statusDiv.style.display = "block";
  statusDiv.style.backgroundColor = "rgba(52, 152, 219, 0.2)";
  statusDiv.style.color = "#3498db";
  statusDiv.textContent = i18n.t("messages.sync_step1");
  
  try {
    // Step 1: Test direct connection to master via browser fetch
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 5000);
    
    const response = await fetch(`http://${masterHostname}/timer/ping`, {
      method: "GET",
      signal: controller.signal
    });
    
    clearTimeout(timeoutId);
    
    if (response.ok) {
      const data = await response.json();
      console.log("[Slave] Master ping OK:", data);
      
      // Step 2: Test slave-to-master connection via backend
      statusDiv.textContent = i18n.t("messages.sync_step2");
      
      try {
        const backendResponse = await fetch("/timer/testSlaveToMaster", { method: "POST" });
        const backendData = await backendResponse.json();
        console.log("[Slave] Backend test response:", backendData);
        
        statusDiv.style.backgroundColor = "rgba(46, 204, 113, 0.2)";
        statusDiv.style.color = "#2ecc71";
        statusDiv.innerHTML = `<div>${i18n.t("messages.sync_browser_master_ok", { host: escapeHtml(data.hostname) })}</div><div>${i18n.t("messages.sync_firmware_sent")}</div>`;
      } catch (backendErr) {
        console.warn("[Slave] Backend test failed:", backendErr.message);
        statusDiv.style.backgroundColor = "rgba(241, 196, 15, 0.2)";
        statusDiv.style.color = "#f1c40f";
        statusDiv.innerHTML = `<div>${i18n.t("messages.sync_browser_master_ok_plain")}</div><div>${i18n.t("messages.sync_firmware_error", { msg: escapeHtml(backendErr.message) })}</div>`;
      }
    } else {
      statusDiv.style.backgroundColor = "rgba(231, 76, 60, 0.2)";
      statusDiv.style.color = "#e74c3c";
      statusDiv.textContent = i18n.t("messages.status_error", { msg: "HTTP " + response.status });
    }
  } catch (err) {
    console.warn("[Slave] Master ping failed:", err.message);
    statusDiv.style.backgroundColor = "rgba(231, 76, 60, 0.2)";
    statusDiv.style.color = "#e74c3c";
    if (err.name === 'AbortError') {
      statusDiv.textContent = i18n.t("messages.master_timeout") || "Connection timeout (5s)";
    } else {
      statusDiv.textContent = i18n.t("messages.master_unreachable") || "Master unreachable";
    }
  }
}

// Render the synced timers list UI (LEGACY - kept for backwards compatibility)
function renderSyncedTimersList() {
  // Now calls the new unified render function
  renderSyncDevicesList();
}

// Fetch this device's IP address
async function fetchThisDeviceAddress() {
  try {
    const response = await fetch('/timer/ping');
    if (response.ok) {
      const data = await response.json();
      // Try to get the IP from the request, fallback to hostname
      thisDeviceAddress = window.location.hostname || data.hostname || 'fpvgate.local';
      console.log('[Sync] This device address:', thisDeviceAddress);
      return thisDeviceAddress;
    }
  } catch (err) {
    console.warn('[Sync] Failed to fetch device address:', err.message);
    thisDeviceAddress = window.location.hostname || 'fpvgate.local';
  }
  return thisDeviceAddress;
}

// Initialize sync devices from legacy config
function initSyncDevicesFromConfig() {
  syncDevices = [];
  
  // Add "This Device" first
  let thisDeviceRole = 'personal';
  if (c5ReceiverSelected()) {
    thisDeviceRole = 'multi';
    raceSyncMode = 3;
  } else if (raceSyncMode === 1) {
    thisDeviceRole = 'master';
  } else if (raceSyncMode === 2) {
    thisDeviceRole = 'slave';
  }
  
  syncDevices.push({
    address: thisDeviceAddress || window.location.hostname || 'This Device',
    role: thisDeviceRole,
    isThisDevice: true
  });
  
  // Add synced timers (from master config) as slaves
  if (!c5ReceiverSelected() && syncedTimers && syncedTimers.length > 0) {
    syncedTimers.forEach(timer => {
      syncDevices.push({
        address: timer,
        role: 'slave',
        isThisDevice: false
      });
    });
  }
  
  // Add master hostname (from slave config) as master
  if (masterHostname && raceSyncMode === 2) {
    // Check if already in list
    const exists = syncDevices.some(d => d.address === masterHostname);
    if (!exists) {
      syncDevices.push({
        address: masterHostname,
        role: 'master',
        isThisDevice: false
      });
    }
  }
  
  console.log('[Sync] Initialized sync devices:', syncDevices);
}

// Map sync devices UI back to legacy config fields
function mapSyncDevicesToConfig() {
  // Find this device's role
  const thisDevice = syncDevices.find(d => d.isThisDevice);
  if (thisDevice) {
    if (thisDevice.role === 'multi') {
      raceSyncMode = 3;
    } else if (thisDevice.role === 'master') {
      raceSyncMode = 1;
    } else if (thisDevice.role === 'slave') {
      raceSyncMode = 2;
    } else {
      raceSyncMode = 0;
    }
  }
  
  // Find master (for slave config)
  const masterDevice = syncDevices.find(d => d.role === 'master' && !d.isThisDevice);
  masterHostname = masterDevice ? masterDevice.address : '';
  
  // Build syncedTimers array (all slaves except this device)
  syncedTimers = syncDevices
    .filter(d => d.role === 'slave' && !d.isThisDevice)
    .map(d => d.address);
  
  console.log('[Sync] Mapped config - mode:', raceSyncMode, 'master:', masterHostname, 'slaves:', syncedTimers);
  
  // Update UI elements that depend on mode
  updateRaceSyncMode(raceSyncMode, true);
}

// Render the unified sync devices list
function renderSyncDevicesList() {
  const container = document.getElementById("syncDevicesList");
  if (!container) return;
  
  // Ensure we have at least "This Device" in the list
  if (syncDevices.length === 0) {
    syncDevices.push({
      address: thisDeviceAddress || window.location.hostname || 'This Device',
      role: 'personal',
      isThisDevice: true
    });
  }
  
  let html = '';
  syncDevices.forEach((device, index) => {
    const safeId = escapeHtml(device.address.replace(/\./g, '-').replace(/:/g, '-'));
    const isThisDevice = device.isThisDevice;
    const displayName = escapeHtml(isThisDevice ? `${i18n.t("settings.sync.this_device") || "This Device"} (${device.address})` : device.address);
    
    // Check if there's already a master (other than this device if it's master)
    const hasMaster = syncDevices.some(d => d.role === 'master');
    const c5Locked = c5ReceiverSelected() && isThisDevice;
    const canBeMaster = !hasMaster || device.role === 'master';
    
    html += `
      <div style="display: flex; justify-content: space-between; align-items: center; padding: 10px 12px; background-color: ${isThisDevice ? 'color-mix(in srgb, var(--primary-color) 12%, var(--bg-secondary))' : 'var(--bg-secondary)'}; border-radius: 8px; margin-bottom: 8px;">
        <div style="flex: 1; display: flex; align-items: center; gap: 8px;">
          <span style="font-weight: ${isThisDevice ? 'bold' : 'normal'};">${displayName}</span>
          <span id="status-${safeId}" style="font-size: 12px; color: var(--secondary-color);"></span>
        </div>
        <div style="display: flex; gap: 8px; align-items: center;">
          <select onchange="updateDeviceRole(${index}, this.value)" style="padding: 4px 8px; font-size: 13px; min-width: 110px;">
            <option value="personal" ${device.role === 'personal' ? 'selected' : ''} ${c5Locked ? 'disabled' : ''}>${i18n.t("settings.sync.role_personal") || "Personal"}</option>
            <option value="master" ${device.role === 'master' ? 'selected' : ''} ${(!canBeMaster || c5Locked) ? 'disabled' : ''}>${i18n.t("settings.sync.role_master") || "Master"}</option>
            <option value="slave" ${device.role === 'slave' ? 'selected' : ''} ${c5Locked ? 'disabled' : ''}>${i18n.t("settings.sync.role_slave") || "Slave"}</option>
            ${isThisDevice ? `<option value="multi" ${device.role === 'multi' ? 'selected' : ''} ${c5Locked ? '' : 'disabled'}>Multi (C5)</option>` : ''}
          </select>
          ${!isThisDevice ? `
            <button onclick="testSyncDevice(${index})" style="padding: 4px 8px; background-color: var(--accent-color); font-size: 12px;" title="${i18n.t("settings.sync.test_connection")}">
              <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>
            </button>
            <button onclick="removeSyncDevice(${index})" style="padding: 4px 8px; background-color: #e74c3c; font-size: 12px;" title="${i18n.t("settings.sync.remove_device")}">X</button>
          ` : ''}
        </div>
      </div>
    `;
  });
  
  container.innerHTML = html;
  
  const thisDeviceNode = syncDevices.find(d => d.isThisDevice);
  const addPanel = document.getElementById('syncAddDevicePanel');
  if (addPanel) addPanel.style.display = c5ReceiverSelected() ? 'none' : 'block';

  // Update slave mode indicator
  const slaveIndicator = document.getElementById('slaveModeIndicator');
  if (slaveIndicator) {
    slaveIndicator.style.display = (thisDeviceNode && thisDeviceNode.role === 'slave') ? 'block' : 'none';
  }
}

// Add a new sync device
function addSyncDevice() {
  if (c5ReceiverSelected()) return;
  const input = document.getElementById('addSyncDeviceInput');
  if (!input) return;
  
  let address = input.value.trim();
  if (!address) {
    alert(i18n.t("messages.enter_device_address") || "Please enter a device address");
    return;
  }
  
  // Add .local if hostname without dots
  if (!address.includes('.')) {
    address += '.local';
  }
  
  // Check if already in list
  if (syncDevices.some(d => d.address === address)) {
    alert(i18n.t("messages.device_already_added") || "Device already in list");
    return;
  }
  
  // Max 6 devices total (including this device)
  if (syncDevices.length >= 6) {
    alert(i18n.t("messages.max_devices_reached") || "Maximum 6 devices allowed");
    return;
  }
  
  syncDevices.push({
    address: address,
    role: 'slave', // Default to slave
    isThisDevice: false
  });
  
  input.value = '';
  renderSyncDevicesList();
  mapSyncDevicesToConfig();
  autoSaveConfig();
  console.log('[Sync] Added device:', address);
}

// Remove a sync device by index
function removeSyncDevice(index) {
  if (index < 0 || index >= syncDevices.length) return;
  if (syncDevices[index].isThisDevice) return; // Can't remove this device
  
  const removed = syncDevices.splice(index, 1)[0];
  renderSyncDevicesList();
  mapSyncDevicesToConfig();
  autoSaveConfig();
  console.log('[Sync] Removed device:', removed.address);
}

// Update a device's role
function updateDeviceRole(index, newRole) {
  if (index < 0 || index >= syncDevices.length) return;
  
  const device = syncDevices[index];
  if (c5ReceiverSelected() && device.isThisDevice && newRole !== 'multi') newRole = 'multi';
  const oldRole = device.role;
  
  // If setting to master, clear any other master
  if (newRole === 'master') {
    syncDevices.forEach((d, i) => {
      if (i !== index && d.role === 'master') {
        d.role = 'slave'; // Demote to slave
      }
    });
  }
  
  device.role = newRole;
  console.log('[Sync] Updated device role:', device.address, oldRole, '->', newRole);
  
  renderSyncDevicesList();
  mapSyncDevicesToConfig();
  autoSaveConfig();
}

// Test connection to a sync device
async function testSyncDevice(index) {
  if (index < 0 || index >= syncDevices.length) return;
  
  const device = syncDevices[index];
  const safeId = device.address.replace(/\./g, '-').replace(/:/g, '-');
  const statusSpan = document.getElementById(`status-${safeId}`);
  
  if (statusSpan) {
    statusSpan.textContent = i18n.t("messages.status_testing");
    statusSpan.style.color = 'var(--secondary-color)';
  }
  
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 5000);
    
    const response = await fetch(`http://${device.address}/timer/ping`, {
      method: 'GET',
      signal: controller.signal
    });
    
    clearTimeout(timeoutId);
    
    if (response.ok) {
      const data = await response.json();
      if (statusSpan) {
        statusSpan.textContent = i18n.t("messages.status_online");
        statusSpan.style.color = '#2ecc71';
      }
      console.log(`[Sync] Ping OK: ${device.address}`, data);
    } else {
      if (statusSpan) {
        statusSpan.textContent = i18n.t("messages.status_error", { msg: "HTTP " + response.status });
        statusSpan.style.color = '#e74c3c';
      }
    }
  } catch (err) {
    console.warn(`[Sync] Ping failed for ${device.address}:`, err.message);
    if (statusSpan) {
      if (err.name === 'AbortError') {
        statusSpan.textContent = i18n.t("messages.status_timeout");
      } else {
        statusSpan.textContent = i18n.t("messages.status_unreachable");
      }
      statusSpan.style.color = '#e74c3c';
    }
  }
}

// Test all sync devices
async function testAllSyncDevices() {
  for (let i = 0; i < syncDevices.length; i++) {
    if (!syncDevices[i].isThisDevice) {
      await testSyncDevice(i);
    }
  }
}

// EventSource initialization moved to setupWiFiEvents() function above

function setBandChannelIndex(freq) {
  for (var i = 0; i < freqLookup.length; i++) {
    for (var j = 0; j < freqLookup[i].length; j++) {
      if (freqLookup[i][j] == freq) {
        const bandDef = bandDefinitions[i];
        if (bandDef) {
          // Switch system if this band belongs to a different one
          if (currentSystem !== bandDef.system) {
            currentSystem = bandDef.system;
            if (systemSelect) systemSelect.value = currentSystem;
            if (calibSystemSelect) calibSystemSelect.value = currentSystem;
            populateBandsBySystem(currentSystem, bandSelect);
            populateBandsBySystem(currentSystem, calibBandSelect);
          }
          // Find the option by value in the filtered dropdown (not by raw freqLookup index)
          const bandOption = Array.from(bandSelect.options).find(opt => opt.value === bandDef.value);
          if (bandOption) bandSelect.value = bandDef.value;
          channelSelect.selectedIndex = j;
          updateChannelAvailability(bandSelect);
        }
        return; // Stop at first match - prevents overwriting with digital band duplicates
      }
    }
  }
}

// Theme functionality
function changeTheme() {
  const theme = document.getElementById("themeSelect").value;
  const customSection = document.getElementById("customThemeSection");
  
  // Show/hide custom theme section
  if (customSection) {
    customSection.style.display = theme === "custom" ? "block" : "none";
  }
  
  if (theme === "lighter") {
    document.documentElement.removeAttribute("data-theme");
  } else if (theme === "custom") {
    document.documentElement.setAttribute("data-theme", "custom");
    // Apply custom colors from inputs or saved config
    loadCustomThemeColors();
  } else {
    document.documentElement.setAttribute("data-theme", theme);
  }
  updateThemeLogos(theme);
  cacheThemeForPreload(theme);
  autoSaveConfig(); // Save to device
}

function updateCustomTheme() {
  const bgColor = document.getElementById("customBgColor")?.value || "#263238";
  const primaryColor = document.getElementById("customPrimaryColor")?.value || "#009688";
  const textColor = document.getElementById("customTextColor")?.value || "#B0BEC5";
  const menuColor = document.getElementById("customMenuColor")?.value || "#37474F";
  const secondaryColor = document.getElementById("customSecondaryColor")?.value || "#607D8B";
  
  // Calculate darker version of primary color for hover states
  const primaryDark = adjustBrightness(primaryColor, -20);
  const borderColor = menuColor;
  
  // Apply custom CSS variables to root
  const root = document.documentElement;
  root.style.setProperty("--custom-background", bgColor);
  root.style.setProperty("--custom-primary", primaryColor);
  root.style.setProperty("--custom-primary-dark", primaryDark);
  root.style.setProperty("--custom-text", textColor);
  root.style.setProperty("--custom-menu", menuColor);
  root.style.setProperty("--custom-secondary", secondaryColor);
  root.style.setProperty("--custom-border", borderColor);

  // Custom colours are browser-local; persist them in localStorage and refresh logos
  updateThemeLogos("custom");
  cacheThemeForPreload("custom");
  autoSaveConfig(); // Keep device theme selection synced
}

function loadCustomThemeColors() {
  // Load custom colors from inputs (they get populated from config on load)
  const bgColor = document.getElementById("customBgColor")?.value || "#263238";
  const primaryColor = document.getElementById("customPrimaryColor")?.value || "#009688";
  const textColor = document.getElementById("customTextColor")?.value || "#B0BEC5";
  const menuColor = document.getElementById("customMenuColor")?.value || "#37474F";
  const secondaryColor = document.getElementById("customSecondaryColor")?.value || "#607D8B";
  
  const primaryDark = adjustBrightness(primaryColor, -20);
  
  const root = document.documentElement;
  root.style.setProperty("--custom-background", bgColor);
  root.style.setProperty("--custom-primary", primaryColor);
  root.style.setProperty("--custom-primary-dark", primaryDark);
  root.style.setProperty("--custom-text", textColor);
  root.style.setProperty("--custom-menu", menuColor);
  root.style.setProperty("--custom-secondary", secondaryColor);
  root.style.setProperty("--custom-border", menuColor);
}

function resetCustomTheme() {
  // Reset to default custom theme colors
  const bgInput = document.getElementById("customBgColor");
  const primaryInput = document.getElementById("customPrimaryColor");
  const textInput = document.getElementById("customTextColor");
  const menuInput = document.getElementById("customMenuColor");
  const secondaryInput = document.getElementById("customSecondaryColor");
  
  if (bgInput) bgInput.value = "#263238";
  if (primaryInput) primaryInput.value = "#009688";
  if (textInput) textInput.value = "#B0BEC5";
  if (menuInput) menuInput.value = "#37474F";
  if (secondaryInput) secondaryInput.value = "#607D8B";
  
  updateCustomTheme();
}

function adjustBrightness(hex, percent) {
  // Adjust hex color brightness by percent (-100 to 100)
  const num = parseInt(hex.replace("#", ""), 16);
  const amt = Math.round(2.55 * percent);
  const R = Math.max(0, Math.min(255, (num >> 16) + amt));
  const G = Math.max(0, Math.min(255, ((num >> 8) & 0x00FF) + amt));
  const B = Math.max(0, Math.min(255, (num & 0x0000FF) + amt));
  return "#" + (0x1000000 + R * 0x10000 + G * 0x100 + B).toString(16).slice(1).toUpperCase();
}

function updateThemeLogos(theme) {
  // Light themes list
  const lightThemes = new Set(["lighter", "github", "onelight", "solarizedlight", "lightowl"]);
  // For custom theme, determine if it's light based on background color
  let isLight = lightThemes.has(theme);
  if (theme === "custom") {
    const bgColor = document.getElementById("customBgColor")?.value || "#263238";
    isLight = isLightColor(bgColor);
  }
  const favicon = document.getElementById("favicon");
  const headerLogo = document.getElementById("headerLogo");
  const logoPath = isLight ? "logo-black.svg" : "logo-white.svg";
  if (favicon) {
    favicon.href = logoPath;
    favicon.type = "image/svg+xml";
  }
  if (headerLogo) headerLogo.src = logoPath;
}

function isLightColor(hex) {
  // Calculate perceived brightness
  const num = parseInt(hex.replace("#", ""), 16);
  const R = (num >> 16) & 0xFF;
  const G = (num >> 8) & 0xFF;
  const B = num & 0xFF;
  // Using relative luminance formula
  const brightness = (R * 299 + G * 587 + B * 114) / 1000;
  return brightness > 128;
}

function loadDarkMode() {
  // Theme is now loaded from device config on page load
  // This function is kept for compatibility but may not be needed
  const themeSelect = document.getElementById("themeSelect");
  if (themeSelect && themeSelect.value) {
    const theme = themeSelect.value;
    const customSection = document.getElementById("customThemeSection");
    
    if (customSection) {
      customSection.style.display = theme === "custom" ? "block" : "none";
    }
    
    if (theme === "custom") {
      document.documentElement.setAttribute("data-theme", "custom");
      loadCustomThemeColors();
    } else if (theme !== "lighter") {
      document.documentElement.setAttribute("data-theme", theme);
    }
    updateThemeLogos(theme);
  }
}

// Manual lap addition
function addManualLap() {
  // Use the current lap timer value (time since last gate crossing)
  if (!currentLapStartMs) {
    console.warn("[Manual Lap] No lap timer running");
    return;
  }
  
  const lapTimeMs = Date.now() - currentLapStartMs;
  
  console.log("[Manual Lap] Recording lap time:", lapTimeMs, "ms (", (lapTimeMs / 1000).toFixed(2), "s)");

  // Send lap to backend to broadcast to all clients (including OSD)
  fetch("/timer/addLap", {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ lapTime: lapTimeMs }),
  })
    .then((response) => response.json())
    .then((data) => console.log("Manual lap broadcasted:", data))
    .catch((err) => console.error("Failed to broadcast manual lap:", err));

  // Note: The lap will be added via EventSource lap event
  // No need to call addLap() here as it will come back through the event stream
}

// Lap Analysis
let currentAnalysisMode = "history";

// Color palette for bar variations
const barColors = [
  ["#42A5F5", "#1E88E5"], // Blue
  ["#66BB6A", "#43A047"], // Green
  ["#FFA726", "#FB8C00"], // Orange
  ["#AB47BC", "#8E24AA"], // Purple
  ["#26C6DA", "#00ACC1"], // Cyan
  ["#FFCA28", "#FFB300"], // Amber
  ["#EF5350", "#E53935"], // Red
  ["#5C6BC0", "#3F51B5"], // Indigo
  ["#EC407A", "#D81B60"], // Pink
  ["#78909C", "#607D8B"], // Blue Grey
];

function switchAnalysisMode(mode) {
  currentAnalysisMode = mode;
  // Update tab styling
  document.querySelectorAll(".analysis-tab").forEach((tab) => {
    tab.classList.remove("active");
  });
  event.target.classList.add("active");
  // Re-render analysis
  updateAnalysisView();
}

function updateAnalysisView() {
  if (lapTimes.length === 0) {
    document.getElementById("analysisContent").innerHTML = `<p class="no-data">${i18n.t("analysis.no_data")}</p>`;
    return;
  }

  // Update stats boxes
  updateStatsBoxes();

  // Update chart view
  switch (currentAnalysisMode) {
    case "history":
      renderLapHistory();
      break;
    case "fastestRound":
      renderFastestRound();
      break;
  }
}

function updateStatsBoxes() {
  if (lapTimes.length === 0) {
    document.getElementById("statFastest").textContent = "--";
    document.getElementById("statFastestLapNo").textContent = "";
    document.getElementById("statFastest3Consec").textContent = "--";
    document.getElementById("statFastest3ConsecLaps").textContent = "";
    document.getElementById("statMedian").textContent = "--";
    document.getElementById("statBest3").textContent = "--";
    document.getElementById("statBest3Laps").textContent = "";
    return;
  }

  // Fastest Lap (excluding Gate 1 which is just passing through to start)
  const validLaps = lapTimes.slice(1); // Skip Gate 1
  if (validLaps.length === 0) {
    document.getElementById("statFastest").textContent = "--";
    document.getElementById("statFastestLapNo").textContent = i18n.t("analysis.need_1_lap");
  } else {
    const fastest = Math.min(...validLaps);
    const fastestIndex = validLaps.indexOf(fastest) + 1; // +1 to account for skipped Gate 1
    document.getElementById("statFastest").textContent = `${fastest.toFixed(2)}${i18n.t("race.table.seconds_short")}`;
    document.getElementById("statFastestLapNo").textContent = i18n.t("race.lap_counter", { n: fastestIndex });
  }

  // Fastest 3 Consecutive Laps (for RaceGOW format) - skip Gate 1
  if (validLaps.length >= 3) {
    let fastestConsecTime = Infinity;
    let fastestConsecStart = -1;

    // Check all consecutive 3-lap windows (starting from Lap 1, not Gate 1)
    for (let i = 0; i <= validLaps.length - 3; i++) {
      const consecTime = validLaps[i] + validLaps[i + 1] + validLaps[i + 2];
      if (consecTime < fastestConsecTime) {
        fastestConsecTime = consecTime;
        fastestConsecStart = i + 1; // +1 to account for skipped Gate 1
      }
    }

    document.getElementById("statFastest3Consec").textContent = `${fastestConsecTime.toFixed(2)}${i18n.t("race.table.seconds_short")}`;
    const lapNums = `L${fastestConsecStart}-L${fastestConsecStart + 1}-L${fastestConsecStart + 2}`;
    document.getElementById("statFastest3ConsecLaps").textContent = lapNums;
  } else {
    document.getElementById("statFastest3Consec").textContent = "--";
    document.getElementById("statFastest3ConsecLaps").textContent = i18n.t("analysis.need_3_laps");
  }

  // Median Lap (excluding Gate 1)
  if (validLaps.length === 0) {
    document.getElementById("statMedian").textContent = "--";
  } else {
    const sorted = [...validLaps].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    const median = sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
    document.getElementById("statMedian").textContent = median.toFixed(2) + i18n.t("race.table.seconds_short");
  }

  // Best 3 Laps (sum of 3 fastest individual laps) - skip Gate 1
  if (validLaps.length >= 3) {
    const lapsWithIndex = validLaps.map((time, index) => ({ time, index: index + 1 })); // +1 for actual lap number
    lapsWithIndex.sort((a, b) => a.time - b.time);
    const best3 = lapsWithIndex.slice(0, 3);
    const totalTime = best3.reduce((sum, l) => sum + l.time, 0);
    const lapNumbers = best3
      .map((l) => `L${l.index}`)
      .sort()
      .join(", ");
    document.getElementById("statBest3").textContent = `${totalTime.toFixed(2)}${i18n.t("race.table.seconds_short")}`;
    document.getElementById("statBest3Laps").textContent = lapNumbers;
  } else {
    document.getElementById("statBest3").textContent = "--";
    document.getElementById("statBest3Laps").textContent = i18n.t("analysis.need_3_laps");
  }
}

function renderLapHistory() {
  // Skip Gate 1 (index 0) and show only actual laps
  const validLaps = lapTimes.slice(1); // Skip Gate 1
  if (validLaps.length === 0) {
    document.getElementById("analysisContent").innerHTML = `<p class="no-data">${i18n.t("analysis.no_data")}</p>`;
    return;
  }

  // Show last 10 valid laps (or all if less than 10)
  const recentLaps = validLaps.slice(-10);
  const startIndex = Math.max(0, validLaps.length - 10);
  const maxTime = Math.max(...recentLaps);

  let html = '<div class="analysis-bars">';
  recentLaps.forEach((time, index) => {
    const lapNumber = startIndex + index + 1; // Lap 1, 2, 3... (not Gate 1)
    const colorIndex = (startIndex + index) % barColors.length;
    html += createBarItemWithColor(i18n.t("race.lap_counter", { n: lapNumber }), time, maxTime, time.toFixed(2) + i18n.t("race.table.seconds_short"), colorIndex);
  });
  html += "</div>";

  if (validLaps.length > 10) {
    html += `<p style="text-align: center; margin-top: 16px; color: var(--secondary-color); font-size: 14px;">${i18n.t("analysis.showing_last_10", { n: validLaps.length })}</p>`;
  }

  document.getElementById("analysisContent").innerHTML = html;
}

function renderFastestRound() {
  // Skip Gate 1 (index 0) and only analyze actual laps
  const validLaps = lapTimes.slice(1); // Skip Gate 1
  if (validLaps.length < 3) {
    document.getElementById("analysisContent").innerHTML = `<p class="no-data">${i18n.t("analysis.no_data_3_laps")}</p>`;
    return;
  }

  // Find best consecutive 3 laps from valid laps only
  let bestTime = Infinity;
  let bestStartIndex = 0;

  for (let i = 0; i <= validLaps.length - 3; i++) {
    const sum = validLaps[i] + validLaps[i + 1] + validLaps[i + 2];
    if (sum < bestTime) {
      bestTime = sum;
      bestStartIndex = i;
    }
  }

  const lap1 = validLaps[bestStartIndex];
  const lap2 = validLaps[bestStartIndex + 1];
  const lap3 = validLaps[bestStartIndex + 2];
  const maxTime = Math.max(lap1, lap2, lap3);

  let html = '<div class="analysis-bars">';
  // bestStartIndex is in validLaps array, so add 1 for actual lap number (Lap 1, 2, 3...)
  html += createBarItemWithColor(i18n.t("race.lap_counter", { n: bestStartIndex + 1 }), lap1, maxTime, `${lap1.toFixed(2)}${i18n.t("race.table.seconds_short")}`, 0);
  html += createBarItemWithColor(i18n.t("race.lap_counter", { n: bestStartIndex + 2 }), lap2, maxTime, `${lap2.toFixed(2)}${i18n.t("race.table.seconds_short")}`, 1);
  html += createBarItemWithColor(i18n.t("race.lap_counter", { n: bestStartIndex + 3 }), lap3, maxTime, `${lap3.toFixed(2)}${i18n.t("race.table.seconds_short")}`, 2);
  html += "</div>";
  html += `<p style="text-align: center; margin-top: 16px; font-weight: bold; color: var(--primary-color);">${i18n.t("analysis.total", { n: bestTime.toFixed(2) })}</p>`;

  document.getElementById("analysisContent").innerHTML = html;
}

function createBarItemWithColor(label, time, maxTime, displayTime, colorIndex) {
  const percentage = (time / maxTime) * 100;
  const colors = barColors[colorIndex % barColors.length];
  return `
    <div class="bar-item">
      <div class="bar-label">${label}</div>
      <div class="bar-container">
        <div class="bar-fill" style="width: ${percentage}%; background: linear-gradient(90deg, ${colors[0]}, ${colors[1]});">
          <span class="bar-time">${displayTime}</span>
        </div>
      </div>
    </div>
  `;
}
function setRaceStatBox(id, seconds, sublabel) {
  const valueEl = document.getElementById(id);
  const subEl = document.getElementById(id + "Sub");
  if (valueEl) valueEl.textContent = seconds == null ? "--" : `${seconds.toFixed(2)}s`;
  if (subEl) subEl.textContent = seconds == null ? "" : sublabel;
}

// The four boxes above the charts. stats: the single-pilot race's, or a C5
// race leader's. pilots: a C5 race's per-pilot stats (computeC5PilotStats),
// where fastest lap and fastest 3 consecutive are the best of any pilot.
function renderAlwaysOnRaceStats(stats, pilots, leaderName) {
  let fastest = stats ? { s: stats, name: "" } : null;
  let consec = stats && stats.fastest3ConsecValue != null ? fastest : null;
  if (pilots) {
    fastest = consec = null;
    for (const p of pilots) {
      if (!fastest || p.stats.fastest < fastest.s.fastest) fastest = { s: p.stats, name: p.name };
      if (p.stats.fastest3ConsecValue != null && (!consec || p.stats.fastest3ConsecValue < consec.s.fastest3ConsecValue)) {
        consec = { s: p.stats, name: p.name };
      }
    }
  }
  const who = (name, detail) => (name ? `${name} \u00b7 ${detail}` : detail);
  setRaceStatBox("raceAlwaysFastest", fastest && fastest.s.fastest, fastest && who(fastest.name, `Lap ${fastest.s.fastestIndex}`));
  setRaceStatBox("raceAlwaysFastest3Consec", consec && consec.s.fastest3ConsecValue, consec && who(consec.name, consec.s.fastest3ConsecLaps));
  setRaceStatBox("raceAlwaysBest3", stats && stats.best3Value, stats && who(leaderName, stats.best3Laps));
  setRaceStatBox("raceAlwaysMedian", stats && stats.median, leaderName || "");
}

// ============================================
// Race Analysis (Multi-Pilot + Personal Tabbed Analytics)
// ============================================
// A new key: the old one ("raceAnalyticsDisplaySettings") stored Consistency
// off for anyone who had changed a panel, and it now opens first.
const RACE_ANALYTICS_STORAGE_KEY = "raceAnalyticsCharts";
const RACE_ANALYTICS_DEFAULTS = {
  consistency: true,
  lapTimes: true,
};
let raceAnalyticsDisplaySettings = loadRaceAnalyticsDisplaySettings();
let currentRaceAnalyticsTab = "consistency";

// Pilot color palette for charts
const pilotColors = [
  "#FF6384", "#36A2EB", "#FFCE56", "#4BC0C0", "#9966FF",
  "#FF9F40", "#7CFC00", "#FF69B4", "#00CED1", "#FFD700"
];

function loadRaceAnalyticsDisplaySettings() {
  try {
    const raw = localStorage.getItem(RACE_ANALYTICS_STORAGE_KEY);
    if (!raw) return { ...RACE_ANALYTICS_DEFAULTS };
    const parsed = JSON.parse(raw);
    return {
      consistency: parsed.consistency !== false,
      lapTimes: parsed.lapTimes !== false,
    };
  } catch (err) {
    console.warn("[RaceAnalysis] Failed to parse display settings, using defaults:", err);
    return { ...RACE_ANALYTICS_DEFAULTS };
  }
}

function saveRaceAnalyticsDisplaySettings() {
  localStorage.setItem(RACE_ANALYTICS_STORAGE_KEY, JSON.stringify(raceAnalyticsDisplaySettings));
}

function getEnabledRaceAnalyticsTabs() {
  const order = ["consistency", "lapTimes"];
  return order.filter((key) => !!raceAnalyticsDisplaySettings[key]);
}

function getRaceAnalyticsTabLabel(tabKey) {
  if (tabKey === "lapTimes") return i18n.t("analysis.panel_lap_times");
  if (tabKey === "consistency") return i18n.t("analysis.panel_consistency");
  return tabKey;
}

function syncRaceAnalyticsToggleUI() {
  const lapToggle = document.getElementById("raceAnalyticsToggleLapTimes");
  if (lapToggle) lapToggle.checked = !!raceAnalyticsDisplaySettings.lapTimes;
  const consistencyToggle = document.getElementById("raceAnalyticsToggleConsistency");
  if (consistencyToggle) consistencyToggle.checked = !!raceAnalyticsDisplaySettings.consistency;
}

function toggleRaceAnalyticsPanel(panelKey, enabled) {
  if (!(panelKey in RACE_ANALYTICS_DEFAULTS)) return;

  raceAnalyticsDisplaySettings[panelKey] = enabled;
  if (!raceAnalyticsDisplaySettings[currentRaceAnalyticsTab]) {
    const fallback = getEnabledRaceAnalyticsTabs()[0];
    currentRaceAnalyticsTab = fallback || "consistency";
  }
  saveRaceAnalyticsDisplaySettings();
  syncRaceAnalyticsToggleUI();
  updateAnalysisSectionVisibility();
  updateRaceAnalysisView();
}

function switchRaceAnalyticsTab(tabKey) {
  if (!raceAnalyticsDisplaySettings[tabKey]) return;
  currentRaceAnalyticsTab = tabKey;
  updateRaceAnalysisView();
}
// laps: seconds, [0] = Gate 1. The single-pilot race's by default.
function computeRaceStats(laps = lapTimes) {
  const validLaps = laps.slice(1);
  if (validLaps.length === 0) {
    return null;
  }

  const fastest = Math.min(...validLaps);
  const fastestIndex = validLaps.indexOf(fastest) + 1;

  let fastest3ConsecValue = null;
  let fastest3ConsecLaps = null;
  if (validLaps.length >= 3) {
    let best = Infinity;
    let bestStart = -1;
    for (let i = 0; i <= validLaps.length - 3; i++) {
      const total = validLaps[i] + validLaps[i + 1] + validLaps[i + 2];
      if (total < best) {
        best = total;
        bestStart = i + 1;
      }
    }
    fastest3ConsecValue = best;
    fastest3ConsecLaps = `L${bestStart}-L${bestStart + 1}-L${bestStart + 2}`;
  }

  const sorted = [...validLaps].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];

  let best3Value = null;
  let best3Laps = null;
  if (validLaps.length >= 3) {
    const top3 = validLaps
      .map((time, idx) => ({ time, idx: idx + 1 }))
      .sort((a, b) => a.time - b.time)
      .slice(0, 3);
    best3Value = top3.reduce((s, l) => s + l.time, 0);
    best3Laps = top3.map((l) => `L${l.idx}`).sort().join(", ");
  }
  return {
    fastest,
    fastestIndex,
    fastest3ConsecValue,
    fastest3ConsecLaps,
    best3Value,
    best3Laps,
    median,
  };
}

// A C5 multi-pilot race's stats, one entry per racer with a lap; null
// otherwise. Its laps are in c5Race, so the global lapTimes stays empty.
function computeC5PilotStats() {
  if (!c5MultiRaceView()) return null;
  return collectAllPilotsData()
    .map((p) => ({ name: p.name, color: p.color, stats: computeRaceStats(p.lapTimes) }))
    .filter((p) => p.stats);
}

function updateRaceAnalysisView() {
  const tabsContainer = document.getElementById("raceAnalyticsTabs");
  const contentContainer = document.getElementById("raceAnalysisContent");
  const emptyMessage = document.getElementById("raceAnalysisEmptyMessage");
  const enabledTabs = getEnabledRaceAnalyticsTabs();
  const pilotStats = computeC5PilotStats();
  // Best 3 and median follow the leader in a C5 race, as its history entry does.
  const leader = pilotStats && c5Race.active ? c5RaceLeader() : null;
  const stats = pilotStats ? (leader ? computeRaceStats(leader.laps) : null) : computeRaceStats();
  // Name the leader only when there is more than one pilot to tell apart.
  const leaderName = leader && pilotStats.length > 1 ? leader.racer.label : "";

  renderAlwaysOnRaceStats(stats, pilotStats, leaderName);

  if (emptyMessage) emptyMessage.style.display = enabledTabs.length > 0 ? "none" : "block";
  if (!tabsContainer || !contentContainer) return;

  contentContainer.style.display = enabledTabs.length ? "" : "none";
  if (enabledTabs.length === 0) {
    tabsContainer.innerHTML = "";
    return;
  }

  if (!enabledTabs.includes(currentRaceAnalyticsTab)) {
    currentRaceAnalyticsTab = enabledTabs[0];
  }

  tabsContainer.innerHTML = enabledTabs
    .map((tabKey) => `<button class="analysis-tab ${tabKey === currentRaceAnalyticsTab ? "active" : ""}" onclick="switchRaceAnalyticsTab('${tabKey}')">${getRaceAnalyticsTabLabel(tabKey)}</button>`)
    .join("");

  const pilots = collectAllPilotsData();
  if (currentRaceAnalyticsTab === "lapTimes") {
    renderLapTimesChart(pilots, "raceAnalysisContent");
    return;
  }
  if (currentRaceAnalyticsTab === "consistency") {
    renderConsistencyChart(pilots, "raceAnalysisContent");
  }
}

function collectAllPilotsData() {
  const pilots = [];

  if (c5MultiRaceView()) {
    for (const r of c5RaceRacers()) {
      pilots.push({ name: r.label, color: r.color, lapTimes: (c5Race.laps[r.slot] || []).slice(), isLocal: false });
    }
    return pilots;
  }

  // Add local pilot
  const localPilotInfo = getLocalPilotInfo();
  const localColorHex = document.getElementById("pilotColor")?.value || "#0080FF";
  pilots.push({
    name: localPilotInfo.pilotName || "Local",
    color: localColorHex,
    lapTimes: lapTimes.slice(), // Copy array
    isLocal: true
  });
  
  // Add remote pilots (in master mode)
  if (raceSyncMode === 1) {
    for (const hostname of Object.keys(remotePilots)) {
      const pilot = remotePilots[hostname];
      const colorHex = pilot.pilotColor ? '#' + pilot.pilotColor.toString(16).padStart(6, '0') : pilotColors[pilots.length % pilotColors.length];
      pilots.push({
        name: pilot.pilotName || hostname,
        color: colorHex,
        lapTimes: pilot.lapTimes || [],
        isLocal: false
      });
    }
  }
  
  return pilots;
}

function renderLapTimesChart(pilots, containerId = "raceAnalysisContent") {
  const container = document.getElementById(containerId);
  if (!container) return;
  
  // Find max laps and time range
  let maxLaps = 0;
  let minTime = Infinity;
  let maxTime = 0;
  
  pilots.forEach(pilot => {
    const validLaps = pilot.lapTimes.slice(1); // Skip gate 1
    if (validLaps.length > maxLaps) maxLaps = validLaps.length;
    validLaps.forEach(t => {
      if (t < minTime) minTime = t;
      if (t > maxTime) maxTime = t;
    });
  });
  
  if (maxLaps < 1) {
    container.innerHTML = `<p class="no-data">${i18n.t("analysis.no_lap_chart")}</p>`;
    return;
  }
  
  // Chart dimensions
  const width = 800;
  const height = 300;
  const padding = { top: 20, right: 20, bottom: 40, left: 50 };
  const chartWidth = width - padding.left - padding.right;
  const chartHeight = height - padding.top - padding.bottom;
  
  // Add padding to time range
  const timeRange = maxTime - minTime || 1;
  minTime = Math.max(0, minTime - timeRange * 0.1);
  maxTime = maxTime + timeRange * 0.1;
  
  // Build SVG
  let svg = `<svg viewBox="0 0 ${width} ${height}" style="width: 100%; max-width: ${width}px; height: auto;">`;
  
  // Grid lines
  svg += '<g class="grid" stroke="var(--border-color)" stroke-opacity="0.3">';
  for (let i = 0; i <= 5; i++) {
    const y = padding.top + (chartHeight / 5) * i;
    svg += `<line x1="${padding.left}" y1="${y}" x2="${width - padding.right}" y2="${y}" />`;
  }
  for (let i = 0; i <= maxLaps; i++) {
    const x = padding.left + (chartWidth / maxLaps) * i;
    svg += `<line x1="${x}" y1="${padding.top}" x2="${x}" y2="${height - padding.bottom}" />`;
  }
  svg += '</g>';
  
  // Y-axis labels (time)
  svg += '<g class="y-axis" fill="var(--text-color)" font-size="11">';
  for (let i = 0; i <= 5; i++) {
    const y = padding.top + (chartHeight / 5) * i;
    const time = maxTime - ((maxTime - minTime) / 5) * i;
    svg += `<text x="${padding.left - 8}" y="${y + 4}" text-anchor="end">${time.toFixed(1)}s</text>`;
  }
  svg += '</g>';
  
  // X-axis labels (laps)
  svg += '<g class="x-axis" fill="var(--text-color)" font-size="11">';
  for (let i = 1; i <= maxLaps; i++) {
    const x = padding.left + (chartWidth / maxLaps) * (i - 0.5);
    svg += `<text x="${x}" y="${height - padding.bottom + 20}" text-anchor="middle">L${i}</text>`;
  }
  svg += `<text x="${width / 2}" y="${height - 5}" text-anchor="middle" font-size="12" fill="var(--secondary-color)">${i18n.t("analysis.axis_lap")}</text>`;
  svg += '</g>';
  
  // Draw lines and points for each pilot
  pilots.forEach((pilot, pilotIdx) => {
    const validLaps = pilot.lapTimes.slice(1); // Skip gate 1
    if (validLaps.length < 1) return;
    
    // Build path points
    const points = [];
    validLaps.forEach((time, lapIdx) => {
      const x = padding.left + (chartWidth / maxLaps) * (lapIdx + 0.5);
      const y = padding.top + chartHeight - ((time - minTime) / (maxTime - minTime)) * chartHeight;
      points.push({ x, y, time });
    });
    
    // Draw smooth curve using catmull-rom spline converted to bezier
    if (points.length > 1) {
      let pathD = `M ${points[0].x} ${points[0].y}`;
      for (let i = 0; i < points.length - 1; i++) {
        const p0 = points[Math.max(0, i - 1)];
        const p1 = points[i];
        const p2 = points[i + 1];
        const p3 = points[Math.min(points.length - 1, i + 2)];
        
        // Catmull-Rom to Bezier conversion
        const cp1x = p1.x + (p2.x - p0.x) / 6;
        const cp1y = p1.y + (p2.y - p0.y) / 6;
        const cp2x = p2.x - (p3.x - p1.x) / 6;
        const cp2y = p2.y - (p3.y - p1.y) / 6;
        
        pathD += ` C ${cp1x} ${cp1y}, ${cp2x} ${cp2y}, ${p2.x} ${p2.y}`;
      }
      svg += `<path d="${pathD}" fill="none" stroke="${pilot.color}" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" />`;
    }
    
    // Draw points
    points.forEach(p => {
      svg += `<circle cx="${p.x}" cy="${p.y}" r="5" fill="${pilot.color}" stroke="white" stroke-width="1.5" />`;
    });
  });
  
  svg += '</svg>';
  container.innerHTML = svg;
}

function renderConsistencyChart(pilots, containerId = "raceAnalysisContent") {
  const container = document.getElementById(containerId);
  if (!container) return;
  
  // Calculate box plot statistics for each pilot
  const pilotStats = pilots.map(pilot => {
    const validLaps = pilot.lapTimes.slice(1).filter(t => t > 0); // Skip gate 1
    if (validLaps.length < 2) return null;
    
    const sorted = [...validLaps].sort((a, b) => a - b);
    const n = sorted.length;
    const q1Idx = Math.floor(n * 0.25);
    const q3Idx = Math.floor(n * 0.75);
    
    const min = sorted[0];
    const max = sorted[n - 1];
    const q1 = sorted[q1Idx];
    const q3 = sorted[q3Idx];
    const median = n % 2 === 0 ? (sorted[n/2 - 1] + sorted[n/2]) / 2 : sorted[Math.floor(n/2)];
    const iqr = q3 - q1;
    const whiskerMin = Math.max(min, q1 - 1.5 * iqr);
    const whiskerMax = Math.min(max, q3 + 1.5 * iqr);
    
    // Find outliers
    const outliers = validLaps.filter(t => t < whiskerMin || t > whiskerMax);
    
    return {
      name: pilot.name,
      color: pilot.color,
      min, max, q1, q3, median, whiskerMin, whiskerMax, outliers,
      allLaps: validLaps
    };
  }).filter(s => s !== null);
  
  if (pilotStats.length === 0) {
    container.innerHTML = `<p class="no-data">${i18n.t("analysis.no_consistency_chart")}</p>`;
    return;
  }
  
  // Find time range across all pilots
  let globalMin = Infinity;
  let globalMax = 0;
  pilotStats.forEach(s => {
    if (s.min < globalMin) globalMin = s.min;
    if (s.max > globalMax) globalMax = s.max;
  });
  
  const timeRange = globalMax - globalMin || 1;
  globalMin = Math.max(0, globalMin - timeRange * 0.1);
  globalMax = globalMax + timeRange * 0.1;
  
  // Chart dimensions
  const width = 800;
  const rowHeight = 40;
  const height = pilotStats.length * rowHeight + 80;
  const padding = { top: 20, right: 30, bottom: 50, left: 100 };
  const chartWidth = width - padding.left - padding.right;
  
  // Build SVG
  let svg = `<svg viewBox="0 0 ${width} ${height}" style="width: 100%; max-width: ${width}px; height: auto;">`;
  
  // Grid lines (vertical)
  svg += '<g class="grid" stroke="var(--border-color)" stroke-opacity="0.3">';
  for (let i = 0; i <= 10; i++) {
    const x = padding.left + (chartWidth / 10) * i;
    svg += `<line x1="${x}" y1="${padding.top}" x2="${x}" y2="${height - padding.bottom}" />`;
  }
  svg += '</g>';
  
  // X-axis labels (time)
  svg += '<g class="x-axis" fill="var(--text-color)" font-size="11">';
  for (let i = 0; i <= 10; i++) {
    const x = padding.left + (chartWidth / 10) * i;
    const time = globalMin + ((globalMax - globalMin) / 10) * i;
    svg += `<text x="${x}" y="${height - padding.bottom + 20}" text-anchor="middle">${time.toFixed(1)}</text>`;
  }
  svg += `<text x="${width / 2}" y="${height - 10}" text-anchor="middle" font-size="12" fill="var(--secondary-color)">${i18n.t("analysis.axis_lap_time")}</text>`;
  svg += '</g>';
  
  // Draw box plots for each pilot
  pilotStats.forEach((stats, idx) => {
    const y = padding.top + idx * rowHeight + rowHeight / 2;
    const boxHeight = rowHeight * 0.6;
    
    // Helper to convert time to x position
    const timeToX = (t) => padding.left + ((t - globalMin) / (globalMax - globalMin)) * chartWidth;
    
    // Pilot name label
    svg += `<text x="${padding.left - 8}" y="${y + 4}" text-anchor="end" font-size="12" fill="${stats.color}" font-weight="bold">${escapeHtml(stats.name)}</text>`;
    
    // Whiskers (lines extending from box)
    const whiskerMinX = timeToX(stats.whiskerMin);
    const whiskerMaxX = timeToX(stats.whiskerMax);
    const q1X = timeToX(stats.q1);
    const q3X = timeToX(stats.q3);
    const medianX = timeToX(stats.median);
    
    // Left whisker
    svg += `<line x1="${whiskerMinX}" y1="${y}" x2="${q1X}" y2="${y}" stroke="${stats.color}" stroke-width="1.5" />`;
    svg += `<line x1="${whiskerMinX}" y1="${y - boxHeight/4}" x2="${whiskerMinX}" y2="${y + boxHeight/4}" stroke="${stats.color}" stroke-width="1.5" />`;
    
    // Right whisker
    svg += `<line x1="${q3X}" y1="${y}" x2="${whiskerMaxX}" y2="${y}" stroke="${stats.color}" stroke-width="1.5" />`;
    svg += `<line x1="${whiskerMaxX}" y1="${y - boxHeight/4}" x2="${whiskerMaxX}" y2="${y + boxHeight/4}" stroke="${stats.color}" stroke-width="1.5" />`;
    
    // Box (Q1 to Q3)
    svg += `<rect x="${q1X}" y="${y - boxHeight/2}" width="${q3X - q1X}" height="${boxHeight}" fill="${stats.color}" fill-opacity="0.3" stroke="${stats.color}" stroke-width="1.5" rx="2" />`;
    
    // Median line
    svg += `<line x1="${medianX}" y1="${y - boxHeight/2}" x2="${medianX}" y2="${y + boxHeight/2}" stroke="${stats.color}" stroke-width="2" />`;
    
    // Fastest lap marker (red circle)
    const fastestX = timeToX(stats.min);
    svg += `<circle cx="${fastestX}" cy="${y}" r="6" fill="#FF0000" stroke="white" stroke-width="1.5" />`;
    
    // Individual lap points (small circles)
    stats.allLaps.forEach(t => {
      const x = timeToX(t);
      svg += `<circle cx="${x}" cy="${y}" r="3" fill="none" stroke="${stats.color}" stroke-opacity="0.5" />`;
    });
    
    // Outliers (hollow circles)
    stats.outliers.forEach(t => {
      const x = timeToX(t);
      svg += `<circle cx="${x}" cy="${y}" r="4" fill="none" stroke="${stats.color}" stroke-width="1.5" />`;
    });
  });
  
  svg += '</svg>';
  container.innerHTML = svg;
}


// Toggle between Lap Analysis and Race Analysis based on sync mode
function updateAnalysisSectionVisibility() {
  const lapAnalysis = document.getElementById("lapAnalysis");
  const raceAnalysis = document.getElementById("raceAnalysis");
  // Race Analysis in every mode: its stat boxes always show, and the chart
  // tabs say how to turn them on when both are off.
  if (lapAnalysis) lapAnalysis.style.display = "none";
  if (raceAnalysis) raceAnalysis.style.display = "block";
  updateRaceAnalysisView();
}

// Race History Functions
let raceHistoryData = [];
let historyLoadGeneration = 0;
let currentDetailRace = null;

function escapeHtml(input) {
  return String(input || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// Resolves to the saved race's timestamp, or null if it could not be saved.
function saveCurrentRace(options = {}) {
  const { setAsCurrentSession = true } = options;
  if (c5ReceiverSelected() && c5GateManaged) {
    return waitForC5RaceSave().then((timestamp) => {
      if (setAsCurrentSession) currentRaceSessionTimestamp = timestamp;
      return timestamp;
    });
  }
  // A C5 multi-pilot race saves every racer in pilots[]; the legacy
  // single-pilot fields hold the leader's laps.
  const c5Multi = c5Race.active && c5HasRaceLaps();
  const c5Leader = c5Multi ? c5RaceLeader() : null;
  const baseLaps = c5Multi ? c5Leader.laps : lapTimes;
  if (baseLaps.length === 0) return Promise.resolve(null);
  if (currentRaceSessionTimestamp && setAsCurrentSession) return Promise.resolve(currentRaceSessionTimestamp);
  if (pendingRaceSavePromise) return pendingRaceSavePromise;

  // Calculate stats (excluding Gate 1)
  const validLaps = baseLaps.slice(1);
  const fastest = validLaps.length > 0 ? Math.min(...validLaps) : 0;
  const sorted = [...validLaps].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length > 0 ? (sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid]) : 0;

  let best3Total = 0;
  if (validLaps.length >= 3) {
    const best3 = sorted.slice(0, 3);
    best3Total = best3.reduce((sum, t) => sum + t, 0);
  }

  // Get current pilot and frequency info
  const pilotCallsign = document.getElementById("pcallsign")?.value || "";
  const bandValue = bandSelect.options[bandSelect.selectedIndex].value;
  const channelValue = parseInt(channelSelect.options[channelSelect.selectedIndex].value);
  const notes = raceNotesInput ? raceNotesInput.value.trim() : "";

  // Calculate total race distance: track length per lap x number of laps
  let totalRaceDistance = 0;
  console.log(`DEBUG: trackLapLength=${trackLapLength}, currentTrackId=${currentTrackId}, currentTrackName='${currentTrackName}'`);
  if (trackLapLength > 0 && baseLaps.length > 0) {
    totalRaceDistance = trackLapLength * baseLaps.length;
    console.log(`Saving race: trackLapLength=${trackLapLength}m, lapCount=${baseLaps.length}, totalDistance=${totalRaceDistance}m`);
  } else {
    console.warn(`WARNING: No track distance to save! trackLapLength=${trackLapLength}, lapCount=${baseLaps.length}`);
    console.warn(`Did you select a track before starting the race? currentTrackId=${currentTrackId}`);
  }

  // A retry reuses the timestamp: the gate files races by it, so a save that
  // arrived without its reply getting back is replaced, not repeated.
  const raceTimestamp = unsavedRaceTimestamp || Math.floor(Date.now() / 1000);
  const raceData = {
    timestamp: raceTimestamp,
    lapTimes: baseLaps.map((t) => Math.round(t * 1000)), // Convert to milliseconds
    fastestLap: Math.round(fastest * 1000),
    medianLap: Math.round(median * 1000),
    best3LapsTotal: Math.round(best3Total * 1000),
    pilotName: c5Multi ? c5Leader.racer.label : (pilotNameInput.value || ""),
    pilotCallsign: c5Multi ? "" : pilotCallsign,
    frequency: c5Multi ? c5Leader.racer.freq : frequency,
    band: bandValue,
    channel: channelValue,
    notes: notes,
    trackId: currentTrackId || 0,
    trackName: currentTrackName || "",
    totalDistance: totalRaceDistance,
    syncMode: raceSyncMode,
    minLapMs: Math.round(Number(minLapInput.value) * 1000),
    heatMs: raceHeatMs,
    graceMs: raceGraceMs,
  };
  
  if (c5Multi) {
    raceData.pilots = c5Race.racers.map((r) => {
      const laps = c5Race.laps[r.slot] || [];
      const valid = laps.slice(1);
      return {
        name: r.label,
        slot: r.slot,
        frequency: r.freq,
        enter: getC5ProfilesForSave()[r.slot].enterRssi,
        exit: getC5ProfilesForSave()[r.slot].exitRssi,
        callsign: r.spoken,
        color: c5ColorInt(r.color),
        lapTimes: laps.map((t) => Math.round(t * 1000)),
        fastestLap: Math.round((valid.length ? Math.min(...valid) : 0) * 1000),
        isLocal: false,
      };
    });
    console.log(`[Race] Saving C5 multi-pilot race with ${raceData.pilots.length} pilots`);
    // Race director: named after the loaded heat and round (event.js).
    if (typeof RaceEvent !== "undefined") Object.assign(raceData, RaceEvent.raceLabel(c5Race.racers));
  }
  // Build pilots array for multi-pilot races (sync mode active)
  else if (raceSyncMode === 1 || raceSyncMode === 2) {
    const pilots = [];
    
    // Add local pilot
    const localPilotColor = document.getElementById("pilotColor")?.value || "#0080FF";
    const localColorInt = parseInt(localPilotColor.replace("#", ""), 16);
    const localValidLaps = lapTimes.slice(1);
    const localFastest = localValidLaps.length > 0 ? Math.min(...localValidLaps) : 0;
    
    pilots.push({
      name: pilotNameInput.value || "Local",
      callsign: pilotCallsign,
      color: localColorInt,
      lapTimes: lapTimes.map((t) => Math.round(t * 1000)),
      fastestLap: Math.round(localFastest * 1000),
      isLocal: true
    });
    
    // Add remote pilots (only in master mode)
    if (raceSyncMode === 1 && Object.keys(remotePilots).length > 0) {
      for (const hostname of Object.keys(remotePilots)) {
        const pilot = remotePilots[hostname];
        const remoteLapTimes = pilot.lapTimes || [];
        const remoteValidLaps = remoteLapTimes.slice(1);
        const remoteFastest = remoteValidLaps.length > 0 ? Math.min(...remoteValidLaps) : 0;
        
        pilots.push({
          name: pilot.pilotName || hostname,
          callsign: pilot.pilotPhonetic || pilot.pilotName || "",
          color: pilot.pilotColor || 0x0080FF,
          lapTimes: remoteLapTimes.map((t) => Math.round(t * 1000)),
          fastestLap: Math.round(remoteFastest * 1000),
          isLocal: false
        });
      }
    }
    
    raceData.pilots = pilots;
    console.log(`[Race] Saving multi-pilot race with ${pilots.length} pilots`);
  }

  if (!c5ReceiverSelected()) {
    raceData.gate = soloRace.gate;
    raceData.raceKey = soloRace.key;
  }
  const session = lapSession;

  pendingRaceSavePromise = postRace(raceData)
    .then((data) => {
      console.log("Race saved:", data);
      // Another page or the LCD may have saved this race already.
      const savedAs = data.timestamp || raceTimestamp;
      dropUnsavedRace(raceTimestamp);
      if (setAsCurrentSession && lapSession === session) {
        currentRaceSessionTimestamp = savedAs;
        unsavedRaceTimestamp = 0;
      }
      showUnsavedRaces();
      if (c5Multi && typeof RaceEvent !== "undefined") RaceEvent.recordRace(raceData);
      loadRaceHistory();
      return savedAs;
    })
    .catch((error) => {
      console.error("Error saving race:", error);
      unsavedRaceKept = keepUnsavedRace(raceData);
      if (lapSession === session) unsavedRaceTimestamp = raceTimestamp;
      showUnsavedRaces();
      return null;
    })
    .finally(() => {
      pendingRaceSavePromise = null;
    });

  return pendingRaceSavePromise;
}

async function loadRaceHistory(onLoaded) {
  const generation = ++historyLoadGeneration;
  const status = document.getElementById("historyFilterStatus");
  if (status) status.textContent = i18n.t("history.loading");
  try {
    const races = [], seen = new Set();
    let before = 0;
    while (true) {
      const response = await fetch("/races?page=1" + (before ? "&before=" + before : ""));
      if (!response.ok) throw new Error(`History request failed: HTTP ${response.status}`);
      const page = await response.json();
      if (generation !== historyLoadGeneration) return null;
      if (!Array.isArray(page.races)) throw new Error("Invalid history response");
      for (const race of page.races) if (!seen.has(race.timestamp)) { seen.add(race.timestamp); races.push(race); }
      if (!page.hasMore) break;
      const next = Number(page.nextBefore);
      if (!Number.isInteger(next) || next <= 0 || before && next >= before) throw new Error("Invalid history cursor");
      before = next;
    }
    raceHistoryData = races;
    renderRaceHistory();
    if (typeof onLoaded === "function") onLoaded(raceHistoryData);
    return raceHistoryData;
  } catch (error) {
    console.error("Error loading races:", error);
    if (status && generation === historyLoadGeneration) status.textContent = i18n.t("history.load_error");
    return null;
  }
}

function renderRaceHistory() {
  const listContainer = document.getElementById("raceHistoryList");

  const visible = filterHistoryRows(raceHistoryData, readHistoryFilters());
  const status = document.getElementById("historyFilterStatus");
  if (status) status.textContent = i18n.t("history.matching", { n: visible.length, total: raceHistoryData.length });
  let html = visible.length ? "" : `<p class="no-data">${i18n.t(raceHistoryData.length ? "history.no_matches" : "history.no_data")}</p>`;
  visible.forEach(({race, index}) => {
    const date = new Date(race.timestamp * 1000);
    const dateStr = date.toLocaleDateString() + " " + date.toLocaleTimeString();
    const fastestLap = (race.fastestLap / 1000).toFixed(2);
    // Lap count should exclude Gate 1 (first entry)
    const actualLapCount = historyRaceLaps(race);
    // Calculate total race time (sum of all times)
    const totalTime = race.lapTimes.reduce((sum, t) => sum + t, 0) / 1000;
    // Everything typed by a person or read from an imported race file is escaped
    // here, because the card below is built as HTML.
    const name = escapeHtml(race.name);
    const tag = escapeHtml(race.tag);
    const pilotCallsign = escapeHtml(race.pilotCallsign || race.pilotName);
    const freqDisplay = race.frequency ? escapeHtml(`${race.band}${race.channel} (${race.frequency}MHz)`) : "";
    const trackDisplay = escapeHtml(race.trackName);
    const distanceDisplay = race.totalDistance ? `${race.totalDistance.toFixed(1)}m` : "";
    const notes = (race.notes || "").trim();
    const notesPreview = notes.length > 140 ? notes.substring(0, 137) + "..." : notes;
    
    // Multi-pilot race detection
    const isMultiPilot = race.pilots && race.pilots.length > 1;
    const pilotCount = race.pilots ? race.pilots.length : 1;
    const syncModeLabel = race.syncMode === 3 ? "MULTI" : race.syncMode === 1 ? "MASTER" : race.syncMode === 2 ? "SLAVE" : "";
    
    // Build pilots display for multi-pilot races
    let pilotsDisplay = "";
    if (isMultiPilot) {
      const pilotNames = race.pilots.map(p => escapeHtml(p.name || p.callsign || i18n.t("history.unknown_pilot"))).join(", ");
      pilotsDisplay = `<div style="font-size: 14px; color: var(--secondary-color); margin-top: 4px;"><strong>${i18n.t("history.pilot_count", { n: pilotCount })}</strong> ${pilotNames}</div>`;
    } else if (pilotCallsign) {
      pilotsDisplay = `<div style="font-size: 14px; color: var(--secondary-color); margin-top: 4px;">${i18n.t("history.item_pilot", { n: pilotCallsign })}</div>`;
    }

    html += `
      <div class="race-item" data-race-index="${index}">
        <div class="race-item-buttons">
          <button class="race-item-button" data-action="edit" data-index="${index}">${i18n.t("history.edit")}</button>
          <button class="race-item-button" data-action="download" data-timestamp="${race.timestamp}">${i18n.t("history.download")}</button>
          <button class="race-item-button" style="border-color: #e74c3c; color: #e74c3c;" data-action="delete" data-timestamp="${race.timestamp}">${i18n.t("history.delete")}</button>
        </div>
        <div class="race-item-header">
          <div>
            ${tag ? '<span class="race-tag">' + tag + "</span>" : ""}
            ${syncModeLabel ? '<span class="race-tag" style="background-color: var(--primary-color); margin-left: 4px;">' + syncModeLabel + "</span>" : ""}
            ${isMultiPilot ? '<span class="race-tag" style="background-color: var(--accent-color); margin-left: 4px;">' + i18n.t("history.pilot_count_badge", { n: pilotCount }) + '</span>' : ""}
            <div class="race-date">${dateStr}</div>
            ${race.importedAt ? `<div class="race-import-date">${i18n.t("history.imported_on", { date: new Date(race.importedAt * 1000).toLocaleString() })}</div>` : ""}
            ${name ? '<div class="race-name">' + name + "</div>" : ""}
            ${pilotsDisplay}
            ${freqDisplay ? '<div style="font-size: 14px; color: var(--secondary-color);">' + i18n.t("history.item_channel", { n: freqDisplay }) + "</div>" : ""}
            ${trackDisplay ? '<div style="font-size: 14px; color: var(--secondary-color);">' + i18n.t("history.item_track", { n: trackDisplay + (distanceDisplay ? " (" + distanceDisplay + ")" : "") }) + "</div>" : ""}
            ${notesPreview ? '<div class="race-notes-preview">' + i18n.t("history.item_notes", { n: escapeHtml(notesPreview) }) + "</div>" : ""}
          </div>
        </div>
        <div class="race-item-stats">
          <div class="race-item-stat">${i18n.t("history.item_laps", { n: "<strong>" + actualLapCount + "</strong>" })}</div>
          <div class="race-item-stat">${i18n.t("history.item_fastest", { n: "<strong>" + fastestLap + "</strong>" })}</div>
          <div class="race-item-stat">${i18n.t("history.item_total_time", { n: "<strong>" + totalTime.toFixed(2) + "</strong>" })}</div>
          ${distanceDisplay ? '<div class="race-item-stat">' + i18n.t("history.item_distance", { n: "<strong>" + distanceDisplay + "</strong>" }) + "</div>" : ""}
        </div>
      </div>
    `;
  });

  // The details element lives inside whichever card is expanded, so it has to be
  // detached before innerHTML replaces the list or it would be destroyed along
  // with its card. Remember which race was open so it can be restored by
  // timestamp - indices shift when the list is re-sorted or a race is deleted.
  const existingRaceDetails = document.getElementById("raceDetails");
  const openTimestamp = currentDetailRace ? currentDetailRace.timestamp : null;
  const wasOpen = existingRaceDetails && existingRaceDetails.style.display !== "none";
  if (existingRaceDetails && existingRaceDetails.parentNode) {
    existingRaceDetails.parentNode.removeChild(existingRaceDetails);
  }

  // Update the list
  listContainer.innerHTML = html;

  if (existingRaceDetails) {
    let host = null;
    if (wasOpen && openTimestamp !== null) {
      const idx = raceHistoryData.findIndex((r) => r.timestamp === openTimestamp);
      if (idx >= 0) {
        host = listContainer.querySelector(`.race-item[data-race-index="${idx}"]`);
      }
    }
    if (host) {
      host.appendChild(existingRaceDetails);
      host.classList.add("is-expanded");
    } else {
      // Its race is gone, or nothing was open. Park it at the end, hidden.
      existingRaceDetails.style.display = "none";
      listContainer.appendChild(existingRaceDetails);
      if (wasOpen) closeRaceDetails();
    }
  }
  
  // Add event delegation for race item clicks
  setupRaceHistoryEventHandlers();
}

function setupRaceHistoryEventHandlers() {
  const listContainer = document.getElementById("raceHistoryList");
  if (!listContainer) {
    console.error("Race history list container not found");
    return;
  }
  
  // Remove existing listener if any
  const oldHandler = listContainer._raceClickHandler;
  if (oldHandler) {
    listContainer.removeEventListener("click", oldHandler);
  }
  
  // Create new handler
  const handler = (event) => {
    const raceItem = event.target.closest(".race-item");
    const button = event.target.closest(".race-item-button");
    
    console.log("Race history click:", { raceItem, button, target: event.target });
    
    // Handle button clicks
    if (button) {
      event.stopPropagation();
      const action = button.getAttribute("data-action");
      
      if (action === "edit" || action === "marshal") {
        const index = parseInt(button.getAttribute("data-index"));
        openRaceEditor(index);
      } else if (action === "download") {
        const timestamp = parseInt(button.getAttribute("data-timestamp"));
        downloadSingleRace(timestamp);
      } else if (action === "delete") {
        const timestamp = parseInt(button.getAttribute("data-timestamp"));
        deleteRace(timestamp);
      }
      return;
    }
    
    // Clicks inside the expanded details belong to the details, not the card.
    if (event.target.closest("#raceDetails")) {
      return;
    }

    // Handle race item click
    if (raceItem) {
      const index = parseInt(raceItem.getAttribute("data-race-index"));
      if (raceItem.classList.contains("is-expanded")) {
        closeRaceDetails();
      } else {
        viewRaceDetails(index);
      }
    }
  };
  
  // Store handler reference and add listener
  listContainer._raceClickHandler = handler;
  listContainer.addEventListener("click", handler);
  console.log("Race history event handlers set up");
}

function viewRaceDetails(index) {
  // Check if we're on the history tab
  const historyTab = document.getElementById("history");
  console.log("viewRaceDetails called. historyTab:", historyTab, "display:", historyTab ? historyTab.style.display : "null");
  
  if (!historyTab || historyTab.style.display === "none") {
    console.log("Not on history tab, ignoring click");
    return;
  }

  currentDetailRace = raceHistoryData[index];
  const race = currentDetailRace;
  const date = new Date(race.timestamp * 1000);
  const dateStr = date.toLocaleDateString() + " " + date.toLocaleTimeString();

  // Calculate total race time
  const totalTime = race.lapTimes.reduce((sum, t) => sum + t, 0) / 1000;

  // Get the race details div - must exist in the history tab
  const detailsDiv = document.getElementById("raceDetails");
  console.log("raceDetails div:", detailsDiv);
  
  if (!detailsDiv) {
    console.error("Race details div not found even though history tab is visible!");
    return;
  }

  // Get the clicked race item element
  const raceItem = document.querySelector(`.race-item[data-race-index="${index}"]`);

  // The details live INSIDE the clicked card rather than in a separate panel
  // below it, so the card reads as one box that expands.
  if (detailsDiv.parentNode) {
    detailsDiv.parentNode.removeChild(detailsDiv);
  }
  document.querySelectorAll(".race-item.is-expanded").forEach((el) => el.classList.remove("is-expanded"));

  if (raceItem) {
    raceItem.appendChild(detailsDiv);
    raceItem.classList.add("is-expanded");
  } else {
    // No matching card on screen; fall back to the end of the list so the
    // details are still reachable rather than silently lost.
    const listContainer = document.getElementById("raceHistoryList");
    if (listContainer) listContainer.appendChild(detailsDiv);
  }

  detailsDiv.style.display = "block";

  // Now update the content (elements should be accessible)
  const titleEl = document.getElementById("raceDetailsTitle");
  const fastestEl = document.getElementById("detailFastest");
  const medianEl = document.getElementById("detailMedian");
  const best3El = document.getElementById("detailBest3");
  const totalTimeEl = document.getElementById("detailTotalTime");
  const notesContainerEl = document.getElementById("raceDetailsNotes");
  const notesTextEl = document.getElementById("raceDetailsNotesText");

  if (titleEl) titleEl.textContent = i18n.t("history.details_title_with_date", { date: dateStr });
  if (fastestEl) fastestEl.textContent = (race.fastestLap / 1000).toFixed(2) + i18n.t("race.table.seconds_short");
  if (medianEl) medianEl.textContent = (race.medianLap / 1000).toFixed(2) + i18n.t("race.table.seconds_short");
  if (best3El) best3El.textContent = (race.best3LapsTotal / 1000).toFixed(2) + i18n.t("race.table.seconds_short");
  if (totalTimeEl) totalTimeEl.textContent = totalTime.toFixed(2) + i18n.t("race.table.seconds_short");
  if (notesContainerEl && notesTextEl) {
    const notes = (race.notes || "").trim();
    if (notes) {
      notesTextEl.textContent = notes;
      notesContainerEl.style.display = "block";
    } else {
      notesTextEl.textContent = "";
      notesContainerEl.style.display = "none";
    }
  }

  // Render the race timeline
  renderRaceTimeline(race);

  // Update tabs based on race type (single vs multi-pilot)
  updateRaceDetailTabs();

  // Smooth scroll to the details
  setTimeout(() => {
    detailsDiv.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, 50);

  switchDetailMode("history");
}

function renderRaceTimeline(race) {
  const container = document.getElementById("raceTimeline");
  if (!container) return;

  // Clear existing events (keep the bar)
  const existingEvents = container.querySelectorAll(".timeline-event");
  existingEvents.forEach((event) => event.remove());

  const lapTimes = race.lapTimes.map((t) => t / 1000); // Convert to seconds
  const totalTime = lapTimes.reduce((sum, t) => sum + t, 0);

  // Create events array with cumulative times
  const events = [];
  let cumulativeTime = 0;

  // Race Start (time 0)
  events.push({
    type: "start",
    label: i18n.t("history.timeline_start"),
    time: 0,
    percentage: 0,
  });

  // Gate 1 and Laps
  lapTimes.forEach((lapTime, index) => {
    cumulativeTime += lapTime;
    const percentage = (cumulativeTime / totalTime) * 100;

    if (index === 0) {
      // Gate 1
      events.push({
        type: "gate",
        label: i18n.t("race.gate1"),
        time: cumulativeTime,
        percentage: percentage,
      });
    } else {
      // Regular laps
      events.push({
        type: "lap",
        label: i18n.t("race.lap_counter", { n: index }),
        time: cumulativeTime,
        percentage: percentage,
      });
    }
  });

  // Race Stop (at total time)
  events.push({
    type: "stop",
    label: i18n.t("history.timeline_stop"),
    time: totalTime,
    percentage: 100,
  });

  // Render events on timeline
  events.forEach((event, index) => {
    const eventDiv = document.createElement("div");
    eventDiv.className = "timeline-event";

    // Race Start and Stop go above, everything else below
    if (event.type === "start" || event.type === "stop") {
      eventDiv.classList.add("above");
    } else {
      eventDiv.classList.add("below");
    }

    eventDiv.style.left = `${event.percentage}%`;
    eventDiv.title = `${event.label} - ${event.time.toFixed(2)}` + i18n.t("race.table.seconds_short");

    eventDiv.innerHTML = `
      <div class="timeline-flag ${event.type}"></div>
      <div class="timeline-label">${event.label}</div>
      <div class="timeline-time">${event.time.toFixed(2)}${i18n.t("race.table.seconds_short")}</div>
    `;

    container.appendChild(eventDiv);
  });

  // Add lap time indicators between events
  for (let i = 1; i < events.length; i++) {
    const prevEvent = events[i - 1];
    const currentEvent = events[i];
    const lapTime = currentEvent.time - prevEvent.time;
    const midPoint = (prevEvent.percentage + currentEvent.percentage) / 2;

    // Only show lap time if there's enough space
    if (currentEvent.percentage - prevEvent.percentage > 5) {
      const lapTimeDiv = document.createElement("div");
      lapTimeDiv.className = "timeline-lap-time";
      lapTimeDiv.style.left = `${midPoint}%`;
      lapTimeDiv.textContent = lapTime.toFixed(2) + i18n.t("race.table.seconds_short");
      lapTimeDiv.title = i18n.t("history.timeline_gap", { prev: prevEvent.label, current: currentEvent.label });
      container.appendChild(lapTimeDiv);
    }
  }
}

function closeRaceDetails() {
  stopPlayback(); // Stop any ongoing playback
  const detailsDiv = document.getElementById("raceDetails");
  if (detailsDiv) detailsDiv.style.display = "none";
  document.querySelectorAll(".race-item.is-expanded").forEach((el) => el.classList.remove("is-expanded"));
  currentDetailRace = null;
}

// Race Playback
let playbackInterval = null;
let playbackTimeouts = [];
let playbackStartTime = 0;
let playbackBroadcasting = false;   // overlays were told a replay started
let playbackTotalTime = 0;

function playbackRace() {
  if (!currentDetailRace) return;

  const playBtn = document.getElementById("playbackBtn");
  const stopBtn = document.getElementById("stopPlaybackBtn");
  const enableWebhooks = document.getElementById("playbackWebhooks").checked;
  const playhead = document.getElementById("timelinePlayhead");

  playBtn.style.display = "none";
  stopBtn.style.display = "inline-block";

  const lapTimes = currentDetailRace.lapTimes.map((t) => t / 1000); // Convert to seconds
  playbackTotalTime = lapTimes.reduce((sum, t) => sum + t, 0);
  playbackStartTime = Date.now();

  // Show and start playhead animation
  if (playhead) {
    playhead.classList.add("active");
    playhead.style.left = "0%";
  }

  // Update playhead position smoothly
  playbackInterval = setInterval(() => {
    const elapsed = (Date.now() - playbackStartTime) / 1000; // seconds
    const percentage = Math.min((elapsed / playbackTotalTime) * 100, 100);
    if (playhead) {
      playhead.style.left = `${percentage}%`;
    }
    if (percentage >= 100) {
      clearInterval(playbackInterval);
    }
  }, 50); // Update every 50ms for smooth animation

  let cumulativeTime = 0;

  // Broadcast race start
  playbackBroadcasting = enableWebhooks;
  if (enableWebhooks) {
    fetch("/timer/playbackStart", {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ raceData: currentDetailRace }),
    }).catch((err) => console.error("Playback start failed:", err));
  }

  // Schedule each lap event
  lapTimes.forEach((lapTime, index) => {
    cumulativeTime += lapTime;
    const delay = cumulativeTime * 1000; // Convert to milliseconds

    const timeout = setTimeout(() => {
      // Broadcast lap event
      const lapTimeMs = Math.round(lapTime * 1000);

      if (enableWebhooks) {
        fetch("/timer/playbackLap", {
          method: "POST",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            lapTime: lapTimeMs,
            lapNumber: index,
            isGate1: index === 0,
          }),
        }).catch((err) => console.error("Playback lap failed:", err));
      }

      // Highlight the corresponding timeline flag
      highlightTimelineEvent(index);

      console.log(`Playback: ${index === 0 ? "Gate 1" : "Lap " + index} - ${lapTime.toFixed(2)}s`);
    }, delay);

    playbackTimeouts.push(timeout);
  });

  // Schedule race stop
  const totalTime = lapTimes.reduce((sum, t) => sum + t, 0);
  const stopTimeout = setTimeout(() => {
    console.log("Playback: Race complete");
    stopPlayback();
  }, totalTime * 1000);

  playbackTimeouts.push(stopTimeout);
}

function stopPlayback() {
  const playBtn = document.getElementById("playbackBtn");
  const stopBtn = document.getElementById("stopPlaybackBtn");
  const playhead = document.getElementById("timelinePlayhead");

  if (playBtn) playBtn.style.display = "inline-block";
  if (stopBtn) stopBtn.style.display = "none";

  // Also when stopped early, or the overlays' clocks would run on.
  if (playbackBroadcasting) {
    playbackBroadcasting = false;
    fetch("/timer/playbackStop", {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: "{}",
    }).catch((err) => console.error("Playback stop failed:", err));
  }

  // Hide playhead
  if (playhead) {
    playhead.classList.remove("active");
  }

  // Clear playhead animation interval
  if (playbackInterval) {
    clearInterval(playbackInterval);
    playbackInterval = null;
  }

  // Clear all scheduled timeouts
  playbackTimeouts.forEach((timeout) => clearTimeout(timeout));
  playbackTimeouts = [];

  // Remove timeline highlights
  document.querySelectorAll(".timeline-event").forEach((event) => {
    event.style.transform = event.style.transform.replace(" scale(1.3)", "");
  });
}

function highlightTimelineEvent(index) {
  const events = document.querySelectorAll(".timeline-event");
  // index + 1 to skip the "Race Start" event
  if (events[index + 1]) {
    events[index + 1].style.transform = "translate(-50%, -50%) scale(1.3)";
    setTimeout(() => {
      events[index + 1].style.transform = "translate(-50%, -50%)";
    }, 500);
  }
}

function switchDetailMode(mode) {
  const tabs = document.querySelectorAll("#raceDetails .analysis-tab");
  tabs.forEach((tab) => tab.classList.remove("active"));
  
  // Find active tab
  const tabModes = ['history', 'fastestRound', 'lapTimesChart', 'consistencyChart'];
  const tabIndex = tabModes.indexOf(mode);
  if (tabIndex >= 0 && tabs[tabIndex]) {
    tabs[tabIndex].classList.add("active");
  }

  if (mode === "history") {
    renderDetailHistory();
  } else if (mode === "fastestRound") {
    renderDetailFastestRound();
  } else if (mode === "lapTimesChart") {
    renderHistoryLapTimesChart();
  } else if (mode === "consistencyChart") {
    renderHistoryConsistencyChart();
  }
}

function renderDetailHistory() {
  if (!currentDetailRace) return;
  
  // Check if this is a multi-pilot race
  const isMultiPilot = currentDetailRace.pilots && currentDetailRace.pilots.length > 1;
  
  if (isMultiPilot) {
    renderMultiPilotDetailHistory();
    return;
  }

  const lapTimes = currentDetailRace.lapTimes.map((t) => t / 1000);
  const displayLaps = lapTimes.slice(-10);
  const maxTime = Math.max(...displayLaps);

  // Get track distance if available
  const trackDistance = currentDetailRace.totalDistance || 0;
  const hasTrackData = trackDistance > 0 && currentDetailRace.lapTimes.length > 0;
  const perLapDistance = hasTrackData ? trackDistance / currentDetailRace.lapTimes.length : 0;

  // Calculate total race time
  const totalTime = lapTimes.reduce((sum, t) => sum + t, 0);

  let html = '<div class="analysis-bars">';
  displayLaps.forEach((time, index) => {
    const actualIndex = lapTimes.length - displayLaps.length + index;
    let label;

    // First entry is Gate 1 (start), not a lap
    if (actualIndex === 0) {
      label = i18n.t("race.gate1");
    } else {
      label = i18n.t("race.lap_counter", { n: actualIndex });
    }

    // Add distance info if available: "Lap x - y/z m"
    if (hasTrackData && actualIndex > 0) {
      label = `${time.toFixed(2)}${i18n.t("race.table.seconds_short")}\n${label} - ${perLapDistance.toFixed(0)}m`;
    } else if (hasTrackData && actualIndex === 0) {
      label = `${time.toFixed(2)}${i18n.t("race.table.seconds_short")}\n${i18n.t("history.gate1_start")}`;
    } else if (actualIndex === 0) {
      label = i18n.t("race.gate1");
    }

    const displayTime = hasTrackData ? "" : `${time.toFixed(2)}${i18n.t("race.table.seconds_short")}`; // Don't show time in bar if it's in label
    html += createBarItemWithColor(label, time, maxTime, displayTime, index);
  });
  html += "</div>";
  html += `<p style="text-align: center; margin-top: 16px; font-weight: bold; color: var(--primary-color);">${i18n.t("history.total_race_time", { n: totalTime.toFixed(2) })}</p>`;

  document.getElementById("detailContent").innerHTML = html;
}

// Update tabs for multi-pilot race details
function updateRaceDetailTabs() {
  const tabsContainer = document.querySelector("#raceDetails .analysis-tabs");
  if (!tabsContainer) return;
  
  const isMultiPilot = currentDetailRace && currentDetailRace.pilots && currentDetailRace.pilots.length > 1;
  
  if (isMultiPilot) {
    tabsContainer.innerHTML = `
      <button class="analysis-tab active" onclick="switchDetailMode('history')">${i18n.t("analysis.lap_table")}</button>
      <button class="analysis-tab" onclick="switchDetailMode('lapTimesChart')">${i18n.t("analysis.panel_lap_times")}</button>
      <button class="analysis-tab" onclick="switchDetailMode('consistencyChart')">${i18n.t("analysis.panel_consistency")}</button>
    `;
  } else {
    tabsContainer.innerHTML = `
      <button class="analysis-tab active" onclick="switchDetailMode('history')" data-i18n="analysis.tab_history">Lap History</button>
      <button class="analysis-tab" onclick="switchDetailMode('fastestRound')" data-i18n="analysis.tab_fastest">Fastest Round (3 Laps)</button>
    `;
    i18n.translatePage();
  }
}

// Render Lap Times chart for race history (multi-pilot)
function renderHistoryLapTimesChart() {
  if (!currentDetailRace || !currentDetailRace.pilots) return;
  
  const container = document.getElementById("detailContent");
  if (!container) return;
  
  // Convert pilots data for chart rendering
  const pilots = currentDetailRace.pilots.map((pilot, idx) => ({
    name: pilot.name || pilot.callsign || i18n.t("history.unknown_pilot"),
    color: '#' + (pilot.color || 0x0080FF).toString(16).padStart(6, '0'),
    lapTimes: (pilot.lapTimes || []).map(t => t / 1000), // Convert ms to seconds
    isLocal: pilot.isLocal || false
  }));
  
  // Find max laps and time range
  let maxLaps = 0;
  let minTime = Infinity;
  let maxTime = 0;
  
  pilots.forEach(pilot => {
    const validLaps = pilot.lapTimes.slice(1); // Skip gate 1
    if (validLaps.length > maxLaps) maxLaps = validLaps.length;
    validLaps.forEach(t => {
      if (t < minTime) minTime = t;
      if (t > maxTime) maxTime = t;
    });
  });
  
  if (maxLaps < 1) {
    container.innerHTML = `<p class="no-data">${i18n.t("analysis.not_enough_chart")}</p>`;
    return;
  }
  
  // Chart dimensions
  const width = 800;
  const height = 300;
  const padding = { top: 20, right: 20, bottom: 40, left: 50 };
  const chartWidth = width - padding.left - padding.right;
  const chartHeight = height - padding.top - padding.bottom;
  
  // Add padding to time range
  const timeRange = maxTime - minTime || 1;
  minTime = Math.max(0, minTime - timeRange * 0.1);
  maxTime = maxTime + timeRange * 0.1;
  
  // Build SVG
  let svg = `<svg viewBox="0 0 ${width} ${height}" style="width: 100%; max-width: ${width}px; height: auto;">`;
  
  // Grid lines
  svg += '<g class="grid" stroke="var(--border-color)" stroke-opacity="0.3">';
  for (let i = 0; i <= 5; i++) {
    const y = padding.top + (chartHeight / 5) * i;
    svg += `<line x1="${padding.left}" y1="${y}" x2="${width - padding.right}" y2="${y}" />`;
  }
  for (let i = 0; i <= maxLaps; i++) {
    const x = padding.left + (chartWidth / maxLaps) * i;
    svg += `<line x1="${x}" y1="${padding.top}" x2="${x}" y2="${height - padding.bottom}" />`;
  }
  svg += '</g>';
  
  // Y-axis labels (time)
  svg += '<g class="y-axis" fill="var(--text-color)" font-size="11">';
  for (let i = 0; i <= 5; i++) {
    const y = padding.top + (chartHeight / 5) * i;
    const time = maxTime - ((maxTime - minTime) / 5) * i;
    svg += `<text x="${padding.left - 8}" y="${y + 4}" text-anchor="end">${time.toFixed(1)}s</text>`;
  }
  svg += '</g>';
  
  // X-axis labels (laps)
  svg += '<g class="x-axis" fill="var(--text-color)" font-size="11">';
  for (let i = 1; i <= maxLaps; i++) {
    const x = padding.left + (chartWidth / maxLaps) * (i - 0.5);
    svg += `<text x="${x}" y="${height - padding.bottom + 20}" text-anchor="middle">L${i}</text>`;
  }
  svg += `<text x="${width / 2}" y="${height - 5}" text-anchor="middle" font-size="12" fill="var(--secondary-color)">${i18n.t("analysis.axis_lap")}</text>`;
  svg += '</g>';
  
  // Draw lines and points for each pilot
  pilots.forEach((pilot, pilotIdx) => {
    const validLaps = pilot.lapTimes.slice(1); // Skip gate 1
    if (validLaps.length < 1) return;
    
    // Build path points
    const points = [];
    validLaps.forEach((time, lapIdx) => {
      const x = padding.left + (chartWidth / maxLaps) * (lapIdx + 0.5);
      const y = padding.top + chartHeight - ((time - minTime) / (maxTime - minTime)) * chartHeight;
      points.push({ x, y, time });
    });
    
    // Draw smooth curve
    if (points.length > 1) {
      let pathD = `M ${points[0].x} ${points[0].y}`;
      for (let i = 0; i < points.length - 1; i++) {
        const p0 = points[Math.max(0, i - 1)];
        const p1 = points[i];
        const p2 = points[i + 1];
        const p3 = points[Math.min(points.length - 1, i + 2)];
        
        const cp1x = p1.x + (p2.x - p0.x) / 6;
        const cp1y = p1.y + (p2.y - p0.y) / 6;
        const cp2x = p2.x - (p3.x - p1.x) / 6;
        const cp2y = p2.y - (p3.y - p1.y) / 6;
        
        pathD += ` C ${cp1x} ${cp1y}, ${cp2x} ${cp2y}, ${p2.x} ${p2.y}`;
      }
      svg += `<path d="${pathD}" fill="none" stroke="${pilot.color}" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" />`;
    }
    
    // Draw points
    points.forEach(p => {
      svg += `<circle cx="${p.x}" cy="${p.y}" r="5" fill="${pilot.color}" stroke="white" stroke-width="1.5" />`;
    });
  });
  
  svg += '</svg>';
  
  // Add legend
  let legend = '<div style="display: flex; flex-wrap: wrap; gap: 12px; justify-content: center; margin-top: 16px;">';
  pilots.forEach(pilot => {
    const validLaps = pilot.lapTimes.slice(1);
    const lapCount = validLaps.length;
    const fastest = lapCount > 0 ? Math.min(...validLaps).toFixed(2) : '--';
    legend += `
      <div style="display: flex; align-items: center; gap: 8px; padding: 6px 12px; background-color: var(--bg-secondary); border-radius: 4px; border-left: 4px solid ${pilot.color};">
        <span style="font-weight: bold;">${escapeHtml(pilot.name)}${pilot.isLocal ? ' *' : ''}</span>
        <span style="color: var(--secondary-color); font-size: 12px;">${lapCount} laps, best: ${fastest}s</span>
      </div>
    `;
  });
  legend += '</div>';
  
  container.innerHTML = svg + legend;
}

// Render Consistency chart for race history (multi-pilot)
function renderHistoryConsistencyChart() {
  if (!currentDetailRace || !currentDetailRace.pilots) return;
  
  const container = document.getElementById("detailContent");
  if (!container) return;
  
  // Convert pilots data
  const pilots = currentDetailRace.pilots.map((pilot, idx) => ({
    name: pilot.name || pilot.callsign || i18n.t("history.unknown_pilot"),
    color: '#' + (pilot.color || 0x0080FF).toString(16).padStart(6, '0'),
    lapTimes: (pilot.lapTimes || []).map(t => t / 1000),
    isLocal: pilot.isLocal || false
  }));
  
  // Calculate box plot statistics for each pilot
  const pilotStats = pilots.map(pilot => {
    const validLaps = pilot.lapTimes.slice(1).filter(t => t > 0);
    if (validLaps.length < 2) return null;
    
    const sorted = [...validLaps].sort((a, b) => a - b);
    const n = sorted.length;
    const q1Idx = Math.floor(n * 0.25);
    const q3Idx = Math.floor(n * 0.75);
    
    const min = sorted[0];
    const max = sorted[n - 1];
    const q1 = sorted[q1Idx];
    const q3 = sorted[q3Idx];
    const median = n % 2 === 0 ? (sorted[n/2 - 1] + sorted[n/2]) / 2 : sorted[Math.floor(n/2)];
    const iqr = q3 - q1;
    const whiskerMin = Math.max(min, q1 - 1.5 * iqr);
    const whiskerMax = Math.min(max, q3 + 1.5 * iqr);
    const outliers = validLaps.filter(t => t < whiskerMin || t > whiskerMax);
    
    return {
      name: pilot.name,
      color: pilot.color,
      isLocal: pilot.isLocal,
      min, max, q1, q3, median, whiskerMin, whiskerMax, outliers,
      allLaps: validLaps
    };
  }).filter(s => s !== null);
  
  if (pilotStats.length === 0) {
    container.innerHTML = `<p class="no-data">${i18n.t("analysis.no_consistency_chart")}</p>`;
    return;
  }
  
  // Find time range across all pilots
  let globalMin = Infinity;
  let globalMax = 0;
  pilotStats.forEach(s => {
    if (s.min < globalMin) globalMin = s.min;
    if (s.max > globalMax) globalMax = s.max;
  });
  
  const timeRange = globalMax - globalMin || 1;
  globalMin = Math.max(0, globalMin - timeRange * 0.1);
  globalMax = globalMax + timeRange * 0.1;
  
  // Chart dimensions
  const width = 800;
  const rowHeight = 50;
  const height = pilotStats.length * rowHeight + 80;
  const padding = { top: 20, right: 30, bottom: 50, left: 100 };
  const chartWidth = width - padding.left - padding.right;
  
  // Build SVG
  let svg = `<svg viewBox="0 0 ${width} ${height}" style="width: 100%; max-width: ${width}px; height: auto;">`;
  
  // Grid lines (vertical)
  svg += '<g class="grid" stroke="var(--border-color)" stroke-opacity="0.3">';
  for (let i = 0; i <= 10; i++) {
    const x = padding.left + (chartWidth / 10) * i;
    svg += `<line x1="${x}" y1="${padding.top}" x2="${x}" y2="${height - padding.bottom}" />`;
  }
  svg += '</g>';
  
  // X-axis labels (time)
  svg += '<g class="x-axis" fill="var(--text-color)" font-size="11">';
  for (let i = 0; i <= 10; i++) {
    const x = padding.left + (chartWidth / 10) * i;
    const time = globalMin + ((globalMax - globalMin) / 10) * i;
    svg += `<text x="${x}" y="${height - padding.bottom + 20}" text-anchor="middle">${time.toFixed(1)}</text>`;
  }
  svg += `<text x="${width / 2}" y="${height - 10}" text-anchor="middle" font-size="12" fill="var(--secondary-color)">${i18n.t("analysis.axis_lap_time")}</text>`;
  svg += '</g>';
  
  // Draw box plots for each pilot
  pilotStats.forEach((stats, idx) => {
    const y = padding.top + idx * rowHeight + rowHeight / 2;
    const boxHeight = rowHeight * 0.6;
    
    const timeToX = (t) => padding.left + ((t - globalMin) / (globalMax - globalMin)) * chartWidth;
    
    // Pilot name label
    svg += `<text x="${padding.left - 8}" y="${y + 4}" text-anchor="end" font-size="12" fill="${stats.color}" font-weight="bold">${escapeHtml(stats.name)}</text>`;
    
    const whiskerMinX = timeToX(stats.whiskerMin);
    const whiskerMaxX = timeToX(stats.whiskerMax);
    const q1X = timeToX(stats.q1);
    const q3X = timeToX(stats.q3);
    const medianX = timeToX(stats.median);
    
    // Left whisker
    svg += `<line x1="${whiskerMinX}" y1="${y}" x2="${q1X}" y2="${y}" stroke="${stats.color}" stroke-width="1.5" />`;
    svg += `<line x1="${whiskerMinX}" y1="${y - boxHeight/4}" x2="${whiskerMinX}" y2="${y + boxHeight/4}" stroke="${stats.color}" stroke-width="1.5" />`;
    
    // Right whisker
    svg += `<line x1="${q3X}" y1="${y}" x2="${whiskerMaxX}" y2="${y}" stroke="${stats.color}" stroke-width="1.5" />`;
    svg += `<line x1="${whiskerMaxX}" y1="${y - boxHeight/4}" x2="${whiskerMaxX}" y2="${y + boxHeight/4}" stroke="${stats.color}" stroke-width="1.5" />`;
    
    // Box (Q1 to Q3)
    svg += `<rect x="${q1X}" y="${y - boxHeight/2}" width="${q3X - q1X}" height="${boxHeight}" fill="${stats.color}" fill-opacity="0.3" stroke="${stats.color}" stroke-width="1.5" rx="2" />`;
    
    // Median line
    svg += `<line x1="${medianX}" y1="${y - boxHeight/2}" x2="${medianX}" y2="${y + boxHeight/2}" stroke="${stats.color}" stroke-width="2" />`;
    
    // Fastest lap marker (red circle)
    const fastestX = timeToX(stats.min);
    svg += `<circle cx="${fastestX}" cy="${y}" r="6" fill="#FF0000" stroke="white" stroke-width="1.5" />`;
    
    // Individual lap points (small circles)
    stats.allLaps.forEach(t => {
      const x = timeToX(t);
      svg += `<circle cx="${x}" cy="${y}" r="3" fill="none" stroke="${stats.color}" stroke-opacity="0.5" />`;
    });
    
    // Outliers (hollow circles)
    stats.outliers.forEach(t => {
      const x = timeToX(t);
      svg += `<circle cx="${x}" cy="${y}" r="4" fill="none" stroke="${stats.color}" stroke-width="1.5" />`;
    });
  });
  
  svg += '</svg>';
  
  // Add legend with stats
  let legend = '<div style="display: flex; flex-wrap: wrap; gap: 12px; justify-content: center; margin-top: 16px;">';
  pilotStats.forEach(stats => {
    const lapCount = stats.allLaps.length;
    legend += `
      <div style="display: flex; align-items: center; gap: 8px; padding: 6px 12px; background-color: var(--bg-secondary); border-radius: 4px; border-left: 4px solid ${stats.color};">
        <span style="font-weight: bold;">${escapeHtml(stats.name)}${stats.isLocal ? ' *' : ''}</span>
        <span style="color: var(--secondary-color); font-size: 12px;">Med: ${stats.median.toFixed(2)}s, Range: ${(stats.max - stats.min).toFixed(2)}s</span>
      </div>
    `;
  });
  legend += '</div>';
  
  container.innerHTML = svg + legend;
}

// Render multi-pilot race history with side-by-side lap table
// For lap tables: the discarded passes folded into each counted lap (their
// own split times) and any after the last counted lap.
function discardedByLap(lapTimes, discardedPasses) {
  const { lapTimes: raw, discardedPasses: off } = withDiscardedPasses(lapTimes, discardedPasses);
  const offSet = new Set(off), folded = [];
  let pending = [], at = 0;
  for (const ms of raw) {
    at += ms;
    if (offSet.has(at)) { pending.push(ms); continue; }
    folded.push(pending);
    pending = [];
  }
  return { folded: (i) => folded[i] || [], trailing: pending, count: off.length };
}

function discardedNoteHtml(splits) {
  return splits.map((ms) => `<div class="lap-discarded" title="Discarded: recorded, but not counted"><s>${(ms / 1000).toFixed(2)}s</s></div>`).join("");
}

function renderMultiPilotDetailHistory() {
  if (!currentDetailRace || !currentDetailRace.pilots) return;
  
  const pilots = currentDetailRace.pilots;
  const discards = pilots.map((p) => discardedByLap(p.lapTimes, p.discardedPasses));
  
  // Find max laps across all pilots
  let maxLapCount = 0;
  pilots.forEach((pilot, pIdx) => {
    const lapCount = (pilot.lapTimes ? pilot.lapTimes.length : 0) + (discards[pIdx].trailing.length ? 1 : 0);
    if (lapCount > maxLapCount) maxLapCount = lapCount;
  });
  
  // Find fastest lap for each pilot (excluding gate 1)
  const fastestLaps = {};
  for (let pIdx = 0; pIdx < pilots.length; pIdx++) {
    const pilot = pilots[pIdx];
    let fastest = Infinity;
    let fastestIdx = -1;
    const laps = pilot.lapTimes || [];
    for (let i = 1; i < laps.length; i++) {
      if (laps[i] < fastest) {
        fastest = laps[i];
        fastestIdx = i;
      }
    }
    fastestLaps[pIdx] = fastestIdx;
  }
  
  // Build header row
  let html = '<div style="overflow-x: auto;"><table class="unified-lap-table" style="width: 100%;">';
  html += '<thead><tr><th>' + (i18n.t("race.table.lap_no") || "Lap") + '</th>';
  for (const pilot of pilots) {
    const colorHex = '#' + (pilot.color || 0x0080FF).toString(16).padStart(6, '0');
    const localBadge = pilot.isLocal ? ' *' : '';
    html += `<th style="background-color: ${colorHex}; color: white;">${escapeHtml(pilot.name || pilot.callsign || i18n.t("history.unknown_pilot"))}${localBadge}</th>`;
  }
  html += '</tr></thead><tbody>';
  
  // Build body rows
  for (let lapIdx = 0; lapIdx < maxLapCount; lapIdx++) {
    const lapLabel = lapIdx === 0 ? 'G1' : lapIdx;
    html += `<tr><td style="font-weight: bold;">${lapLabel}</td>`;
    
    for (let pIdx = 0; pIdx < pilots.length; pIdx++) {
      const pilot = pilots[pIdx];
      const laps = pilot.lapTimes || [];
      const isFastest = fastestLaps[pIdx] === lapIdx && lapIdx > 0;
      
      if (lapIdx < laps.length) {
        const lapTime = (laps[lapIdx] / 1000).toFixed(2);
        const style = isFastest ? 'background-color: rgba(243, 156, 18, 0.3); font-weight: bold;' : '';
        html += `<td style="${style}">${lapTime}s${discardedNoteHtml(discards[pIdx].folded(lapIdx))}</td>`;
      } else if (lapIdx === laps.length && discards[pIdx].trailing.length) {
        html += `<td>${discardedNoteHtml(discards[pIdx].trailing)}</td>`;
      } else {
        html += '<td style="color: var(--secondary-color);">-</td>';
      }
    }
    html += '</tr>';
  }
  
  html += '</tbody></table></div>';
  
  // Add pilot stats summary
  html += '<div style="display: flex; flex-wrap: wrap; gap: 16px; margin-top: 16px; justify-content: center;">';
  for (const pilot of pilots) {
    const colorHex = '#' + (pilot.color || 0x0080FF).toString(16).padStart(6, '0');
    const fastest = pilot.fastestLap ? (pilot.fastestLap / 1000).toFixed(2) : '-';
    const totalTime = pilot.lapTimes ? (pilot.lapTimes.reduce((a, b) => a + b, 0) / 1000).toFixed(2) : '-';
    html += `
      <div style="padding: 12px; background-color: var(--bg-secondary); border-radius: 8px; border-left: 4px solid ${colorHex}; min-width: 150px;">
        <div style="font-weight: bold; margin-bottom: 8px;">${escapeHtml(pilot.name || i18n.t("history.unknown_pilot"))}${pilot.isLocal ? ' *' : ''}</div>
        <div style="font-size: 13px; color: var(--secondary-color);">${i18n.t("history.fastest_label")} <strong style="color: var(--primary-color);">${fastest}s</strong></div>
        <div style="font-size: 13px; color: var(--secondary-color);">${i18n.t("history.total_label")} <strong>${totalTime}s</strong></div>
        ${discards[pilots.indexOf(pilot)].count ? `<div style="font-size: 12px; color: var(--secondary-color);">${discards[pilots.indexOf(pilot)].count} discarded</div>` : ""}
      </div>
    `;
  }
  html += '</div>';
  
  document.getElementById("detailContent").innerHTML = html;
}

function renderDetailFastestRound() {
  if (!currentDetailRace) return;

  // Skip Gate 1 (index 0) - only use actual racing laps
  const allLapTimes = currentDetailRace.lapTimes.map((t) => t / 1000);
  const lapTimes = allLapTimes.slice(1); // Skip Gate 1

  if (lapTimes.length < 3) {
    document.getElementById("detailContent").innerHTML = `<p class="no-data">${i18n.t("analysis.not_enough_laps")}</p>`;
    return;
  }

  let bestTime = Infinity;
  let bestStartIndex = 0;

  for (let i = 0; i <= lapTimes.length - 3; i++) {
    const sum = lapTimes[i] + lapTimes[i + 1] + lapTimes[i + 2];
    if (sum < bestTime) {
      bestTime = sum;
      bestStartIndex = i;
    }
  }

  const lap1 = lapTimes[bestStartIndex];
  const lap2 = lapTimes[bestStartIndex + 1];
  const lap3 = lapTimes[bestStartIndex + 2];
  const maxTime = Math.max(lap1, lap2, lap3);

  let html = '<div class="analysis-bars">';
  // bestStartIndex is in lapTimes array (without Gate 1), so add 1 for actual lap number
  html += createBarItemWithColor(i18n.t("race.lap_counter", { n: bestStartIndex + 1 }), lap1, maxTime, `${lap1.toFixed(2)}${i18n.t("race.table.seconds_short")}`, 0);
  html += createBarItemWithColor(i18n.t("race.lap_counter", { n: bestStartIndex + 2 }), lap2, maxTime, `${lap2.toFixed(2)}${i18n.t("race.table.seconds_short")}`, 1);
  html += createBarItemWithColor(i18n.t("race.lap_counter", { n: bestStartIndex + 3 }), lap3, maxTime, `${lap3.toFixed(2)}${i18n.t("race.table.seconds_short")}`, 2);
  html += "</div>";
  html += `<p style="text-align: center; margin-top: 16px; font-weight: bold; color: var(--primary-color);">${i18n.t("analysis.total", { n: bestTime.toFixed(2) })}</p>`;

  document.getElementById("detailContent").innerHTML = html;
}

async function downloadRaces() {
  const races = await loadRaceHistory();
  if (!races) return;
  // Assemble the full backup in the browser, keeping every gate response bounded.
  downloadHistoryFile(JSON.stringify({ races }), "races.json", "application/json");
}

function downloadHistoryFile(content, filename, type) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "races.json";
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function downloadSingleRace(timestamp) {
  window.open("/races/downloadOne?timestamp=" + timestamp, "_blank");
}

function importRaces(input) {
  const file = input.files[0];
  if (!file || input.disabled) return;
  input.disabled = true;
  const reader = new FileReader();
  reader.onload = async function (e) {
    let validFile = false;
    let imported = 0;
    try {
      const json = JSON.parse(e.target.result);
      if (!json || !Array.isArray(json.races) || json.races.some(race =>
        !race || !Number.isInteger(race.timestamp) || race.timestamp <= 0 || race.timestamp > 0xffffffff)) {
        throw new Error("Expected a race backup containing timestamped races");
      }
      validFile = true;
      // Keep a large backup from becoming one oversized request. Preserve each
      // complete race (including every pilot) and stop at the first failure.
      const importedAt = Math.floor(Date.now() / 1000);
      for (const race of json.races) {
        const response = await fetch("/races/upload", {
          method: "POST",
          headers: { Accept: "application/json", "Content-Type": "application/json" },
          body: JSON.stringify({ races: [race], importedAt }),
        });
        if (!response.ok) throw new Error(`Race import rejected: HTTP ${response.status}`);
        const result = await response.json();
        if (result.status !== "OK") throw new Error("The gate could not import the race");
        imported++;
      }
      alert(i18n.t("messages.race_import_success"));
    } catch (error) {
      console.error("Error importing races:", error);
      alert(i18n.t(validFile ? "messages.race_import_error" : "messages.race_invalid_json"));
    } finally {
      // A partial import is visible even when a later race was refused.
      if (imported) loadRaceHistory();
      input.disabled = false;
      input.value = "";
    }
  };
  reader.onerror = function () {
    alert(i18n.t("messages.race_import_error"));
    input.disabled = false;
    input.value = "";
  };
  reader.readAsText(file);
}

// The gate reports some failures as 200 with status ERROR.
async function gateResult(response) {
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.status === "ERROR") throw new Error(data.message || data.error || `HTTP ${response.status}`);
  return data;
}

function deleteRace(timestamp) {
  if (!confirm(i18n.t("history.delete_confirm"))) return;

  const formData = new URLSearchParams();
  formData.append("timestamp", timestamp);

  fetch("/races/delete", {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: formData,
  })
    .then(gateResult)
    .then(() => {
      if (currentDetailRace && currentDetailRace.timestamp === timestamp) {
        closeRaceDetails();
      }
    })
    .catch((error) => {
      console.error("Error deleting race:", error);
      alert(i18n.t("messages.history_change_failed", { msg: error.message }));
    })
    .finally(() => loadRaceHistory());
}

// ---- Visual Marshal (RH-style RSSI history) ----
let marshalState = null;

function marshalStorePilot() {
  if (!marshalState || !marshalState.pilots.length) return true;
  let laps, discardedPasses;
  if (marshalState.hasHistory) {
    laps = absPassesToSegments(marshalState.absPasses);
    const off = marshalState.discarded || new Set();
    discardedPasses = marshalState.absPasses.filter((t) => off.has(t)).sort((a, b) => a - b);
  } else {
    const rows = readLapEditInputs();
    rows.forEach(row => row.input.classList.toggle("is-invalid", !row.valid));
    if (rows.some(row => !row.valid)) return false;
    laps = rows.map(row => row.ms);
    const flags = marshalState.editDiscarded || [];
    discardedPasses = segmentsToAbsPasses(laps).filter((_, i) => flags[i]);
  }
  const p = marshalState.pilots[marshalState.pilotIndex];
  p.lapTimes = laps;
  p.discardedPasses = discardedPasses;
  p.enter = marshalState.enter;
  p.exit = marshalState.exit;
  return true;
}

function marshalSwitchPilot(index, initial = false) {
  const s = marshalState;
  if (!s || !s.pilots[index]) return;
  if (!initial && !marshalStorePilot()) return;
  s.pilotIndex = index;
  const p = s.pilots[index];
  s.absPasses = segmentsToAbsPasses(p.lapTimes || []);
  s.editLaps = (p.lapTimes || []).slice();
  s.discarded = new Set(p.discardedPasses || []);
  s.editDiscarded = s.absPasses.map((t) => s.discarded.has(t));
  s.enter = p.enter ?? 120;
  s.exit = p.exit ?? 100;
  s.selected = [];
  s.drag = null;
  s.samples = s.channels ? (s.channels[p.slot] || []) : (p.isLocal ? s.legacySamples || [] : []);
  s.hasHistory = s.samples.length > 0;
  setMarshalGraphVisible(s.hasHistory);
  for (const key of ["Enter", "Exit"]) {
    document.getElementById("marshal" + key).value = s[key.toLowerCase()];
    document.getElementById("marshal" + key + "Span").textContent = s[key.toLowerCase()];
  }
  renderMarshalLapsList();
  if (!s.hasHistory) renderLapEditList();
  else { s.viewSpanMs = marshalRaceDurationMs(); drawMarshalChart(); }
}

// The pilot rows above the graph. The selected pilot's laps come from the
// live edit (absPasses), the others from what was stored when leaving them.
function renderMarshalPilotList() {
  const s = marshalState, host = document.getElementById("marshalPilotList");
  if (!s || !host) return;
  host.innerHTML = s.pilots.map((p, i) => {
    // Counted laps: discarded passes fold into the lap after them.
    const laps = i === s.pilotIndex && s.hasHistory
      ? countedLapTimes(absPassesToSegments(s.absPasses), s.absPasses.filter((t) => s.discarded && s.discarded.has(t)))
      : countedLapTimes(p.lapTimes || [], p.discardedPasses);
    const valid = laps.slice(1).filter(t => t > 0);
    const best = valid.length ? (Math.min(...valid) / 1000).toFixed(2) + "s" : "--";
    const color = "#" + ((Number(p.color) || 0) >>> 0 & 0xffffff).toString(16).padStart(6, "0");
    const channel = p.frequency && typeof C5UI !== "undefined" ? C5UI.channelName(p.frequency) : (p.slot >= 0 ? `S${p.slot + 1}` : "");
    const hidden = s.hiddenSlots && s.hiddenSlots.has(p.slot);
    return `<div class="marshal-pilot${i === s.pilotIndex ? " selected" : ""}${hidden ? " c5p-hidden" : ""}" style="--c:${color}"
        onclick="marshalSwitchPilot(${i})" title="Edit ${escapeHtml(p.name || `Pilot ${i + 1}`)}'s laps">
      <button type="button" class="c5p-eye" onclick="event.stopPropagation(); marshalToggleTrace(${p.slot})" title="Show or hide this trace"></button>
      <b class="marshal-pilot-ch">${channel}</b>
      <span class="marshal-pilot-name">${escapeHtml(p.name || `Pilot ${i + 1}`)}</span>
      <span class="marshal-pilot-stats">${valid.length} lap${valid.length === 1 ? "" : "s"} \u00b7 ${best}</span>
    </div>`;
  }).join("");
}

function marshalToggleTrace(slot) {
  const s = marshalState;
  if (!s) return;
  s.hiddenSlots = s.hiddenSlots || new Set();
  if (s.hiddenSlots.has(slot)) s.hiddenSlots.delete(slot);
  else s.hiddenSlots.add(slot);
  renderMarshalPilotList();
  drawMarshalChart();
}

function marshalTimeAt(index) {
  return marshalState.times ? marshalState.times[index] : index * marshalState.intervalMs;
}

function segmentsToAbsPasses(lapTimes) {
  const abs = [];
  let t = 0;
  for (let i = 0; i < lapTimes.length; i++) {
    t += lapTimes[i];
    abs.push(t);
  }
  return abs;
}

function absPassesToSegments(absPasses) {
  const sorted = absPasses.slice().sort((a, b) => a - b);
  const segs = [];
  let prev = 0;
  for (let i = 0; i < sorted.length; i++) {
    const dt = Math.max(1, Math.round(sorted[i] - prev));
    segs.push(dt);
    prev = sorted[i];
  }
  return segs;
}

// Saved laps count; a discarded pass is kept beside them as its time from
// the start (RotorHazard's discard). The editor works on every pass.
function withDiscardedPasses(lapTimes, discardedPasses) {
  const counted = segmentsToAbsPasses(lapTimes || []);
  const taken = new Set(counted);
  const off = [...new Set((discardedPasses || []).map(Number))]
    .filter((t) => Number.isFinite(t) && t > 0 && !taken.has(t))
    .sort((a, b) => a - b);
  return { lapTimes: absPassesToSegments([...counted, ...off]), discardedPasses: off };
}

// Every pass's laps back to the laps that count: a discarded pass drops out
// and its time folds into the next counted lap.
function countedLapTimes(rawLaps, discardedPasses) {
  const off = new Set(discardedPasses || []);
  const out = [];
  let prev = 0;
  for (const t of segmentsToAbsPasses(rawLaps || [])) {
    if (off.has(t)) continue;
    out.push(t - prev);
    prev = t;
  }
  return out;
}

// Passes are told apart by their time, so a dragged one must not land on
// exactly the same millisecond as another.
function marshalFreeTime(ms, movingIndex) {
  const taken = new Set(marshalState.absPasses.filter((_, i) => i !== movingIndex));
  while (taken.has(ms)) ms++;
  return ms;
}

function marshalIsDiscarded(i) {
  return !!(marshalState && marshalState.discarded && marshalState.discarded.has(marshalState.absPasses[i]));
}

// Discard only applies to timed pilots (C5 races); older single races keep
// their plain lap list.
function marshalCanDiscard() {
  return !!(marshalState && marshalState.pilots && marshalState.pilots.length);
}

function marshalNormalizeSelection() {
  if (!marshalState) return;
  if (!Array.isArray(marshalState.selected)) {
    const legacy = typeof marshalState.selected === "number" ? marshalState.selected : -1;
    marshalState.selected = legacy >= 0 ? [legacy] : [];
  }
  marshalState.selected = marshalState.selected
    .filter((i) => Number.isInteger(i) && i >= 0 && i < marshalState.absPasses.length)
    .sort((a, b) => a - b);
}

function marshalIsSelected(i) {
  marshalNormalizeSelection();
  return marshalState.selected.indexOf(i) >= 0;
}

function marshalPrimarySelected() {
  marshalNormalizeSelection();
  return marshalState.selected.length ? marshalState.selected[marshalState.selected.length - 1] : -1;
}

function marshalRaceDurationMs() {
  if (!marshalState) return 1;
  const n = marshalState.samples.length || 1;
  return Math.max(1, marshalTimeAt(n - 1) || 0, ...marshalState.absPasses);
}

function marshalClampView() {
  if (!marshalState) return;
  const dur = marshalRaceDurationMs();
  let span = Math.max(200, Math.min(dur, marshalState.viewSpanMs || dur));
  let start = marshalState.viewStartMs || 0;
  if (start < 0) start = 0;
  if (start + span > dur) start = Math.max(0, dur - span);
  marshalState.viewSpanMs = span;
  marshalState.viewStartMs = start;
}

function marshalMsToX(ms, chart) {
  const { padL, plotW } = chart;
  const start = marshalState.viewStartMs || 0;
  const span = marshalState.viewSpanMs || 1;
  return padL + ((ms - start) / span) * plotW;
}

function marshalXToMs(x, chart) {
  const { padL, plotW } = chart;
  const start = marshalState.viewStartMs || 0;
  const span = marshalState.viewSpanMs || 1;
  const frac = (x - padL) / Math.max(1, plotW);
  return start + frac * span;
}

function marshalSampleIndexAtMs(ms) {
  if (marshalState.times) return nearestTraceSample(marshalState.times, ms);
  const n = marshalState.samples.length || 1;
  const idx = Math.round(ms / Math.max(1, marshalState.intervalMs || 20));
  return Math.max(0, Math.min(n - 1, idx));
}

function marshalFindNearestMarker(ms, maxDistMs) {
  let nearest = -1;
  let nearestDist = Infinity;
  marshalState.absPasses.forEach((p, i) => {
    const d = Math.abs(p - ms);
    if (d < nearestDist) {
      nearestDist = d;
      nearest = i;
    }
  });
  if (nearest >= 0 && nearestDist <= maxDistMs) return nearest;
  return -1;
}

function bindMarshalCanvasHandlers() {
  const canvas = document.getElementById("marshalChart");
  if (!canvas || canvas._marshalBound) return;
  canvas._marshalBound = true;
  canvas.addEventListener("wheel", onMarshalWheel, { passive: false });
  canvas.addEventListener("pointerdown", onMarshalPointerDown);
  canvas.addEventListener("pointermove", onMarshalPointerMove);
  canvas.addEventListener("pointerup", onMarshalPointerUp);
  canvas.addEventListener("pointercancel", onMarshalPointerUp);
  canvas.addEventListener("pointerleave", onMarshalPointerUp);
  canvas.addEventListener("dblclick", (ev) => {
    ev.preventDefault();
    marshalZoomReset();
  });
}

// Shows or hides everything that only makes sense with an RSSI trace. Races
// recorded before the marshal feature, or with no SD card in, still need to
// open so their name, tag, distance and notes can be edited.
function setMarshalGraphVisible(visible) {
  const shown = visible ? "" : "none";
  ["marshalChartWrap", "marshalLegend", "marshalThresholds", "marshalGuide"].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.style.display = shown;
  });
  const placeholder = document.getElementById("marshalNoHistory");
  if (placeholder) placeholder.style.display = visible ? "none" : "flex";
  ["marshalRecalcBtn", "marshalDeleteBtn"].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.disabled = !visible;
  });
  const status = document.getElementById("marshalSelectionStatus");
  if (status) status.style.display = shown;
  const applyThresholds = document.getElementById("marshalApplyThresholdsBtn");
  const thresholdStatus = document.getElementById("marshalThresholdStatus");
  const pilot = marshalState?.pilots[marshalState.pilotIndex];
  if (applyThresholds && thresholdStatus) {
    const canApply = visible && marshalState?.race.syncMode === 3 &&
      typeof C5UI !== "undefined" && !!C5UI.marshalThresholdTarget(pilot);
    applyThresholds.hidden = !canApply;
    applyThresholds.style.display = canApply ? "" : "none";
    thresholdStatus.hidden = true;
  }

  // The graph-linked pass list and the typed list are alternatives; exactly one
  // of them is on screen, so the panel never gets cluttered with both.
  ["marshalLapsList", "marshalListHint"].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.style.display = shown;
  });
  ["marshalLapEditList", "marshalLapEditHint", "marshalAddLapBtn"].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.style.display = visible ? "none" : "";
  });
}

// Typed lap entry for races with no RSSI trace. Edits a copy held on
// marshalState, never raceHistoryData, so closing without saving discards them.
function renderLapEditList() {
  const container = document.getElementById("marshalLapEditList");
  if (!container || !marshalState) return;
  const canDiscard = marshalCanDiscard();
  const flags = marshalState.editDiscarded || (marshalState.editDiscarded = []);
  let counted = 0;
  container.innerHTML = marshalState.editLaps
    .map((ms, i) => {
      const off = canDiscard && !!flags[i];
      const label = off ? (i18n.t("history.marshal_discarded") || "Discarded")
        : counted === 0 ? i18n.t("race.gate1") : i18n.t("race.lap_counter", { n: counted });
      if (!off) counted++;
      const toggle = canDiscard
        ? `<button type="button" class="marshal-btn" onclick="toggleLapDiscardInEditor(${i})" title="${off ? "Count this lap again" : "Keep this lap but stop it counting"}">${off ? (i18n.t("history.edit_lap_restore") || "Restore") : (i18n.t("history.edit_lap_discard") || "Discard")}</button>`
        : "";
      return `
      <div class="marshal-lap-edit-row${!off && counted === 1 ? " is-gate" : ""}${off ? " is-discarded" : ""}">
        <span class="marshal-lap-edit-label">${label}</span>
        <input type="number" step="0.001" min="0" value="${(ms / 1000).toFixed(3)}" data-lap-index="${i}" aria-label="${label} ${i18n.t("history.marshal_time_aria")}" />
        <span>s</span>
        ${toggle}
        ${marshalState.editLaps.length > 1 ? `<button type="button" class="marshal-btn" onclick="mergeLapInEditor(${i})" title="${i18n.t(i === marshalState.editLaps.length - 1 ? "history.edit_lap_merge_previous" : "history.edit_lap_merge_next")}">${i18n.t("history.edit_lap_merge")}</button>` : ""}
        <button type="button" class="marshal-btn marshal-btn-danger" onclick="deleteLapFromEditor(${i})" title="${i18n.t("history.delete")}">&times;</button>
      </div>`;
    })
    .join("");
}

// Keeps typed values through a re-render, so adding or deleting a row does not
// silently discard edits made to the other rows.
function readLapEditInputs() {
  return [...document.querySelectorAll("#marshalLapEditList input[type=\"number\"]")].map((input) => {
    const seconds = parseFloat(input.value);
    return { ms: Math.round(seconds * 1000), valid: !isNaN(seconds) && seconds > 0, input };
  });
}

function syncLapEditState() {
  if (!marshalState) return;
  const rows = readLapEditInputs();
  if (rows.length === marshalState.editLaps.length) {
    rows.forEach((row, i) => {
      if (row.valid) marshalState.editLaps[i] = row.ms;
    });
  }
}

function addLapToEditor() {
  if (!marshalState) return;
  syncLapEditState();
  const laps = marshalState.editLaps;
  const average = laps.length ? Math.round(laps.reduce((a, b) => a + b, 0) / laps.length) : 10000;
  laps.push(average);
  if (marshalState.editDiscarded) marshalState.editDiscarded.length = laps.length - 1;
  if (marshalState.editDiscarded) marshalState.editDiscarded.push(false);
  renderLapEditList();
  const container = document.getElementById("marshalLapEditList");
  if (container) container.scrollTop = container.scrollHeight;
}

function deleteLapFromEditor(index) {
  if (!marshalState) return;
  if (marshalState.editLaps.length <= 1 && !marshalState.pilots.length) {
    alert(i18n.t("history.edit_lap_last_error"));
    return;
  }
  if (!confirm(i18n.t("history.edit_lap_delete_confirm"))) return;
  syncLapEditState();
  marshalState.editLaps.splice(index, 1);
  if (marshalState.editDiscarded) marshalState.editDiscarded.splice(index, 1);
  renderLapEditList();
}

function toggleLapDiscardInEditor(index) {
  if (!marshalState || !marshalCanDiscard()) return;
  syncLapEditState();
  const flags = marshalState.editDiscarded || (marshalState.editDiscarded = []);
  flags[index] = !flags[index];
  renderLapEditList();
}

// A false or double pass splits one lap in two. Merging adds this lap's time
// to its neighbour (the next lap, or the previous one for the last row), so
// the race's total time is unchanged. Deleting drops the time instead.
function mergeLapInEditor(index) {
  if (!marshalState) return;
  syncLapEditState();
  const laps = marshalState.editLaps;
  if (laps.length < 2 || index < 0 || index >= laps.length) return;
  if (!confirm(i18n.t("history.edit_lap_merge_confirm"))) return;
  const into = index < laps.length - 1 ? index + 1 : index - 1;
  laps[into] += laps[index];
  laps.splice(index, 1);
  if (marshalState.editDiscarded) marshalState.editDiscarded.splice(index, 1);
  renderLapEditList();
}

// One line on the collapsed Race Details bar: name \u00b7 tag \u00b7 distance.
function updateMarshalDetailsSummary() {
  const name = document.getElementById("raceName").value.trim();
  const tag = document.getElementById("raceTag").value.trim();
  const distance = parseFloat(document.getElementById("raceDistance").value);
  document.getElementById("marshalDetailsSummary").textContent =
    [name, tag, distance > 0 ? `${distance} m` : ""].filter(Boolean).join(" \u00b7 ");
}

function openRaceEditor(index) {
  const race = raceHistoryData[index];
  if (!race) return;
  const hasHistory = !!(race.hasRssiHistory || (race.rssiHistory && race.rssiHistory.sampleCount));

  marshalState = {
    index,
    race,
    pilots: (race.pilots || []).map(p => ({ ...p, ...withDiscardedPasses(p.lapTimes, p.discardedPasses) })),
    pilotIndex: 0,
    hasHistory,
    discarded: new Set(),
    editDiscarded: [],
    // A copy, so closing without saving leaves raceHistoryData untouched.
    editLaps: (race.lapTimes || []).slice(),
    raceTimestamp: race.timestamp,
    samples: [],
    intervalMs: 20,
    truncated: false,
    absPasses: segmentsToAbsPasses(race.lapTimes || []),
    selected: [],
    enter: typeof enterRssi !== "undefined" ? enterRssi : 120,
    exit: typeof exitRssi !== "undefined" ? exitRssi : 100,
    viewStartMs: 0,
    viewSpanMs: 1,
    drag: null,
    suppressClick: false,
  };

  const titleTxt = document.getElementById("marshalTitleText");
  if (titleTxt) titleTxt.textContent = i18n.t("history.edit_modal_title") || "Edit Race";
  const liveBadge = document.getElementById("marshalLiveBadge");
  if (liveBadge) liveBadge.style.display = "none";
  const refreshBtn = document.getElementById("marshalRefreshLiveBtn");
  if (refreshBtn) refreshBtn.style.display = "none";
  const saveBtn = document.getElementById("marshalSaveBtn");
  if (saveBtn) saveBtn.textContent = i18n.t("history.edit_save") || "Save Changes";
  const details = document.getElementById("marshalDetails");
  details.style.display = "";
  details.open = false;
  details.oninput = updateMarshalDetailsSummary;
  document.getElementById("raceName").value = race.name || "";
  const pilotControls = document.getElementById("marshalPilotControls");
  pilotControls.style.display = marshalState.pilots.length ? "flex" : "none";
  marshalState.hiddenSlots = new Set();
  document.getElementById("raceTag").value = race.tag || "";
  document.getElementById("raceDistance").value = race.totalDistance || 0;
  document.getElementById("raceEditNotes").value = race.notes || "";
  updateMarshalDetailsSummary();

  setMarshalGraphVisible(hasHistory);
  if (!hasHistory) renderLapEditList();
  document.getElementById("marshalMeta").textContent = hasHistory
    ? i18n.t("history.marshal_loading")
    : i18n.t("history.marshal_no_history");
  document.getElementById("marshalEnter").value = marshalState.enter;
  document.getElementById("marshalExit").value = marshalState.exit;
  document.getElementById("marshalEnterSpan").textContent = marshalState.enter;
  document.getElementById("marshalExitSpan").textContent = marshalState.exit;
  const minLapSec = ((Number(race.minLapMs) || 2000) / 1000).toFixed(1);
  marshalState.minLapMs = Number(race.minLapMs) || 2000;
  const marshalMinLapEl = document.getElementById("marshalMinLap");
  const marshalMinLapSpan = document.getElementById("marshalMinLapSpan");
  if (marshalMinLapEl) marshalMinLapEl.value = minLapSec;
  if (marshalMinLapSpan) marshalMinLapSpan.textContent = minLapSec + "s";
  document.getElementById("marshalTruncated").style.display = "none";
  document.getElementById("marshalModal").style.display = "flex";
  applyMarshalGuidePreference();
  renderMarshalLapsList();
  bindMarshalCanvasHandlers();
  if (marshalState.pilots.length) marshalSwitchPilot(0, true);

  if (!hasHistory) {
    return;
  }

  const loadingState = marshalState;
  fetch("/api/marshal/rssi?timestamp=" + race.timestamp)
    .then((r) => {
      if (!r.ok) throw new Error("no history HTTP " + r.status);
      return (r.headers.get("Content-Type") || "").includes("application/octet-stream")
        ? r.arrayBuffer().then(decodeRaceTrace) : r.json();
    })
    .then((data) => {
      if (marshalState !== loadingState) return;
      if (!data || (!Array.isArray(data.samples) && !data.channels)) {
        console.error("[Marshal] Unexpected RSSI payload:", data);
        throw new Error("invalid rssi payload");
      }
      marshalState.channels = data.channels;
      marshalState.times = data.times;
      marshalState.legacySamples = data.samples;
      marshalState.samples = data.samples || data.channels[0];
      if (marshalState.pilots.length) {
        marshalStorePilot();
        marshalSwitchPilot(marshalState.pilotIndex, true);
      }
      marshalState.hasHistory = marshalState.samples.length > 0;
      setMarshalGraphVisible(marshalState.hasHistory);
      marshalState.intervalMs = data.intervalMs || 20;
      marshalState.truncated = !!data.truncated;
      marshalState.viewStartMs = 0;
      marshalState.viewSpanMs = marshalRaceDurationMs();
      marshalClampView();
      const dur = (marshalRaceDurationMs() / 1000).toFixed(1);
      document.getElementById("marshalMeta").textContent = i18n.t("history.marshal_meta", {
        count: marshalState.samples.length,
        interval: marshalState.intervalMs,
        duration: dur,
      });
      document.getElementById("marshalTruncated").style.display = marshalState.truncated ? "inline" : "none";
      drawMarshalChart();
    })
    .catch((err) => {
      if (marshalState !== loadingState) return;
      marshalState.hasHistory = false;
      setMarshalGraphVisible(false);
      renderLapEditList();
      console.error("[Marshal] failed to load RSSI:", err);
      document.getElementById("marshalMeta").textContent = i18n.t("history.marshal_no_history");
      drawMarshalChart();
    });
}

function closeMarshalModal() {
  document.getElementById("marshalModal").style.display = "none";
  marshalState = null;
}

// The gate's counted laps, or every pass with the discarded ones marked.
function liveMarshalLaps(p) {
  const discarded = Array.isArray(p.discarded) ? p.discarded.map(Number) : [];
  if (!Array.isArray(p.rawLaps) || !discarded.length) {
    return { lapTimes: (p.laps || []).map(ms => Math.round(Number(ms) || 0)).filter(ms => ms > 0), discardedPasses: [] };
  }
  const lapTimes = p.rawLaps.map(ms => Math.round(Number(ms) || 0));
  const discardedPasses = [];
  let at = 0;
  lapTimes.forEach((ms, k) => { at += ms; if (discarded.includes(k)) discardedPasses.push(at); });
  return { lapTimes, discardedPasses };
}

// A pilot's name on the Race tab opens the marshal editor on that pilot: the
// live editor while the race runs, the saved race once it has stopped (the
// Race tab keeps showing it until Next Heat).
async function openMarshalForSlot(slot) {
  if (raceRunning) return openLiveMarshalEditor(slot);
  try { await (pendingRaceSavePromise || c5CompletionPromise); } catch (_) {}
  const timestamp = currentRaceSessionTimestamp || c5CompletedTimestamp;
  if (!timestamp) { alert("This race has not been saved yet, so there is nothing to marshal."); return; }
  let index = raceHistoryData.findIndex(r => r.timestamp === timestamp);
  if (index < 0 && await loadRaceHistory()) index = raceHistoryData.findIndex(r => r.timestamp === timestamp);
  if (index < 0) { alert("This race is not in Race History yet. Try again in a moment."); return; }
  openRaceEditor(index);
  const pilot = marshalState ? marshalState.pilots.findIndex(p => p.slot === Number(slot)) : -1;
  if (pilot > 0) marshalSwitchPilot(pilot);
}

// A page reopened mid-race never saw the start, so fall back to the settings
// the gate started the heat with.
function liveHeatLimits() {
  if (raceHeatMs) return { heatMs: raceHeatMs, graceMs: raceGraceMs };
  const practice = typeof practiceMode !== "undefined" && practiceMode;
  const heatMs = !practice && maxHeatTime30s > 0 ? maxHeatTime30s * 30000 : 0;
  return { heatMs, graceMs: heatMs ? finishGraceS * 1000 : 0 };
}

async function openLiveMarshalEditor(initialSlot) {
  try { window.getSelection?.()?.removeAllRanges?.(); } catch (_) {}
  if (!raceRunning || !c5ReceiverSelected()) return;
  let raceData = null;
  try {
    const r = await fetch("/api/c5/race", { cache: "no-store" });
    if (r.ok) raceData = await r.json();
  } catch (e) { console.warn("[Marshal] live race fetch failed:", e); }
  const cfgSlots = (typeof C5UI !== "undefined" && typeof C5UI.getSlots === "function") ? C5UI.getSlots() : [];
  const pilots = [];
  if (raceData && raceData.racers && Array.isArray(raceData.pilots)) {
    for (const p of raceData.pilots) {
      if (!((raceData.racers >> p.slot) & 1)) continue;
      const cfg = cfgSlots[p.slot] || {};
      pilots.push({
        slot: p.slot,
        name: p.name || `Pilot ${p.slot + 1}`,
        frequency: p.frequency || cfg.freq || 0,
        color: p.color ?? c5ColorInt(cfg.color),
        enter: Number.isFinite(cfg.enter) ? cfg.enter : 120,
        exit: Number.isFinite(cfg.exit) ? cfg.exit : 100,
        ...liveMarshalLaps(p),
      });
    }
  }
  if (!pilots.length || !raceData?.running || !Number.isInteger(raceData.lapRevision)) {
    alert(i18n.t("history.marshal_live_unavailable"));
    return;
  }
  let startIdx = pilots.findIndex(p => p.slot === Number(initialSlot));
  if (startIdx < 0) startIdx = 0;
  const curMinLapSec = parseFloat(document.getElementById("minLap")?.value) || 2.0;
  const curMinLapMs = Math.round(curMinLapSec * 1000);
  marshalState = {
    isLive: true,
    lapRevision: raceData.lapRevision,
    index: -1,
    race: { syncMode: 3, minLapMs: curMinLapMs, timestamp: raceData?.timestamp || 0, ...liveHeatLimits() },
    pilots,
    pilotIndex: startIdx,
    hasHistory: true,
    discarded: new Set(pilots[startIdx].discardedPasses || []),
    editDiscarded: [],
    editLaps: pilots[startIdx].lapTimes.slice(),
    raceTimestamp: raceData?.timestamp || 0,
    samples: [],
    intervalMs: 20,
    truncated: false,
    absPasses: segmentsToAbsPasses(pilots[startIdx].lapTimes),
    selected: [],
    enter: pilots[startIdx].enter,
    exit: pilots[startIdx].exit,
    minLapMs: curMinLapMs,
    viewStartMs: 0,
    viewSpanMs: 1,
    drag: null,
    suppressClick: false,
    hiddenSlots: new Set(),
  };
  const titleTxt = document.getElementById("marshalTitleText");
  if (titleTxt) titleTxt.textContent = "Live Race Marshal";
  const liveBadge = document.getElementById("marshalLiveBadge");
  if (liveBadge) liveBadge.style.display = "inline-flex";
  const refreshBtn = document.getElementById("marshalRefreshLiveBtn");
  if (refreshBtn) refreshBtn.style.display = "";
  const saveBtn = document.getElementById("marshalSaveBtn");
  if (saveBtn) saveBtn.textContent = "Apply to Live Race";
  const details = document.getElementById("marshalDetails");
  if (details) { details.open = false; details.style.display = "none"; }
  const pilotControls = document.getElementById("marshalPilotControls");
  if (pilotControls) pilotControls.style.display = "flex";
  const mlEl = document.getElementById("marshalMinLap");
  const mlSpan = document.getElementById("marshalMinLapSpan");
  if (mlEl) mlEl.value = curMinLapSec.toFixed(1);
  if (mlSpan) mlSpan.textContent = curMinLapSec.toFixed(1) + "s";
  document.getElementById("marshalTruncated").style.display = "none";
  document.getElementById("marshalMeta").textContent = "Loading live RSSI trace…";
  document.getElementById("marshalModal").style.display = "flex";
  applyMarshalGuidePreference();
  bindMarshalCanvasHandlers();
  marshalSwitchPilot(startIdx, true);
  renderMarshalPilotList();
  refreshLiveMarshalTrace();
}
window.openLiveMarshalEditor = openLiveMarshalEditor;

function refreshLiveMarshalTrace() {
  if (!marshalState || !marshalState.isLive) return;
  const loadingState = marshalState;
  const btn = document.getElementById("marshalRefreshLiveBtn");
  if (btn) btn.disabled = true;
  fetch("/api/marshal/rssi?live=1", { cache: "no-store" })
    .then((r) => {
      if (!r.ok) throw new Error("HTTP " + r.status);
      return r.arrayBuffer().then(decodeRaceTrace);
    })
    .then((data) => {
      if (marshalState !== loadingState) return;
      marshalState.channels = data.channels;
      marshalState.times = data.times;
      marshalState.legacySamples = null;
      marshalState.intervalMs = data.intervalMs || 20;
      // Laps may have been edited, on the graph or typed, while this loaded.
      marshalStorePilot();
      marshalSwitchPilot(marshalState.pilotIndex, true);
      marshalState.truncated = !!data.truncated;
      setMarshalGraphVisible(marshalState.hasHistory);
      marshalState.viewStartMs = 0;
      marshalState.viewSpanMs = marshalRaceDurationMs();
      marshalClampView();
      const dur = (marshalRaceDurationMs() / 1000).toFixed(1);
      document.getElementById("marshalMeta").textContent = `Live trace · ${marshalState.samples.length} samples @ ${marshalState.intervalMs} ms (${dur} s)`;
      document.getElementById("marshalTruncated").style.display = marshalState.truncated ? "inline" : "none";
      renderMarshalPilotList();
      renderMarshalLapsList();
      drawMarshalChart();
    })
    .catch((err) => {
      if (marshalState !== loadingState) return;
      // Keep a trace already on screen, and the edits made on it.
      if (marshalState.hasHistory) {
        document.getElementById("marshalMeta").textContent = "Could not refresh the live trace (" + (err.message || err) + "). Your edits are kept.";
        return;
      }
      document.getElementById("marshalMeta").textContent = "Live RSSI trace not available yet (" + (err.message || err) + ") — you can still edit lap times below.";
    })
    .finally(() => { if (btn) btn.disabled = false; });
}

function closeMarshalModalOnBackdrop(event) {
  if (event.target.id === "marshalModal") closeMarshalModal();
}

function updateMarshalMinLap() {
  if (!marshalState) return;
  const el = document.getElementById("marshalMinLap");
  const sec = Math.max(0.5, Math.min(60, parseFloat(el?.value) || 2));
  marshalState.minLapMs = Math.round(sec * 1000);
  const span = document.getElementById("marshalMinLapSpan");
  if (span) span.textContent = sec.toFixed(1) + "s";
}

function updateMarshalThresholds() {
  if (!marshalState) return;
  marshalState.enter = parseInt(document.getElementById("marshalEnter").value, 10);
  marshalState.exit = parseInt(document.getElementById("marshalExit").value, 10);
  if (marshalState.exit >= marshalState.enter) {
    marshalState.exit = Math.max(0, marshalState.enter - 1);
    document.getElementById("marshalExit").value = marshalState.exit;
  }
  document.getElementById("marshalEnterSpan").textContent = marshalState.enter;
  document.getElementById("marshalExitSpan").textContent = marshalState.exit;
  drawMarshalChart();
}

async function marshalApplyThresholds() {
  const state = marshalState;
  if (!state?.hasHistory || state.race.syncMode !== 3 || typeof C5UI === "undefined") return;
  const index = state.pilotIndex;
  const pilot = state.pilots[index];
  const target = C5UI.marshalThresholdTarget(pilot);
  if (!target) return;
  const { enter, exit } = state;
  if (!confirm(`Use Enter ${enter} and Exit ${exit} for ${target.label} on ${pilot.frequency} MHz in the current C5 setup?\n\nSaved lap results are changed separately.`)) return;
  const button = document.getElementById("marshalApplyThresholdsBtn");
  button.disabled = true;
  let message;
  try {
    await C5UI.saveMarshalThresholds(pilot, enter, exit);
    message = "Thresholds saved to the current C5 setup.";
  } catch (error) {
    message = `Could not save thresholds: ${error.message}`;
  } finally {
    button.disabled = false;
  }
  if (marshalState === state && state.pilotIndex === index) {
    const status = document.getElementById("marshalThresholdStatus");
    status.textContent = message;
    status.hidden = false;
  }
}

function marshalPassLabel(i) {
  if (marshalIsDiscarded(i)) return i18n.t("history.marshal_discarded") || "Discarded";
  let n = 0;
  for (let k = 0; k < i; k++) if (!marshalIsDiscarded(k)) n++;
  if (n === 0) return i18n.t("race.gate1");
  return i18n.t("race.lap_counter", { n });
}

// Discard the selected passes, or restore them when all are discarded.
function marshalToggleDiscardSelected() {
  if (!marshalState || !marshalCanDiscard()) return;
  marshalNormalizeSelection();
  const picked = marshalState.selected.map((i) => marshalState.absPasses[i]);
  if (!picked.length) return;
  if (!marshalState.discarded) marshalState.discarded = new Set();
  const restore = picked.every((t) => marshalState.discarded.has(t));
  picked.forEach((t) => (restore ? marshalState.discarded.delete(t) : marshalState.discarded.add(t)));
  renderMarshalLapsList();
  drawMarshalChart();
}

function toggleMarshalGuide() {
  const guide = document.querySelector(".marshal-guide");
  const toggle = document.getElementById("marshalGuideToggle");
  if (!guide || !toggle) return;
  const collapsed = guide.classList.toggle("is-collapsed");
  toggle.setAttribute("aria-expanded", collapsed ? "false" : "true");
  try {
    localStorage.setItem("marshalGuideCollapsed", collapsed ? "1" : "0");
  } catch (e) {}
}

function applyMarshalGuidePreference() {
  const guide = document.querySelector(".marshal-guide");
  const toggle = document.getElementById("marshalGuideToggle");
  if (!guide || !toggle) return;
  let collapsed = false;
  try {
    collapsed = localStorage.getItem("marshalGuideCollapsed") === "1";
  } catch (e) {}
  guide.classList.toggle("is-collapsed", collapsed);
  toggle.setAttribute("aria-expanded", collapsed ? "false" : "true");
}

function updateMarshalSelectionUI() {
  if (!marshalState) return;
  marshalNormalizeSelection();
  const statusEl = document.getElementById("marshalSelectionStatus");
  const deleteBtn = document.getElementById("marshalDeleteBtn");
  const discardBtn = document.getElementById("marshalDiscardBtn");
  const segs = absPassesToSegments(marshalState.absPasses);
  const selected = marshalState.selected;
  if (discardBtn) {
    discardBtn.hidden = !marshalCanDiscard();
    const restore = selected.length > 0 && selected.every((i) => marshalIsDiscarded(i));
    discardBtn.textContent = restore
      ? (i18n.t("history.marshal_restore_pass") || "Restore Selected")
      : (i18n.t("history.marshal_discard_pass") || "Discard Selected");
    discardBtn.disabled = !selected.length;
  }

  if (!selected.length) {
    if (statusEl) statusEl.textContent = i18n.t("history.marshal_none_selected");
    if (deleteBtn) deleteBtn.disabled = true;
    return;
  }

  if (selected.length === 1) {
    const i = selected[0];
    if (statusEl) {
      statusEl.textContent = i18n.t("history.marshal_selected", {
        label: marshalPassLabel(i),
        time: (marshalState.absPasses[i] / 1000).toFixed(3),
        seg: (segs[i] / 1000).toFixed(3),
      });
    }
  } else if (statusEl) {
    statusEl.textContent = i18n.t("history.marshal_selected_multi", { count: selected.length });
  }
  if (deleteBtn) deleteBtn.disabled = false;
}

function renderMarshalLapsList() {
  if (!marshalState) return;
  renderMarshalPilotList();   // its lap count and best follow every edit
  marshalNormalizeSelection();
  const segs = absPassesToSegments(marshalState.absPasses);
  const box = document.getElementById("marshalLapsList");
  let html = "";
  segs.forEach((ms, i) => {
    const label = marshalPassLabel(i);
    const sel = marshalIsSelected(i);
    const off = marshalIsDiscarded(i);
    html += `<button type="button" role="option" aria-selected="${sel ? "true" : "false"}" class="marshal-pass-item${sel ? " is-selected" : ""}${off ? " is-discarded" : ""}" onclick="marshalSelectPass(${i}, event)">
      <div class="marshal-pass-label">${label}</div>
      <div class="marshal-pass-time">${(ms / 1000).toFixed(3)}s</div>
      <div class="marshal-pass-abs">${i18n.t("history.marshal_at", { time: (marshalState.absPasses[i] / 1000).toFixed(3) })}</div>
    </button>`;
  });
  if (!segs.length) html = `<p class="no-data">-</p>`;
  box.innerHTML = html;
  updateMarshalSelectionUI();

  const primary = marshalPrimarySelected();
  if (primary >= 0) {
    const selectedEls = box.querySelectorAll(".marshal-pass-item.is-selected");
    const target = selectedEls[selectedEls.length - 1];
    if (target && target.scrollIntoView) target.scrollIntoView({ block: "nearest" });
  }
}

function marshalSelectPass(i, ev) {
  if (!marshalState) return;
  marshalNormalizeSelection();
  const multi = !!(ev && (ev.ctrlKey || ev.metaKey));
  if (multi) {
    const pos = marshalState.selected.indexOf(i);
    if (pos >= 0) marshalState.selected.splice(pos, 1);
    else marshalState.selected.push(i);
  } else if (marshalState.selected.length === 1 && marshalState.selected[0] === i) {
    marshalState.selected = [];
  } else {
    marshalState.selected = [i];
  }
  marshalNormalizeSelection();
  renderMarshalLapsList();
  drawMarshalChart();
}

function marshalDeleteSelected() {
  if (!marshalState) return;
  marshalNormalizeSelection();
  if (!marshalState.selected.length) return;
  if (marshalState.absPasses.length - marshalState.selected.length < 1 && !marshalState.pilots.length) {
    alert(i18n.t("history.edit_lap_last_error"));
    return;
  }
  const remove = new Set(marshalState.selected);
  marshalState.selected.forEach((i) => marshalState.discarded && marshalState.discarded.delete(marshalState.absPasses[i]));
  marshalState.absPasses = marshalState.absPasses.filter((_, idx) => !remove.has(idx));
  marshalState.selected = [];
  renderMarshalLapsList();
  drawMarshalChart();
}

function marshalZoomAt(centerMs, factor) {
  if (!marshalState) return;
  const dur = marshalRaceDurationMs();
  const oldSpan = marshalState.viewSpanMs || dur;
  const oldStart = marshalState.viewStartMs || 0;
  const frac = oldSpan > 0 ? (centerMs - oldStart) / oldSpan : 0.5;
  let newSpan = Math.max(200, Math.min(dur, oldSpan * factor));
  let newStart = centerMs - frac * newSpan;
  marshalState.viewSpanMs = newSpan;
  marshalState.viewStartMs = newStart;
  marshalClampView();
  drawMarshalChart();
}

function marshalZoomIn() {
  if (!marshalState) return;
  const start = marshalState.viewStartMs || 0;
  const span = marshalState.viewSpanMs || marshalRaceDurationMs();
  marshalZoomAt(start + span / 2, 0.7);
}

function marshalZoomOut() {
  if (!marshalState) return;
  const start = marshalState.viewStartMs || 0;
  const span = marshalState.viewSpanMs || marshalRaceDurationMs();
  marshalZoomAt(start + span / 2, 1.4);
}

function marshalZoomReset() {
  if (!marshalState) return;
  marshalState.viewStartMs = 0;
  marshalState.viewSpanMs = marshalRaceDurationMs();
  marshalClampView();
  drawMarshalChart();
}

function onMarshalWheel(ev) {
  if (!marshalState || !marshalState._chart) return;
  ev.preventDefault();
  const canvas = ev.currentTarget;
  const rect = canvas.getBoundingClientRect();
  const scaleX = canvas.width / rect.width;
  const x = (ev.clientX - rect.left) * scaleX;
  const centerMs = marshalXToMs(x, marshalState._chart);
  marshalZoomAt(centerMs, ev.deltaY < 0 ? 0.85 : 1.18);
}

function onMarshalPointerDown(ev) {
  if (!marshalState || !marshalState._chart) return;
  const canvas = ev.currentTarget;
  const rect = canvas.getBoundingClientRect();
  const scaleX = canvas.width / rect.width;
  const x = (ev.clientX - rect.left) * scaleX;
  const { padL, plotW } = marshalState._chart;
  if (x < padL || x > padL + plotW) return;

  const ms = marshalXToMs(x, marshalState._chart);
  const hitPx = 14;
  const hitMs = Math.abs(marshalXToMs(x + hitPx, marshalState._chart) - ms);
  const nearest = marshalFindNearestMarker(ms, hitMs);

  marshalState.suppressClick = false;
  marshalState.drag = {
    pointerId: ev.pointerId,
    mode: nearest >= 0 ? "marker" : "pan",
    startX: x,
    lastX: x,
    originStartMs: marshalState.viewStartMs || 0,
    markerIndex: nearest,
    moved: false,
    multi: !!(ev.ctrlKey || ev.metaKey),
  };

  try {
    canvas.setPointerCapture(ev.pointerId);
  } catch (e) {}
  canvas.style.cursor = nearest >= 0 ? "ew-resize" : "grabbing";
  ev.preventDefault();
}

function onMarshalPointerMove(ev) {
  if (!marshalState || !marshalState.drag || !marshalState._chart) return;
  if (marshalState.drag.pointerId !== ev.pointerId) return;

  const canvas = ev.currentTarget;
  const rect = canvas.getBoundingClientRect();
  const scaleX = canvas.width / rect.width;
  const x = (ev.clientX - rect.left) * scaleX;
  const dx = x - marshalState.drag.startX;
  if (Math.abs(dx) > 3) {
    marshalState.drag.moved = true;
    marshalState.suppressClick = true;
  }

  if (marshalState.drag.mode === "pan") {
    const msPerPx = (marshalState.viewSpanMs || 1) / Math.max(1, marshalState._chart.plotW);
    marshalState.viewStartMs = marshalState.drag.originStartMs - dx * msPerPx;
    marshalClampView();
    drawMarshalChart();
  } else if (marshalState.drag.mode === "marker" && marshalState.drag.markerIndex >= 0) {
    let ms = Math.round(marshalXToMs(x, marshalState._chart));
    ms = Math.max(0, Math.min(marshalRaceDurationMs(), ms));
    // Snap to local peak while dragging for accuracy
    const centerIdx = marshalSampleIndexAtMs(ms);
    let peakIdx = centerIdx;
    let peakVal = marshalState.samples[centerIdx] || 0;
    const win = 3;
    for (let i = Math.max(0, centerIdx - win); i <= Math.min(marshalState.samples.length - 1, centerIdx + win); i++) {
      if (marshalState.samples[i] > peakVal) {
        peakVal = marshalState.samples[i];
        peakIdx = i;
      }
    }
    const draggedFrom = marshalState.absPasses[marshalState.drag.markerIndex];
    marshalState.absPasses[marshalState.drag.markerIndex] =
      marshalFreeTime(Math.max(1, marshalTimeAt(peakIdx)), marshalState.drag.markerIndex);
    if (marshalState.discarded && marshalState.discarded.delete(draggedFrom)) {
      marshalState.discarded.add(marshalState.absPasses[marshalState.drag.markerIndex]);
    }
    // Keep order stable while dragging one marker: resort and remap selection/drag index
    const oldSelectedTimes = marshalState.selected.map((i) => marshalState.absPasses[i]);
    const dragTime = marshalState.absPasses[marshalState.drag.markerIndex];
    marshalState.absPasses.sort((a, b) => a - b);
    marshalState.drag.markerIndex = marshalState.absPasses.indexOf(dragTime);
    marshalState.selected = oldSelectedTimes
      .map((t) => marshalState.absPasses.indexOf(t))
      .filter((i) => i >= 0);
    if (marshalState.selected.indexOf(marshalState.drag.markerIndex) < 0) {
      marshalState.selected = [marshalState.drag.markerIndex];
    }
    renderMarshalLapsList();
    drawMarshalChart();
  }
  marshalState.drag.lastX = x;
  ev.preventDefault();
}

function onMarshalPointerUp(ev) {
  if (!marshalState || !marshalState.drag) return;
  if (marshalState.drag.pointerId !== ev.pointerId) return;
  const canvas = ev.currentTarget;
  const drag = marshalState.drag;
  marshalState.drag = null;
  canvas.style.cursor = "crosshair";
  try {
    canvas.releasePointerCapture(ev.pointerId);
  } catch (e) {}

  if (!drag.moved) {
    // Treat as click selection / add
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / rect.width;
    const x = (ev.clientX - rect.left) * scaleX;
    handleMarshalClickAtX(x, drag.multi);
  } else {
    // Finalize order after drag
    const selectedTimes = marshalState.selected.map((i) => marshalState.absPasses[i]);
    marshalState.absPasses.sort((a, b) => a - b);
    marshalState.selected = selectedTimes
      .map((t) => marshalState.absPasses.indexOf(t))
      .filter((i) => i >= 0);
    renderMarshalLapsList();
    drawMarshalChart();
  }
  marshalState.suppressClick = false;
}

function handleMarshalClickAtX(x, multi) {
  if (!marshalState || !marshalState._chart) return;
  const { padL, plotW } = marshalState._chart;
  if (x < padL || x > padL + plotW) return;

  const ms = marshalXToMs(x, marshalState._chart);
  const hitPx = 14;
  const hitMs = Math.abs(marshalXToMs(x + hitPx, marshalState._chart) - ms);
  const nearest = marshalFindNearestMarker(ms, Math.max(hitMs, marshalState.intervalMs * 4));

  if (nearest >= 0) {
    marshalNormalizeSelection();
    if (multi) {
      const pos = marshalState.selected.indexOf(nearest);
      if (pos >= 0) marshalState.selected.splice(pos, 1);
      else marshalState.selected.push(nearest);
    } else if (marshalState.selected.length === 1 && marshalState.selected[0] === nearest) {
      marshalState.selected = [];
    } else {
      marshalState.selected = [nearest];
    }
  } else if (!multi) {
    // Add missing crossing near click, snapped to local peak
    const idx = marshalSampleIndexAtMs(ms);
    let peakIdx = idx;
    let peakVal = marshalState.samples[idx] || 0;
    const win = 5;
    for (let i = Math.max(0, idx - win); i <= Math.min(marshalState.samples.length - 1, idx + win); i++) {
      if (marshalState.samples[i] > peakVal) {
        peakVal = marshalState.samples[i];
        peakIdx = i;
      }
    }
    const newMs = Math.max(1, marshalTimeAt(peakIdx));
    // The peak may already carry a pass: select it rather than add a 1 ms lap.
    if (!marshalState.absPasses.includes(newMs)) {
      marshalState.absPasses.push(newMs);
      marshalState.absPasses.sort((a, b) => a - b);
    }
    marshalState.selected = [marshalState.absPasses.indexOf(newMs)];
  }

  marshalNormalizeSelection();
  renderMarshalLapsList();
  drawMarshalChart();
}

function drawMarshalChart() {
  if (!marshalState) return;
  marshalNormalizeSelection();
  const canvas = document.getElementById("marshalChart");
  const ctx = canvas.getContext("2d");
  const w = canvas.width;
  const h = canvas.height;
  const padL = 44, padR = 14, padT = 18, padB = 30;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = "#000000";
  ctx.fillRect(0, 0, w, h);

  const samples = marshalState.samples;
  const n = samples.length;
  if (!n) {
    marshalState._chart = null;
    ctx.fillStyle = "#ffffff";
    ctx.font = "bold 16px sans-serif";
    ctx.fillText(i18n.t("history.marshal_no_samples"), padL, h / 2);
    return;
  }

  marshalClampView();
  const viewStart = marshalState.viewStartMs || 0;
  const viewSpan = marshalState.viewSpanMs || marshalRaceDurationMs();
  const viewEnd = viewStart + viewSpan;
  const i0 = Math.max(0, marshalSampleIndexAtMs(viewStart) - 1);
  const i1 = Math.min(n - 1, marshalSampleIndexAtMs(viewEnd) + 1);

  let minV = 255, maxV = 0;
  for (let i = i0; i <= i1; i++) {
    if (samples[i] < minV) minV = samples[i];
    if (samples[i] > maxV) maxV = samples[i];
  }
  minV = Math.max(0, Math.min(minV, marshalState.exit - 10));
  maxV = Math.min(255, Math.max(maxV, marshalState.enter + 10));
  if (maxV <= minV) maxV = minV + 1;
  if (marshalState.channels) { minV = 0; maxV = 255; }

  const chart = { padL, padR, padT, padB, plotW, plotH, n, minV, maxV };
  const xAtMs = (ms) => marshalMsToX(ms, chart);
  const yAt = (v) => padT + (1 - (v - minV) / (maxV - minV)) * plotH;

  // Grid
  ctx.strokeStyle = "rgba(255,255,255,0.28)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let g = 0; g <= 4; g++) {
    const y = padT + (g / 4) * plotH;
    ctx.moveTo(padL, y);
    ctx.lineTo(padL + plotW, y);
  }
  ctx.stroke();

  // Enter / exit
  const enterY = yAt(marshalState.enter);
  const exitY = yAt(marshalState.exit);
  ctx.setLineDash([8, 5]);
  ctx.lineWidth = 2.5;
  ctx.strokeStyle = "#ff4d4d";
  ctx.beginPath();
  ctx.moveTo(padL, enterY);
  ctx.lineTo(padL + plotW, enterY);
  ctx.stroke();
  ctx.strokeStyle = "#ffb020";
  ctx.beginPath();
  ctx.moveTo(padL, exitY);
  ctx.lineTo(padL + plotW, exitY);
  ctx.stroke();
  ctx.setLineDash([]);

  ctx.font = "bold 12px sans-serif";
  ctx.fillStyle = "#ff8a80";
  ctx.fillText(i18n.t("calib.enter_short") + " " + marshalState.enter, padL + 6, Math.max(padT + 12, enterY - 6));
  ctx.fillStyle = "#ffd54f";
  ctx.fillText(i18n.t("calib.exit_short") + " " + marshalState.exit, padL + 6, Math.min(padT + plotH - 4, exitY + 14));

  // Context traces are read-only; edits always belong to the selected pilot.
  // Other pilots' traces show faintly unless their dot hides them.
  if (marshalState.channels) {
    marshalState.channels.forEach((values, slot) => {
      const pilot = marshalState.pilots.find(p => p.slot === slot);
      if (values === samples || !pilot || marshalState.hiddenSlots?.has(slot)) return;
      const color = '#' + (Number(pilot.color) & 0xffffff).toString(16).padStart(6, '0');
      ctx.beginPath();
      for (let i = i0; i <= i1; i++) {
        const x = xAtMs(marshalTimeAt(i)), y = yAt(values[i]);
        if (i === i0 || marshalTimeAt(i) - marshalTimeAt(i - 1) > marshalState.intervalMs * 3) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = color;
      ctx.globalAlpha = 0.35;
      ctx.lineWidth = 1;
      ctx.stroke();
    });
    ctx.globalAlpha = 1;
  }
  // RSSI line in view
  ctx.beginPath();
  let started = false;
  for (let i = i0; i <= i1; i++) {
    const x = xAtMs(marshalTimeAt(i));
    const y = yAt(samples[i]);
    if (!started || (marshalState.times && i > 0 && marshalTimeAt(i) - marshalTimeAt(i-1) > marshalState.intervalMs * 3)) {
      ctx.moveTo(x, y);
      started = true;
    } else {
      ctx.lineTo(x, y);
    }
  }
  ctx.strokeStyle = "#4da3ff";
  ctx.lineWidth = 2.5;
  ctx.stroke();

  drawMarshalOvertime(ctx, chart, viewStart, viewEnd);

  // Markers
  marshalState.absPasses.forEach((absMs, idx) => {
    if (absMs < viewStart - marshalState.intervalMs || absMs > viewEnd + marshalState.intervalMs) return;
    const si = marshalSampleIndexAtMs(absMs);
    const x = xAtMs(absMs);
    const y = yAt(samples[si]);
    const selected = marshalIsSelected(idx);

    if (selected) {
      ctx.fillStyle = "rgba(255, 229, 102, 0.12)";
      ctx.fillRect(x - 10, padT, 20, plotH);
    }

    // A discarded pass stays on the chart, dashed and grey.
    const off = marshalIsDiscarded(idx);
    const ink = selected ? "#ffe566" : off ? "#8a8f98" : "#ffffff";
    ctx.strokeStyle = ink;
    ctx.lineWidth = selected ? 3.5 : 2;
    if (off) ctx.setLineDash([5, 4]);
    ctx.beginPath();
    ctx.moveTo(x, padT);
    ctx.lineTo(x, padT + plotH);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.fillStyle = ink;
    ctx.beginPath();
    ctx.arc(x, y, selected ? 7 : 5, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "#000000";
    ctx.lineWidth = 1.5;
    ctx.stroke();

    let counted = 0;
    for (let k = 0; k < idx; k++) if (!marshalIsDiscarded(k)) counted++;
    const badge = off ? "\u2715" : counted === 0 ? "G1" : "L" + counted;
    ctx.font = "bold 11px sans-serif";
    const tw = ctx.measureText(badge).width;
    const bx = x - tw / 2 - 4;
    const by = padT - 2;
    ctx.fillStyle = ink;
    ctx.fillRect(bx, by - 12, tw + 8, 14);
    ctx.fillStyle = "#000000";
    ctx.fillText(badge, bx + 4, by - 1);
  });

  // Axis labels for current view
  ctx.fillStyle = "#ffffff";
  ctx.font = "bold 12px sans-serif";
  ctx.fillText(String(maxV), 6, padT + 10);
  ctx.fillText(String(minV), 6, padT + plotH);
  const startLabel = (viewStart / 1000).toFixed(1) + "s";
  const endLabel = (viewEnd / 1000).toFixed(1) + "s";
  ctx.fillText(startLabel, padL, h - 8);
  ctx.fillText(endLabel, padL + plotW - ctx.measureText(endLabel).width, h - 8);

  marshalState._chart = chart;
}

// Where the heat time ran out: everything after it is overtime, when only
// pilots still on their finish lap can score. A dashed line shows the end of
// the finish grace. Races saved before rc.3 carry no heat time and show none.
function drawMarshalOvertime(ctx, chart, viewStart, viewEnd) {
  const heatMs = Number(marshalState.race?.heatMs) || 0;
  if (!heatMs || heatMs > viewEnd) return;
  const { padT, padL, plotW, plotH } = chart;
  const graceEnd = heatMs + (Number(marshalState.race.graceMs) || 0);
  const x0 = Math.max(padL, marshalMsToX(heatMs, chart));
  const ink = "#d08cff";
  ctx.fillStyle = "rgba(208, 140, 255, 0.10)";
  ctx.fillRect(x0, padT, padL + plotW - x0, plotH);
  ctx.font = "bold 11px sans-serif";
  const label = (text, x, y) => {
    const tw = ctx.measureText(text).width;
    const lx = Math.min(x + 4, padL + plotW - tw - 8);
    ctx.fillStyle = "rgba(0, 0, 0, 0.7)";
    ctx.fillRect(lx, y - 11, tw + 6, 14);
    ctx.fillStyle = ink;
    ctx.fillText(text, lx + 3, y);
  };
  ctx.strokeStyle = ink;
  ctx.lineWidth = 2;
  if (heatMs >= viewStart) {
    ctx.beginPath();
    ctx.moveTo(x0, padT);
    ctx.lineTo(x0, padT + plotH);
    ctx.stroke();
    label("Time up " + formatMarshalClock(heatMs), x0, padT + plotH - 6);
  } else label("Overtime", padL, padT + plotH - 6);
  if (graceEnd > heatMs && graceEnd >= viewStart && graceEnd <= viewEnd) {
    const xg = marshalMsToX(graceEnd, chart);
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    ctx.moveTo(xg, padT);
    ctx.lineTo(xg, padT + plotH);
    ctx.stroke();
    ctx.setLineDash([]);
    label("Grace ends", xg, padT + plotH - 22);
  }
}

// 125000 -> "2:05"
function formatMarshalClock(ms) {
  const total = Math.round(ms / 1000);
  return Math.floor(total / 60) + ":" + String(total % 60).padStart(2, "0");
}

function marshalRecalculate() {
  if (!marshalState || !marshalState.samples.length) return;
  const samples = marshalState.samples;
  const enter = marshalState.enter;
  const exit = marshalState.exit;
  const interval = marshalState.intervalMs;
  const minLapMs = Number(marshalState.minLapMs || marshalState.race.minLapMs) || 2000;
  const abs = [];
  let crossing = false;
  let peak = 0;
  let peakIdx = 0;
  let lastPass = -minLapMs;
  for (let i = 0; i < samples.length; i++) {
    const v = samples[i];
    if (!crossing && v >= enter) {
      crossing = true;
      peak = v;
      peakIdx = i;
    } else if (crossing) {
      if (v > peak) {
        peak = v;
        peakIdx = i;
      }
      if (v < exit) {
        const t = Math.max(1, marshalTimeAt(peakIdx));
        if (t - lastPass >= minLapMs) {
          abs.push(t);
          lastPass = t;
        }
        crossing = false;
        peak = 0;
      }
    }
  }
  if (abs.length) {
    marshalState.absPasses = abs;
    marshalState.discarded = new Set();
    marshalState.selected = [];
    renderMarshalLapsList();
    drawMarshalChart();
  } else {
    alert(i18n.t("history.marshal_recalc_none"));
  }
}

function refreshRaceHistoryViews(timestamp) {
  // Keep open race details/timeline/analytics in sync after lap edits
  if (currentDetailRace && currentDetailRace.timestamp === timestamp) {
    const idx = raceHistoryData.findIndex((r) => r.timestamp === timestamp);
    if (idx >= 0) {
      viewRaceDetails(idx);
    }
  }
}

// Both endpoints answer 200 with {"status":"ERROR"} on a failed write, so the
// HTTP status alone never proves anything was saved.
function assertSaved(data, what) {
  if (!data || data.status !== "OK") {
    throw new Error(what + " not saved: " + JSON.stringify(data));
  }
  return data;
}

function saveRaceChanges() {
  if (!marshalState) return;
  if (!marshalStorePilot()) return;
  if (marshalState.isLive) {
    const payload = {
      lapRevision: marshalState.lapRevision,
      minLapMs: Number(marshalState.minLapMs) || undefined,
      pilots: marshalState.pilots.map(p => {
        const lapTimes = p.lapTimes.map(ms => Math.round(ms));
        const marked = new Set(p.discardedPasses || []);
        const discarded = [];
        let elapsed = 0;
        lapTimes.forEach((ms, index) => {
          elapsed += ms;
          if (marked.has(elapsed)) discarded.push(index);
        });
        return { slot: p.slot, lapTimes, discarded };
      }),
    };
    const btn = document.getElementById("marshalSaveBtn");
    if (btn) btn.disabled = true;
    return fetch("/api/c5/race/setLaps", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(payload),
    })
      .then(async (r) => {
        const data = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(data.error || ("HTTP " + r.status));
        if (payload.minLapMs) {
          const secStr = (payload.minLapMs / 1000).toFixed(1);
          const mlCfg = document.getElementById("minLap"); if (mlCfg) mlCfg.value = secStr;
          const mlCal = document.getElementById("c5pLiveMinLap"); if (mlCal) mlCal.value = secStr;
        }
        closeMarshalModal();
        return c5RaceResync();
      })
      .catch((err) => {
        console.error("[Marshal] Live apply failed:", err);
        const meta = document.getElementById("marshalMeta");
        if (meta) meta.textContent = "Failed to apply live edits: " + (err.message || err);
      })
      .finally(() => { if (btn) btn.disabled = false; });
  }
  const pilotEdits = marshalState.pilots.map(p => ({
    lapTimes: countedLapTimes(p.lapTimes, p.discardedPasses),
    discardedPasses: (p.discardedPasses || []).slice(),
  }));
  const ts = marshalState.raceTimestamp || marshalState.race.timestamp;

  const details = new URLSearchParams();
  details.append("timestamp", ts);
  details.append("name", document.getElementById("raceName").value);
  details.append("tag", document.getElementById("raceTag").value);
  details.append("totalDistance", parseFloat(document.getElementById("raceDistance").value) || 0);
  details.append("notes", document.getElementById("raceEditNotes").value.trim());

  // Lap times come from the graph when there is one, and from the typed list
  // when there is not.
  let segs;
  if (marshalState.hasHistory) {
    segs = absPassesToSegments(marshalState.absPasses);
  } else {
    const rows = readLapEditInputs();
    rows.forEach((row) => row.input.classList.toggle("is-invalid", !row.valid));
    if (rows.some((row) => !row.valid)) {
      alert(i18n.t("messages.race_edit_invalid_laps"));
      return;
    }
    segs = rows.map((row) => row.ms);
  }
  if (!segs.length && !pilotEdits.length) {
    alert(i18n.t("messages.race_edit_no_laps"));
    return;
  }

  return fetch("/races/update", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: details,
  })
    .then((r) => r.json())
    .then((data) => assertSaved(data, "Race details"))
    .then(() => {
      return fetch("/races/updateLaps", {
        method: "POST",
        headers: { Accept: "application/json", "Content-Type": "application/json" },
        body: JSON.stringify(pilotEdits.length ? { timestamp: ts, pilots: pilotEdits } : { timestamp: ts, lapTimes: segs }),
      })
        .then((r) => r.json())
        .then((data) => assertSaved(data, "Lap times"));
    })
    .then(() => {
      alert(i18n.t("history.marshal_saved"));
      closeMarshalModal();
      return loadRaceHistory(() => refreshRaceHistoryViews(ts));
    })
    .catch((err) => {
      console.error("Error saving race:", err);
      alert(i18n.t("messages.race_update_error"));
    });
}

// ---- Firmware updates over the air ----
//
// A full update is two uploads against ElegantOTA: the filesystem first, then
// the firmware, then one reboot. ElegantOTA's own auto-reboot is disabled in
// firmware precisely so the order can be controlled here; restarting between
// the two would leave new firmware running against the old filesystem.
//
// The contract is GET /ota/start?mode=fs|firmware followed by a multipart POST
// to /ota/upload.

let otaDeviceInfo = null;
let otaSource = "online";
let otaReleases = [];

// Where published firmware lives. Both of these send
// Access-Control-Allow-Origin, so the browser can fetch them even though this
// page is served by the gate on a different origin. The gate never needs
// internet access of its own, which matters because it usually has none: as a
// WiFi access point it has no upstream, and over USB it is given no default
// route deliberately.
const OTA_SITE = "https://fpvgate.xyz";
const OTA_RELEASES_API = "https://api.fpvgate.xyz/v1/releases";

// Releases from this version on use the standardised per-board layout:
// <board>/firmware.bin rather than <Board-Dir>/<Prefix>_firmware.bin. This
// mirrors MODERN_FIRMWARE_LAYOUT_VERSION in the web flasher; the two must agree
// or a device will ask for files that are not there.
const OTA_MODERN_LAYOUT_FROM = "v1.7.3";

// Compares tags like v1.8.0-beta-1. Anything after the first dash is a
// pre-release label and plays no part in ordering.
function otaVersionParts(tag) {
  const cleaned = (tag || "").replace(/^[^0-9]*/, "").split("-")[0];
  return cleaned ? cleaned.split(".").map((n) => parseInt(n, 10) || 0) : [];
}

function otaVersionAtLeast(tag, minimum) {
  const a = otaVersionParts(tag);
  const b = otaVersionParts(minimum);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] || 0;
    const y = b[i] || 0;
    if (x > y) return true;
    if (x < y) return false;
  }
  return true;
}

function toggleOtaSource() {
  setOtaSource(otaSource === "online" ? "file" : "online");
}

function setOtaSource(source) {
  otaSource = source;
  const online = document.getElementById("otaSourceOnline");
  const file = document.getElementById("otaSourceFile");
  const toggle = document.getElementById("otaSourceToggle");
  if (online) online.style.display = source === "online" ? "block" : "none";
  if (file) file.style.display = source === "file" ? "block" : "none";
  // The link offers the other mode, so it reads as an action rather than a
  // label for where you already are.
  if (toggle) {
    toggle.textContent = i18n.t(
      source === "online" ? "settings.firmware.source_file" : "settings.firmware.source_online"
    );
  }
  const hint = document.getElementById("otaHint");
  if (hint) {
    hint.textContent = i18n.t(
      source === "online" ? "settings.firmware.hint_online" : "settings.firmware.hint"
    );
  }
  showOtaWarning("");
}

// Builds the URLs for one release, for this device's board. The board comes
// from the device itself rather than being guessed, because flashing another
// board's firmware bricks it.
function otaBuildUrls(release) {
  const board = otaDeviceInfo && otaDeviceInfo.board;
  if (!board || board === "unknown") return null;
  // The archive also lists older images for wired flashing. Keep the existing
  // gate OTA version floor when reading the archive.
  if (!otaVersionAtLeast(release.tag, OTA_MODERN_LAYOUT_FROM)) return null;
  if (!release.prerelease) {
    const parts = release.boards?.[board.toLowerCase()]?.parts || [];
    const firmware = parts.find((part) => part.file === "firmware.bin");
    const filesystem = parts.find((part) => part.file === "littlefs.bin");
    if (!firmware?.url || !filesystem?.url ||
        !Number.isSafeInteger(firmware.size) || firmware.size <= 0 ||
        !Number.isSafeInteger(filesystem.size) || filesystem.size <= 0) return null;
    return {
      firmware: firmware.url + "?src=gate-ota",
      filesystem: filesystem.url + "?src=gate-ota",
      firmwareSize: firmware.size,
      filesystemSize: filesystem.size,
    };
  }
  const base = `${OTA_SITE}/preRelease/${release.tag}/${board}/`;
  return { firmware: base + "firmware.bin", filesystem: base + "littlefs.bin" };
}

function loadOtaVersions() {
  const select = document.getElementById("otaVersionSelect");
  const includePre = document.getElementById("otaPreReleaseToggle");
  if (!select) return Promise.resolve();
  select.innerHTML = `<option value="">${i18n.t("settings.firmware.loading_versions")}</option>`;

  const wantPre = includePre && includePre.checked;
  const jobs = [
    fetch(OTA_RELEASES_API)
      .then((r) => (r.ok ? r.json() : null))
      .then((index) => {
        if (index?.schema !== 1) return [];
        return Object.entries(index.versions || {})
          .sort(([a], [b]) => b.localeCompare(a, undefined, { numeric: true }))
          .map(([tag, version]) => ({
            tag,
            name: tag,
            prerelease: false,
            boards: version.boards,
            notesUrl: version.release_notes,
          }));
      })
      .catch(() => []),
  ];
  if (wantPre) {
    jobs.push(
      fetch(`${OTA_SITE}/preRelease/index.json`)
        .then((r) => (r.ok ? r.json() : { versions: [] }))
        .then((d) =>
          (d.versions || []).map((v) => ({ tag: v.tag, name: `${v.tag} (pre-release)`, prerelease: true, notes: v.notes || "" }))
        )
        .catch(() => [])
    );
  }

  return Promise.all(jobs).then((groups) => {
    // Pre-releases first: someone who asked to see them is usually after the
    // newest thing, not the newest stable.
    otaReleases = [].concat(...groups.reverse());
    const usable = otaReleases.filter((r) => otaBuildUrls(r));
    select.innerHTML = "";
    if (!usable.length) {
      select.innerHTML = `<option value="">${i18n.t("settings.firmware.no_versions")}</option>`;
      return;
    }
    usable.forEach((r, i) => {
      const opt = document.createElement("option");
      opt.value = r.tag;
      opt.textContent = r.name + (i === 0 ? ` ${i18n.t("settings.firmware.newest")}` : "");
      select.appendChild(opt);
    });
    select.value = usable[0].tag;
    onOtaVersionChange();
  });
}

function onOtaVersionChange() {
  const select = document.getElementById("otaVersionSelect");
  const notes = document.getElementById("otaReleaseNotes");
  const notesWrap = document.getElementById("otaNotesWrap");
  const release = otaReleases.find((r) => r.tag === (select && select.value));
  showOtaWarning("");
  if (!notes || !notesWrap) return;
  if (release && release.notes) {
    notes.textContent = release.notes.trim();
    notesWrap.style.display = "block";
    notesWrap.open = false;
  } else {
    notesWrap.style.display = "none";
    if (release?.notesUrl) {
      fetch(release.notesUrl)
        .then((r) => (r.ok ? r.text() : ""))
        .then((text) => {
          release.notes = text.trim();
          if (release.notes && otaReleases.includes(release) && select.value === release.tag) {
            notes.textContent = release.notes;
            notesWrap.style.display = "block";
            notesWrap.open = false;
          }
        })
        .catch(() => {});
    }
  }
  if (release && otaDeviceInfo && release.tag.replace(/^v/, "") === (otaDeviceInfo.version || "")) {
    showOtaWarning(i18n.t("settings.firmware.warn_same_version"));
  }
}

// Downloads one part in the browser and hands back a File, so the upload path
// is identical whether the bytes came from the internet or from disk.
function otaFetchPart(url, name, label, expectedSize) {
  otaProgress(0, `${i18n.t("settings.firmware.label_downloading")} ${label}`);
  return fetch(url, { cache: "no-store" }).then((r) => {
    if (!r.ok) throw new Error(i18n.t("settings.firmware.err_http", { label: label, status: r.status }));
    return r.blob().then((blob) => {
      // Content-Length is deliberately NOT used here. The host serves these
      // gzipped, so the header carries the compressed length while blob.size is
      // the decompressed length, and comparing them fails every time. fetch
      // already rejects a genuinely truncated response.
      //
      // Where a size is known independently it is worth checking. A filesystem
      // image is always exactly the size of the partition it targets, so a
      // mismatch means the wrong file or the wrong board.
      if (expectedSize && blob.size !== expectedSize) {
        throw new Error(
          i18n.t("settings.firmware.err_wrong_size", {
            label: label,
            got: formatBytes(blob.size),
            want: formatBytes(expectedSize),
          })
        );
      }
      if (blob.size < 65536) {
        throw new Error(i18n.t("settings.firmware.err_too_small", { label: label, size: formatBytes(blob.size) }));
      }
      return new File([blob], name);
    });
  });
}

function otaLog(message, isError) {
  const box = document.getElementById("otaLog");
  if (!box) return;
  const running = document.getElementById("otaRunning");
  if (running) running.style.display = "block";
  // Open the details only when something has gone wrong. A successful update
  // does not need its log read, but a failure should not have to be hunted for.
  const wrap = document.getElementById("otaLogWrap");
  if (wrap && isError) wrap.open = true;
  const line = document.createElement("div");
  if (isError) line.className = "ota-log-error";
  line.textContent = message;
  box.appendChild(line);
  box.scrollTop = box.scrollHeight;
}

function otaProgress(percent, text) {
  const wrap = document.getElementById("otaRunning");
  const bar = document.getElementById("otaProgressBar");
  const label = document.getElementById("otaProgressText");
  if (!wrap) return;
  wrap.style.display = "block";
  if (bar) bar.style.width = Math.max(0, Math.min(100, percent)) + "%";
  if (label) label.textContent = text || "";
}

function formatBytes(n) {
  if (!n && n !== 0) return "unknown";
  if (n >= 1048576) return (n / 1048576).toFixed(2) + " MB";
  if (n >= 1024) return (n / 1024).toFixed(0) + " KB";
  return n + " B";
}

// ---- C5 receiver firmware -------------------------------------------------
// The C5 has its own firmware and releases (FPVGateC5MK). Each release commits
// release/<board>/firmware.bin, which raw.githubusercontent.com serves with
// Access-Control-Allow-Origin, as the releases API does. So, as for the gate's
// own firmware, the browser downloads it, passes it to the gate, and the gate
// sends it to the C5 over their link (C5 firmware 3 and up).
const C5FW_RELEASES_API = "https://api.github.com/repos/LouisHitchcock/FPVGateC5MK/releases";
const C5FW_RAW = "https://raw.githubusercontent.com/LouisHitchcock/FPVGateC5MK";
let c5FwSource = "online";
let c5FwReleases = [];
let c5FwStatus = null;
let c5FwTimer = null;

function c5FwShowWarning(text) {
  const el = document.getElementById("c5FwWarning");
  if (!el) return;
  el.textContent = text || "";
  el.style.display = text ? "block" : "none";
}

function c5FwProgress(percent, text) {
  const wrap = document.getElementById("c5FwRunning");
  if (!wrap) return;
  wrap.style.display = "block";
  document.getElementById("c5FwProgressBar").style.width = Math.max(0, Math.min(100, percent)) + "%";
  document.getElementById("c5FwProgressText").textContent = text;
}

function c5FwBusy(state) {
  return ["starting", "sending", "finishing", "restarting"].includes(state);
}

function loadC5Firmware() {
  const section = document.getElementById("c5FwSection");
  if (!section) return;
  fetch("/api/c5/update")
    .then((r) => (r.ok ? r.json() : null))
    .then((s) => {
      if (!s) return;
      c5FwStatus = s;
      const c5 = s.c5 || {};
      section.style.display = c5.online || c5FwBusy(s.state) ? "block" : "none";
      renderC5FwInfo();
      if (!c5FwReleases.length) loadC5FwVersions();
      if (c5FwBusy(s.state)) watchC5Update();
    })
    .catch(() => {});
}

function renderC5FwInfo() {
  const box = document.getElementById("c5FwInfo");
  const button = document.getElementById("c5FwStartBtn");
  const c5 = (c5FwStatus && c5FwStatus.c5) || {};
  const updatable = c5.online && c5.firmware >= 3;
  if (box) {
    box.innerHTML = updatable
      ? `<span class="ota-device-name">${escapeHtml(c5.board)}</span><span class="ota-device-sizes">${escapeHtml(c5.version)}</span>`
      : "";
  }
  if (!c5.online) c5FwShowWarning(i18n.t("settings.c5fw.offline"));
  else if (c5.firmware < 3) c5FwShowWarning(i18n.t("settings.c5fw.too_old"));
  else c5FwShowWarning("");
  if (button) button.disabled = !updatable || c5FwBusy(c5FwStatus && c5FwStatus.state);
}

function loadC5FwVersions() {
  const select = document.getElementById("c5FwVersionSelect");
  if (!select) return;
  fetch(C5FW_RELEASES_API)
    .then((r) => (r.ok ? r.json() : []))
    .then((list) => {
      c5FwReleases = (list || [])
        .filter((r) => !r.draft)
        .map((r) => ({
          tag: r.tag_name,
          name: (r.name || r.tag_name) + (r.prerelease ? " (pre-release)" : ""),
          notes: r.body || "",
        }));
      select.innerHTML = "";
      if (!c5FwReleases.length) {
        select.innerHTML = `<option value="">${i18n.t("settings.c5fw.no_versions")}</option>`;
        return;
      }
      const installed = ((c5FwStatus && c5FwStatus.c5) || {}).version;
      c5FwReleases.forEach((r, i) => {
        const opt = document.createElement("option");
        opt.value = r.tag;
        opt.textContent =
          r.name +
          (i === 0 ? ` ${i18n.t("settings.firmware.newest")}` : "") +
          (installed && r.tag.replace(/^v/, "") === installed ? ` ${i18n.t("settings.c5fw.installed")}` : "");
        select.appendChild(opt);
      });
      onC5FwVersionChange();
    })
    .catch(() => {
      select.innerHTML = `<option value="">${i18n.t("settings.c5fw.no_versions")}</option>`;
    });
}

function onC5FwVersionChange() {
  const select = document.getElementById("c5FwVersionSelect");
  const wrap = document.getElementById("c5FwNotesWrap");
  const release = c5FwReleases.find((r) => r.tag === (select && select.value));
  if (!wrap) return;
  wrap.style.display = release && release.notes ? "block" : "none";
  document.getElementById("c5FwNotes").textContent = release ? release.notes.trim() : "";
}

function toggleC5FwSource() {
  c5FwSource = c5FwSource === "online" ? "file" : "online";
  document.getElementById("c5FwOnline").style.display = c5FwSource === "online" ? "block" : "none";
  document.getElementById("c5FwFile").style.display = c5FwSource === "file" ? "block" : "none";
  document.getElementById("c5FwSourceToggle").textContent = i18n.t(
    c5FwSource === "online" ? "settings.c5fw.source_file" : "settings.c5fw.source_online"
  );
}

// The image for the C5's own board: the boards' link pins differ, so the
// gate also refuses an image built for the other one.
async function c5FwImage() {
  if (c5FwSource === "file") {
    const file = document.getElementById("c5FwFileInput").files[0];
    if (!file) throw new Error(i18n.t("settings.c5fw.no_file"));
    return file;
  }
  const tag = document.getElementById("c5FwVersionSelect").value;
  const board = c5FwStatus.c5.board;
  if (!tag) throw new Error(i18n.t("settings.c5fw.no_versions"));
  c5FwProgress(0, i18n.t("settings.c5fw.downloading", { version: tag }));
  const r = await fetch(`${C5FW_RAW}/${tag}/release/${board}/firmware.bin`, { cache: "no-store" });
  if (!r.ok) throw new Error(`${tag} (${board}): HTTP ${r.status}`);
  return r.blob();
}

async function startC5Update() {
  if (sdSetupPosting || sdSetupActive) {
    c5FwShowWarning(i18n.t("settings.sd_setup.busy"));
    return;
  }
  const button = document.getElementById("c5FwStartBtn");
  c5FwShowWarning("");
  if (button) button.disabled = true;
  try {
    const image = await c5FwImage();
    c5FwProgress(0, i18n.t("settings.c5fw.uploading"));
    const up = await fetch("/api/c5/firmware", {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream" },
      body: image,
    });
    const info = await up.json().catch(() => ({}));
    if (!up.ok) throw new Error(info.error || "HTTP " + up.status);
    const start = await fetch("/api/c5/update", { method: "POST" });
    const started = await start.json().catch(() => ({}));
    if (!start.ok) throw new Error(started.error || "HTTP " + start.status);
    watchC5Update();
  } catch (err) {
    document.getElementById("c5FwRunning").style.display = "none";
    c5FwShowWarning(err.message);
    if (button) button.disabled = false;
  }
}

// Progress comes from the gate, which does the sending.
function watchC5Update() {
  if (c5FwTimer) return;
  c5FwTimer = setInterval(() => {
    fetch("/api/c5/update")
      .then((r) => r.json())
      .then((s) => {
        c5FwStatus = s;
        const pct = s.size ? Math.floor((100 * s.sent) / s.size) : 0;
        if (s.state === "starting") c5FwProgress(0, i18n.t("settings.c5fw.starting"));
        else if (s.state === "sending") c5FwProgress(pct, i18n.t("settings.c5fw.sending", { percent: pct }));
        else if (s.state === "finishing") c5FwProgress(100, i18n.t("settings.c5fw.finishing"));
        else if (s.state === "restarting") c5FwProgress(100, i18n.t("settings.c5fw.restarting"));
        if (c5FwBusy(s.state)) return;
        clearInterval(c5FwTimer);
        c5FwTimer = null;
        if (s.state === "done") c5FwProgress(100, i18n.t("settings.c5fw.done", { version: s.c5.version }));
        else if (s.state === "failed") c5FwProgress(0, i18n.t("settings.c5fw.failed", { error: s.error }));
        renderC5FwInfo();
        loadC5FwVersions();
      })
      .catch(() => {});   // the gate is busy; try again next tick
  }, 500);
}

// Reads what the device is and how much room it has. Everything the update
// path refuses to do depends on this, so a failure here disables the button
// rather than letting an unchecked update proceed.
function loadOtaDeviceInfo() {
  const box = document.getElementById("otaDeviceInfo");
  const button = document.getElementById("otaStartBtn");
  if (!box) return Promise.resolve(null);

  return fetch("/api/system/info")
    .then((r) => {
      if (!r.ok) throw new Error("HTTP " + r.status);
      return r.json();
    })
    .then((info) => {
      otaDeviceInfo = info;
      const fsSize = info.filesystem ? info.filesystem.size : null;
      const appSize = info.app ? info.app.updateSize || info.app.size : null;
      box.innerHTML =
        `<span class="ota-device-name">${escapeHtml(info.board || "unknown board")}</span>` +
        `<span class="ota-device-sizes">${escapeHtml(info.version || "?")}</span>` +
        `<span class="ota-device-sizes">&middot; ${formatBytes(appSize)} + ${formatBytes(fsSize)}</span>`;
      if (info.board === "unknown") {
        showOtaWarning(i18n.t("settings.firmware.warn_unknown_board"));
      }
      if (button) button.disabled = false;
      // The version list depends on knowing the board, so it is only fetched
      // once the device has said what it is.
      loadOtaVersions();
      return info;
    })
    .catch((err) => {
      console.error("Could not read device info:", err);
      // Older firmware has no /api/system/info. Updating without knowing the
      // board or the partition sizes is exactly how a device gets bricked, so
      // this path stays disabled rather than guessing.
      box.textContent = i18n.t("settings.firmware.info_unavailable");
      if (button) button.disabled = true;
      return null;
    });
}

function showOtaWarning(message) {
  const el = document.getElementById("otaWarning");
  if (!el) return;
  el.textContent = message;
  el.style.display = message ? "block" : "none";
}

// Refuses an image that cannot fit the partition it is destined for. Without
// this the write fails part way through, which for the firmware slot means a
// device that will not boot.
function checkOtaSizes(firmwareFile, filesystemFile) {
  const problems = [];
  if (!otaDeviceInfo) return problems;
  const appSize = otaDeviceInfo.app
    ? otaDeviceInfo.app.updateSize || otaDeviceInfo.app.size
    : null;
  const fsSize = otaDeviceInfo.filesystem ? otaDeviceInfo.filesystem.size : null;

  if (firmwareFile && appSize && firmwareFile.size > appSize) {
    problems.push(
      i18n.t("settings.firmware.err_too_big_app", {
        size: formatBytes(firmwareFile.size),
        max: formatBytes(appSize),
      })
    );
  }
  if (filesystemFile && fsSize && filesystemFile.size > fsSize) {
    problems.push(
      i18n.t("settings.firmware.err_too_big_fs", {
        size: formatBytes(filesystemFile.size),
        max: formatBytes(fsSize),
      })
    );
  }
  return problems;
}

// One upload. XMLHttpRequest rather than fetch because fetch still cannot
// report upload progress, and a multi-megabyte write with no feedback looks
// indistinguishable from a hang.
function otaUpload(file, mode, label) {
  return fetch(`/ota/start?mode=${mode}`)
    .then((r) => {
      if (!r.ok) return r.text().then((t) => { throw new Error(i18n.t("settings.firmware.err_start_failed", { msg: t || r.status })); });
      return new Promise((resolve, reject) => {
        const form = new FormData();
        form.append("file", file, file.name);
        const xhr = new XMLHttpRequest();
        xhr.open("POST", "/ota/upload");
        xhr.upload.onprogress = (e) => {
          if (!e.lengthComputable) return;
          const pct = (e.loaded / e.total) * 100;
          otaProgress(pct, i18n.t("settings.firmware.progress", {
            label: label,
            pct: Math.round(pct),
            loaded: formatBytes(e.loaded),
            total: formatBytes(e.total),
          }));
        };
        xhr.onload = () => {
          if (xhr.status === 200) resolve();
          else reject(new Error(xhr.responseText || `HTTP ${xhr.status}`));
        };
        xhr.onerror = () => reject(new Error(i18n.t("settings.firmware.err_connection_lost")));
        xhr.ontimeout = () => reject(new Error(i18n.t("settings.firmware.err_upload_timeout")));
        xhr.timeout = 180000;
        xhr.send(form);
      });
    });
}

// Polls until the gate answers again, so the user is told when it is back
// rather than being left to guess.
function waitForReboot(timeoutMs) {
  const deadline = Date.now() + (timeoutMs || 45000);
  const attempt = () =>
    fetch("/version", { cache: "no-store" })
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error(i18n.t("settings.firmware.err_not_ready")))))
      .catch(() => {
        if (Date.now() > deadline) throw new Error(i18n.t("settings.firmware.err_gate_not_back"));
        return new Promise((r) => setTimeout(r, 1500)).then(attempt);
      });
  return new Promise((r) => setTimeout(r, 4000)).then(attempt);
}

// Resolves whichever source is selected down to the same pair of Files.
function collectOtaFiles() {
  if (otaSource === "file") {
    const firmwareInput = document.getElementById("otaFirmwareFile");
    const filesystemInput = document.getElementById("otaFilesystemFile");
    const firmware = firmwareInput && firmwareInput.files[0];
    const filesystem = filesystemInput && filesystemInput.files[0];
    if (!firmware && !filesystem) return Promise.reject(new Error(i18n.t("settings.firmware.err_no_file")));
    return Promise.resolve({ firmware, filesystem });
  }

  const select = document.getElementById("otaVersionSelect");
  const release = otaReleases.find((r) => r.tag === (select && select.value));
  if (!release) return Promise.reject(new Error(i18n.t("settings.firmware.err_no_version")));
  const urls = otaBuildUrls(release);
  if (!urls) return Promise.reject(new Error(i18n.t("settings.firmware.err_no_build")));

  otaLog(i18n.t("settings.firmware.log_downloading", { version: release.tag }));
  // Both parts are fetched before anything is written. Downloading the firmware
  // only to fail fetching the filesystem, after the filesystem had already been
  // flashed, would leave the device mismatched.
  // A filesystem image is always exactly the size of the partition it is built
  // for, so the device's own reported size is a precise expectation.
  const expectedFsSize = otaDeviceInfo && otaDeviceInfo.filesystem ? otaDeviceInfo.filesystem.size : 0;
  if (urls.filesystemSize && expectedFsSize && urls.filesystemSize !== expectedFsSize) {
    return Promise.reject(new Error(i18n.t("settings.firmware.err_wrong_size", {
      label: i18n.t("settings.firmware.label_fs"),
      got: formatBytes(urls.filesystemSize),
      want: formatBytes(expectedFsSize),
    })));
  }
  return otaFetchPart(urls.filesystem, "littlefs.bin", i18n.t("settings.firmware.label_fs"), urls.filesystemSize || expectedFsSize)
    .then((filesystem) =>
      otaFetchPart(urls.firmware, "firmware.bin", i18n.t("settings.firmware.label_fw"), urls.firmwareSize).then((firmware) => ({
        firmware,
        filesystem,
        releaseTag: release.tag,
      }))
    );
}

let ntfyStatusTimer = null;

async function loadNtfySettings(refreshTopic = true, remainingChecks = 6) {
  clearTimeout(ntfyStatusTimer);
  const section = document.getElementById("ntfySection");
  if (!section) return;
  const status = document.getElementById("ntfyStatus");
  try {
    const response = await fetch("/api/ntfy", { cache: "no-store" });
    if (response.status === 404) {
      section.hidden = true;
      return;
    }
    if (!response.ok) return;
    const info = await response.json();
    section.hidden = false;
    if (refreshTopic) document.getElementById("ntfyTopic").value = info.topic;
    const key = info.state === "failed" && info.httpStatus ? "failed_http" : info.state;
    status.textContent = i18n.t("settings.ntfy." + key, { status: info.httpStatus });
    if (remainingChecks && (info.state === "waiting" || info.state === "sending")) {
      ntfyStatusTimer = setTimeout(() => loadNtfySettings(false, remainingChecks - 1), 2500);
    }
  } catch (error) {
    if (!section.hidden) status.textContent = i18n.t("settings.ntfy.failed");
  }
}

async function saveNtfyTopic() {
  const input = document.getElementById("ntfyTopic");
  const button = document.getElementById("ntfySave");
  const status = document.getElementById("ntfyStatus");
  const topic = input.value.trim();
  if (!/^[A-Za-z0-9_-]{0,64}$/.test(topic)) {
    status.textContent = i18n.t("settings.ntfy.invalid");
    return;
  }
  clearTimeout(ntfyStatusTimer);
  button.disabled = true;
  try {
    const response = await fetch("/api/ntfy", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ topic }),
    });
    if (!response.ok) throw new Error("HTTP " + response.status);
    input.value = topic;
    await loadNtfySettings(false);
  } catch (error) {
    status.textContent = i18n.t("settings.ntfy.save_failed");
  } finally {
    button.disabled = false;
  }
}

let sdSetupPoll = null;
let sdSetupPosting = false;
let sdSetupActive = false;
const SD_SETUP_ARCHIVE = "https://api.fpvgate.xyz/v1/sd-card/v1.8.3/SD_Card.zip";
const SD_SETUP_ARCHIVE_BYTES = 28259018;

async function loadSdSetupStatus() {
  clearTimeout(sdSetupPoll);
  const section = document.getElementById("sdSetupSection");
  if (!section || sdSetupPosting) return;
  const button = document.getElementById("sdSetupButton");
  const status = document.getElementById("sdSetupStatus");
  const progress = document.getElementById("sdSetupProgress");
  try {
    const response = await fetch("/api/storage/sd-setup", { cache: "no-store" });
    if (!response.ok) throw new Error("HTTP " + response.status);
    const info = await response.json();
    if (sdSetupPosting) return;
    section.hidden = !info.supported;
    sdSetupActive = info.state === "uploading" || info.state === "installing";
    button.disabled = !info.mounted || sdSetupActive;
    progress.hidden = !sdSetupActive;
    progress.value = info.progress;
    if (!info.mounted) status.textContent = i18n.t("settings.sd_setup.mount");
    else if (sdSetupActive || info.state === "complete" || info.state === "failed") {
      status.textContent = i18n.t("settings.sd_setup." + info.state, { percent: info.progress, error: info.error || "" });
    } else status.textContent = "";
  } catch (error) {
    if (!section.hidden && !sdSetupPosting) {
      status.textContent = i18n.t("settings.sd_setup.disconnected");
      button.disabled = true;
      sdSetupPoll = setTimeout(loadSdSetupStatus, 2500);
    }
    return;
  }
  if (sdSetupActive) sdSetupPoll = setTimeout(loadSdSetupStatus, 1500);
}

function uploadSdArchive(archive, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/storage/sd-setup");
    xhr.setRequestHeader("Content-Type", "application/octet-stream");
    xhr.responseType = "json";
    xhr.timeout = 600000;
    xhr.upload.onprogress = event => {
      if (event.lengthComputable) onProgress(Math.round(event.loaded / event.total * 50));
    };
    xhr.onload = () => {
      if (xhr.status === 202) resolve();
      else reject(new Error(xhr.response?.error || "HTTP " + xhr.status));
    };
    xhr.onerror = xhr.ontimeout = () => reject(new Error(i18n.t("settings.sd_setup.disconnected")));
    xhr.send(archive);
  });
}

async function startSdSetup() {
  if (sdSetupPosting || sdSetupActive) return;
  const button = document.getElementById("sdSetupButton");
  const status = document.getElementById("sdSetupStatus");
  const progress = document.getElementById("sdSetupProgress");
  const updatingGate = document.getElementById("otaStartBtn")?.disabled &&
    document.getElementById("otaRunning")?.style.display !== "none";
  const updatingReceiver = document.getElementById("c5FwStartBtn")?.disabled &&
    document.getElementById("c5FwRunning")?.style.display !== "none";
  if (updatingGate || updatingReceiver) {
    status.textContent = i18n.t("settings.sd_setup.firmware_busy");
    return;
  }
  sdSetupPosting = true;
  button.disabled = true;
  status.textContent = i18n.t("settings.sd_setup.downloading");
  progress.hidden = false;
  progress.removeAttribute("value");
  try {
    const response = await fetch(SD_SETUP_ARCHIVE);
    if (!response.ok) throw new Error(i18n.t("settings.sd_setup.download_failed", { status: response.status }));
    const archive = await response.blob();
    if (archive.size !== SD_SETUP_ARCHIVE_BYTES) throw new Error(i18n.t("settings.sd_setup.bad_archive"));
    status.textContent = i18n.t("settings.sd_setup.uploading", { percent: 0 });
    progress.value = 0;
    await uploadSdArchive(archive, percent => {
      progress.value = percent;
      status.textContent = i18n.t("settings.sd_setup.uploading", { percent });
    });
    sdSetupActive = true;
  } catch (error) {
    status.textContent = i18n.t("settings.sd_setup.failed", { error: error.message });
    button.disabled = false;
    progress.hidden = true;
    return;
  } finally {
    sdSetupPosting = false;
  }
  loadSdSetupStatus();
}

function startOtaUpdate() {
  if (sdSetupPosting || sdSetupActive) {
    showOtaWarning(i18n.t("settings.sd_setup.busy"));
    return;
  }
  const button = document.getElementById("otaStartBtn");
  button.disabled = true;
  otaProgress(0, "");
  showOtaWarning("");

  collectOtaFiles()
    .then(({ firmware, filesystem, releaseTag }) => runOtaUpdate(firmware, filesystem, button, releaseTag))
    .catch((err) => {
      // Say so in the log and on the progress line as well as the warning box.
      // A failure that only updates the warning leaves the progress bar sitting
      // at whatever it last showed, which reads as a hang rather than an error.
      console.error("OTA preparation failed:", err);
      otaLog(i18n.t("settings.firmware.log_failed", { error: err.message }), true);
      otaProgress(0, i18n.t("settings.firmware.label_failed"));
      showOtaWarning(err.message);
      button.disabled = false;
    });
}

function runOtaUpdate(firmwareFile, filesystemFile, button, releaseTag) {
  const problems = checkOtaSizes(firmwareFile, filesystemFile);
  if (problems.length) {
    showOtaWarning(problems.join(" "));
    button.disabled = false;
    return;
  }
  showOtaWarning("");

  const installed = otaDeviceInfo?.version || "?";
  const plan = i18n.t("settings.firmware.update_plan", {
    board: otaDeviceInfo?.board || "?",
    installed,
    selected: releaseTag || [firmwareFile?.name, filesystemFile?.name].filter(Boolean).join(", "),
  });
  const downgrade = releaseTag && !otaVersionAtLeast(releaseTag, installed);
  const confirmation = [plan, downgrade && i18n.t("settings.firmware.downgrade"), i18n.t("settings.firmware.confirm")];
  if (!confirm(confirmation.filter(Boolean).join("\n\n"))) {
    button.disabled = false;
    return;
  }

  otaLog(i18n.t("settings.firmware.log_start"));

  // Firmware first, then the filesystem. This used to be the other way round,
  // on the reasoning that new firmware against an old web UI was the worse
  // half-finished state. Shipping the assets gzipped inverted that.
  //
  // The filesystem takes effect the moment it is written, with no reboot, so a
  // gzipped image landing on pre-gzip firmware breaks the UI immediately: that
  // firmware checks LittleFS.exists("/index.html"), cannot see index.html.gz,
  // and serves "Web UI not found". If the firmware upload then failed, the user
  // would be left with a dead UI and no way to retry from the browser.
  //
  // The reverse is safe. New firmware resolves either name through
  // webAssetExists(), so it serves old uncompressed assets perfectly well. A
  // failed filesystem upload now leaves a working UI on older assets rather
  // than a bricked one.
  let chain = Promise.resolve();
  if (firmwareFile) {
    chain = chain.then(() => {
      otaLog(`${i18n.t("settings.firmware.log_fw")} (${formatBytes(firmwareFile.size)})`);
      return otaUpload(firmwareFile, "firmware", i18n.t("settings.firmware.label_fw"));
    });
  }
  if (filesystemFile) {
    chain = chain.then(() => {
      otaLog(`${i18n.t("settings.firmware.log_fs")} (${formatBytes(filesystemFile.size)})`);
      return otaUpload(filesystemFile, "fs", i18n.t("settings.firmware.label_fs"));
    });
  }

  chain
    .then(() => {
      otaLog(i18n.t("settings.firmware.log_rebooting"));
      otaProgress(100, i18n.t("settings.firmware.label_rebooting"));
      return fetch("/api/system/reboot", { method: "POST" }).catch(() => {
        // The device may drop the connection as it goes down; that is not a
        // failure of the update itself.
      });
    })
    .then(() => waitForReboot())
    .then((version) =>
      // Firmware since v1.9.1 checks the UI files against a build manifest at
      // boot. A failed check means the filesystem upload did not land intact.
      fetch("/api/system/info", { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null)
        .then((info) => {
          if (info?.filesystem?.assets === "failed") {
            throw new Error(i18n.t("settings.firmware.err_assets_failed", { file: info.filesystem.assetError || "?" }));
          }
          return version;
        })
    )
    .then((version) => {
      otaLog(i18n.t("settings.firmware.log_done", { version: (version || "").trim() }));
      // Updating from a build that served assets with max-age cannot be fixed
      // from here: that browser will not re-request script.js for the rest of
      // its cache lifetime, whatever this page does. Say so rather than let a
      // stale page look like a failed update.
      otaLog(i18n.t("settings.firmware.log_hard_refresh"));
      otaProgress(100, i18n.t("settings.firmware.label_done"));
      // A plain reload, deliberately. Adding a cache-busting query string here
      // would force a fresh index.html while script.js stayed cached, which is
      // worse than both being stale: new markup calling functions the old
      // script does not define. Assets are served with no-cache so the browser
      // revalidates them anyway.
      setTimeout(() => window.location.reload(), 2500);
    })
    .catch((err) => {
      console.error("OTA update failed:", err);
      otaLog(i18n.t("settings.firmware.log_failed", { error: err.message }), true);
      otaProgress(0, i18n.t("settings.firmware.label_failed"));
      showOtaWarning(i18n.t("settings.firmware.err_recovery"));
      button.disabled = false;
    });
}

function clearAllRaces() {
  if (!confirm(i18n.t("messages.confirm_clear_history"))) return;

  fetch("/races/clear", {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
    },
  })
    .then(gateResult)
    .then(() => closeRaceDetails())
    .catch((error) => {
      console.error("Error clearing races:", error);
      alert(i18n.t("messages.history_change_failed", { msg: error.message }));
    })
    .finally(() => loadRaceHistory());
}

// OSD Overlay Functions
function openHorizontalOSD() {
  const osdUrl = window.location.origin + "/osd.html";
  window.open(osdUrl, "_blank");
}

function openVerticalOSD() {
  const osdUrl = window.location.origin + "/vert-osd.html";
  window.open(osdUrl, "_blank");
}

function copyHorizontalOSDUrl() {
  const osdUrl = window.location.origin + "/osd.html";
  copyOSDUrl(osdUrl, event.target);
}

function copyVerticalOSDUrl() {
  const osdUrl = window.location.origin + "/vert-osd.html";
  copyOSDUrl(osdUrl, event.target);
}

function openHandcamOverlay() {
  const osdUrl = window.location.origin + "/handcamOverlay";
  window.open(osdUrl, "_blank");
}

function copyHandcamOverlayUrl() {
  const osdUrl = window.location.origin + "/handcamOverlay";
  copyOSDUrl(osdUrl, event.target);
}

function copyOSDUrl(url, button) {
  navigator.clipboard
    .writeText(url)
    .then(() => {
      const originalText = button.textContent;
      button.textContent = i18n.t("messages.url_copied");
      button.style.backgroundColor = "#27ae60";

      setTimeout(() => {
        button.textContent = originalText;
        button.style.backgroundColor = "";
      }, 2000);
    })
    .catch((err) => {
      console.error("Failed to copy URL:", err);
      alert(i18n.t("messages.osd_opened_copy_fail", { url: url }));
    });
}

// Legacy function for backwards compatibility
function openOSD() {
  openHorizontalOSD();
  copyHorizontalOSDUrl();
}

function normalizeRgbColorInt(value) {
  if (typeof value === "number" && Number.isFinite(value)) {
    return (value >>> 0) & 0xFFFFFF;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) {
      return parseInt(trimmed.slice(1), 16);
    }
    if (/^\d+$/.test(trimmed)) {
      return (parseInt(trimmed, 10) >>> 0) & 0xFFFFFF;
    }
  }
  return undefined;
}

function buildConfigImportPayload(config) {
  const payload = {};
  const copyKeys = [
    // Radio, timing & race rules
    "freq", "bandIndex", "channelIndex", "minLap", "alarm",
    "anType", "anRate", "enterRssi", "exitRssi",
    "maxLaps", "maxHeatTime30s", "finishGraceS", "raceCountdownMode",
    "autoThresholdEnabled", "autoThresholdOffset",
    // Receiver & filters (RX5808 / Novacore / C5)
    "receiverRadio", "c5Pilots", "c5Gain",
    "novaFilterKalman", "novaFilterMedian", "novaFilterMA",
    "novaFilterEMA", "novaFilterStepLimiter",
    "novaKalmanQ", "novaEmaAlpha", "novaStepMax",
    // Modes
    "opMode", "eventMode", "practiceMode",
    // Pilot, theme & audio (EEPROM-backed)
    "name", "pilotCallsign", "pilotPhonetic",
    "theme", "selectedVoice", "lapFormat", "lapPrefix",
    "beepVolume", "speakerEnabled",
    // Network, identity & wired Ethernet
    "ssid", "pwd", "wifiPolicy", "wifiRegion", "gateName",
    "ethStaticEnabled", "ethIp", "ethSubnet", "ethGateway", "ethDns", "ethDhcpTimeoutSec",
    // Battery monitor
    "batteryType", "batteryCells", "lowBatteryAlarmPerCell",
    "batteryAlarmEnabled", "batteryVoltageDivider",
    // Multi-timer race sync
    "timerNumber", "raceSyncMode", "syncedTimers", "masterHostname",
    // RGB LEDs
    "ledMode", "ledBrightness", "ledPreset", "ledSpeed", "ledCount", "ledManualOverride",
    // Tracks
    "tracksEnabled", "selectedTrackId",
    // Gate LED controllers / webhooks
    "webhooksEnabled", "webhookCount", "webhookIPs", "gateLEDsEnabled",
    "webhookRaceStart", "webhookRaceStop", "webhookLap",
    "webhookEvents", "webhookNames",
  ];
  for (const key of copyKeys) {
    if (config[key] !== undefined) {
      payload[key] = config[key];
    }
  }
  // Color fields are uint32_t in Config::fromJson(); accept both numbers and legacy "#RRGGBB" strings
  for (const colorKey of ["pilotColor", "ledColor", "ledFadeColor", "ledStrobeColor"]) {
    if (config[colorKey] !== undefined) {
      const rgb = normalizeRgbColorInt(config[colorKey]);
      if (rgb !== undefined) payload[colorKey] = rgb;
    }
  }
  return payload;
}

// Config Download/Import Functions
function downloadConfig() {
  fetch("/config")
    .then((response) => response.json())
    .then((config) => {
      let customThemeColors = null;
      try {
        const parsed = JSON.parse(localStorage.getItem("themeCustomColors") || "null");
        if (parsed && typeof parsed === "object" && Object.keys(parsed).length) {
          customThemeColors = parsed;
        }
      } catch (_) {}

      // Preserve the full /config payload verbatim and add browser-local extras
      const fullConfig = {
        ...config,
        theme: config.theme || localStorage.getItem("theme") || "oceanic",
        ...(customThemeColors ? { customThemeColors } : {}),
        audioEnabled: audioEnabled,
        lapFormat: config.lapFormat || document.getElementById("lapFormatSelect")?.value || lapFormat || "laptime",
        lapPrefix: config.lapPrefix !== undefined ? config.lapPrefix : parseInt(document.getElementById("lapPrefixSelect")?.value ?? lapPrefix ?? 1, 10),
        selectedVoice: normalizeVoiceSelectionValue(config.selectedVoice || document.getElementById("voiceSelect")?.value || selectedVoice || "default"),
        ttsEngine: localStorage.getItem("ttsEngine") || "webspeech",
        ledSolidColor: document.getElementById("ledSolidColor")?.value || "#FF00FF",
        batteryMonitoring: document.getElementById("batteryMonitorToggle")?.checked !== false,
        timestamp: new Date().toISOString(),
      };

      const dataStr = JSON.stringify(fullConfig, null, 2);
      const dataBlob = new Blob([dataStr], { type: "application/json" });
      const url = URL.createObjectURL(dataBlob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `fpvgate-config-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
    })
    .catch((error) => {
      console.error("Error downloading config:", error);
      alert(i18n.t("messages.config_download_error"));
    });
}

function importConfig(input) {
  const file = input.files[0];
  if (!file) return;

  const reader = new FileReader();
  reader.onload = function (e) {
    try {
      const config = JSON.parse(e.target.result);
      if (!config || typeof config !== "object" || Array.isArray(config)) {
        throw new Error("Config root must be a JSON object");
      }

      const backendPayload = buildConfigImportPayload(config);

      // Apply backend config
      fetch("/config", {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
        },
        body: JSON.stringify(backendPayload),
      })
        .then((response) => {
          return gateResult(response);
        })
        .then((data) => {
          console.log("Config imported:", data);

          // Sync browser-local caches with imported settings
          if (config.theme) {
            localStorage.setItem("theme", config.theme);
          }
          if (config.customThemeColors && typeof config.customThemeColors === "object") {
            localStorage.setItem("themeCustomColors", JSON.stringify(config.customThemeColors));
          } else if (config.customBgColor || config.customPrimaryColor || config.customTextColor || config.customMenuColor || config.customSecondaryColor) {
            const bg = config.customBgColor || "#263238";
            const primary = config.customPrimaryColor || "#009688";
            const text = config.customTextColor || "#B0BEC5";
            const menu = config.customMenuColor || "#37474F";
            const secondary = config.customSecondaryColor || "#607D8B";
            localStorage.setItem("themeCustomColors", JSON.stringify({
              "--custom-background": bg,
              "--custom-primary": primary,
              "--custom-primary-dark": adjustBrightness(primary, -20),
              "--custom-text": text,
              "--custom-menu": menu,
              "--custom-secondary": secondary,
              "--custom-border": menu,
            }));
          }
          if (config.beepVolume !== undefined && Number.isFinite(Number(config.beepVolume))) {
            localStorage.setItem("beepVolume", String(Math.max(0, Math.min(100, parseInt(config.beepVolume, 10)))));
          }
          if (config.lapFormat) {
            localStorage.setItem("lapFormat", config.lapFormat);
          }
          if (config.lapPrefix !== undefined) {
            localStorage.setItem("lapPrefix", String(config.lapPrefix));
          }
          if (config.selectedVoice) {
            localStorage.setItem("selectedVoice", normalizeVoiceSelectionValue(config.selectedVoice));
          }
          if (config.ttsEngine) {
            localStorage.setItem("ttsEngine", config.ttsEngine);
          }
          if (config.pilotCallsign !== undefined) {
            localStorage.setItem("pilotCallsign", config.pilotCallsign);
          }
          if (config.pilotPhonetic !== undefined) {
            localStorage.setItem("pilotPhonetic", config.pilotPhonetic);
          }
          if (config.pilotColor !== undefined) {
            const rgb = normalizeRgbColorInt(config.pilotColor);
            if (rgb !== undefined) {
              localStorage.setItem("pilotColor", "#" + ("000000" + rgb.toString(16)).slice(-6).toUpperCase());
            }
          }
          // LED settings
          if (config.ledPreset !== undefined) {
            const ledPresetSelect = document.getElementById("ledPreset");
            if (ledPresetSelect) ledPresetSelect.value = config.ledPreset;
          }
          if (config.ledSolidColor) {
            const ledSolidColor = document.getElementById("ledSolidColor");
            if (ledSolidColor) ledSolidColor.value = config.ledSolidColor;
          }
          if (config.ledFadeColor !== undefined) {
            const ledFadeColor = document.getElementById("ledFadeColor");
            const rgb = normalizeRgbColorInt(config.ledFadeColor);
            if (ledFadeColor && rgb !== undefined) ledFadeColor.value = "#" + ("000000" + rgb.toString(16)).slice(-6).toUpperCase();
          }
          if (config.ledStrobeColor !== undefined) {
            const ledStrobeColor = document.getElementById("ledStrobeColor");
            const rgb = normalizeRgbColorInt(config.ledStrobeColor);
            if (ledStrobeColor && rgb !== undefined) ledStrobeColor.value = "#" + ("000000" + rgb.toString(16)).slice(-6).toUpperCase();
          }
          if (config.ledSpeed !== undefined) {
            const ledSpeed = document.getElementById("ledSpeed");
            if (ledSpeed) ledSpeed.value = config.ledSpeed;
          }
          if (config.ledCount !== undefined) {
            const ledCount = document.getElementById("ledCount");
            if (ledCount) ledCount.value = config.ledCount;
          }
          if (config.ledManualOverride !== undefined) {
            const ledManualOverride = document.getElementById("ledManualOverride");
            if (ledManualOverride) ledManualOverride.checked = !!config.ledManualOverride;
          }
          // Battery monitoring
          if (config.batteryMonitoring !== undefined) {
            const batteryToggle = document.getElementById("batteryMonitorToggle");
            if (batteryToggle) batteryToggle.checked = !!config.batteryMonitoring;
          }

          alert(i18n.t("messages.config_imported"));
          // Reload config to update UI
          setTimeout(() => location.reload(), 500);
        })
        .catch((error) => {
          console.error("Error importing config:", error);
          alert(i18n.t("messages.config_import_error"));
        });
    } catch (error) {
      console.error("Error parsing config JSON:", error);
      alert(i18n.t("messages.config_invalid"));
    }
  };
  reader.readAsText(file);
  input.value = ""; // Reset file input
}

// Calibration Wizard
let wizardState = {
  phase: "idle", // idle | ambient | recording | processing | results
  data: [],
  ambientEnd: 0,   // index where ambient phase ends
  peaks: [],       // auto-detected peak indices
  allPeaks: [],    // original unfiltered peaks (preserved for ignore recalc)
  ignoredRegions: [], // [{startIdx, endIdx}]
  calculatedEnter: 0,
  calculatedExit: 0,
  calculatedMinLap: 0,
  noiseCeiling: 0,
  avgPeak: 0,
};

function startCalibrationWizard() {
  wizardState = {
    phase: "idle", data: [], ambientEnd: 0, peaks: [], allPeaks: [],
    ignoredRegions: [],
    calculatedEnter: 0, calculatedExit: 0, calculatedMinLap: 0,
    noiseCeiling: 0, avgPeak: 0,
  };

  // Show modal with ambient countdown
  document.getElementById("calibrationWizardModal").style.display = "flex";
  document.getElementById("wizardAmbient").style.display = "block";
  document.getElementById("wizardRecording").style.display = "none";
  document.getElementById("wizardResults").style.display = "none";

  // Start device recording
  const run = wizardState;
  fetch("/calibration/start", { method: "POST" })
    .then(async (r) => {
      if (r.ok) return;
      const reply = await r.json().catch(() => ({}));
      throw new Error(reply.error || `HTTP ${r.status}`);
    })
    .then(() => {
      if (wizardState !== run) return;
      wizardState.phase = "ambient";
      runAmbientCountdown(5, run);
    })
    .catch((error) => {
      console.error("Error starting calibration wizard:", error);
      if (wizardState !== run) return;
      alert(i18n.t("messages.calib_wizard_error") + "\n" + error.message);
      closeCalibrationWizard();
    });
}

async function fetchCalibrationCount() {
  const response = await fetch("/calibration/data?count=1", { cache: "no-store" });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

// run: the wizardState this countdown belongs to. Closing or restarting the
// wizard replaces it, which ends the old countdown and polling.
async function runAmbientCountdown(seconds, run) {
  if (wizardState !== run || run.phase !== "ambient") return;
  const el = document.getElementById("ambientCountdown");
  if (!el) return;
  if (seconds > 0) {
    el.textContent = seconds;
    setTimeout(() => runAmbientCountdown(seconds - 1, run), 1000);
    return;
  }
  // Ambient phase done - mark the boundary, switch to flight recording
  let ambientEnd = 250;   // ~5s at 50Hz fallback
  try {
    ambientEnd = (await fetchCalibrationCount()).count;
  } catch (err) {
    console.warn("[Wizard] Could not read the sample count:", err);
  }
  if (wizardState !== run || run.phase !== "ambient") return;
  run.ambientEnd = ambientEnd;
  run.phase = "recording";
  console.log("[Wizard] Ambient phase captured", ambientEnd, "samples");
  document.getElementById("wizardAmbient").style.display = "none";
  document.getElementById("wizardRecording").style.display = "block";
  wizardRecordingLoop(run);
}

async function wizardRecordingLoop(run) {
  if (wizardState !== run || run.phase !== "recording") return;
  let wait = 500;
  try {
    const { count, max } = await fetchCalibrationCount();
    if (wizardState !== run || run.phase !== "recording") return;
    document.getElementById("wizardSampleCount").textContent =
      i18n.t("calib.wizard_samples", { n: Math.max(0, count - run.ambientEnd) });
    if (max && count >= max) {   // full: anything flown now would be missing
      stopCalibrationWizard();
      return;
    }
  } catch (err) {
    // The gate keeps recording, so one lost poll is no reason to stop.
    console.warn("[Wizard] Could not read the sample count:", err);
    wait = 1500;
  }
  setTimeout(() => wizardRecordingLoop(run), wait);
}

function stopCalibrationWizard() {
  const run = wizardState;
  if (run.phase !== "recording") return;
  run.phase = "processing";
  fetch("/calibration/stop", { method: "POST" })
    .then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); })
    .then(() => fetch("/calibration/data"))
    .then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); })
    .then((data) => {
      if (wizardState !== run) return;   // cancelled meanwhile
      wizardState.data = data.data;
      if (wizardState.data.length < 50) {
        alert(i18n.t("messages.calib_not_enough_data"));
        closeCalibrationWizard();
        return;
      }
      autoDetectAndShow();
    })
    .catch((error) => {
      console.error("Error stopping calibration wizard:", error);
      if (wizardState !== run) return;
      // The recording is still on the gate, so let Stop Recording be tried again.
      alert(i18n.t("messages.calib_process_error"));
      run.phase = "recording";
      wizardRecordingLoop(run);
    });
}

// Enter and Exit sit 60% and 30% of the way from the background noise to the
// average pass. The gate accepts nothing below 50, so with a weak signal both
// used to end up at 50, where a pass is never seen or never ends.
function calibrationThresholds(noiseCeiling, avgPeak) {
  const LOWEST = 50, GAP = 5;
  const range = avgPeak - noiseCeiling;
  const exit = Math.max(LOWEST, Math.min(255 - GAP, Math.round(noiseCeiling + 0.3 * range)));
  const enter = Math.max(exit + GAP, Math.min(255, Math.round(noiseCeiling + 0.6 * range)));
  return { enter, exit, weak: enter >= avgPeak };
}

function setWizardThresholds(peaks) {
  const avgPeak = peaks.reduce((sum, p) => sum + p.rssi, 0) / peaks.length;
  const { enter, exit, weak } = calibrationThresholds(wizardState.noiseCeiling, avgPeak);
  wizardState.avgPeak = avgPeak;
  wizardState.calculatedEnter = enter;
  wizardState.calculatedExit = exit;
  wizardState.weakSignal = weak;

  // Min lap: 70% of the shortest gap between passes, 1-5 s. The test passes
  // may have been far apart, and a long minimum would hide real laps. That is
  // worse than what it prevents, a second reading of one pass.
  const times = peaks.map((p) => p.timeMs).sort((a, b) => a - b);
  const gaps = times.slice(1).map((t, i) => t - times[i]);
  wizardState.calculatedMinLap = Math.max(1000, Math.min(5000, Math.round(Math.min(...gaps) * 0.7)));
}

// Auto-detect peaks and calculate thresholds
function autoDetectAndShow() {
  var allData = wizardState.data;
  var ambientEnd = Math.min(wizardState.ambientEnd, allData.length);

  // Compute noise ceiling from ambient phase
  var ambientValues = allData.slice(0, ambientEnd).map((d) => d.rssi);
  if (ambientValues.length < 10) ambientValues = allData.slice(0, 50).map((d) => d.rssi);
  ambientValues.sort((a, b) => a - b);
  var noiseCeiling = ambientValues[Math.floor(ambientValues.length * 0.95)];
  wizardState.noiseCeiling = noiseCeiling;

  // Detect peaks in flight phase: local maxima above noiseCeiling+margin with 2s min separation
  var flightData = allData.slice(ambientEnd);
  var peakThreshold = noiseCeiling + 5;
  var minSepMs = 2000;
  var peaks = []; // [{index (global), rssi, timeMs}]

  // Smooth flight data for peak detection (window=15)
  var smoothed = [];
  for (var i = 0; i < flightData.length; i++) {
    var sum = 0, cnt = 0;
    for (var j = Math.max(0, i - 7); j <= Math.min(flightData.length - 1, i + 7); j++) {
      sum += flightData[j].rssi; cnt++;
    }
    smoothed.push(sum / cnt);
  }

  // Find local maxima
  for (var i = 1; i < smoothed.length - 1; i++) {
    if (smoothed[i] > peakThreshold && smoothed[i] >= smoothed[i - 1] && smoothed[i] >= smoothed[i + 1]) {
      var globalIdx = ambientEnd + i;
      var tMs = allData[globalIdx].time;
      // Enforce min separation
      if (peaks.length === 0 || (tMs - peaks[peaks.length - 1].timeMs) >= minSepMs) {
        // Check if this is higher than a recent peak within separation window (keep highest)
        if (peaks.length > 0 && (tMs - peaks[peaks.length - 1].timeMs) < minSepMs) continue;
        peaks.push({ index: globalIdx, rssi: flightData[i].rssi, timeMs: tMs });
      } else if (flightData[i].rssi > peaks[peaks.length - 1].rssi) {
        // Replace last peak if this one is higher and within separation
        peaks[peaks.length - 1] = { index: globalIdx, rssi: flightData[i].rssi, timeMs: tMs };
      }
    }
  }

  wizardState.peaks = peaks;
  wizardState.allPeaks = peaks.slice(); // preserve original set
  wizardState.ignoredRegions = [];
  console.log("[Wizard] Detected", peaks.length, "peaks, noiseCeiling=", noiseCeiling);

  if (peaks.length < 3) {
    // Fall back to manual peak-marking
    alert(i18n.t("messages.calib_auto_few_peaks", { n: peaks.length }));
    showManualPeakMarking();
    return;
  }

  setWizardThresholds(peaks);

  showResults();
}

function showManualPeakMarking() {
  // Fallback: show chart with manual click-to-mark peaks
  document.getElementById("wizardRecording").style.display = "none";
  document.getElementById("wizardManualMarking").style.display = "block";
  wizardState.phase = "manual";
  wizardState.peaks = [];
  drawWizardChart();
}

function showResults() {
  document.getElementById("wizardRecording").style.display = "none";
  document.getElementById("wizardAmbient").style.display = "none";
  document.getElementById("wizardManualMarking").style.display = "none";
  document.getElementById("wizardResults").style.display = "block";
  wizardState.phase = "results";
  setupWizardResultInputHandlers();

  updateResultsDisplay();
  drawResultsChart();
  setupIgnoreRegionHandlers();
}

function clampWizardResultValue(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function applyWizardResultInputEdits() {
  var enterInput = document.getElementById("calculatedEnterRssi");
  var exitInput = document.getElementById("calculatedExitRssi");
  var minLapInput = document.getElementById("calculatedMinLap");

  if (enterInput) {
    var enterVal = parseInt(enterInput.value, 10);
    if (!isNaN(enterVal)) {
      wizardState.calculatedEnter = clampWizardResultValue(Math.round(enterVal), 50, 255);
    }
  }

  if (exitInput) {
    var exitVal = parseInt(exitInput.value, 10);
    if (!isNaN(exitVal)) {
      wizardState.calculatedExit = clampWizardResultValue(Math.round(exitVal), 50, 255);
    }
  }

  if (minLapInput) {
    var minLapSeconds = parseFloat(minLapInput.value);
    if (!isNaN(minLapSeconds)) {
      wizardState.calculatedMinLap = clampWizardResultValue(Math.round(minLapSeconds * 1000), 1000, 20000);
    }
  }
}

function setupWizardResultInputHandlers() {
  var enterInput = document.getElementById("calculatedEnterRssi");
  var exitInput = document.getElementById("calculatedExitRssi");
  var minLapInput = document.getElementById("calculatedMinLap");

  function onInputChanged() {
    applyWizardResultInputEdits();
    drawResultsChart();
  }

  function onInputBlur() {
    applyWizardResultInputEdits();
    updateResultsDisplay();
    drawResultsChart();
  }

  if (enterInput && !enterInput.dataset.bound) {
    enterInput.addEventListener("input", onInputChanged);
    enterInput.addEventListener("blur", onInputBlur);
    enterInput.dataset.bound = "1";
  }

  if (exitInput && !exitInput.dataset.bound) {
    exitInput.addEventListener("input", onInputChanged);
    exitInput.addEventListener("blur", onInputBlur);
    exitInput.dataset.bound = "1";
  }

  if (minLapInput && !minLapInput.dataset.bound) {
    minLapInput.addEventListener("input", onInputChanged);
    minLapInput.addEventListener("blur", onInputBlur);
    minLapInput.dataset.bound = "1";
  }
}

function updateResultsDisplay() {
  var activePeaks = getActivePeaks();
  var tooFew = activePeaks.length < 3;
  var enterInput = document.getElementById("calculatedEnterRssi");
  var exitInput = document.getElementById("calculatedExitRssi");
  var minLapInput = document.getElementById("calculatedMinLap");

  if (enterInput) {
    enterInput.value = tooFew ? "" : wizardState.calculatedEnter;
    enterInput.disabled = tooFew;
  }
  if (exitInput) {
    exitInput.value = tooFew ? "" : wizardState.calculatedExit;
    exitInput.disabled = tooFew;
  }
  if (minLapInput) {
    minLapInput.value = tooFew ? "" : (wizardState.calculatedMinLap / 1000).toFixed(1);
    minLapInput.disabled = tooFew;
  }
  document.getElementById("calculatedPeakCount").textContent = activePeaks.length;
  document.getElementById("calculatedNoiseCeiling").textContent = wizardState.noiseCeiling;
  document.getElementById("calculatedAvgPeak").textContent = tooFew ? "--" : Math.round(wizardState.avgPeak);

  // Warning and apply button state
  var warning = document.getElementById("wizardIgnoreWarning");
  var applyBtn = document.getElementById("wizardApplyBtn");
  if (warning) warning.style.display = tooFew ? "block" : "none";
  var weak = document.getElementById("wizardWeakWarning");
  if (weak) weak.style.display = !tooFew && wizardState.weakSignal ? "block" : "none";
  if (applyBtn) applyBtn.disabled = tooFew;

  // Clear button visibility
  var clearBtn = document.getElementById("clearIgnoredBtn");
  if (clearBtn) clearBtn.style.display = wizardState.ignoredRegions.length > 0 ? "inline-block" : "none";
}

function getActivePeaks() {
  return wizardState.allPeaks.filter(function(p) {
    return !wizardState.ignoredRegions.some(function(r) {
      return p.index >= r.startIdx && p.index <= r.endIdx;
    });
  });
}

function recalculateWithIgnoredRegions() {
  var activePeaks = getActivePeaks();
  wizardState.peaks = activePeaks;

  if (activePeaks.length >= 3) {
    setWizardThresholds(activePeaks);
  }

  updateResultsDisplay();
  drawResultsChart();
}

function clearIgnoredRegions() {
  wizardState.ignoredRegions = [];
  recalculateWithIgnoredRegions();
}

function rerecordCalibration() {
  // Reset and restart the full wizard
  closeCalibrationWizard();
  startCalibrationWizard();
}

function setupIgnoreRegionHandlers() {
  var canvas = document.getElementById("wizardResultsChart");
  if (!canvas) return;
  var dragStart = null;

  canvas.onmousedown = function(e) {
    if (e.button !== 0) return; // left click only for drag
    var rect = canvas.getBoundingClientRect();
    dragStart = e.clientX - rect.left;
  };

  canvas.onmousemove = function(e) {
    if (dragStart === null) return;
    var rect = canvas.getBoundingClientRect();
    var dragEnd = e.clientX - rect.left;
    drawResultsChart(dragStart, dragEnd);
  };

  canvas.onmouseup = function(e) {
    if (dragStart === null) return;
    var rect = canvas.getBoundingClientRect();
    var dragEnd = e.clientX - rect.left;
    var pad = 40;
    var cw = canvas.width - 2 * pad;
    var len = wizardState.data.length;

    var startIdx = Math.round(((Math.min(dragStart, dragEnd) - pad) / cw) * (len - 1));
    var endIdx = Math.round(((Math.max(dragStart, dragEnd) - pad) / cw) * (len - 1));
    startIdx = Math.max(0, Math.min(len - 1, startIdx));
    endIdx = Math.max(0, Math.min(len - 1, endIdx));
    dragStart = null;

    // Only add if region spans at least a few samples
    if (endIdx - startIdx < 3) return;

    wizardState.ignoredRegions.push({ startIdx: startIdx, endIdx: endIdx });
    recalculateWithIgnoredRegions();
  };

  canvas.onmouseleave = function() {
    if (dragStart !== null) {
      dragStart = null;
      drawResultsChart();
    }
  };

  canvas.oncontextmenu = function(e) {
    e.preventDefault();
    if (wizardState.ignoredRegions.length === 0) return;
    var rect = canvas.getBoundingClientRect();
    var clickX = e.clientX - rect.left;
    var pad = 40;
    var cw = canvas.width - 2 * pad;
    var len = wizardState.data.length;
    var clickIdx = Math.round(((clickX - pad) / cw) * (len - 1));

    // Find which region was right-clicked
    for (var i = wizardState.ignoredRegions.length - 1; i >= 0; i--) {
      var r = wizardState.ignoredRegions[i];
      if (clickIdx >= r.startIdx && clickIdx <= r.endIdx) {
        wizardState.ignoredRegions.splice(i, 1);
        recalculateWithIgnoredRegions();
        return;
      }
    }
  };
}

function drawResultsChart(previewStart, previewEnd) {
  var canvas = document.getElementById("wizardResultsChart");
  if (!canvas) return;
  var ctx = canvas.getContext("2d");
  canvas.width = canvas.offsetWidth;
  canvas.height = 300;

  var w = canvas.width, h = canvas.height, pad = 40;
  var cw = w - 2 * pad, ch = h - 2 * pad;
  var allData = wizardState.data;
  var rssiVals = allData.map(function(d) { return d.rssi; });
  var minR = Math.min.apply(null, rssiVals), maxR = Math.max.apply(null, rssiVals);
  var range = Math.max(maxR - minR, 1);

  // Visual smoothing
  var sm = [];
  for (var i = 0; i < rssiVals.length; i++) {
    var s = 0, c = 0;
    for (var j = Math.max(0, i - 7); j <= Math.min(rssiVals.length - 1, i + 7); j++) { s += rssiVals[j]; c++; }
    sm.push(s / c);
  }

  // Background
  ctx.fillStyle = getComputedStyle(document.body).getPropertyValue("--bg-primary").trim() || "#1a1a2e";
  ctx.fillRect(0, 0, w, h);

  // Draw ignored regions (behind everything)
  wizardState.ignoredRegions.forEach(function(r) {
    var x1 = pad + (r.startIdx / (allData.length - 1)) * cw;
    var x2 = pad + (r.endIdx / (allData.length - 1)) * cw;
    ctx.fillStyle = "rgba(231, 76, 60, 0.2)";
    ctx.fillRect(x1, pad, x2 - x1, ch);
    // Strikethrough line
    ctx.strokeStyle = "rgba(231, 76, 60, 0.5)"; ctx.lineWidth = 1; ctx.setLineDash([4, 3]);
    ctx.beginPath(); ctx.moveTo(x1, pad + ch / 2); ctx.lineTo(x2, pad + ch / 2); ctx.stroke();
    ctx.setLineDash([]);
  });

  // Draw drag preview
  if (previewStart !== undefined && previewEnd !== undefined) {
    var px1 = Math.min(previewStart, previewEnd);
    var px2 = Math.max(previewStart, previewEnd);
    ctx.fillStyle = "rgba(231, 76, 60, 0.15)";
    ctx.fillRect(px1, pad, px2 - px1, ch);
    ctx.strokeStyle = "rgba(231, 76, 60, 0.6)"; ctx.lineWidth = 1;
    ctx.strokeRect(px1, pad, px2 - px1, ch);
  }

  // Axes
  ctx.strokeStyle = getComputedStyle(document.body).getPropertyValue("--border-color").trim() || "#444";
  ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(pad, pad); ctx.lineTo(pad, h - pad); ctx.lineTo(w - pad, h - pad); ctx.stroke();

  // RSSI fill
  ctx.fillStyle = "rgba(0, 212, 255, 0.3)";
  ctx.beginPath();
  for (var i = 0; i < sm.length; i++) {
    var x = pad + (i / (sm.length - 1)) * cw;
    var y = h - pad - ((sm[i] - minR) / range) * ch;
    i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
  }
  ctx.lineTo(w - pad, h - pad); ctx.lineTo(pad, h - pad); ctx.closePath(); ctx.fill();

  // RSSI line
  ctx.strokeStyle = "#00d4ff"; ctx.lineWidth = 2; ctx.beginPath();
  for (var i = 0; i < sm.length; i++) {
    var x = pad + (i / (sm.length - 1)) * cw;
    var y = h - pad - ((sm[i] - minR) / range) * ch;
    i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
  }
  ctx.stroke();

  // Ambient boundary
  if (wizardState.ambientEnd > 0 && wizardState.ambientEnd < allData.length) {
    var ax = pad + (wizardState.ambientEnd / (allData.length - 1)) * cw;
    ctx.setLineDash([4, 4]); ctx.strokeStyle = "rgba(255,255,255,0.3)"; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(ax, pad); ctx.lineTo(ax, h - pad); ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = "rgba(255,255,255,0.5)"; ctx.font = "11px Arial"; ctx.textAlign = "center";
    ctx.fillText(i18n.t("calib.ambient_short"), ax / 2 + pad / 2, pad - 6);
  }

  // Threshold lines (only if enough active peaks)
  var activePeaks = getActivePeaks();
  if (activePeaks.length >= 3) {
    function drawHLine(val, color, label) {
      var y = h - pad - ((val - minR) / range) * ch;
      ctx.strokeStyle = color; ctx.lineWidth = 1.5; ctx.setLineDash([6, 3]);
      ctx.beginPath(); ctx.moveTo(pad, y); ctx.lineTo(w - pad, y); ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = color; ctx.font = "11px Arial"; ctx.textAlign = "right";
      ctx.fillText(label + " (" + val + ")", w - pad - 4, y - 4);
    }
    drawHLine(wizardState.calculatedEnter, "#ff5555", i18n.t("calib.enter_short"));
    drawHLine(wizardState.calculatedExit, "#ff9944", i18n.t("calib.exit_short"));
  }
  // Always draw noise ceiling
  var noiseY = h - pad - ((wizardState.noiseCeiling - minR) / range) * ch;
  ctx.strokeStyle = "rgba(255,255,255,0.4)"; ctx.lineWidth = 1.5; ctx.setLineDash([6, 3]);
  ctx.beginPath(); ctx.moveTo(pad, noiseY); ctx.lineTo(w - pad, noiseY); ctx.stroke();
  ctx.setLineDash([]);
  ctx.fillStyle = "rgba(255,255,255,0.4)"; ctx.font = "11px Arial"; ctx.textAlign = "right";
  ctx.fillText(i18n.t("calib.noise_short", { v: wizardState.noiseCeiling }), w - pad - 4, noiseY - 4);

  // Peak markers - all peaks from allPeaks, greyed out if ignored
  var activeSet = new Set(activePeaks.map(function(p) { return p.index; }));
  var activeIdx = 0;
  wizardState.allPeaks.forEach(function(p) {
    var x = pad + (p.index / (allData.length - 1)) * cw;
    var y = h - pad - ((p.rssi - minR) / range) * ch;
    var isActive = activeSet.has(p.index);
    if (isActive) {
      activeIdx++;
      ctx.fillStyle = "#ff5555"; ctx.beginPath(); ctx.arc(x, y, 6, 0, 2 * Math.PI); ctx.fill();
      ctx.fillStyle = "#fff"; ctx.font = "12px Arial"; ctx.textAlign = "center";
      ctx.fillText(activeIdx.toString(), x, y - 10);
    } else {
      ctx.fillStyle = "rgba(150, 150, 150, 0.5)"; ctx.beginPath(); ctx.arc(x, y, 5, 0, 2 * Math.PI); ctx.fill();
      // Draw X through ignored peak
      ctx.strokeStyle = "rgba(231, 76, 60, 0.7)"; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(x - 4, y - 4); ctx.lineTo(x + 4, y + 4); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(x + 4, y - 4); ctx.lineTo(x - 4, y + 4); ctx.stroke();
    }
  });
}

// Manual peak-marking fallback (chart + click)
function drawWizardChart() {
  var canvas = document.getElementById("wizardChart");
  if (!canvas) return;
  var ctx = canvas.getContext("2d");
  canvas.width = canvas.offsetWidth;
  canvas.height = 400;

  var w = canvas.width, h = canvas.height, pad = 40;
  var cw = w - 2 * pad, ch = h - 2 * pad;
  var rssiVals = wizardState.data.map((d) => d.rssi);
  var minR = Math.min(...rssiVals), maxR = Math.max(...rssiVals);
  var range = Math.max(maxR - minR, 1);

  var sm = [];
  for (var i = 0; i < rssiVals.length; i++) {
    var s = 0, c = 0;
    for (var j = Math.max(0, i - 7); j <= Math.min(rssiVals.length - 1, i + 7); j++) { s += rssiVals[j]; c++; }
    sm.push(s / c);
  }

  ctx.fillStyle = getComputedStyle(document.body).getPropertyValue("--bg-primary").trim() || "#1a1a2e";
  ctx.fillRect(0, 0, w, h);

  ctx.strokeStyle = getComputedStyle(document.body).getPropertyValue("--border-color").trim() || "#444";
  ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(pad, pad); ctx.lineTo(pad, h - pad); ctx.lineTo(w - pad, h - pad); ctx.stroke();

  ctx.fillStyle = "rgba(0, 212, 255, 0.4)"; ctx.beginPath();
  for (var i = 0; i < sm.length; i++) {
    var x = pad + (i / (sm.length - 1)) * cw;
    var y = h - pad - ((sm[i] - minR) / range) * ch;
    i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
  }
  ctx.lineTo(w - pad, h - pad); ctx.lineTo(pad, h - pad); ctx.closePath(); ctx.fill();

  ctx.strokeStyle = "#00d4ff"; ctx.lineWidth = 2; ctx.beginPath();
  for (var i = 0; i < sm.length; i++) {
    var x = pad + (i / (sm.length - 1)) * cw;
    var y = h - pad - ((sm[i] - minR) / range) * ch;
    i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
  }
  ctx.stroke();

  // Draw manually placed peaks
  wizardState.peaks.forEach(function (p, idx) {
    var x = pad + (p.index / (wizardState.data.length - 1)) * cw;
    var rssi = wizardState.data[p.index].rssi;
    var y = h - pad - ((rssi - minR) / range) * ch;
    ctx.fillStyle = "#ff5555"; ctx.beginPath(); ctx.arc(x, y, 8, 0, 2 * Math.PI); ctx.fill();
    ctx.fillStyle = "#fff"; ctx.font = "14px Arial"; ctx.textAlign = "center";
    ctx.fillText(i18n.t("calib.peak_n", { n: idx + 1 }), x, y - 12);
  });

  canvas.onclick = function (event) {
    if (wizardState.peaks.length >= 3) return;
    var rect = canvas.getBoundingClientRect();
    var clickX = event.clientX - rect.left;
    var dataIndex = Math.round(((clickX - pad) / cw) * (wizardState.data.length - 1));
    if (dataIndex >= 0 && dataIndex < wizardState.data.length) {
      wizardState.peaks.push({ index: dataIndex, rssi: wizardState.data[dataIndex].rssi, timeMs: wizardState.data[dataIndex].time });
      var status = document.getElementById("wizardManualStatus");
      if (wizardState.peaks.length < 3) {
        if (status) status.textContent = i18n.t("calib.wizard_mark_peak_n", { n: wizardState.peaks.length + 1 });
      } else {
        if (status) status.textContent = i18n.t("messages.calib_peaks_marked");
        var calcBtn = document.getElementById("wizardManualCalcButton");
        if (calcBtn) calcBtn.disabled = false;
      }
      var undoBtn = document.getElementById("wizardManualUndoButton");
      if (undoBtn) undoBtn.disabled = false;
      drawWizardChart();
    }
  };
}

function undoLastMarker() {
  if (wizardState.peaks.length === 0) return;
  wizardState.peaks.pop();
  var status = document.getElementById("wizardManualStatus");
  if (status) status.textContent = i18n.t("calib.wizard_mark_peak_n", { n: wizardState.peaks.length + 1 });
  var undoBtn = document.getElementById("wizardManualUndoButton");
  if (undoBtn) undoBtn.disabled = (wizardState.peaks.length === 0);
  var calcBtn = document.getElementById("wizardManualCalcButton");
  if (calcBtn) calcBtn.disabled = true;
  drawWizardChart();
}

function calculateThresholdsManual() {
  if (wizardState.peaks.length < 3) {
    alert(i18n.t("messages.calib_mark_all_peaks"));
    return;
  }
  // Compute noise ceiling from ambient portion
  var ambientEnd = Math.min(wizardState.ambientEnd, wizardState.data.length);
  var ambientValues = wizardState.data.slice(0, Math.max(ambientEnd, 50)).map((d) => d.rssi);
  ambientValues.sort((a, b) => a - b);
  var noiseCeiling = ambientValues[Math.floor(ambientValues.length * 0.95)];
  wizardState.noiseCeiling = noiseCeiling;

  setWizardThresholds(wizardState.peaks);

  document.getElementById("wizardManualMarking").style.display = "none";
  showResults();
}

async function applyCalculatedThresholds() {
  applyWizardResultInputEdits();
  if (wizardState.calculatedEnter <= wizardState.calculatedExit) {
    alert(i18n.t("messages.calib_enter_above_exit"));
    return;
  }
  enterRssiInput.value = wizardState.calculatedEnter;
  exitRssiInput.value = wizardState.calculatedExit;
  updateEnterRssi(enterRssiInput, wizardState.calculatedEnter);
  updateExitRssi(exitRssiInput, wizardState.calculatedExit);

  // Apply min lap time (stored in 0.1s units in the input)
  minLapInput.value = (wizardState.calculatedMinLap / 1000).toFixed(1);
  updateMinLap(minLapInput, minLapInput.value);

  try {
    await saveConfig();
  } catch (err) {
    alert(i18n.t("messages.calib_save_error") + "\n" + err.message);
    return;
  }
  closeCalibrationWizard();
  alert(i18n.t("messages.calib_applied"));
}

function cancelCalibrationWizard() {
  if (wizardState.phase === "ambient" || wizardState.phase === "recording") {
    fetch("/calibration/stop", { method: "POST" })
      .then(() => closeCalibrationWizard())
      .catch(() => closeCalibrationWizard());
  } else {
    closeCalibrationWizard();
  }
}

function closeCalibrationWizard() {
  wizardState = { ...wizardState, phase: "idle" };   // ends any running countdown or polling
  document.getElementById("calibrationWizardModal").style.display = "none";
  var ids = ["wizardAmbient", "wizardRecording", "wizardManualMarking", "wizardResults"];
  ids.forEach(function (id) {
    var el = document.getElementById(id);
    if (el) el.style.display = "none";
  });
}

// WiFi Settings Functions
function showWifiProfile() {
  const profile = Number(document.getElementById("wifiProfile").value);
  document.getElementById("wifiCustom").hidden = profile !== 2;
  document.getElementById("wifiHint").textContent = [
    "Channel 6 and station modem sleep.",
    "Automatic channel, adaptive telemetry and an awake station. Uses more battery.",
    "Automatic compares nearby networks on channels 1, 6 and 11. Always awake uses more battery."
  ][profile];
}

function loadWifiProfile(config) {
  const profile = document.getElementById("wifiProfile");
  if (!profile || config.wifiPolicy === undefined) return;
  const word = Number(config.wifiPolicy);
  profile.value = String(word & 3);
  loadWifiRegion(config);
  const custom = (word & 3) === 2;
  document.getElementById("wifiChannel").value = custom ? String((word >> 2) & 15) : "6";
  document.getElementById("wifiSleep").value = String((word >> 6) & 1);
  document.getElementById("wifiAdaptive").value = String((word >> 11) & 1);
  profile.dataset.loaded = "1";
  profile.dataset.savedPolicy = String(word);
  showWifiProfile();
}

function readWifiProfile() {
  const profile = document.getElementById("wifiProfile");
  if (!profile?.dataset.loaded) return undefined;
  if (profile.value !== "2") return Number(profile.value);
  const value = id => Number(document.getElementById(id).value);
  // Power now comes from the region. Index 2 (11 dBm) keeps older firmware at
  // its default if the gate is downgraded.
  return 2 | (value("wifiChannel") << 2) | (value("wifiSleep") << 6) |
    (2 << 7) | (value("wifiAdaptive") << 11);
}

// Mirrors GateWifi::regions in lib/CONFIG/wifi_policy.h (quarter-dBm).
const WIFI_REGIONS = [
  ["worldwide", "Worldwide", 66],
  ["uk-eu", "UK / EU", 72],
  ["us", "US", 80],
  ["au-nz", "AU / NZ", 80],
];

function wifiRegionPower(qdbm, limit) {
  return Math.floor(Math.min(qdbm, limit) / 4);
}

function loadWifiRegion(config) {
  const select = document.getElementById("wifiRegion");
  if (!select || config.wifiRegion === undefined) return;
  const limit = Number(config.wifiLimit) || 44;
  select.replaceChildren();
  WIFI_REGIONS.forEach(([id, label, qdbm]) => {
    select.add(new Option(`${label} (${wifiRegionPower(qdbm, limit)} dBm)`, id));
  });
  select.value = WIFI_REGIONS.some(([id]) => id === config.wifiRegion) ? config.wifiRegion : "worldwide";
  select.dataset.limit = String(limit);
  select.dataset.savedRegion = select.value;
  showWifiRegion();
}

function showWifiRegion() {
  const select = document.getElementById("wifiRegion");
  const region = WIFI_REGIONS.find(([id]) => id === select.value) || WIFI_REGIONS[0];
  const limit = Number(select.dataset.limit) || 44;
  const dbm = wifiRegionPower(region[2], limit);
  const key = region[2] > limit ? "settings.wifi.region_board_limited" : "settings.wifi.region_power";
  document.getElementById("wifiRegionPower").textContent =
    typeof i18n !== "undefined" ? i18n.t(key, { dbm }) : `Transmit power: ${dbm} dBm.`;
}

function changedWifiRegion() {
  const select = document.getElementById("wifiRegion");
  if (!select?.dataset.savedRegion) return undefined;
  return select.value === select.dataset.savedRegion ? undefined : select.value;
}

// Unrelated autosaves must not revert a live power change from another client.
function changedWifiProfile() {
  const word = readWifiProfile();
  if (word === undefined) return undefined;
  return String(word) === document.getElementById("wifiProfile").dataset.savedPolicy ? undefined : word;
}

async function applyWiFiSettings() {
  if (ssidInput.value && !pwdInput.value && !confirm(i18n.t("messages.wifi_password_empty"))) return;
  if (!confirm(i18n.t("messages.wifi_apply_confirm"))) return;
  try {
    await saveConfig();
    const response = await fetch("/reboot", { method: "POST" });
    if (!response.ok) throw new Error(await response.text());
    alert(i18n.t("messages.wifi_applied_restarting"));
  } catch (error) {
    alert(error.message);
  }
}

function resetWiFiSettings() {
  if (!confirm(i18n.t("messages.wifi_reset_confirm"))) {
    return;
  }

  // Reload config from device
  fetch("/config")
    .then((response) => response.json())
    .then((configData) => loadFormFromGate(() => {
      loadWifiProfile(configData);
      if (configData.ssid !== undefined) document.getElementById("ssid").value = configData.ssid;
      if (configData.pwd !== undefined) document.getElementById("pwd").value = configData.pwd;
    }))
    .catch((err) => console.error("Failed to fetch config:", err));
}

// Settings Modal Functions
// (openSettingsModal is defined later with full config loading)
// Race Notes Modal Functions
// (openRaceNotesModal/closeRaceNotesModal are defined above)

function closeSettingsModal() {
  const modal = document.getElementById("settingsModal");
  if (modal) {
  modal.classList.remove("active");
  }
}

// Close modal when clicking on the overlay background
document.addEventListener("click", function (event) {
  const modal = document.getElementById("settingsModal");
    const notesModal = document.getElementById("raceNotesModal");
  if (modal && event.target === modal) {
    closeSettingsModal();
  }
  if (notesModal && event.target === notesModal) {
    closeRaceNotesModal();
  }
});

function switchSettingsSection(ev, sectionName) {
  if (sectionName === "diagnostics") loadLogStatus();
  // Hide all sections
  const sections = document.querySelectorAll(".settings-section");
  sections.forEach((section) => section.classList.remove("active"));

  // Show selected section
  const targetSection = document.getElementById(`settings-${sectionName}`);
  if (targetSection) {
    targetSection.classList.add("active");
  }

  // Update nav items
  const navItems = document.querySelectorAll(".settings-nav-item");
  navItems.forEach((item) => {
    item.classList.remove("active");
  });

  const clicked = ev && ev.target ? ev.target.closest(".settings-nav-item") : null;
  if (clicked) {
    clicked.classList.add("active");
  } else {
    navItems.forEach((item) => {
      if (item.dataset.settingsSection === sectionName) {
        item.classList.add("active");
      }
    });
  }
  if (sectionName === "elrs") { loadElrsSettings(); loadElrsPilots(); }
}

// ---- ELRS backpack: race start and stop from a radio switch ----
// The binding phrase is write-only; the gate keeps only the UID derived from it.

// Outcomes are keys from the gate, or an Event Director error shown as-is.
function elrsOutcome(result) {
  const key = `settings.elrs.outcome.${result}`;
  const text = i18n.t(key);
  return text === key ? result : text;
}

async function elrsRequest(method, body) {
  const response = await fetch("/api/elrs", { method, body, cache: "no-store" });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
  return data;
}

function elrsStatusText(data) {
  const lines = [];
  if (!data.enabled) lines.push(i18n.t("settings.elrs.status_off"));
  else if (!data.configured) lines.push(i18n.t("settings.elrs.status_unpaired"));
  else if (data.suspended) {
    lines.push(i18n.t(data.suspended === "crashes" ? "settings.elrs.status_suspended_crashes" : "settings.elrs.status_suspended_hotspot"));
  } else if (!data.apMode) lines.push(i18n.t("settings.elrs.status_needs_ap"));
  else if (!data.active && data.osd && data.osd.linkStopped) {
    lines.push(i18n.t("settings.elrs.status_link_stopped", { s: Math.round(data.osd.linkStoppedAgoMs / 1000) }));
  } else lines.push(i18n.t(data.active ? "settings.elrs.status_active" : "settings.elrs.status_inactive"));
  if (data.active) {
    lines.push(data.lastHeardAgoMs === undefined ? i18n.t("settings.elrs.status_unheard")
      : i18n.t("settings.elrs.status_heard", { s: Math.round(data.lastHeardAgoMs / 1000) }));
    const position = i18n.t(data.switchState === 1 ? "settings.elrs.switch_on" : data.switchState === 0 ? "settings.elrs.switch_off" : "settings.elrs.switch_unheard");
    lines.push(`${i18n.t("settings.elrs.status_switch")}: ${position} (${data.switchMessages})`);
    if (data.lastCommand) {
      const command = i18n.t(`settings.elrs.command_${data.lastCommand}`);
      const ago = i18n.t("settings.elrs.ago", { s: Math.round(data.lastCommandAgoMs / 1000) });
      lines.push(`${i18n.t("settings.elrs.status_last")}: ${command}, ${elrsOutcome(data.lastResult)} (${ago})`);
    }
    if (data.foreign) lines.push(`${i18n.t("settings.elrs.status_foreign")}: ${data.foreign}`);
  }
  const osd = data.osd;
  if (osd && data.enabled) {
    if (!osd.enabled) {
      lines.push(`${i18n.t("settings.elrs.status_osd")}: ${i18n.t("settings.elrs.status_osd_off")}`);
    } else {
      lines.push(`${i18n.t("settings.elrs.status_osd")}: ${i18n.t("settings.elrs.status_osd_counts", { ok: osd.ackOk, fail: osd.ackFail, errors: osd.sendErrors })}`);
      const time = (ms) => (ms ? `${(ms / 1000).toFixed(2)}s` : "--");
      lines.push(i18n.t("settings.elrs.status_osd_laps", { laps: osd.laps, last: time(osd.lastMs), best: time(osd.best3Ms) }));
      if (data.active && osd.linkStopped) lines.push(i18n.t("settings.elrs.status_osd_paused"));
      if (osd.linkRestarts) lines.push(i18n.t("settings.elrs.status_link_restarts", { n: osd.linkRestarts }));
    }
  }
  if (data.restartPending) lines.push(i18n.t("settings.elrs.restarting"));
  return lines.join("\n");
}

async function loadElrsSettings(fill = true) {
  const status = document.getElementById("elrsStatus");
  try {
    const data = await elrsRequest("GET");
    if (fill) {
      document.getElementById("elrsEnabled").checked = data.enabled;
      document.getElementById("elrsRaceControl").checked = data.raceControl;
      document.getElementById("elrsInvert").checked = data.invert;
      document.getElementById("elrsPhrase").value = "";
      document.getElementById("elrsForget").checked = false;
      const osd = data.osd || {};
      document.getElementById("elrsOsd").checked = !!osd.enabled;
      document.getElementById("elrsOsdPilot").value = String(osd.pilot || 1);
      document.getElementById("elrsOsdLayout").value = String(osd.layout || 0);
      document.getElementById("elrsOsdRow").value = osd.row ?? 3;
      document.getElementById("elrsOsdCol").value = osd.col ?? 1;
      document.getElementById("elrsOsdIdle").checked = osd.idle !== false;
      document.getElementById("elrsOsdClearOnStop").checked = !!osd.clearOnStop;
      clampElrsOsdPosition();
    }
    document.getElementById("elrsOsdTest").disabled = !(data.active && data.osd && data.osd.enabled);
    document.getElementById("elrsSave").disabled = !!data.restartPending;
    status.textContent = elrsStatusText(data);
  } catch (error) {
    status.textContent = error.message;
  }
}

async function saveElrsSettings(event) {
  event.preventDefault();
  const button = document.getElementById("elrsSave");
  const status = document.getElementById("elrsStatus");
  button.disabled = true;
  try {
    const body = new URLSearchParams();
    for (const [key, id] of [["enabled", "elrsEnabled"], ["raceControl", "elrsRaceControl"], ["invert", "elrsInvert"], ["forget", "elrsForget"],
                             ["osd", "elrsOsd"], ["osdIdle", "elrsOsdIdle"], ["osdClearOnStop", "elrsOsdClearOnStop"]]) {
      body.set(key, document.getElementById(id).checked ? "1" : "0");
    }
    clampElrsOsdPosition();
    for (const [key, id] of [["osdPilot", "elrsOsdPilot"], ["osdLayout", "elrsOsdLayout"], ["osdRow", "elrsOsdRow"], ["osdCol", "elrsOsdCol"]]) {
      body.set(key, String(parseInt(document.getElementById(id).value, 10) || 0));
    }
    const phrase = document.getElementById("elrsPhrase").value;
    if (phrase) body.set("phrase", phrase);
    await elrsRequest("POST", body);
    document.getElementById("elrsPhrase").value = "";
    status.textContent = i18n.t("settings.elrs.restarting");
  } catch (error) {
    status.textContent = error.message;
    button.disabled = false;
  }
}

// The narrow column is taller, so it leaves fewer rows but more columns.
function clampElrsOsdPosition() {
  const column = document.getElementById("elrsOsdLayout").value === "1";
  const limits = { elrsOsdRow: column ? 11 : 13, elrsOsdCol: column ? 36 : 18 };
  for (const [id, max] of Object.entries(limits)) {
    const input = document.getElementById(id);
    input.max = max;
    const value = parseInt(input.value, 10);
    input.value = Math.min(max, Math.max(0, Number.isFinite(value) ? value : 0));
  }
}

async function testElrsOsd() {
  const status = document.getElementById("elrsStatus");
  try {
    const response = await fetch("/api/elrs/osdtest", { method: "POST", cache: "no-store" });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
    status.textContent = i18n.t("settings.elrs.osd_test_sent");
  } catch (error) {
    status.textContent = error.message;
  }
}

// ---- ELRS multi-pilot OSD: these apply at once, unlike the form above ----
async function elrsPilotsRequest(path = "", values) {
  const response = await fetch(`/api/elrs/pilots${path}`, values
    ? { method: "POST", body: new URLSearchParams(values), cache: "no-store" } : { cache: "no-store" });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
  return data;
}

async function loadElrsPilots() {
  const status = document.getElementById("elrsPilotStatus");
  try {
    const data = await elrsPilotsRequest();
    document.getElementById("elrsPilotsOn").checked = data.enabled;
    document.getElementById("elrsPilotsDirect").checked = data.direct;
    const list = document.getElementById("elrsPilotList");
    list.replaceChildren(...data.pilots.map((pilot) => {
      const row = document.createElement("div");
      row.style.cssText = "display: flex; align-items: center; gap: 8px; margin-bottom: 8px";
      const name = document.createElement("span");
      name.style.flex = "1";
      name.textContent = pilot.slot ? i18n.t("settings.elrs.pilots_slot", { name: pilot.name, slot: pilot.slot }) : pilot.name;
      row.append(name);
      for (const [key, action] of [
        ["pilots_test", () => testElrsPilot(pilot.name)],
        ["pilots_remove", () => saveElrsPilots({ remove: pilot.name })],
      ]) {
        const button = document.createElement("button");
        button.type = "button";
        button.style.backgroundColor = "var(--secondary-color)";
        button.textContent = i18n.t(`settings.elrs.${key}`);
        button.setAttribute("aria-label", `${button.textContent}: ${pilot.name}`);
        button.disabled = key === "pilots_test" && !data.active;
        button.onclick = action;
        row.append(button);
      }
      return row;
    }));
    status.textContent = !data.enabled ? i18n.t("settings.elrs.pilots_off")
      : !data.c5 ? i18n.t("settings.elrs.pilots_needs_c5")
      : !data.active ? i18n.t("settings.elrs.pilots_inactive")
      : i18n.t("settings.elrs.pilots_counts", { frames: data.frames, errors: data.errors });
  } catch (error) {
    status.textContent = error.message;
  }
}

async function saveElrsPilots(values) {
  let failure = "";
  try {
    await elrsPilotsRequest("", values);
  } catch (error) {
    failure = error.message;
  }
  await loadElrsPilots();
  if (failure) document.getElementById("elrsPilotStatus").textContent = failure;
  return !failure;
}

async function addElrsPilot() {
  const name = document.getElementById("elrsPilotName");
  const phrase = document.getElementById("elrsPilotPhrase");
  if (await saveElrsPilots({ name: name.value, phrase: phrase.value })) name.value = phrase.value = "";
}

// Enter adds the pilot. These fields sit in the form that restarts the gate.
function elrsPilotKey(event) {
  if (event.key !== "Enter") return;
  event.preventDefault();
  addElrsPilot();
}

async function testElrsPilot(name) {
  const status = document.getElementById("elrsPilotStatus");
  try {
    await elrsPilotsRequest("/test", { name });
    status.textContent = i18n.t("settings.elrs.pilots_test_sent", { name });
  } catch (error) {
    status.textContent = error.message;
  }
}

// Keyboard shortcut for closing modal (ESC key)
document.addEventListener("keydown", function (event) {
  if (event.key === "Escape") {
    const modal = document.getElementById("settingsModal");
    const notesModal = document.getElementById("raceNotesModal");
    if (modal && modal.classList.contains("active")) {
      closeSettingsModal();
      return;
    }
    if (notesModal && notesModal.classList.contains("active")) {
      closeRaceNotesModal();
    }
  }
});

// Self-Test Functions
async function retrySdMount() {
  const button = document.getElementById("sdMountRetryButton");
  const status = document.getElementById("sdMountRetryStatus");
  button.disabled = true;
  const show = (state) => { status.textContent = i18n.t("settings.diagnostics.sd_retry_" + state); };
  show("pending");
  try {
    const endpoint = "/api/storage/sd-retry";
    let response = await fetch(endpoint, { method: "POST" });
    let { state } = await response.json();
    const deadline = Date.now() + 30000;
    while (state === "pending" && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 1000));
      response = await fetch(endpoint, { cache: "no-store" });
      ({ state } = await response.json());
    }
    show(["mounted", "failed", "busy", "unsupported"].includes(state) ? state : "error");
  } catch {
    show("error");
  } finally {
    button.disabled = false;
  }
}

async function testBuzzer() {
  const button = document.getElementById("testBuzzerButton");
  const status = document.getElementById("testBuzzerStatus");
  button.disabled = true;
  status.textContent = "";
  try {
    const response = await fetch("/api/buzzer/test", { method: "POST" });
    if (!response.ok) {
      status.textContent = i18n.t(response.status === 409
        ? "settings.diagnostics.buzzer_busy"
        : "settings.diagnostics.buzzer_error");
      return;
    }
    status.textContent = i18n.t("settings.diagnostics.buzzer_sent");
  } catch (error) {
    status.textContent = i18n.t("settings.diagnostics.buzzer_error");
  } finally {
    button.disabled = false;
  }
}

async function copyC5Serial(serial) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(serial);
      return true;
    } catch {
      // The gate's HTTP interface may need the legacy clipboard command.
    }
  }
  const previousFocus = document.activeElement;
  const field = document.createElement("textarea");
  field.value = serial;
  field.readOnly = true;
  field.style.position = "fixed";
  field.style.opacity = "0";
  document.body.appendChild(field);
  field.select();
  try {
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    field.remove();
    previousFocus?.focus();
  }
}


// The gate refuses active diagnostics while a race runs (HTTP 409). Surface
// its message instead of failing on the missing results.
function diagnosticsJson(response) {
  return response.json().catch(() => ({})).then((body) => {
    if (!response.ok) throw new Error(body.error || `HTTP ${response.status}`);
    return body;
  });
}

function runSelfTest() {
  const button = document.getElementById("runTestsButton");
  const loadingDiv = document.getElementById("testLoading");
  const resultsDiv = document.getElementById("testResults");
  const resultsListDiv = document.getElementById("testResultsList");

  // Show loading, hide results
  button.disabled = true;
  button.textContent = i18n.t("settings.diagnostics.running");
  loadingDiv.style.display = "block";
  resultsDiv.style.display = "none";

  fetch("/api/selftest")
    .then(diagnosticsJson)
    .then((data) => {
      lastSelfTestResults = data.tests || null;
      // Hide loading
      loadingDiv.style.display = "none";
      // Newer firmware reports an explicit status: "pass" | "fail" | "skip".
      // Fall back to the legacy boolean for older firmware.
      const statusOf = (test) => test.status || (test.passed ? "pass" : "fail");

      let html = "";
      let anyFailed = false;
      let passedCount = 0;
      let skippedCount = 0;
      let failedCount = 0;

      const reportLines = [];
      let gridHtml = "";
      data.tests.forEach((test) => {
        const status = statusOf(test);
        const durationMs = test.duration != null ? test.duration : (test.duration_ms || 0);
        let statusIcon = "\u2713";
        if (status === "skip") { skippedCount++; statusIcon = "\u2013"; }
        else if (status === "fail") { failedCount++; anyFailed = true; statusIcon = "\u2717"; }
        else { passedCount++; }

        const detailText = test.details || "";
        reportLines.push(`[${status.toUpperCase().padEnd(4)}] ${test.name} (${durationMs} ms)${detailText ? " — " + detailText : ""}`);
        gridHtml += `<div class="dx-st-cell st-${status}" title="${escapeHtml(detailText)}">
          <div class="dx-st-cell-top">
            <span class="dx-st-name"><i class="dx-ic">${statusIcon}</i>${escapeHtml(test.name)}</span>
            <span class="dx-st-dur">${status === "skip" ? i18n.t("settings.diagnostics.skipped") : (durationMs + " ms")}</span>
          </div>
          ${detailText ? `<div class="dx-st-cell-sub">${escapeHtml(detailText)}</div>` : ""}
        </div>`;
      });

      const totalCount = data.tests.length;
      const summaryTitle = anyFailed
        ? i18n.t("settings.diagnostics.some_failed")
        : i18n.t("settings.diagnostics.all_passed");
      const summaryLine = i18n.t("settings.diagnostics.summary", {
        passed: passedCount,
        skipped: skippedCount,
        failed: failedCount,
        total: totalCount,
      });

      const stPill = document.getElementById("diagStPill");
      if (stPill) {
        stPill.innerHTML = `<i class="rf-dot ${anyFailed ? "bad" : "ok"}"></i>${passedCount}/${totalCount} passed`;
      }
      const stCount = document.getElementById("diagStCount");
      const stTotal = document.getElementById("diagStTotal");
      const stArc = document.getElementById("diagStArc");
      const stSum = document.getElementById("diagStSummaryLine");
      if (stCount) stCount.textContent = String(passedCount);
      if (stTotal) stTotal.textContent = `of ${totalCount}`;
      if (stSum) stSum.textContent = summaryLine;
      if (stArc && totalCount > 0) {
        const circ = 276.46;
        stArc.style.strokeDashoffset = String((circ * (1 - passedCount / totalCount)).toFixed(2));
        stArc.style.stroke = anyFailed ? "var(--rf-bad)" : "var(--cfg-accent)";
      }

      const serial = data.c5?.serial || "";
      const fwVer = document.getElementById("dS3Ver")?.textContent || "";
      const reportHeader = [
        `FPVGate Self-Test Report (${new Date().toISOString()})`,
        fwVer ? `Firmware: ${fwVer}` : null,
        /^C5MK-[0-9A-F]{12}$/.test(serial) ? `C5 Serial: ${serial}` : null,
        `Summary: ${summaryLine}`,
        "",
        ...reportLines,
      ].filter(x => x !== null).join("\n");

      const resCard = document.getElementById("diagStResultsCard");
      const resPill = document.getElementById("diagStResPill");
      if (resPill) {
        resPill.innerHTML = `<i class="rf-dot ${anyFailed ? "bad" : "ok"}"></i>${escapeHtml(summaryTitle)} · ${escapeHtml(summaryLine)}`;
      }
      const wireCopy = (btn) => {
        if (!btn) return;
        btn.hidden = false;
        btn.textContent = "Copy results";
        btn.onclick = async () => {
          const ok = await copyC5Serial(reportHeader);
          btn.textContent = ok ? "Copied ✓" : "Copy failed";
          setTimeout(() => { btn.textContent = "Copy results"; }, 1800);
        };
      };
      wireCopy(document.getElementById("diagStCopyBtn"));
      wireCopy(document.getElementById("diagStQuickCopyBtn"));

      resultsListDiv.innerHTML = `<div class="dx-st-grid">${gridHtml}</div>`;
      if (resCard) resCard.hidden = false;
      resultsDiv.style.display = "block";

      // Re-enable button
      button.disabled = false;
      button.textContent = i18n.t("settings.diagnostics.run_again");
    })
    .catch((error) => {
      console.error("Error running self-test:", error);
      loadingDiv.style.display = "none";
      resultsListDiv.innerHTML = `
        <div style="padding: 16px; background-color: rgba(255, 85, 85, 0.1); border-left: 4px solid #ff5555; border-radius: 4px;">
          <div style="font-weight: bold; color: #ff5555; margin-bottom: 6px;">${i18n.t("settings.diagnostics.error_running")}</div>
          <div style="font-size: 14px; color: var(--secondary-color);">${escapeHtml(error.message)}</div>
        </div>
      `;
      resultsDiv.style.display = "block";
      button.disabled = false;
      button.textContent = i18n.t("settings.diagnostics.run_all");
    });
}

// SPI Mod Test
function runSPITest() {
  const button = document.getElementById("runSPITestButton");
  const loadingDiv = document.getElementById("spiTestLoading");
  const resultsDiv = document.getElementById("spiTestResults");
  const verdictDiv = document.getElementById("spiTestVerdict");
  const chartDiv = document.getElementById("spiTestChart");

  button.disabled = true;
  button.textContent = i18n.t("settings.diagnostics.spi_running");
  loadingDiv.style.display = "block";
  resultsDiv.style.display = "none";

  fetch("/api/spitest")
    .then(diagnosticsJson)
    .then((data) => {
      loadingDiv.style.display = "none";

      const passed = data.passed;
      const verdictColor = passed ? "#4ade80" : "#ff5555";
      const verdictBg = passed ? "rgba(74, 222, 128, 0.1)" : "rgba(255, 85, 85, 0.1)";
      const verdictIcon = passed ? "\u2713" : "\u2717";
      const verdictText = passed
        ? i18n.t("settings.diagnostics.spi_pass")
        : i18n.t("settings.diagnostics.spi_fail");

      verdictDiv.innerHTML = `
        <div style="margin-bottom: 16px; padding: 16px; background-color: ${verdictBg}; border-left: 4px solid ${verdictColor}; border-radius: 4px;">
          <div style="display: flex; align-items: center; gap: 8px; margin-bottom: 6px;">
            <span style="font-size: 20px; color: ${verdictColor};">${verdictIcon}</span>
            <span style="font-weight: bold; font-size: 16px;">${verdictText}</span>
          </div>
          <div style="font-size: 14px; color: var(--secondary-color);">
            ${i18n.t("settings.diagnostics.spread", { spread: data.spread, min: data.min, max: data.max })}
          </div>
        </div>
      `;

      // Render bar chart
      const maxRssi = Math.max(...data.channels.map((c) => c.rssi), 1);
      let barsHtml = '<div style="display: flex; align-items: flex-end; gap: 6px; height: 120px;">';
      data.channels.forEach((ch) => {
        const pct = (ch.rssi / maxRssi) * 100;
        const barColor = passed ? "var(--primary-color)" : "var(--secondary-color)";
        barsHtml += `
          <div style="flex: 1; display: flex; flex-direction: column; align-items: center; height: 100%;">
            <span style="font-size: 11px; color: var(--text-color); margin-bottom: 4px;">${ch.rssi}</span>
            <div style="width: 100%; flex: 1; display: flex; align-items: flex-end;">
              <div style="width: 100%; height: ${pct}%; background-color: ${barColor}; border-radius: 3px 3px 0 0; min-height: 2px;"></div>
            </div>
            <span style="font-size: 11px; color: var(--secondary-color); margin-top: 4px;">${ch.label}</span>
            <span style="font-size: 10px; color: var(--secondary-color);">${ch.freq}</span>
          </div>
        `;
      });
      barsHtml += "</div>";
      chartDiv.innerHTML = barsHtml;

      resultsDiv.style.display = "block";
      button.disabled = false;
      button.textContent = i18n.t("settings.diagnostics.spi_run_again");
    })
    .catch((error) => {
      console.error("Error running SPI test:", error);
      loadingDiv.style.display = "none";
      verdictDiv.innerHTML = `
        <div style="padding: 16px; background-color: rgba(255, 85, 85, 0.1); border-left: 4px solid #ff5555; border-radius: 4px;">
          <div style="font-weight: bold; color: #ff5555; margin-bottom: 6px;">${i18n.t("settings.diagnostics.error_running")}</div>
          <div style="font-size: 14px; color: var(--secondary-color);">${escapeHtml(error.message)}</div>
        </div>
      `;
      chartDiv.innerHTML = "";
      resultsDiv.style.display = "block";
      button.disabled = false;
      button.textContent = i18n.t("settings.diagnostics.spi_run");
    });
}

// ============================================
// Serial Monitor Functions
// ============================================

let serialMonitorActive = false;
let serialMonitorPollInterval = null;
let serialMonitorBuffer = [];
let lastSeenTimestamp = 0;
const MAX_SERIAL_LINES = 500;

function toggleSerialMonitor() {
  if (serialMonitorActive) {
    stopSerialMonitor();
  } else {
    startSerialMonitor();
  }
}

function startSerialMonitor() {
  const button = document.getElementById("serialMonitorToggle");
  const monitor = document.getElementById("serialMonitor");

  button.textContent = i18n.t("settings.diagnostics.stop_monitor");
  button.style.backgroundColor = "#ff5555";
  serialMonitorActive = true;
  lastSeenTimestamp = 0;

  // Clear monitor and show starting message
  monitor.innerHTML = `<div style="color: #4ade80;">${i18n.t("settings.diagnostics.monitor_started")}</div>`;

  // Poll for new debug logs every 500ms
  serialMonitorPollInterval = setInterval(pollDebugLogs, 500);

  // Initial poll
  pollDebugLogs();
}

function pollDebugLogs() {
  if (!serialMonitorActive) return;

  fetch("/api/debuglog")
    .then((response) => response.json())
    .then((data) => {
      if (data.logs && data.logs.length > 0) {
        // Add new logs that we haven't seen yet
        data.logs.forEach((log) => {
          const order = log.seq !== undefined ? log.seq : log.timestamp;
          if (order > lastSeenTimestamp) {
            appendSerialLine(log.message, "#00ff00", log.timestamp);
            lastSeenTimestamp = order;
          }
        });
      }
    })
    .catch((error) => {
      if (serialMonitorActive) {
        console.error("Failed to fetch debug logs:", error);
      }
    });
}

function stopSerialMonitor() {
  const button = document.getElementById("serialMonitorToggle");
  const monitor = document.getElementById("serialMonitor");

  button.textContent = i18n.t("settings.diagnostics.start_monitor");
  button.style.backgroundColor = "";
  serialMonitorActive = false;

  if (serialMonitorPollInterval) {
    clearInterval(serialMonitorPollInterval);
    serialMonitorPollInterval = null;
  }

  const line = document.createElement("div");
  line.style.color = "#888";
  line.textContent = i18n.t("settings.diagnostics.monitor_stopped");
  monitor.appendChild(line);
}

function appendSerialLine(text, color = "#00ff00", deviceTimestamp = null) {
  const monitor = document.getElementById("serialMonitor");
  const autoScroll = document.getElementById("serialAutoScroll")?.checked;

  // Add line to buffer
  serialMonitorBuffer.push({ text, color, deviceTimestamp });

  // Trim buffer if too large
  if (serialMonitorBuffer.length > MAX_SERIAL_LINES) {
    serialMonitorBuffer.shift();
    // Rebuild monitor from buffer
    rebuildSerialMonitor();
  } else {
    // Just append new line
    const line = document.createElement("div");
    line.style.color = color;
    line.textContent = text;
    monitor.appendChild(line);
  }

  // Auto-scroll to bottom
  if (autoScroll) {
    monitor.scrollTop = monitor.scrollHeight;
  }
}

function rebuildSerialMonitor() {
  const monitor = document.getElementById("serialMonitor");
  monitor.innerHTML = "";

  serialMonitorBuffer.forEach(({ text, color }) => {
    const line = document.createElement("div");
    line.style.color = color;
    line.textContent = text;
    monitor.appendChild(line);
  });
}

function clearSerialMonitor() {
  const monitor = document.getElementById("serialMonitor");
  serialMonitorBuffer = [];
  monitor.innerHTML = serialMonitorActive ? `<div style="color: #888;">${i18n.t("settings.diagnostics.monitor_cleared")}</div>` : `<div style="color: #888;">${i18n.t("settings.diagnostics.monitor_stopped")}</div>`;
}

// ============================================
// Distance Tracking Functions
// ============================================

function startDistancePolling() {
  // Poll distance every 5 seconds during race (less aggressive)
  if (distancePollingInterval) {
    clearInterval(distancePollingInterval);
  }

  // Initial fetch
  fetchDistance();

  distancePollingInterval = setInterval(() => {
    fetchDistance();
    // Also update the display to refresh the estimated distance
    updateDistanceDisplay();
  }, 5000);

  // Also update display more frequently (every 100ms) for smoother estimation
  if (!window.distanceDisplayInterval) {
    window.distanceDisplayInterval = setInterval(() => {
      updateDistanceDisplay();
    }, 100);
  }
}

function stopDistancePolling() {
  if (distancePollingInterval) {
    clearInterval(distancePollingInterval);
    distancePollingInterval = null;
  }
  if (window.distanceDisplayInterval) {
    clearInterval(window.distanceDisplayInterval);
    window.distanceDisplayInterval = null;
  }
}

function fetchDistance() {
  fetch("/timer/distance", {
    signal: AbortSignal.timeout(3000), // 3 second timeout
  })
    .then((response) => {
      if (!response.ok) throw new Error("Distance fetch failed");
      return response.json();
    })
    .then((data) => {
      currentTrackId = data.trackId || 0;
      currentTrackName = data.trackName || "";
      trackLapLength = data.trackDistance || 0.0;
      currentTotalDistance = data.totalDistance || 0;
      currentDistanceRemaining = data.distanceRemaining || 0;
      updateDistanceDisplay();
    })
    .catch((error) => {
      // Silently fail - don't spam console or cause issues
      if (error.name !== "TimeoutError" && error.name !== "AbortError") {
        console.warn("Distance fetch error:", error.message);
      }
    });
}

function updateDistanceDisplay() {
  // Update lap counter to include current lap time and per-lap distance
  const lapCounter = document.getElementById("lapCounter");
  if (!lapCounter) return;

  // Base lap counter text
  let lapText = "";
  if (maxLaps === 0) {
    lapText = i18n.t("race.lap_counter", { n: Math.max(0, lapNo) });
  } else {
    lapText = i18n.t("race.lap_of", { n: Math.max(0, lapNo), total: maxLaps });
  }

  // Calculate current lap time (time since last lap or race start)
  if (lapTimerStartMs > 0) {
    const currentLapMs = Date.now() - lapTimerStartMs;
    const minutes = Math.floor(currentLapMs / 60000);
    const seconds = Math.floor((currentLapMs % 60000) / 1000);
    const centiseconds = Math.floor((currentLapMs % 1000) / 10);

    const m = minutes < 10 ? "0" + minutes : minutes;
    const s = seconds < 10 ? "0" + seconds : seconds;
    const ms = centiseconds < 10 ? "0" + centiseconds : centiseconds;
    const lapTimeText = `${m}:${s}:${ms}` + i18n.t("race.table.seconds_short");

    lapText += ` - ${lapTimeText}`;
  }

  // Add per-lap distance if track is selected and race is running
  if (currentTrackId && trackLapLength > 0) {
    // Estimate distance travelled in current lap using time extrapolation
    let estimatedDistance = 0;
    if (currentLapStartTime > 0 && lastCompletedLapTime > 0) {
      const currentLapElapsed = Date.now() - currentLapStartTime;
      const progress = Math.min(currentLapElapsed / lastCompletedLapTime, 1.0);
      estimatedDistance = progress * trackLapLength;
    }

    lapText += ` - ${estimatedDistance.toFixed(1)}/${trackLapLength.toFixed(1)}m`;
  }

  lapCounter.textContent = lapText;
}

// ============================================
// Track Management Functions
// ============================================

let currentEditTrackId = null;
let allTracks = [];

function toggleTracksEnabled(enabled) {
  const tracksContent = document.getElementById("tracksContent");
  if (tracksContent) {
    tracksContent.style.display = enabled ? "block" : "none";
  }

  // Save to config
  fetch("/config", {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      tracksEnabled: enabled ? 1 : 0,
    }),
  })
    .then((response) => response.json())
    .then(() => {
      if (enabled) {
        loadTracks();
      }
    })
    .catch((error) => console.error("Error toggling tracks:", error));
}

function loadTracks() {
  fetch("/tracks")
    .then((response) => response.json())
    .then((data) => {
      allTracks = data.tracks || [];
      displayTracks();
      updateTrackSelect();
    })
    .catch((error) => console.error("Error loading tracks:", error));
}

function displayTracks() {
  const tracksList = document.getElementById("tracksList");
  if (!tracksList) return;

  if (allTracks.length === 0) {
    tracksList.innerHTML = `<p style="color: var(--secondary-color); text-align: center;">${i18n.t("settings.tracks.no_tracks")}</p>`;
    return;
  }

  let html = '<div style="display: flex; flex-direction: column; gap: 12px;">';

  allTracks.forEach((track) => {
    html += `
      <div style="padding: 12px; background-color: var(--bg-secondary); border-radius: 8px; border-left: 4px solid var(--accent-color);">
        <div style="display: flex; justify-content: between; align-items: center; margin-bottom: 8px;">
          <div style="flex: 1;">
            <div style="font-weight: bold; font-size: 16px; margin-bottom: 4px;">${escapeHtml(track.name)}</div>
            <div style="font-size: 14px; color: var(--secondary-color);">
              ${i18n.t("modals.track.unit_meters", { n: track.distance })}${track.tags ? " \u2022 " + escapeHtml(track.tags) : ""}
            </div>
          </div>
          <div style="display: flex; gap: 8px;">
            <button onclick="editTrack(${track.trackId})" style="padding: 6px 12px; font-size: 14px;">${i18n.t("history.edit")}</button>
            <button onclick="deleteTrack(${track.trackId})" style="padding: 6px 12px; font-size: 14px; background-color: var(--danger-color);">${i18n.t("history.delete")}</button>
          </div>
        </div>
        ${track.notes ? `<div style="font-size: 13px; color: var(--secondary-color); margin-top: 8px;">${escapeHtml(track.notes)}</div>` : ""}
      </div>
    `;
  });

  html += "</div>";
  tracksList.innerHTML = html;
}

function updateTrackSelect() {
  const selectEl = document.getElementById("selectedTrack");
  if (!selectEl) return;

  // Save current selection
  const currentSelection = selectEl.value;

  // Clear and repopulate
  selectEl.innerHTML = `<option value="0">${i18n.t("settings.tracks.none")}</option>`;

  allTracks.forEach((track) => {
    const option = document.createElement("option");
    option.value = track.trackId;
    option.textContent = `${track.name} (${track.distance}m)`;
    selectEl.appendChild(option);
  });

  // Restore selection if it still exists
  if (currentSelection) {
    selectEl.value = currentSelection;
  }
}

function openCreateTrackModal() {
  currentEditTrackId = null;
  document.getElementById("trackModalTitle").textContent = i18n.t("modals.track.create_title");
  document.getElementById("trackName").value = "";
  document.getElementById("trackDistance").value = "";
  document.getElementById("trackTags").value = "";
  document.getElementById("trackNotes").value = "";
  document.getElementById("saveTrackBtn").textContent = i18n.t("modals.track.save");
  document.getElementById("trackModal").style.display = "flex";
}

function editTrack(trackId) {
  const track = allTracks.find((t) => t.trackId === trackId);
  if (!track) return;

  currentEditTrackId = trackId;
  document.getElementById("trackModalTitle").textContent = i18n.t("modals.track.edit_title");
  document.getElementById("trackName").value = track.name;
  document.getElementById("trackDistance").value = track.distance;
  document.getElementById("trackTags").value = track.tags || "";
  document.getElementById("trackNotes").value = track.notes || "";
  document.getElementById("saveTrackBtn").textContent = i18n.t("modals.track.update");
  document.getElementById("trackModal").style.display = "flex";
}

function closeTrackModal() {
  document.getElementById("trackModal").style.display = "none";
  currentEditTrackId = null;
}

function saveTrack() {
  const name = document.getElementById("trackName").value.trim();
  const distance = parseFloat(document.getElementById("trackDistance").value);
  const tags = document.getElementById("trackTags").value.trim();
  const notes = document.getElementById("trackNotes").value.trim();

  if (!name) {
    alert(i18n.t("messages.track_enter_name"));
    return;
  }

  if (!distance || distance <= 0) {
    alert(i18n.t("messages.track_enter_distance"));
    return;
  }

  const trackData = {
    trackId: currentEditTrackId || Math.floor(Date.now() / 1000),
    name: name,
    distance: distance,
    tags: tags,
    notes: notes,
  };

  const endpoint = currentEditTrackId ? "/tracks/update" : "/tracks/create";

  fetch(endpoint, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
    },
    body: JSON.stringify(trackData),
  })
    .then((response) => response.json())
    .then((data) => {
      if (data.status === "OK") {
        closeTrackModal();
        loadTracks();
      } else {
        alert(data.message || i18n.t("messages.track_save_error"));
      }
    })
    .catch((error) => {
      console.error("Error saving track:", error);
      alert(i18n.t("messages.track_save_error"));
    });
}

function deleteTrack(trackId) {
  if (!confirm(i18n.t("messages.track_delete_confirm"))) {
    return;
  }

  fetch("/tracks/delete", {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: "trackId=" + trackId,
  })
    .then((response) => response.json())
    .then((data) => {
      if (data.status === "OK") {
        loadTracks();
      } else {
        alert(data.message || i18n.t("messages.track_delete_error"));
      }
    })
    .catch((error) => {
      console.error("Error deleting track:", error);
      alert(i18n.t("messages.track_delete_error"));
    });
}

function selectTrack() {
  const selectEl = document.getElementById("selectedTrack");
  const trackId = parseInt(selectEl.value);
  const previous = [trackLapLength, currentTrackId, currentTrackName];

  // Update local track length when track is selected
  if (trackId === 0) {
    trackLapLength = 0;
    currentTrackId = 0;
    currentTrackName = "";
  } else {
    const selectedTrack = allTracks.find((t) => t.trackId === trackId);
    if (selectedTrack) {
      trackLapLength = selectedTrack.distance;
      currentTrackId = selectedTrack.trackId;
      currentTrackName = selectedTrack.name;
      console.log(`Track selected: ${selectedTrack.name}, length: ${trackLapLength}m`);
    }
  }

  fetch("/tracks/select", {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: "trackId=" + trackId,
  })
    .then((response) => response.json())
    .then((data) => {
      if (data.status === "OK") {
        console.log("Track selected on backend:", trackId);
        // Save to config
        fetch("/config", {
          method: "POST",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            selectedTrackId: trackId,
          }),
        });
      } else {
        // Refused, for example during a race: show the track still in use.
        [trackLapLength, currentTrackId, currentTrackName] = previous;
        selectEl.value = String(currentTrackId || 0);
        alert(data.message || i18n.t("messages.track_save_error"));
      }
    })
    .catch((error) => console.error("Error selecting track:", error));
}

// ===== RACE LEADER COLOR =====

var currentLeaderColor = null; // Track last sent color to avoid redundant sends

function getLeaderColorMode() {
  return parseInt(localStorage.getItem("leaderColorMode") || "0");
}

function saveLeaderColorMode() {
  const mode = document.getElementById("leaderColorMode").value;
  localStorage.setItem("leaderColorMode", mode);
  console.log("Leader color mode set to:", mode);
}

// Restore dropdown on page load
onAppReady( function () {
  const sel = document.getElementById("leaderColorMode");
  if (sel) sel.value = localStorage.getItem("leaderColorMode") || "0";
});

function fastest3Consecutive(times) {
  if (times.length < 3) return Infinity;
  let best = Infinity;
  for (let i = 0; i <= times.length - 3; i++) {
    const sum = times[i] + times[i + 1] + times[i + 2];
    if (sum < best) best = sum;
  }
  return best;
}

// Every racer with at least one crossing. lapTimes starts with the Gate 1 pass.
function collectAllPilots() {
  if (c5ReceiverSelected()) {
    return c5RaceRacers()
      .map((r) => ({ name: r.label, color: r.color, lapTimes: c5Race.laps[r.slot] || [] }))
      .filter((p) => p.lapTimes.length > 0);
  }

  const pilots = [];

  // Local pilot
  const localColor = document.getElementById("pilotColor")?.value || "#0080FF";
  if (lapTimes.length > 0) {
    pilots.push({
      name: pilotNameInput?.value || "Local",
      color: localColor,
      lapTimes: lapTimes,
    });
  }

  // Remote pilots
  for (const [hostname, pilot] of Object.entries(remotePilots)) {
    if (pilot.lapTimes.length > 0) {
      const hex = "#" + ("000000" + pilot.pilotColor.toString(16)).slice(-6);
      pilots.push({
        name: pilot.pilotName,
        color: hex,
        lapTimes: pilot.lapTimes,
      });
    }
  }

  return pilots;
}

// Lower is better. Gate 1 is the run from the start to the gate, not a lap, so
// it only counts towards who got through a lap first.
function leaderScore(pilot, mode) {
  const laps = pilot.lapTimes.slice(1);
  const sum = (times) => times.reduce((s, t) => s + t, 0);
  if (mode === 1) return [-laps.length, sum(pilot.lapTimes)];  // most laps, then first there
  if (mode === 2) return [laps.length ? Math.min(...laps) : Infinity, 0];
  if (mode === 3) return [fastest3Consecutive(laps), 0];
  if (mode === 5) return [laps.length ? sum(laps) / laps.length : Infinity, 0];
  return [Infinity, 0];
}

function findRaceLeader(pilots, mode) {
  let leader = null;
  let best = [Infinity, Infinity];
  for (const pilot of pilots) {
    const score = leaderScore(pilot, mode);
    if (score[0] < best[0] || (score[0] === best[0] && score[0] !== Infinity && score[1] < best[1])) {
      leader = pilot;
      best = score;
    }
  }
  return leader;
}

function updateRaceLeader(mostRecentColor) {
  const mode = getLeaderColorMode();
  if (mode === 0 || !raceRunning) return;

  // Mode 4 follows whoever crossed last; the others compare every racer.
  const leaderColor = mode === 4 ? mostRecentColor : findRaceLeader(collectAllPilots(), mode)?.color;

  if (!leaderColor || leaderColor === currentLeaderColor) return;

  currentLeaderColor = leaderColor;
  const hex = leaderColor.replace("#", "");
  console.log("[Leader] Race leader color:", hex);

  fetch("/led/racecolor", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: "color=" + hex,
  }).catch((e) => console.error("[Leader] Failed to send race color:", e));
}

function clearRaceLeader() {
  currentLeaderColor = null;
}

// Load tracks when settings modal opens
function openSettingsModal() {
  closeRaceNotesModal();
  const modal = document.getElementById("settingsModal");
  if (modal) {
  modal.classList.add("active");
    syncOpenRaceNotesOnRaceEndToggle();
    applyRaceNotesButton();
    applyHistoryAdvancedFilters();

    // Refresh each time the modal opens rather than once at page load, so the
    // panel reflects the device after an update without needing a reload.
    loadOtaDeviceInfo();
    loadC5Firmware();
    loadSdSetupStatus();
    loadNtfySettings();

    // Load full config to populate all settings
    _refreshingFromDevice = true;
    flushPendingConfigSave()
      .then(() => fetch("/config"))
      .then((response) => response.json())
      .then((config) => loadFormFromGate(() => {
        // When band selectors look invalid, sync band/channel from device (touch / stale DOM).
        // If band DOM looks healthy, keep current selection so an unsaved local change is not
        // overwritten.
        const bandOpt =
          bandSelect && bandSelect.selectedIndex >= 0
            ? bandSelect.options[bandSelect.selectedIndex]
            : null;
        const needBandFromDevice =
          !bandSelect ||
          bandSelect.selectedIndex < 0 ||
          !(bandOpt && bandOpt.dataset && bandOpt.dataset.bandIndex);
        if (needBandFromDevice && config.bandIndex !== undefined && config.channelIndex !== undefined) {
          const bandDef = bandDefinitions[config.bandIndex];
          if (bandDef) {
            currentSystem = bandDef.system;
            if (systemSelect) systemSelect.value = currentSystem;
            if (calibSystemSelect) calibSystemSelect.value = currentSystem;
            populateBandsBySystem(currentSystem, bandSelect);
            populateBandsBySystem(currentSystem, calibBandSelect);
            const filteredBands = bandDefinitions.filter(b => b.system === currentSystem);
            const localBandIdx = filteredBands.findIndex(b => b.index === config.bandIndex);
            if (localBandIdx >= 0) {
              if (bandSelect) bandSelect.selectedIndex = localBandIdx;
              if (calibBandSelect) calibBandSelect.selectedIndex = localBandIdx;
            }
            updateChannelAvailability(bandSelect);
            updateChannelAvailability(calibBandSelect);
            if (channelSelect) channelSelect.selectedIndex = config.channelIndex;
            if (calibChannelSelect) calibChannelSelect.selectedIndex = config.channelIndex;
            if (config.freq !== undefined) frequency = config.freq;
            populateFreqOutput();
            if (calibBandSelect && calibChannelSelect && calibFreqOutput && calibBandSelect.selectedIndex !== -1) {
              const selOpt = calibBandSelect.options[calibBandSelect.selectedIndex];
              if (selOpt) {
                const cv = calibChannelSelect.options[calibChannelSelect.selectedIndex]?.value || "1";
                calibFreqOutput.textContent = selOpt.value + cv + " " + frequency + "MHz";
              }
            }
          }
        } else if (needBandFromDevice && config.freq !== undefined) {
          setBandChannelIndex(config.freq);
        }
        if (config.minLap !== undefined) {
          minLapInput.value = (parseFloat(config.minLap) / 10).toFixed(1);
          updateMinLap(minLapInput, minLapInput.value);
        }
        if (config.anType !== undefined) announcerSelect.selectedIndex = config.anType;
        if (config.anRate !== undefined) {
          announcerRateInput.value = (parseFloat(config.anRate) / 10).toFixed(1);
          updateAnnouncerRate(announcerRateInput, announcerRateInput.value);
        }
        if (config.enterRssi !== undefined) {
          enterRssiInput.value = config.enterRssi;
          updateEnterRssi(enterRssiInput, enterRssiInput.value);
        }
        if (config.exitRssi !== undefined) {
          exitRssiInput.value = config.exitRssi;
          updateExitRssi(exitRssiInput, exitRssiInput.value);
        }
        if (config.raceCountdownMode !== undefined) {
          raceCountdownMode = parseInt(config.raceCountdownMode) === 0 ? 0 : 1;
          const rcEl = document.getElementById("raceCountdownMode");
          if (rcEl) rcEl.value = String(raceCountdownMode);
        }
        if (config.name !== undefined) pilotNameInput.value = config.name;
        loadWifiProfile(config);
        if (config.ssid !== undefined) ssidInput.value = config.ssid;
        if (config.pwd !== undefined) pwdInput.value = config.pwd;
        if (config.maxLaps !== undefined) {
          maxLapsInput.value = config.maxLaps;
          updateMaxLaps(maxLapsInput, maxLapsInput.value);
        }

        // LED settings
        const ledBrightnessInput = document.getElementById("ledBrightness");
        if (config.ledBrightness !== undefined && ledBrightnessInput) {
          ledBrightnessInput.value = config.ledBrightness;
          updateLedBrightness(ledBrightnessInput, config.ledBrightness);
        }
        const ledCountInput = document.getElementById("ledCount");
        if (config.ledCount !== undefined && ledCountInput) {
          ledCountInput.value = config.ledCount;
          ledCountInput.dispatchEvent(new Event("input", { bubbles: true }));
        }

        // Pilot settings
        const callsignInput = document.getElementById("pcallsign");
        const phoneticInput = document.getElementById("pphonetic");
        const colorInput = document.getElementById("pilotColor");
        if (callsignInput && config.pilotCallsign !== undefined) {
          callsignInput.value = config.pilotCallsign;
        }
        if (phoneticInput && config.pilotPhonetic !== undefined) {
          phoneticInput.value = config.pilotPhonetic;
        }
        if (colorInput && config.pilotColor !== undefined) {
          const hexColor = "#" + ("000000" + config.pilotColor.toString(16)).slice(-6).toUpperCase();
          colorInput.value = hexColor;
          updateColorPreview();
        }

        // Voice and lap format settings
        const voiceSelect = document.getElementById("voiceSelect");
        const lapFormatSelect = document.getElementById("lapFormatSelect");
        if (voiceSelect) {
          selectedVoice = normalizeVoiceSelectionValue(config.selectedVoice || "default");
          voiceSelect.value = selectedVoice;
          if (audioAnnouncer) audioAnnouncer.setVoice(selectedVoice);
        }
        if (config.lapFormat !== undefined || config.lapPrefix !== undefined) {
          applyAnnouncementConfig(config);
        }

        // Theme setting
        const themeSelect = document.getElementById("themeSelect");
        if (themeSelect && config.theme) {
          themeSelect.value = config.theme;
        }

        // Gate LED controllers
        window.GateLeds?.refresh();

        // Tracks
        const tracksEnabled = config.tracksEnabled === 1;
        const tracksCheckbox = document.getElementById("tracksEnabled");
        if (tracksCheckbox) {
          tracksCheckbox.checked = tracksEnabled;
          toggleTracksEnabled(tracksEnabled);
        }

        // Set selected track
        if (config.selectedTrackId) {
          const selectEl = document.getElementById("selectedTrack");
          if (selectEl) {
            selectEl.value = config.selectedTrackId;
          }
        }

        // Race Sync Settings
        if (config.timerNumber !== undefined) {
          timerNumber = config.timerNumber;
          const timerSelect = document.getElementById("timerNumber");
          if (timerSelect) {
            timerSelect.value = String(config.timerNumber);
            console.log("[Sync] Loaded timerNumber:", config.timerNumber, "dropdown value:", timerSelect.value);
          }
        }
        
        if (config.raceSyncMode !== undefined) {
          raceSyncMode = config.raceSyncMode;
          updateRaceSyncMode(config.raceSyncMode, true);  // skipSave=true when loading
        }
        
        if (config.syncedTimers && Array.isArray(config.syncedTimers)) {
          syncedTimers = config.syncedTimers.slice(); // Copy array
        }
        
        if (config.masterHostname !== undefined) {
          masterHostname = config.masterHostname;
        }
        
        // Initialize unified sync devices list from loaded config
        initSyncDevicesFromConfig();
        renderSyncDevicesList();
        
        // Ensure mode UI is updated (badges, race view)
        updateSlaveModelUI();
        
      }))
      .then(() => {
        if (!configLoaded) markConfigLoaded();
        _refreshingFromDevice = false;
        console.log("[Config] Initial config loaded from device");
      })
      .catch((error) => {
        _refreshingFromDevice = false;
        console.error("Error loading config:", error);
      });

    // Switch to general section by default
    switchSettingsSection(null, "general");
  }
}

// ---------------------------------------------------------------------------
// C5 receiver checks. Run in the browser from the c5Rssi telemetry the gate
// already streams, so they need no firmware support and never touch storage.
// ---------------------------------------------------------------------------

// The receiver release this gate release is paired with.
const C5_PAIRED_VERSION = "1.3.1";
const C5_CHECK_MS = 6000;

// frames: c5Rssi messages collected over `seconds`; update: /api/c5/update;
// pilots: config c5Pilots. Returns [{ key, status: pass|warn|fail|skip, detail }].
function evaluateC5Checks(frames, update, pilots, seconds) {
  const results = [];
  const add = (key, status, detail) => results.push({ key, status, detail });
  const first = frames[0];
  const last = frames[frames.length - 1];
  if (!last) {
    add("connected", "fail", "No receiver telemetry arrived from the gate");
    return results;
  }
  if (last.race) {
    add("race", "skip", "A race is running; stop it to run the checks");
    return results;
  }
  add("connected", last.on && last.started ? "pass" : "fail",
    last.on ? "The receiver is sending status" : "No status from the receiver: check its connection");
  // Older gate firmware doesn't send "hears"; only an explicit false fails.
  if (last.on && last.hears === false) {
    add("hears", "fail", "The receiver is sending but not hearing the gate's commands: power-cycle the gate, then check the S3 TX → C5 RX wire or the C5 firmware for this board");
  } else if (last.on && last.hears === true) {
    add("hears", "pass", "The receiver is hearing the gate's commands");
  }
  const c5 = (update && update.c5) || {};
  const version = c5.version || "";
  if (!version) add("version", "fail", "The receiver did not report a version");
  else if (version === C5_PAIRED_VERSION || (c5.board === "c5mkaio" && version === "1.3.0-serial.1")) add("version", "pass", `${version}${c5.board ? ` (${c5.board})` : ""}`);
  else add("version", "warn", `${version}${c5.board ? ` (${c5.board})` : ""}; this gate release is paired with ${C5_PAIRED_VERSION}`);
  add("tuning", last.ready ? "pass" : "fail", last.ready ? "Tuning ready" : "The receiver has not finished tuning");
  const racing = (pilots || []).filter((p) => p && p.race && p.frequency);
  add("slots", racing.length ? "pass" : "warn",
    racing.length ? `${racing.length} racing slot(s): ${racing.map((p) => p.frequency).join(", ")} MHz`
      : "No racing slots have a frequency set");
  const delta = (k) => (+last[k] || 0) - (+first[k] || 0);
  const samples = delta("samples");
  add("samples", frames.length > 1 && samples > 0 ? "pass" : "fail",
    `${samples} RSSI samples in ${seconds.toFixed(1)} s`);
  const gaps = delta("seqGaps"), drops = delta("queueDrops"), bad = delta("badRecords");
  add("link", gaps || drops || bad ? "warn" : "pass",
    `${gaps} sequence gaps, ${drops} dropped samples, ${bad} bad records during the check`);
  return results;
}

function renderCheckResults(list, results, labelOf) {
  const icons = { pass: "\u2713", warn: "!", fail: "\u2717", skip: "\u2013" };
  let fails = 0, warns = 0;
  const reportLines = [];
  const cells = results.map((r) => {
    const st = icons[r.status] ? r.status : "skip";
    if (st === "fail") fails++;
    else if (st === "warn") warns++;
    const label = labelOf(r.key);
    const detail = r.detail || "";
    reportLines.push(`[${st.toUpperCase().padEnd(4)}] ${label}${detail ? " \u2014 " + detail : ""}`);
    return `<div class="dx-st-cell st-${st}" title="${escapeHtml(detail)}">
      <div class="dx-st-cell-top"><span class="dx-st-name"><i class="dx-ic">${icons[st]}</i>${escapeHtml(label)}</span></div>
      ${detail ? `<div class="dx-st-cell-sub">${escapeHtml(detail)}</div>` : ""}</div>`;
  }).join("");
  list.innerHTML = `<div class="dx-st-grid dx-st-grid-wrap">${cells}</div>`;

  const tone = fails ? "bad" : warns ? "warn" : "ok";
  const lbl = fails ? `${fails} failed` : warns ? `${warns} warning` : `${results.length}/${results.length} passed`;
  const pill = document.getElementById("diagC5CheckPill");
  if (pill) {
    pill.dataset.checked = "1";
    pill.innerHTML = `<i class="rf-dot ${tone}"></i>${lbl}`;
  }
  const resPill = document.getElementById("diagC5ResPill");
  if (resPill) resPill.innerHTML = `<i class="rf-dot ${tone}"></i>${escapeHtml(lbl)}`;

  const copyBtn = document.getElementById("diagC5ResCopyBtn");
  if (copyBtn) {
    const fw = document.getElementById("dC5Fw")?.textContent || "";
    const serial = document.getElementById("dC5Serial")?.textContent || "";
    const report = [
      `FPVGate C5 Receiver Check (${new Date().toISOString()})`,
      fw && fw !== "\u2014" ? `C5 firmware: ${fw}` : null,
      /^C5MK-[0-9A-F]{12}$/.test(serial) ? `C5 Serial: ${serial}` : null,
      `Summary: ${lbl}`,
      "",
      ...reportLines,
    ].filter((x) => x !== null).join("\n");
    copyBtn.textContent = "Copy results";
    copyBtn.onclick = async () => {
      const ok = await copyC5Serial(report);
      copyBtn.textContent = ok ? "Copied \u2713" : "Copy failed";
      setTimeout(() => { copyBtn.textContent = "Copy results"; }, 1800);
    };
  }
  const card = document.getElementById("diagC5ResultsCard");
  if (card) card.hidden = false;
}

function runC5Checks() {
  const button = document.getElementById("runC5ChecksButton");
  const box = document.getElementById("c5CheckResults");
  const list = document.getElementById("c5CheckList");
  if (!eventSource) {
    box.style.display = "block";
    renderCheckResults(list, [{ key: "connected", status: "fail", detail: "This page is not connected to the gate's live updates; reload the page" }],
      (k) => i18n.t(`settings.diagnostics.c5_checks.${k}`));
    return;
  }
  const frames = [];
  const onFrame = (e) => {
    try {
      frames.push(JSON.parse(e.data));
    } catch (err) {
      // A malformed frame is skipped; the counters come from the others.
    }
  };
  button.disabled = true;
  button.textContent = i18n.t("settings.diagnostics.c5_running");
  box.style.display = "none";
  const resCard = document.getElementById("diagC5ResultsCard");
  if (resCard) resCard.hidden = true;
  const started = Date.now();
  eventSource.addEventListener("c5Rssi", onFrame);
  const getJson = (path) => fetch(path).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  Promise.all([getJson("/api/c5/update"), getJson("/config"), new Promise((r) => setTimeout(r, C5_CHECK_MS))])
    .then(([update, config]) => {
      eventSource.removeEventListener("c5Rssi", onFrame);
      const results = evaluateC5Checks(frames, update, config && config.c5Pilots, (Date.now() - started) / 1000);
      lastC5CheckResults = results;
      renderCheckResults(list, results, (k) => i18n.t(`settings.diagnostics.c5_checks.${k}`));
      box.style.display = "block";
    })
    .finally(() => {
      button.disabled = false;
      button.textContent = i18n.t("settings.diagnostics.c5_run");
    });
}

// ---------------------------------------------------------------------------
// Log download and the SD card log switch.
// ---------------------------------------------------------------------------

let lastSelfTestResults = null;
let lastC5CheckResults = null;

// One text file for a bug report: gate and receiver state, the last crash, the
// latest checks, then the log (from the SD card when saving is on, otherwise
// the recent lines kept in memory).
function buildLogText(d) {
  const out = [];
  const section = (title) => out.push("", `== ${title} ==`);
  const json = (value) => out.push(value ? JSON.stringify(value, null, 2) : "Not available");
  out.push("FPVGate log", `Downloaded: ${d.now}`, `Page: ${d.page}`, `Browser: ${d.browser}`);
  section("Gate");
  json(d.info);
  section("C5 receiver");
  json(d.c5);
  section("Last crash");
  if (d.core && d.core.present) json(d.core);
  else out.push(d.core ? `No crash dump stored (reset reason ${d.core.resetReason})` : "Not available");
  section("System self-test");
  if (d.selfTest && d.selfTest.length) {
    d.selfTest.forEach((t) => out.push(`${(t.status || (t.passed ? "pass" : "fail")).toUpperCase()}  ${t.name}${t.details ? `: ${t.details}` : ""}`));
  } else out.push("Not run on this page");
  section("C5 receiver checks");
  if (d.c5Checks && d.c5Checks.length) d.c5Checks.forEach((r) => out.push(`${r.status.toUpperCase()}  ${r.key}: ${r.detail}`));
  else out.push("Not run on this page");
  section("Log status");
  json(d.status);
  if (d.sdNow || d.sdOld) {
    if (d.sdOld) {
      section("SD card log, older file (log.1.txt)");
      out.push(d.sdOld.replace(/\n$/, ""));
    }
    section("SD card log (log.txt)");
    out.push((d.sdNow || "").replace(/\n$/, ""));
  } else {
    section("Recent log in memory (kept through a crash or restart, not a power loss)");
    if (d.recent && d.recent.text) out.push(d.recent.text.replace(/\n$/, ""));
    else {
      const lines = (d.recent && d.recent.logs) || [];
      if (lines.length) lines.forEach((l) => out.push(`[${l.timestamp}] ${l.message}`));
      else out.push("No lines");
    }
  }
  return out.join("\n") + "\n";
}

async function downloadGateLog() {
  const button = document.getElementById("downloadLogButton");
  if (button) button.disabled = true;
  const getJson = (path) => fetch(path).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  const getText = (path) => fetch(path).then((r) => (r.ok ? r.text() : "")).catch(() => "");
  try {
    const [info, c5, core, status, recentText] = await Promise.all([
      getJson("/api/system/info"), getJson("/api/c5/update"), getJson("/api/coredump/summary"),
      getJson("/api/log/status"), getText("/api/log/recent"),
    ]);
    // Firmware before rc.5 has no /api/log/recent; its /api/debuglog lines will do.
    const recent = recentText ? { text: recentText } : await getJson("/api/debuglog");
    let sdOld = "", sdNow = "";
    if (status && status.sdEnabled && status.fileBytes) {
      if (status.oldFileBytes) sdOld = await getText("/api/log/file?part=1");
      sdNow = await getText("/api/log/file?part=0");
    }
    const text = buildLogText({
      info, c5, core, status, recent, sdOld, sdNow,
      selfTest: lastSelfTestResults, c5Checks: lastC5CheckResults,
      browser: navigator.userAgent, page: location.href, now: new Date().toISOString(),
    });
    const board = (info && info.board) || "gate";
    const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
    link.download = `fpvgate-log-${board}-${stamp}.txt`;
    document.body.appendChild(link);
    link.click();
    setTimeout(() => { URL.revokeObjectURL(link.href); link.remove(); }, 1000);
  } finally {
    if (button) button.disabled = false;
  }
}

function describeLogStatus(s) {
  if (!s) return i18n.t("settings.diagnostics.log_status_unknown");
  const kb = (b) => `${Math.round((b || 0) / 1024)} KB`;
  let text;
  if (!s.sdAvailable) text = i18n.t("settings.diagnostics.log_status_no_sd");
  else if (!s.sdEnabled) text = i18n.t("settings.diagnostics.log_status_off");
  else {
    text = i18n.t("settings.diagnostics.log_status_on", { size: kb((s.fileBytes || 0) + (s.oldFileBytes || 0)) });
    if (s.lost) text += ` ${s.lost} bytes were lost before they could be saved.`;
    if (s.writeFailures) text += ` ${s.writeFailures} writes failed.`;
  }
  if (s.recoveredPrevious) text += ` ${i18n.t("settings.diagnostics.log_status_recovered")}`;
  return text;
}

function loadLogStatus() {
  const toggle = document.getElementById("sdLogToggle");
  const label = document.getElementById("sdLogStatus");
  if (!toggle || !label) return;
  fetch("/api/log/status")
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null)
    .then((s) => {
      toggle.checked = !!(s && s.sdEnabled);
      toggle.disabled = !(s && s.sdAvailable);
      label.textContent = describeLogStatus(s);
    });
}

function setSdLog(on) {
  const toggle = document.getElementById("sdLogToggle");
  fetch(`/api/log/sd?enabled=${on ? 1 : 0}`, { method: "POST" })
    .then((r) => r.json().catch(() => ({})).then((body) => {
      if (!r.ok) throw new Error(body.error || `HTTP ${r.status}`);
    }))
    .catch((e) => {
      if (toggle) toggle.checked = !on;
      alert(i18n.t("settings.diagnostics.log_switch_failed", { error: e.message }));
    })
    .finally(loadLogStatus);
}
