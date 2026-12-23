import type { VoiceSource } from "./count.ts";

/** スペースキーを押している間を、声が出ている間とみなす。マイクをつなぐまでの代わり */
export function keyVoice(onChange: (speaking: boolean) => void): VoiceSource {
  return {
    listen(onStart, onEnd) {
      let down = false;
      const set = (next: boolean) => {
        if (next === down) return;
        down = next;
        onChange(down);
        (down ? onStart : onEnd)();
      };
      const onKey = (event: KeyboardEvent) => {
        if (event.code !== "Space") return;
        // ボタンが押されたことになるのを防ぐ
        event.preventDefault();
        // 押し続けたときの繰り返しは、新しい声として扱わない
        if (!event.repeat) set(event.type === "keydown");
      };
      // 窓が裏に回ると、キーを離した知らせが来ない
      const onBlur = () => set(false);
      window.addEventListener("keydown", onKey);
      window.addEventListener("keyup", onKey);
      window.addEventListener("blur", onBlur);
      return () => {
        window.removeEventListener("keydown", onKey);
        window.removeEventListener("keyup", onKey);
        window.removeEventListener("blur", onBlur);
        if (down) onChange(false);
      };
    },
  };
}
