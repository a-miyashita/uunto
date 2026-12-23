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

pub const SYSTEM_PROMPT: &str = include_str!("../../../prompts/robot.md");
pub const TOOLS: &str = include_str!("../../../prompts/tools.json");
