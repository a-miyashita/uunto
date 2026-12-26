import { anyVoice } from "./any-voice.ts";
import { Conductor, FIXED_TEXTS, type Spoken, type State } from "./conductor.ts";
import { realClock } from "./count.ts";
import * as engines from "./engines.ts";
import { keyVoice } from "./key-voice.ts";
import { type MicStatus, micVoice } from "./mic-voice.ts";
import { openMic } from "./mic.ts";
import { Player } from "./player.ts";

const FILLERS = ["うーんと……", "えーっとね……", "んーとね……"];

/** モデルがGPUから外れないように読み込み直す間隔。config.rs の KEEP_ALIVE（30分）より短くする */
const KEEP_WARM_MS = 20 * 60 * 1000;

const MIC_HINTS: Record<MicStatus, string> = {
  off: "",
  opening: "マイクをよういしているよ",
  on: "マイクできいているよ",
  failed: "マイクがつかえないので、スペースキーをおしているあいだが、こえのかわり",
};

const $ = <T extends Element>(selector: string) => document.querySelector<T>(selector)!;
const face = $<SVGSVGElement>("#face");
const mouth = $<SVGEllipseElement>("#mouth");
const caption = $<HTMLElement>("#caption");
const setup = $<HTMLElement>("#setup");
const problemList = $<HTMLElement>("#problems");
const retry = $<HTMLButtonElement>("#retry");
const form = $<HTMLFormElement>("#form");
const input = $<HTMLInputElement>("#text");
const send = $<HTMLButtonElement>("#send");
const playBar = $<HTMLElement>("#play");
const micHint = $<HTMLElement>("#mic");
const stop = $<HTMLButtonElement>("#stop");

const player = new Player();
let conductor: Conductor<AudioBuffer> | null = null;

const synthesize = async (text: string) => player.decode(await engines.synthesize(text));

const fixedClips = new Map<string, Promise<AudioBuffer>>();
/** 決まった声は一度だけ作り、使い回す */
function fixed(text: string): Promise<AudioBuffer> {
  let clip = fixedClips.get(text);
  if (!clip) {
    clip = synthesize(text);
    fixedClips.set(text, clip);
    // 失敗は残さず、次に使うときに作り直す
    clip.catch(() => fixedClips.delete(text));
  }
  return clip;
}

function setFace(state: State | "sleeping") {
  const wasTalking = face.dataset.state === "talking";
  face.dataset.state = state;
  if (state === "talking" && !wasTalking) requestAnimationFrame(moveMouth);
}

function moveMouth() {
  if (face.dataset.state !== "talking") return;
  mouth.setAttribute("ry", String(4 + player.level() * 28));
  requestAnimationFrame(moveMouth);
}

function setReady(ready: boolean) {
  input.disabled = !ready;
  send.disabled = !ready;
  if (ready) input.focus();
}

/** 遊びの間は入力欄をしまう。スペースキーを声の代わりに使うため */
function showPlay(active: boolean) {
  caption.classList.toggle("count", active);
  playBar.hidden = !active;
  form.hidden = active;
  if (!active) input.focus();
}

function showMic(status: MicStatus) {
  micHint.dataset.status = status;
  micHint.textContent = MIC_HINTS[status];
}

function showProblems(problems: string[]) {
  setReady(false);
  setFace("sleeping");
  caption.textContent = "まだおきられないみたい";
  problemList.replaceChildren(
    ...problems.map((text) => Object.assign(document.createElement("li"), { textContent: text })),
  );
  setup.hidden = false;
}

/** 頭と口が使えるか確かめ、読み込みと相づちの合成を済ませる */
async function prepare() {
  setReady(false);
  setup.hidden = true;
  setFace("sleeping");
  caption.textContent = "おきるところだよ……";
  try {
    const problems = await engines.checkEngines();
    if (problems.length) return showProblems(problems);
    await engines.warmUp();
    if (!conductor) {
      const fillers: Spoken<AudioBuffer>[] = [];
      for (const text of FILLERS) fillers.push({ text, clip: await synthesize(text) });
      for (const text of FIXED_TEXTS) await fixed(text);
      conductor = new Conductor(
        {
          startReply: engines.startReply,
          cancelReply: engines.cancelReply,
          synthesize,
          fixed,
          play: (clip) => player.play(clip),
          stop: () => player.stop(),
          onState: setFace,
          onSpeak: (text) => (caption.textContent = text),
          onPlay: showPlay,
          onError: (error) => void recover(error),
          voice: anyVoice([keyVoice(), micVoice(() => openMic(true), showMic)], (speaking) =>
            face.toggleAttribute("data-hearing", speaking),
          ),
          clock: realClock,
        },
        fillers,
      );
    }
    setFace("idle");
    caption.textContent = "おはなし、しよう!";
    setReady(true);
  } catch (error) {
    showProblems([describe(error)]);
  }
}

const describe = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** 返事に失敗したとき。エンジンが止まっていれば、起動のしかたを見せる */
async function recover(error: unknown) {
  console.error(error);
  setReady(false);
  const problems = await engines.checkEngines().catch(() => []);
  showProblems(problems.length ? problems : [describe(error)]);
}

form.addEventListener("submit", (event) => {
  event.preventDefault();
  const text = input.value.trim();
  if (!text || !conductor) return;
  input.value = "";
  void conductor.hear(text);
});
stop.addEventListener("click", () => conductor?.stopPlay());
window.addEventListener("keydown", (event) => {
  if (event.key === "Escape") conductor?.stopPlay();
});
retry.addEventListener("click", () => void prepare());

void prepare();
setInterval(() => {
  // 話している最中なら、その返事がモデルを残してくれる
  if (face.dataset.state === "idle") engines.warmUp().catch(console.error);
}, KEEP_WARM_MS);
