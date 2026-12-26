// 音声認識が聞き違えた言葉を、そのままLLMに渡し、会話として続くかを見る。
// 使い方: node experiments/check-heard-replies.mjs <private/asr-results/の結果.json> [--asr qwen3-asr-1.7b-gpu]
//         [--who child] [--prompt prompts/robot.md] [--model gemma4:12b] [--ollama http://127.0.0.1:11434]
// 録音の言葉が出るので、結果は画面に出すだけで、ファイルに残さない。
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";

const { values: opt, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    asr: { type: "string", default: "qwen3-asr-1.7b-gpu" },
    who: { type: "string", default: "child" },
    prompt: { type: "string" },
    model: { type: "string", default: "gemma4:12b" },
    ollama: { type: "string", default: "http://127.0.0.1:11434" },
  },
});
const read = (path) => readFile(new URL(path, import.meta.url), "utf8");
const system = opt.prompt ? await readFile(opt.prompt, "utf8") : await read("../prompts/robot.md");
const tools = JSON.parse(await read("../prompts/tools.json"));
const report = JSON.parse(await readFile(positionals[0], "utf8"));
const { rows } = report.find((r) => r.model === opt.asr);

for (const row of rows.filter((r) => r.id.startsWith(opt.who))) {
  const start = performance.now();
  const res = await fetch(`${opt.ollama}/api/chat`, {
    method: "POST",
    body: JSON.stringify({
      model: opt.model,
      think: false,
      stream: false,
      keep_alive: "30m",
      tools,
      options: { num_ctx: 4096, num_predict: 120 },
      messages: [
        { role: "system", content: system },
        { role: "user", content: row.text },
      ],
    }),
  });
  if (!res.ok) throw new Error(`${res.status}: ${await res.text()}`);
  const { message } = await res.json();
  const plays = (message.tool_calls ?? []).map((c) => ` [${c.function.name} ${JSON.stringify(c.function.arguments)}]`).join("");
  const seconds = ((performance.now() - start) / 1000).toFixed(1);
  console.log(`${row.errors ? "×" : "○"} 本当: ${row.expected} / 聞こえた: ${row.text}\n    → ${message.content.trim()}${plays}（${seconds}秒）`);
}
