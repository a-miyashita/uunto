# 申し送り

開発と検証は、GPUを積んだWindowsマシンで行う。ここまでの検討は、そのマシンの外で行った。

## いまの状況

確認済み:

- Ollama + Gemma 4 26B A4B で、文字での会話が楽しめる（返事は大人が読み上げ）
- 遅さの主な原因は、思考（Thinking）が有効なこと。生成そのものの速度は足りている

未確認（**実機で確かめるまで、できると書かない**）:

- 思考を切ったときの速さと、返事の面白さが落ちないか
- 思考が完全に切れるか。Gemma 4 では短い思考が残るという報告がある
- `prompts/tools.json` の遊びを、モデルが適切な場面で呼べるか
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

**判断:** 思考なしで面白さが保てるなら、常に思考なし。落ちるなら、普段は思考なし、お話作りなどだけ思考ありにする。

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
