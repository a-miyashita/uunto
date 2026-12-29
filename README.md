# うーんと (uunto)

幼児のおしゃべりに付き合う、デスクトップの音声ロボットです。
突飛な発言も否定せず受け止めて、一緒に声を出す遊びに変えます。

> こども「1から10!」
> ロボット「わかった、いっしょに数えよう。せーの!」
> ふたり「いち」「に」「さん」……「じゅう!」
> ロボット「すごい!」

名前は、ロボットが考えるときの「うーんと……」から取りました。

話しかけるか、文字を打つと、ロボットが声で返します。「1から10!」と言うと、一緒に数えます。数える遊びでは、マイクで声が出たかを聞きます（スペースキーでも代わりになります）。小さい子の言葉はよく聞き違えますが、聞こえた言葉のまま会話を続けます。

まだ開発中です。

## 方針

- **ローカルだけで動かせる状態を保つ。** いまは、音声も会話も外部サービスに送らない
- **掛け合いのテンポはプログラムが握る。** LLMは「何をして遊ぶか」と自由会話を担当する
- **待ち時間は演出にする。** 考えている顔と声を見せて、黙り込まない
- **小さく確かめながら進める。** 文字入力 → 声 → 掛け合い → マイクの順

## 想定しないこと

- 子供だけでの利用。大人が同席する前提です
- 不特定多数へのサービス提供

## インストール

[Releases](https://github.com/a-miyashita/uunto/releases) から `uunto_<版>_x64-setup.exe` をダウンロードして実行します。

- Windows（64ビット）用です。確かめたのは、Intel Arc Pro B50（GPUメモリ16GB）を積んだ Windows 11 の1台だけです。GPUメモリが 14GB より少ないと、遅いか、動かないかもしれません
- インストーラーに署名はしていません。Windows の警告が出ることがあります
- 初めて起動すると、モデル（約10GB）をダウンロードする画面が出ます。その後は、インターネットなしで動きます

## 構成

| パス | 内容 |
|---|---|
| `docs/specs/` | いま正しい仕様。全体の構成、窓口、掛け合いの状態遷移 |
| `docs/adrs/` | 設計の決定と、その理由 |
| `docs/plans/` | 開発中の計画と申し送り。次にやること、未確認の事項 |
| `prompts/` | どのアバターにも共通の、LLMへの指示と、LLMから呼べる遊びの定義 |
| `app/avatars/` | アバターごとの見た目、声、性格。足し方もここにある |
| `experiments/` | 検証用スクリプト（Node.js、依存パッケージなし）。取得した道具とモデルは `experiments/tools/`（Git管理外） |
| `app/experiments/` | アプリと同じ WebView2 の上で動かす、検証用の画面 |
| `app/` | デスクトップアプリ（Tauri 2）。`src/` が画面側、`src-tauri/` が Rust 側 |
| `AGENTS.md` | 開発のルール。ドキュメントの書き方も含む |

## 開発の準備

開発と検証は、GPUを積んだ Windows マシンで行います。

必要なもの: Git、Node.js 24以上、Rust、Visual Studio の「C++ によるデスクトップ開発」。

`experiments/` の一部のスクリプトと `npm run mic-check` には、起動済みの VOICEVOX（CPU モード）も要ります。

```powershell
git clone https://github.com/a-miyashita/uunto
cd uunto
git config core.hooksPath .githooks
```

`core.hooksPath` を設定すると、録音ファイルや `private/` のコミットが止まります。

## 動かす

`npm run setup` は初回だけ実行します。同梱する部品が替わったときも、もう一度実行します。

```powershell
cd app
npm install
npm run setup                    # llama.cpp、音声合成と Visual C++ の部品、CMake、ライセンスの文
```

`app` からアプリを起動します。初めて起動すると、モデル（約10GB）をダウンロードする画面が出ます。`experiments/` のスクリプトも、ここで取得したモデルを使います。ほかに起動しておくものはありません。LLMと音声認識のサーバーは、アプリが起動し、アプリと一緒に終わります。

```powershell
npm run tauri dev
```

初めて話すときは、ロボットが名前を聞きます。名前の呼び方と年齢は、右上の歯車からも変えられます。このPCの中にだけ保存します。

見た目、声、性格の組を「アバター」と呼び、右上の歯車から選びます。ロボット（VOICEVOX:No.7）、きょうりゅう（VOICEVOX:剣崎雌雄）、ねこ（VOICEVOX:猫使アル）、おばけ（VOICEVOX:中国うさぎ）、ようせい（VOICEVOX:ずんだもん）がいます。

インストーラーは、次のコマンドで作ります。`app/src-tauri/target/release/bundle/nsis/` に `うーんと_<版>_x64-setup.exe` ができます（Releases では、ファイル名の先頭が `uunto` になります）。署名はしていません。

```powershell
npm run tauri build
```

インストールしたアプリも、開発中のアプリと同じ場所のモデルと設定を使います。アンインストールしても、モデル（約10GB）と設定は残ります。一緒に消すときは、アンインストールの画面で「ダウンロードしたモデル（約10GB）と設定も消す」を選びます。**開発中のアプリのモデルも消えます。**

テストは、画面側が `npm test`、Rust 側が `app/src-tauri` で `cargo test` です。

### リリース

1. `app/package.json`、`app/src-tauri/tauri.conf.json`、`app/src-tauri/Cargo.toml` の版をそろえて上げ、`npm install` と `cargo check` でロックファイルも合わせて、main に入れる
2. main で `v0.5.0` のように、版と同じ名前のタグを付けて push する
3. GitHub Actions がテストしてインストーラーを作り、GitHub Releases に下書きで載せる
4. 下書きのインストーラーを実機で確かめてから、公開する

次にやることは、[docs/plans/handoff.md](docs/plans/handoff.md) にあります。

## ライセンス

このリポジトリのコード、文書、アバターの絵は [MIT ライセンス](LICENSE)です。

アプリに同梱する部品と、起動時にダウンロードするモデルには、それぞれのライセンスと規約があります。MIT ライセンスは及びません。同梱した部品のライセンスと声の規約は、アプリの歯車のメニューから読めます。

- 声の合成には [VOICEVOX](https://voicevox.hiroshiba.jp/) の技術と声を使っています。クレジット: VOICEVOX:No.7、VOICEVOX:剣崎雌雄、VOICEVOX:猫使アル、VOICEVOX:中国うさぎ、VOICEVOX:ずんだもん
- **声の利用条件は、キャラクターごとに違います。** たとえば No.7 を商用で使うには、事前の確認が要ります。アプリを改造して配るときや、声を録って公開するときは、[VOICEVOX 音声モデルの規約](https://github.com/VOICEVOX/voicevox_vvm/blob/main/TERMS.txt)と、各キャラクターの規約を確かめてください
- 会話の Gemma 4 と、音声認識の Qwen3-ASR は、Apache License 2.0 です
