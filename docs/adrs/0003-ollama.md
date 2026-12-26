# 0003. LLMの実行に Ollama を使う

- 状態: 承認済
- 日付: 2026-12-23

## 背景

開発マシンの GPU は Intel Arc Pro B50（GPUメモリ16GB）である。NVIDIA の GPU と比べて、LLMを動かす仕組みの対応がまちまちである。

## 決定

LLMは Ollama で動かし、HTTP API から呼ぶ。

## 理由

- **すでに動いている。** この GPU で、Gemma 4 を使った文字の会話が成立していた。2026-12-23 には、gemma4:12b が最初の一文を約0.9秒で返すことを測った（[0008](0008-gemma4-12b.md)）
- **必要な機能が API にそろっている。** ストリーミング、ツール呼び出し（遊びの指定）、思考の切り替えを使える。検証用スクリプトは、これらを使っている
- **モデルを替えて比べやすい。** 0008 の比較では、4つのモデルを同じスクリプトで比べられた
- **替える理由が見つかっていない。** Foundry Local も候補に挙がった。公式には、OpenVINO 経由で Intel GPU に対応している。しかし、小さな Gemma 4 E4B を自分で変換して載せた人が、バージョン0.13.0の Intel GPU で読み込みに失敗している。当時使っていた 26B A4B が動く確証も見つからなかった

## 検討した他の案

- **Foundry Local:** 上の理由で見送った
- **llama.cpp を直接使う、LM Studio、OpenVINO:** 比べていない。Ollama で困っていないため

## 影響

- アプリからは `Brain` の窓口を通して呼ぶ。Ollama 以外に替えるときは、窓口の実装を替える
- Ollama の性能や、Intel GPU への対応が足りなくなったら、上の未比較の案と比べ直す

## 参考

- [Gemma 4 E4B を Foundry Local で動かした記録](https://github.com/john-rocky/gemma-4-e4b-on-foundry-local)
- [llama.cpp: Intel Arc での SYCL と Vulkan の速度差](https://github.com/ggml-org/llama.cpp/issues/26010)

## 追記

- 2026-12-26: [0015](0015-llama-server-inside.md) で置き換えた
