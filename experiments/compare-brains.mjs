// 同じ発話で、返事の速さと中身を見る。動かし方やモデルを替えるときに比べるためのもの。
// 使い方: node experiments/compare-brains.mjs [--avatar robot] [--api llama|ollama] [--rounds 1] [--no-draft] [--gguf ファイル] [--draft ファイル]
// ollama は、起動済みの Ollama の gemma4:12b を使う
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { chat, DRAFT, MODEL, startLlama, systemPrompt } from "./llm.mjs";

const { values: opt } = parseArgs({
  options: {
    avatar: { type: "string", default: "robot" },
    api: { type: "string", default: "llama" },
    rounds: { type: "string", default: "1" },
    "no-draft": { type: "boolean", default: false },
    gguf: { type: "string", default: MODEL },
    draft: { type: "string", default: DRAFT },
  },
});
const read = (path) => readFile(new URL(path, import.meta.url), "utf8");
const system = { role: "system", content: await systemPrompt({ avatar: opt.avatar }) };
const sets = ["utterances", "utterances-holdout", "utterances-holdout2"];
const texts = (await Promise.all(sets.map((name) => read(`./${name}.json`)))).flatMap((json) => JSON.parse(json));
const median = (xs) => [...xs].sort((a, b) => a - b)[xs.length >> 1];

const server = opt.api === "ollama" ? { url: "http://127.0.0.1:11434", stop() {} } : await startLlama({ model: opt.gguf, draft: opt["no-draft"] ? null : opt.draft });
try {
  const ask = async (text) => {
    const start = performance.now();
    let first = null;
    let all = "";
    const { text: reply, plays } = await chat({
      api: opt.api,
      url: server.url,
      messages: [system, { role: "user", content: text }],
      onText: (part) => {
        all += part;
        if (/[。!?！？]/.test(all)) first ??= performance.now() - start;
      },
    });
    const total = performance.now() - start;
    return { text, reply, plays, first: first ?? total, total };
  };
  for (let i = 0; i < 2; i++) await ask("こんにちは");
  const results = [];
  for (let round = 0; round < Number(opt.rounds); round++) {
    for (const text of texts) {
      const r = await ask(text);
      results.push(r);
      const plays = r.plays.map((p) => ` [${p.name} ${JSON.stringify(p.arguments)}]`).join("");
      console.log(`${(r.first / 1000).toFixed(2)}秒 ${text} → ${r.reply.replaceAll("\n", "⏎")}${plays}`);
    }
  }
  const firsts = results.map((r) => r.first);
  console.log(`\n最初の一文: 中央値 ${(median(firsts) / 1000).toFixed(2)}秒、最長 ${(Math.max(...firsts) / 1000).toFixed(2)}秒 / 全文: 中央値 ${(median(results.map((r) => r.total)) / 1000).toFixed(2)}秒（${results.length}回）`);
  const dir = new URL("./results/", import.meta.url);
  await mkdir(dir, { recursive: true });
  await writeFile(new URL(`brains-${opt.api}-${new Date().toISOString().replace(/[:.]/g, "-")}.json`, dir), JSON.stringify({ opt, results }, null, 2));
} finally {
  server.stop();
}
