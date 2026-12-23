// Rust 側の頭と口を呼ぶ窓口
import { Channel, invoke } from "@tauri-apps/api/core";
import type { Message, ReplyEvent } from "./conductor.ts";

export const checkEngines = () => invoke<string[]>("check_engines");
export const warmUp = () => invoke<void>("warm_up");
export const synthesize = (text: string) => invoke<ArrayBuffer>("synthesize", { text });
export const cancelReply = () => invoke<void>("cancel_reply");

export function startReply(history: Message[], onEvent: (event: ReplyEvent) => void) {
  const channel = new Channel<ReplyEvent>();
  channel.onmessage = onEvent;
  return invoke<void>("start_reply", { history, channel });
}
