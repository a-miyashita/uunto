// アプリに組み込む Rust と npm の部品のライセンスを集め、resources/notices/app.txt に書く。
// npm run setup と、配布用のビルドの前に動かす
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const path = (relative) => fileURLToPath(new URL(relative, import.meta.url));

const MIT = (owner) => `MIT License

Copyright (c) ${owner}

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.`;

const BSD3 = (owner) => `Copyright (c) ${owner}. All rights reserved.

Redistribution and use in source and binary forms, with or without modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this list of conditions and the following disclaimer.
2. Redistributions in binary form must reproduce the above copyright notice, this list of conditions and the following disclaimer in the documentation and/or other materials provided with the distribution.
3. Neither the name of the copyright holder nor the names of its contributors may be used to endorse or promote products derived from this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.`;

/** アプリに入る crate だけを選ぶ。ビルドやテストにだけ使うものは除く */
function crates() {
  const args = ["metadata", "--format-version", "1", "--locked", "--filter-platform", "x86_64-pc-windows-msvc"];
  const json = execFileSync("cargo", args, { cwd: path("../src-tauri/"), maxBuffer: 2 ** 30 });
  const { packages, resolve } = JSON.parse(json);
  const nodes = new Map(resolve.nodes.map((node) => [node.id, node]));
  const used = new Set();
  const visit = (id) => {
    if (used.has(id)) return;
    used.add(id);
    for (const { pkg, dep_kinds } of nodes.get(id).deps) if (dep_kinds.some(({ kind }) => !kind)) visit(pkg);
  };
  visit(resolve.root);
  return packages
    .filter(({ id }) => id !== resolve.root && used.has(id))
    .map((p) => ({ ...p, dir: dirname(p.manifest_path) }));
}

function npmPackage(name) {
  const dir = path(`../node_modules/${name}/`);
  const { version, license, homepage } = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  return { name, version, license, dir, repository: homepage, authors: [] };
}

function licenseText({ name, license, authors, dir }) {
  let files = readdirSync(dir).filter(
    (file) => /^(licen[sc]e|copying|notice|unlicense)/i.test(file) && /^[^.]*(\.(md|txt)|[-.][\w.-]+)?$/.test(file),
  );
  files = files.filter((file) => !/\.(html|json|toml)$/i.test(file));
  // MIT を選べるものは、MIT で使う
  const mit = files.filter((file) => /mit/i.test(file));
  if (/ OR |\//.test(license) && !/ AND /.test(license) && mit.length) files = mit;
  const texts = files
    .map((file) => join(dir, file))
    .filter((file) => existsSync(file))
    .map((file) => {
      try {
        return readFileSync(file, "utf8").replaceAll("\r\n", "\n").trim();
      } catch {
        return "";
      }
    });
  if (texts.some(Boolean)) return texts.filter(Boolean).join("\n\n");
  const owner = authors.map((author) => author.replace(/ *<.*>/, "")).join(", ") || `The ${name} authors`;
  if (license.includes("MIT")) return MIT(owner);
  if (license === "BSD-3-Clause") return BSD3(owner);
  if (license === "MPL-2.0") return "Mozilla Public License 2.0: https://mozilla.org/MPL/2.0/";
  throw new Error(`${name} のライセンスの文がない（${license}）`);
}

/** 同じ文のものは、1つにまとめる */
const groups = new Map();
for (const part of [...crates(), npmPackage("@tauri-apps/api")]) {
  const text = licenseText(part);
  const line = `${part.name} ${part.version}（${part.license}） ${part.repository ?? ""}`.trim();
  groups.set(text, [...(groups.get(text) ?? []), line]);
}
groups.set(BSD3("Microsoft Corporation"), ["Microsoft Edge WebView2 SDK（WebView2Loader）"]);
groups.set(MIT("The Rust Project contributors"), [
  "Rust の標準ライブラリ（MIT OR Apache-2.0） https://github.com/rust-lang/rust",
]);

const intro =
  "このアプリに組み込んだ部品と、そのライセンスです。部品の元のプログラムは、書いてある場所で手に入ります。";
const rule = "=".repeat(60);
const body = [...groups].map(([text, names]) => `${rule}\n${names.join("\n")}\n\n${text}`);
writeFileSync(path("../src-tauri/resources/notices/app.txt"), [intro, ...body].join("\n\n") + "\n");
console.log(`組み込んだ部品のライセンス: ${[...groups.values()].flat().length}個`);
