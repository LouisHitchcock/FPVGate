/** @jest-environment node */
// Runs C5Link::handleRecord() on records as the C5 sends them.
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

test('C5 samples are never stamped ahead of the gate clock', () => {
  const root = path.resolve(__dirname, '..');
  const source = fs.readFileSync(path.join(root, 'lib/C5LINK/c5link.cpp'), 'utf8').replace(/\r\n/g, '\n');
  const start = source.indexOf('void C5Link::handleRecord(');
  const method = source.slice(start, source.indexOf('\n}\n', start) + 3);
  const harness = `
#include <cassert>
#include <cstdint>
#include <cstring>
static uint32_t clockUs = 0;
uint32_t micros() { return clockUs; }
struct C5Link {
  static constexpr uint8_t C5_MAX_PILOTS = 8;
  static constexpr uint8_t SAMPLE_QUEUE_DEPTH = 128;
  struct Sample { uint16_t value; uint32_t timestampUs; };
  uint8_t rec_[64] = {}, recLen_ = 0, lastCycleSeq_ = 0, clockLeak_ = 0, clockLateRun_ = 0, activePilot_ = 0;
  uint8_t sampleHead_[8] = {}, sampleTail_[8] = {};
  uint16_t sentSlots_[8] = {}, rssi_[8] = {};
  uint32_t lastLineMs_ = 0, badShapes_ = 0, badRecords_ = 0, scanRecords_ = 0, sampleSequenceGaps_ = 0;
  uint32_t sampleQueueDrops_ = 0, acceptedSamples_ = 0, clockOffset_ = 0;
  bool heardAny_ = false, online_ = false, storagePauseSent_ = false, scanMode_ = true, awaitingScanAck_ = false;
  bool cycleSeqValid_ = false, clockValid_ = false, spectrumOverrideActive_ = false;
  Sample sampleQueue_[8][SAMPLE_QUEUE_DEPTH];
  void handleRecord(uint32_t nowMs);
};
${method}
int main() {
  const uint32_t c5AheadUs = 4000000000u, stepUs = 115, sendUs = 200;
  C5Link link;
  for (int i = 0; i < 8; ++i) link.sentSlots_[i] = 5658 + i;
  // Starts so that the gate's 32-bit clock wraps part way through.
  uint32_t t0 = 0xFFFFFFFFu - 500000u;
  for (int n = 0; n < 2000; ++n, t0 += 1000) {
    uint8_t *p = link.rec_ + 1;
    link.recLen_ = 7 + 4 * 8;
    const uint32_t c5T0 = t0 + c5AheadUs;
    p[0] = 'M'; p[1] = (uint8_t)n; memcpy(p + 2, &c5T0, 4); p[6] = 0xFF;
    const bool lastFailed = n % 5 == 0;
    for (int i = 0; i < 8; ++i) {
      const uint16_t raw = lastFailed && i == 7 ? 0x8000u : 100, dt = lastFailed && i == 7 ? 0xFFFFu : i * stepUs;
      memcpy(p + 7 + 4 * i, &raw, 2); memcpy(p + 9 + 4 * i, &dt, 2);
    }
    const uint32_t jitterUs = (n * 37) % 300;
    clockUs = t0 + 7 * stepUs + sendUs + jitterUs;
    link.handleRecord(0);
    for (int i = 0; i < 8; ++i) {
      if (lastFailed && i == 7) continue;
      const uint8_t newest = (link.sampleHead_[i] + C5Link::SAMPLE_QUEUE_DEPTH - 1) % C5Link::SAMPLE_QUEUE_DEPTH;
      const uint32_t stamp = link.sampleQueue_[i][newest].timestampUs;
      assert((int32_t)(clockUs - stamp) >= -1);
      // Late by the time taken to send the record, plus drift allowance.
      const int32_t lateUs = (int32_t)(stamp - (t0 + i * stepUs));
      if (n > 100) assert(lateUs >= (int32_t)sendUs - 1 && lateUs <= (int32_t)sendUs + 50);
    }
  }
}`;
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'fpvgate-c5-clock-'));
  const executable = path.join(temp, process.platform === 'win32' ? 'test.exe' : 'test');
  const compiler = process.env.CXX || (process.platform === 'win32' && fs.existsSync('C:/Strawberry/c/bin/g++.exe')
    ? 'C:/Strawberry/c/bin/g++.exe' : 'g++');
  try {
    fs.writeFileSync(path.join(temp, 'test.cpp'), harness);
    execFileSync(compiler, ['-std=c++17', path.join(temp, 'test.cpp'), '-o', executable], { stdio: 'pipe' });
    execFileSync(executable, { stdio: 'pipe' });
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
}, 30000);
