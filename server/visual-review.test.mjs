import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { reviewAndRepairStills } from './runner.mjs';

test('visual review only accepts explicit PASS and actionable FIX', async (t) => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'visual-review-'));
  t.after(() => fs.rmSync(workDir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(workDir, 'qa/stills'), { recursive: true });
  fs.writeFileSync(path.join(workDir, 'qa/stills/sheet.png'), 'fixture');
  fs.writeFileSync(path.join(workDir, 'index.html'), 'original');
  for (const [reply, status, count] of [
    [' PASS\n', /\] PASS$/, 1],
    ['', /EMPTY/, 1], [null, /EMPTY/, 1], ['无法判断', /INVALID/, 1],
    ['PASS\nFIX: overlap', /INVALID/, 1], ['FIX:  ', /INVALID/, 1],
    ['FIX：重叠', /修复输出无效/, 2], ['FIX: overlap', /修复输出无效/, 2],
    [new Error('offline'), /跳过/, 1],
  ]) {
    let calls = 0;
    const result = await reviewAndRepairStills({ run: { workDir, id: 'test' }, task: {} }, async () => {
      calls++;
      if (reply instanceof Error) throw reply;
      return { text: calls === 1 ? reply : '' };
    });
    assert.match(result, status);
    assert.equal(calls, count);
  }
});
