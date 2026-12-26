import assert from "node:assert/strict";
import { test } from "node:test";
import { Conductor, type Cue, type Message, type ReplyEvent } from "./conductor.ts";

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

function setup() {
  const log: string[] = [];
  const histories: Message[][] = [];
  const cues: (Cue | null)[] = [];
  let emit: (event: ReplyEvent) => void = () => {};
  let endClip: (() => void) | null = null;
  let failOn = "";
  let now = 0;
  const conductor = new Conductor<string>(
    {
      startReply: async (history, cue, onEvent) => {
        cues.push(cue);
        histories.push(structuredClone(history));
        emit = onEvent;
      },
      cancelReply: async () => {},
      synthesize: async (text) => {
        if (text === failOn) throw new Error("合成の失敗");
        return text;
      },
      fixed: async (text) => text,
      play: (clip) => {
        log.push(`play ${clip}`);
        return new Promise((resolve) => (endClip = resolve));
      },
      stop: () => {
        endClip?.();
        endClip = null;
      },
      onState: (state) => log.push(state),
      onSpeak: () => {},
      onPlay: (active) => log.push(active ? "遊び始め" : "遊び終わり"),
      voice: { listen: () => () => {} },
      // 待ち時間はすぐ過ぎたことにする
      clock: { now: () => (now += 5000), sleep: async () => {} },
      onError: (error) => log.push(`error ${(error as Error).message}`),
    },
    [{ text: "うーんと", clip: "うーんと" }],
  );
  return {
    conductor,
    log,
    histories,
    cues,
    emit: async (event: ReplyEvent) => (emit(event), tick()),
    /** いまの声を鳴り終わらせる */
    end: async () => (endClip?.(), tick()),
    failOn: (text: string) => (failOn = text),
  };
}

test("相づちをすぐ鳴らし、鳴り終わってから返事を順番に話す", async () => {
  const t = setup();
  const turn = t.conductor.hear("わんわん");
  assert.deepEqual(t.log, ["thinking", "play うーんと"]);
  await tick();
  await t.emit({ type: "sentence", text: "わんわん!" });
  await t.emit({ type: "sentence", text: "どこ?" });
  await t.emit({ type: "done" });
  assert.equal(t.log.length, 2);
  await t.end();
  assert.deepEqual(t.log.slice(2), ["talking", "play わんわん!"]);
  await t.end();
  await t.end();
  await turn;
  assert.deepEqual(t.log.slice(4), ["talking", "play どこ?", "idle"]);
});

test("途中で新しい発言が来たら、前の返事をやめ、話した文だけを履歴に残す", async () => {
  const t = setup();
  const first = t.conductor.hear("ひとつめ");
  await tick();
  const oldEmit = t.emit;
  await oldEmit({ type: "sentence", text: "はなした。" });
  await oldEmit({ type: "sentence", text: "はなしてない。" });
  await t.end();
  const second = t.conductor.hear("ふたつめ");
  await tick();
  await first;
  assert.deepEqual(t.log.slice(-2), ["thinking", "play うーんと"]);
  assert.deepEqual(t.histories[1], [
    { role: "user", content: "ひとつめ" },
    { role: "assistant", content: "はなした。" },
    { role: "user", content: "ふたつめ" },
  ]);
  await t.emit({ type: "done" });
  await t.end();
  await t.end();
  await second;
  assert.equal(t.log.at(-1), "idle");
});

test("返事を話し終えてから数え始め、最後にほめる", async () => {
  const t = setup();
  const turn = t.conductor.hear("3から2");
  await tick();
  await t.emit({ type: "play", name: "count_together", args: { from: 3, to: 2 } });
  await t.emit({ type: "play", name: "count_together", args: { from: 1, to: 9 } });
  await t.emit({ type: "sentence", text: "かぞえよう!" });
  await t.emit({ type: "done" });
  for (let i = 0; i < 5; i++) await t.end();
  // ほめている間に、続きの感想を作る
  assert.deepEqual(t.cues, ["before_count", "after_count"]);
  await t.emit({ type: "sentence", text: "2までいえたね!" });
  await t.emit({ type: "play", name: "count_together", args: {} });
  await t.emit({ type: "done" });
  await t.end();
  await t.end();
  await turn;
  assert.deepEqual(t.log.slice(2), [
    ...["talking", "play かぞえよう!", "遊び始め", "talking", "play せーの!"],
    ...["talking", "play 3!", "listening", "talking", "play 2!", "listening"],
    ...["talking", "play すごい!", "遊び終わり"],
    ...["talking", "play 2までいえたね!", "idle"],
  ]);
  void t.conductor.hear("もう1回");
  await tick();
  assert.equal(t.cues[2], "before_count");
  assert.deepEqual(t.histories[2], [
    { role: "user", content: "3から2" },
    { role: "assistant", content: "かぞえよう!", play: { name: "count_together", args: { from: 3, to: 2 } } },
    { role: "assistant", content: "2までいえたね!" },
    { role: "user", content: "もう1回" },
  ]);
});

test("数えるのを途中でやめると、一言だけ言って待機に戻る", async () => {
  const t = setup();
  const turn = t.conductor.hear("1から10");
  await tick();
  await t.emit({ type: "play", name: "count_together", args: {} });
  await t.emit({ type: "done" });
  await t.end();
  await t.end();
  await t.end();
  assert.equal(t.log.at(-1), "play 1!");
  t.conductor.stopPlay();
  await tick();
  assert.deepEqual(t.log.slice(-2), ["talking", "play またあそぼうね!"]);
  await t.end();
  await turn;
  assert.deepEqual(t.log.slice(-2), ["遊び終わり", "idle"]);
});

test("「せーの!」の間にやめても、数え始めない", async () => {
  const t = setup();
  void t.conductor.hear("1から10");
  await tick();
  await t.emit({ type: "play", name: "count_together", args: {} });
  await t.emit({ type: "done" });
  await t.end();
  await t.end();
  assert.equal(t.log.at(-1), "play せーの!");
  t.conductor.stopPlay();
  await tick();
  assert.equal(t.log.at(-1), "play またあそぼうね!");
});

test("知らない遊びは無視する", async () => {
  const t = setup();
  void t.conductor.hear("あ");
  await tick();
  await t.emit({ type: "play", name: "fly_together", args: {} });
  await t.emit({ type: "done" });
  await t.end();
  assert.equal(t.log.at(-1), "play うんうん、それで?");
});

test("読み上げられる返事がなくても、黙り込まない", async () => {
  const t = setup();
  const turn = t.conductor.hear("あ");
  await tick();
  await t.emit({ type: "done" });
  await t.end();
  assert.equal(t.log.at(-1), "play うんうん、それで?");
  await t.end();
  await turn;
  assert.equal(t.log.at(-1), "idle");
});

test("返事や合成の失敗を伝える", async () => {
  const t = setup();
  const first = t.conductor.hear("あ");
  await tick();
  await t.emit({ type: "error", message: "切れた" });
  await t.end();
  await first;
  assert.ok(t.log.includes("error 切れた"));

  t.failOn("だめ。");
  const second = t.conductor.hear("い");
  await tick();
  await t.emit({ type: "sentence", text: "だめ。" });
  await t.emit({ type: "done" });
  await t.end();
  await second;
  assert.ok(t.log.includes("error 合成の失敗"));
});

test("はっきり頼まれたら、LLMが遊びを呼ばなくても数える", async () => {
  const t = setup();
  void t.conductor.hear("5から6!");
  await tick();
  await t.emit({ type: "done" });
  await t.end();
  assert.equal(t.log.at(-1), "play いっしょに、かぞえよう!");
  await t.end();
  assert.equal(t.log.at(-1), "play せーの!");
  await t.end();
  assert.equal(t.log.at(-1), "play 5!");
});

test("LLMに送る履歴は、直近の20発言まで", async () => {
  const t = setup();
  for (let i = 0; i < 22; i++) {
    const turn = t.conductor.hear(String(i));
    await tick();
    await t.emit({ type: "sentence", text: "うん。" });
    await t.emit({ type: "done" });
    await t.end();
    await t.end();
    await turn;
  }
  assert.equal(t.histories.at(-1)!.length, 20);
  assert.equal(t.histories.at(-1)!.at(-1)!.content, "21");
});

test("声をかけてから待機に移り、途中で話しかけられたら答える", async () => {
  const t = setup();
  const first = t.conductor.greet("おはよう!");
  await tick();
  assert.deepEqual(t.log, ["talking", "play おはよう!"]);
  await t.end();
  await first;
  assert.equal(t.log.at(-1), "idle");
  const second = t.conductor.greet("おはよう!");
  await tick();
  void t.conductor.hear("わんわん");
  await second;
  await tick();
  assert.deepEqual(t.log.slice(-2), ["thinking", "play うーんと"]);
});

test("相手が替わったら、前の会話をLLMに送らない", async () => {
  const t = setup();
  void t.conductor.hear("ひとつめ");
  await tick();
  t.conductor.forget();
  void t.conductor.hear("ふたつめ");
  await tick();
  assert.deepEqual(t.histories.at(-1), [{ role: "user", content: "ふたつめ" }]);
});

test("やめて黙ると、届いた返事も遊びも続けず、会話は覚えている", async () => {
  const t = setup();
  const first = t.conductor.hear("ひとつめ");
  await tick();
  await t.emit({ type: "sentence", text: "はなした。" });
  await t.end();
  t.conductor.quit();
  await first;
  const quiet = t.log.length;
  await t.emit({ type: "sentence", text: "おくれてきた。" });
  await t.emit({ type: "done" });
  assert.equal(t.log.length, quiet);

  const second = t.conductor.hear("5まで");
  await tick();
  assert.equal(t.histories[1].length, 3);
  await t.emit({ type: "play", name: "count_together", args: { from: 1, to: 5 } });
  await t.emit({ type: "done" });
  await t.end();
  await t.end();
  assert.ok(t.log.includes("遊び始め"));
  t.conductor.quit();
  await second;
  assert.equal(t.log.at(-1), "遊び終わり");
});
