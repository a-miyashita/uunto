# uunto（うーんと）

幼児のおしゃべりに付き合う、デスクトップの音声ロボットです。
突飛な発言も否定せず受け止めて、一緒に声を出す遊びに変えます。

> こども「1から10!」
> ロボット「わかった、いっしょに数えよう。せーの!」
> ふたり「いち」「に」「さん」……「じゅう!」
> ロボット「すごい!」

名前は、ロボットが考えるときの「うーんと……」から取りました。

**状態: 開発中（v0.4 まで完了）。** 話しかけるか、文字を打つと、ロボットが声で返します。「1から10!」と言うと、一緒に数えます。数える遊びでは、マイクで声が出たかを聞きます（スペースキーでも代わりになります）。小さい子の言葉はよく聞き違えますが、聞こえた言葉のまま会話を続けます。

## 方針

- **ローカルだけで動かせる状態を保つ。** いまは、音声も会話も外部サービスに送らない
- **掛け合いのテンポはプログラムが握る。** LLMは「何をして遊ぶか」と自由会話を担当する
- **待ち時間は演出にする。** 考えている顔と声を見せて、黙り込まない
- **小さく確かめながら進める。** 文字入力 → 声 → 掛け合い → マイクの順

## 想定しないこと

- 子供だけでの利用。大人が同席する前提です
- 不特定多数へのサービス提供

## 構成

| パス | 内容 |
|---|---|
| `docs/specs/` | いま正しい仕様。全体の構成、窓口、掛け合いの状態遷移 |
| `docs/adrs/` | 設計の決定と、その理由 |
| `docs/plans/` | 開発中の計画と申し送り。次にやること、未確認の事項 |
| `prompts/` | ロボットの性格と、LLMから呼べる遊びの定義 |
| `experiments/` | 検証用スクリプト（Node.js、依存パッケージなし）。取得した道具とモデルは `experiments/tools/`（Git管理外） |
| `app/experiments/` | アプリと同じ WebView2 の上で動かす、検証用の画面 |
| `app/` | デスクトップアプリ（Tauri 2）。`src/` が画面側、`src-tauri/` が Rust 側 |
| `AGENTS.md` | 開発のルール。ドキュメントの書き方も含む |

## 開発の準備

開発と検証は、GPUを積んだ Windows マシンで行います。

必要なもの: Git、Node.js 24以上、Rust、Visual Studio の「C++ によるデスクトップ開発」、Ollama、VOICEVOX。

```powershell
git clone https://github.com/a-miyashita/uunto
cd uunto
git config core.hooksPath .githooks
```

`core.hooksPath` を設定すると、録音ファイルや `private/` のコミットが止まります。

## 動かす

Ollama と、CPU モードの VOICEVOX を起動しておきます。モデルは初回だけ取得します。

```powershell
ollama pull gemma4:12b
node experiments/setup-asr.mjs   # 音声認識（約4.7GB。比較に使ったモデルも含む）
cd app
npm install
npm run ears                     # 音声認識のサーバー。動かしたままにする
```

別のターミナルで、`app` からアプリを起動します。音声認識のサーバーがなくても、文字では話せます。

```powershell
npm run tauri dev
```

テストは、画面側が `npm test`、Rust 側が `app/src-tauri` で `cargo test` です。

次にやることは、[docs/plans/handoff.md](docs/plans/handoff.md) にあります。
