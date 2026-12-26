// アプリに同梱する llama.cpp と、アプリが使うモデルを取得する。版とハッシュ値は setup.json で固定する。
// 使い方: app で npm run setup
import { copyFile, mkdir, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { fetchAll, fetchFile } from "../../experiments/fetch-file.mjs";

/** サーバーを動かすのに要るものだけを同梱する */
const NEEDED = /^(llama-server\.exe|llama-server-impl\.dll|llama-common\.dll|llama\.dll|mtmd\.dll|ggml(-base|-vulkan|-cpu-\w+)?\.dll|libomp\.dll|LICENSE.*)$/;

const path = (relative) => fileURLToPath(new URL(relative, import.meta.url));
const { llama, models } = JSON.parse(await readFile(path("./setup.json"), "utf8"));
const { identifier } = JSON.parse(await readFile(path("../src-tauri/tauri.conf.json"), "utf8"));

const downloads = path("../src-tauri/downloads/");
await mkdir(downloads, { recursive: true });
await fetchFile(llama, downloads);
const from = join(downloads, llama.unzip);
const to = path("../src-tauri/resources/llama/");
const files = (await readdir(from)).filter((name) => NEEDED.test(name));
await Promise.all(files.map((name) => copyFile(join(from, name), join(to, name))));
console.log(`同梱する llama.cpp: ${files.length}個のファイル`);

// アプリがモデルを読む場所（src-tauri/src/lib.rs の models_dir）と合わせる
await fetchAll(models, join(process.env.LOCALAPPDATA, identifier, "models"));
