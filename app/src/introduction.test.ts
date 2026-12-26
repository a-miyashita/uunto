import assert from "node:assert/strict";
import { test } from "node:test";
import { type HeardName, Introduction, pickSuffix, yesOrNo } from "./introduction.ts";

/** LLMの代わり。書いていない答えは、名前を言っていないものとする */
const NAMES: Record<string, HeardName> = {
  "陽翔です。": { name: "はると", gender: "boy" },
  "はるとだよ": { name: "はると", gender: "boy" },
  "はるとちゃん": { name: "はるとちゃん", gender: "girl" },
  "違うよ、ゆいだよ": { name: "ゆい", gender: "girl" },
  "違うよ、はるとだよ": { name: "はると", gender: "boy" },
  ひなた: { name: "ひなた", gender: "unknown" },
  "ひなたちゃん!": { name: "ひなたちゃん", gender: "girl" },
  "みーちゃん": { name: "みーちゃん", gender: "girl" },
};

function setup() {
  const said: string[] = [];
  const saved: string[] = [];
  const states: string[] = [];
  const errors: string[] = [];
  let broken = false;
  const intro = new Introduction<string>(
    {
      readName: async (answer) => {
        if (broken) throw new Error("読み取りの失敗");
        return NAMES[answer] ?? { name: "", gender: "unknown" };
      },
      save: async (call) => void saved.push(call),
      synthesize: async (text) => text,
      play: async (clip) => void said.push(clip),
      stop: () => {},
      onState: (state) => states.push(state),
      onSpeak: () => {},
      onError: (error) => errors.push((error as Error).message),
    },
    [{ text: "うーんと", clip: "うーんと" }],
  );
  /** 答えて、相づちのほかにロボットが最後に言ったことを返す */
  const answer = async (text: string) => (await intro.hear(text), said.at(-1));
  return { intro, said, saved, states, errors, answer, break: () => (broken = true) };
}

test("名前を聞き、確かめてから覚える", async () => {
  const t = setup();
  await t.intro.start();
  assert.deepEqual(t.said, ["はじめまして! おなまえ、おしえて?"]);
  assert.equal(t.states.at(-1), "idle");
  assert.equal(t.intro.wantsYesOrNo, false);
  assert.equal(await t.answer("陽翔です。"), "はるとくん、であってる?");
  assert.equal(t.said.at(-2), "うーんと");
  assert.equal(t.intro.wantsYesOrNo, true);
  assert.deepEqual(t.saved, []);
  assert.equal(await t.answer("うん。"), "はるとくん、いいなまえだね。よろしくね!");
  assert.deepEqual(t.saved, ["はるとくん"]);
  assert.equal(t.states.at(-1), "idle");
});

test("違うと言われたら聞き直し、続けて言った名前や呼び方を使う", async () => {
  const t = setup();
  await t.intro.start();
  await t.answer("陽翔です。");
  assert.equal(await t.answer("ちがう!"), "ごめんね。もういちど、おなまえをおしえて?");
  await t.answer("陽翔です。");
  assert.equal(await t.answer("違うよ、ゆいだよ"), "ゆいちゃん、であってる?");
  await t.answer("陽翔です。");
  assert.equal(await t.answer("はるとちゃん"), "はるとちゃん、であってる?");
  // 同じ名前をもう一度言ったら、合っているとみなす
  await t.answer("はるとだよ");
  assert.deepEqual(t.saved, ["はるとちゃん"]);
});

test("違うと言いながら同じ名前に聞こえたら、決めずに聞き直す", async () => {
  const t = setup();
  await t.intro.start();
  await t.answer("陽翔です。");
  assert.equal(await t.answer("違うよ、はるとだよ"), "ごめんね。もういちど、おなまえをおしえて?");
  assert.deepEqual(t.saved, []);
});

test("名前で決まらなければ、呼び方を選んでもらう", async () => {
  const question = "ひなたくんと、ひなたちゃん、どっちでよんだらいい?";
  for (const [reply, call] of [
    ["くん。", "ひなたくん"],
    ["ひなたちゃん!", "ひなたちゃん"],
    ["女の子だよ", "ひなたちゃん"],
  ]) {
    const t = setup();
    await t.intro.start();
    assert.equal(await t.answer("ひなた"), question);
    await t.answer(reply);
    assert.deepEqual(t.saved, [call]);
  }
  const t = setup();
  await t.intro.start();
  await t.answer("ひなた");
  assert.equal(await t.answer("うん"), question);
  assert.equal(await t.answer("わかんない"), "ひなたさん、であってる?");
  await t.answer("はい");
  assert.deepEqual(t.saved, ["ひなたさん"]);
});

test("「ちゃん」まで名乗ったら、重ねて付けない", async () => {
  const t = setup();
  await t.intro.start();
  assert.equal(await t.answer("みーちゃん"), "みーちゃん、であってる?");
});

test("名前が聞き取れなければ聞き直し、3回目は大人に頼む", async () => {
  const t = setup();
  await t.intro.start();
  assert.equal(await t.answer("きょうりゅう!"), "もういちど、おなまえをおしえて?");
  assert.equal(await t.answer("おなかすいた"), "もういちど、おなまえをおしえて?");
  assert.match((await t.answer("いやだ"))!, /^むずかしいなあ。おとなのひと/);
  assert.equal(await t.answer("陽翔です。"), "はるとくん、であってる?");
  // 返事が分からなければ、答え方を伝える
  assert.match((await t.answer("わんわん"))!, /^はるとくん、であってる\? うん、か/);
});

test("やめたら、待っていた答えを使わない。失敗は伝える", async () => {
  const t = setup();
  await t.intro.start();
  await t.answer("陽翔です。");
  const count = t.said.length;
  const late = t.intro.hear("違うよ、ゆいだよ");
  t.intro.quit();
  await late;
  assert.deepEqual(t.said.slice(count), ["うーんと"]);
  t.break();
  await t.answer("ひなた");
  assert.deepEqual(t.errors, ["読み取りの失敗"]);
});

test("返事と、返事に似た言葉を見分ける", () => {
  for (const text of ["うん。", "うんうん", "はい、そうです。", "合ってるよ!", "ウン"]) {
    assert.equal(yesOrNo(text), "yes", text);
  }
  for (const text of ["ううん", "違う。", "違います", "ちがうよ!", "いいえ"]) assert.equal(yesOrNo(text), "no", text);
  for (const text of ["うんち!", "うーん", "ないとだよ", "うん、ちがう", ""]) assert.equal(yesOrNo(text), null, text);
  assert.equal(pickSuffix("ちゃんがいい"), "ちゃん");
  assert.equal(pickSuffix("君。"), "くん");
  assert.equal(pickSuffix("どっちでもいいよ"), "さん");
  assert.equal(pickSuffix("さんさい"), null);
});
