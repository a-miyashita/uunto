//! 口（音声合成）の窓口と、VOICEVOX CORE での実装。

use async_trait::async_trait;
use std::{
    path::{Path, PathBuf},
    sync::Arc,
};
use tokio::sync::OnceCell;
use voicevox_core::{
    StyleId,
    blocking::{Onnxruntime, OpenJtalk, Synthesizer, VoiceModelFile},
};

#[async_trait]
pub trait Mouth: Send + Sync {
    /// 使えない理由があれば、どうすればよいかを返す
    async fn check(&self) -> Option<String>;
    async fn warm_up(&self) -> Result<(), String>;
    /// 一文を合成して、WAV を返す
    async fn synthesize(&self, text: &str) -> Result<Vec<u8>, String>;
}

type Core = Synthesizer<OpenJtalk>;

/// アプリの中で合成する。計算に時間がかかるので、専用のスレッドで動かす
pub struct CoreMouth {
    files: Files,
    /// 話者番号。どの声の、どの話し方かを決める
    speaker: u32,
    /// 読み込みは、初めて使うときの一度だけ。失敗は残さず、次に使うときにやり直す
    core: OnceCell<Arc<Core>>,
}

#[derive(Clone)]
struct Files {
    onnxruntime: PathBuf,
    dictionary: PathBuf,
    voice: PathBuf,
}

impl Files {
    fn load(&self) -> Result<Core, String> {
        for file in [&self.onnxruntime, &self.dictionary, &self.voice] {
            if !file.exists() {
                let file = file.file_name().unwrap_or_default().to_string_lossy();
                return Err(format!("声づくりに使う {file} がありません"));
            }
        }
        let load = || -> Result<Core, Box<dyn std::error::Error>> {
            let onnxruntime = Onnxruntime::load_once()
                .filename(&self.onnxruntime)
                .perform()?;
            let dictionary = self.dictionary.to_str().ok_or("読めない文字がある場所")?;
            let core = Synthesizer::builder(onnxruntime)
                .text_analyzer(OpenJtalk::new(dictionary)?)
                .build()?;
            core.load_voice_model(&VoiceModelFile::open(&self.voice)?)
                .perform()?;
            Ok(core)
        };
        load().map_err(|e| format!("声づくりを始められませんでした: {e}"))
    }
}

impl CoreMouth {
    pub fn new(voicevox: &Path, voice: PathBuf, speaker: u32) -> Self {
        Self {
            files: Files {
                onnxruntime: voicevox.join(Onnxruntime::LIB_RECOMMENDED_UNVERSIONED_FILENAME),
                dictionary: voicevox.join("dict"),
                voice,
            },
            speaker,
            core: OnceCell::new(),
        }
    }

    async fn core(&self) -> Result<Arc<Core>, String> {
        let load = || {
            let files = self.files.clone();
            run(move || files.load().map(Arc::new))
        };
        self.core.get_or_try_init(load).await.cloned()
    }
}

async fn run<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let done = tokio::task::spawn_blocking(work).await;
    done.map_err(|e| format!("声づくりが止まってしまいました: {e}"))?
}

#[async_trait]
impl Mouth for CoreMouth {
    async fn check(&self) -> Option<String> {
        self.core().await.err()
    }

    async fn warm_up(&self) -> Result<(), String> {
        // すぐ後に相づちを作るので、ここでは読み込みだけでよい
        self.core().await.map(drop)
    }

    async fn synthesize(&self, text: &str) -> Result<Vec<u8>, String> {
        let core = self.core().await?;
        let (text, style) = (text.to_owned(), StyleId::new(self.speaker));
        run(move || {
            core.tts(&text, style)
                .perform()
                .map_err(|e| format!("声を作れませんでした: {e}"))
        })
        .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn names_the_missing_file() {
        let mouth = CoreMouth::new(Path::new("no-such-dir"), "no-such-file".into(), 0);
        let problem = mouth.check().await.unwrap();
        assert!(
            problem.contains(Onnxruntime::LIB_RECOMMENDED_UNVERSIONED_FILENAME),
            "{problem}"
        );
    }
}
