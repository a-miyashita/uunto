// ロボットの声をマイクがどれだけ拾うかを、WebView2 のエコー除去の有無で比べる。
// 使い方: npm run mic-check（VOICEVOX を起動しておく）
// 音の大きさだけを数字にする。録音は残さず、どこにも送らない。
import { synthesize } from "../src/engines.ts";
import { Player } from "../src/player.ts";
import { summarize } from "./mic-stats.ts";

const SAMPLE_MS = 20;
const NUMBERS = [1, 2, 3, 4, 5, 6, 7, 8];

const $ = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const start = $<HTMLButtonElement>("#start");
const copy = $<HTMLButtonElement>("#copy");
const now = $("#now");
const bar = $("#bar");
const result = $("#result");

const player = new Player();
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** マイクを開き、work の間に音の大きさ（dB）を集める関数を渡す */
async function withMic<T>(
  echoCancellation: boolean,
  use: (measure: (work: () => Promise<unknown>) => Promise<number[]>, applied: string) => Promise<T>,
): Promise<T> {
  // エコー除去の効果だけを見るため、ほかの加工は切る
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation, noiseSuppression: false, autoGainControl: false },
  });
  const ctx = new AudioContext();
  try {
    await ctx.resume();
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    ctx.createMediaStreamSource(stream).connect(analyser);
    const samples = new Float32Array(analyser.fftSize);
    const level = () => {
      analyser.getFloatTimeDomainData(samples);
      const power = samples.reduce((sum, x) => sum + x * x, 0) / samples.length;
      return 10 * Math.log10(power + 1e-10);
    };
    const settings = stream.getAudioTracks()[0].getSettings();
    // 頼んだとおりに効いているとは限らないので、実際の設定も残す
    const applied = `エコー除去=${settings.echoCancellation} 雑音除去=${settings.noiseSuppression} 自動音量=${settings.autoGainControl}`;
    return await use(async (work) => {
      const levels: number[] = [];
      const timer = setInterval(() => {
        const db = level();
        levels.push(db);
        bar.style.width = `${Math.max(0, Math.min(100, ((db + 80) / 80) * 100))}%`;
      }, SAMPLE_MS);
      try {
        await work();
      } finally {
        clearInterval(timer);
      }
      return levels;
    }, applied);
  } finally {
    stream.getTracks().forEach((track) => track.stop());
    await ctx.close();
  }
}

async function run() {
  now.textContent = "ロボットの声を用意しています……";
  const clips: AudioBuffer[] = [];
  for (const n of NUMBERS) clips.push(await player.decode(await synthesize(`${n}!`)));
  const robot = async () => {
    for (const clip of clips) {
      await player.play(clip);
      await sleep(200);
    }
  };

  const reports: string[] = [];
  for (const echoCancellation of [true, false]) {
    const title = `エコー除去${echoCancellation ? "あり" : "なし"}`;
    reports.push(
      await withMic(echoCancellation, async (measure, applied) => {
        const step = async (text: string, work: () => Promise<unknown>) => {
          now.textContent = `【${title}】${text}`;
          await sleep(2000);
          return measure(work);
        };
        const quiet = await step("しずかにしていてください", () => sleep(3000));
        const robotOnly = await step("しずかにしていてください。ロボットだけが話します", robot);
        const humanOnly = await step("「いち、に、さん……」と、4秒ほど数えてください", () => sleep(4000));
        const both = await step("ロボットに合わせて、いっしょに数えてください", robot);
        return summarize(title, applied, { quiet, robotOnly, humanOnly, both });
      }),
    );
  }
  result.textContent = reports.join("\n\n");
  result.hidden = copy.hidden = false;
  now.textContent = "おわりました。下の結果を、開発の会話に貼ってください";
}

start.addEventListener("click", async () => {
  start.disabled = true;
  try {
    await run();
  } catch (error) {
    now.textContent = `できませんでした: ${error instanceof Error ? `${error.name} ${error.message}` : error}`;
  } finally {
    start.disabled = false;
    bar.style.width = "0";
  }
});
copy.addEventListener("click", async () => {
  await navigator.clipboard.writeText(result.textContent ?? "");
  copy.textContent = "コピーしました";
});
