import assert from "node:assert/strict";
import { test } from "node:test";
import { toWav } from "./wav.ts";

test("音を WAV にする。範囲を越えた音は、いちばん大きい値に収める", () => {
  const view = new DataView(toWav([new Float32Array([0, 0.5]), new Float32Array([2, -2])], 16000));
  assert.equal(view.byteLength, 44 + 8);
  assert.equal(view.getUint32(4, true), 36 + 8);
  assert.equal(view.getUint32(24, true), 16000);
  assert.equal(view.getUint32(40, true), 8);
  assert.deepEqual([0, 1, 2, 3].map((i) => view.getInt16(44 + i * 2, true)), [0, 16384, 32767, -32767]);
});
