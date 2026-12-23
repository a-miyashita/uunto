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

文字入力は仮の手段ではなく、最後まで残す。音声認識が聞き間違えたときに、大人が助け舟を出すため。

## 部品

| 役割 | 第一候補 | 動かす場所 | 状態 |
|---|---|---|---|
| 頭 | Gemma 4 26B A4B（Ollama） | GPU | 文字での会話は確認済み |
| 口 | VOICEVOX または AivisSpeech | CPU | 未確認 |
| 耳（声の検知） | Silero VAD | CPU | 未確認 |
| 耳（認識） | Qwen3-ASR 0.6B、whisper.cpp | CPU | 未確認 |
| 顔・進行・掛け合い | Tauri 2 の画面側 | — | 未着手 |

LLMがVRAM 16GBのほとんどを使う見込みのため、音声系はCPUに置く。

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

- 発言を受け取ったら、**LLMを待たずにすぐ**「うーんと……」と反応する
- 相づちと数字の声は、起動時に合成して手元に置いておく

## 掛け合い（一緒に数える）

「何を言ったか」は判定しない。**声が出たか**だけを見る。

1. ロボット「せーの!」
2. ロボットが数を言う
3. 子供の声を待つ
   - 声が出て、終わった → 次の数へ
   - 一定時間、声がない → 責めずに次の数へ
4. 最後の数を言ったら「すごい!」

待つ時間は約2秒から始めて、実際に遊びながら調整する。値は1か所にまとめ、すぐ変えられるようにする。
マイクをつなぐ前の段階では、キーを押すことを「声が出た」の代わりにする。

## マイクを使うときの注意

- ロボットの声をマイクが拾う。画面側の `getUserMedia` の `echoCancellation` を試し、不足なら話している間は聞かない
- 幼児は言いよどみが長い。発話の終わりの判定は、大人向けの標準値より長めにする
