// 音声認識を比べるための録音をとる。
// 使い方: npm run record
// 保存先は private/recordings/ だけ。外へは送らない。書き込みは、開発サーバー（recordings-plugin.ts）が受け持つ
import sentences from "./record-sentences.json";
import { toWav } from "./wav.ts";

/** 音声認識のモデルが受け取る細かさ */
const SAMPLE_RATE = 16000;
/** 止め忘れたときに、録り続けないため */
const MAX_MS = 15000;

const $ = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const sentence = $("#sentence");
const progress = $("#progress");
const bar = $("#bar");
const said = $<HTMLInputElement>("#said");
const status = $("#status");
const prev = $<HTMLButtonElement>("#prev");
const next = $<HTMLButtonElement>("#next");
const record = $<HTMLButtonElement>("#record");
const listen = $<HTMLButtonElement>("#listen");
const whoInputs = [...document.querySelectorAll<HTMLInputElement>("input[name=who]")];

/** 録音したものの、実際に言ったこと */
let saved: Record<string, string> = {};
let index = 0;
/** 「実際に言ったこと」に、どの録音の言葉を出しているか */
let shown = "";
let stopRecording: (() => Promise<void>) | null = null;
let audio: HTMLAudioElement | null = null;

const who = () => whoInputs.find((input) => input.checked)!.value;
const id = () => `${who()}-${String(index + 1).padStart(2, "0")}`;

async function call(path: string, init?: RequestInit): Promise<Response> {
  const res = await fetch(`/recordings/${path}`, init);
  if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
  return res;
}

function show() {
  const done = Object.keys(saved).filter((key) => key.startsWith(who())).length;
  progress.textContent = `${index + 1} / ${sentences.length}（録音ずみ ${done}）`;
  sentence.textContent = sentences[index];
  // 直している途中の言葉を消さないよう、文が変わったときだけ入れ直す
  if (shown !== id()) said.value = saved[id()] ?? sentences[index];
  shown = id();
  const recording = stopRecording !== null;
  record.textContent = recording ? "とめる" : id() in saved ? "とりなおす" : "録音する";
  record.classList.toggle("recording", recording);
  prev.disabled = recording || index === 0;
  next.disabled = recording || index === sentences.length - 1;
  listen.disabled = recording || !(id() in saved);
  for (const input of whoInputs) input.disabled = recording;
}

async function saveText() {
  const text = said.value.trim();
  if (!text) return;
  await call(`${id()}.json`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text }) });
  saved[id()] = text;
}

/** 録音を始める。戻り値を呼ぶと、止めて保存する */
async function startRecording(): Promise<() => Promise<void>> {
  // 遊びと同じ条件で録る（src/mic.ts）
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: false, autoGainControl: false },
  });
  const chunks: Float32Array[] = [];
  let ctx: AudioContext | undefined;
  const close = async () => {
    stream.getTracks().forEach((track) => track.stop());
    bar.style.width = "0";
    await ctx?.close();
  };
  try {
    ctx = new AudioContext({ sampleRate: SAMPLE_RATE });
    await ctx.audioWorklet.addModule(new URL("./recorder-worklet.js", import.meta.url));
    const node = new AudioWorkletNode(ctx, "recorder", { channelCount: 1, channelCountMode: "explicit", numberOfOutputs: 0 });
    node.port.onmessage = ({ data }: MessageEvent<Float32Array>) => {
      chunks.push(data);
      const peak = data.reduce((max, x) => Math.max(max, Math.abs(x)), 0);
      bar.style.width = `${Math.min(100, Math.max(0, 100 + 20 * Math.log10(peak + 1e-5)))}%`;
    };
    ctx.createMediaStreamSource(stream).connect(node);
  } catch (error) {
    await close();
    throw error;
  }
  return async () => {
    await close();
    if (!chunks.length) throw new Error("音が届いていません");
    await call(`${id()}.wav`, { method: "PUT", headers: { "Content-Type": "audio/wav" }, body: toWav(chunks, SAMPLE_RATE) });
    await saveText();
  };
}

/** ボタンの仕事をする。失敗したら画面に出す */
async function run(work: () => Promise<string>) {
  record.disabled = true;
  try {
    status.textContent = await work();
  } catch (error) {
    status.textContent = `できませんでした: ${error instanceof Error ? error.message : error}`;
  } finally {
    record.disabled = false;
    show();
  }
}

let limit: ReturnType<typeof setTimeout> | undefined;
const finish = () =>
  run(async () => {
    clearTimeout(limit);
    const stop = stopRecording!;
    stopRecording = null;
    await stop();
    return "保存しました";
  });

record.addEventListener("click", () => {
  if (stopRecording) return void finish();
  audio?.pause();
  void run(async () => {
    stopRecording = await startRecording();
    limit = setTimeout(finish, MAX_MS);
    return "録音しています。言い終わったら「とめる」を押してください";
  });
});
listen.addEventListener("click", () => {
  audio?.pause();
  // 録り直したあとに、前の音を鳴らさない
  audio = new Audio(`/recordings/${id()}.wav?${Date.now()}`);
  void audio.play();
});
const move = (step: number) => {
  index += step;
  status.textContent = "";
  show();
};
prev.addEventListener("click", () => move(-1));
next.addEventListener("click", () => move(1));
for (const input of whoInputs) input.addEventListener("change", () => move(0));
said.addEventListener("change", () => {
  if (id() in saved) void run(async () => (await saveText(), "言ったことを直しました"));
});

saved = await (await call("")).json();
show();
