// 音声認識が聞き違えた言葉を、そのままLLMに渡し、会話として続くかを見る。
// 使い方: node experiments/check-heard-replies.mjs <private/asr-results/の結果.json> [--avatar robot] [--asr qwen3-asr-1.7b-gpu]
//         [--who child] [--prompt prompts/common.md] [--gguf ファイル] [--draft ファイル]
// 録音の言葉が出るので、結果は画面に出すだけで、ファイルに残さない。
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { chat, DRAFT, MODEL, startLlama, systemPrompt } from "./llm.mjs";

const { values: opt, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    avatar: { type: "string", default: "robot" },
    asr: { type: "string", default: "qwen3-asr-1.7b-gpu" },
    who: { type: "string", default: "child" },
    prompt: { type: "string" },
    gguf: { type: "string", default: MODEL },
    draft: { type: "string", default: DRAFT },
  },
});
const read = (path) => readFile(new URL(path, import.meta.url), "utf8");
const system = await systemPrompt({ avatar: opt.avatar, common: opt.prompt });
const report = JSON.parse(await readFile(positionals[0], "utf8"));
const { rows } = report.find((r) => r.model === opt.asr);

const server = await startLlama({ model: opt.gguf, draft: opt.draft });
for (const row of rows.filter((r) => r.id.startsWith(opt.who))) {
  const start = performance.now();
  const { text, plays: called } = await chat({
    url: server.url,
    messages: [
      { role: "system", content: system },
      { role: "user", content: row.text },
    ],
  });
  const plays = called.map((p) => ` [${p.name} ${JSON.stringify(p.arguments)}]`).join("");
  const seconds = ((performance.now() - start) / 1000).toFixed(1);
  console.log(`${row.errors ? "×" : "○"} 本当: ${row.expected} / 聞こえた: ${row.text}\n    → ${text}${plays}（${seconds}秒）`);
}
server.stop();
