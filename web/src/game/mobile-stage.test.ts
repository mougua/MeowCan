import { describe, expect, test } from 'bun:test';
import { Container } from '../render/webgl';
import { MobileStage, type MobileEffectPack, type MobileSkinTheme, DEFAULT_MOBILE_THEME } from './mobile-stage';
import { JudgmentEngine } from './judgment';
import type { PlayableNote } from '../parser/vos';

describe('touch-first mobile stage', () => {
  test('maps the wide lower touch band to all seven lanes', () => {
    const stage = new MobileStage();
    const centers = [97, 184, 271, 358, 445, 532, 619];
    centers.forEach((x, lane) => expect(stage.hitTest(x, 480)).toBe(lane));
    expect(stage.hitTest(10, 480)).toBe(-1);
    expect(stage.hitTest(358, 300)).toBe(-1);
  });

  test('keeps future effect packs isolated behind the HUD extension seam', () => {
    let mountedParent: Container | undefined;
    const effects: MobileEffectPack = { mount: parent => { mountedParent = parent; } };
    const theme: MobileSkinTheme = { ...DEFAULT_MOBILE_THEME, createEffects: () => effects };
    const stage = new MobileStage(theme);
    expect(mountedParent).toBeInstanceOf(Container);
    expect(mountedParent).not.toBe(stage.container);
  });

  test('only revisits nearby notes after catching up and recovers after a seek', () => {
    const stage = new MobileStage();
    const notes: PlayableNote[] = Array.from({ length: 10_000 }, (_, id) => ({
      id, lane: id % 7, startSec: id / 100, startTick: id * 100,
      durationSec: 0, durationTicks: 0, midiNote: 60, velocity: 100,
      track: 0, isLong: false, judged: false
    }));
    let tickReads = 0;
    const input = {
      currentTimeSec: 90, currentTick: 900_000, stepTicks: 8,
      notes, score: new JudgmentEngine().score, totalDurationSec: 100,
      noteStartTick: (note: PlayableNote) => { tickReads++; return note.startTick!; },
      noteEndTick: (note: PlayableNote) => note.startTick!
    };
    stage.render(input);
    tickReads = 0;
    stage.render({ ...input, currentTimeSec: 90.01, currentTick: 900_100 });
    expect(tickReads).toBeLessThan(100);
    stage.render({ ...input, currentTimeSec: 1, currentTick: 10_000 });
    expect((stage as any).candidates.some((note: PlayableNote) => note.id === 100)).toBe(true);
  });
});

test('long body enters continuously from the horizon without teleporting on early press', () => {
  const stage = new MobileStage();
  const state = stage as any;
  const notes: PlayableNote[] = [{
    id: 1, lane: 3, startSec: 1, durationSec: 5, startTick: 1536, durationTicks: 7680,
    midiNote: 60, velocity: 100, track: 0, isLong: true, judged: false
  }];
  const engine = new JudgmentEngine();
  engine.setNotes(notes);
  const render = (t: number) => stage.render({
    currentTimeSec: t, currentTick: t * 1536, stepTicks: 8, notes,
    score: engine.score, totalDurationSec: 10,
    noteStartTick: n => n.startTick!, noteEndTick: n => n.startTick! + n.durationTicks!
  });
  render(.9);
  const headY = state.noteBars[0].y;
  const shapes = state.holdBodies.context.shapes;
  expect(shapes).toHaveLength(2);
  const vertices = shapes[0].points;
  expect(vertices[1]).toBe(72);
  expect(vertices[5]).toBe(headY);
  expect(engine.onKeyDown(3, .9)?.rating).toBe('COOL');
  render(.9);
  expect(state.noteBars[0].y).toBe(headY);
  render(1.5);
  expect(shapes[0].points).toBe(vertices);
  expect(vertices[5]).toBe(452);
  render(6.01);
  expect(shapes).toHaveLength(0);
  expect(state.usedBars).toBe(0);
});
