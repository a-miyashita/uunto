// Rust 側の頭と口を呼ぶ窓口
import { Channel, invoke } from "@tauri-apps/api/core";
import type { Message, ReplyEvent } from "./conductor.ts";

export const checkEngines = () => invoke<string[]>("check_engines");
export const warmUp = () => invoke<void>("warm_up");
export const synthesize = (text: string) => invoke<ArrayBuffer>("synthesize", { text });
/** 声の聞き取りを確かめ、準備する。使えなければ理由、使えれば null */
export const checkEars = () => invoke<string | null>("check_ears");
/** WAV を書き起こす。言葉がなければ空 */
export const transcribe = (wav: ArrayBuffer) => invoke<string>("transcribe", wav);
/** 声に使っているものの規約 */
export const notices = () => invoke<{ title: string; text: string }[]>("notices");
export const cancelReply = () => invoke<void>("cancel_reply");

export function startReply(history: Message[], onEvent: (event: ReplyEvent) => void) {
  const channel = new Channel<ReplyEvent>();
  channel.onmessage = onEvent;
  return invoke<void>("start_reply", { history, channel });
}
