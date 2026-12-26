// アプリに同梱する llama.cpp と音声合成の部品、ビルドに使う CMake を取得し、規約とライセンスを集める。モデルは、アプリが初めて起動したときに取得する。版とハッシュ値は setup.json で固定する。
// 使い方: app で npm run setup
import { execFileSync } from "node:child_process";
import { copyFile, cp, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { fetchAll, fetchFile } from "../../experiments/fetch-file.mjs";

/** サーバーを動かすのに要るものだけを同梱する */
const NEEDED =
  /^(llama-server\.exe|llama-server-impl\.dll|llama-common\.dll|llama\.dll|mtmd\.dll|ggml(-base|-vulkan|-cpu-\w+)?\.dll|libomp\.dll)$/;

const path = (relative) => fileURLToPath(new URL(relative, import.meta.url));
const { cmake, licenses, llama, voicevox } = JSON.parse(await readFile(path("./setup.json"), "utf8"));

const downloads = path("../src-tauri/downloads/");
await mkdir(downloads, { recursive: true });
await fetchAll([cmake, llama, ...Object.values(voicevox)], downloads);
if (process.exitCode) process.exit();
const from = join(downloads, llama.unzip);
const resources = path("../src-tauri/resources/");
for (const folder of ["llama", "notices", "vcruntime", "voicevox"]) {
  await mkdir(join(resources, folder), { recursive: true });
}
const files = (await readdir(from)).filter((name) => NEEDED.test(name));
await Promise.all(files.map((name) => copyFile(join(from, name), join(resources, "llama", name))));
console.log(`同梱する llama.cpp: ${files.length}個のファイル`);

// llama.cpp と音声合成の部品は、Visual C++ の実行時の部品を使う。入っていないPCでも動くように、同梱する
const vswhere = join(process.env["ProgramFiles(x86)"], "Microsoft Visual Studio/Installer/vswhere.exe");
const find = ["-latest", "-products", "*", "-find", "VC/Redist/MSVC/*/x64/Microsoft.VC*.CRT/vcruntime140.dll"];
const runtime = execFileSync(vswhere, find, { encoding: "utf8" }).trim().split(/\r?\n/).at(-1);
if (!runtime) throw new Error("Visual Studio に、C++ の再頒布可能パッケージが見つからない");
// アプリ本体と llama-server.exe は、それぞれ自分と同じフォルダから読む
for (const name of ["msvcp140.dll", "msvcp140_1.dll", "vcruntime140.dll", "vcruntime140_1.dll"]) {
  for (const folder of ["vcruntime", "llama"]) {
    await copyFile(join(dirname(runtime), name), join(resources, folder, name));
  }
}
console.log("同梱する Visual C++ の部品: 準備できた");

// 置く名前は src-tauri/src/mouth.rs と config.rs に合わせる
const notices = join(resources, "notices");
const voice = join(resources, "voicevox");
const downloaded = (name) => join(downloads, name);
await cp(downloaded("dictionary"), join(voice, "dict"), { recursive: true });
await Promise.all(
  [
    ["onnxruntime/lib/voicevox_onnxruntime.dll", join(voice, "voicevox_onnxruntime.dll")],
    ["onnxruntime/TERMS.txt", join(notices, "onnxruntime.txt")],
    ["dictionary/COPYING", join(notices, "dictionary.txt")],
    ["TERMS.txt", join(notices, "voice-models.txt")],
    ["LICENSE", join(notices, "core.txt")],
  ].map(([source, to]) => copyFile(downloaded(source), to)),
);
console.log("同梱する音声合成の部品: 準備できた");

// ONNX Runtime が使っている部品の一覧は HTML なので、文字だけにする
const html = await readFile(downloaded("onnxruntime/third-party-notices.html"), "utf8");
const entities = { lt: "<", gt: ">", quot: '"', amp: "&", "#39": "'", "#x27": "'", "#x2f": "/" };
const text = html
  .replace(/<(style|script)[^]*?<\/\1>/g, "")
  .replace(/<h\d[^>]*>/g, "\n\n==== ")
  .replace(/<[^>]+>/g, "")
  .replace(/&([#\w]+);/g, (whole, name) => entities[name.toLowerCase()] ?? whole)
  .replace(/[ \t]+$/gm, "")
  .replace(/\n{3,}/g, "\n\n")
  .trim();
await writeFile(join(notices, "onnxruntime-third-party.txt"), text + "\n");

// 同じ名前のファイルが多いので、1つずつ別のフォルダに取得する
async function collect(files, name) {
  const texts = files.map(async ({ title, ...file }) => {
    const dir = licenseDir(title);
    await mkdir(dir, { recursive: true });
    const text = await readFile(await fetchFile(file, dir), "utf8");
    return `==== ${title}\n\n${text.trim()}\n`;
  });
  await writeFile(join(notices, name), (await Promise.all(texts)).join("\n\n"));
}
const licenseDir = (title) => join(downloads, "licenses", title);
await collect(licenses.llama, "llama.txt");
await collect(licenses.openJtalk, "open-jtalk.txt");
await copyFile(join(from, "LICENSE-LLVM-OpenMP"), join(notices, "openmp.txt"));
await import("./licenses.mjs");
