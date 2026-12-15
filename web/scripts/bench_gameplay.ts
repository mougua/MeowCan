// bun scripts/bench_gameplay.ts. CPU only; no GPU, audio, DOM or asset I/O.
import { CanMusicRenderer } from '../src/game/renderer';
import { MobileStage } from '../src/game/mobile-stage';
import { JudgmentEngine } from '../src/game/judgment';
import { Texture } from '../src/render/webgl';
import type { PlayableNote } from '../src/parser/vos';

function chart(density: number): PlayableNote[] {
  return Array.from({length: 120 * density}, (_, id) => ({
    id, lane: id % 7, startSec: id / density, startTick: id * 1536 / density,
    durationSec: .5, durationTicks: 768, midiNote: 60, velocity: 100,
    track: 0, isLong: id % 17 === 0, judged: false
  }));
}

const frames = 120 * 120;
function run(density: number, mode: 'render' | 'judge' | 'mobile') {
  const notes = chart(density);
  const engine = new JudgmentEngine();
  engine.setNotes(notes);
  const renderer = new CanMusicRenderer();
  const state = renderer as any;
  state.texNoteSkins = Array(16).fill(Texture.WHITE);
  renderer.prewarmNoteSprites();
  let elapsed = 0;
  if (mode === 'mobile') {
    const mobile = new MobileStage();
    const frame = {
      notes, currentTimeSec: 0, currentTick: 0, stepTicks: 8,
      totalDurationSec: 120, score: engine.score,
      noteStartTick: (n: PlayableNote) => n.startTick!,
      noteEndTick: (n: PlayableNote) => n.startTick! + n.durationTicks!
    };
    const start = performance.now();
    for (let i = 0; i < frames; ++i) {
      frame.currentTimeSec = i / 120;
      frame.currentTick = i * 1536 / 120;
      mobile.render(frame);
    }
    elapsed = performance.now() - start;
  } else if (mode === 'render') {
    let cursor = 0;
    const start = performance.now();
    for (let i = 0; i < frames; ++i) {
      const t = i / 120;
      while (cursor < notes.length && notes[cursor].startSec <= t) notes[cursor++].judged = true;
      renderer.renderFrame(t, notes, engine.score, 120);
    }
    elapsed = performance.now() - start;
  } else {
    const start = performance.now();
    for (let i = 0; i < frames; ++i) engine.update(i / 120);
    elapsed = performance.now() - start;
  }
  return elapsed;
}
for (const mode of ['render', 'judge', 'mobile'] as const) {
  for (const density of [8, 32]) {
    for (let i=0; i<4; i++) run(density, mode);
    const samples = Array.from({length: 15}, () => run(density, mode)).sort((a,b) => a-b);
    console.log(mode, density, 'notes/s, median ms per', frames, 'frames:', samples[7].toFixed(3));
  }
}
