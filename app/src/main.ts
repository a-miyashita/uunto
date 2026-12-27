import { anyVoice } from "./any-voice.ts";
import { readable } from "./call.ts";
import { Conductor, FIXED_TEXTS, type Spoken, type State } from "./conductor.ts";
import { realClock } from "./count.ts";
import { gigabytes } from "./amount.ts";
import { Ear, EAR_SAMPLE_RATE, type EarStatus } from "./ears.ts";
import { Downloader } from "./downloader.ts";
import * as engines from "./engines.ts";
import { greetingAt } from "./greeting.ts";
import { Introduction } from "./introduction.ts";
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

const FIRST_DOWNLOAD =
  "はじめる前に、ロボットを動かすデータをダウンロードします。大人の人が操作してください。会話や声を外へ送ることはありません。";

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
const menu = $<HTMLDialogElement>("#menu");
const menuStatus = $<HTMLElement>("#menu-status");
const selects = { voice: $<HTMLSelectElement>("#voice-select"), brain: $<HTMLSelectElement>("#brain-select") };
const deleteUnused = $<HTMLButtonElement>("#delete-unused");
const credit = $<HTMLButtonElement>("#credit");
const profileForm = $<HTMLFormElement>("#profile");
const profileStatus = $<HTMLElement>("#profile-status");
const callInput = $<HTMLInputElement>("#call");
const ageInput = $<HTMLInputElement>("#age");

const downloader = new Downloader();
const player = new Player();
let conductor: Conductor<AudioBuffer> | null = null;
/** 相づちの声。声を替えたら作り直す */
const fillers: Spoken<AudioBuffer>[] = [];
let models: engines.Model[] = [];
/** 話す相手。名前を聞くまで、ふだんの会話は始めない */
let profile: engines.Profile = { call: "", age: null };
/** 準備の最中か。この間は、モデルを替えられない */
let preparing = false;
/** 声で話すか、文字で話すか。文字のときは、遊びでもマイクを開かない */
let useMic = true;
let playing = false;
/** 会話できるか。準備の間と、エンジンが使えない間は偽 */
let ready = false;
/** 声を聞こうとした回ごとに増やす。準備を待つ間に、やめることがあるため */
let earAttempt = 0;

const synthesize = async (text: string, calls = [profile.call]) =>
  player.decode(await engines.synthesize(readable(text, calls)));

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

/** 声が聞こえている間、アンテナのランプの色を変える */
const showHearing = (hearing: boolean) => face.toggleAttribute("data-hearing", hearing);

function moveMouth() {
  if (face.dataset.state !== "talking") return;
  mouth.setAttribute("ry", String(4 + player.level() * 28));
  requestAnimationFrame(moveMouth);
}

const introduction = new Introduction<AudioBuffer>(
  {
    readName: engines.readName,
    save: async (call) => {
      profile = await engines.saveProfile({ ...profile, call });
      // 相手のことを足した指示文を、次の発言までに読ませておく
      engines.warmUp().catch(console.error);
    },
    synthesize,
    play: (clip) => player.play(clip),
    stop: () => player.stop(),
    onState: (state) => ready && setFace(state),
    onSpeak: (text) => (caption.textContent = text),
    onError: (error) => void recover(error),
  },
  fillers,
);

function hear(text: string) {
  if (!profile.call) return void introduction.hear(text);
  // 名前を覚えた後のあいさつを、まだ話していることがある
  introduction.quit();
  void conductor?.hear(text);
}

const ear = new Ear({
  open: () => openMic(true, EAR_SAMPLE_RATE),
  transcribe: (wav) => engines.transcribe(wav, !profile.call && introduction.wantsYesOrNo),
  listening: () => ready && face.dataset.state === "idle",
  onHeard: (text) => {
    // 聞き違えたときに、そばの大人が事情を分かるように見せる
    showEar("on", `「${text}」ってきこえたよ`);
    hear(text);
  },
  onHearing: showHearing,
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
  introduction.quit();
  closeEar();
  setReady(false);
  setFace("sleeping");
  caption.textContent = "まだおきられないみたい";
  problemList.replaceChildren(
    ...problems.map((text) => Object.assign(document.createElement("li"), { textContent: text })),
  );
  setup.hidden = false;
}

/**
 * 頭と口が使えるか確かめ、読み込みと相づちの合成を済ませる。
 * モデルが足りないときと、使えないときは、その画面を出す
 */
async function prepare(notice?: string): Promise<"ready" | "missing" | "failed"> {
  preparing = true;
  setReady(false);
  setup.hidden = true;
  downloader.hide();
  setFace("sleeping");
  caption.textContent = "おきるところだよ……";
  try {
    profile = await engines.getProfile();
    models = await engines.listModels();
    const warning = await engines.checkPc();
    $("#pc-warning").textContent = warning ?? "";
    const missing = models.filter((model) => model.selected && model.missing > 0);
    if (missing.length) {
      caption.textContent = "はじめまして!";
      downloader.show(missing, FIRST_DOWNLOAD, () => void prepare());
      return "missing";
    }
    const problems = await engines.checkEngines();
    if (problems.length) {
      showProblems(warning ? [...problems, warning] : problems);
      return "failed";
    }
    // 耳のモデルの読み込みに時間がかかるので、先に始めておく。使えない理由は openEar で出す
    if (useMic) void engines.checkEars().catch(console.error);
    await engines.warmUp();
    if (!fillers.length) {
      const made: Spoken<AudioBuffer>[] = [];
      for (const text of FILLERS) made.push({ text, clip: await synthesize(text) });
      fillers.push(...made);
    }
    for (const text of FIXED_TEXTS) await fixed(text);
    conductor ??= new Conductor(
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
        voice: anyVoice([keyVoice(), micVoice(openPlayMic, showMic)], showHearing),
        clock: realClock,
      },
      fillers,
    );
    setReady(true);
    if (useMic) void openEar();
    wake(notice);
    return "ready";
  } catch (error) {
    showProblems([describe(error)]);
    return "failed";
  } finally {
    preparing = false;
  }
}

/**
 * 声をかけて起きる。話し始めるまでは眠った顔のままなので、この声が、起きた合図になる。
 * 名前を知らなければ、名前を聞く。notice があれば、声をかけずに見せる
 */
function wake(notice?: string) {
  if (!profile.call) return void introduction.start();
  if (!notice) return void conductor?.greet(`${profile.call}、${greetingAt(new Date().getHours())}`);
  setFace("idle");
  caption.textContent = notice;
}

/** 替えたいモデルがなければ取得し、そろってから替える */
function switchModel(model: engines.Model) {
  menu.close();
  introduction.quit();
  conductor?.quit();
  closeEar();
  setReady(false);
  setup.hidden = true;
  setFace("sleeping");
  if (!model.missing) return void applyModel(model);
  caption.textContent = "あたらしいデータをもらってくるね";
  const about = `「${model.label}」のデータをダウンロードします。大人の人が操作してください。`;
  downloader.show(
    [model],
    about,
    () => void applyModel(model),
    () => void prepare(),
  );
}

/** モデルを替える。使えなければ、前のものに戻す */
async function applyModel(model: engines.Model) {
  const before = models.find(({ kind, selected }) => kind === model.kind && selected);
  const select = async (id: string) => {
    preparing = true;
    await engines.selectModel(id);
    if (model.kind !== "voice") return;
    fixedClips.clear();
    fillers.length = 0;
  };
  try {
    await select(model.id);
    if ((await prepare()) !== "failed" || !before) return;
    await select(before.id);
    await prepare(`${model.label}はつかえなかったから、${before.label}にもどしたよ`);
  } catch (error) {
    preparing = false;
    showProblems([describe(error)]);
  }
}

async function showMenu() {
  models = await engines.listModels();
  const locked = preparing || downloader.running;
  for (const kind of ["voice", "brain"] as const) {
    const choices = models.filter((model) => model.kind === kind);
    selects[kind].replaceChildren(
      ...choices.map(({ id, label, missing, selected }) => {
        const text = missing ? `${label}（ダウンロード ${gigabytes(missing)}）` : label;
        return new Option(text, id, selected, selected);
      }),
    );
    selects[kind].disabled = locked || choices.length < 2;
  }
  const unused = await engines.unusedSize();
  deleteUnused.hidden = locked || !unused;
  deleteUnused.textContent = `つかっていないデータをけす（${gigabytes(unused)}）`;
  const voice = models.find(({ kind, selected }) => kind === "voice" && selected);
  credit.textContent = `こえについて（${voice?.credit}）`;
  $("#credit-name").textContent = voice?.credit ?? "";
  $("#credit-terms").textContent = voice?.terms ?? "";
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
  hear(text);
});
earToggle.addEventListener("click", () => {
  // 声が使えなくて文字にしていたときは、もう一度声を試す
  useMic = !useMic || earStatus.dataset.status === "failed";
  if (useMic) void openEar();
  else closeEar();
});
menuOpen.addEventListener("click", async () => {
  menuStatus.textContent = "";
  profileStatus.textContent = "";
  callInput.value = profile.call;
  ageInput.value = String(profile.age ?? "");
  await showMenu().catch((error) => (menuStatus.textContent = describe(error)));
  // 待つ間に、遊びが始まることがある
  if (!playing) menu.showModal();
});
profileForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const before = profile;
  try {
    profile = await engines.saveProfile({ call: callInput.value, age: ageInput.value ? Number(ageInput.value) : null });
  } catch (error) {
    profileStatus.textContent = describe(error);
    return;
  }
  profileStatus.textContent = "おぼえたよ";
  // 準備の途中なら、終わったときに新しい相手で始まる
  if (!ready) return;
  engines.warmUp().catch(console.error);
  if (profile.call === before.call && profile.call) return;
  introduction.quit();
  conductor?.forget();
  if (profile.call) return void conductor?.greet(`${profile.call}、よろしくね!`);
  menu.close();
  void introduction.start();
});
for (const select of Object.values(selects)) {
  select.addEventListener("change", () => {
    const model = models.find(({ id }) => id === select.value);
    if (model && !preparing && !downloader.running) switchModel(model);
  });
}
deleteUnused.addEventListener("click", async () => {
  if (!confirm("つかっていないデータを消します。また使うときは、ダウンロードし直します。")) return;
  menuStatus.textContent = await engines.deleteUnused().then(() => "けしました", describe);
  await showMenu().catch(console.error);
});
/** 規約とライセンスを見せる。長いので、開いたときに一度だけ読む */
async function showNotices(dialog: string, list: string, about: "voice" | "software") {
  $<HTMLDialogElement>(dialog).showModal();
  const box = $<HTMLElement>(list);
  if (box.childElementCount) return;
  try {
    const notices = await engines.notices(about);
    box.replaceChildren(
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
    box.textContent = describe(error);
  }
}
credit.addEventListener("click", () => void showNotices("#notices", "#notice-list", "voice"));
$("#licenses-open").addEventListener("click", () => void showNotices("#licenses", "#license-list", "software"));
stop.addEventListener("click", () => conductor?.stopPlay());
window.addEventListener("keydown", (event) => {
  if (event.key === "Escape") conductor?.stopPlay();
});
retry.addEventListener("click", () => void prepare());

void prepare();
