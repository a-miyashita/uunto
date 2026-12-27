import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { Ear, EAR_SAMPLE_RATE } from "./ears.ts";
import type { Mic } from "./mic.ts";

const tick = () => new Promise((resolve) => setImmediate(resolve));

function setup(t: TestContext, { echoCancellation = true, transcribe = async () => "わんわん" } = {}) {
  t.mock.method(console, "error", () => {});
  const log: string[] = [];
  const hearing: boolean[] = [];
  const state = { listening: true, closed: 0, transcribed: 0 };
  let send: (samples: Float32Array) => void = () => {};
  let lose = () => {};
  const mic: Mic = {
    level: () => 0,
    settings: { echoCancellation },
    onLost: (callback) => (lose = callback),
    onSamples: async (callback) => void (send = callback),
    close: () => state.closed++,
  };
  const ear = new Ear({
    open: async () => mic,
    transcribe: () => (state.transcribed++, transcribe()),
    listening: () => state.listening,
    onHeard: (text) => log.push(`聞こえた ${text}`),
    onHearing: (value) => hearing.push(value),
    onStatus: (status) => log.push(status),
    onError: () => log.push("聞き取りに失敗"),
  });
  const play = (ms: number, db: number) => {
    for (let t = 0; t < ms; t += 20) send(new Float32Array(EAR_SAMPLE_RATE / 50).fill(10 ** (db / 20)));
  };
  return { ear, log, hearing, state, quiet: (ms: number) => play(ms, -66), voice: (ms: number) => play(ms, -30), lose: () => lose() };
}

test("話しかけられたら、聞き取った言葉を1回だけ渡す", async (t) => {
  const { ear, log, state, quiet, voice } = setup(t);
  await ear.open();
  quiet(2000);
  voice(500);
  quiet(2000);
  await tick();
  assert.deepEqual(log, ["off", "opening", "on", "聞こえた わんわん"]);
  assert.equal(state.transcribed, 1);
});

test("言葉のない音は渡さない", async (t) => {
  const { ear, log, quiet, voice } = setup(t, { transcribe: async () => "" });
  await ear.open();
  quiet(2000);
  voice(500);
  quiet(2000);
  await tick();
  assert.equal(log.at(-1), "on");
});

test("ロボットが話している間と、その間に始まった声は使わない", async (t) => {
  const { ear, log, state, quiet, voice } = setup(t);
  await ear.open();
  quiet(2000);
  state.listening = false;
  voice(500);
  quiet(2000);
  voice(300);
  state.listening = true;
  voice(300);
  quiet(2000);
  await tick();
  assert.equal(state.transcribed, 0);
  voice(500);
  quiet(2000);
  await tick();
  assert.equal(log.at(-1), "聞こえた わんわん");
});

test("ロボットが話している間に声を出しても、少し空けた答えは使う", async (t) => {
  const { ear, log, state, quiet, voice } = setup(t);
  await ear.open();
  quiet(2000);
  state.listening = false;
  voice(300);
  quiet(100);
  state.listening = true;
  quiet(400);
  voice(500);
  quiet(2000);
  await tick();
  assert.equal(log.at(-1), "聞こえた わんわん");
  assert.equal(state.transcribed, 1);
});

test("声が出ている間だけ知らせる。話し終わりを待たずに止まる", async (t) => {
  const { ear, hearing, quiet, voice } = setup(t);
  await ear.open();
  quiet(2000);
  assert.deepEqual(hearing, []);
  voice(500);
  assert.deepEqual(hearing, [true]);
  quiet(200);
  assert.deepEqual(hearing, [true]);
  quiet(200);
  assert.deepEqual(hearing, [true, false]);
  // 言いよどんでから続けた声にも反応する
  voice(300);
  assert.deepEqual(hearing, [true, false, true]);
});

test("聞かない間と、その間に始まった声は、出ていると知らせない", async (t) => {
  const { ear, hearing, state, quiet, voice } = setup(t);
  await ear.open();
  quiet(2000);
  state.listening = false;
  voice(300);
  state.listening = true;
  voice(300);
  assert.deepEqual(hearing, []);
  quiet(1000);
  voice(300);
  state.listening = false;
  voice(20);
  assert.deepEqual(hearing, [true, false]);
});

test("声の途中でマイクを閉じたら、止まったと知らせる", async (t) => {
  const { ear, hearing, quiet, voice } = setup(t);
  await ear.open();
  quiet(2000);
  voice(300);
  ear.close();
  assert.deepEqual(hearing, [true, false]);
});

test("聞き取りに失敗したら知らせる。マイクは開いたままにする", async (t) => {
  const { ear, log, state, quiet, voice } = setup(t, { transcribe: () => Promise.reject(new Error("つながらない")) });
  await ear.open();
  quiet(2000);
  voice(500);
  quiet(2000);
  await tick();
  assert.equal(log.at(-1), "聞き取りに失敗");
  assert.equal(state.closed, 0);
});

test("切った後に聞き取りが終わっても、渡さない", async (t) => {
  let done: (text: string) => void = () => {};
  const { ear, log, state, quiet, voice } = setup(t, { transcribe: () => new Promise<string>((resolve) => (done = resolve)) });
  await ear.open();
  quiet(2000);
  voice(500);
  quiet(2000);
  ear.close();
  done("わんわん");
  await tick();
  assert.equal(log.at(-1), "off");
  assert.equal(state.closed, 1);
});

test("エコー除去が効かないか、マイクが外れたら、マイクを閉じて知らせる", async (t) => {
  const noEcho = setup(t, { echoCancellation: false });
  await noEcho.ear.open();
  const lost = setup(t);
  await lost.ear.open();
  lost.lose();
  for (const { log, state } of [noEcho, lost]) {
    assert.equal(log.at(-1), "failed");
    assert.equal(state.closed, 1);
  }
});
