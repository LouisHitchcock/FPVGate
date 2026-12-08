// Receiver Tuning: real-time pilot channel spectrum and waterfall display.
// Lazy-loaded by settings-ui.js when opening Configuration -> Receiver Tuning.
// Reads live telemetry from C5UI's existing 125-second history buffer (or falls
// back to single-pilot RSSI on RX5808 / Novacore boards).

const RAMP_DARK = [
  [0.00, [14, 19, 32]],
  [0.18, [19, 44, 84]],
  [0.42, [27, 88, 156]],
  [0.68, [56, 178, 238]],
  [0.88, [175, 236, 255]],
  [1.00, [255, 255, 255]],
];

const RAMP_LIGHT = [
  [0.00, [232, 238, 248]],
  [0.20, [165, 200, 245]],
  [0.45, [76, 138, 230]],
  [0.70, [48, 86, 200]],
  [0.88, [124, 58, 237]],
  [1.00, [190, 24, 93]],
];

function sampleRamp(t, dark) {
  const stops = dark ? RAMP_DARK : RAMP_LIGHT;
  const x = Math.max(0, Math.min(1, t));
  for (let i = 1; i < stops.length; i++) {
    if (x <= stops[i][0]) {
      const [t0, c0] = stops[i - 1], [t1, c1] = stops[i];
      const u = (x - t0) / Math.max(1e-6, t1 - t0);
      return [
        Math.round(c0[0] + (c1[0] - c0[0]) * u),
        Math.round(c0[1] + (c1[1] - c0[1]) * u),
        Math.round(c0[2] + (c1[2] - c0[2]) * u),
      ];
    }
  }
  return stops[stops.length - 1][1];
}

function lowerBound(arr, target) {
  let lo = 0, hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (arr[mid] < target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function hexRgba(hex, alpha) {
  if (!hex || !/^#[0-9a-fA-F]{6}$/.test(hex)) return `rgba(199,146,234,${alpha})`;
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
}

function isDarkTheme(modal) {
  const bg = getComputedStyle(modal || document.documentElement).getPropertyValue("--cfg-panel").trim() || "#263238";
  const c = document.createElement("canvas").getContext("2d");
  c.fillStyle = bg;
  const s = c.fillStyle;
  const rgb = s.startsWith("#")
    ? s.slice(1).match(/../g).map(v => parseInt(v, 16) / 255)
    : (s.match(/[\d.]+/g) || [38, 50, 56]).slice(0, 3).map(v => Number(v) / 255);
  return (rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722) < 0.35;
}

function themeTokens(modal) {
  const cs = getComputedStyle(modal || document.documentElement);
  const g = (k, fb) => cs.getPropertyValue(k).trim() || fb;
  const dark = isDarkTheme(modal);
  return {
    dark,
    panel: g("--cfg-panel", dark ? "#26293b" : "#ffffff"),
    field: g("--cfg-field", dark ? "#181f2a" : "#f0f3f5"),
    strong: g("--cfg-strong", dark ? "#f1f5f7" : "#172329"),
    muted: g("--cfg-muted", dark ? "#95a5c6" : "#51626f"),
    accent: g("--cfg-accent", dark ? "#c792ea" : "#00796b"),
    divider: g("--cfg-divider", dark ? "rgba(255,255,255,0.09)" : "rgba(0,0,0,0.1)"),
    signal: dark ? "#4cc9f0" : "#0284c7",
    peak: dark ? "#f7b32b" : "#d97706",
    grid: dark ? "rgba(255,255,255,0.06)" : "rgba(0,0,0,0.07)",
    hairline: dark ? "rgba(8,11,18,0.65)" : "rgba(255,255,255,0.7)",
  };
}

// Convert RSSI (0..255) to a smooth relative dB-above-floor reading matching the
// C5MK dashboard's -10..50 dB scale (approx 0.22 dB per 0..255 step).
function rssiToDb(val, floor) {
  return (val - floor) * 0.22;
}

export function mountReceiverTuning(host) {
  let active = false;
  let rafId = 0;
  let viewMode = "rssi"; // "rssi" | "db"
  let peakHold = true;
  let showThresholds = false;
  let historyS = 10;
  let pausedAt = null;
  let clearedAfter = 0;
  let inspectedSlot = null;
  let peaks = new Map();       // slot -> peak RSSI (0..255)
  let singleHist = { t: [], v: [] };
  let singleTimer = null;
  let wfColumns = [];          // hitboxes for waterfall column inspection
  let specDots = [];           // hitboxes for spectrum dots

  host.innerHTML = `
    <div class="rt-root">
      <div class="rt-head-bar">
        <div class="rt-live-pill" id="rtLivePill">
          <span class="rt-dot" id="rtLiveDot"></span>
          <span id="rtLiveText">Waiting for receiver data…</span>
        </div>
        <div class="rt-gain-ctl" id="rtGainWrap">
          <span class="rt-ctl-lbl">Gain</span>
          <span class="c5b-stepper">
            <button type="button" class="c5b-step-btn" data-rt-gain="-1" aria-label="Decrease gain">−</button>
            <input type="number" id="rtGainInput" class="c5b-gain-val" min="0" max="89" value="30" aria-label="C5 receiver gain" />
            <button type="button" class="c5b-step-btn" data-rt-gain="1" aria-label="Increase gain">+</button>
          </span>
        </div>
      </div>

      <section class="rt-card">
        <div class="rt-card-head">
          <div class="rt-card-title">
            <h4>Live signals</h4>
            <span class="rt-eyebrow">Your pilot channels, in real time</span>
          </div>
          <div class="rt-controls">
            <label class="rt-inline-sel">
              <span>View</span>
              <select id="rtViewMode" aria-label="Signal view">
                <option value="rssi" selected>Live pilot channels (RSSI)</option>
                <option value="db">Live pilot channels (dB above floor)</option>
              </select>
            </label>
            <label class="rt-chk"><input type="checkbox" class="cfg-checkbox" id="rtPeakHold" checked /> Peak hold</label>
            <label class="rt-chk"><input type="checkbox" class="cfg-checkbox" id="rtShowTh" /> Thresholds</label>
            <button type="button" class="rt-btn" id="rtClearPeaks">Clear peaks</button>
          </div>
        </div>
        <div class="rt-legend">
          <span><i class="rt-leg-line rt-leg-sig"></i> Latest signal</span>
          <span><i class="rt-leg-line rt-leg-peak"></i> Peak hold</span>
          <span class="rt-leg-meta" id="rtSpecMeta"></span>
        </div>
        <div class="rt-canvas-wrap rt-spec-wrap">
          <canvas id="rtSpecCanvas"></canvas>
        </div>
        <div class="rt-strongest" id="rtStrongest">Strongest: —</div>
      </section>

      <section class="rt-card">
        <div class="rt-card-head">
          <div class="rt-card-title">
            <h4>Waterfall</h4>
          </div>
          <div class="rt-controls">
            <label class="rt-inline-sel">
              <span>History</span>
              <select id="rtHistory" aria-label="Waterfall history">
                <option value="10" selected>10 s</option>
                <option value="30">30 s</option>
                <option value="60">60 s</option>
                <option value="120">120 s</option>
              </select>
            </label>
            <button type="button" class="rt-btn" id="rtPauseBtn">Pause</button>
            <button type="button" class="rt-btn" id="rtClearWf">Clear</button>
          </div>
        </div>
        <div class="rt-canvas-wrap rt-wf-wrap">
          <canvas id="rtWfCanvas"></canvas>
        </div>
        <div class="rt-inspect" id="rtInspect" hidden></div>
        <div class="rt-caption">Newest at top · highest signal per slice · tap a channel to inspect.</div>
      </section>
    </div>
  `;

  const $ = id => host.querySelector("#" + id);
  const specCanvas = $("rtSpecCanvas");
  const wfCanvas = $("rtWfCanvas");
  const liveDot = $("rtLiveDot");
  const liveText = $("rtLiveText");
  const gainWrap = $("rtGainWrap");
  const gainInput = $("rtGainInput");
  const specMeta = $("rtSpecMeta");
  const strongestEl = $("rtStrongest");
  const inspectEl = $("rtInspect");
  const pauseBtn = $("rtPauseBtn");

  const isC5 = () => document.getElementById("receiverRadio")?.value === "2" && typeof C5UI !== "undefined";

  function syncGainUi() {
    const c5 = isC5();
    gainWrap.hidden = !c5;
    if (!c5) return;
    const st = C5UI.getState();
    if (document.activeElement !== gainInput) gainInput.value = String(st.gain);
    const dis = !!st.live.race;
    gainInput.disabled = dis;
    host.querySelectorAll("[data-rt-gain]").forEach(b => { b.disabled = dis; });
  }

  // Event wiring
  $("rtViewMode").addEventListener("change", e => { viewMode = e.target.value; });
  $("rtPeakHold").addEventListener("change", e => { peakHold = e.target.checked; });
  $("rtShowTh").addEventListener("change", e => { showThresholds = e.target.checked; });
  $("rtClearPeaks").addEventListener("click", () => { peaks.clear(); });
  $("rtHistory").addEventListener("change", e => { historyS = +e.target.value || 10; });
  pauseBtn.addEventListener("click", () => {
    const nowS = performance.now() / 1000;
    pausedAt = pausedAt === null ? nowS : null;
    pauseBtn.textContent = pausedAt === null ? "Pause" : "Resume";
    pauseBtn.classList.toggle("rt-btn-active", pausedAt !== null);
  });
  $("rtClearWf").addEventListener("click", () => {
    clearedAfter = performance.now() / 1000;
    peaks.clear();
  });
  gainInput.addEventListener("change", () => {
    if (isC5()) C5UI.setGain(+gainInput.value);
  });
  host.querySelectorAll("[data-rt-gain]").forEach(btn => {
    btn.addEventListener("click", () => {
      if (isC5()) C5UI.setGain(C5UI.getGain() + +btn.dataset.rtGain);
    });
  });

  function selectSlot(slot) {
    inspectedSlot = inspectedSlot === slot ? null : slot;
  }

  wfCanvas.addEventListener("click", e => {
    const rect = wfCanvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const hit = wfColumns.find(c => x >= c.x && x <= c.x + c.w);
    if (hit) selectSlot(hit.slot);
  });

  specCanvas.addEventListener("click", e => {
    const rect = specCanvas.getBoundingClientRect();
    const x = e.clientX - rect.left, y = e.clientY - rect.top;
    let best = null, bestD = 26;
    for (const d of specDots) {
      const dist = Math.hypot(x - d.x, y - d.y);
      if (dist < bestD) { bestD = dist; best = d; }
    }
    if (best) selectSlot(best.slot);
  });

  inspectEl.addEventListener("click", e => {
    const btn = e.target.closest("[data-rt-cal]");
    if (!btn) return;
    const slot = +btn.dataset.rtCal;
    if (typeof C5UI !== "undefined" && C5UI.focusSlot) C5UI.focusSlot(slot);
    if (typeof closeSettingsModal === "function") closeSettingsModal();
    document.getElementById("nav-link-calib")?.click();
  });

  // Fallback sampler for non-C5 single-pilot gates
  function sampleSinglePilot() {
    if (isC5()) return;
    const val = Number(window.currentRssi);
    if (!Number.isFinite(val)) return;
    const t = performance.now() / 1000;
    singleHist.t.push(t);
    singleHist.v.push(val);
    if (singleHist.t[0] < t - 125) {
      const n = lowerBound(singleHist.t, t - 120);
      singleHist.t.splice(0, n);
      singleHist.v.splice(0, n);
    }
  }

  function getChannels(nowS) {
    if (isC5()) {
      const h = C5UI.getHistory();
      const list = [];
      for (let i = 0; i < h.pilots.length; i++) {
        const p = h.pilots[i];
        if (!p.freq) continue;
        const series = h.hist[i];
        const latest = series.v.length ? series.v[series.v.length - 1] : null;
        // 15th percentile over last 10s as quiet noise floor
        let floor = latest ?? 30;
        if (series.t.length) {
          const i0 = lowerBound(series.t, Math.max(clearedAfter, nowS - 10));
          const slice = series.v.slice(i0);
          if (slice.length) {
            slice.sort((a, b) => a - b);
            floor = slice[Math.floor(slice.length * 0.15)];
          }
        }
        if (series.t.length) {
          const j0 = lowerBound(series.t, Math.max(clearedAfter, nowS - historyS));
          let hiV = peaks.has(i) ? peaks.get(i) : -Infinity;
          for (let j = j0; j < series.v.length; j++) if (series.v[j] > hiV) hiV = series.v[j];
          if (hiV > -Infinity) peaks.set(i, hiV);
        } else if (latest !== null) {
          const prev = peaks.get(i);
          if (prev == null || latest > prev) peaks.set(i, latest);
        }
        const peak = peaks.has(i) ? peaks.get(i) : (latest ?? 0);
        list.push({
          slot: i,
          freq: p.freq,
          channel: h.channelName(p.freq, p.bandIndex),
          name: p.name || `Slot ${i + 1}`,
          color: h.colorOf(i),
          enter: p.enter,
          exit: p.exit,
          race: p.race,
          inside: !!(h.live.inside && h.live.inside[i]),
          latest,
          peak,
          floor,
          series,
        });
      }
      list.sort((a, b) => a.freq - b.freq || a.slot - b.slot);
      return {
        channels: list,
        online: !!h.live.on && (nowS - (h.live.at || 0) < 4),
        race: !!h.live.race,
        single: false,
      };
    }

    // Single-pilot fallback
    const freqText = document.getElementById("freqOutput")?.textContent || "";
    const m = freqText.match(/(\d{4})/);
    const freq = m ? +m[1] : 5658;
    const chCode = freqText.split(/\s+/)[0] || "CH";
    const latest = singleHist.v.length ? singleHist.v[singleHist.v.length - 1] : null;
    let floor = latest ?? 40;
    if (singleHist.t.length) {
      const i0 = lowerBound(singleHist.t, Math.max(clearedAfter, nowS - 10));
      const slice = singleHist.v.slice(i0).sort((a, b) => a - b);
      if (slice.length) floor = slice[Math.floor(slice.length * 0.15)];
    }
    if (latest !== null) {
      const prev = peaks.get(0);
      if (prev == null || latest > prev) peaks.set(0, latest);
    }
    return {
      channels: [{
        slot: 0,
        freq,
        channel: chCode,
        name: document.getElementById("pname")?.value || "Pilot 1",
        color: document.getElementById("pilotColor")?.value || "#4cc9f0",
        enter: +(document.getElementById("enterRssi")?.value || 120),
        exit: +(document.getElementById("exitRssi")?.value || 100),
        race: true,
        inside: false,
        latest,
        peak: peaks.get(0) ?? (latest ?? 0),
        floor,
        series: singleHist,
      }],
      online: latest !== null,
      race: false,
      single: true,
    };
  }

  function resizeCanvas(canvas, cssH) {
    const rect = canvas.parentElement.getBoundingClientRect();
    const w = Math.max(240, Math.floor(rect.width));
    const h = cssH;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      canvas.style.width = w + "px";
      canvas.style.height = h + "px";
    }
    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, w, h };
  }

  function drawSpectrum(state, tok) {
    const estW = specCanvas.parentElement.getBoundingClientRect().width;
    const { ctx, w, h } = resizeCanvas(specCanvas, estW < 460 ? 152 : 172);
    const padL = 40, padR = 14, padT = 20, padB = 28;
    const pw = Math.max(40, w - padL - padR);
    const ph = Math.max(40, h - padT - padB);

    ctx.fillStyle = tok.field;
    ctx.fillRect(0, 0, w, h);

    const chs = state.channels;
    const isDb = viewMode === "db";
    const yMin = isDb ? -10 : 0;
    const yMax = isDb ? 50 : 255;
    const yTicks = isDb ? [-10, 2, 14, 26, 38, 50] : [0, 50, 100, 150, 200, 255];

    const freqs = chs.map(c => c.freq);
    let fMin = freqs.length ? Math.min(...freqs) - 15 : 5643;
    let fMax = freqs.length ? Math.max(...freqs) + 15 : 5917;
    if (fMax - fMin < 80) { const mid = (fMin + fMax) / 2; fMin = mid - 40; fMax = mid + 40; }

    const X = f => padL + ((f - fMin) / (fMax - fMin)) * pw;
    const Y = v => padT + ph - ((Math.max(yMin, Math.min(yMax, v)) - yMin) / (yMax - yMin)) * ph;

    // Horizontal grid & Y labels
    ctx.font = "11px system-ui, -apple-system, sans-serif";
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    for (const tv of yTicks) {
      const y = Math.round(Y(tv)) + 0.5;
      ctx.strokeStyle = tok.grid;
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(padL + pw, y); ctx.stroke();
      ctx.fillStyle = tok.muted;
      ctx.fillText(String(tv), padL - 7, y);
    }
    ctx.textAlign = "right";
    ctx.fillStyle = tok.muted;
    ctx.fillText(isDb ? "dB" : "RSSI", padL - 7, 9);

    // Vertical grid & MHz labels
    const xTickCount = w < 460 ? 4 : 7;
    ctx.textBaseline = "top";
    for (let i = 0; i <= xTickCount; i++) {
      const f = Math.round(fMin + ((fMax - fMin) * i) / xTickCount);
      const x = Math.round(X(f)) + 0.5;
      ctx.strokeStyle = tok.grid;
      ctx.beginPath(); ctx.moveTo(x, padT); ctx.lineTo(x, padT + ph); ctx.stroke();
      ctx.fillStyle = tok.muted;
      ctx.textAlign = i === 0 ? "left" : i === xTickCount ? "right" : "center";
      ctx.fillText(String(f), x, padT + ph + 7);
    }
    ctx.textAlign = "right";
    ctx.fillText("MHz", padL + pw, padT + ph + 18);

    // Border frame
    ctx.strokeStyle = tok.divider;
    ctx.strokeRect(padL + 0.5, padT + 0.5, pw, ph);

    specDots = [];
    if (!chs.length) {
      ctx.fillStyle = tok.muted;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(pw < 340 ? "No pilot channels tuned" : "No pilot channels tuned — assign channels in Pilot & channel.", padL + pw / 2, padT + ph / 2);
      return;
    }

    const valOf = c => (c.latest == null ? yMin : (isDb ? rssiToDb(c.latest, c.floor) : c.latest));
    const peakOf = c => (isDb ? rssiToDb(c.peak, c.floor) : c.peak);

    // Optional threshold markers
    if (showThresholds && !isDb) {
      for (const c of chs) {
        const x = X(c.freq);
        const ye = Y(c.enter), yx = Y(c.exit);
        ctx.strokeStyle = hexRgba(c.color, 0.55);
        ctx.lineWidth = 1.5;
        ctx.setLineDash([3, 3]);
        ctx.beginPath(); ctx.moveTo(x - 12, ye); ctx.lineTo(x + 12, ye); ctx.stroke();
        ctx.strokeStyle = hexRgba(c.color, 0.3);
        ctx.beginPath(); ctx.moveTo(x - 10, yx); ctx.lineTo(x + 10, yx); ctx.stroke();
        ctx.setLineDash([]);
      }
    }

    // Peak hold dashed line
    if (peakHold && chs.length > 0) {
      ctx.strokeStyle = tok.peak;
      ctx.lineWidth = 1.5;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      chs.forEach((c, idx) => {
        const x = X(c.freq), y = Y(peakOf(c));
        if (idx === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Latest signal solid line
    ctx.strokeStyle = tok.signal;
    ctx.lineWidth = 2;
    ctx.beginPath();
    chs.forEach((c, idx) => {
      const x = X(c.freq), y = Y(valOf(c));
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // Channel dots + channel tags
    for (const c of chs) {
      const x = X(c.freq), y = Y(valOf(c));
      const sel = inspectedSlot === c.slot;
      specDots.push({ slot: c.slot, x, y });
      if (sel) {
        ctx.beginPath();
        ctx.arc(x, y, 8, 0, Math.PI * 2);
        ctx.fillStyle = hexRgba(c.color, 0.25);
        ctx.fill();
      }
      ctx.beginPath();
      ctx.arc(x, y, sel ? 5 : 3.8, 0, Math.PI * 2);
      ctx.fillStyle = c.color;
      ctx.fill();
      ctx.lineWidth = 1.2;
      ctx.strokeStyle = tok.field;
      ctx.stroke();
    }
  }

  function drawWaterfall(state, nowS, tok) {
    const estW = wfCanvas.parentElement.getBoundingClientRect().width;
    const { ctx, w, h } = resizeCanvas(wfCanvas, estW < 460 ? 176 : 204);
    const padL = 40, padR = 44, padT = 8, padB = 26;
    const pw = Math.max(40, w - padL - padR);
    const ph = Math.max(60, h - padT - padB);

    ctx.fillStyle = tok.field;
    ctx.fillRect(0, 0, w, h);

    const chs = state.channels;
    const refT = pausedAt ?? nowS;
    const isDb = viewMode === "db";
    const lo = isDb ? -5 : 15;
    const hi = isDb ? 40 : 220;

    // Left time axis
    ctx.font = "11px system-ui, -apple-system, sans-serif";
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    const steps = 5;
    for (let i = 0; i <= steps; i++) {
      const frac = i / steps;
      const y = padT + frac * ph;
      const sec = Math.round(frac * historyS);
      ctx.fillStyle = tok.muted;
      ctx.fillText(sec === 0 ? "0 s" : `-${sec} s`, padL - 7, y);
    }

    // Waterfall body
    wfColumns = [];
    if (!chs.length) {
      ctx.fillStyle = tok.muted;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("No active pilot channels.", padL + pw / 2, padT + ph / 2);
    } else {
      const colW = pw / chs.length;
      const rows = Math.max(40, Math.min(120, Math.floor(ph / 2)));
      const rowH = ph / rows;

      for (let ci = 0; ci < chs.length; ci++) {
        const c = chs[ci];
        const x0 = padL + ci * colW;
        wfColumns.push({ slot: c.slot, x: x0, w: colW });
        const ts = c.series.t, vs = c.series.v;
        const tOldest = Math.max(clearedAfter, refT - historyS);

        // Slice-by-slice max (newest at row 0 = top)
        for (let r = 0; r < rows; r++) {
          const tTop = refT - (r / rows) * historyS;
          const tBot = refT - ((r + 1) / rows) * historyS;
          if (tTop < tOldest || !ts.length) {
            ctx.fillStyle = tok.dark ? "#131722" : "#e9eef5";
            ctx.fillRect(x0, padT + r * rowH, colW - 1, Math.ceil(rowH));
            continue;
          }
          const iEnd = lowerBound(ts, tTop);
          const iStart = lowerBound(ts, Math.max(tOldest, tBot));
          let maxV = null;
          if (iStart < iEnd) {
            for (let k = iStart; k < iEnd; k++) {
              if (maxV === null || vs[k] > maxV) maxV = vs[k];
            }
          } else if (iStart > 0 && ts[iStart - 1] >= tOldest && (tTop - ts[iStart - 1]) < 0.6) {
            maxV = vs[iStart - 1];
          }
          if (maxV === null) {
            ctx.fillStyle = tok.dark ? "#131722" : "#e9eef5";
          } else {
            const metric = isDb ? rssiToDb(maxV, c.floor) : maxV;
            const norm = (metric - lo) / (hi - lo);
            const [cr, cg, cb] = sampleRamp(norm, tok.dark);
            ctx.fillStyle = `rgb(${cr},${cg},${cb})`;
          }
          ctx.fillRect(x0, padT + r * rowH, Math.max(1, colW - 1), Math.ceil(rowH));
        }

        // Column separator
        if (ci > 0) {
          ctx.fillStyle = tok.hairline;
          ctx.fillRect(Math.floor(x0) - 1, padT, 1, ph);
        }

        // Selected column highlight
        if (inspectedSlot === c.slot) {
          ctx.strokeStyle = c.color;
          ctx.lineWidth = 2;
          ctx.strokeRect(x0 + 1, padT + 1, Math.max(2, colW - 3), ph - 2);
        }

        // Bottom channel label with color square
        const cx = x0 + colW / 2;
        const ly = padT + ph + 14;
        const compactLbl = colW < 38;
        ctx.font = compactLbl ? "600 10px system-ui, -apple-system, sans-serif" : "600 11px system-ui, -apple-system, sans-serif";
        const lbl = c.channel;
        const tw = ctx.measureText(lbl).width;
        const boxW = compactLbl ? 5 : 7;
        const gap = compactLbl ? 3 : 4;
        const startX = cx - (tw + boxW + gap) / 2;
        ctx.fillStyle = c.color;
        ctx.fillRect(startX, ly - boxW / 2, boxW, boxW);
        ctx.fillStyle = inspectedSlot === c.slot ? tok.strong : tok.muted;
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        ctx.fillText(lbl, startX + boxW + gap, ly);
      }
    }

    // Right color scale bar
    const barX = padL + pw + 10;
    const barW = 8;
    for (let y = 0; y < ph; y++) {
      const norm = 1 - y / Math.max(1, ph - 1);
      const [cr, cg, cb] = sampleRamp(norm, tok.dark);
      ctx.fillStyle = `rgb(${cr},${cg},${cb})`;
      ctx.fillRect(barX, padT + y, barW, 1.5);
    }
    ctx.font = "10px system-ui, -apple-system, sans-serif";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillStyle = tok.muted;
    const scaleTicks = isDb ? [40, 30, 20, 10, 0] : [220, 160, 100, 50, 15];
    for (const sv of scaleTicks) {
      const norm = (sv - lo) / (hi - lo);
      const y = padT + (1 - norm) * ph;
      ctx.fillText(String(sv), barX + barW + 4, y);
    }
  }

  function updateReadouts(state) {
    const chs = state.channels;
    const isDb = viewMode === "db";
    liveDot.classList.toggle("on", state.online);
    if (state.single) {
      liveText.textContent = state.online
        ? "Live · Single-pilot receiver · timing continues"
        : "Waiting for single-pilot RSSI…";
    } else if (state.online) {
      liveText.textContent = `Live · ${chs.length} pilot channel${chs.length === 1 ? "" : "s"} · ${state.race ? "race active" : "timing continues"}`;
    } else {
      liveText.textContent = "Waiting for C5 receiver data…";
    }
    specMeta.textContent = state.single ? "" : `Gain ${C5UI.getGain()}`;

    // Strongest channel readout
    let best = null, bestMetric = -Infinity;
    for (const c of chs) {
      if (c.latest == null) continue;
      const m = isDb ? rssiToDb(c.latest, c.floor) : c.latest;
      if (m > bestMetric) { bestMetric = m; best = c; }
    }
    if (best) {
      const valStr = isDb ? `${bestMetric >= 0 ? "+" : ""}${bestMetric.toFixed(1)} dB` : `${Math.round(bestMetric)} RSSI`;
      strongestEl.textContent = `Strongest: ${best.freq} MHz (${best.channel} · ${best.name}) · ${valStr}`;
    } else {
      strongestEl.textContent = "Strongest: —";
    }

    // Inspected channel strip
    const sel = chs.find(c => c.slot === inspectedSlot);
    if (!sel) {
      inspectEl.hidden = true;
      return;
    }
    inspectEl.hidden = false;
    inspectEl.style.background = hexRgba(sel.color, 0.11);
    const curVal = sel.latest == null ? "—" : isDb
      ? `${rssiToDb(sel.latest, sel.floor).toFixed(1)} dB (${Math.round(sel.latest)})`
      : `${Math.round(sel.latest)} RSSI`;
    const pkVal = isDb ? `${rssiToDb(sel.peak, sel.floor).toFixed(1)} dB` : `${Math.round(sel.peak)}`;
    inspectEl.innerHTML = `
      <div class="rt-insp-main">
        <span class="rt-insp-dot" style="background:${sel.color}"></span>
        <strong>${sel.channel} · ${sel.freq} MHz</strong>
        <span class="rt-insp-name">${sel.name}</span>
        <span class="rt-insp-stat">Now: <b>${curVal}</b></span>
        <span class="rt-insp-stat">Peak: <b>${pkVal}</b></span>
        <span class="rt-insp-stat">Floor: <b>${Math.round(sel.floor)}</b></span>
        <span class="rt-insp-stat">Enter/Exit: <b>${sel.enter} / ${sel.exit}</b></span>
      </div>
      ${state.single ? "" : `<button type="button" class="rt-btn" data-rt-cal="${sel.slot}">Tune in Calibration →</button>`}
    `;
  }

  let lastDraw = 0;
  function tick(ts) {
    if (!active) { rafId = 0; return; }
    rafId = requestAnimationFrame(tick);
    if (ts - lastDraw < 65) return; // ~15 fps: crisp waterfall, tiny CPU
    lastDraw = ts;
    const nowS = performance.now() / 1000;
    const state = getChannels(nowS);
    const modal = host.closest("#settingsModal") || document.documentElement;
    const tok = themeTokens(modal);
    syncGainUi();
    drawSpectrum(state, tok);
    drawWaterfall(state, nowS, tok);
    updateReadouts(state);
  }

  const unsubC5 = typeof C5UI !== "undefined" && C5UI.subscribe ? C5UI.subscribe(() => { if (active) syncGainUi(); }) : () => {};

  function setActive(on) {
    active = !!on;
    if (active) {
      if (!singleTimer) singleTimer = setInterval(sampleSinglePilot, 100);
      syncGainUi();
      if (!rafId) rafId = requestAnimationFrame(tick);
    } else {
      if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
      if (singleTimer) { clearInterval(singleTimer); singleTimer = null; }
    }
  }

  function destroy() {
    setActive(false);
    unsubC5();
    host.innerHTML = "";
  }

  return { setActive, destroy };
}
