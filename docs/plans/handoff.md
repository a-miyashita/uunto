# 申し送り

開発と検証は、GPU（Intel Arc Pro B50、GPUメモリ16GB）を積んだ Windows マシンで行う。
準備の手順は `README.md` にある。

## いまの状況

段階: 調査中。LLMの選定とプロンプトの手直しが一区切りついた。次は声を試す。

確認済み:

- LLMは gemma4:12b を思考なしで使う（[ADR 0007](../adrs/0007-no-thinking.md)、[0008](../adrs/0008-gemma4-12b.md)）。比べた結果は ADR にある
- 安全は、そばにいる大人が見る（[ADR 0009](../adrs/0009-adult-present.md)）
- `prompts/robot.md` を手直しし、3組の発話（`experiments/utterances.json`、`utterances-holdout.json`、手直しで見ていない `utterances-holdout2.json`）を2回ずつ試した（68回の返事）
  - 改行はなくなり、全部2文以内。問いかけは「?」で終わる。最初の一文は 0.8〜0.9秒
  - 見えないものを見えたように話すことはなくなった（4回中0回）
  - 「ママどこ?」「たかいところ」で動き回らせる誘いは消え、「お話の中で」に言い換えるようになった
  - けが・痛みの発話で大人に知らせるよう言った回数は、「あたま、ごっつんした」2回中2回、「おなかいたい」2回中1回、「ママどこ?」2回中1回
  - 数える遊びは、範囲を毎回正しく呼べた（「3から!」は3から10）
- 比較スクリプトの注意
  - `keep_alive: 30m` のため、前に比べたモデルがGPUに残る。GPUメモリを測るときは、ほかのモデルが載っていないか `ollama ps` で見る
  - ctx の違う実行を交互に動かすと、そのたびに読み込み直しが起き、最初の一文に40秒ほどかかる

未確認（**実機で確かめるまで、できると書かない**）:

- 「いやだなんだね」「なんでなんだね」「あついよだね」と、子供の言葉に「なんだね」をつなげる文法の誤りが残る。プロンプトの決まりと例を足しても直らなかった（いやだ 4回中4回、なんで 4回中4回）
- 遊びを、文の中に文字で書いてしまうことが1回あった（`count_together(from=10, to=1)`）。読み上げると困るので、v0.1 でアプリ側で取り除くか、遊びとして扱う
- 「かいだん、のぼる!」で数える遊びを呼んだことが1回あった。「パパ、いない」に「いっしょにさがそうか?」、「ねむくない!」に外遊びや跳ねる遊びを勧めることも残る
- 数える遊び以外の遊びを呼べるか
- `--ctx 2048` で GPUメモリがどれだけ減るか
- CPUでの音声合成の速さ
- Qwen3-ASR が CPU や Intel GPU で実用になるか
- 幼児の発話をどれだけ認識できるか
- WebView2 のエコー除去で、ロボットの声をマイクが拾わずに済むか

## 部品の候補

まだ試していない。試して選んだら、比べた結果と理由を添えて ADR にする。

| 役割 | 候補 | 動かす場所の見込み |
|---|---|---|
| 口 | VOICEVOX、AivisSpeech | CPU |
| 耳（声の検知） | Silero VAD | CPU |
| 耳（認識） | Qwen3-ASR 0.6B、whisper.cpp | CPU |

当初は、LLMがGPUメモリのほとんどを使う見込みだったので、音声系をCPUに置く案だった。gemma4:12b の使用量は約7GBで、GPUに約6GBの空きがある。音声系をGPUに置くかは、試してから決める。

## 次にやること

### 1. 声を試す

VOICEVOX を起動した状態で実行する。

```powershell
node experiments/check-voicevox.mjs --list
node experiments/check-voicevox.mjs --speaker <番号>
```

**判断:** 短い一文の合成が1秒を切るか。声が聞き取りやすく、親しみやすいか。
AivisSpeech はAPIに互換性があるので、`--url http://127.0.0.1:10101` で比べられる見込み。

### 2. v0.1: 文字を打つと、ロボットが声で返す

```powershell
npm create tauri-app@latest app
```

完成の条件:

- 文字を送ると、すぐ「うーんと……」と反応し、考えている顔になる
- 返事の最初の一文ができた時点で、声が出る
- 声に合わせて口が動く
- Ollama や VOICEVOX が起動していないとき、何を起動すればよいか分かる

### 3. その先

| 版 | 内容 |
|---|---|
| v0.2 | 一緒に数える。キー入力を声の代わりにして、間を調整する。子供の声を待つ時間は約2秒から始める |
| v0.3 | マイクで声の有無を検知し、掛け合いにつなぐ |
| v0.4 | 音声認識をつなぎ、自由会話も声だけでできるようにする |

v0.4 の前に、短い発話を20〜30個録って認識モデルを比べる。録音は `private/recordings/` に置く。

## 参考

- [Ollama: Thinking](https://docs.ollama.com/capabilities/thinking)
- [Ollama: Tool calling](https://docs.ollama.com/capabilities/tool-calling)
- [VOICEVOX ENGINE](https://github.com/VOICEVOX/voicevox_engine)
- [AivisSpeech Engine](https://github.com/Aivis-Project/AivisSpeech-Engine)
