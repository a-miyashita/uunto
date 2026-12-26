//! 耳（音声認識）の窓口と、llama.cpp で動かす Qwen3-ASR での実装。

use crate::{
    config,
    sidecar::{Endpoint, Sidecar},
};
use async_trait::async_trait;
use base64::{Engine, prelude::BASE64_STANDARD};
use serde::Deserialize;
use serde_json::json;
use std::{
    path::{Path, PathBuf},
    time::Duration,
};

#[async_trait]
pub trait Ears: Send + Sync {
    /// 使えるようになるまで待つ。使えなければ、理由を返す
    async fn check(&self) -> Option<String>;
    /// 最初の聞き取りが遅れないように、先に一度動かしておく
    async fn warm_up(&self) -> Result<(), String>;
    /// WAV の言葉を書き起こす。言葉がなければ空を返す。
    /// yes_or_no は、「うん」「はい」のような答えを待っているとき
    async fn transcribe(&self, wav: Vec<u8>, yes_or_no: bool) -> Result<String, String>;
}

pub struct QwenEars {
    http: reqwest::Client,
    server: Sidecar,
}

/// 物音を日本語として書き起こさせると、必ずと言ってよいほどこのどれかになる
const NOISE_WORDS: [&str; 4] = ["はい", "うん", "ん", "え"];

/// language は、言語を決めずに聞かせたときの判定（"None" は、言葉がない）。
/// 幼児の日本語は、ほかの言語と判定されることが多いので、それだけでは捨てない。
/// 「うん」「はい」という答えを待っているときは、物音との取り違えより、答えを捨てるほうが困る
fn keep_words(language: &str, text: &str, yes_or_no: bool) -> String {
    let words = text.trim();
    let bare = words.trim_matches(|c: char| !c.is_alphanumeric());
    let noise =
        language == "None" || (!yes_or_no && language != "Japanese" && NOISE_WORDS.contains(&bare));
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
    pub fn new(llama: &Path, [model, mmproj]: [PathBuf; 2], logs: &Path) -> Self {
        let path = |path: &Path| path.to_string_lossy().into_owned();
        let mut args = vec!["-m".into(), path(&model), "--mmproj".into(), path(&mmproj)];
        args.extend(config::EARS_ARGS.iter().map(|&arg| arg.into()));
        Self {
            server: Sidecar::new(
                "声の聞き取り",
                llama.join("llama-server.exe"),
                vec![model, mmproj],
                args,
                logs.join("ears.log"),
            ),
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
    async fn language(&self, server: &Endpoint, wav: &[u8]) -> Result<String, reqwest::Error> {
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
            .post(format!("{}/v1/chat/completions", server.url))
            .bearer_auth(&server.key)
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

    async fn japanese(&self, server: &Endpoint, wav: Vec<u8>) -> Result<String, reqwest::Error> {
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
            .post(format!("{}/v1/audio/transcriptions", server.url))
            .bearer_auth(&server.key)
            .multipart(form);
        let reply: Reply = request.send().await?.error_for_status()?.json().await?;
        Ok(reply.text)
    }
}

#[async_trait]
impl Ears for QwenEars {
    async fn check(&self) -> Option<String> {
        self.server.start().await.err()
    }

    async fn warm_up(&self) -> Result<(), String> {
        self.transcribe(silence(), false).await.map(drop)
    }

    async fn transcribe(&self, wav: Vec<u8>, yes_or_no: bool) -> Result<String, String> {
        let server = self.server.endpoint().await?;
        let (language, text) = futures_util::try_join!(
            self.language(&server, &wav),
            self.japanese(&server, wav.clone())
        )
        .map_err(|e| format!("声を聞き取れませんでした: {}", e.without_url()))?;
        Ok(keep_words(&language, &text, yes_or_no))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn drops_noise_but_keeps_words_heard_as_another_language() {
        assert_eq!(keep_words("None", "はい。", false), "");
        assert_eq!(keep_words("Chinese", "うん。", false), "");
        assert_eq!(keep_words("Japanese", "。", false), "");
        assert_eq!(keep_words("Japanese", "はい。", false), "はい。");
        assert_eq!(
            keep_words("Chinese", "ワンワンいた。", false),
            "ワンワンいた。"
        );
        assert_eq!(keep_words("Chinese", "うん。", true), "うん。");
        assert_eq!(keep_words("None", "うん。", true), "");
    }
}
