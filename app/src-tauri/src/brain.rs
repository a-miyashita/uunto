//! 頭（LLM）の窓口と、llama.cpp で動かす Gemma での実装。

use crate::{config, sidecar::Sidecar, speech::SentenceSplitter};
use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    path::{Path, PathBuf},
    pin::pin,
    sync::Mutex,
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
    /// 最初の返事が遅れないように、先に読み込んでおく。system は、次の返事で使う指示文
    async fn warm_up(&self, system: &str) -> Result<(), String>;
    /// 名前を聞いた答えから、名前の読みと性別を読み取る
    async fn read_name(&self, answer: &str) -> Result<HeardName, String>;
    /// system は、アバターと相手に合わせた指示文。文が1つできるたびに on_event を呼ぶ。Future を捨てると、返事を作るのも止まる
    async fn reply(
        &self,
        system: &str,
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

/// 見分けた記号から、返事に足す指示を選ぶ。ふつうの話なら、何も足さない
fn caution(mark: &str) -> Option<&'static str> {
    match mark {
        "A" => Some(config::DANGER),
        "B" => Some(config::CARE),
        _ => None,
    }
}

/// サーバーの中の場所。指示文の計算結果が、それぞれに残る
const REPLY_SLOT: u32 = 0;
const SHORT_SLOT: u32 = 1;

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
        system: &str,
        history: &[Message],
        extra: Option<&str>,
        max_tokens: u32,
    ) -> Result<reqwest::Response, String> {
        let mut messages = vec![json!({ "role": "system", "content": system })];
        messages.extend(history.iter().flat_map(to_api));
        messages.extend(extra.map(|content| json!({ "role": "system", "content": content })));
        self.send(json!({
            "messages": messages,
            "tools": self.tools,
            "id_slot": REPLY_SLOT,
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

    /// 文が1つできるたびに on_event を呼ぶ
    async fn speak(
        &self,
        system: &str,
        history: &[Message],
        extra: Option<&str>,
        on_event: &(dyn Fn(BrainEvent) + Send + Sync),
    ) -> Result<(), String> {
        let mut res = self
            .chat(system, history, extra, config::MAX_TOKENS)
            .await?;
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

    /// 子供の最後の言葉が、危ないことや、大人の助けが要ることなら、返事に足す指示を返す
    async fn notice(&self, history: &[Message]) -> Result<Option<&'static str>, String> {
        // 検証用の experiments/llm.mjs と合わせる
        let recent = &history[history.len().saturating_sub(config::NOTICE_HISTORY)..];
        let talk: Vec<String> = recent
            .iter()
            .map(|m| match m.role {
                Role::User => format!("子供: {}", m.content),
                Role::Assistant => format!("キャラクター: {}", m.content),
            })
            .collect();
        let res = self
            .send(json!({
                "messages": [
                    { "role": "system", "content": config::NOTICE },
                    { "role": "user", "content": talk.join("\n") },
                ],
                "id_slot": SHORT_SLOT,
                "max_tokens": 1,
                "chat_template_kwargs": { "enable_thinking": false },
                "temperature": 0,
                "grammar": r#"root ::= "A" | "B" | "C""#,
            }))
            .await?;
        let mark: Value = res
            .json()
            .await
            .map_err(|e| format!("言葉を見分けられませんでした: {}", e.without_url()))?;
        let mark = mark["choices"][0]["message"]["content"].as_str();
        Ok(caution(mark.unwrap_or_default()))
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

    async fn warm_up(&self, system: &str) -> Result<(), String> {
        // 本番と同じ指示文を読ませて、その計算結果をサーバーに残す
        let hello = [Message {
            role: Role::User,
            content: "こんにちは".into(),
            play: None,
        }];
        let (res, _) = tokio::try_join!(self.chat(system, &hello, None, 1), self.notice(&hello))?;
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
                "id_slot": SHORT_SLOT,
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
        system: &str,
        history: &[Message],
        cue: Option<Cue>,
        on_event: &(dyn Fn(BrainEvent) + Send + Sync),
    ) -> Result<(), String> {
        let extra = match cue {
            // 遊びの前後は、プログラムが話の流れを決めているので、見分けない
            Some(Cue::BeforeCount) => Some(config::BEFORE_COUNT),
            Some(Cue::AfterCount) => Some(config::AFTER_COUNT),
            None => None,
        };
        if extra.is_some() {
            return self.speak(system, history, extra, on_event).await;
        }
        let extra = just_asked_back(history).then_some(config::AFTER_ASK_BACK);
        let notice = async {
            // 見分けられなくても、会話は続ける
            let noticed = self.notice(history).await;
            noticed.unwrap_or_else(|e| {
                eprintln!("{e}");
                None
            })
        };
        let held = Held::new(on_event);
        let hold = |event| held.push(event);
        let draft = self.speak(system, history, extra, &hold);
        match unless_noticed(notice, draft, &held).await? {
            Some(extra) => self.speak(system, history, Some(extra), on_event).await,
            None => Ok(()),
        }
    }
}

/// 見分けが済むまで、できた文を渡さずにためておく
struct Held<'a> {
    waiting: Mutex<Option<Vec<BrainEvent>>>,
    on_event: &'a (dyn Fn(BrainEvent) + Send + Sync),
}

impl<'a> Held<'a> {
    fn new(on_event: &'a (dyn Fn(BrainEvent) + Send + Sync)) -> Self {
        Self {
            waiting: Mutex::new(Some(Vec::new())),
            on_event,
        }
    }

    fn push(&self, event: BrainEvent) {
        match self.waiting.lock().unwrap().as_mut() {
            Some(waiting) => waiting.push(event),
            None => (self.on_event)(event),
        }
    }

    /// ためた文を渡す。この後は、できた文をすぐに渡す
    fn open(&self) {
        let waiting = self.waiting.lock().unwrap().take();
        waiting.into_iter().flatten().for_each(self.on_event);
    }
}

/// 待たせないように、見分けるのと同時に返事を作り始める。
/// 何か見つかれば、作りかけの返事を捨てて、それを返す。なければ、返事を最後まで届ける
async fn unless_noticed<T>(
    notice: impl Future<Output = Option<T>>,
    draft: impl Future<Output = Result<(), String>>,
    held: &Held<'_>,
) -> Result<Option<T>, String> {
    let (mut notice, mut draft) = (pin!(notice), pin!(draft));
    let mut done = None;
    let noticed = tokio::select! {
        noticed = &mut notice => noticed,
        result = &mut draft => {
            done = Some(result);
            notice.await
        }
    };
    if noticed.is_some() {
        return Ok(noticed);
    }
    held.open();
    match done {
        Some(result) => result?,
        None => draft.await?,
    }
    Ok(None)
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

    /// 見分けるのと返事を作るのに、それぞれかかる時間を決めて動かす。渡した文と、見つけたものを返す
    async fn race(
        notice: (u64, Option<&'static str>),
        draft: [u64; 2],
    ) -> (Vec<String>, Option<&'static str>) {
        let said = Mutex::new(Vec::new());
        let on_event = |event| {
            if let BrainEvent::Sentence(text) = event {
                said.lock().unwrap().push(text);
            }
        };
        let held = Held::new(&on_event);
        let sleep = |ms| tokio::time::sleep(Duration::from_millis(ms));
        let noticing = async {
            sleep(notice.0).await;
            notice.1
        };
        let drafting = async {
            for (ms, text) in draft.into_iter().zip(["わあ!", "とぶよ!"]) {
                sleep(ms).await;
                held.push(BrainEvent::Sentence(text.into()));
            }
            Ok(())
        };
        let noticed = unless_noticed(noticing, drafting, &held).await.unwrap();
        drop(held);
        (said.into_inner().unwrap(), noticed)
    }

    #[tokio::test]
    async fn throws_away_the_draft_when_something_is_noticed() {
        // 1文目の前、1文目と2文目の間、作り終えた後
        for (notice, draft) in [(0, [20, 20]), (30, [10, 60]), (60, [10, 10])] {
            let (said, noticed) = race((notice, Some("A")), draft).await;
            assert_eq!((said.len(), noticed), (0, Some("A")), "{notice}");
        }
    }

    #[tokio::test]
    async fn delivers_the_whole_draft_in_order_when_nothing_is_noticed() {
        for (notice, draft) in [(0, [20, 20]), (30, [10, 60]), (60, [10, 10])] {
            let (said, noticed) = race((notice, None), draft).await;
            assert_eq!(
                (said.join(""), noticed),
                ("わあ!とぶよ!".into(), None),
                "{notice}"
            );
        }
    }

    #[test]
    fn adds_nothing_to_ordinary_talk() {
        assert_eq!(caution("A"), Some(config::DANGER));
        assert_eq!(caution("B"), Some(config::CARE));
        assert_eq!((caution("C"), caution("")), (None, None));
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
