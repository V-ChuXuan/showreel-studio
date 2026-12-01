// score.tone.js — tier-2 audio: Tone.js rendered offline in the headless browser.
// Uses pure built-in Tone.js synths + room reverb + glue compression (zero external sample downloads).
import * as TL from './timeline.js';

const DUR = Number(TL.DUR) > 0 ? Number(TL.DUR) : 30;
const BPM = Number(TL.BPM) > 0 ? Number(TL.BPM) : 108;
const b = typeof TL.b === 'function' ? TL.b : (beats) => (beats * 60) / BPM;
const CUES = Array.isArray(TL.CUES) ? TL.CUES : [];

export { DUR };

export default async function score(Tone, kit) {
  const { transport } = kit;
  transport.bpm.value = BPM;

  // Master chain: gentle glue compression -> airy room reverb -> destination
  const verb = new Tone.Reverb({ decay: 2.6, wet: 0.24 }).toDestination();
  const bus = new Tone.Compressor({ threshold: -18, ratio: 3, attack: 0.015, release: 0.22 }).connect(verb);

  // Warm electric-piano-like pluck synth (100% offline, no external mp3 samples)
  const keys = new Tone.PolySynth(Tone.Synth, {
    oscillator: { type: 'triangle' },
    envelope: { attack: 0.015, decay: 0.45, sustain: 0.18, release: 1.1 },
    volume: -14,
  }).connect(bus);

  // Airy warm pad & soft sub bass
  const pad = new Tone.PolySynth(Tone.FMSynth, {
    harmonicity: 1.5,
    modulationIndex: 1.8,
    envelope: { attack: 0.65, release: 1.8 },
    volume: -21,
  }).connect(bus);
  const sub = new Tone.MonoSynth({
    oscillator: { type: 'sine' },
    envelope: { attack: 0.02, release: 0.45 },
    volume: -18,
  }).connect(bus);
  const kick = new Tone.MembraneSynth({ volume: -11 }).connect(bus);
  const hat = new Tone.NoiseSynth({
    noise: { type: 'white' },
    envelope: { attack: 0.001, decay: 0.035, sustain: 0 },
    volume: -22,
  }).connect(bus);

  const prog = [
    ['A3', 'C4', 'E4', 'G4'],
    ['F3', 'A3', 'C4', 'E4'],
    ['C4', 'E4', 'G4', 'B4'],
    ['G3', 'C4', 'D4', 'G4'],
  ];
  const barDur = b(4);
  const bars = Math.max(1, Math.ceil(DUR / barDur));

  for (let bar = 0; bar < bars; bar++) {
    const t = b(bar * 4);
    if (t >= DUR - 0.1) break;
    const chord = prog[bar % prog.length];
    const hold = Math.min(barDur * 0.92, Math.max(0.2, DUR - t - 0.05));
    pad.triggerAttackRelease(chord, hold, t, 0.48);
    sub.triggerAttackRelease(Tone.Frequency(chord[0]).transpose(-12), Math.min(b(3.2), hold), t, 0.65);

    chord.forEach((n, i) => {
      const nt = t + b(i * 0.5 + 0.5);
      if (nt < DUR - 0.15) {
        keys.triggerAttackRelease(Tone.Frequency(n).transpose(12), b(0.9), nt, 0.45);
      }
    });

    for (let k = 0; k < 4; k++) {
      const kt = t + b(k);
      if (bar >= 1 && kt < DUR - 0.1) {
        kick.triggerAttackRelease('C1', '8n', kt, 0.55);
      }
      const ht = t + b(k + 0.5);
      if (ht < DUR - 0.1) {
        hat.triggerAttackRelease('16n', ht, 0.35);
      }
    }
  }

  for (const c of CUES) {
    if (c?.sfx === 'impact' && Number.isFinite(c.t) && c.t < DUR - 0.2) {
      kick.triggerAttackRelease('A0', '2n', c.t, 0.85);
      keys.triggerAttackRelease(['A2', 'E3'], 1.2, c.t, 0.7);
    }
  }
}
