import { Conductor, type Spoken, type State } from "./conductor.ts";
import * as engines from "./engines.ts";
import { Player } from "./player.ts";

const FILLERS = ["うーんと……", "えーっとね……", "んーとね……"];

/** モデルがGPUから外れないように読み込み直す間隔。config.rs の KEEP_ALIVE（30分）より短くする */
const KEEP_WARM_MS = 20 * 60 * 1000;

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

const player = new Player();
let conductor: Conductor<AudioBuffer> | null = null;

const synthesize = async (text: string) => player.decode(await engines.synthesize(text));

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
      conductor = new Conductor(
        {
          startReply: engines.startReply,
          cancelReply: engines.cancelReply,
          synthesize,
          play: (clip) => player.play(clip),
          stop: () => player.stop(),
          onState: setFace,
          onSpeak: (text) => (caption.textContent = text),
          onError: (error) => void recover(error),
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
retry.addEventListener("click", () => void prepare());

void prepare();
setInterval(() => {
  // 話している最中なら、その返事がモデルを残してくれる
  if (face.dataset.state === "idle") engines.warmUp().catch(console.error);
}, KEEP_WARM_MS);
