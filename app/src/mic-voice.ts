import type { VoiceSource } from "./count.ts";
import type { Mic } from "./mic.ts";
import { VoiceDetector } from "./voice-detector.ts";

const SAMPLE_MS = 20;
/** 開いた直後にこれより小さければ、まだ音が届いていない */
const NO_SIGNAL_DB = -99;

/** opening は開くのを待つ間、on は開いている間、failed は使えなかったとき */
export type MicStatus = "off" | "opening" | "on" | "failed";

/** マイクに入る音の大きさから、声の始まりと終わりを知らせる。聞いている間だけマイクを開く */
export function micVoice(open: () => Promise<Mic>, onStatus: (status: MicStatus) => void): VoiceSource {
  return {
    listen(onStart, onEnd) {
      let mic: Mic | null = null;
      let timer: ReturnType<typeof setInterval> | undefined;
      let speaking = false;
      let active = true;

      const close = (status: MicStatus) => {
        if (!active) return;
        active = false;
        clearInterval(timer);
        mic?.close();
        onStatus(status);
      };
      const fail = (error: unknown) => {
        if (!active) return;
        console.error("マイクを使えない", error);
        close("failed");
        if (speaking) onEnd();
      };

      onStatus("opening");
      open().then((opened) => {
        // 開くのを待つ間に、遊びが終わることがある
        if (!active) return opened.close();
        mic = opened;
        // 頼んでも効かないことがある。ロボットの声で勝手に進むのを防ぐため、使わない
        if (!mic.settings.echoCancellation) return fail(new Error("エコー除去が効いていない"));
        mic.onLost(() => fail(new Error("マイクが外れた")));
        onStatus("on");
        const detector = new VoiceDetector();
        let arrived = false;
        timer = setInterval(() => {
          const db = opened.level();
          // 届き始めた後の無音は、マイクの消音などによる本物の静けさなので、声の終わりとして扱う
          arrived ||= db > NO_SIGNAL_DB;
          if (!arrived) return;
          const event = detector.push(db, performance.now());
          if (!event || event.type === "pause") return;
          speaking = event.type === "start";
          if (event.type === "start") onStart();
          else onEnd(event.agoMs);
        }, SAMPLE_MS);
      }).catch(fail);

      return () => close("off");
    },
  };
}
