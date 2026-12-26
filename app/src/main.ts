import { anyVoice } from "./any-voice.ts";
import { Conductor, FIXED_TEXTS, type Spoken, type State } from "./conductor.ts";
import { realClock } from "./count.ts";
import { Ear, EAR_SAMPLE_RATE, type EarStatus } from "./ears.ts";
import { Downloader } from "./downloader.ts";
import * as engines from "./engines.ts";
import { keyVoice } from "./key-voice.ts";
import { type MicStatus, micVoice } from "./mic-voice.ts";
import { openMic } from "./mic.ts";
import { Player } from "./player.ts";

const FILLERS = ["うーんと……", "えーっとね……", "んーとね……"];

const MIC_HINTS: Record<MicStatus, string> = {
  off: "",
  opening: "マイクをよういしているよ",
  on: "マイクできいているよ",
  failed: "スペースキーをおしているあいだが、こえのかわり",
};

const EAR_HINTS: Record<EarStatus, string> = {
  off: "マイクはきってあるよ",
  opening: "きくじゅんびをしているよ",
  on: "きいているよ。はなしかけてね",
  failed: "マイクがつかえません。文字で話してください",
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
const earBar = $<HTMLElement>("#ears");
const earStatus = $<HTMLElement>("#ear-status");
const earToggle = $<HTMLButtonElement>("#ear-toggle");
const micHint = $<HTMLElement>("#mic");
const stop = $<HTMLButtonElement>("#stop");
const menuOpen = $<HTMLButtonElement>("#menu-open");
const credit = $<HTMLButtonElement>("#credit");
const noticeList = $<HTMLElement>("#notice-list");

const downloader = new Downloader(() => void prepare());
const player = new Player();
let conductor: Conductor<AudioBuffer> | null = null;
/** 声で話すか、文字で話すか。文字のときは、遊びでもマイクを開かない */
let useMic = true;
let playing = false;
/** 会話できるか。準備の間と、エンジンが使えない間は偽 */
let ready = false;
/** 声を聞こうとした回ごとに増やす。準備を待つ間に、やめることがあるため */
let earAttempt = 0;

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

const ear = new Ear({
  open: () => openMic(true, EAR_SAMPLE_RATE),
  transcribe: engines.transcribe,
  listening: () => ready && face.dataset.state === "idle",
  onHeard: (text) => {
    // 聞き違えたときに、そばの大人が事情を分かるように見せる
    showEar("on", `「${text}」ってきこえたよ`);
    void conductor?.hear(text);
  },
  onStatus: (status) => showEar(status),
  onError: (error) => {
    console.error(error);
    // 一度の失敗なら聞き直せる。サーバーが止まっていれば、起動のしかたが出る
    void openEar();
  },
});

function showEar(status: EarStatus, hint = EAR_HINTS[status]) {
  earStatus.dataset.status = status;
  earStatus.textContent = hint;
  layout();
}

/** 声で話すときは、入力欄をしまう。声が使えなければ、文字で話せるように出す */
function layout() {
  const byVoice = useMic && earStatus.dataset.status !== "failed";
  form.hidden = playing || byVoice;
  earToggle.textContent = byVoice ? "もじではなす" : "こえではなす";
  if (!form.hidden) input.focus();
}

/** 話しかけられるのを待つ。声が使えなくても、文字では話せる */
async function openEar() {
  closeEar();
  const attempt = earAttempt;
  showEar("opening");
  const problem = await engines.checkEars().catch(describe);
  if (attempt !== earAttempt) return;
  if (problem) showEar("failed", problem);
  else await ear.open();
}

function closeEar() {
  earAttempt++;
  ear.close();
}

function setReady(value: boolean) {
  ready = value;
  earBar.hidden = !ready;
  input.disabled = !ready;
  send.disabled = !ready;
  layout();
}

/** 遊びの間は入力欄をしまう。スペースキーを声の代わりに使うため */
function showPlay(active: boolean) {
  caption.classList.toggle("count", active);
  playBar.hidden = !active;
  earBar.hidden = active;
  menuOpen.hidden = active;
  playing = active;
  layout();
}

async function openPlayMic() {
  if (!useMic) throw new Error("声を聞くのを切ってある");
  return openMic(true);
}

function showMic(status: MicStatus) {
  micHint.dataset.status = status;
  micHint.textContent = MIC_HINTS[status];
}

function showProblems(problems: string[]) {
  closeEar();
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
  downloader.hide();
  setFace("sleeping");
  caption.textContent = "おきるところだよ……";
  try {
    const missing = (await engines.listModels()).filter((model) => model.missing > 0);
    if (missing.length) {
      caption.textContent = "はじめまして!";
      return downloader.show(missing);
    }
    const problems = await engines.checkEngines();
    if (problems.length) return showProblems(problems);
    // 耳のモデルの読み込みに時間がかかるので、先に始めておく。使えない理由は openEar で出す
    if (useMic) void engines.checkEars().catch(console.error);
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
          // 失敗の後始末をしている間は、待機の顔に戻さない
          onState: (state) => ready && setFace(state),
          onSpeak: (text) => (caption.textContent = text),
          onPlay: showPlay,
          onError: (error) => void recover(error),
          voice: anyVoice([keyVoice(), micVoice(openPlayMic, showMic)], (speaking) =>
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
    if (useMic) void openEar();
  } catch (error) {
    showProblems([describe(error)]);
  }
}

const describe = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** 返事に失敗したとき。エンジンが止まっていれば、起動のしかたを見せる */
async function recover(error: unknown) {
  console.error(error);
  closeEar();
  setReady(false);
  setFace("thinking");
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
earToggle.addEventListener("click", () => {
  // 声が使えなくて文字にしていたときは、もう一度声を試す
  useMic = !useMic || earStatus.dataset.status === "failed";
  if (useMic) void openEar();
  else closeEar();
});
menuOpen.addEventListener("click", () => $<HTMLDialogElement>("#menu").showModal());
credit.addEventListener("click", async () => {
  $<HTMLDialogElement>("#notices").showModal();
  if (noticeList.childElementCount) return;
  try {
    const notices = await engines.notices();
    noticeList.replaceChildren(
      ...notices.map(({ title, text }) => {
        const details = document.createElement("details");
        details.append(
          Object.assign(document.createElement("summary"), { textContent: title }),
          Object.assign(document.createElement("pre"), { textContent: text }),
        );
        return details;
      }),
    );
  } catch (error) {
    noticeList.textContent = describe(error);
  }
});
stop.addEventListener("click", () => conductor?.stopPlay());
window.addEventListener("keydown", (event) => {
  if (event.key === "Escape") conductor?.stopPlay();
});
retry.addEventListener("click", () => void prepare());

void prepare();
