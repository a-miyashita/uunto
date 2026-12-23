//! 替えることのある値は、ここにまとめる。

pub const OLLAMA_URL: &str = "http://127.0.0.1:11434";
pub const MODEL: &str = "gemma4:12b";
pub const NUM_CTX: u32 = 4096;
/// モデルをGPUに残しておく時間。外れると、次の返事が読み込みで数十秒待つ
pub const KEEP_ALIVE: &str = "30m";

pub const VOICEVOX_URL: &str = "http://127.0.0.1:50021";
/// No.7（ノーマル）
pub const SPEAKER: u32 = 29;

pub const SYSTEM_PROMPT: &str = include_str!("../../../prompts/robot.md");
pub const TOOLS: &str = include_str!("../../../prompts/tools.json");
