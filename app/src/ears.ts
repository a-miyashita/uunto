// 話しかけられるのを待つ耳。マイクの音から発話を切り出し、聞き取った言葉を渡す
import type { Mic } from "./mic.ts";
import { UtteranceCutter } from "./utterance.ts";
import { toWav } from "./wav.ts";

/** 音声認識のモデルが受け取る細かさ */
export const EAR_SAMPLE_RATE = 16000;

/** off は切ってある、opening は開くのを待つ間、on は開いている間、failed はマイクが使えなかったとき */
export type EarStatus = "off" | "opening" | "on" | "failed";

export interface EarDeps {
  open(): Promise<Mic>;
  transcribe(wav: ArrayBuffer): Promise<string>;
  /** いま話しかけてよいか。考えている間、話している間、遊びの間は聞かない */
  listening(): boolean;
  onHeard(text: string): void;
  /** 聞いてよい間に、声が出始めたか、止まった */
  onHearing(hearing: boolean): void;
  onStatus(status: EarStatus): void;
  /** 聞き取りに失敗した。マイクは開いたまま */
  onError(error: unknown): void;
}

export class Ear {
  private readonly deps: EarDeps;
  private mic: Mic | null = null;
  /** 開いた回ごとに増やす。閉じた後に届いたものを捨てるため */
  private session = 0;
  private hearing = false;

  constructor(deps: EarDeps) {
    this.deps = deps;
  }

  async open() {
    this.close();
    const session = this.session;
    const { deps } = this;
    deps.onStatus("opening");
    try {
      const mic = await deps.open();
      if (session !== this.session) return mic.close();
      this.mic = mic;
      // ロボットの声に返事をしないため、エコー除去が効かなければ使わない
      if (!mic.settings.echoCancellation) throw new Error("エコー除去が効いていない");
      mic.onLost(() => {
        if (session === this.session) this.fail(new Error("マイクが外れた"));
      });
      const cutter = new UtteranceCutter(EAR_SAMPLE_RATE);
      let words: Promise<string> = Promise.resolve("");
      let was = false;
      await mic.onSamples((samples) => {
        if (session !== this.session) return;
        const listening = deps.listening();
        // 聞いてよくなる前からの声は使わない
        if (listening !== was) cutter.reset();
        was = listening;
        // 聞かない間も、周りの静かさは測り続ける
        for (const event of cutter.push(samples)) {
          if (!listening) continue;
          if (event.type === "pause") {
            words = deps.transcribe(toWav([event.samples], EAR_SAMPLE_RATE));
            // 続けて話したときは、この結果を誰も受け取らない
            words.catch(() => {});
          } else void this.finish(words, session);
        }
        this.setHearing(listening && cutter.hearing);
      });
      if (session === this.session) deps.onStatus("on");
    } catch (error) {
      if (session === this.session) this.fail(error);
    }
  }

  close() {
    this.session++;
    this.mic?.close();
    this.mic = null;
    this.setHearing(false);
    this.deps.onStatus("off");
  }

  private setHearing(hearing: boolean) {
    if (hearing === this.hearing) return;
    this.hearing = hearing;
    this.deps.onHearing(hearing);
  }

  private async finish(words: Promise<string>, session: number) {
    try {
      const text = await words;
      // 聞き取りを待つ間に、文字で話しかけられることがある
      if (text && session === this.session && this.deps.listening()) this.deps.onHeard(text);
    } catch (error) {
      if (session === this.session) this.deps.onError(error);
    }
  }

  private fail(error: unknown) {
    console.error("マイクが使えない", error);
    this.close();
    this.deps.onStatus("failed");
  }
}
