//! 替えることのある値は、ここにまとめる。

/// LLMのモデル。取得する版は app/src-tauri/models.json で決める
pub const BRAIN_MODEL: &str = "gemma-4-12b-it-qat-q4_0.gguf";
/// 返事を速く作るための、補助のモデル（MTP）
pub const BRAIN_DRAFT: &str = "mtp-gemma-4-12B-it-Q8_0.gguf";
/// 検証用の experiments/llm.mjs と合わせる
pub const BRAIN_ARGS: &[&str] = &[
    "--spec-type",
    "draft-mtp",
    "-c",
    "4096",
    "-np",
    "1",
    // 小さくすると、使うGPUメモリが減る
    "-b",
    "512",
    "-ub",
    "512",
    "--cache-ram",
    "0",
];
/// Ollama が gemma4 に使っていた値。書かないと、llama.cpp が決めた別の値になる
pub const TEMPERATURE: f64 = 1.0;
pub const TOP_K: u32 = 64;
pub const TOP_P: f64 = 0.95;
pub const MIN_P: f64 = 0.0;
/// 返事の長さの上限。同じ言葉を繰り返し続けたときに止める。ふだんの返事は1〜2文で、届かない
pub const MAX_TOKENS: u32 = 120;

/// 声のモデル。取得する版は app/src-tauri/models.json で決める
pub const VOICE_MODEL: &str = "6.vvm";
/// No.7（ノーマル）
pub const SPEAKER: u32 = 29;
/// 画面に出す規約。題名と、npm run setup が置くファイル
pub const NOTICES: &[(&str, &str)] = &[
    ("VOICEVOX 音声モデルの利用規約", "voice-models.txt"),
    ("VOICEVOX ONNX Runtime の利用規約", "onnxruntime.txt"),
    ("VOICEVOX CORE のライセンス", "core.txt"),
    ("Open JTalk の辞書のライセンス", "dictionary.txt"),
];

/// 音声認識のモデル。取得する版は app/src-tauri/models.json で決める
pub const EARS_MODEL: &str = "Qwen3-ASR-1.7B-Q8_0.gguf";
pub const EARS_MMPROJ: &str = "mmproj-Qwen3-ASR-1.7B-Q8_0.gguf";
/// 聞くのは1つずつで、長くても10秒。使うGPUメモリを減らす
pub const EARS_ARGS: &[&str] = &[
    "-np",
    "1",
    "-c",
    "1024",
    "--no-cache-prompt",
    "--cache-ram",
    "0",
];
/// 書き起こす長さの上限。同じ音を繰り返し続けたときに止める。10秒の発話なら届かない見込み
pub const EARS_MAX_TOKENS: u32 = 128;

pub const SYSTEM_PROMPT: &str = include_str!("../../../prompts/robot.md");
/// 聞き返した次の返事にだけ足す指示
pub const AFTER_ASK_BACK: &str = include_str!("../../../prompts/after-ask-back.md");
pub const TOOLS: &str = include_str!("../../../prompts/tools.json");
