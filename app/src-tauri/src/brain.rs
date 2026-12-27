//! 頭（LLM）の窓口と、llama.cpp で動かす Gemma での実装。

use crate::{config, profile::Profile, sidecar::Sidecar, speech::SentenceSplitter};
use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    path::{Path, PathBuf},
    time::Duration,
};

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

/// 遊びの前後に、何を話すかを伝える合図
#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Cue {
    BeforeCount,
    AfterCount,
}

#[derive(Clone, Debug, PartialEq)]
pub enum BrainEvent {
    Sentence(String),
    Play { name: String, args: Value },
}

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Gender {
    Boy,
    Girl,
    #[default]
    Unknown,
}

/// 答えから読み取った名前。言っていなければ、name は空
#[derive(Debug, Default, Deserialize, PartialEq, Serialize)]
pub struct HeardName {
    pub name: String,
    pub gender: Gender,
}

#[async_trait]
pub trait Brain: Send + Sync {
    /// 使えるようになるまで待つ。使えなければ、理由を返す
    async fn check(&self) -> Option<String>;
    /// 最初の返事が遅れないように、先に読み込んでおく
    async fn warm_up(&self, partner: &Profile) -> Result<(), String>;
    /// 名前を聞いた答えから、名前の読みと性別を読み取る
    async fn read_name(&self, answer: &str) -> Result<HeardName, String>;
    /// partner は話している相手。文が1つできるたびに on_event を呼ぶ。Future を捨てると、返事を作るのも止まる
    async fn reply(
        &self,
        partner: &Profile,
        history: &[Message],
        cue: Option<Cue>,
        on_event: &(dyn Fn(BrainEvent) + Send + Sync),
    ) -> Result<(), String>;
}

pub struct LlamaBrain {
    http: reqwest::Client,
    server: Sidecar,
    tools: Value,
}

#[derive(Deserialize)]
struct Chunk {
    error: Option<Value>,
    #[serde(default)]
    choices: Vec<Choice>,
}

#[derive(Deserialize)]
struct Choice {
    delta: Delta,
}

#[derive(Deserialize)]
struct Delta {
    content: Option<String>,
    #[serde(default)]
    tool_calls: Vec<ToolCallPart>,
}

/// 遊びの指定のかけら。引数の JSON は、少しずつ文字列で届く
#[derive(Deserialize)]
struct ToolCallPart {
    index: usize,
    function: ToolFunctionPart,
}

#[derive(Deserialize)]
struct ToolFunctionPart {
    name: Option<String>,
    arguments: Option<String>,
}

/// サーバーが「data: {…}」の形で1行ずつ送ってくる JSON を、出来事に直す
#[derive(Default)]
struct ReplyParser {
    buf: Vec<u8>,
    sentences: SentenceSplitter,
    /// 組み立て中の遊びの指定。名前と、引数の JSON
    plays: Vec<(String, String)>,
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
        events.extend(self.plays.into_iter().map(|(name, args)| BrainEvent::Play {
            name,
            // 途中で切れて読めなくても、遊びは始める。範囲は画面側が補う
            args: serde_json::from_str(&args).unwrap_or_default(),
        }));
        Ok(events)
    }

    fn line(&mut self, line: &[u8], events: &mut Vec<BrainEvent>) -> Result<(), String> {
        // 空の行と、「data:」のほかの行は、読まなくてよい
        let Some(json) = line.strip_prefix(b"data:").map(<[u8]>::trim_ascii) else {
            return Ok(());
        };
        if json == b"[DONE]" {
            return Ok(());
        }
        let chunk: Chunk =
            serde_json::from_slice(json).map_err(|e| format!("返事を読めませんでした: {e}"))?;
        if let Some(error) = chunk.error {
            let message = error["message"].as_str().map(str::to_owned);
            let message = message.unwrap_or_else(|| error.to_string());
            return Err(format!("返事を作れませんでした: {message}"));
        }
        for Choice { delta } in chunk.choices {
            if let Some(content) = delta.content {
                events.extend(self.sentences.push(&content));
            }
            for ToolCallPart { index, function } in delta.tool_calls {
                if self.plays.len() <= index {
                    self.plays.resize_with(index + 1, Default::default);
                }
                let (name, args) = &mut self.plays[index];
                name.push_str(&function.name.unwrap_or_default());
                args.push_str(&function.arguments.unwrap_or_default());
            }
        }
        Ok(())
    }
}

/// サーバーに送る形に直す。遊びを始めた発言には、遊びの指定と、終わったことも付ける。
/// 言葉だけを残すと、LLMがまねて、「数えよう」と言うだけで遊びを呼ばなくなる
fn to_api(message: &Message) -> Vec<Value> {
    let mut said = json!({ "role": message.role, "content": message.content });
    let Some(play) = &message.play else {
        return vec![said];
    };
    // 結びつける相手はすぐ次にあるので、同じ番号を使い回してよい
    const ID: &str = "play";
    said["tool_calls"] = json!([{
        "id": ID,
        "type": "function",
        "function": { "name": play.name, "arguments": play.args.to_string() },
    }]);
    let result = json!({ "role": "tool", "tool_call_id": ID, "content": "おわり" });
    vec![said, result]
}

/// 読めない答えや、ひらがなとカタカナのほかの文字が入った名前は、聞き取れなかったものとして扱う。
/// 読みが決まらないと、呼べないため
fn to_name(json: &str) -> HeardName {
    let heard: HeardName = serde_json::from_str(json).unwrap_or_default();
    let kana = |c: char| matches!(c, 'ぁ'..='ゖ' | 'ァ'..='ヺ' | 'ー');
    let length = heard.name.chars().count();
    if heard.name.chars().all(kana) && (1..=config::MAX_NAME).contains(&length) {
        heard
    } else {
        HeardName::default()
    }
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

impl LlamaBrain {
    pub fn new(llama: &Path, [model, draft]: [PathBuf; 2], logs: &Path) -> Self {
        let path = |path: &Path| path.to_string_lossy().into_owned();
        let mut args = vec!["-m".into(), path(&model)];
        args.extend(["--spec-draft-model".into(), path(&draft)]);
        args.extend(config::BRAIN_ARGS.iter().map(|&arg| arg.into()));
        Self {
            server: Sidecar::new(
                "返事づくり",
                llama.join("llama-server.exe"),
                vec![model, draft],
                args,
                logs.join("brain.log"),
            ),
            http: reqwest::Client::builder()
                // 会話を外に出さないため、HTTP_PROXY などの設定に従わない
                .no_proxy()
                .connect_timeout(Duration::from_secs(3))
                .read_timeout(Duration::from_secs(60))
                .build()
                .expect("HTTPクライアントを作れない"),
            tools: serde_json::from_str(config::TOOLS).expect("tools.json が正しくない"),
        }
    }

    async fn chat(
        &self,
        partner: &Profile,
        history: &[Message],
        cue: Option<Cue>,
        max_tokens: u32,
    ) -> Result<reqwest::Response, String> {
        let mut messages = vec![json!({
            "role": "system",
            "content": format!("{}{}", config::SYSTEM_PROMPT, partner.prompt()),
        })];
        messages.extend(history.iter().flat_map(to_api));
        let extra = match cue {
            Some(Cue::BeforeCount) => Some(config::BEFORE_COUNT),
            Some(Cue::AfterCount) => Some(config::AFTER_COUNT),
            None => just_asked_back(history).then_some(config::AFTER_ASK_BACK),
        };
        messages.extend(extra.map(|content| json!({ "role": "system", "content": content })));
        self.send(json!({
            "messages": messages,
            "tools": self.tools,
            "stream": true,
            "max_tokens": max_tokens,
            "chat_template_kwargs": { "enable_thinking": false },
            "temperature": config::TEMPERATURE,
            "top_k": config::TOP_K,
            "top_p": config::TOP_P,
            "min_p": config::MIN_P,
        }))
        .await
    }

    async fn send(&self, body: Value) -> Result<reqwest::Response, String> {
        let server = self.server.endpoint().await?;
        let res = self
            .http
            .post(format!("{}/v1/chat/completions", server.url))
            .bearer_auth(&server.key)
            .json(&body)
            .send()
            .await
            .map_err(|e| format!("返事を作れませんでした: {}", e.without_url()))?;
        if !res.status().is_success() {
            let status = res.status();
            let reason = res.text().await.unwrap_or_default();
            return Err(format!("返事を作れませんでした（{status}）: {reason}"));
        }
        Ok(res)
    }
}

#[async_trait]
impl Brain for LlamaBrain {
    async fn check(&self) -> Option<String> {
        self.server.start().await.err()
    }

    async fn warm_up(&self, partner: &Profile) -> Result<(), String> {
        // 本番と同じ指示文を読ませて、その計算結果をサーバーに残す
        let hello = [Message {
            role: Role::User,
            content: "こんにちは".into(),
            play: None,
        }];
        let res = self.chat(partner, &hello, None, 1).await?;
        res.bytes()
            .await
            .map_err(|e| format!("返事づくりの準備に失敗しました: {e}"))?;
        Ok(())
    }

    async fn read_name(&self, answer: &str) -> Result<HeardName, String> {
        // 検証用の experiments/check-names.mjs と合わせる
        let schema = json!({
            "type": "object",
            "properties": {
                "name": { "type": "string" },
                "gender": { "enum": ["boy", "girl", "unknown"] },
            },
            "required": ["name", "gender"],
        });
        let res = self
            .send(json!({
                "messages": [
                    { "role": "system", "content": config::READ_NAME },
                    { "role": "user", "content": answer },
                ],
                "max_tokens": 60,
                "chat_template_kwargs": { "enable_thinking": false },
                "temperature": 0,
                "response_format": {
                    "type": "json_schema",
                    "json_schema": { "name": "name", "strict": true, "schema": schema },
                },
            }))
            .await?;
        let reply: Value = res
            .json()
            .await
            .map_err(|e| format!("名前を読み取れませんでした: {}", e.without_url()))?;
        let content = reply["choices"][0]["message"]["content"].as_str();
        Ok(to_name(content.unwrap_or_default()))
    }

    async fn reply(
        &self,
        partner: &Profile,
        history: &[Message],
        cue: Option<Cue>,
        on_event: &(dyn Fn(BrainEvent) + Send + Sync),
    ) -> Result<(), String> {
        let mut res = self.chat(partner, history, cue, config::MAX_TOKENS).await?;
        let mut parser = ReplyParser::default();
        while let Some(bytes) = res
            .chunk()
            .await
            .map_err(|e| format!("返事が途中で切れました: {}", e.without_url()))?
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
    fn takes_only_names_it_can_call() {
        let heard = to_name(r#"{"name":"はると","gender":"boy"}"#);
        assert_eq!((heard.name.as_str(), heard.gender), ("はると", Gender::Boy));
        for json in [
            r#"{"name":"陽翔","gender":"boy"}"#,
            r#"{"name":"","gender":"unknown"}"#,
            r#"{"name":"あああああああああああああ","gender":"boy"}"#,
            r#"{"name":"はる"#,
        ] {
            assert_eq!(to_name(json), HeardName::default(), "{json}");
        }
    }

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

    fn parse(body: &str, size: usize) -> Result<Vec<BrainEvent>, String> {
        let mut parser = ReplyParser::default();
        let mut events = Vec::new();
        for bytes in body.as_bytes().chunks(size) {
            events.extend(parser.push(bytes)?);
        }
        events.extend(parser.finish()?);
        Ok(events)
    }

    #[test]
    fn parses_lines_split_in_the_middle_of_a_character() {
        let body = concat!(
            r#"data: {"choices":[{"delta":{"role":"assistant","content":null}}]}"#,
            "\n\n",
            r#"data: {"choices":[{"delta":{"content":"わかった!"}}]}"#,
            "\n\n",
            r#"data: {"choices":[{"delta":{"content":"せーの"}}]}"#,
            "\n\n",
            r#"data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"x","type":"function","function":{"name":"count_together","arguments":"{\"from\":"}}]}}]}"#,
            "\n\n",
            r#"data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"3,\"to\":10}"}}]}}]}"#,
            "\n\n",
            r#"data: {"choices":[{"finish_reason":"tool_calls","delta":{}}]}"#,
            "\n\ndata: [DONE]\n\n",
        );
        assert_eq!(
            parse(body, 7).unwrap(),
            [
                BrainEvent::Sentence("わかった!".into()),
                BrainEvent::Sentence("せーの".into()),
                BrainEvent::Play {
                    name: "count_together".into(),
                    args: json!({ "from": 3, "to": 10 })
                },
            ]
        );
    }

    #[test]
    fn starts_the_play_even_if_its_arguments_are_cut_off() {
        let body = r#"data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"name":"count_together","arguments":"{\"fr"}}]}}]}"#;
        let play = BrainEvent::Play {
            name: "count_together".into(),
            args: Value::Null,
        };
        assert_eq!(parse(body, 1000).unwrap(), [play]);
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
            to_api(&message),
            [
                json!({
                    "role": "assistant",
                    "content": "数えよう!",
                    "tool_calls": [{
                        "id": "play",
                        "type": "function",
                        "function": { "name": "count_together", "arguments": r#"{"from":1,"to":3}"# },
                    }],
                }),
                json!({ "role": "tool", "tool_call_id": "play", "content": "おわり" }),
            ]
        );
        let plain: Message =
            serde_json::from_value(json!({ "role": "user", "content": "わんわん" })).unwrap();
        assert_eq!(
            to_api(&plain),
            [json!({ "role": "user", "content": "わんわん" })]
        );
    }

    #[test]
    fn reports_an_error_line() {
        let result = parse(r#"data: {"error":{"code":500,"message":"boom"}}"#, 1000);
        assert_eq!(result, Err("返事を作れませんでした: boom".into()));
    }
}
