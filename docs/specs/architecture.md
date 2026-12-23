# 構成

## 全体

```mermaid
flowchart LR
  kid([こども]) -->|声| ear[耳: 声の検知と音声認識]
  adult([おとな]) -->|文字| flow
  ear --> flow{進行役}
  flow -->|会話の履歴| brain[頭: LLM]
  brain -->|返事 または 遊びの指定| flow
  flow --> play[掛け合いエンジン]
  flow --> mouth[口: 音声合成]
  play --> mouth
  flow --> face[顔: 表情と口の動き]
  mouth -->|声| kid
```

文字入力は、音声認識をつないだ後も残す（[ADR 0010](../adrs/0010-keep-text-input.md)）。

## 部品

| 役割 | 使うもの |
|---|---|
| 頭 | gemma4:12b を Ollama で動かす。思考なし（[ADR 0003](../adrs/0003-ollama.md)、[0007](../adrs/0007-no-thinking.md)、[0008](../adrs/0008-gemma4-12b.md)） |
| 口 | VOICEVOX の No.7（ノーマル、話者番号29）。CPU で合成する（[ADR 0011](../adrs/0011-voice-no7.md)） |
| 耳（声の検知） | 未定 |
| 耳（認識） | 未定 |
| 顔・進行・掛け合い | Tauri 2 の画面側（[ADR 0005](../adrs/0005-tauri.md)） |

どの部品も、ローカルのものだけで動かせるようにする（[ADR 0001](../adrs/0001-local-capable.md)）。

## 窓口

頭と口は、Rust 側（`app/src-tauri/src/`）の窓口の後ろに置く。替えるときは、同じ窓口の実装を足す。

```rust
trait Brain {
    async fn check(&self) -> Option<String>; // 使えない理由。None なら使える
    async fn warm_up(&self) -> Result<(), String>;
    // 文が1つできるたびに on_event を呼ぶ。全文を待たずに話し始めるため
    async fn reply(&self, history: &[Message], on_event: &(dyn Fn(BrainEvent) + Send + Sync)) -> Result<(), String>;
}
enum BrainEvent { Sentence(String), Play { name: String, args: Value } }

trait Mouth {
    async fn check(&self) -> Option<String>;
    async fn warm_up(&self) -> Result<(), String>;
    async fn synthesize(&self, text: &str) -> Result<Vec<u8>, String>; // WAV
}
```

画面側（`app/src/`）は、次の Tauri コマンドだけを使う。

| コマンド | 内容 |
|---|---|
| `check_engines()` | 足りないものを、どうすればよいかの文で返す。空なら使える |
| `warm_up()` | 頭と口を先に読み込む |
| `start_reply(history, channel)` | 返事を作り始める。`sentence`、`play`、`done`、`error` を channel で送る。前の返事が残っていれば止める |
| `cancel_reply()` | 返事を止める。止めた返事からは、何も届かない |
| `synthesize(text)` | 一文を合成して WAV を返す |

モデル名、接続先、話者番号などの値は `app/src-tauri/src/config.rs` にまとめる。

頭と口への接続は、プロキシの設定に従わない。会話を外に出さないため（[ADR 0001](../adrs/0001-local-capable.md)）。

耳の窓口は、まだ決めていない。

## 文の切り出し

- 「。」「!」「?」（全角も）までを一文とする。続く記号は同じ文に含める。最後に残った文も送る
- 読み上げる前に、文字で書かれた遊びの指定（`count_together(from=10, to=1)` のような形）と絵文字を取り除く
- 読める文字が残らない文は送らない
- 返事の長さには上限を置く。LLMが同じ言葉を繰り返し続けたときに止めるため

## 起動時の確認

- Ollama、モデル、VOICEVOX が使えるか確かめる。足りなければ、何をすればよいかと「もう一度確かめる」ボタンを出し、入力欄を使えなくする
- 使えれば、頭と口を読み込み、相づちを合成してから、入力欄を使えるようにする
- アプリが開いている間は、20分ごとに頭を読み込み直し、モデルがGPUから外れないようにする
- VOICEVOX が CPU モードで動いているかは API から分からないので、案内の文に書くだけにする

## 会話の状態

```mermaid
stateDiagram-v2
  [*] --> 待機
  待機 --> 考え中: 発言を受け取った
  考え中 --> 話す: 最初の一文ができた
  考え中 --> 掛け合い: 遊びが指定された
  話す --> 待機: 話し終えた
  掛け合い --> 話す: 遊びが終わった
```

- 発言を受け取ったら、**LLMを待たずにすぐ**「うーんと……」と反応する（[ADR 0004](../adrs/0004-show-the-wait.md)）
- 相づちは数種類を順番に使う。相づちが鳴り終わってから、返事の声を続ける
- 相づちと数字の声は、起動時に合成して手元に置いておく
- 話している途中で新しい発言が来たら、いまの返事をやめて、新しい発言に答える
- 読み上げられる返事が1つも来なければ、決まった一言を話す。黙り込まないため
- LLMに送る履歴は、直近の10発言まで。ロボットの発言は、実際に話し始めた文だけを残す
- 口の開き具合は、再生中の音の大きさで決める

## 掛け合い（一緒に数える）

進行はプログラムが担当する（[ADR 0002](../adrs/0002-program-drives-call-and-response.md)）。

「何を言ったか」は判定しない。**声が出たか**だけを見る。

1. ロボット「せーの!」
2. ロボットが数を言う
3. 子供の声を待つ
   - 声が出て、終わった → 次の数へ
   - 一定時間、声がない → 責めずに次の数へ
4. 最後の数を言ったら「すごい!」

子供の声を待つ時間は、値を1か所にまとめ、すぐ変えられるようにする。

## マイクを使うときの注意

- ロボットの声をマイクが拾う。画面側の `getUserMedia` の `echoCancellation` で除く。足りなければ、ロボットが話している間は聞かない
- 幼児は言いよどみが長い。発話の終わりの判定は、大人向けの標準値より長めにする
