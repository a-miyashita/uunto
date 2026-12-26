//! 口（音声合成）の窓口と、VOICEVOX での実装。

use crate::config;
use async_trait::async_trait;
use std::time::Duration;

#[async_trait]
pub trait Mouth: Send + Sync {
    /// 使えない理由があれば、どうすればよいかを返す
    async fn check(&self) -> Option<String>;
    async fn warm_up(&self) -> Result<(), String>;
    /// 一文を合成して、WAV を返す
    async fn synthesize(&self, text: &str) -> Result<Vec<u8>, String>;
}

pub struct VoicevoxMouth {
    http: reqwest::Client,
}

impl VoicevoxMouth {
    pub fn new() -> Self {
        Self {
            http: reqwest::Client::builder()
                // 会話を外に出さないため、HTTP_PROXY などの設定に従わない
                .no_proxy()
                .connect_timeout(Duration::from_secs(3))
                .timeout(Duration::from_secs(30))
                .build()
                .expect("HTTPクライアントを作れない"),
        }
    }

    fn post(&self, path: &str) -> reqwest::RequestBuilder {
        self.http
            .post(format!("{}{path}", config::VOICEVOX_URL))
            .query(&[("speaker", config::SPEAKER)])
    }
}

async fn send(request: reqwest::RequestBuilder) -> Result<Vec<u8>, String> {
    let error = |e| format!("VOICEVOX で声を作れませんでした: {e}");
    let res = request
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .map_err(error)?;
    Ok(res.bytes().await.map_err(error)?.to_vec())
}

#[async_trait]
impl Mouth for VoicevoxMouth {
    async fn check(&self) -> Option<String> {
        let request = self
            .http
            .get(format!("{}/version", config::VOICEVOX_URL))
            .timeout(Duration::from_secs(5));
        match request.send().await.and_then(|r| r.error_for_status()) {
            Ok(_) => None,
            // どちらのモードで動いているかは API から分からないので、案内だけする
            Err(_) => Some("VOICEVOX を起動してください（CPU モード）".into()),
        }
    }

    async fn warm_up(&self) -> Result<(), String> {
        send(self.post("/initialize_speaker")).await.map(drop)
    }

    async fn synthesize(&self, text: &str) -> Result<Vec<u8>, String> {
        let query = send(self.post("/audio_query").query(&[("text", text)])).await?;
        let request = self
            .post("/synthesis")
            .header("Content-Type", "application/json")
            .body(query);
        send(request).await
    }
}
