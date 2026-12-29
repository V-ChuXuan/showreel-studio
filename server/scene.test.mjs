import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildSceneEnhancementContext } from './enhancements.mjs';
import { repairSceneAfterRenderFailure, runStepScene } from './runner.mjs';

function tempScene(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scene-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

for (const step of [runStepScene, repairSceneAfterRenderFailure]) {
  test(`${step.name} accepts a complete scene before rendering`, async (t) => {
    const workDir = tempScene(t);
    fs.mkdirSync(path.join(workDir, 'assets', 'starter'), { recursive: true });
    fs.mkdirSync(path.join(workDir, 'scripts'));
    fs.writeFileSync(path.join(workDir, 'scripts', 'render.mjs'), '// Offline renderer stub');
    const html = '<script>window.render = t => {}</script>';
    const timeline = 'export const DUR = 8;';
    const text = ['### timeline.js', '```js', timeline, '```', '### index.html', '```html', html, '```'].join('\n');
    const result = await step({
      run: { workDir, id: 'fixture' }, skillPath: workDir,
      task: { inputContent: 'fixture', resolution: '1920x1080' }, error: new Error('fixture'),
    }, async () => ({ text, elapsedMs: 1 }));
    assert.equal(result.ok, true);
    assert.equal(fs.readFileSync(path.join(workDir, 'index.html'), 'utf8'), html);
    assert.equal(fs.readFileSync(path.join(workDir, 'timeline.js'), 'utf8'), timeline);
  });

  test(`${step.name} rejects HTML alone before replacing scene files`, async (t) => {
    const workDir = tempScene(t);
    const run = { workDir, id: 'fixture' };
    const html = path.join(workDir, 'index.html');
    const timeline = path.join(workDir, 'timeline.js');
    fs.writeFileSync(html, 'original');
    fs.writeFileSync(timeline, 'existing');
    const args = { run, skillPath: workDir, task: { inputContent: 'fixture' }, error: new Error('fixture') };
    // A mislabeled JS fence can also match the timeline language fallback.
    for (const lang of ['html', 'js']) {
      const text = '### index.html\n```' + lang + '\n<script>window.render = t => {}</script>\n```';
      await assert.rejects(step(args, async () => ({ text })), /timeline\.js/);
    }
    assert.equal(fs.readFileSync(html, 'utf8'), 'original');
    assert.equal(fs.readFileSync(timeline, 'utf8'), 'existing');
  });
}

test('focus uses compact section anchors only when available', (t) => {
  const dir = tempScene(t);
  const context = () => buildSceneEnhancementContext({ enhancements: ['narration_sync_focus'] }, dir);
  assert.equal(context().userExtra, '');
  assert.doesNotMatch(context().systemExtra, /逐句时间戳|完全同步/);
  fs.mkdirSync(path.join(dir, 'audio'));
  const cues = Array.from({ length: 600 }, (_, i) => ({ start: i * 5, end: i * 5 + 5, text: `句${i}` }));
  fs.writeFileSync(path.join(dir, 'audio', 'subtitles.json'), JSON.stringify({ cues }));
  const { systemExtra, userExtra } = context();
  assert.match(userExtra, /约 15 秒/);
  assert.match(systemExtra, /有明确逐句时间时按其对齐/);
  assert.match(userExtra, /\[0\.0s–15\.0s\] 句0…\n\[15\.0s–30\.0s\] 句3…/);
  assert.ok(userExtra.split('\n').slice(1).join('\n').length <= 1600);
  assert.doesNotMatch(systemExtra + userExtra, /口播逐句时间戳|完全同步/);
});
