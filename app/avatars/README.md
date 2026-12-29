# アバター

1つのフォルダが、1つのアバターになる。フォルダの名前が id。どのアバターにも共通の指示は `prompts/common.md` にある。

| ファイル | 内容 |
|---|---|
| `avatar.json` | `label`: メニューに出す名前。`me`: 自分の呼び方。`voice`: 声（`app/src-tauri/models.json` の id） |
| `persona.md` | 性格。`prompts/common.md` の `{persona}` に入る、改行のない数文。`{me}` は自分の呼び方に替わる |
| `face.svg` | 顔 |
| `face.css` | 顔の色と動き。目と口の表情は `common.css` にあり、同じクラス名を使えば書かなくてよい。ほかのアバターに効かないように、全体を `[data-avatar="id"]` で囲む |

顔には、アプリが次の印を付ける。

| 印 | 意味 |
|---|---|
| `data-state` | `sleeping`（眠っている）、`idle`（待っている）、`thinking`（考えている）、`talking`（話している）、`listening`（遊びで声を待っている） |
| `data-hearing` | 声が聞こえている間だけ付く。ロボットはアンテナのランプで見せる |
| `--mouth` | 話している声の大きさ。0から1まで |

足すときは、フォルダを作り、`app/src-tauri/src/avatars.rs` の `AVATARS` に id を書く。消すときは、その逆をする。返事は `node experiments/check-avatars.mjs --only <id>` で読み比べる。
