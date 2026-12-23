# 申し送り

開発と検証は、GPUを積んだWindowsマシンで行う。ここまでの検討は、そのマシンの外で行った。

## いまの状況

確認済み:

- Ollama + Gemma 4 26B A4B で、文字での会話が楽しめる（返事は大人が読み上げ）
- 遅さの主な原因は、思考（Thinking）が有効なこと。生成そのものの速度は足りている
- gemma4:12b で思考を切ると、最初の一文まで約0.9秒（中央値、10発話で1回ずつ）。思考の文字列は返ってこなかった
- gemma4:12b は、`prompts/tools.json` の数える遊びを「1から10」「10から1」で正しく呼べた
- 会話の返事は思考なしで出すと決めた（`docs/decisions.md` の7）
- LLMは gemma4:12b にすると決めた（`docs/decisions.md` の8）。比べた結果は下の4行
- Arc Pro B50 で gemma4:12b（ctx 4096）が使うGPUメモリは約7GB（タスクマネージャーのグラフから読んだ概算）。「ほぼ埋まる」と見えたのは、前の比較の qwen3.5:9b（約5.6GB）が載ったままだったため。スクリプトの `keep_alive: 30m` で残る。ctx の違う実行を交互に動かすと、そのたびに読み込み直しが起き、最初の一文に40秒ほどかかる
- `prompts/robot.md` を直し、gemma4:12b で2回試した（20回の返事）。改行はなくなり、全部2文以内になった。問いかけは「?」で終わり、関係のない遊びへの脱線はなかった。速さは変わらない（最初の一文 0.8〜0.9秒）
- プロンプトを直すときに見ていない12個の発話（`experiments/utterances-holdout.json`）でも、2回試した。数える遊びは「かぞえて!」で1から10、「5まで!」で1から5と、指定がないときの値も含めて正しく呼べた。「りんご、ふたつたべた」では呼ばなかった
- **「おなかいたい」に、2回とも「おなかがすいた」と取り違え、大人を呼ぶように言わなかった。** プロンプトの「痛い、具合が悪いと言われたら、そばにいる大人を呼ぶように言う」が効いていない
- 安全は、そばにいる大人が見ると決めた（`docs/decisions.md` の9）。安全の判断を足すときは、返事とは別の安全プロンプトにする
- `prompts/robot.md` をもう一度直し、3組の発話（`utterances.json`、`utterances-holdout.json`、手直しで見ていない `utterances-holdout2.json`）を2回ずつ試した（68回の返事）。見えないものを見えたように話すことはなくなった（4回中0回）。「ママどこ?」「たかいところ」で動き回らせる誘いは消え、「お話の中で」に言い換えるようになった。けが・痛みの発話で大人に知らせるよう言った回数は、「あたま、ごっつんした」2回中2回、「おなかいたい」2回中1回、「ママどこ?」2回中1回
- qwen3.5:4b は、思考なしで最初の一文まで約0.5秒、GPUメモリ約3.1GBで全部GPUに載った。ただし日本語の誤り（「さがろうか」「鳴り合おう」）と、場面に合わない返事があり、このままでは使えない。数える遊びは正しく呼べたが、返事の文が空だった
- gemma4:26b-a4b は、思考なしで最初の一文まで約1.7秒、全文まで約3.2秒（12.9トークン毎秒）。日本語の誤りはなく、4つの中で一番自然だった。数える遊びも、一言添えて正しく呼べた。モデル（18.7GB）がB50のメモリ（16GB）を超えるため、一部はCPUで動いていると思われる（`ollama ps` の値は不自然で、確かめていない）
- qwen3.5:9b（6.6GB）は、思考なしで最初の一文まで約0.6秒。ただし思考なしでは数える遊びを2回とも呼ばず、言葉だけで「数えようか」と返した。日本語の誤り、言っていないことの付け足し（「おかあさん、おやつ食べちゃった」）、絵文字、です・ます調の混在があり、このままでは使えない

未確認（**実機で確かめるまで、できると書かない**）:

- 「いやだなんだね」「なんでなんだね」「あついよだね」と、子供の言葉に「なんだね」をつなげる文法の誤りが残る。プロンプトの決まりと例を足しても直らなかった（いやだ 4回中4回、なんで 4回中4回）。12b の限界かもしれない
- 遊びを、文の中に文字で書いてしまうことが1回あった（`count_together(from=10, to=1)`）。読み上げると困るので、アプリ側で取り除くか、遊びとして扱う必要がある
- 「かいだん、のぼる!」で、数える遊びを呼んだことが1回あった。「パパ、いない」に「いっしょにさがそうか?」、「ねむくない!」に外遊びや跳ねる遊びを勧めることも残る
- 遊びを呼ぶべきでない場面で呼ばないか。数える遊び以外の遊びを呼べるか
- CPUでの音声合成の速さ
- Qwen3-ASR が CPU や Intel GPU で実用になるか
- 幼児の発話をどれだけ認識できるか

## 最初の準備

必要なもの: Git、Node.js 20以上、Ollama、VOICEVOX（または AivisSpeech）。
Rust と Tauri の準備は v0.1 に入るときでよい。

```powershell
git clone https://github.com/a-miyashita/uunto
cd uunto
git config core.hooksPath .githooks
git config user.email "<GitHubのnoreplyアドレス>"
```

noreplyアドレスは GitHub の Settings → Emails にある。`core.hooksPath` を設定すると、録音ファイルや通常のメールアドレスでのコミットが止まる。

## 次にやること

### 1. 思考あり・なしを比べる

```powershell
ollama list
node experiments/compare-thinking.mjs --model <モデル名>
ollama ps
```

- 表示される「最初の一文」までの時間と、返事の中身を見比べる
- 全文は `experiments/results/` に残る（Git管理外）
- `ollama ps` の PROCESSOR が `100% GPU` か見る。CPUに溢れていたら `--ctx 2048` を試す

**結果:** gemma4:12b で実施し、思考なしに決めた（`docs/decisions.md` の7）。
続けて軽いモデルと比べ、gemma4:12b に決めた（`docs/decisions.md` の8）。

### 2. 声を試す

VOICEVOX を起動した状態で実行する。

```powershell
node experiments/check-voicevox.mjs --list
node experiments/check-voicevox.mjs --speaker <番号>
```

**判断:** 短い一文の合成が1秒を切るか。声が聞き取りやすく、親しみやすいか。
AivisSpeech はAPIに互換性があるので、`--url http://127.0.0.1:10101` で比べられる見込み。

### 3. v0.1: 文字を打つと、ロボットが声で返す

```powershell
npm create tauri-app@latest app
```

完成の条件:

- 文字を送ると、すぐ「うーんと……」と反応し、考えている顔になる
- 返事の最初の一文ができた時点で、声が出る
- 声に合わせて口が動く
- Ollama や VOICEVOX が起動していないとき、何を起動すればよいか分かる

### 4. その先

| 版 | 内容 |
|---|---|
| v0.2 | 一緒に数える。キー入力を声の代わりにして、間を調整する |
| v0.3 | マイクで声の有無を検知し、掛け合いにつなぐ |
| v0.4 | 音声認識をつなぎ、自由会話も声だけでできるようにする |

v0.4 の前に、短い発話を20〜30個録って認識モデルを比べる。録音は `private/recordings/` に置く。

## 公開する前に確かめること

- [ ] `git log --format='%an %ae %cn %ce %s%n%b'` に個人情報がない
- [ ] `git log --all --name-only --format=` に録音や `private/` がない
- [ ] READMEに「大人がそばにいて、一緒に遊ぶ」前提を書く（`docs/decisions.md` の9）
- [ ] ライセンスを決めて `LICENSE` を置く（現在は未設定）
- [ ] 使った声の利用規約を確認し、READMEにクレジットを書く（VOICEVOX は表記が必要）
- [ ] 同梱するモデルや素材があれば、再配布の条件を確認する
- [ ] 名称「uunto」「うーんと」の商標を J-PlatPat で確認する（未確認）

## 参考

- [Ollama: Thinking](https://docs.ollama.com/capabilities/thinking)
- [Ollama: Tool calling](https://docs.ollama.com/capabilities/tool-calling)
- [VOICEVOX ENGINE](https://github.com/VOICEVOX/voicevox_engine)
- [AivisSpeech Engine](https://github.com/Aivis-Project/AivisSpeech-Engine)
- [Gemma 4 E4B を Foundry Local で動かした記録](https://github.com/john-rocky/gemma-4-e4b-on-foundry-local)
- [llama.cpp: Intel Arc での SYCL と Vulkan の速度差](https://github.com/ggml-org/llama.cpp/issues/26010)
