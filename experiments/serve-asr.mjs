// アプリが使う音声認識のサーバーを起動する。止めるまで動き続ける（Ctrl+C で止める）。
// 使い方: node experiments/serve-asr.mjs（app では npm run ears）
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** app/src-tauri/src/config.rs の EARS_URL と合わせる */
const PORT = "18178";
const MODEL = "qwen3-asr-1.7b-gpu";

/** 聞くのは1つずつで、長くても10秒。使うGPUメモリを減らす */
const SMALLER = ["-np", "1", "-c", "1024"];

const tools = fileURLToPath(new URL("./tools/", import.meta.url));
const { models } = JSON.parse(await readFile(new URL("./asr-models.json", import.meta.url), "utf8"));
const { server, args } = models.find((m) => m.name === MODEL);
const dir = join(tools, "llama");
const found = existsSync(dir) && (await readdir(dir, { recursive: true })).find((f) => f.endsWith(server));
if (!found || !existsSync(join(tools, args[1]))) {
  console.error("先に node experiments/setup-asr.mjs を実行してください");
  process.exit(1);
}
const child = spawn(join(dir, found), [...args, ...SMALLER, "--host", "127.0.0.1", "--port", PORT], { cwd: tools, stdio: "inherit" });
child.on("error", (error) => console.error(`起動できない: ${error.message}`));
child.on("close", (code) => process.exit(code ?? 1));
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill());
