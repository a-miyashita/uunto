//! 頭（LLM）の窓口と、Ollama での実装。

use crate::{config, speech::SentenceSplitter};
use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::time::Duration;

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    User,
    Assistant,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Message {
    pub role: Role,
    pub content: String,
    /// この発言で始めた遊び
    #[serde(default)]
    pub play: Option<Play>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Play {
    pub name: String,
    pub args: Value,
}

#[derive(Clone, Debug, PartialEq)]
pub enum BrainEvent {
    Sentence(String),
    Play { name: String, args: Value },
}

#[async_trait]
pub trait Brain: Send + Sync {
    /// 使えない理由があれば、どうすればよいかを返す
    async fn check(&self) -> Option<String>;
    /// 最初の返事が遅れないように、先に読み込んでおく
    async fn warm_up(&self) -> Result<(), String>;
    /// 文が1つできるたびに on_event を呼ぶ。Future を捨てると、返事を作るのも止まる
    async fn reply(
        &self,
        history: &[Message],
        on_event: &(dyn Fn(BrainEvent) + Send + Sync),
    ) -> Result<(), String>;
}

pub struct OllamaBrain {
    http: reqwest::Client,
    tools: Value,
}

#[derive(Deserialize)]
struct Chunk {
    error: Option<String>,
    message: Option<ChunkMessage>,
}

#[derive(Deserialize)]
struct ChunkMessage {
    #[serde(default)]
    content: String,
    #[serde(default)]
    tool_calls: Vec<ToolCall>,
}

#[derive(Deserialize)]
struct ToolCall {
    function: ToolFunction,
}

#[derive(Deserialize)]
struct ToolFunction {
    name: String,
    #[serde(default)]
    arguments: Value,
}

/// Ollama が1行ずつ送ってくる JSON を、出来事に直す
#[derive(Default)]
struct ReplyParser {
    buf: Vec<u8>,
    sentences: SentenceSplitter,
}

impl ReplyParser {
    fn push(&mut self, bytes: &[u8]) -> Result<Vec<BrainEvent>, String> {
        self.buf.extend_from_slice(bytes);
        let mut events = Vec::new();
        while let Some(end) = self.buf.iter().position(|&b| b == b'\n') {
            let line: Vec<u8> = self.buf.drain(..=end).collect();
            self.line(&line, &mut events)?;
        }
        Ok(events)
    }

    fn finish(mut self) -> Result<Vec<BrainEvent>, String> {
        let mut events = Vec::new();
        let line = std::mem::take(&mut self.buf);
        self.line(&line, &mut events)?;
        events.extend(self.sentences.finish());
        Ok(events)
    }

    fn line(&mut self, line: &[u8], events: &mut Vec<BrainEvent>) -> Result<(), String> {
        if line.trim_ascii().is_empty() {
            return Ok(());
        }
        let chunk: Chunk = serde_json::from_slice(line)
            .map_err(|e| format!("Ollama の返事を読めませんでした: {e}"))?;
        if let Some(error) = chunk.error {
            return Err(format!("Ollama: {error}"));
        }
        if let Some(message) = chunk.message {
            events.extend(self.sentences.push(&message.content));
            events.extend(message.tool_calls.into_iter().map(|c| BrainEvent::Play {
                name: c.function.name,
                args: c.function.arguments,
            }));
        }
        Ok(())
    }
}

/// Ollama に送る形に直す。遊びを始めた発言には、遊びの指定と、終わったことも付ける。
/// 言葉だけを残すと、LLMがまねて、「数えよう」と言うだけで遊びを呼ばなくなる
fn to_ollama(message: &Message) -> Vec<Value> {
    let mut said = json!({ "role": message.role, "content": message.content });
    let Some(play) = &message.play else {
        return vec![said];
    };
    said["tool_calls"] = json!([{ "function": { "name": play.name, "arguments": play.args } }]);
    let result = json!({ "role": "tool", "tool_name": play.name, "content": "おわり" });
    vec![said, result]
}

/// 直前の返事が、「○○っていった?」という聞き返しだったか。
/// 続けて聞き返さないことは、プロンプトに書くだけでは守られないので、ここで見分ける
fn just_asked_back(history: &[Message]) -> bool {
    let last = history
        .iter()
        .rev()
        .find(|m| matches!(m.role, Role::Assistant));
    last.is_some_and(|m| {
        let said = m.content.trim_end_matches(['?', '？', '!', '！', ' ']);
        said.ends_with("っていった") || said.ends_with("って言った")
    })
}

impl OllamaBrain {
    pub fn new() -> Self {
        Self {
            http: reqwest::Client::builder()
                // 会話を外に出さないため、HTTP_PROXY などの設定に従わない
                .no_proxy()
                .connect_timeout(Duration::from_secs(3))
                // モデルの読み込みで、最初のひとかたまりまで数十秒かかることがある
                .read_timeout(Duration::from_secs(120))
                .build()
                .expect("HTTPクライアントを作れない"),
            tools: serde_json::from_str(config::TOOLS).expect("tools.json が正しくない"),
        }
    }

    async fn chat(&self, history: &[Message], extra: Value) -> Result<reqwest::Response, String> {
        let mut messages = vec![json!({ "role": "system", "content": config::SYSTEM_PROMPT })];
        messages.extend(history.iter().flat_map(to_ollama));
        if just_asked_back(history) {
            messages.push(json!({ "role": "system", "content": config::AFTER_ASK_BACK }));
        }
        let mut options = json!({ "num_ctx": config::NUM_CTX, "num_predict": config::MAX_TOKENS });
        if let (Some(options), Value::Object(extra)) = (options.as_object_mut(), extra) {
            options.extend(extra);
        }
        let res = self
            .http
            .post(format!("{}/api/chat", config::OLLAMA_URL))
            .json(&json!({
                "model": config::MODEL,
                "think": false,
                "tools": self.tools,
                "stream": true,
                "keep_alive": config::KEEP_ALIVE,
                "options": options,
                "messages": messages,
            }))
            .send()
            .await
            .map_err(|e| format!("Ollama に接続できませんでした: {e}"))?;
        if !res.status().is_success() {
            let status = res.status();
            return Err(format!(
                "Ollama {status}: {}",
                res.text().await.unwrap_or_default()
            ));
        }
        Ok(res)
    }
}

#[async_trait]
impl Brain for OllamaBrain {
    async fn check(&self) -> Option<String> {
        #[derive(Deserialize)]
        struct Tags {
            models: Vec<Model>,
        }
        #[derive(Deserialize)]
        struct Model {
            name: String,
        }
        let request = self
            .http
            .get(format!("{}/api/tags", config::OLLAMA_URL))
            .timeout(Duration::from_secs(5));
        let tags = match request.send().await.and_then(|r| r.error_for_status()) {
            Ok(res) => res.json::<Tags>().await,
            Err(e) => Err(e),
        };
        match tags {
            Err(_) => Some("Ollama を起動してください".into()),
            Ok(tags) if !tags.models.iter().any(|m| m.name == config::MODEL) => Some(format!(
                "「ollama pull {}」を実行してください",
                config::MODEL
            )),
            Ok(_) => None,
        }
    }

    async fn warm_up(&self) -> Result<(), String> {
        // 本番と同じ指示文を読ませて、その計算結果も Ollama に残す
        let hello = [Message {
            role: Role::User,
            content: "こんにちは".into(),
            play: None,
        }];
        let res = self.chat(&hello, json!({ "num_predict": 1 })).await?;
        res.bytes()
            .await
            .map_err(|e| format!("Ollama の準備に失敗しました: {e}"))?;
        Ok(())
    }

    async fn reply(
        &self,
        history: &[Message],
        on_event: &(dyn Fn(BrainEvent) + Send + Sync),
    ) -> Result<(), String> {
        let mut res = self.chat(history, json!({})).await?;
        let mut parser = ReplyParser::default();
        while let Some(bytes) = res
            .chunk()
            .await
            .map_err(|e| format!("Ollama の返事が途中で切れました: {e}"))?
        {
            parser.push(&bytes)?.into_iter().for_each(on_event);
        }
        parser.finish()?.into_iter().for_each(on_event);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn knows_when_the_last_reply_asked_back() {
        let said = |role, content: &str| Message {
            role,
            content: content.into(),
            play: None,
        };
        let asked = said(Role::Assistant, "もけらんぷっていった?");
        let user = || said(Role::User, "ぺろんちょ");
        assert!(just_asked_back(&[user(), asked.clone(), user()]));
        let answer = said(Role::Assistant, "ぺろんちょ! どんな音?");
        assert!(!just_asked_back(&[user(), asked, user(), answer, user()]));
        assert!(!just_asked_back(&[user()]));
    }

    #[test]
    fn parses_lines_split_in_the_middle_of_a_character() {
        let body = concat!(
            r#"{"message":{"role":"assistant","content":"わかった!"},"done":false}"#,
            "\n",
            r#"{"message":{"role":"assistant","content":"","tool_calls":[{"function":{"name":"count_together","arguments":{"from":3,"to":10}}}]},"done":false}"#,
            "\n",
            r#"{"message":{"role":"assistant","content":"せーの"},"done":true}"#,
        );
        let mut parser = ReplyParser::default();
        let mut events = Vec::new();
        for bytes in body.as_bytes().chunks(7) {
            events.extend(parser.push(bytes).unwrap());
        }
        events.extend(parser.finish().unwrap());
        assert_eq!(
            events,
            [
                BrainEvent::Sentence("わかった!".into()),
                BrainEvent::Play {
                    name: "count_together".into(),
                    args: json!({ "from": 3, "to": 10 })
                },
                BrainEvent::Sentence("せーの".into()),
            ]
        );
    }

    #[test]
    fn sends_play_with_the_message_that_started_it() {
        let message: Message = serde_json::from_value(json!({
            "role": "assistant",
            "content": "数えよう!",
            "play": { "name": "count_together", "args": { "from": 1, "to": 3 } },
        }))
        .unwrap();
        assert_eq!(
            to_ollama(&message),
            [
                json!({
                    "role": "assistant",
                    "content": "数えよう!",
                    "tool_calls": [{ "function": { "name": "count_together", "arguments": { "from": 1, "to": 3 } } }],
                }),
                json!({ "role": "tool", "tool_name": "count_together", "content": "おわり" }),
            ]
        );
        let plain: Message =
            serde_json::from_value(json!({ "role": "user", "content": "わんわん" })).unwrap();
        assert_eq!(
            to_ollama(&plain),
            [json!({ "role": "user", "content": "わんわん" })]
        );
    }

    #[test]
    fn reports_an_error_line() {
        let result = ReplyParser::default().push(b"{\"error\":\"boom\"}\n");
        assert_eq!(result, Err("Ollama: boom".into()));
    }
}
