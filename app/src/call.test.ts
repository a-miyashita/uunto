import assert from "node:assert/strict";
import { test } from "node:test";
import { readable, splitCall } from "./call.ts";

test("呼び方を、名前と「くん」などに分ける", () => {
  assert.deepEqual(splitCall("はるとくん"), { name: "はると", suffix: "くん" });
  assert.deepEqual(splitCall("みーちゃん"), { name: "みー", suffix: "ちゃん" });
  assert.deepEqual(splitCall("はると"), { name: "はると", suffix: "" });
  assert.deepEqual(splitCall("くん"), { name: "くん", suffix: "" });
});

test("声にするときだけ、名前をカタカナにする", () => {
  assert.equal(readable("ねえ、はるとくんはどう?", ["はるとくん"]), "ねえ、ハルトくんはどう?");
  assert.equal(readable("はると、おはよう!", ["はると"]), "ハルト、おはよう!");
  assert.equal(readable("はなしをしよう!", ["はな"]), "はなしをしよう!");
  assert.equal(readable("こんにちは!", [""]), "こんにちは!");
});
