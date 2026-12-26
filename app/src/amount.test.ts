import assert from "node:assert/strict";
import { test } from "node:test";
import { gigabytes, remaining } from "./amount.ts";

test("量は、GB で見せる", () => {
  assert.equal(gigabytes(9_962_056_694), "10.0GB");
  assert.equal(gigabytes(59_304_854), "0.06GB");
});

test("残り時間は、始めてから少したつまで見せない", () => {
  assert.equal(remaining(1e8, 1e9, 4000), "");
  assert.equal(remaining(0, 1e9, 60_000), "");
});

test("残り時間は、今回受け取った速さから見込む", () => {
  assert.equal(remaining(1e9, 4e9, 5 * 60_000), "あと約20分");
  assert.equal(remaining(1e9, 9e9, 10 * 60_000), "あと約1.5時間");
});
