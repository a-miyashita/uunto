//! 替えることのある値は、ここにまとめる。

pub const OLLAMA_URL: &str = "http://127.0.0.1:11434";
pub const MODEL: &str = "gemma4:12b";
pub const NUM_CTX: u32 = 4096;
/// 返事の長さの上限。同じ言葉を繰り返し続けたときに止める。ふだんの返事は1〜2文で、届かない
pub const MAX_TOKENS: u32 = 120;
/// モデルをGPUに残しておく時間。外れると、次の返事が読み込みで数十秒待つ。
/// アプリが開いている間は、画面側（main.ts の KEEP_WARM_MS）がこれより短い間隔で延ばす
pub const KEEP_ALIVE: &str = "30m";

pub const VOICEVOX_URL: &str = "http://127.0.0.1:50021";
/// No.7（ノーマル）
pub const SPEAKER: u32 = 29;

/// 音声認識のモデル。取得する版は app/scripts/setup.json で決める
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
