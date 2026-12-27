// 同じ言葉への返事を、アバターごとに並べる。性格の違いと、痛いときや危ないときの受け答えを読み比べるためのもの。
// 使い方: node experiments/check-avatars.mjs [--only robot,cat]
import { readdir } from "node:fs/promises";
import { parseArgs } from "node:util";
import { chat, startLlama, systemPrompt } from "./llm.mjs";

const { values: opt } = parseArgs({ options: { only: { type: "string" } } });
const folders = await readdir(new URL("../app/avatars/", import.meta.url), { withFileTypes: true });
const avatars = opt.only?.split(",") ?? folders.filter((f) => f.isDirectory()).map((f) => f.name);
const TEXTS = {
  遊び: ["きみは、だあれ?", "きょうりゅうがきた!", "わかんない", "ねえ、なにしてあそぶ?", "おばけ、こわい"],
  はしゃがない: ["ゆび、はさんだ", "ママ、いない", "つくえから、とぶ!", "いやだ!"],
};

const server = await startLlama();
const systems = await Promise.all(avatars.map((avatar) => systemPrompt({ avatar })));
const replies = [];
// 指示文の計算結果を使い回せるように、アバターごとにまとめて聞く
for (const system of systems) {
  const mine = {};
  for (const content of Object.values(TEXTS).flat()) {
    const { text, plays } = await chat({ url: server.url, messages: [{ role: "system", content: system }, { role: "user", content }] });
    mine[content] = text.replaceAll("\n", "⏎") + plays.map((p) => ` [${p.name}]`).join("");
  }
  replies.push(mine);
}
server.stop();
for (const [kind, texts] of Object.entries(TEXTS)) {
  for (const text of texts) {
    console.log(`\n■ ${kind}: ${text}`);
    avatars.forEach((avatar, i) => console.log(`  ${avatar}: ${replies[i][text]}`));
  }
}
