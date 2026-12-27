import assert from "node:assert/strict";
import { test } from "node:test";
import { greetingAt } from "./greeting.ts";

test("時刻に合うあいさつをする", () => {
  for (const hour of [5, 10]) assert.equal(greetingAt(hour), "おはよう!");
  for (const hour of [11, 17]) assert.equal(greetingAt(hour), "こんにちは!");
  for (const hour of [18, 23, 0, 4]) assert.equal(greetingAt(hour), "こんばんは!");
});
