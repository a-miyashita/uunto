// アプリに同梱する llama.cpp と音声合成の部品、ビルドに使う CMake、アプリが使うモデルを取得する。版とハッシュ値は setup.json で固定する。
// 使い方: app で npm run setup
import { copyFile, cp, mkdir, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { fetchAll } from "../../experiments/fetch-file.mjs";

/** サーバーを動かすのに要るものだけを同梱する */
const NEEDED = /^(llama-server\.exe|llama-server-impl\.dll|llama-common\.dll|llama\.dll|mtmd\.dll|ggml(-base|-vulkan|-cpu-\w+)?\.dll|libomp\.dll|LICENSE.*)$/;

const path = (relative) => fileURLToPath(new URL(relative, import.meta.url));
const { cmake, llama, voicevox, models } = JSON.parse(await readFile(path("./setup.json"), "utf8"));
const { identifier } = JSON.parse(await readFile(path("../src-tauri/tauri.conf.json"), "utf8"));

const downloads = path("../src-tauri/downloads/");
await mkdir(downloads, { recursive: true });
await fetchAll([cmake, llama, ...Object.values(voicevox)], downloads);
if (process.exitCode) process.exit();
const from = join(downloads, llama.unzip);
const to = path("../src-tauri/resources/llama/");
const files = (await readdir(from)).filter((name) => NEEDED.test(name));
await Promise.all(files.map((name) => copyFile(join(from, name), join(to, name))));
console.log(`同梱する llama.cpp: ${files.length}個のファイル`);

// 置く名前は src-tauri/src/mouth.rs と config.rs に合わせる
const voice = path("../src-tauri/resources/voicevox/");
const downloaded = (name) => join(downloads, name);
await mkdir(join(voice, "notices"), { recursive: true });
await cp(downloaded("dictionary"), join(voice, "dict"), { recursive: true });
await Promise.all(
  [
    ["onnxruntime/lib/voicevox_onnxruntime.dll", "voicevox_onnxruntime.dll"],
    ["onnxruntime/third-party-notices.html", "notices/onnxruntime-third-party.html"],
    ["onnxruntime/TERMS.txt", "notices/onnxruntime.txt"],
    ["dictionary/COPYING", "notices/dictionary.txt"],
    ["TERMS.txt", "notices/voice-models.txt"],
    ["LICENSE", "notices/core.txt"],
  ].map(([source, name]) => copyFile(downloaded(source), join(voice, name))),
);
console.log("同梱する音声合成の部品: 準備できた");

// アプリがモデルを読む場所（src-tauri/src/lib.rs の models_dir）と合わせる
await fetchAll(models, join(process.env.LOCALAPPDATA, identifier, "models"));
