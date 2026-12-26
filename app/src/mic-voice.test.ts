import assert from "node:assert/strict";
import { test } from "node:test";
import { anyVoice } from "./any-voice.ts";
import type { VoiceSource } from "./count.ts";
import { micVoice } from "./mic-voice.ts";
import type { Mic } from "./mic.ts";

const tick = () => new Promise((resolve) => setImmediate(resolve));

function fakeMic(echoCancellation = true) {
  const state = { closed: 0, db: -66, lose: () => {} };
  const mic: Mic = {
    level: () => state.db,
    settings: { echoCancellation },
    onLost: (callback) => (state.lose = callback),
    onSamples: async () => {},
    close: () => state.closed++,
  };
  return { mic, state };
}

function start(open: () => Promise<Mic>) {
  const log: string[] = [];
  const stop = micVoice(open, (status) => log.push(status)).listen(
    () => log.push("start"),
    () => log.push("end"),
  );
  return { log, stop };
}

test("聞いている間だけマイクを開き、声の始まりを知らせる", async () => {
  const { mic, state } = fakeMic();
  const { log, stop } = start(async () => mic);
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.deepEqual(log, ["opening", "on"]);
  state.db = -40;
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.deepEqual(log, ["opening", "on", "start"]);
  // 消音などで完全な無音になっても、声の終わりを知らせる
  state.db = -100;
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.deepEqual(log, ["opening", "on", "start", "end"]);
  stop();
  stop();
  assert.equal(state.closed, 1);
  assert.equal(log.at(-1), "off");
});

test("開くのを待つ間にやめたら、開いたマイクをすぐ閉じる", async () => {
  const { mic, state } = fakeMic();
  let opened: (mic: Mic) => void = () => {};
  const { log, stop } = start(() => new Promise((resolve) => (opened = resolve)));
  stop();
  opened(mic);
  await tick();
  assert.equal(state.closed, 1);
  assert.ok(!log.includes("on"));
});

test("許可されない、エコー除去が効かない、途中で外れたときは、使えないと知らせる", async (t) => {
  t.mock.method(console, "error", () => {});
  const denied = start(() => Promise.reject(new Error("許可されない")));
  await tick();
  denied.stop();
  assert.deepEqual(denied.log, ["opening", "failed"]);

  const noEcho = fakeMic(false);
  const second = start(async () => noEcho.mic);
  await tick();
  assert.deepEqual(second.log, ["opening", "failed"]);
  assert.equal(noEcho.state.closed, 1);

  const lost = fakeMic();
  const third = start(async () => lost.mic);
  await new Promise((resolve) => setTimeout(resolve, 200));
  lost.state.db = -40;
  await new Promise((resolve) => setTimeout(resolve, 200));
  lost.state.lose();
  assert.deepEqual(third.log, ["opening", "on", "start", "failed", "end"]);
  assert.equal(lost.state.closed, 1);
});

test("声の窓口をまとめると、重なった声は1つの声になる", () => {
  const ends: ((agoMs?: number) => void)[] = [];
  const starts: (() => void)[] = [];
  const source: VoiceSource = {
    listen: (onStart, onEnd) => (starts.push(onStart), ends.push(onEnd), () => {}),
  };
  const log: unknown[] = [];
  const stop = anyVoice([source, source], (speaking) => log.push(speaking)).listen(
    () => log.push("start"),
    (agoMs) => log.push(["end", agoMs]),
  );
  starts[0]();
  starts[1]();
  ends[0]();
  ends[1](250);
  assert.deepEqual(log, [true, "start", false, ["end", 250]]);
  starts[0]();
  stop();
  assert.deepEqual(log.slice(4), [true, "start", false]);
});
