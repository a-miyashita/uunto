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

test("声が終わった後の短い物音では、終わりが遅れない", () => {
  const click: [number, number][] = [[1000, -66], [400, -40], [180, -66], [20, -50], [1000, -66]];
  assert.deepEqual(listen(...click), [
    ["start", 1060],
    ["end", 1660, 260],
  ]);
  // 終わりを決める間ぎわに鳴っても、遅れるのは物音の長さだけ
  const repeated = Array.from({ length: 10 }, (): [number, number][] => [[180, -66], [40, -50]]).flat();
  const events = listen([1000, -66], [400, -40], ...repeated);
  assert.equal(events[1][0], "end");
  assert.ok(events[1][1] <= 1700);
});

test("開いた直後から出ている声も聞き取る", () => {
  assert.deepEqual(listen([600, -40], [1000, -66]), [
    ["start", 60],
    ["end", 860, 260],
  ]);
});

test("開いた直後だけ音が小さくても、周りの音を声とみなさない", () => {
  assert.deepEqual(listen([200, -90], [5000, -52]), []);
});

test("途切れを知らせるようにすると、終わりの前に1回だけ知らせ、続ければまた知らせる", () => {
  const detector = new VoiceDetector({ endMs: 1200, pauseMs: 600 });
  const events: [type: string, at: number][] = [];
  let now = 0;
  for (const [ms, db] of [[1000, -66], [400, -40], [800, -66], [400, -40], [2000, -66]]) {
    for (let t = 0; t < ms; t += STEP, now += STEP) {
      const event = detector.push(db, now);
      if (event) events.push([event.type, now]);
    }
  }
  assert.deepEqual(events, [["start", 1060], ["pause", 2000], ["pause", 3200], ["end", 3800]]);
});
