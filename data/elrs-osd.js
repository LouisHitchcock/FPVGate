// Settings for the native ELRS backpack transport; no binding phrase is read back.
function elrsElement(name) { return document.getElementById(`elrs-${name}`); }
function elrsText(key, fallback) {
  return typeof i18n !== 'undefined' ? i18n.t(`settings.osd.elrs_${key}`) : fallback;
}
async function elrsRequest(method, suffix = '', body) {
  const response = await fetch(`/api/elrsosd${suffix}`, { method, body, cache: 'no-store' });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
  return data;
}
function elrsLimits() {
  const column = elrsElement('layout').value === '1';
  elrsElement('row').max = column ? '11' : '13';
  elrsElement('col').max = column ? '36' : '18';
}
async function loadElrsOsd(fill = true) {
  const status = elrsElement('status');
  try {
    const data = await elrsRequest('GET');
    if (fill) {
      for (const key of ['enabled', 'idle', 'clearOnStop']) elrsElement(key).checked = data[key];
      for (const key of ['row', 'col', 'layout', 'pilot']) elrsElement(key).value = data[key];
      elrsElement('phrase').value = '';
      elrsElement('forget').checked = false;
      elrsLimits();
    }
    elrsElement('save').disabled = !!data.restartPending;
    elrsElement('test').disabled = !data.active || !!data.restartPending;
    status.textContent = [
      elrsText(data.active ? 'active' : 'inactive', data.active ? 'ESP-NOW active' : 'ESP-NOW inactive'),
      elrsText(data.configured ? 'paired' : 'unpaired', data.configured ? 'Pairing configured' : 'No pairing configured'),
      elrsText('delivery', 'Radio delivery ACK / failed / send errors') + `: ${data.ackOk} / ${data.ackFail} / ${data.sendErrors}`,
      elrsText('stats', 'Laps / last ms / best 3 ms') + `: ${data.laps} / ${data.lastMs} / ${data.best3Ms}`,
      !data.apMode ? elrsText('ap_required', 'Hotspot mode is required') : '',
      data.restartPending ? elrsText('restarting', 'Saved. Restarting; reconnect shortly.') : ''
    ].filter(Boolean).join('\n');
  } catch (error) { status.textContent = error.message; }
}
async function saveElrsOsd(event) {
  event.preventDefault();
  elrsLimits();
  if (!document.getElementById('elrs-osd').reportValidity()) return;
  const button = elrsElement('save');
  button.disabled = true;
  try {
    const body = new URLSearchParams();
    for (const key of ['enabled', 'idle', 'clearOnStop', 'forget']) body.set(key, elrsElement(key).checked ? '1' : '0');
    for (const key of ['row', 'col', 'layout', 'pilot']) body.set(key, elrsElement(key).value);
    const phrase = elrsElement('phrase').value;
    if (phrase) body.set('phrase', phrase);
    await elrsRequest('POST', '', body);
    elrsElement('phrase').value = '';
    elrsElement('test').disabled = true;
    elrsElement('status').textContent = elrsText('restarting', 'Saved. Restarting; reconnect shortly.');
  } catch (error) {
    elrsElement('status').textContent = error.message;
    button.disabled = false;
  }
}
async function testElrsOsd() {
  const button = elrsElement('test');
  button.disabled = true;
  try {
    await elrsRequest('POST', '/test');
    elrsElement('status').textContent = elrsText('queued', 'Test queued. Check the goggle display; an ACK alone does not confirm rendering.');
  } catch (error) { elrsElement('status').textContent = error.message; }
  finally { button.disabled = false; }
}
document.addEventListener('DOMContentLoaded', () => {
  elrsElement('layout').addEventListener('change', elrsLimits);
  if (window.location.hash === '#elrs-osd') {
    if (typeof openSettingsModal === 'function') openSettingsModal();
    if (typeof switchSettingsSection === 'function') switchSettingsSection(null, 'osd');
  }
});
