import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import { openMic } from "./mic.ts";

/** マイクと音の部品をまねる。戻り値は、マイクを止めた回数を返す */
function fake(t: TestContext, resume: (track: { readyState: string }) => void, broken = false) {
  const track = { readyState: "live", stop: t.mock.fn(), getSettings: () => ({}), addEventListener: () => {} };
  t.mock.getter(globalThis, "navigator", () => ({
    mediaDevices: { getUserMedia: async () => ({ getAudioTracks: () => [track] }) },
  }));
  class FakeContext {
    constructor() {
      if (broken) throw new Error("音の部品を作れない");
    }
    resume = async () => resume(track);
    close = async () => {};
    createAnalyser = () => ({ fftSize: 0 });
    createMediaStreamSource = () => ({ connect: () => {} });
  }
  Object.assign(globalThis, { AudioContext: FakeContext });
  t.after(() => Reflect.deleteProperty(globalThis, "AudioContext"));
  return () => track.stop.mock.callCount();
}

test("開いたマイクは、close で止まる", async (t) => {
  const stopped = fake(t, () => {});
  const mic = await openMic(true);
  assert.equal(stopped(), 0);
  mic.close();
  assert.equal(stopped(), 1);
});

test("開く途中で失敗したら、マイクを止める", async (t) => {
  const stopped = fake(t, () => {}, true);
  await assert.rejects(openMic(true), /音の部品/);
  assert.equal(stopped(), 1);
});

test("開く途中でマイクが外れたら、失敗として知らせる", async (t) => {
  const stopped = fake(t, (track) => (track.readyState = "ended"));
  await assert.rejects(openMic(true), /外れた/);
  assert.equal(stopped(), 1);
});
