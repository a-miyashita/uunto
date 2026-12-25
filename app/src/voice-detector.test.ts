import assert from "node:assert/strict";
import { test } from "node:test";
import { VoiceDetector } from "./voice-detector.ts";

const STEP = 20;

/** [長さ, 大きさ] の並びを聞かせ、始まりと終わりを知らせた時刻を返す */
function listen(...parts: [ms: number, db: number | ((t: number) => number)][]) {
  const detector = new VoiceDetector();
  const events: [type: string, at: number, agoMs?: number][] = [];
  let now = 0;
  for (const [ms, db] of parts) {
    for (let t = 0; t < ms; t += STEP, now += STEP) {
      const event = detector.push(typeof db === "number" ? db : db(t), now);
      if (event?.type === "start") events.push(["start", now]);
      else if (event) events.push(["end", now, event.agoMs]);
    }
  }
  return events;
}

test("声の始まりと、終わりが何ミリ秒前だったかを知らせる", () => {
  assert.deepEqual(listen([1000, -66], [400, -40], [1000, -66]), [
    ["start", 1060],
    ["end", 1660, 260],
  ]);
});

test("短い物音は、声とみなさない", () => {
  assert.deepEqual(listen([1000, -66], [60, -30], [1000, -66]), []);
});

test("途中の短い途切れは、声の続きとみなす", () => {
  const events = listen([1000, -66], [200, -40], [200, -66], [200, -40], [1000, -66]);
  assert.deepEqual(events.map(([type]) => type), ["start", "end"]);
});

test("エコー除去で残ったロボットの声の大きさでは、反応しない", () => {
  assert.deepEqual(listen([1000, -69], [600, -62], [1000, -69], [600, -62]), []);
});

test("無音に近いところでも、わずかな音では反応しない", () => {
  assert.deepEqual(listen([1000, -95], [500, -62], [1000, -95]), []);
});

test("周りが少しずつうるさくなっても反応せず、その中の声は聞き取る", () => {
  const rising = (t: number) => -66 + (t / 20000) * 26;
  assert.deepEqual(listen([20000, rising]), []);
  const events = listen([20000, rising], [3000, -40], [400, -20], [1000, -40]);
  assert.deepEqual(events.map(([type]) => type), ["start", "end"]);
});

test("急に始まって続く物音は、しばらくすると周りの音とみなす", () => {
  const events = listen([3000, -66], [10000, -45]);
  assert.deepEqual(events.map(([type]) => type), ["start", "end"]);
});
