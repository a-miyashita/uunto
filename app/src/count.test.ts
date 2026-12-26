import assert from "node:assert/strict";
import { test } from "node:test";
import { countTogether, numbersToCount } from "./count.ts";

const TEMPO = { waitMs: 2000, gapMs: 200, maxVoiceMs: 4000 };
/** ロボットが数を1つ言う長さ */
const SAY_MS = 500;

/** 決めた時刻に声を出しながら数え、数を言い始めた時刻を返す */
async function play(numbers: number[], voices: [start: number, end: number, lateMs?: number][], abortAt?: number, readyMs = 0) {
  let now = 0;
  const timers: { at: number; run: () => void }[] = [];
  const at = (time: number, run: () => void) => timers.push({ at: time, run });
  const clock = {
    now: () => now,
    sleep: (ms: number) => new Promise<void>((resolve) => at(now + ms, resolve)),
  };
  const controller = new AbortController();
  const said: [n: number, at: number][] = [];
  let listening = false;
  const voice = {
    listen(onStart: () => void, onEnd: (agoMs?: number) => void) {
      listening = true;
      for (const [start, end, lateMs = 0] of voices) {
        at(start, onStart);
        at(end + lateMs, () => onEnd(lateMs));
      }
      return () => (listening = false);
    },
  };
  if (abortAt !== undefined) at(abortAt, () => controller.abort());
  let result: boolean | undefined;
  const done = countTogether(
    numbers,
    {
      ready: () => clock.sleep(readyMs),
      say: (n) => (said.push([n, now]), clock.sleep(SAY_MS)),
      onWait: () => {},
      voice,
      clock,
      tempo: TEMPO,
    },
    controller.signal,
  ).then((r) => (result = r));
  while (result === undefined) {
    await new Promise((resolve) => setImmediate(resolve));
    if (result !== undefined) break;
    timers.sort((a, b) => a.at - b.at);
    const next = timers.shift();
    assert.ok(next, "止まったまま進まない");
    now = Math.max(now, next.at);
    next.run();
  }
  await done;
  assert.equal(listening, false);
  return { result, said, end: now };
}

test("言い終わった後の声が終わったら、間を置いて次へ進む", async () => {
  const { said, result } = await play([1, 2], [[800, 1200]]);
  assert.deepEqual(said, [[1, 0], [2, 1400]]);
  assert.equal(result, true);
});

test("ロボットの声に重なった声も数え、言い終わるまでは進まない", async () => {
  assert.deepEqual((await play([1, 2], [[100, 300]])).said, [[1, 0], [2, 700]]);
  assert.deepEqual((await play([1, 2], [[300, 900]])).said, [[1, 0], [2, 1100]]);
});

test("少し先に出た声は、次の数の声として数える", async () => {
  const { said } = await play([1, 2, 3], [[100, 300], [650, 900]]);
  assert.deepEqual(said, [[1, 0], [2, 700], [3, 1400]]);
});

test("「せーの!」の間に出て続いている声は、最初の数の声として数える", async () => {
  const { said } = await play([1, 2], [[500, 900]], undefined, 600);
  assert.deepEqual(said, [[1, 600], [2, 1300]]);
});

test("「せーの!」の間に終わった声は、数えない", async () => {
  const { said } = await play([1, 2], [[100, 500]], undefined, 600);
  assert.deepEqual(said, [[1, 600], [2, 3300]]);
});

test("終わりに気づくのが遅れても、間は実際に終わったときから数える", async () => {
  // 遅れが間より短い、長い、ロボットの声に重なって終わった
  assert.deepEqual((await play([1, 2], [[800, 1200, 100]])).said, [[1, 0], [2, 1400]]);
  assert.deepEqual((await play([1, 2], [[800, 1200, 250]])).said, [[1, 0], [2, 1450]]);
  assert.deepEqual((await play([1, 2], [[100, 400, 250]])).said, [[1, 0], [2, 700]]);
});

test("「せーの!」の間に終わった声は、終わりに気づくのが数え始めた後でも、数えない", async () => {
  const { said } = await play([1, 2], [[100, 500, 250]], undefined, 600);
  assert.deepEqual(said, [[1, 600], [2, 3300]]);
});

test("「せーの!」の間にやめると、数え始めない", async () => {
  const { said, result } = await play([1, 2], [], 300, 600);
  assert.deepEqual([said, result], [[], false]);
});

test("声がなければ、待つ時間が過ぎたら次へ進む", async () => {
  const { said, end } = await play([1, 2], []);
  assert.deepEqual(said, [[1, 0], [2, 2700]]);
  assert.equal(end, 5400);
});

test("待つ時間の終わりぎわに出た声も、最後まで聞く", async () => {
  assert.deepEqual((await play([1, 2], [[2400, 3000]])).said, [[1, 0], [2, 3200]]);
});

test("長すぎる声は打ち切り、その終わりを次の声として数えない", async () => {
  const { said } = await play([1, 2, 3], [[600, 5000]]);
  assert.deepEqual(said, [[1, 0], [2, 4800], [3, 7500]]);
});

test("途中でやめられる", async () => {
  for (const abortAt of [300, 1000, 2600]) {
    const { said, result, end } = await play([1, 2, 3], [], abortAt);
    assert.deepEqual(said, [[1, 0]]);
    assert.equal(result, false);
    assert.ok(end <= Math.max(abortAt, SAY_MS));
  }
});

test("数える範囲を決める", () => {
  assert.deepEqual(numbersToCount({ from: 3, to: 5 }), [3, 4, 5]);
  assert.deepEqual(numbersToCount({ from: 3, to: 1 }), [3, 2, 1]);
  assert.deepEqual(numbersToCount({ from: 4, to: 4 }), [4]);
  assert.deepEqual(numbersToCount({ from: "2", to: "3" }), [2, 3]);
  assert.deepEqual(numbersToCount({ from: 98, to: 1000 }), [98, 99, 100]);
  assert.deepEqual(numbersToCount({ from: -5, to: 1 }), [0, 1]);
  for (const args of [undefined, null, {}, { from: "", to: "たくさん" }]) {
    assert.deepEqual(numbersToCount(args), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  }
});
