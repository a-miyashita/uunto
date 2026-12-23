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

差し替えられるように、アプリからは次の形だけを使う。

```ts
interface Brain {
  // 文が1つできるたびに返す。全文を待たずに話し始めるため
  reply(history: Message[], signal: AbortSignal): AsyncIterable<BrainEvent>;
}
type BrainEvent =
  | { type: "sentence"; text: string }
  | { type: "play"; name: string; args: unknown };

interface Mouth {
  synthesize(text: string, signal: AbortSignal): Promise<ArrayBuffer>;
}

interface Ear {
  onVoiceStart(cb: () => void): void; // 掛け合いで使う。内容は問わない
  onVoiceEnd(cb: () => void): void;
  onUtterance(cb: (text: string) => void): void; // 自由会話で使う
}
```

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
- 相づちと数字の声は、起動時に合成して手元に置いておく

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
