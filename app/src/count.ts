// 一緒に数える遊びの進行。声が出たかだけを見て、何を言ったかは見ない

/** 掛け合いの間。遊びながら調整する */
export const TEMPO = {
  /** ロボットが言い終わってから、声が出るまで待つ長さ */
  waitMs: 2000,
  /** 声が終わってから、次の数を鳴らすまで */
  gapMs: 200,
  /** これより長い声は、終わりを待たずに進む */
  maxVoiceMs: 4000,
};

export interface VoiceSource {
  /**
   * 声の始まりと終わりを知らせる。戻り値を呼ぶと、やめる。
   * 終わりに気づくのが遅れるときは、実際に終わったのが何ミリ秒前かを添える
   */
  listen(onStart: () => void, onEnd: (agoMs?: number) => void): () => void;
}

export interface Clock {
  now(): number;
  sleep(ms: number): Promise<void>;
}

export const realClock: Clock = {
  now: () => performance.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

const MIN = 0;
const MAX = 100;

function toNumber(value: unknown, fallback: number): number {
  const usable = typeof value === "number" || (typeof value === "string" && value.trim() !== "");
  const n = usable ? Math.trunc(Number(value)) : NaN;
  return Number.isFinite(n) ? Math.min(MAX, Math.max(MIN, n)) : fallback;
}

/** LLMの指定から、言う数を順に並べる。読めない値は、1から10の側で補う */
export function numbersToCount(args: unknown): number[] {
  const { from, to } = (args ?? {}) as { from?: unknown; to?: unknown };
  const first = toNumber(from, 1);
  const last = toNumber(to, 10);
  const step = first <= last ? 1 : -1;
  return Array.from({ length: Math.abs(last - first) + 1 }, (_, i) => first + i * step);
}

export interface CountDeps {
  /** 「せーの!」と言う。言い終わるか、止められると終わる */
  ready(): Promise<void>;
  /** 数を言う。言い終わるか、止められると終わる */
  say(n: number): Promise<void>;
  /** 言い終わって、声を待ち始めた */
  onWait(): void;
  voice: VoiceSource;
  clock: Clock;
  tempo: typeof TEMPO;
}

/** 数を1つ言うたびに声を待つ。最後まで数えたら true、途中でやめたら false */
export async function countTogether(numbers: number[], deps: CountDeps, signal: AbortSignal): Promise<boolean> {
  const { clock, tempo } = deps;
  let speaking = false;
  let startedAt = 0;
  let heard = false;
  let endedAt = 0;
  let countFrom = Infinity;
  let wake = () => {};

  const sleep = (ms: number) =>
    Promise.race([clock.sleep(ms), new Promise<void>((resolve) => (wake = resolve))]);

  /** 声が終わるか、待つ時間が過ぎるまで待つ。次の数までの間を、いつから数えるかを返す */
  const waitForVoice = async (): Promise<number> => {
    const saidAt = clock.now();
    while (!signal.aborted && (speaking || !heard)) {
      const limit = speaking ? startedAt + tempo.maxVoiceMs : saidAt + tempo.waitMs;
      const left = limit - clock.now();
      if (left <= 0) return clock.now();
      await sleep(left);
    }
    // 終わりに気づくのが遅れた分は、間に含める
    return Math.max(saidAt, endedAt);
  };

  const onAbort = () => wake();
  signal.addEventListener("abort", onAbort);
  // 声を合わせると、ロボットの声と重なったり、少し先に出たりする。そこで、聞くのは途切れさせない
  const unlisten = deps.voice.listen(
    () => {
      speaking = true;
      startedAt = clock.now();
      wake();
    },
    (agoMs = 0) => {
      endedAt = clock.now() - agoMs;
      // 長すぎて打ち切った声の終わりは、次の数の声として扱わない
      if (speaking && endedAt >= countFrom) heard = true;
      speaking = false;
      wake();
    },
  );
  try {
    await deps.ready();
    // 「せーの!」の間に終わった声は数えない。続いている声は、最初の数を先に言い始めたものとして数える
    countFrom = clock.now();
    for (const n of numbers) {
      if (signal.aborted) return false;
      await deps.say(n);
      if (signal.aborted) return false;
      deps.onWait();
      const from = await waitForVoice();
      speaking = heard = false;
      const until = from + tempo.gapMs;
      while (!signal.aborted && clock.now() < until) await sleep(until - clock.now());
    }
    return !signal.aborted;
  } finally {
    unlisten();
    signal.removeEventListener("abort", onAbort);
  }
}
