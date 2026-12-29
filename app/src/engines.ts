// Rust 側の頭と口を呼ぶ窓口
import { Channel, invoke } from "@tauri-apps/api/core";
import type { Cue, Message, ReplyEvent } from "./conductor.ts";
import type { HeardName } from "./introduction.ts";

/** 話す相手。call は「はるとくん」のような呼び方で、空ならまだ聞いていない */
export type Profile = { call: string; age: number | null };

export type Model = {
  id: string;
  kind: "brain" | "ears" | "voice";
  selected: boolean;
  label: string;
  license: string;
  source: string;
  missing: number;
  /** 声だけにある。画面に出すクレジットと、その声の規約の場所 */
  credit: string | null;
  terms: string | null;
};
/** 見た目、声、性格の組。voice は、声のモデルの id */
export type Avatar = { id: string; label: string; selected: boolean; voice: string };
export type DownloadEvent =
  | { type: "progress"; done: number; total: number; checking: boolean }
  | { type: "done" }
  | { type: "error"; message: string };

/** 選べるモデル。missing は、まだないファイルの大きさ */
export const listModels = () => invoke<Model[]>("list_models");
/** 使うモデルを替える。ファイルは先に取得しておく */
export const selectModel = (id: string) => invoke<void>("select_model", { id });
export const listAvatars = () => invoke<Avatar[]>("list_avatars");
/** アバターを、声ごと替える。声のファイルは先に取得しておく */
export const selectAvatar = (id: string) => invoke<void>("select_avatar", { id });
/** 使っていないモデルを消すと、空く大きさ */
export const unusedSize = () => invoke<number>("unused_size");
export const deleteUnused = () => invoke<void>("delete_unused");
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
/** WAV を書き起こす。言葉がなければ空。yesOrNo は、「うん」「はい」のような答えを待っているとき */
export const transcribe = (wav: ArrayBuffer, yesOrNo: boolean) =>
  invoke<string>("transcribe", wav, { headers: yesOrNo ? { "x-yes-or-no": "1" } : {} });
export const getProfile = () => invoke<Profile>("get_profile");
/** 整えて保存し、保存したものを返す */
export const saveProfile = (profile: Profile) => invoke<Profile>("save_profile", { profile });
/** 名前を聞いた答えから、名前を読み取る */
export const readName = (answer: string) => invoke<HeardName>("read_name", { answer });
/** 使っているものの規約とライセンス */
export const notices = (about: "voice" | "software") => invoke<{ title: string; text: string }[]>("notices", { about });
/** 性能が足りないかもしれないPCなら案内、足りていれば null */
export const checkPc = () => invoke<string | null>("check_pc");
export const cancelReply = () => invoke<void>("cancel_reply");

export function startReply(history: Message[], cue: Cue | null, onEvent: (event: ReplyEvent) => void) {
  const channel = new Channel<ReplyEvent>();
  channel.onmessage = onEvent;
  return invoke<void>("start_reply", { history, cue, channel });
}
