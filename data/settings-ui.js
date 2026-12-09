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
  const aliases = { webhooks:'led', race:'general', hardware:'system', connections:'wifi', lighting:'led', display:'osd' };
  let modal, content, categorySelect, status, previousFocus, active = 'general', timer, c5El, c5Group, singlePilotGroup, c5Board, renderC5Board, tuningHost, tuningApi, tuningLoading = false;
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
    if(units[id]){const unit=element('small','cfg-unit');unit.textContent=units[id];input.after(unit);}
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
        <div class="c5b-tb-group">
          <span class="c5b-lbl">Gain</span>
          <span class="c5b-stepper">
            <button type="button" class="c5b-step-btn" data-c5b-gain="-1" aria-label="Decrease gain">−</button>
            <input type="number" id="c5bGain" class="c5b-gain-val" min="0" max="89" value="30" aria-label="C5 receiver gain" />
            <button type="button" class="c5b-step-btn" data-c5b-gain="1" aria-label="Increase gain">+</button>
          </span>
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
    const gainInp = host.querySelector('#c5bGain');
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
      if (document.activeElement !== gainInp) gainInp.value = String(st.gain);
      const locked = !!st.live.race;
      gainInp.disabled = locked;
      host.querySelectorAll('[data-c5b-gain],[data-c5b-preset],#c5bFill,#c5bBand').forEach(el => { el.disabled = locked; });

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
      const gBtn = e.target.closest('[data-c5b-gain]');
      if (gBtn) { C5UI.setGain(C5UI.getGain() + +gBtn.dataset.c5bGain); return; }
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
      if (t === gainInp) { C5UI.setGain(+t.value); return; }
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
    add(pages.wifi,'Wi-Fi network','wifi',block(source.wifi,'settings.wifi.title')).append(...[wifiActions,wifiNote].filter(Boolean));
    add(pages.wifi,'Gate identity','gateIdentity',block(source.wifi,'settings.eth.identity_title'));
    const ethGroup=add(pages.wifi,'Ethernet (Wired LAN)','ethernet',block(source.wifi,'settings.eth.title'));ethGroup.dataset.cfgGroup='ethernet';if(window.fpvgateHasEthernet===false)ethGroup.hidden=true;
    add(pages.wifi,'Linked timers','sync',block(source.wifi,'settings.sync.title'));
    add(pages.elrs,'Radio control (ELRS)','elrs',contents(source.elrs));
    const ledNodes=[...source.led.children];const externalHeading=ledNodes.find(n=>n.tagName==='H3');
    const deviceNodes=[];for(const node of ledNodes){if(node===externalHeading)break;if(node.tagName!=='H2')deviceNodes.push(node);}
    add(pages.led,'Device LEDs','deviceLeds',deviceNodes);
    const endpoints=source.webhooks;endpoints.className='cfg-endpoints';add(pages.led,'External controller endpoints','endpoints',contents(endpoints));
    if(externalHeading)externalHeading.remove();add(pages.led,'Race-event lighting & manual control','externalLeds',contents(source.led));
    add(pages.ui,'Appearance & language','appearance',appearance);
    add(pages.ui,'Race workflow','workflow',[eventMode, practiceModeRow].filter(Boolean));
    add(pages.ui,'Race Notes','notes',[row('showRaceNotesButton'),row('openRaceNotesOnRaceEnd')]);
    // Present on boards that include the opt-in History filter switch.
    if($('historyAdvancedFilters'))add(pages.ui,'Race History','history',[row('historyAdvancedFilters')]);
    // The legacy notes and chart headings do not consistently have locale keys.
    const remaining=[...source.ui.children].filter(n=>n.tagName!=='H2'&&n.tagName!=='H3');
    add(pages.ui,'Race controls & charts','raceDisplay',remaining);
    add(pages.ui,'Event Director','eventDisplay',[prefs]);
    add(pages.osd,'Broadcast overlays','overlays',contents(source.osd));
    tuningHost=element('div','rt-host');tuningHost.id='cfgReceiverTuning';pages.tuning.append(tuningHost);
    add(pages.maintenance,'Gate firmware','firmware',gateFirmware);
    c5Group=add(pages.maintenance,'C5 receiver firmware','c5Firmware',[c5]);
    add(pages.maintenance,'Configuration backup','backup',backup);
    add(pages.diagnostics,'Diagnostics','diagnostics',contents(source.diagnostics));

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
    ['maxLaps','minLap','novaStepMax','batteryVoltageDivider','lowBatteryAlarmPerCell'].forEach(numeric);
    proxy('maxHeatTime',30,'s');proxy('novaKalmanQ',.01,'');proxy('novaEmaAlpha',.01,'');
    const legacySwitch=switchSettingsSection;
    switchSettingsSection=function(event,id){const resolved=aliases[id]||id;legacySwitch(event,resolved);active=resolved;categorySelect.value=resolved;nav.querySelectorAll('button').forEach(b=>{const on=b.dataset.settingsSection===resolved;b.classList.toggle('active',on);if(on)b.setAttribute('aria-current','page');else b.removeAttribute('aria-current');});content.scrollTop=0;const heading=$('settings-'+resolved)?.querySelector('h2');if(event||document.activeElement===categorySelect)heading?.focus({preventScroll:true});sync();syncTuning();};
    const trigger=$('nav-link-config');
    if(trigger){trigger.tabIndex=0;trigger.setAttribute('role','button');trigger.setAttribute('aria-haspopup','dialog');trigger.setAttribute('aria-controls','settingsModal');trigger.addEventListener('keydown',event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();openSettingsModal();}});}
    const legacyOpen=openSettingsModal,legacyClose=closeSettingsModal;
    openSettingsModal=function(){previousFocus=document.activeElement;document.documentElement.classList.add('configuration-open');legacyOpen();theme();sync();switchSettingsSection(null,active);syncTuning();if(typeof refreshEthernetLiveStatus==='function')refreshEthernetLiveStatus();document.querySelectorAll('body > header,body > main,body > footer').forEach(n=>n.inert=true);close.focus();};
    closeSettingsModal=function(){legacyClose();syncTuning();document.documentElement.classList.remove('configuration-open');document.querySelectorAll('body > header,body > main,body > footer').forEach(n=>n.inert=false);previousFocus?.focus?.();};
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
      notice(tr('saving','Saving configuration?'));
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
