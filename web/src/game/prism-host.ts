import { Container, Graphics, Sprite, Text, Texture } from '../render/webgl';
import type { ResultData } from './result-view';
import type { GameScore } from './judgment';
import type { PrismStage } from './prism-stage';

function readout(x: number, y: number, size: number, fill: number): Text {
  const label = new Text({ style: {
    fontFamily: 'Consolas, monospace', fontWeight: 'bold', fontSize: size * 2, fill
  } });
  label.scale.set(.5);
  label.position.set(x, y);
  return label;
}

/** Extra scenery is optional; notes, input and scoring always use the existing engine. */
export class PrismHost {
  readonly deck = new Container();
  readonly result = new Container();
  private readonly verdict = readout(139, 178, 24, 0x85f8ff);
  private readonly resultPoints = readout(139, 241, 24, 0xffffff);
  private readonly resultRatio = readout(139, 299, 18, 0x84f2ff);
  private readonly resultCombo = readout(139, 353, 18, 0xffa1e4);
  private readonly points = readout(289, 324, 24, 0xf1faff);
  private readonly accuracy = readout(289, 386, 14, 0xa8f6ff);
  private readonly bar = new Sprite(Texture.WHITE);
  private stage?: PrismStage;
  private canvas?: HTMLCanvasElement;
  private generation = 0;
  private width = 0;
  private height = 0;
  private playing = false;
  private score = -1;
  private percent = -1;

  constructor(texture: Texture) {
    const panel = new Sprite(texture);
    panel.width = 716;
    panel.height = 516;
    this.bar.position.set(290, 430.5);
    this.bar.height = 3;
    this.bar.tint = 0x56f5ff;
    this.deck.addChild(panel, this.points, this.accuracy, this.bar);
    this.deck.visible = false;
    const plate = new Graphics();
    plate.rect(44, 136, 190, 264).fill({ color: 0x08122b, alpha: .96 })
      .stroke({ width: 1, color: 0x4bbfe8 });
    plate.rect(55, 147, 31, 2).fill(0x64fbff);
    plate.rect(192, 387, 31, 2).fill(0xff78d2);
    this.result.addChild(plate);
    const labels = [
      readout(139, 157, 9, 0x95b7ff), this.verdict,
      readout(139, 224, 9, 0x95b7ff), this.resultPoints,
      readout(139, 282, 9, 0x95b7ff), this.resultRatio,
      readout(139, 336, 9, 0x95b7ff), this.resultCombo
    ];
    const headings = ['P R I S M    /    R E S U L T', 'S C O R E', 'S C O R E   R A T I O', 'M A X   C O M B O'];
    for (const [index, label] of labels.entries()) {
      if (index % 2 === 0) label.text = headings[index / 2];
      label.anchor.set(.5, 0);
      this.result.addChild(label);
    }
    this.result.visible = false;
    this.reset();
  }

  activate(surface: HTMLCanvasElement): void {
    const parent = surface.parentElement;
    if (!parent || this.deck.visible) return;
    this.deck.visible = true;
    const generation = ++this.generation;
    const canvas = document.createElement('canvas');
    canvas.className = 'prism-stage';
    canvas.setAttribute('aria-hidden', 'true');
    this.canvas = canvas;
    parent.appendChild(canvas);
    // Keep the 3D bundle out of the initial download. Switching mid-import must
    // never mount a stale layer behind a different skin.
    void import('./prism-stage').then(({ PrismStage }) => {
      if (this.generation !== generation) return;
      if (!canvas.getContext('webgl2', { alpha: true, antialias: true, powerPreference: 'low-power' })) {
        this.fallback();
        return;
      }
      this.stage = new PrismStage(canvas);
      this.stage.resize(this.width, this.height);
      this.stage.frame(performance.now(), this.playing, 0);
      canvas.dataset.ready = 'true';
    }).catch(() => {
      if (this.generation === generation) this.fallback();
    });
  }

  private fallback(): void {
    this.stage?.dispose();
    this.stage = undefined;
    if (this.canvas) {
      this.canvas.dataset.ready = 'fallback';
      this.canvas.style.visibility = 'hidden';
    }
  }

  deactivate(): void {
    if (!this.deck.visible) return;
    ++this.generation;
    this.deck.visible = false;
    this.stage?.dispose();
    this.canvas?.remove();
    this.stage = undefined;
    this.canvas = undefined;
    this.reset();
  }

  resize(width: number, height: number): void {
    this.width = width;
    this.height = height;
    this.stage?.resize(width, height);
  }

  hit(lane: number, combo: number): void {
    this.stage?.hit(lane, .68 + Math.min(1, combo / 80) * .32);
  }

  tick(time: number, combo: number): void {
    this.stage?.frame(time, this.playing, combo);
  }

  showResult(data: ResultData): void {
    this.playing = false;
    const clear = data.outcome === 'result';
    this.verdict.text = clear ? 'CLEAR' : 'FAILED';
    this.verdict.style.fill = clear ? 0x87fbff : 0xff78bd;
    this.points.text = this.resultPoints.text = String(data.score).padStart(7, '0');
    this.accuracy.text = this.resultRatio.text = data.accuracy.toFixed(1) + '%';
    this.resultCombo.text = String(data.maxCombo);
    this.result.visible = true;
  }

  reset(): void {
    this.playing = false;
    this.result.visible = false;
    this.points.text = '0000000';
    this.accuracy.text = '—';
    this.score = this.percent = -1;
    this.bar.visible = false;
  }

  update(time: number, duration: number, score: GameScore): void {
    this.playing = time > 0 && time < duration;
    if (this.score !== score.score) {
      this.score = score.score;
      this.points.text = String(this.score).padStart(7, '0');
    }
    const percent = Math.round(score.accuracy * 10);
    if (this.percent !== percent) {
      this.percent = percent;
      this.accuracy.text = (percent / 10).toFixed(1) + '%';
    }
    this.bar.visible = time > 0 && duration > 0;
    if (this.bar.visible) this.bar.width = 401 * Math.min(1, time / duration);
  }
}