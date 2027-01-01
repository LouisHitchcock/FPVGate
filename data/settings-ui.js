/* Configuration presentation layer. Move the original controls; keep their IDs,
 * listeners, values and device handlers. No configuration is written on setup. */
const SettingsUI = (() => {
  const $ = id => document.getElementById(id);
  const sections = [
    ['general','race','Race & timing','Race setup'], ['pilot','pilot','Pilot & channel','Race setup'],
    ['audio','audio','Audio & announcer','Race setup'], ['tracks','tracks','Tracks','Race setup'],
    ['system','hardware','Receiver & battery','Device'], ['wifi','connections','Connections','Device'],
    ['elrs','elrs','Radio control (ELRS)','Device'], ['led','lighting','LEDs & gate control','Device'],
    ['ui','ui','User Interface','Interface'], ['osd','overlays','Streaming & overlays','Interface'],
    ['tuning','tuning','Receiver Tuning','Maintenance'], ['maintenance','maintenance','Firmware & backup','Maintenance'], ['diagnostics','diagnostics','Diagnostics','Maintenance']
  ];
  const aliases = { webhooks:'wifi', race:'general', hardware:'system', connections:'wifi', lighting:'led', display:'osd' };
  let modal, content, categorySelect, status, previousFocus, active = 'general', timer, c5El, c5Group, singlePilotGroup, c5Board, renderC5Board, tuningHost, tuningApi, tuningLoading = false, ledPreviewApi = null, diagMonitorApi = null;
  const proxies = [];
  let saveSequence=0;
  const tr = (key, fallback) => {
    if (typeof i18n === 'undefined') return fallback;
    const value = i18n.t('settings.redesign.' + key);
    return value === 'settings.redesign.' + key ? fallback : value;
  };
  function text(node, key, fallback) {
    node.dataset.i18n = 'settings.redesign.' + key;
    node.textContent = tr(key, fallback);
    return node;
  }
  function element(tag, className) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    return node;
  }
  function group(title, key) {
    const node = element('section', 'cfg-group');
    const heading = text(element('h3'), key, title);
    heading.id = 'cfg-group-' + key;
    node.setAttribute('aria-labelledby', heading.id);
    node.append(heading);
    return node;
  }
  function block(source, key) {
    const heading = [...source.children].find(n => n.tagName === 'H3' && n.dataset.i18n === key);
    const nodes = [];
    if (!heading) return nodes;
    let next = heading.nextElementSibling;
    while (next && next.tagName !== 'H3') { const node = next; next = next.nextElementSibling; nodes.push(node); }
    heading.remove();
    return nodes;
  }
  function row(id) {
    const control = $(id);
    if (!control) throw new Error('Missing Configuration control: ' + id);
    const node = control.closest('.config-item') || control.closest('.switch').parentElement;
    const fragment = document.createDocumentFragment();
    const next = node.nextElementSibling;
    fragment.append(node);
    if (next && !next.querySelector('input, select, button') && next.tagName !== 'H3' &&
        /margin-left:\s*170px/.test(next.getAttribute('style') || '')) fragment.append(next);
    return fragment;
  }
  function contents(source) {
    [...source.children].filter(n => n.tagName === 'H2').forEach(n => n.remove());
    return [...source.children];
  }
  function add(page, title, key, nodes) {
    const box = group(title, key);
    box.append(...nodes);
    page.append(box);
    return box;
  }
  function addCollapsible(page, title, key, nodes, { subtitle = '', open = false, id = '', hidden = false, i18nKey = '' } = {}) {
    const details = element('details', 'cfg-group cfg-disclosure');
    if (id) details.id = id;
    if (open) details.open = true;
    if (hidden) details.hidden = true;
    const summary = element('summary', 'cfg-disclosure-head');
    const heading = element('span', 'cfg-disclosure-title');
    if (i18nKey) {
      heading.dataset.i18n = i18nKey;
      const translated = typeof i18n !== 'undefined' ? i18n.t(i18nKey) : i18nKey;
      heading.textContent = translated === i18nKey ? title : translated;
    } else {
      text(heading, key, title);
    }
    heading.id = 'cfg-group-' + key;
    summary.append(heading);
    if (subtitle) {
      const sub = element('span', 'cfg-disclosure-sub');
      sub.textContent = subtitle;
      summary.append(sub);
    }
    summary.append(element('span', 'cfg-disclosure-chev'));
    const body = element('div', 'cfg-disclosure-body');
    body.append(...nodes);
    details.append(summary, body);
    page.append(details);
    return details;
  }
  function enhanceRows(root) {
    root.querySelectorAll('.config-item').forEach(node => node.classList.add('cfg-row'));
    root.querySelectorAll('input[type="checkbox"]').forEach(input => {
      input.classList.remove('cfg-checkbox');
      input.setAttribute('role','switch');
      if (!input.id && input.dataset.evPref) input.id = 'cfg-event-' + input.dataset.evPref;
      if ([...(input.labels || [])].some(n=>n.textContent.trim()) || input.getAttribute('aria-label') || input.getAttribute('aria-labelledby')) return;
      const switchLabel = input.closest('.switch');
      const host = switchLabel?.parentElement;
      const copy = host && [...host.children].find(n => n !== switchLabel && !n.contains(input));
      if (copy) {
        if (!copy.id) copy.id = 'cfg-label-' + input.id;
        input.setAttribute('aria-labelledby', copy.id);
      }
    });
    root.querySelectorAll('input,select,textarea').forEach(input => {
      if (!input.id || [...(input.labels || [])].some(n=>n.textContent.trim()) || input.getAttribute('aria-label') || input.getAttribute('aria-labelledby')) return;
      const host = input.closest('.config-item');
      const label = host?.querySelector('label:not(.switch)');
      if (label) label.htmlFor = input.id;
    });
    root.querySelectorAll('.config-item').forEach(node => {
      const help = node.nextElementSibling;
      const input = node.querySelector('input,select,button');
      if (input && help && /margin-left:\s*170px/.test(help.getAttribute('style') || '')) {
        help.classList.add('cfg-help');
        if (!help.id) help.id = 'cfg-help-' + input.id;
        input.setAttribute('aria-describedby', [...new Set((input.getAttribute('aria-describedby') || '').split(' ').filter(Boolean).concat(help.id))].join(' '));
        help.classList.add('cfg-row-help');
        node.append(help);
      }
    });
  }
  function numeric(id) {
    const input = $(id);
    if (!input) return;
    input.type = 'number'; input.inputMode = 'decimal'; input.classList.add('cfg-number');
    const units={maxLaps:'',minLap:'s',novaStepMax:'',batteryVoltageDivider:':1',lowBatteryAlarmPerCell:'V / cell'};
    if(units[id]){
      const unit=element('small','cfg-unit');unit.textContent=units[id];
      if(input.parentElement&&input.parentElement.classList.contains('config-item')){
        const wrap=element('div','cfg-num');input.before(wrap);wrap.append(input,unit);
      }else{input.after(unit);}
    }
    input.addEventListener('input', event => {
      if (input.validity.valid) return;
      if (typeof saveTimeout !== 'undefined') clearTimeout(saveTimeout);
      event.stopImmediatePropagation();
    }, true);
  }
  function proxy(id, scale, unit) {
    const original = $(id);
    if (!original) return;
    const input = document.createElement('input');
    input.type = 'number'; input.inputMode = 'decimal'; input.id = id + 'Display';
    input.min = Number(original.min) * scale; input.max = Number(original.max) * scale;
    input.step = Number(original.step || 1) * scale; input.className = 'cfg-number';
    const label = modal.querySelector(`label[for="${id}"]`) || original.closest('.config-item')?.querySelector('label');
    if (label) label.htmlFor = input.id;
    if (original.getAttribute('aria-describedby')) input.setAttribute('aria-describedby', original.getAttribute('aria-describedby'));
    original.hidden = true;
    original.after(input);
    const suffix = element('small','cfg-unit'); suffix.textContent = unit; input.after(suffix);
    const state={original,input,scale,edit:0,pending:false};
    input.addEventListener('input', () => {
      state.edit++;state.pending=true;
      if (!input.checkValidity()) { if (typeof saveTimeout !== 'undefined') clearTimeout(saveTimeout); return; }
      original.value = String(Number(input.value) / scale);
      original.dispatchEvent(new Event('input',{bubbles:true}));
    });
    proxies.push(state);
  }
  function sync() {
    proxies.forEach(({original,input,scale,pending}) => {
      if (!pending && document.activeElement !== input) input.value = String(Number((Number(original.value) * scale).toFixed(3)));
    });
    const voice = $('settingsVoiceEnabled');
    if (voice && document.activeElement !== voice && typeof audioEnabled !== 'undefined') voice.checked = audioEnabled;
    if (c5Group && c5El) c5Group.hidden = c5El.style.display === 'none';
    if (singlePilotGroup && c5Board) {
      const isC5 = $('receiverRadio')?.value === '2' && typeof C5UI !== 'undefined';
      singlePilotGroup.hidden = isC5;
      c5Board.hidden = !isC5;
      if (isC5 && renderC5Board) renderC5Board();
    }
  }
  function syncTuning() {
    const on = !!(modal && modal.classList.contains('active') && active === 'tuning');
    if (on && tuningHost && !tuningApi && !tuningLoading) {
      tuningLoading = true;
      import('./receiver-tuning.js').then(mod => {
        tuningLoading = false;
        if (!tuningApi && tuningHost) tuningApi = mod.mountReceiverTuning(tuningHost);
        tuningApi?.setActive(!!(modal && modal.classList.contains('active') && active === 'tuning'));
      }).catch(err => {
        tuningLoading = false;
        if (tuningHost) tuningHost.innerHTML = '<p class="c5p-hint">Could not load Receiver Tuning view.</p>';
        console.error('[ReceiverTuning]', err);
      });
    } else if (tuningApi) {
      tuningApi.setActive(on);
    }
  }
  function buildC5PilotBoard(host) {
    if (typeof C5UI === 'undefined') return null;
    const hexRgba = (hex, a) => {
      if (!hex || !/^#[0-9a-fA-F]{6}$/.test(hex)) return 'rgba(199,146,234,' + a + ')';
      const n = parseInt(hex.slice(1), 16);
      return 'rgba(' + ((n >> 16) & 255) + ',' + ((n >> 8) & 255) + ',' + (n & 255) + ',' + a + ')';
    };
    const PRESET_FREQS = {
      r8: [5658,5695,5732,5769,5806,5843,5880,5917],
      imd6: [5658,5695,5760,5800,5880,5917,0,0],
      r4: [5658,5732,5843,5917,0,0,0,0],
    };
    host.innerHTML = `
      <div class="c5b-head-row">
        <span class="c5b-mode-pill" id="c5bModePill">ESP32-C5 Multi-Pilot</span>
        <span class="c5b-save-note" id="c5bSaveNote"></span>
      </div>
      <div class="c5b-toolbar">
        <div class="c5b-tb-group">
          <span class="c5b-lbl">Preset</span>
          <button type="button" class="c5b-chip" data-c5b-preset="r8">Raceband 8P</button>
          <button type="button" class="c5b-chip" data-c5b-preset="imd6">IMD6 (6P)</button>
          <button type="button" class="c5b-chip" data-c5b-preset="r4">4P Spaced</button>
        </div>
        <div class="c5b-tb-group">
          <span class="c5b-lbl">Band</span>
          <select id="c5bBand" class="c5b-sel-sm" aria-label="Fill band"></select>
          <button type="button" class="c5b-chip" id="c5bFill">Fill 1–8</button>
        </div>
        <button type="button" class="c5b-chip c5b-cal-jump" id="c5bCalJump">Calibrate RSSI →</button>
      </div>
      <div class="c5b-tbl">
        <div class="c5b-tbl-head">
          <span>#</span><span>Color</span><span>Pilot Name</span><span>Phonetic (TTS)</span><span>Channel</span><span>Enter / Exit</span><span class="c5b-col-r">Race</span>
        </div>
        <div class="c5b-rows" id="c5bRows"></div>
      </div>
      <div class="c5b-event-banner" id="c5bEventBanner" hidden>
        <span><strong>Event Mode is enabled.</strong> Heats in the Event tab temporarily load pilots into these slots while racing; standalone edits here apply outside events.</span>
        <button type="button" class="c5b-chip" id="c5bEventJump">Open Event →</button>
      </div>
    `;
    const rowsEl = host.querySelector('#c5bRows');
    const bandSel = host.querySelector('#c5bBand');
    const pillEl = host.querySelector('#c5bModePill');
    const saveEl = host.querySelector('#c5bSaveNote');
    const evBanner = host.querySelector('#c5bEventBanner');

    // Build 8 persistent rows once so typing never loses focus
    for (let i = 0; i < 8; i++) {
      const r = document.createElement('div');
      r.className = 'c5b-row';
      r.dataset.slot = String(i);
      r.innerHTML = `
        <span class="c5b-slot-num">${i + 1}</span>
        <input type="color" class="c5b-color" data-i="${i}" aria-label="Slot ${i + 1} color" />
        <input type="text" class="c5b-inp c5b-name" data-i="${i}" maxlength="20" placeholder="Unused slot" aria-label="Slot ${i + 1} pilot name" />
        <input type="text" class="c5b-inp c5b-phon" data-i="${i}" maxlength="20" placeholder="Same as name" aria-label="Slot ${i + 1} phonetic name" />
        <select class="c5b-sel c5b-freq" data-i="${i}" aria-label="Slot ${i + 1} channel"></select>
        <button type="button" class="c5b-th-pill" data-c5b-cal-slot="${i}" title="Tune thresholds in Calibration">—</button>
        <span class="c5b-race-cell"><input type="checkbox" role="switch" class="c5b-race" data-i="${i}" aria-label="Slot ${i + 1} count laps" /></span>
      `;
      rowsEl.append(r);
    }

    let bandsPopulated = false;
    function populateBands() {
      const bands = C5UI.getBandTables ? C5UI.getBandTables() : [];
      if (!bands.length || bandsPopulated) return;
      bandsPopulated = true;
      bandSel.innerHTML = bands.map(b => `<option value="${b.index}"${b.value === 'R' ? ' selected' : ''}>${b.label} · ${b.usable}/8</option>`).join('');
    }

    const lastFreqKey = Array(8).fill('');
    function render() {
      populateBands();
      const st = C5UI.getState();
      const racing = st.pilots.filter(p => p.freq && p.race).length;
      const tuned = st.pilots.filter(p => p.freq).length;
      pillEl.textContent = `ESP32-C5 Multi-Pilot · ${racing} racing / ${tuned} tuned`;
      saveEl.textContent = st.live.race ? 'Race active — channels locked' : ({ pending: 'Unsaved…', saving: 'Saving…', saved: 'Synced ✓', error: 'Save failed' }[st.saveState] || '');
      const locked = !!st.live.race;
      host.querySelectorAll('[data-c5b-preset],#c5bFill,#c5bBand').forEach(el => { el.disabled = locked; });

      // Highlight matching preset chip
      const curFreqs = st.pilots.map(p => p.freq);
      host.querySelectorAll('[data-c5b-preset]').forEach(btn => {
        const target = PRESET_FREQS[btn.dataset.c5bPreset];
        const match = target && target.every((f, idx) => f === curFreqs[idx]);
        btn.classList.toggle('c5b-chip-active', !!match);
      });

      st.pilots.forEach((p, i) => {
        const rowEl = rowsEl.children[i];
        const on = p.freq > 0;
        rowEl.classList.toggle('c5b-off', !on);
        rowEl.style.background = on ? hexRgba(p.color, 0.085) : '';
        const colInp = rowEl.querySelector('.c5b-color');
        const nameInp = rowEl.querySelector('.c5b-name');
        const phonInp = rowEl.querySelector('.c5b-phon');
        const freqSel = rowEl.querySelector('.c5b-freq');
        const thBtn = rowEl.querySelector('.c5b-th-pill');
        const raceChk = rowEl.querySelector('.c5b-race');

        if (document.activeElement !== colInp) colInp.value = p.color;
        nameInp.placeholder = on ? 'Pilot name' : 'Unused slot';
        if (document.activeElement !== nameInp) nameInp.value = p.name;
        if (document.activeElement !== phonInp) phonInp.value = p.phonetic;
        const fk = p.freq + ':' + p.bandIndex;
        if (lastFreqKey[i] !== fk && document.activeElement !== freqSel) {
          freqSel.innerHTML = C5UI.getFreqOptions(p.freq, p.bandIndex);
          lastFreqKey[i] = fk;
        }
        freqSel.disabled = locked;
        thBtn.textContent = on ? `${p.enter} / ${p.exit}` : '—';
        if (document.activeElement !== raceChk) raceChk.checked = p.race;
        raceChk.disabled = locked;
      });
      evBanner.hidden = !$('eventMode')?.checked;
    }

    // Interactions
    host.addEventListener('click', e => {
      const preset = e.target.closest('[data-c5b-preset]');
      if (preset) { C5UI.applyPreset(preset.dataset.c5bPreset); return; }
      if (e.target.closest('#c5bFill')) { C5UI.applyBand(+bandSel.value); return; }
      const calSlot = e.target.closest('[data-c5b-cal-slot]');
      if (calSlot) {
        C5UI.focusSlot(+calSlot.dataset.c5bCalSlot);
        closeSettingsModal();
        $('nav-link-calib')?.click();
        return;
      }
      if (e.target.closest('#c5bCalJump')) {
        closeSettingsModal();
        $('nav-link-calib')?.click();
        return;
      }
      if (e.target.closest('#c5bEventJump')) {
        closeSettingsModal();
        $('nav-link-event')?.click();
      }
    });

    host.addEventListener('change', e => {
      const t = e.target;
      const i = +t.dataset.i;
      if (!Number.isInteger(i)) return;
      if (t.classList.contains('c5b-freq')) {
        let f = t.value;
        if (f === 'custom') {
          const st = C5UI.getState();
          const v = parseInt(prompt(`Frequency in MHz (${st.minMhz}–${st.maxMhz}):`, st.pilots[i].freq || ''), 10);
          f = Number.isFinite(v) && v >= st.minMhz && v <= st.maxMhz ? v : st.pilots[i].freq;
          lastFreqKey[i] = '';
        }
        const bi = bandSel.value ? +bandSel.value : undefined;
        C5UI.setSlot(i, { freq: +f, bandIndex: Number.isInteger(bi) ? bi : undefined });
      } else if (t.classList.contains('c5b-name')) {
        C5UI.setSlot(i, { name: t.value });
      } else if (t.classList.contains('c5b-phon')) {
        C5UI.setSlot(i, { phonetic: t.value });
      } else if (t.classList.contains('c5b-race')) {
        C5UI.setSlot(i, { race: t.checked });
      }
    });

    host.addEventListener('input', e => {
      const t = e.target;
      if (t.classList.contains('c5b-color')) C5UI.setSlot(+t.dataset.i, { color: t.value });
    });

    C5UI.subscribe(() => { if (!host.hidden) render(); });
    return render;
  }
  function setupVoice() {
    const enable = $('EnableAudioButton'), disable = $('DisableAudioButton');
    if (!enable || !disable) return;
    enable.hidden = true; disable.hidden = true;
    const label = element('label','cfg-voice-toggle');
    label.htmlFor = 'settingsVoiceEnabled';
    label.append(text(element('span'),'voicePlayback','Voice playback'));
    const input = document.createElement('input'); input.type='checkbox'; input.id='settingsVoiceEnabled'; input.setAttribute('role','switch');
    input.addEventListener('change',()=>input.checked ? enableAudioLoop() : disableAudioLoop());
    label.append(input); enable.before(label);
  }
  function color(value) {
    const canvas = document.createElement('canvas').getContext('2d');
    canvas.fillStyle = value; const normalized = canvas.fillStyle;
    if (normalized[0] === '#') return normalized.slice(1).match(/../g).map(c=>parseInt(c,16));
    return (normalized.match(/[\d.]+/g)||[0,0,0]).slice(0,3).map(Number);
  }
  function luminance(rgb) {
    const c=rgb.map(v=>v/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4);
    return c[0]*.2126+c[1]*.7152+c[2]*.0722;
  }
  function ratio(a,b) { const x=luminance(a),y=luminance(b);return (Math.max(x,y)+.05)/(Math.min(x,y)+.05); }
  function accessible(foreground, background, minimum=4.5) {
    const fg=color(foreground),bg=color(background),target=ratio([0,0,0],bg)>ratio([255,255,255],bg)?[0,0,0]:[255,255,255];
    for(let i=0;i<=100;i++){const rgb=fg.map((v,k)=>Math.round(v+(target[k]-v)*i/100));if(ratio(rgb,bg)>=minimum)return `rgb(${rgb.join(',')})`;}
    return `rgb(${target.join(',')})`;
  }
  function theme() {
    const css=getComputedStyle(document.documentElement), get=(name,fallback)=>css.getPropertyValue(name).trim()||fallback;
    const panel=get('--background-color','#263238'),side=get('--bg-secondary','#37474f'),accent=get('--primary-color','#009688');
    const dark=luminance(color(panel))<.35;
    const strong=dark?'#f1f5f7':'#172329',muted=accessible(get('--secondary-color','#a3b5bf'),panel);
    const action=get('--primary-color-dark',accent),ink=ratio(color(action),[255,255,255])>=4.5?'#fff':'#172329';
    const values={'panel':panel,'side':side,'field':dark?'#17252c':'#f0f3f5','strong':strong,'body':accessible(get('--text-color',strong),panel),'muted':muted,'side-ink':accessible(get('--text-color',strong),side),'side-muted':accessible(get('--secondary-color',muted),side),'accent':accessible(accent,panel),'accent-fill':accent,'action':action,'action-ink':accessible(ink,action),'line':accessible(get('--border-color','#718995'),panel,3),'divider':dark?'#435861':'#cbd5da','button':dark?'#40545e':'#dbe4e9'};
    Object.entries(values).forEach(([key,value])=>modal.style.setProperty('--cfg-'+key,value));
  }
  function notice(message,error=false) {
    status.textContent=message;status.classList.toggle('cfg-error',error);
  }
  function valid() {
    const invalid=[...modal.querySelectorAll('input,select')].find(n=>!n.hidden&&!n.disabled&&n.type!=='file'&&!n.checkValidity());
    if (!invalid) return true;
    const page=invalid.closest('.settings-section'); if(page) switchSettingsSection(null,page.id.replace('settings-',''));
    for(let node=invalid.parentElement;node;node=node.parentElement)if(node.tagName==='DETAILS')node.open=true;
    invalid.reportValidity(); return false;
  }
  function hasOtherDialog() {
    return [...document.querySelectorAll('.modal,[role="dialog"]')].some(n=>n!==modal&&!modal.contains(n)&&!n.contains(modal)&&n.getClientRects().length);
  }
  function focusables() {
    return [...modal.querySelectorAll('button,a[href],input,select,textarea,summary,[tabindex="0"]')].filter(n=>!n.disabled&&!n.hidden&&n.getClientRects().length);
  }

  const LED_SWATCHES = ['#FF0000','#FF6A00','#FFD400','#00FF44','#00E5FF','#0080FF','#7A3CFF','#FF00FF','#FFFFFF'];
  const LED_PRESET_NAMES = ['Off','Solid Colour','Rainbow Wave','Color Fade','Fire','Ocean','Police','Strobe','Comet','Pilot Colour'];
  const C5_RESET_REASONS = {1:'Power-on',2:'External',3:'SW reset',4:'Panic',5:'Int WDT',6:'Task WDT',7:'WDT',8:'Deep sleep',9:'Brownout',10:'SDIO'};
  const escHtml = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const hexToRgb = hex => {
    const h = String(hex || '#0080FF').replace('#', '');
    if (h.length !== 6) return [0, 128, 255];
    return [parseInt(h.slice(0,2),16)||0, parseInt(h.slice(2,4),16)||0, parseInt(h.slice(4,6),16)||0];
  };
  const hsvToRgb = (h, s, v) => {
    h = ((h % 360) + 360) % 360;
    const c = v * s, x = c * (1 - Math.abs((h / 60) % 2 - 1)), m = v - c;
    const [r, g, b] = h < 60 ? [c,x,0] : h < 120 ? [x,c,0] : h < 180 ? [0,c,x] : h < 240 ? [0,x,c] : h < 300 ? [x,0,c] : [c,0,x];
    return [(r + m) * 255, (g + m) * 255, (b + m) * 255];
  };
  const fmtDur = sec => {
    sec = Math.max(0, Math.floor(Number(sec) || 0));
    const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
    return h ? (h + 'h ' + m + 'm') : m ? (m + 'm ' + s + 's') : (s + 's');
  };

  function setupLedPreview(page) {
    if (!page || page.querySelector('.led-preview-bar')) return null;
    const presetSel = $('ledPreset');
    const speedInp = $('ledSpeed');
    const brightInp = $('ledBrightness');
    const solidInp = $('ledSolidColor');
    const fadeInp = $('ledFadeColor');
    const strobeInp = $('ledStrobeColor');
    const manualInp = $('ledManualOverride');
    const countInp = $('ledCount');
    if (!presetSel) return null;

    // Subtitle matching refined mockup
    const h2 = page.querySelector('h2');
    if (h2 && !page.querySelector('.cfg-page-sub')) {
      const sub = element('p', 'cfg-page-sub');
      sub.textContent = "The gate's own LEDs, and what each LED controller does on race events.";
      h2.after(sub);
    }

    // Live LED strip preview (scales up to 24 visible segments)
    const bar = element('div', 'led-preview-bar');
    const strip = element('div', 'led-strip');
    strip.setAttribute('aria-label', 'Live LED strip preview');
    const dots = [];
    for (let i = 0; i < 24; i++) {
      const d = element('span', 'led-dot');
      strip.append(d);
      dots.push(d);
    }
    const meta = element('div', 'led-preview-meta');
    const summary = document.createElement('span');
    const boardNote = element('span', 'lx-boardnote');
    meta.append(summary, boardNote);
    bar.append(strip, meta);
    const subNode = page.querySelector('.cfg-page-sub') || h2;
    if (subNode) subNode.after(bar);
    else page.prepend(bar);

    // Quick colour swatches alongside each colour picker (zero white outlines)
    const SWATCHES = ['#ff2d55','#ff7a18','#ffd60a','#30d158','#00c7be','#0a84ff','#bf5af2','#ffffff'];
    [solidInp, fadeInp, strobeInp].forEach(inp => {
      if (!inp || inp.parentElement?.classList.contains('led-color-wrap')) return;
      const wrap = element('div', 'led-color-wrap');
      const hex = element('code', 'led-hex');
      const swRow = element('div', 'led-swatches');
      const syncSw = () => {
        const cur = (inp.value || '').toLowerCase();
        hex.textContent = cur.toUpperCase();
        swRow.querySelectorAll('.led-swatch').forEach(b => {
          b.setAttribute('aria-pressed', b.dataset.sw === cur ? 'true' : 'false');
        });
      };
      SWATCHES.forEach(c => {
        const b = element('button', 'led-swatch');
        b.type = 'button';
        b.dataset.sw = c;
        b.style.setProperty('--sw', c);
        b.title = c.toUpperCase();
        b.setAttribute('aria-label', 'Set colour ' + c.toUpperCase());
        b.addEventListener('click', () => {
          inp.value = c;
          inp.dispatchEvent(new Event('input', { bubbles: true }));
          inp.dispatchEvent(new Event('change', { bubbles: true }));
          syncSw();
        });
        swRow.append(b);
      });
      inp.before(wrap);
      wrap.append(inp, hex, swRow);
      inp.addEventListener('input', syncSw);
      inp.addEventListener('change', syncSw);
      syncSw();
    });

    const hexToRgb = h => {
      const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(h || '');
      return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : [199, 146, 234];
    };
    const hslToRgb = (h, s, l) => {
      h = ((h % 360) + 360) % 360;
      const c = (1 - Math.abs(2 * l - 1)) * s, x = c * (1 - Math.abs((h / 60) % 2 - 1)), m = l - c / 2;
      let r = 0, g = 0, b = 0;
      if (h < 60) [r,g,b] = [c,x,0]; else if (h < 120) [r,g,b] = [x,c,0];
      else if (h < 180) [r,g,b] = [0,c,x]; else if (h < 240) [r,g,b] = [0,x,c];
      else if (h < 300) [r,g,b] = [x,0,c]; else [r,g,b] = [c,0,x];
      return [Math.round((r+m)*255), Math.round((g+m)*255), Math.round((b+m)*255)];
    };

    const getLedCnt = () => Math.max(1, Math.min(64, parseInt(countInp?.value, 10) || 3));
    const updateMeta = () => {
      const opt = presetSel.options[presetSel.selectedIndex];
      const name = opt ? opt.textContent.trim() : 'LEDs';
      const br = Number(brightInp?.value ?? 80);
      const sp = Number(speedInp?.value ?? 5);
      const cnt = getLedCnt();
      const vis = Math.min(cnt, 24);
      dots.forEach((d, idx) => { d.style.display = idx < vis ? '' : 'none'; });
      const manual = manualInp?.checked ? ' · manual lock' : '';
      summary.innerHTML = '<b>' + name + '</b> · ' + br + '/255 · speed ' + sp + manual;
      boardNote.textContent = cnt > 24
        ? (cnt + ' × WS2812 · 24-segment preview')
        : (cnt + ' × WS2812 · live preview');
    };

    let rafId = 0;
    const renderFrame = ts => {
      rafId = 0;
      if (!modal || !modal.classList.contains('active') || active !== 'led') return;
      const p = Number(presetSel.value || 0);
      const rawBr = Math.max(0, Math.min(255, Number(brightInp?.value ?? 80))); const br = rawBr === 0 ? 0 : (0.28 + 0.72 * Math.pow(rawBr / 255, 0.6));
      const sp = Math.max(1, Number(speedInp?.value ?? 5));
      const vis = Math.min(getLedCnt(), 24);
      const t = (ts / 1000) * (0.4 + sp * 0.22);

      const solidRgb = hexToRgb(solidInp?.value || '#c792ea');
      const fadeRgb = hexToRgb(fadeInp?.value || '#0080ff');
      const strobeRgb = hexToRgb(strobeInp?.value || '#ffffff');
      const pilotRgb = hexToRgb($('pilotColor')?.value || '#00d4ff');

      for (let i = 0; i < vis; i++) {
        let rgb = [18, 22, 30];
        if (p === 1) { rgb = solidRgb; }
        else if (p === 2) { rgb = hslToRgb((i * (360 / Math.max(vis, 6)) + t * 120) % 360, 0.92, 0.52); }
        else if (p === 3) {
          const k = 0.22 + 0.78 * (0.5 + 0.5 * Math.sin(t * 2.4));
          rgb = fadeRgb.map(v => Math.round(v * k));
        } else if (p === 4) {
          const f = 0.5 + 0.5 * Math.sin(t * 6.5 + i * 0.9) * Math.cos(t * 3.1 + i * 0.4);
          rgb = [255, Math.round(40 + 135 * f), Math.round(12 * f)];
        } else if (p === 5) {
          const f = 0.5 + 0.5 * Math.sin(t * 2.2 + i * 0.45);
          rgb = [Math.round(10 + 35 * f), Math.round(95 + 115 * f), Math.round(180 + 75 * f)];
        } else if (p === 6) {
          const phase = Math.floor(t * 4.5) % 2;
          const half = i < Math.ceil(vis / 2);
          rgb = (half === (phase === 0)) ? [255, 32, 32] : [24, 108, 255];
        } else if (p === 7) {
          rgb = (Math.floor(t * 7) % 2 === 0) ? strobeRgb : [16, 20, 26];
        } else if (p === 8) {
          const head = (t * 10) % vis;
          const dist = (head - i + vis) % vis;
          const tail = Math.max(2, Math.min(7, vis));
          const k = dist < tail ? Math.pow(1 - dist / tail, 1.8) : 0;
          rgb = solidRgb.map(v => Math.round(v * k));
        } else if (p === 9) { rgb = pilotRgb; }

        if (p === 0) {
          dots[i].style.background = '#141720';
          dots[i].style.boxShadow = 'inset 0 0 0 1px #ffffff12';
        } else {
          const r = Math.round(rgb[0] * br), g = Math.round(rgb[1] * br), b = Math.round(rgb[2] * br);
          const col = 'rgb(' + r + ',' + g + ',' + b + ')';
          dots[i].style.background = col;
          dots[i].style.boxShadow = (r + g + b) > 36 ? ('0 0 8px rgba(' + r + ',' + g + ',' + b + ',0.6)') : 'inset 0 0 0 1px #ffffff12';
        }
      }
      rafId = requestAnimationFrame(renderFrame);
    };

    const syncAnim = () => {
      updateMeta();
      const shouldRun = Boolean(modal && modal.classList.contains('active') && active === 'led');
      if (shouldRun && !rafId) rafId = requestAnimationFrame(renderFrame);
      else if (!shouldRun && rafId) { cancelAnimationFrame(rafId); rafId = 0; }
    };
    [presetSel, speedInp, brightInp, countInp, solidInp, fadeInp, strobeInp, manualInp].forEach(el => {
      if (!el) return;
      el.addEventListener('input', updateMeta);
      el.addEventListener('change', updateMeta);
    });
    updateMeta();
    return { sync: syncAnim };
  }

  function setupDiagnosticsBento(page, sourceDiag) {
    if (!page || !sourceDiag) return null;

    // Page subtitle matching m1c_refined_diag
    const h2 = page.querySelector('h2');
    if (h2 && !page.querySelector('.cfg-page-sub')) {
      const sub = element('p', 'cfg-page-sub');
      sub.textContent = 'Health, self-test, receiver monitoring and logs for this gate.';
      h2.after(sub);
    }

    const bento = element('div', 'diag-bento');
    const makeCard = (title, extraCls, pillHtml) => {
      const c = element('section', 'diag-card' + (extraCls ? ' ' + extraCls : ''));
      const h = document.createElement('header');
      const b = document.createElement('b');
      b.textContent = title;
      h.append(b);
      if (pillHtml) {
        const p = document.createElement('span');
        p.innerHTML = pillHtml;
        if (p.firstElementChild) h.append(p.firstElementChild);
      }
      c.append(h);
      return c;
    };
    const escHtml = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));
    const fmtDur = sec => {
      sec = Math.max(0, Math.floor(Number(sec) || 0));
      const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
      if (h > 0) return `${h}h ${m}m`;
      if (m > 0) return `${m}m ${s}s`;
      return `${s}s`;
    };
    const C5_RESET_REASONS = { 1:'Power-on', 3:'Software', 4:'Watchdog', 5:'Deep sleep', 6:'Task WDT', 7:'Int WDT', 8:'Brownout' };
    const grab = id => sourceDiag.querySelector('#' + id) || $(id);

    const sdRetryBtn = grab('sdMountRetryButton');
    const sdRetryStatus = grab('sdMountRetryStatus');
    const sdLogCb = grab('sdLogToggle') || grab('sdLoggingToggle');
    const sdLogWrap = sdLogCb ? (sdLogCb.closest('.config-item') || sdLogCb.closest('div[style*="display: flex"]') || sdLogCb.closest('.switch')?.parentElement) : null;
    const downloadLogBtn = grab('downloadLogButton') || grab('downloadLogBtn');
    const runTestsBtn = grab('runTestsButton') || grab('selfTestButton');
    const testBuzzerBtn = grab('testBuzzerButton') || grab('testBuzzerBtn');
    const testBuzzerStatus = grab('testBuzzerStatus');
    const testLoading = grab('testLoading') || grab('selfTestLoading');
    const testResults = grab('testResults') || grab('selfTestResults');
    const runC5Btn = grab('runC5ChecksButton') || grab('runC5ChecksBtn');
    const c5CheckResults = grab('c5CheckResults') || grab('c5ChecksResults');
    const debugCb = grab('debugModeToggle');
    const debugWrap = debugCb ? (debugCb.closest('.config-item') || debugCb.closest('div[style*="display: flex"]') || debugCb.closest('.switch')?.parentElement) : null;
    const runSpiBtn = grab('runSPITestButton') || grab('spiTestButton');
    const spiLoading = grab('spiTestLoading');
    const spiResults = grab('spiTestResults');
    const monToggleBtn = grab('serialMonitorToggle');
    const monControlsWrap = monToggleBtn ? monToggleBtn.parentElement : null;
    const serialMonitor = grab('serialMonitor');

    [runTestsBtn, testBuzzerBtn, runC5Btn, downloadLogBtn, runSpiBtn, sdRetryBtn].forEach(btn => {
      if (!btn) return;
      btn.removeAttribute('style');
    });
    if (runTestsBtn) {
      runTestsBtn.classList.add('cfg-primary', 'diag-block-btn');
      if (!runTestsBtn.textContent.trim().startsWith('▶')) runTestsBtn.textContent = '▶ Run all tests';
    }
    if (runC5Btn) runC5Btn.classList.add('cfg-primary');
    if (downloadLogBtn) {
      downloadLogBtn.classList.add('diag-block-btn');
      if (!downloadLogBtn.textContent.trim().startsWith('↓')) downloadLogBtn.textContent = '↓ Download log.txt';
    }
    if (sdRetryBtn && !sdRetryBtn.textContent.trim().startsWith('↻')) sdRetryBtn.textContent = '↻ Retry SD mount';
    if (testBuzzerBtn && !testBuzzerBtn.textContent.trim().startsWith('♪')) testBuzzerBtn.textContent = '♪ Test buzzer';
    if (sdRetryStatus) { sdRetryStatus.className = 'diag-status-msg'; sdRetryStatus.removeAttribute('style'); }
    if (testBuzzerStatus) { testBuzzerStatus.className = 'diag-status-msg'; testBuzzerStatus.removeAttribute('style'); }
    if (monControlsWrap) {
      monControlsWrap.removeAttribute('style');
      monControlsWrap.className = 'diag-actions';
      monControlsWrap.querySelectorAll('button').forEach(b => b.removeAttribute('style'));
    }

    // Card 1: SD card (matches m1c_refined_diag)
    const sdCard = makeCard('SD card', 'diag-sd', '<span class="rf-pill" id="diagSdPill"><i class="rf-dot ok"></i>FAT32</span>');
    const sdMeter = element('div', 'dx-meter');
    sdMeter.innerHTML = '<i id="diagSdBar" style="width:12%"></i>';
    const sdTopRow = element('div', 'd2-row');
    const sdCapTag = element('span', 'rf-pill');
    sdCapTag.textContent = '≤ 32 GB · FAT32';
    sdTopRow.append(sdCapTag);
    if (sdRetryBtn) sdTopRow.append(sdRetryBtn);
    sdCard.append(sdMeter, sdTopRow);
    if (sdRetryStatus) sdCard.append(sdRetryStatus);
    if (sdLogWrap) {
      sdLogWrap.removeAttribute('style');
      sdLogWrap.className = 'diag-tog';
      if (!sdLogWrap.querySelector('label:not(.switch)')) {
        const info = document.createElement('div');
        info.innerHTML = '<label for="sdLogToggle">Save log to SD</label><small>Writes runtime events to /log.txt</small>';
        sdLogWrap.prepend(info);
      }
      sdCard.append(sdLogWrap);
    }
    if (downloadLogBtn) sdCard.append(downloadLogBtn);

    // Card 2: Self-test with circular SVG progress ring (matches m1c_refined_diag)
    const stCard = makeCard('Self-test', 'diag-st', '<span class="rf-pill" id="diagStPill">Not run yet</span>');
    const stRingBox = element('div', 'd2-stb');
    stRingBox.innerHTML =
      '<svg class="d2-ring" viewBox="0 0 110 110" aria-hidden="true">' +
      '<circle cx="55" cy="55" r="44" fill="none" stroke="color-mix(in srgb,var(--cfg-strong) 10%,transparent)" stroke-width="9"/>' +
      '<circle id="diagStArc" cx="55" cy="55" r="44" fill="none" stroke="var(--cfg-accent)" stroke-width="9" stroke-linecap="round" stroke-dasharray="276.46" stroke-dashoffset="276.46" transform="rotate(-90 55 55)"/>' +
      '<text id="diagStCount" x="55" y="54" text-anchor="middle">0</text>' +
      '<text id="diagStTotal" class="s" x="55" y="70" text-anchor="middle">of 18</text>' +
      '</svg>' +
      '<div class="d2-stl"><p id="diagStSummaryLine">18 hardware &amp; software checks · ~3 s.</p><small id="diagStSubLine">Storage, LittleFS, SD, Wi-Fi, radio, audio &amp; LEDs.</small></div>';
    stCard.append(stRingBox);
    const stBtnRow = element('div', 'diag-actions');
    if (runTestsBtn) stBtnRow.append(runTestsBtn);
    const quickCopyBtn = element('button', 'diag-st-copy');
    quickCopyBtn.type = 'button';
    quickCopyBtn.id = 'diagStQuickCopyBtn';
    quickCopyBtn.textContent = 'Copy results';
    quickCopyBtn.hidden = true;
    stBtnRow.append(quickCopyBtn);
    stCard.append(stBtnRow);
    if (testLoading) { testLoading.removeAttribute('style'); testLoading.style.display = 'none'; testLoading.className = 'c5m-note'; stCard.append(testLoading); }

    // Full-width Self-test Results Bento card (hidden until self-test runs so Row 1 stays compact)
    const stResCard = makeCard('Self-test results', 'diag-card-wide diag-st-results');
    stResCard.id = 'diagStResultsCard';
    stResCard.hidden = true;
    const stResHead = stResCard.querySelector('header');
    const stResActions = element('div', 'dx-st-head-actions');
    stResActions.innerHTML = '<span class="rf-pill" id="diagStResPill"></span>';
    const stCopyBtn = element('button', 'c5m-copy');
    stCopyBtn.type = 'button';
    stCopyBtn.id = 'diagStCopyBtn';
    stCopyBtn.textContent = 'Copy results';
    stResActions.append(stCopyBtn);
    stResHead.append(stResActions);
    if (testResults) {
      testResults.removeAttribute('style');
      testResults.style.display = 'none';
      const innerH = testResults.querySelector(':scope > h4');
      if (innerH) innerH.remove();
      stResCard.append(testResults);
    }

    // Card 3: S3 System Monitor with 2x3 tiles & real live SVG sparklines (matches m1c_refined_diag)
    const s3Card = makeCard('S3 System Monitor', 'diag-s3', '<span class="rf-pill" id="diagS3Pill"><i class="rf-dot ok live"></i>Live · 1.5 s</span>');
    const s3Body = element('div');
    s3Body.id = 'diagS3Body';
    s3Body.innerHTML = '<div class="dx-tiles dx-tiles-s3">' +
      '<div class="dx-tile"><span>Free heap</span><b id="dS3Heap">—</b><svg viewBox="0 0 100 24" preserveAspectRatio="none"><polyline id="dS3HeapSpark" points=""/></svg><small id="dS3HeapMin">min —</small></div>' +
      '<div class="dx-tile"><span>PSRAM free</span><b id="dS3Psram">—</b><div class="dx-meter"><i id="dS3PsramBar" style="width:0%"></i></div><small id="dS3PsramSub">of —</small></div>' +
      '<div class="dx-tile"><span>S3 temp</span><b id="dS3Temp">—</b><svg viewBox="0 0 100 24" preserveAspectRatio="none"><polyline id="dS3TempSpark" points=""/></svg><small id="dS3TempSub">ESP32-S3 die</small></div>' +
      '<div class="dx-tile"><span>Largest block</span><b id="dS3Block">—</b><svg viewBox="0 0 100 24" preserveAspectRatio="none"><polyline id="dS3BlockSpark" points=""/></svg><small>contiguous RAM</small></div>' +
      '<div class="dx-tile"><span>Active HTTP</span><b id="dS3Req">—</b><svg viewBox="0 0 100 24" preserveAspectRatio="none"><polyline id="dS3ReqSpark" points=""/></svg><small id="dS3Busy">0 busy refusals</small></div>' +
      '<div class="dx-tile"><span>RH passes</span><b id="dS3Rh">—</b><svg viewBox="0 0 100 24" preserveAspectRatio="none"><polyline id="dS3RhSpark" points=""/></svg><small id="dS3RhSub">0 discarded</small></div>' +
      '</div>' +
      '<div class="dx-s3-meta"><span id="dS3Ver">—</span><span id="dS3Slot">—</span></div>';
    s3Card.append(s3Body);

    // Card 4: C5 System Monitor (live GET /api/c5/monitor, auto-hidden on RX5808)
    const c5MonCard = makeCard('C5 System Monitor', 'diag-c5mon', '<span class="rf-pill" id="diagC5MonPill"><i class="rf-dot"></i>Checking</span>');
    c5MonCard.id = 'diagC5MonCard';
    const c5MonBody = element('div');
    c5MonBody.id = 'diagC5MonBody';
    c5MonBody.innerHTML = '<p class="diag-desc">Loading C5 receiver telemetry…</p>';
    c5MonCard.append(c5MonBody);

    // Card 5: ESP32-C5 receiver (matches m1c_refined_diag with kv + Run C5 checks + Test buzzer)
    const c5Card = makeCard('ESP32-C5 receiver', 'diag-c5', '<span class="rf-pill" id="diagC5CheckPill"><i class="rf-dot"></i>Checking</span>');
    c5Card.id = 'diagC5ChecksCard';
    const c5Kv = element('dl', 'fg-kv');
    c5Kv.id = 'diagC5Kv';
    c5Kv.innerHTML =
      '<dt>Firmware</dt><dd id="dC5Fw">—</dd>' +
      '<dt>Factory serial</dt><dd><span id="dC5Serial">—</span><button type="button" class="c5m-copy" id="dC5CopyBtn" hidden>Copy serial</button></dd>' +
      '<dt>Link</dt><dd>921600 baud</dd>';
    const c5Btns = element('div', 'diag-actions');
    if (runC5Btn) c5Btns.append(runC5Btn);
    const restoreUartBtn = element('button', 'fg-btn');
    restoreUartBtn.type = 'button';
    restoreUartBtn.id = 'restoreC5UartBtn';
    restoreUartBtn.textContent = 'Restore UART';
    restoreUartBtn.title = 'Reset the link to the C5 receiver and send its settings again';
    const restoreUartStatus = element('div', 'c5m-note');
    restoreUartStatus.id = 'restoreC5UartStatus';
    restoreUartStatus.setAttribute('role', 'status');
    restoreUartStatus.hidden = true;
    restoreUartBtn.addEventListener('click', async () => {
      restoreUartBtn.disabled = true;
      restoreUartStatus.hidden = false;
      restoreUartStatus.textContent = 'Restoring the C5 link...';
      try {
        const r = await fetch('/api/c5/restoreUart', { method: 'POST' });
        const body = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(body.error || 'Could not restore the C5 link');
        // The C5 reports once a second, so give it time to answer.
        await new Promise(done => setTimeout(done, 2000));
        const monitor = await (await fetch('/api/c5/monitor', { cache: 'no-store' })).json();
        restoreUartStatus.textContent = monitor.online && monitor.hearsS3
          ? 'C5 link is working.'
          : 'The C5 has not answered. Power-cycle the gate, then run C5 Checks.';
      } catch (e) {
        restoreUartStatus.textContent = (e && e.message) || 'Could not restore the C5 link';
      } finally {
        restoreUartBtn.disabled = false;
      }
    });
    c5Btns.append(restoreUartBtn);
    if (testBuzzerBtn) c5Btns.append(testBuzzerBtn);
    c5Card.append(c5Kv, c5Btns, restoreUartStatus);
    if (testBuzzerStatus) c5Card.append(testBuzzerStatus);

    // Full-width C5 check results card, laid out like the self-test results
    const c5ResCard = makeCard('C5 receiver check results', 'diag-card-wide diag-st-results');
    c5ResCard.id = 'diagC5ResultsCard';
    c5ResCard.hidden = true;
    const c5ResActions = element('div', 'dx-st-head-actions');
    c5ResActions.innerHTML = '<span class="rf-pill" id="diagC5ResPill"></span>';
    const c5ResCopyBtn = element('button', 'c5m-copy');
    c5ResCopyBtn.type = 'button';
    c5ResCopyBtn.id = 'diagC5ResCopyBtn';
    c5ResCopyBtn.textContent = 'Copy results';
    c5ResActions.append(c5ResCopyBtn);
    c5ResCard.querySelector('header').append(c5ResActions);
    if (c5CheckResults) { c5CheckResults.removeAttribute('style'); c5CheckResults.style.display = 'none'; c5ResCard.append(c5CheckResults); }

    // Card 6: Debug (matches m1c_refined_diag)
    const dbgCard = makeCard('Debug', 'diag-dbg');
    if (debugWrap) {
      debugWrap.removeAttribute('style');
      debugWrap.className = 'diag-tog';
      if (!debugWrap.querySelector('label:not(.switch)')) {
        const info = document.createElement('div');
        info.innerHTML = '<label for="debugModeToggle">Debug mode</label><small>RSSI graph overlay on the race screen</small>';
        debugWrap.prepend(info);
      }
    }
    const rssiLink = document.createElement('a');
    rssiLink.href = '/rssi-debug.html'; rssiLink.target = '_blank'; rssiLink.rel = 'noopener';
    rssiLink.className = 'diag-link-btn';
    rssiLink.textContent = 'Open RSSI debug page ↗';
    const dbgRow = element('div', 'diag-dbg-row');
    if (debugWrap) dbgRow.append(debugWrap);
    dbgRow.append(rssiLink);
    dbgCard.append(dbgRow);

    // Card 7: RX5808 SPI Mod Test (hidden on C5 builds so C5MK AIO shows clean 3x2 grid!)
    const spiCard = makeCard('RX5808 SPI Mod Test', 'diag-spi', '<span class="rf-pill" id="diagSpiPill"><i class="rf-dot ok"></i>RX5808</span>');
    spiCard.id = 'diagSpiCard';
    const spiDesc = element('p', 'diag-desc');
    spiDesc.id = 'diagSpiDesc';
    spiDesc.textContent = 'Sweeps RaceBand frequencies to verify the RX5808 SPI mod.';
    spiCard.append(spiDesc);
    if (runSpiBtn) spiCard.append(runSpiBtn);
    if (spiLoading) { spiLoading.removeAttribute('style'); spiLoading.style.display = 'none'; spiLoading.className = 'c5m-note'; spiCard.append(spiLoading); }
    if (spiResults) { spiResults.removeAttribute('style'); spiResults.style.display = 'none'; spiCard.append(spiResults); }

    // Card 8: Live Event Monitor (full-width)
    const monCard = makeCard('Live Event Monitor', 'diag-card-wide diag-log');
    if (monControlsWrap) {
      monControlsWrap.className = 'd2-row';
      monCard.querySelector('header').append(monControlsWrap);
    }
    if (serialMonitor) monCard.append(serialMonitor);

    // Preserve any stray controls left in sourceDiag so originalControls invariant always passes
    const leftovers = [...sourceDiag.querySelectorAll('input,select,textarea,button')];
    if (leftovers.length) {
      const extraCard = makeCard('Other tools', '');
      leftovers.forEach(n => extraCard.append(n));
      bento.append(extraCard);
    }

    bento.append(sdCard, stCard, c5Card, spiCard, stResCard, c5ResCard, s3Card, c5MonCard, dbgCard, monCard);
    page.append(bento);

    // Sparkline rolling buffers
    const hist = { heap: [], block: [], req: [], rh: [], temp: [] };
    const pushHist = (arr, v) => { arr.push(v); if (arr.length > 24) arr.shift(); };
    const drawSpark = (id, arr) => {
      const pl = $(id);
      if (!pl || !arr.length) return;
      const pts = arr.length === 1 ? [arr[0], arr[0]] : arr;
      let mn = Math.min(...pts), mx = Math.max(...pts);
      if (mx === mn) { mn -= 1; mx += 1; }
      const d = pts.map((v, i) => {
        const x = ((i / (pts.length - 1)) * 100).toFixed(1);
        const y = (21 - ((v - mn) / (mx - mn)) * 18).toFixed(1);
        return x + ',' + y;
      }).join(' ');
      pl.setAttribute('points', d);
    };

    let pollTimer = null, busy = false, lastSerial = '';
    const copyBtn = c5Card.querySelector('#dC5CopyBtn');
    if (copyBtn) {
      copyBtn.addEventListener('click', () => {
        if (!lastSerial) return;
        const done = () => { copyBtn.textContent = 'Copied'; setTimeout(() => { copyBtn.textContent = 'Copy serial'; }, 1600); };
        if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(lastSerial).then(done).catch(() => {});
      });
    }

    const boardWiringHtml = () => {
      const b = String(window.fpvgateBoard || '');
      if (b === 'FPVGateC5MKAIO') {
        return '<div class="c5m-wire"><b>FPVGate C5MK AIO</b><div>Internal UART: <code>S3 GPIO4/5</code> ↔ <code>C5 D6/D7</code></div><small>Factory-wired on the PCB. If silent, check Firmware &amp; backup → C5 receiver firmware.</small></div>';
      }
      if (b === 'WaveshareS3ETH') {
        return '<div class="c5m-wire"><b>Waveshare ESP32-S3-ETH</b><div><code>Header 21 (GPIO43 TX)</code> → <code>C5 RX</code> · <code>Header 22 (GPIO44 RX)</code> ← <code>C5 TX</code></div><small>Cross TX→RX and share GND.</small></div>';
      }
      return '<div class="c5m-wire"><b>DIY ESP32-S3 + C5</b><div><code>S3 D3 (GPIO4 TX)</code> → <code>C5 RX</code> · <code>S3 D4 (GPIO5 RX)</code> ← <code>C5 TX</code></div><small>Cross TX→RX, power C5 from 5 V / VUSB, and share GND.</small></div>';
    };

    const renderC5Monitor = d => {
      const monPill = $('diagC5MonPill');
      const rxPill = $('diagC5CheckPill');
      if (!d || d.enabled === false) {
        c5MonCard.hidden = true;
        c5Card.hidden = true;
        c5ResCard.hidden = true;
        spiCard.hidden = false;
        s3Card.classList.add('diag-s3-solo');
        return;
      }
      c5MonCard.hidden = false;
      c5Card.hidden = false;
      spiCard.hidden = true;
      s3Card.classList.remove('diag-s3-solo');
      const online = Boolean(d.online);
      const h = d.health || {};
      const link = d.link || {};
      if (monPill) {
        monPill.innerHTML = online
          ? (h.supported ? '<i class="rf-dot ok"></i>OK' : '<i class="rf-dot warn"></i>1.3.0')
          : '<i class="rf-dot bad"></i>Offline';
      }
      if (rxPill && !rxPill.dataset.checked) {
        rxPill.innerHTML = online ? '<i class="rf-dot ok"></i>Connected' : '<i class="rf-dot bad"></i>Offline';
      }
      const fwShort = (d.version || '—') + (d.board ? '+' + d.board : '');
      const fwParens = (d.version || '—') + (d.board ? ' (' + d.board + ')' : '');
      const serial = d.serial || '';
      lastSerial = serial;
      const fwEl = $('dC5Fw'); if (fwEl) fwEl.textContent = fwParens;
      const serEl = $('dC5Serial'); if (serEl) serEl.textContent = serial || '—';
      if (copyBtn) copyBtn.hidden = !serial;

      const hb = d.heartbeatAgeMs != null ? (d.heartbeatAgeMs / 1000).toFixed(1) + 's' : '—';
      let html = '<dl class="c5m-id">' +
        '<div><dt>Firmware</dt><dd>' + escHtml(fwShort) + '</dd></div>' +
        '<div><dt>Factory serial</dt><dd>' + escHtml(serial || '—') + '</dd></div>' +
        '<div><dt>Heartbeat</dt><dd>' + escHtml(hb) + '</dd></div></dl>';

      if (!online) {
        html += '<p class="c5m-note">No heartbeat from the C5 receiver.</p>' + boardWiringHtml();
      } else {
        const rssiArr = Array.isArray(d.rssi) ? d.rssi.slice(0, 8) : [];
        const rssiHtml = rssiArr.length
          ? '<div class="c5m-rssi"><span class="c5m-lab">Live pilot RSSI</span><div class="c5m-bars">' +
            rssiArr.map((v, i) => {
              const val = Number(v) || 0;
              const pct = Math.min(100, Math.round((val / 255) * 100));
              return '<div class="c5m-slot' + (val ? '' : ' off') + '" title="Slot ' + (i+1) + ' · RSSI ' + val + '"><div class="c5m-bw"><i style="height:' + pct + '%"></i></div><b>' + (val || '—') + '</b><small>' + (i+1) + '</small></div>';
            }).join('') + '</div></div>'
          : '';
        const uartTxt = `${((link.acceptedSamples||0)/1000).toFixed(1)}k samples · ${link.badCrcs||0} CRC · ${link.sampleSequenceGaps||0} gaps · ${link.sampleQueueDrops||0} drops`;
        if (h.supported) {
          const freeKB = Math.round((h.freeHeap || 0) / 1024);
          const minKB = Math.round((h.minFreeHeap || 0) / 1024);
          const blkKB = Math.round((h.largestBlock || 0) / 1024);
          const heapPct = Math.min(100, Math.round((freeKB / 272) * 100));
          const resetLbl = C5_RESET_REASONS[h.resetReason] || ('Code ' + (h.resetReason ?? '—'));
          const tempStr = h.tempC != null ? Number(h.tempC).toFixed(1) + ' °C' : '—';
          const rfTxt = `${Number(h.cycles||0).toLocaleString('en-US')} cycles · ${h.abortedCycles||0} aborted · ${h.radioTimeouts||0} timeouts`;
          html += '<div class="dx-tiles">' +
            '<div class="dx-tile"><span>C5 temp</span><b>' + escHtml(tempStr) + '</b></div>' +
            '<div class="dx-tile"><span>Uptime</span><b>' + escHtml(fmtDur(h.uptimeSec)) + '</b><small>Reset: ' + escHtml(resetLbl) + '</small></div>' +
            '<div class="dx-tile dx-tile-wide"><span>C5 heap</span><b>' + freeKB + ' KB free</b><div class="dx-meter"><i style="width:' + heapPct + '%"></i></div><small>min ' + minKB + ' KB · largest block ' + blkKB + ' KB</small></div>' +
            '</div>' +
            '<dl class="c5m-rows"><div><dt>RF sweeps</dt><dd>' + escHtml(rfTxt) + '</dd></div>' +
            '<div><dt>UART link</dt><dd>' + escHtml(uartTxt) + '</dd></div></dl>' + rssiHtml;
        } else {
          html += '<p class="c5m-note">Update C5 receiver firmware to C5MK 1.3.1+ for on-chip temperature, heap &amp; RF diagnostics.</p>' +
            '<dl class="c5m-rows"><div><dt>UART link</dt><dd>' + escHtml(uartTxt) + '</dd></div></dl>' + rssiHtml;
        }
      }
      c5MonBody.innerHTML = html;
    };

    const pollOnce = async () => {
      if (busy || !modal || !modal.classList.contains('active') || active !== 'diagnostics') return;
      busy = true;
      try {
        const isC5 = Number($('receiverRadio')?.value) === 2;
        c5MonCard.hidden = !isC5;
        c5Card.hidden = !isC5;
        spiCard.hidden = isC5;
        s3Card.classList.toggle('diag-s3-solo', !isC5);

        const sysP = fetch('/api/system/info', { cache: 'no-store' }).then(r => r.ok ? r.json() : null).catch(() => null);
        const c5P = isC5 ? fetch('/api/c5/monitor', { cache: 'no-store' }).then(r => r.ok ? r.json() : null).catch(() => null) : Promise.resolve(null);
        const [sys, c5m] = await Promise.all([sysP, c5P]);
        if (sys) {
          if (sys.board) window.fpvgateBoard = sys.board;
          const heapKB = Math.round((sys.heapFree || 0) / 1024);
          const lowKB = Math.round((sys.heapLow || 0) / 1024);
          const blkKB = Math.round((sys.heapLargest || 0) / 1024);
          const psramMB = ((sys.psramFree || 0) / 1048576).toFixed(2);
          const psramTotMB = ((sys.psramSize || 0) / 1048576).toFixed(1);
          const psramPct = sys.psramSize ? (sys.psramFree / sys.psramSize) * 100 : 0;
          const reqNow = Number(sys.requestsNow || 0);
          const rhSent = Number(sys.rhPasses?.sent || 0);
          const rhDisc = Number(sys.rhPasses?.discarded || 0);

          pushHist(hist.heap, heapKB);
          pushHist(hist.block, blkKB);
          pushHist(hist.req, reqNow);
          pushHist(hist.rh, rhSent);

          const setT = (id, v) => { const n = $(id); if (n) n.textContent = v; };
          setT('dS3Heap', heapKB + ' KB');
          setT('dS3HeapMin', 'min ' + lowKB + ' KB');
          drawSpark('dS3HeapSpark', hist.heap);

          setT('dS3Psram', sys.psramSize ? (psramMB + ' MB') : 'None');
          setT('dS3PsramSub', sys.psramSize ? ('of ' + psramTotMB + ' MB') : 'not fitted');
          const pb = $('dS3PsramBar'); if (pb) pb.style.width = Math.min(100, Math.round(psramPct)) + '%';

          setT('dS3Block', blkKB + ' KB');
          drawSpark('dS3BlockSpark', hist.block);

          setT('dS3Req', String(reqNow));
          setT('dS3Busy', (sys.busyRefusals || 0) + ' busy refusals');
          drawSpark('dS3ReqSpark', hist.req);

          setT('dS3Rh', String(rhSent));
          setT('dS3RhSub', rhDisc + ' discarded');
          drawSpark('dS3RhSpark', hist.rh);

          if (sys.tempC != null && Number.isFinite(Number(sys.tempC))) {
            const tc = Number(sys.tempC);
            pushHist(hist.temp, tc);
            setT('dS3Temp', tc.toFixed(1) + ' °C');
            const tMin = Math.min(...hist.temp), tMax = Math.max(...hist.temp);
            setT('dS3TempSub', hist.temp.length > 1 ? (tMin.toFixed(1) + '–' + tMax.toFixed(1) + ' °C') : 'ESP32-S3 die');
            drawSpark('dS3TempSpark', hist.temp);
          } else {
            setT('dS3Temp', '—');
            setT('dS3TempSub', 'unavailable');
          }
          setT('dS3Ver', (sys.version || '—') + (sys.app ? (' · ' + sys.app.running) : ''));
          const upParts = [];
          if (sys.uptimeSec != null) upParts.push('up ' + fmtDur(sys.uptimeSec));
          if (sys.app && sys.app.used) upParts.push(Math.round(sys.app.used / 1024) + ' KB');
          setT('dS3Slot', upParts.join(' · ') || (sys.board || ''));
        }
        if (isC5 && c5m) renderC5Monitor(c5m);
      } finally {
        busy = false;
      }
    };

    return {
      sync() {
        const shouldPoll = Boolean(modal && modal.classList.contains('active') && active === 'diagnostics');
        if (shouldPoll && !pollTimer) {
          pollOnce();
          pollTimer = setInterval(pollOnce, 1500);
        } else if (!shouldPoll && pollTimer) {
          clearInterval(pollTimer);
          pollTimer = null;
        }
      }
    };
  }

  function initialise() {
    modal=$('settingsModal');if(!modal||modal.dataset.redesigned)return;
    const originalControls=[...modal.querySelectorAll('input,select,textarea,button')];
    const source=Object.fromEntries([...modal.querySelectorAll('.settings-section')].map(n=>[n.id.replace('settings-',''),n]));
    const container=modal.querySelector('.settings-modal-container'),sidebar=modal.querySelector('.settings-sidebar');
    const titlebar=modal.querySelector('.settings-sidebar-header');titlebar.className='cfg-titlebar';
    const title=titlebar.querySelector('h2');title.id='configurationTitle';text(title,'title','Configuration');
    const close=titlebar.querySelector('button');close.setAttribute('aria-label',tr('close','Close Configuration'));close.dataset.i18nAriaLabel='settings.redesign.close';
    const footer=modal.querySelector('.settings-footer');
    const save=footer.querySelector('button[onclick="saveConfig()"]');save.classList.add('cfg-primary');save.removeAttribute('onclick');
    save.addEventListener('click',()=>{if(valid())saveConfig().catch(()=>{});});
    const backup=[...footer.children].filter(n=>n!==save);
    const oldContent=modal.querySelector('.settings-content');content=element('div','settings-content');content.id='configurationContent';
    const pages={};sections.forEach(([id,key,label])=>{const page=element('div','settings-section');page.id='settings-'+id;if(id==='general')page.classList.add('active');const heading=text(element('h2'),key,label);heading.tabIndex=-1;page.append(heading);pages[id]=page;content.append(page);});

    const countdown=row('raceCountdownMode'),eventMode=row('eventMode'),practiceModeRow=row('practiceMode'),volume=row('beepVolume');
    const stripInnerHeading=el=>el?.querySelector(':scope > h3')?.remove();
    const prefs=$('eventDirectorPreferences');prefs.remove();stripInnerHeading(prefs);
    const appearance=block(source.system,'settings.system.appearance');
    const c5=$('c5FwSection');c5El=c5;c5.remove();stripInnerHeading(c5);
    const gateFirmware=block(source.system,'settings.firmware.title');
    const wifiActions=source.wifi.querySelector('button[onclick="applyWiFiSettings()"]')?.parentElement;
    const wifiNote=wifiActions?.nextElementSibling;
    if(wifiActions)wifiActions.remove();if(wifiNote)wifiNote.remove();

    add(pages.general,'Race limits','limits',block(source.general,'settings.race_setup.title'));
    add(pages.general,'Race start','start',[countdown]);
    singlePilotGroup=add(pages.pilot,'Pilot & channel','pilot',contents(source.pilot));
    c5Board=element('div','c5b-root');c5Board.id='cfgC5PilotBoard';c5Board.hidden=true;pages.pilot.append(c5Board);
    renderC5Board=buildC5PilotBoard(c5Board);
    const audioNodes = block(source.general,'settings.tts.title');
    // Move the original nodes, preserving handlers, values and download status.
    const audioSource = element('div'); audioSource.append(...audioNodes); source.general.append(audioSource);
    add(pages.audio,'Announcements','announcements',[
      row('announcerSelect'), row('lapPrefixSelect'), row('lapFormatSelect'), $('lapAnnouncementPreviewRow')].filter(Boolean));
    add(pages.audio,'Beeps','beeps',[
      row('browserBeepStyle'), row('announcerBeepEveryLap'),
      row('announcerGate1Beep'), row('announcerWithLapTime')]);
    add(pages.audio,'Voice & playback','voiceAndPlayback',[
      row('voiceSelect'), ...audioSource.children, volume]);
    pages.audio.querySelector('#downloadVoicePackButton').classList.add('cfg-primary','cfg-download');
    pages.audio.querySelector('#removeVoicePackButton').classList.add('cfg-secondary');
    audioSource.remove();
    add(pages.tracks,'Track distance','tracks',contents(source.tracks));
    add(pages.system,'Receiver & signal filtering','receiver',block(source.system,'settings.system.receiver_radio'));
    add(pages.system,'Battery monitoring','battery',block(source.system,'settings.system.battery'));
    const ntfy = $('ntfySection');
    const ntfyNodes = ntfy ? (stripInnerHeading(ntfy), ntfy.remove(), [...ntfy.children]) : [];
    add(pages.wifi,'Wi-Fi network','wifi',block(source.wifi,'settings.wifi.title')).append(...[wifiActions,wifiNote].filter(Boolean));
    add(pages.wifi,'Wi-Fi Region','wifiRegion',block(source.wifi,'settings.wifi.region_title'));
    add(pages.wifi,'Wi-Fi Performance','performance',block(source.wifi,'settings.wifi.performance'));
    addCollapsible(pages.wifi,'Gate identity','gateIdentity',block(source.wifi,'settings.eth.identity_title'),{subtitle:'Optional'});
    addCollapsible(pages.wifi,'Linked timers','sync',block(source.wifi,'settings.sync.title'),{subtitle:'Optional'});
    addCollapsible(pages.wifi,'LED controllers','ledControllers',contents(source.webhooks),{subtitle:'Optional'});
    if (ntfy) {
      const ntfyCard = addCollapsible(pages.wifi,'Phone notifications (ntfy.sh)','ntfy',ntfyNodes,{subtitle:'Optional',id:'ntfySection',i18nKey:'settings.ntfy.title'});
      ntfyCard.addEventListener('toggle', () => { if (ntfyCard.open && typeof loadNtfySettings === 'function') loadNtfySettings(); });
    }
    const ethGroup=addCollapsible(pages.wifi,'Ethernet (Wired LAN)','ethernet',block(source.wifi,'settings.eth.title'),{subtitle:'Optional'});ethGroup.dataset.cfgGroup='ethernet';if(window.fpvgateHasEthernet===false)ethGroup.hidden=true;
    add(pages.elrs,'Radio control (ELRS)','elrs',contents(source.elrs));
    const ledNodes=[...source.led.children];const externalHeading=ledNodes.find(n=>n.tagName==='H3');
    const deviceNodes=[];for(const node of ledNodes){if(node===externalHeading)break;if(node.tagName!=='H2')deviceNodes.push(node);}
    add(pages.led,'Device LEDs','deviceLeds',deviceNodes);
    if(externalHeading)externalHeading.remove();add(pages.led,'Gate LED controllers','gateLedControllers',contents(source.led));
    add(pages.ui,'Appearance & language','appearance',appearance);
    add(pages.ui,'Race workflow','workflow',[eventMode, practiceModeRow].filter(Boolean));
    add(pages.ui,'Race Notes','notes',[row('showRaceNotesButton'),row('openRaceNotesOnRaceEnd')]);
    // Present on boards that include the opt-in History filter switch.
    if($('historyAdvancedFilters'))add(pages.ui,'Race History','history',[row('historyAdvancedFilters')]);
    // The legacy notes and chart headings do not consistently have locale keys.
    const remaining=[...source.ui.children].filter(n=>n.tagName!=='H2'&&n.tagName!=='H3');
    add(pages.ui,'Race controls & charts','raceDisplay',remaining);
    add(pages.ui,'Event Director','eventDisplay',[prefs]);
    add(pages.osd,'Multi-pilot broadcast','broadcast',[$('osdBroadcastHost')].filter(Boolean));
    add(pages.osd,'Single-pilot overlays','singleOverlays',[$('osdSingleHost')].filter(Boolean));
    add(pages.osd,'Custom overlays','customOverlays',[$('osdCustomHost')].filter(Boolean));
    tuningHost=element('div','rt-host');tuningHost.id='cfgReceiverTuning';pages.tuning.append(tuningHost);
    add(pages.maintenance,'Gate firmware','firmware',gateFirmware);
    c5Group=add(pages.maintenance,'C5 receiver firmware','c5Firmware',[c5]);
    add(pages.maintenance,'Configuration backup','backup',backup);
    diagMonitorApi = setupDiagnosticsBento(pages.diagnostics, source.diagnostics);
    // Replace ugly native browser number spinners with sleek integrated - / + steppers
    content.querySelectorAll('input[type="number"].cfg-number').forEach(inp => {
      if (inp.hidden || inp.closest('.cfg-stepper') || inp.classList.contains('c5b-gain-val')) return;
      const wrap = element('span', 'cfg-stepper');
      const dec = element('button', 'cfg-step-btn');
      dec.type = 'button'; dec.textContent = '−'; dec.setAttribute('aria-label', 'Decrease');
      const inc = element('button', 'cfg-step-btn');
      inc.type = 'button'; inc.textContent = '+'; inc.setAttribute('aria-label', 'Increase');
      const nudge = (dir) => {
        const step = parseFloat(inp.step) || 1;
        const decimals = (String(inp.step || '').split('.')[1] || '').length;
        const cur = parseFloat(inp.value);
        let next = (Number.isFinite(cur) ? cur : (parseFloat(inp.min) || 0)) + dir * step;
        if (inp.min !== '') next = Math.max(parseFloat(inp.min), next);
        if (inp.max !== '') next = Math.min(parseFloat(inp.max), next);
        inp.value = decimals > 0 ? next.toFixed(decimals) : String(Math.round(next));
        inp.dispatchEvent(new Event('input', { bubbles: true }));
        inp.dispatchEvent(new Event('change', { bubbles: true }));
      };
      dec.addEventListener('click', () => nudge(-1));
      inc.addEventListener('click', () => nudge(1));
      inp.before(wrap);
      wrap.append(dec, inp, inc);
    });

    const nav=element('nav','settings-nav');nav.setAttribute('aria-label',tr('categories','Configuration categories'));
    let last='';sections.forEach(([id,key,label,navGroup])=>{
      if(navGroup!==last){const title=text(element('p','cfg-nav-group'),'group'+navGroup.replace(/\s/g,''),navGroup);nav.append(title);last=navGroup;}
      const button=text(element('button','settings-nav-item'),key,label);button.type='button';button.dataset.settingsSection=id;
      button.addEventListener('click',event=>switchSettingsSection(event,id));nav.append(button);
    });
    sidebar.replaceChildren(nav);
    const mobile=element('div','cfg-mobile-category'),mobileLabel=text(element('label'),'category','Settings category');mobileLabel.htmlFor='configurationCategory';
    categorySelect=document.createElement('select');categorySelect.id='configurationCategory';// Phone menu groups categories under the same headings as the sidebar.
    let optionGroup=null,groupName='';sections.forEach(([id,key,label,navGroup])=>{if(navGroup!==groupName){groupName=navGroup;const groupKey='group'+navGroup.replace(/\s/g,'');optionGroup=document.createElement('optgroup');optionGroup.dataset.i18nLabel='settings.redesign.'+groupKey;optionGroup.label=tr(groupKey,navGroup);categorySelect.append(optionGroup);}const option=text(document.createElement('option'),key,label);option.value=id;optionGroup.append(option);});
    categorySelect.addEventListener('change',()=>switchSettingsSection(null,categorySelect.value));mobile.append(mobileLabel,categorySelect);
    const body=element('div','cfg-body');body.append(sidebar,mobile,content);
    status=element('p','cfg-save-status');status.id='configurationSaveStatus';status.setAttribute('role','status');
    const note=element('div','cfg-save-copy');note.append(status,text(element('small'),'saveScope','Preferences and device actions may apply immediately. Save Configuration stores device values.'));
    footer.replaceChildren(note,save);container.replaceChildren(titlebar,body,footer);oldContent.remove();
    container.setAttribute('role','dialog');container.setAttribute('aria-modal','true');container.setAttribute('aria-labelledby','configurationTitle');
    modal.dataset.redesigned='true';
    if(!originalControls.every(n=>modal.contains(n)))throw new Error('Configuration restructuring lost an original control');
    setupVoice();enhanceRows(modal);
    ledPreviewApi = setupLedPreview(pages.led);
    ['maxLaps','minLap','novaStepMax','batteryVoltageDivider','lowBatteryAlarmPerCell'].forEach(numeric);
    proxy('maxHeatTime',30,'s');proxy('finishGrace',1,'s');proxy('novaKalmanQ',.01,'');proxy('novaEmaAlpha',.01,'');
    const legacySwitch=switchSettingsSection;
    switchSettingsSection=function(event,id){const resolved=aliases[id]||id;legacySwitch(event,resolved);active=resolved;categorySelect.value=resolved;nav.querySelectorAll('button').forEach(b=>{const on=b.dataset.settingsSection===resolved;b.classList.toggle('active',on);if(on)b.setAttribute('aria-current','page');else b.removeAttribute('aria-current');});content.scrollTop=0;const heading=$('settings-'+resolved)?.querySelector('h2');if(event||document.activeElement===categorySelect)heading?.focus({preventScroll:true});sync();syncTuning();ledPreviewApi?.sync();diagMonitorApi?.sync();};
    const trigger=$('nav-link-config');
    if(trigger){trigger.tabIndex=0;trigger.setAttribute('role','button');trigger.setAttribute('aria-haspopup','dialog');trigger.setAttribute('aria-controls','settingsModal');trigger.addEventListener('keydown',event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();openSettingsModal();}});}
    const legacyOpen=openSettingsModal,legacyClose=closeSettingsModal;
    openSettingsModal=function(){previousFocus=document.activeElement;document.documentElement.classList.add('configuration-open');legacyOpen();theme();sync();switchSettingsSection(null,active);syncTuning();ledPreviewApi?.sync();diagMonitorApi?.sync();if(typeof refreshEthernetLiveStatus==='function')refreshEthernetLiveStatus();document.querySelectorAll('body > header,body > main,body > footer').forEach(n=>n.inert=true);close.focus();};
    closeSettingsModal=function(){legacyClose();syncTuning();ledPreviewApi?.sync();diagMonitorApi?.sync();document.documentElement.classList.remove('configuration-open');document.querySelectorAll('body > header,body > main,body > footer').forEach(n=>n.inert=false);previousFocus?.focus?.();};
    const legacySave=saveConfig;
    saveConfig=async function(...args){
      if(modal.classList.contains('active')&&!valid())throw new Error(tr('invalid','Check the highlighted settings.'));
      // A device configUpdated refresh can arrive between an edit and its save.
      // Keep the editor's pending scaled values until that exact save completes.
      const edits=proxies.filter(p=>p.pending&&p.input.checkValidity()).map(p=>({state:p,edit:p.edit,value:p.input.value}));
      const wasRefreshing=_refreshingFromDevice;_refreshingFromDevice=true;
      try{edits.forEach(({state:p,value})=>{p.original.value=String(Number(value)/p.scale);p.original.dispatchEvent(new Event('input',{bubbles:true}));});}
      finally{_refreshingFromDevice=wasRefreshing;}
      const sequence=++saveSequence;
      notice(tr('saving','Saving configuration...'));
      try{
        const result=await legacySave.apply(this,args);
        edits.forEach(({state:p,edit,value})=>{if(p.edit===edit){p.pending=false;p.original.value=String(Number(value)/p.scale);}});
        if(sequence===saveSequence)notice(tr('saved','Configuration saved'));
        return result;
      }catch(error){if(sequence===saveSequence)notice(error.message,true);throw error;}
    };
    modal.addEventListener('keydown',event=>{if(hasOtherDialog())return;if(event.key==='Escape'){event.preventDefault();event.stopImmediatePropagation();closeSettingsModal();}else if(event.key==='Tab'){const items=focusables(),first=items[0],last=items.at(-1);if(event.shiftKey&&document.activeElement===first){event.preventDefault();last.focus();}else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first.focus();}}},true);
    new MutationObserver(()=>{stripInnerHeading(prefs);enhanceRows(modal);}).observe(prefs,{childList:true,subtree:true});
    new MutationObserver(theme).observe(document.documentElement,{attributes:true,attributeFilter:['style','data-theme']});
    timer=setInterval(()=>{if(modal.classList.contains('active'))sync();},300);
    theme();sync();switchSettingsSection(null,'general');
    if(typeof i18n!=='undefined')i18n.translatePage();
  }
  if(window.whenFPVGateReady)window.whenFPVGateReady(initialise);else if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',initialise);else initialise();
  return {initialise, sync, theme, accessible, sections};
})();
