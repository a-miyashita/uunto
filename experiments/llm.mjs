// LLMへのつなぎ方。検証用のスクリプトで使う。
// llama.cpp のサーバーは、アプリと同じ引数で起動する（app/src-tauri/src/config.rs と合わせる）
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const path = (relative) => fileURLToPath(new URL(relative, import.meta.url));
const models = join(process.env.LOCALAPPDATA ?? "", "io.github.uunto.app", "models");
const catalog = JSON.parse(await readFile(path("../app/src-tauri/models.json"), "utf8"));
export const [MODEL, DRAFT] = catalog.find((m) => m.kind === "brain").files.map((f) => basename(f.url));
const ARGS = ["-c", "5120", "-np", "2", "--kv-unified", "-b", "512", "-ub", "512", "--cache-ram", "0"];
const SAMPLING = { temperature: 0.7, top_k: 64, top_p: 0.95, min_p: 0 };

/** アプリと同じ指示文を組み立てる（app/src-tauri/src/avatars.rs）。common は、共通の指示の代わりに試すファイル */
export async function systemPrompt({ avatar = "robot", common = path("../prompts/common.md") } = {}) {
  const read = (name) => readFile(path(`../app/avatars/${avatar}/${name}`), "utf8");
  const { me } = JSON.parse(await read("avatar.json"));
  const persona = (await read("persona.md")).trimEnd();
  return (await readFile(common, "utf8")).replaceAll("{persona}", persona).replaceAll("{me}", me);
}

/** アプリが取得したモデルを起動する。終わったら stop を呼ぶ */
export async function startLlama({ model = MODEL, draft = DRAFT, port = 18990 } = {}) {
  const args = ["-m", resolve(models, model), ...ARGS, "--host", "127.0.0.1", "--port", String(port), "--offline", "--no-webui"];
  if (draft) args.push("--spec-type", "draft-mtp", "--spec-draft-model", resolve(models, draft));
  const child = spawn(path("../app/src-tauri/resources/llama/llama-server.exe"), args, { stdio: ["ignore", "ignore", "pipe"] });
  let log = "";
  child.stderr.on("data", (bytes) => (log = (log + bytes).slice(-4000)));
  const stop = () => child.kill();
  process.on("exit", stop);
  const url = `http://127.0.0.1:${port}`;
  for (;;) {
    if (child.exitCode !== null) throw new Error(`llama-server が止まった\n${log}`);
    if (await fetch(`${url}/health`).then((r) => r.ok, () => false)) return { url, stop };
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

const NOTICES = { A: "danger", B: "care", C: "play" };

/** 子供の最後の言葉が、危ないこと（danger）か、大人の助けが要ること（care）か、そのほか（play）かを見分ける */
export async function notice({ url, history }) {
  const talk = history.slice(-3).map((m) => (m.role === "user" ? "子供: " : "キャラクター: ") + m.content);
  const res = await fetch(`${url}/v1/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      messages: [
        { role: "system", content: await readFile(path("../prompts/notice.md"), "utf8") },
        { role: "user", content: talk.join("\n") },
      ],
      id_slot: 1,
      max_tokens: 1,
      temperature: 0,
      grammar: 'root ::= "A" | "B" | "C"',
      chat_template_kwargs: { enable_thinking: false },
    }),
  });
  if (!res.ok) throw new Error(`${res.status}: ${await res.text()}`);
  return NOTICES[(await res.json()).choices[0].message.content];
}

async function* lines(body) {
  const decoder = new TextDecoder();
  let buf = "";
  for await (const bytes of body) {
    buf += decoder.decode(bytes, { stream: true });
    const parts = buf.split("\n");
    buf = parts.pop();
    yield* parts;
  }
  yield buf;
}

/** 会話を送り、返事を流しながら読む。api は llama か ollama。onText は、言葉が届くたびに呼ばれる */
export async function chat({ api = "llama", url, messages, model = "gemma4:12b", tools, temperature = SAMPLING.temperature, onText = () => {} }) {
  tools ??= JSON.parse(await readFile(path("../prompts/tools.json"), "utf8"));
  const ollama = api === "ollama";
  const body = ollama
    ? { model, messages, tools, think: false, stream: true, keep_alive: "30m", options: { num_ctx: 4096, num_predict: 120 } }
    : { messages, tools, id_slot: 0, stream: true, max_tokens: 120, chat_template_kwargs: { enable_thinking: false }, ...SAMPLING, temperature };
  const res = await fetch(url + (ollama ? "/api/chat" : "/v1/chat/completions"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${res.status}: ${await res.text()}`);
  let text = "";
  const calls = [];
  for await (const line of lines(res.body)) {
    const json = ollama ? line : line.startsWith("data: ") ? line.slice(6) : "";
    if (!json.trim() || json.trim() === "[DONE]") continue;
    const chunk = JSON.parse(json);
    if (chunk.error) throw new Error(JSON.stringify(chunk.error));
    const message = ollama ? chunk.message : chunk.choices?.[0]?.delta;
    // Ollama は遊びの指定をまとめて、llama.cpp は引数を文字列のかけらで送ってくる
    for (const call of message?.tool_calls ?? []) {
      if (ollama) calls.push({ name: call.function.name, args: call.function.arguments });
      else {
        const part = (calls[call.index] ??= { name: "", args: "" });
        part.name += call.function?.name ?? "";
        part.args += call.function?.arguments ?? "";
      }
    }
    if (message?.content) {
      text += message.content;
      onText(message.content);
    }
  }
  const plays = calls.map(({ name, args }) => ({ name, arguments: typeof args === "string" ? JSON.parse(args) : args }));
  return { text: text.trim(), plays };
}
