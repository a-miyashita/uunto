import type { VoiceSource } from "./count.ts";

/** いくつかの窓口を1つにまとめる。どれかで声が出ていれば、声が出ているとみなす */
export function anyVoice(sources: VoiceSource[], onChange: (speaking: boolean) => void): VoiceSource {
  return {
    listen(onStart, onEnd) {
      let active = 0;
      const unlisten = sources.map((source) =>
        source.listen(
          () => {
            if (active++ > 0) return;
            onChange(true);
            onStart();
          },
          (agoMs) => {
            if (--active > 0) return;
            onChange(false);
            onEnd(agoMs);
          },
        ),
      );
      return () => {
        for (const stop of unlisten) stop();
        if (active > 0) onChange(false);
      };
    },
  };
}
