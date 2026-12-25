import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import { recordings } from "./experiments/recordings-plugin.ts";
// @ts-expect-error type error without @types/node package
import process from "node:process";
const host = process.env.TAURI_DEV_HOST;

// https://vite.dev/config/
export default defineConfig(({ mode }) => ({
  // 録音の画面（npm run record）のときだけ、録音を保存できるようにする
  plugins: mode === "record" ? [recordings(fileURLToPath(new URL("../private/recordings/", import.meta.url)))] : [],

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. ほかの Tauri アプリ（標準は 1420）とぶつからない番号にする。tauri.conf.json の devUrl と合わせる
  server: {
    port: 1460,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1461,
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**"],
    },
  },
}));
