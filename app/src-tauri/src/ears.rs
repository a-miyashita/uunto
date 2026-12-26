//! 耳（音声認識）の窓口と、llama.cpp で動かす Qwen3-ASR での実装。

use crate::config;
use async_trait::async_trait;
use base64::{Engine, prelude::BASE64_STANDARD};
use reqwest::StatusCode;
use serde::Deserialize;
use serde_json::json;
use std::time::{Duration, Instant};

/// サーバーがモデルを読み込み終わるのを、どれだけ待つか
const LOADING_LIMIT: Duration = Duration::from_secs(60);

#[async_trait]
pub trait Ears: Send + Sync {
    /// 使えない理由があれば、どうすればよいかを返す
    async fn check(&self) -> Option<String>;
    /// 最初の聞き取りが遅れないように、先に一度動かしておく
    async fn warm_up(&self) -> Result<(), String>;
    /// WAV の言葉を書き起こす。言葉がなければ空を返す
    async fn transcribe(&self, wav: Vec<u8>) -> Result<String, String>;
}

pub struct QwenEars {
    http: reqwest::Client,
}

/// 物音を日本語として書き起こさせると、必ずと言ってよいほどこのどれかになる
const NOISE_WORDS: [&str; 4] = ["はい", "うん", "ん", "え"];

/// language は、言語を決めずに聞かせたときの判定（"None" は、言葉がない）。
/// 幼児の日本語は、ほかの言語と判定されることが多いので、それだけでは捨てない
fn keep_words(language: &str, text: &str) -> String {
    let words = text.trim();
    let bare = words.trim_matches(|c: char| !c.is_alphanumeric());
    let noise = language == "None" || (language != "Japanese" && NOISE_WORDS.contains(&bare));
    if noise || bare.is_empty() {
        String::new()
    } else {
        words.into()
    }
}

/// 1秒の無音の WAV（16kHz、16ビット、1チャンネル）
fn silence() -> Vec<u8> {
    const RATE: u32 = 16000;
    const BYTES: u32 = RATE * 2;
    let mut wav = Vec::new();
    wav.extend(b"RIFF");
    wav.extend((36 + BYTES).to_le_bytes());
    wav.extend(b"WAVEfmt ");
    wav.extend(16u32.to_le_bytes());
    wav.extend(1u16.to_le_bytes());
    wav.extend(1u16.to_le_bytes());
    wav.extend(RATE.to_le_bytes());
    wav.extend(BYTES.to_le_bytes());
    wav.extend(2u16.to_le_bytes());
    wav.extend(16u16.to_le_bytes());
    wav.extend(b"data");
    wav.extend(BYTES.to_le_bytes());
    wav.resize(44 + BYTES as usize, 0);
    wav
}

impl QwenEars {
    pub fn new() -> Self {
        Self {
            http: reqwest::Client::builder()
                // 声を外に出さないため、HTTP_PROXY などの設定に従わない
                .no_proxy()
                .connect_timeout(Duration::from_secs(3))
                .timeout(Duration::from_secs(20))
                .build()
                .expect("HTTPクライアントを作れない"),
        }
    }

    /// 言語を決めずに聞かせて、何語と判定するかを見る
    async fn language(&self, wav: &[u8]) -> Result<String, reqwest::Error> {
        #[derive(Deserialize)]
        struct Reply {
            choices: Vec<Choice>,
        }
        #[derive(Deserialize)]
        struct Choice {
            message: Heard,
        }
        #[derive(Deserialize)]
        struct Heard {
            /// 「language Japanese」の形で入る
            #[serde(default)]
            reasoning_content: Option<String>,
        }
        let audio = json!({ "data": BASE64_STANDARD.encode(wav), "format": "wav" });
        let reply: Reply = self
            .http
            .post(format!("{}/v1/chat/completions", config::EARS_URL))
            .json(&json!({
                "temperature": 0,
                // 知りたいのは、最初に出る言語だけ
                "max_tokens": 8,
                "messages": [{ "role": "user", "content": [{ "type": "input_audio", "input_audio": audio }] }],
            }))
            .send()
            .await?
            .error_for_status()?
            .json()
            .await?;
        let heard = reply.choices.into_iter().next();
        let language = heard.and_then(|c| c.message.reasoning_content);
        let language = language.unwrap_or_default();
        Ok(language.trim().trim_start_matches("language ").into())
    }

    async fn japanese(&self, wav: Vec<u8>) -> Result<String, reqwest::Error> {
        #[derive(Deserialize)]
        struct Reply {
            text: String,
        }
        let file = reqwest::multipart::Part::bytes(wav).file_name("voice.wav");
        let form = reqwest::multipart::Form::new()
            .part("file", file)
            .text("language", "ja")
            .text("temperature", "0")
            .text("max_tokens", config::EARS_MAX_TOKENS.to_string());
        let request = self
            .http
            .post(format!("{}/v1/audio/transcriptions", config::EARS_URL))
            .multipart(form);
        let reply: Reply = request.send().await?.error_for_status()?.json().await?;
        Ok(reply.text)
    }
}

#[async_trait]
impl Ears for QwenEars {
    async fn check(&self) -> Option<String> {
        let started = Instant::now();
        loop {
            let request = self
                .http
                .get(format!("{}/health", config::EARS_URL))
                .timeout(Duration::from_secs(5));
            match request.send().await.map(|r| r.status()) {
                Ok(status) if status.is_success() => return None,
                // モデルを読み込んでいる間は 503 を返す
                Ok(StatusCode::SERVICE_UNAVAILABLE) if started.elapsed() < LOADING_LIMIT => {
                    tokio::time::sleep(Duration::from_millis(500)).await;
                }
                Ok(status) => {
                    return Some(format!(
                        "声の聞き取りの準備ができません（{status}）。「npm run ears」の画面を確かめてください"
                    ));
                }
                Err(_) => {
                    return Some(
                        "声の聞き取りを使うには、「npm run ears」を実行してください".into(),
                    );
                }
            }
        }
    }

    async fn warm_up(&self) -> Result<(), String> {
        self.transcribe(silence()).await.map(drop)
    }

    async fn transcribe(&self, wav: Vec<u8>) -> Result<String, String> {
        let (language, text) =
            futures_util::try_join!(self.language(&wav), self.japanese(wav.clone()))
                .map_err(|e| format!("声を聞き取れませんでした: {e}"))?;
        Ok(keep_words(&language, &text))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn drops_noise_but_keeps_words_heard_as_another_language() {
        assert_eq!(keep_words("None", "はい。"), "");
        assert_eq!(keep_words("Chinese", "うん。"), "");
        assert_eq!(keep_words("Japanese", "。"), "");
        assert_eq!(keep_words("Japanese", "はい。"), "はい。");
        assert_eq!(keep_words("Chinese", "ワンワンいた。"), "ワンワンいた。");
    }
}
