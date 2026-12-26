// Rust 側の頭と口を呼ぶ窓口
import { Channel, invoke } from "@tauri-apps/api/core";
import type { Message, ReplyEvent } from "./conductor.ts";

export type Model = { id: string; label: string; license: string; source: string; missing: number };
export type DownloadEvent =
  | { type: "progress"; done: number; total: number; checking: boolean }
  | { type: "done" }
  | { type: "error"; message: string };

/** 遊ぶのに要るモデル。missing は、まだないファイルの大きさ */
export const listModels = () => invoke<Model[]>("list_models");
/** 止める。受け取った分は残り、次は続きから始まる */
export const cancelDownload = () => invoke<void>("cancel_download");

export function downloadModels(ids: string[], onEvent: (event: DownloadEvent) => void) {
  const channel = new Channel<DownloadEvent>();
  channel.onmessage = onEvent;
  return invoke<void>("download_models", { ids, channel });
}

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
