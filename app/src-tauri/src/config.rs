//! 替えることのある値は、ここにまとめる。モデルと声の一覧は models.json にある。

/// 検証用の experiments/llm.mjs と合わせる
pub const BRAIN_ARGS: &[&str] = &[
    "--spec-type",
    "draft-mtp",
    "-c",
    "5120",
    // 返事と、危ない言葉の見分けを、同時に動かす。場所を分けるので、どちらの指示文も読み直さずに済む
    "-np",
    "2",
    "--kv-unified",
    // 小さくすると、使うGPUメモリが減る
    "-b",
    "512",
    "-ub",
    "512",
    "--cache-ram",
    "0",
];
/// 1.0 では「数えられちゃった」が「せつらえちゃった」になるような、言葉の崩れが出る。0.6 では同じ言い回しが増える
pub const TEMPERATURE: f64 = 0.7;
/// ここから3つは、Ollama が gemma4 に使っていた値。書かないと、llama.cpp が決めた別の値になる
pub const TOP_K: u32 = 64;
pub const TOP_P: f64 = 0.95;
pub const MIN_P: f64 = 0.0;
/// 返事の長さの上限。同じ言葉を繰り返し続けたときに止める。ふだんの返事は1〜2文で、届かない
pub const MAX_TOKENS: u32 = 120;

/// 画面に出す規約。題名と、npm run setup が置くファイル
pub const VOICE_NOTICES: &[(&str, &str)] = &[
    ("VOICEVOX 音声モデルの利用規約", "voice-models.txt"),
    ("VOICEVOX ONNX Runtime の利用規約", "onnxruntime.txt"),
];
pub const SOFTWARE_NOTICES: &[(&str, &str)] = &[
    ("アプリに組み込んだ部品", "app.txt"),
    ("llama.cpp", "llama.txt"),
    ("LLVM OpenMP", "openmp.txt"),
    ("VOICEVOX CORE", "core.txt"),
    ("Open JTalk", "open-jtalk.txt"),
    ("Open JTalk の辞書", "dictionary.txt"),
    (
        "ONNX Runtime が使っている部品",
        "onnxruntime-third-party.txt",
    ),
];

/// これより専用のGPUメモリが少ないPCでは、案内を出す。頭と耳で約13.5GB使い、16GBのGPUで確かめた
pub const GPU_MEMORY: usize = 14 << 30;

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

/// どのアバターにも共通の指示。{persona} と {me} に、アバターごとの性格と自分の呼び方が入る
pub const COMMON_PROMPT: &str = include_str!("../../../prompts/common.md");
/// 聞き返した次の返事にだけ足す指示
pub const AFTER_ASK_BACK: &str = include_str!("../../../prompts/after-ask-back.md");
/// 子供の言葉が、危ないことか、大人の助けが要ることかを見分ける指示。それぞれのときにだけ、返事に足す指示
pub const NOTICE: &str = include_str!("../../../prompts/notice.md");
pub const DANGER: &str = include_str!("../../../prompts/danger.md");
pub const CARE: &str = include_str!("../../../prompts/care.md");
/// 見分けるときに読む、最後の発言の数。お話の中のことかどうかは、前のやりとりで決まる
pub const NOTICE_HISTORY: usize = 3;
/// 相手のことが決まっているときに、アバターの指示の後ろに足す
pub const PARTNER: &str = include_str!("../../../prompts/partner.md");
/// 名前を聞いた答えから、名前を読み取る指示
pub const READ_NAME: &str = include_str!("../../../prompts/read-name.md");
/// 読み取った名前の長さの上限。これより長ければ、名前ではなく話とみなす
pub const MAX_NAME: usize = 12;
/// 数える遊びの前と後にだけ足す指示
pub const BEFORE_COUNT: &str = include_str!("../../../prompts/before-count.md");
pub const AFTER_COUNT: &str = include_str!("../../../prompts/after-count.md");
pub const TOOLS: &str = include_str!("../../../prompts/tools.json");
