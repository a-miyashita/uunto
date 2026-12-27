// 名前を聞かれた答えから、名前の読みと性別を正しく読み取れるかを数える。
// 使い方: node experiments/check-names.mjs [--prompt prompts/read-name.md]
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { startLlama } from "./llm.mjs";

const { values: opt } = parseArgs({ options: { prompt: { type: "string" } } });
const system = await readFile(opt.prompt ?? new URL("../prompts/read-name.md", import.meta.url), "utf8");
const answers = JSON.parse(await readFile(new URL("./name-answers.json", import.meta.url), "utf8"));
/** アプリと同じ形で答えさせる（app/src-tauri/src/brain.rs の read_name） */
const schema = {
  type: "object",
  properties: { name: { type: "string" }, gender: { enum: ["boy", "girl", "unknown"] } },
  required: ["name", "gender"],
};

const server = await startLlama();
let names = 0;
const genders = { 正しい: 0, "迷って聞く（困らない）": 0, "決めつける（困る）": 0 };
const times = [];
for (const { text, name, gender } of answers) {
  const start = performance.now();
  const res = await fetch(`${server.url}/v1/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      messages: [{ role: "system", content: system }, { role: "user", content: text }],
      temperature: 0,
      max_tokens: 60,
      chat_template_kwargs: { enable_thinking: false },
      response_format: { type: "json_schema", json_schema: { name: "name", strict: true, schema } },
    }),
  });
  if (!res.ok) throw new Error(await res.text());
  const { content } = (await res.json()).choices[0].message;
  times.push(performance.now() - start);
  const got = JSON.parse(content);
  if (got.name === name) names++;
  if (gender) genders[got.gender === gender ? "正しい" : got.gender === "unknown" ? "迷って聞く（困らない）" : "決めつける（困る）"]++;
  console.log(`${got.name === name ? "○" : "×"}${!gender ? "－" : got.gender === gender ? "○" : "×"} ${text} → ${got.name || "（なし）"} ${got.gender}`);
}
console.log(`\n名前: ${names}/${answers.length}`);
console.log(`性別: ${Object.entries(genders).map(([k, n]) => `${k} ${n}`).join("、")}`);
console.log(`時間の中央値: ${Math.round(times.sort((a, b) => a - b)[times.length >> 1])}ミリ秒`);
server.stop();
