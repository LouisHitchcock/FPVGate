const fs = require('fs');
const path = require('path');
const vm = require('vm');

const script = fs.readFileSync(path.join(__dirname, '../data/script.js'), 'utf8');
const source = script.slice(script.indexOf('let ntfyStatusTimer'), script.indexOf('let sdSetupPoll'));

function page(topic, fetch = jest.fn()) {
  const elements = {
    ntfySection: { hidden: true },
    ntfyTopic: { value: topic },
    ntfySave: { disabled: false },
    ntfyStatus: {},
  };
  const context = vm.createContext({
    fetch,
    document: { getElementById: id => elements[id] },
    i18n: { t: key => key },
    setTimeout: jest.fn(),
    clearTimeout: jest.fn(),
  });
  vm.runInContext(source, context);
  return { ...elements, ...context };
}

test('saving a topic sends only the topic and polls the connection notification status', async () => {
  const fetch = jest.fn()
    .mockResolvedValueOnce({ ok: true })
    .mockResolvedValueOnce({ ok: true, json: async () => ({ topic: 'fpvgate-12345', state: 'waiting' }) });
  const ui = page(' fpvgate-12345 ', fetch);
  await ui.saveNtfyTopic();
  expect(fetch).toHaveBeenNthCalledWith(1, '/api/ntfy', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{"topic":"fpvgate-12345"}',
  });
  expect(ui.ntfyStatus.textContent).toBe('settings.ntfy.waiting');
  expect(ui.setTimeout).toHaveBeenCalledTimes(1);
});

test('a full URL is rejected as a topic', async () => {
  const ui = page('https://ntfy.sh/fpvgate');
  await ui.saveNtfyTopic();
  expect(ui.fetch).not.toHaveBeenCalled();
  expect(ui.ntfyStatus.textContent).toBe('settings.ntfy.invalid');
});

test('saving an empty topic disables notifications', async () => {
  const fetch = jest.fn()
    .mockResolvedValueOnce({ ok: true })
    .mockResolvedValueOnce({ ok: true, json: async () => ({ topic: '', state: 'disabled' }) });
  const ui = page('', fetch);
  await ui.saveNtfyTopic();
  expect(fetch.mock.calls[0][1].body).toBe('{"topic":""}');
  expect(ui.ntfyStatus.textContent).toBe('settings.ntfy.disabled');
  expect(ui.setTimeout).not.toHaveBeenCalled();
});
