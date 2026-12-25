import assert from "node:assert/strict";
import { test } from "node:test";
import { UtteranceCutter } from "./utterance.ts";

const RATE = 16000;
/** 長さと大きさ（dB）から、音を作る */
const sound = (ms: number, db: number) => new Float32Array((RATE * ms) / 1000).fill(10 ** (db / 20));
const QUIET = -66;
const VOICE = -30;

/** 音を順に聞かせ、知らせの種類と時刻、渡された音の長さを返す */
function cut(cutter: UtteranceCutter, ...parts: [ms: number, db: number][]) {
  const events: [type: string, at: number, ms?: number][] = [];
  let now = 0;
  for (const [ms, db] of parts) {
    const samples = sound(ms, db);
    // マイクからは、小さなかたまりで届く
    for (let i = 0; i < samples.length; i += 128) {
      const chunk = samples.subarray(i, i + 128);
      now += (chunk.length / RATE) * 1000;
      for (const event of cutter.push(chunk)) {
        if (event.type === "pause") events.push(["pause", Math.round(now), (event.samples.length / RATE) * 1000]);
        else events.push(["end", Math.round(now)]);
      }
    }
  }
  return events;
}
const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) <= 60, `${actual} は ${expected} に近くない`);

test("途切れたら聞き取りを始め、話し終わりを知らせる。始まりは欠けない", () => {
  const events = cut(new UtteranceCutter(RATE), [2000, QUIET], [800, VOICE], [3000, QUIET]);
  assert.deepEqual(events.map(([type]) => type), ["pause", "end"]);
  near(events[0][1], 2800 + 600);
  near(events[1][1], 2800 + 1200);
  // 声の前の部分と、声と、途切れの長さ
  near(events[0][2]!, 240 + 800 + 600);
});

test("言いよどんでから続けたら、全部をひとまとまりにする", () => {
  const events = cut(new UtteranceCutter(RATE), [2000, QUIET], [500, VOICE], [900, QUIET], [500, VOICE], [2000, QUIET]);
  assert.deepEqual(events.map(([type]) => type), ["pause", "pause", "end"]);
  near(events[1][2]!, 240 + 500 + 900 + 500 + 600);
});

test("短い物音は使わない", () => {
  assert.deepEqual(cut(new UtteranceCutter(RATE), [2000, QUIET], [120, VOICE], [2000, QUIET]), []);
});

test("長すぎる声は区切り、残りは使わない", () => {
  // 抑揚のある声をまねる。同じ大きさが続くと、周りの音とみなすため
  const speech = Array.from({ length: 30 }, (): [number, number][] => [[400, VOICE], [100, QUIET]]).flat();
  const events = cut(new UtteranceCutter(RATE), [2000, QUIET], ...speech, [2000, QUIET]);
  assert.deepEqual(events.map(([type]) => type), ["pause", "end"]);
  // 声と分かるまでに60ミリ秒かかる
  near(events[1][1], 2060 + 10000);
});

test("捨てた後は、次に始まる声から使う", () => {
  const cutter = new UtteranceCutter(RATE);
  cut(cutter, [2000, QUIET], [500, VOICE]);
  cutter.reset();
  assert.deepEqual(cut(cutter, [500, VOICE], [2000, QUIET]), []);
  assert.deepEqual(cut(cutter, [500, VOICE], [2000, QUIET]).map(([type]) => type), ["pause", "end"]);
});
