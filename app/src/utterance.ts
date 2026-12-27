// マイクの音から、ひとまとまりの発話を切り出す
import { VoiceDetector } from "./voice-detector.ts";

export const UTTERANCE = {
  /** 声がこれだけ途切れたら、話し終わったとみなす。幼児は言いよどみが長いので、長めにする */
  endMs: 1200,
  /** 途切れがこの長さになったら、終わりと決める前に、聞き取りを始める。待ち時間を短くするため */
  pauseMs: 600,
  /** これより短い声は、物音とみなす */
  minVoiceMs: 200,
  /** これより長い声は、そこで区切る */
  maxMs: 10000,
  /** 声と分かる前の、始まりの部分も使う */
  preRollMs: 300,
};

const FRAME_MS = 20;

/** pause は、ここまでの音で聞き取りを始めてよい知らせ。続けて話せば、もう一度来る。end は、話し終わり */
export type UtteranceEvent = { type: "pause"; samples: Float32Array } | { type: "end" };

export class UtteranceCutter {
  private readonly frameSize: number;
  private readonly detector = new VoiceDetector(UTTERANCE);
  private frame: number[] = [];
  private frames: Float32Array[] = [];
  private now = 0;
  private startedAt: number | null = null;
  /** 最後に知らせた pause が、使える長さだったか */
  private offered = false;

  constructor(sampleRate: number) {
    this.frameSize = (sampleRate * FRAME_MS) / 1000;
  }

  /** いま、使う声が出ているか */
  get hearing(): boolean {
    return this.detector.hearing;
  }

  /** いま溜めている発話と、その続きの声を捨てる。周りの静かさは覚えておく */
  reset() {
    this.frames = [];
    this.startedAt = null;
    this.detector.skip();
  }

  push(samples: Float32Array): UtteranceEvent[] {
    const events: UtteranceEvent[] = [];
    for (const x of samples) {
      this.frame.push(x);
      if (this.frame.length < this.frameSize) continue;
      const frame = new Float32Array(this.frame);
      this.frame = [];
      events.push(...this.pushFrame(frame));
    }
    return events;
  }

  private pushFrame(frame: Float32Array): UtteranceEvent[] {
    this.now += FRAME_MS;
    this.frames.push(frame);
    const power = frame.reduce((sum, x) => sum + x * x, 0) / frame.length;
    const event = this.detector.push(10 * Math.log10(power + 1e-10), this.now);

    if (event?.type === "start") {
      this.startedAt = this.now;
      this.offered = false;
    }
    if (this.startedAt === null) {
      // 声が始まるまでは、始まりに足す分だけを残す
      if (this.frames.length > UTTERANCE.preRollMs / FRAME_MS) this.frames.shift();
      return [];
    }
    if (event?.type === "pause") {
      this.offered = this.now - this.startedAt - UTTERANCE.pauseMs >= UTTERANCE.minVoiceMs;
      return this.offered ? [this.pause()] : [];
    }
    if (event?.type === "end") {
      this.reset();
      return this.offered ? [{ type: "end" }] : [];
    }
    if (this.now - this.startedAt >= UTTERANCE.maxMs) {
      const pause = this.pause();
      // 続きの声は、次に声が始まるまで使わない
      this.reset();
      return [pause, { type: "end" }];
    }
    return [];
  }

  private pause(): UtteranceEvent {
    const samples = new Float32Array(this.frames.length * this.frameSize);
    this.frames.forEach((frame, i) => samples.set(frame, i * this.frameSize));
    return { type: "pause", samples };
  }
}
