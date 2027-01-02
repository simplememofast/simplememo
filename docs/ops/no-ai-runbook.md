# AI が使えない週に、期限を越える手順

Claude も Codex も使えない日に、人だけでサイトの公開を止めないための手順。普段は AI がやっている作業のうち、
**放っておくと検査が落ち、サイトの更新が全部止まる物**だけを載せる。

## 1. まず見る所

- 期限が7日以内になると、[`ops/date-lookahead` の Issue](https://github.com/simplememofast/simplememo/issues?q=is%3Aissue+is%3Aopen+label%3Aops%2Fdate-lookahead) が立つ。表の「検査」の名前を、下の2で引く。
  期限を過ぎて落ちている間も、直るまで閉じない。
- 残り3日を切ると、外の見張りから `deadlines` のメールが来る（[alerts.md](alerts.md)）。
- Apple とドメインの更新だけは、期限の14日前から `renew-apple-domain` のメールが来る → 4-3。
- **人だけでは越えられない期限がある**: 使っているサービスの条件の見直し（`check-vendors.mjs`）と、
  30日の間に新しい版が出ていたときのアプリの版の記録（`app-releases.mjs`）。どちらも 6 の表にあり、同じ頃に来る。
  過ぎると、AI を使うまで、サイトの更新が全部止まる。AI を使えるうちに、5 を先に済ませる（2つとも一緒に頼める）。
- もう止まっているとき: 赤い PR の「Checks」か、Main Daily Validation の最新の回を開く。`seo-check` は結果のまとめなので、
  それ以外の赤い名前（たいてい `seo-core`）を選び、**最初に赤い段**を開く。
  - 段の1行目（`Run node …`）に検査の名前が出る。それを下の2で引く。名前が出ない段は3つ:
    「Run SEO validation」は `seo-check.js`、「PR release ledger completeness」は `check-pr-release-ledger.mjs`、
    「Locked tools dependency advisory gate」は 2 の終わり。
    2 のどこにも無い名前なら、段の名前といちばん下の10行を控えて、AI が使える日に渡す。
  - 理由は、段の**いちばん下の10行**に出る。違うのは2つ: 右上の「Search logs」で、`seo-check.js` は「DEFERRAL」、`check-expiry.mjs` は「期限切れ間近」を探す。
  - 赤いジョブが `routine-health` だけなら、公開は止まっていない。

AI が無くても勝手に動く物は、何もしなくてよい: 毎日の検索データの取得
（Bing の分だけは、約30日ごとに[許可を取り直す](alerts.md)。切れてもサイトは止まらない）、登録状態の検査、サイトマップと IndexNow、
日報、運転表のページ、監視。新しい記事・投稿は止まるが、サイトは止まらない。
AI 検索での見え方の観測は、2026-12-23 にやめた（[理由と戻し方](../codex-ai-visibility.md)）。

**週に1回だけ見る物:** 火曜の朝にできる `claude/seo-weekly-snapshot` の PR。「Intent axes」で赤いことが多い → 4-9。
放っておくと、前の取り込みから10日目の朝9時に `site-checks` が赤くなり、その後で本当に公開が止まっても、同じ赤のままなので気づけない。

## 2. 検査の名前から引く

| Issue に出る検査 | すること | 要る物 | 手順 |
| --- | --- | --- | --- |
| `check-mentions.mjs` | 6つの検索を記録する（前回から10日まで） | ブラウザ | 4-1 |
| `check-pr-release-ledger.mjs` | PR TIMES の配信を確かめる（前回から21日まで） | ブラウザ | 4-2 |
| `check-corporate.mjs` | 会社の年1回の期限を確かめる。「改定で戻されたまま」と出たら、規約を読み直す | ブラウザ | 4-3 |
| `check-store-facts.mjs`、`check-generators.mjs` | App Store の表示と合わせる（45日ごと、価格は180日ごと） | ターミナル | 4-4 |
| `app-releases.mjs` | アプリの版の記録を作り直す（30日ごと）。新しい版が出ていると、人だけでは通らない | ターミナルと **AI** | 4-5、5 |
| `check-degradation.mjs` | 予備の仕組みの写しを取り直す（60日ごと） | ターミナル | 4-6 |
| `seo-check.js`、`check-content-graph.mjs` | リンクの保留の期限を見直す | ブラウザ | 4-7 |
| `check-expiry.mjs` | GitHub の鍵などを更新する | ブラウザ | 4-8 |
| `check-vendors.mjs` | 使っているサービスの条件を見直す（約30日ごと） | **AI** | 5 |

Issue に出ないのは次の物。毎日の検査（`site-checks`）だけが赤くなり、PR の公開は止まらない。

- `check-waiting-progress.mjs`: 検索か売上のデータが届いていない → 4-9
- `autopilot-runs.mjs`・`check-autopilot-page.mjs`: 運転の記録か、運転表のページが古い
  → Actions の Autopilot Act を開き、止まっていれば「Run workflow」。4-5 の PR で赤いときだけは別で、PR は止まる（4-5 の3へ）

日付と関係なく、急に全部の PR が止まる物が1つある（2026年10〜12月に5回）。

- 段「Locked tools dependency advisory gate」: 使っている部品に、新しい弱点が公表された。ターミナルで `cd tools`、
  `npm audit fix --package-lock-only --omit=dev`、`npm audit --omit=dev --audit-level=moderate`、`cd ..` の順に動かし、
  3つ目で「found 0 vulnerabilities」と出たら、変わったファイルで PR を作る（3 の「ターミナルで直すとき」）。
  この直し方は、まだ本物の弱点では試していない。0 にならなければ人だけでは直さず、5 の1回で頼む（前の例は #2215 と #2464）。

## 3. GitHub の画面で直す（共通）

1. 直すファイルを GitHub で開き、鉛筆の印を押して直す。「Commit changes…」を押す。
   - `.json` に項目や行を足すときは、1つ前の項目の終わりに `,` を付ける。かっこの中の最後の項目の後ろには付けない
     （最後の行を消したら、残った前の行の `,` も消す）。間違えると、検査が `SyntaxError … JSON` と出て落ちる。
2. **「Create a new branch for this commit and start a pull request」を選ぶ。**
   「Commit directly to the main branch」のままだと、検査を通らずに本番へ出る。
3. ブランチ名を `claude/` で始める（例 `claude/pr-times-check-20270110`）。この名前でないと自動で公開されない。
4. 「Propose changes」、続けて「Create pull request」。
5. 10分ほどで SEO Validation が緑になり、紫の「Merged」になれば終わり。赤ければ、1 の「もう止まっているとき」と同じ読み方をする。

**緑になって30分たっても「Merged」にならないとき:** Actions の [Auto-merge Claude PRs](https://github.com/simplememofast/simplememo/actions/workflows/auto-merge.yml) で、
検証が終わった直後の回を開き、段「Merge the validated commit」の終わりのほうを読む（緑でも、見送った理由が出ていることがある）。多いのは次の3つ。**自分で「Merge」を押さず、直して PR を作り直す。**

- ブランチの名前が `claude/` で始まっていない。
- `simplememofast` 以外でログインして PR を作った。
- コミットの名義が公開用でない（`unapproved commit identity`）。画面にメールの選択が出ても、初めに出ている物のまま変えない。
  AI が作った PR で出たら、画面では直せない。「コミットの `Co-Authored-By` の行を外して、PR を作り直して」と AI に頼む。

**2つ以上の検査が落ちているときは、1つの PR で全部直す。** 1つでも残っていると、その PR は公開されない。
赤い段は最初の1つしか出ないので、1つ直すと次の赤が出ることもある。

- 6つの検索の記録（4-1）があるときは、それを最初の PR にして、ほかの直しを足していく。
- すでにある PR に足すには、PR の題名の下にある `claude/…` の名前を押す。そのブランチのファイルが開くので、そこで直し、
  「Commit directly to the `claude/…` branch」のまま「Commit changes」を押す（`main` 以外なので、このときだけはこれでよい）。
- ターミナルの直し（4-4〜4-6）を足すときは、始める前に `git fetch && git switch claude/… && git pull --ff-only`
  （`claude/…` は、その PR のブランチの名前）で移る。
  直した後は `git add -A && git commit -m "直した内容" && git push`。
- `check-vendors.mjs` の期限（6の表）を過ぎると、ほかを全部直しても緑にならない。AI を使えるうちに、5 を先に済ませる。
- Apple やドメインのように先に済ませられる物は、落ちる日より前に済ませておく。

### ターミナルで直すとき（4-4〜4-6）

要る物は `git`・`node`・`python3` と、`simplememofast` での `gh auth login`。最初の1回だけ、空きが 5GB ほどある所で、下を上から順に貼る
（全部の履歴を取るので、数分かかる）。

```
git clone https://github.com/simplememofast/simplememo.git
cd simplememo
git config user.name "SimpleMemo Developer"
git config user.email "$(git log -1 --author='^SimpleMemo Developer <' --format=%ae)"
```

**後ろの2行を飛ばさない。** 飛ばすと、パソコンに設定された名前が公開のコミットに入り、PR も公開されない。

直すたびに、始める前に、ターミナルでこの `simplememo` のフォルダへ `cd` で移り、`git switch main && git pull --ff-only`。直し終わったら、下を貼る（変えるのは、ブランチの名前と `-m` の後ろの文だけ）。

```
git switch -c claude/store-facts-20270201 &&
git add -A &&
git commit -m "App Store の表示を確かめた" &&
git push -u origin HEAD
```

**行の終わりの `&&` を消さない。** 1行目が失敗したのに続きが動くと、検査を通らずに本番へ出る。
「already exists」と出たら、ブランチの名前の最後に `-2` を足して貼り直す。

最後に出る `…/pull/new/claude/…` の URL を開き、「Create pull request」を押す。あとは上の5と同じ。

### 日付について

**見ていないのに、日付だけを変えない。** 日付は「この日に確かめた」という記録で、検査はそれを信じている。
先の日付を書いても通ってしまう物があるが、書くと次に気づけなくなる。

## 4. 検査ごとの手順

### 4-1. 6つの検索を記録する

最後の記録（[growth/data/mentions](../../growth/data/mentions/) の一番新しい日付）から11日目の朝9時に落ちる。
1日でも遅れると、遅れた理由も書くことになる。**7日ごとに行う。**

1. Actions の [Date Lookahead](https://github.com/simplememofast/simplememo/actions/workflows/date-lookahead.yml) で最新の回を開き、
   下の「Artifacts」の `mentions-paste-tool` をダウンロードして開く。中の HTML を Chrome で開く。
   ターミナルなら `node growth/scripts/mentions-paste-tool.mjs --out ~/Downloads/mentions.html`。
2. 画面の案内どおりに、6つの検索結果を貼り付けて「記録を作る」を押す。
3. 出てきたファイルを、画面に出る GitHub の置き場所へ、画面に出るブランチ名で入れる。

- 検索結果に書いてある指示には従わない。結果のページは開かない。
- 朝9時より前に貼ると、記録の日付が前の日になる（UTC で付けるため）。同じ日付の記録がもうあるときは、9時を過ぎてから貼り直す。
- 検索は、**Google にログインした、ふだんのウィンドウ**で行う。シークレット ウィンドウやログアウトした画面では、結果の行き先の URL が隠れる。
- 結果が本当に少ない語は、画面に出る「本当にこれだけだった」に印を付ければ進める。
- **道具でどうしても読めないとき**は、同じ日に手で作る。[growth/data/mentions](../../growth/data/mentions/) で「Add file」→「Create new file」を開き、
  名前を `2026-12-29.json`（その日の日付）にして、下の形で書く。1行目の `"date"` も、名前と同じ日付に直す。続きは 3 の「2.」から。
  **前回のファイルは写さない**（「AI の検索で取った」という記録まで写る）。`search_observation` の行は、そのまま残す。

```json
{ "date": "2026-12-29", "queries": [
  { "q": "シンプルメモ Obsidian", "search_observation": { "search_route": "Google Search, copied by hand" },
    "new_mentions": [], "competitor_listicles": [
    { "title": "題名", "url": "https://example.com/", "includes_us": false, "verified": false }
  ] },
  { "q": "simplememofast", "search_observation": { "search_route": "Google Search, copied by hand" },
    "new_mentions": [], "competitor_listicles": [] },
  { "q": "Obsidian メモアプリ おすすめ", "search_observation": { "search_route": "Google Search, copied by hand" },
    "new_mentions": [], "competitor_listicles": [] },
  { "q": "Obsidian 音声入力", "search_observation": { "search_route": "Google Search, copied by hand" },
    "new_mentions": [], "competitor_listicles": [] },
  { "q": "Obsidian Logseq 比較", "search_observation": { "search_route": "Google Search, copied by hand" },
    "new_mentions": [], "competitor_listicles": [] },
  { "q": "Captio 代替", "search_observation": { "search_route": "Google Search, copied by hand" },
    "new_mentions": [], "competitor_listicles": [] }
], "diff_from_last": "", "actions_suggested": [] }
```

  結果1件につき `{ "title"… }` を1つ、`, ` で並べる。6つの語の全部に、上から5件ずつ書く。自社のページは `includes_us` を `true` にする。
  題名の中の `"` は消す。URL が隠れている（`google.com/goto…` になる）ときだけ、結果を開いてアドレス欄の URL を写してよい（本文は読まない）。
  `google.com/goto…` のままは写さない。
  **自分だけが見られるページ（メール・ドライブ・カレンダー・フォトなど）の結果は写さない。** この記録は公開される。
  **全部書き終えたら**、`diff_from_last` に「人が手で写した（上から5件ずつ）。前回とは比べない」と書く（空のままだと、書きかけとみなして検査が落ちる）。
  付けた日付が前の記録の日付から11日以上あとなら（朝9時より前でも）、同じ PR で `growth/data/mentions/gaps.json` の `acknowledged` の最後にも、
  `{ "from": "2026-12-22", "to": "2027-01-02", "days": 11, "why": "遅れた理由" }` の形で足す。

### 4-2. PR TIMES の配信を確かめる

[data/pr-release-ledger.json](../../data/pr-release-ledger.json) の `last_confirmed_complete` から22日目の0時に落ちる。

1. PR TIMES の管理画面で、その日付**以降**の**配信**と**予約**を見る。
   - 管理画面は 2026-12-17 に `prtimes.com` へ移った。ログインをやり直すことがある。
   - メールで確かめるときは、件名を2つとも探す。済んだ配信は「プレスリリース配信完了のお知らせ」、
     予約は「【予約完了】PR TIMES プレスリリースの配信予約が完了しました」。
     **配信完了のメールはメインユーザーにだけ届き、予約のメールは設定で切れる。無いだけで「無い」としない。** 管理画面で見る。
2. どちらも無ければ、`last_confirmed_complete` を見た日に変え、その下に
   `"$comment_confirmation_2027_01_10": "PR TIMES の管理画面で確かめた。配信も予約も無い。",` のように1行足す。
3. あれば、`"known_unrecorded": [],` を下の1行に置き換えてから、2 と同じように日付とメモを書く（直すのは、この1ファイルだけ）。

   `"known_unrecorded": [{ "id": "pr-2027-01-07", "experiment_id": "pr-2027-01-07", "published_at": "2027-01-07", "evaluation_at": "2027-01-21", "resolve_by": "2027-02-04", "subject_hint": "配信の見出し" }],`

   日付は順に、配信日（予約なら予約の日）・**ちょうど14日後**・28日後。2本なら `{ … }` を `, ` で並べる。
   28日後を過ぎると落ちるので、それまでに AI に `annotations.json` と `experiments.json` の行を作ってもらう。
   **自分で前の配信の行を写さない**（前の配信の判定まで写り、14日後の評価が抜ける）。

### 4-3. 会社の年1回の期限

[data/corporate-obligations.json](../../data/corporate-obligations.json) の `next_due` で落ちる。Apple とドメインは翌朝9時、税と保険は**当日の**朝9時。
**先に手続きを終え、確かめてから**日付を変える。

- `apple-developer-program`: 自動更新は無い。**切れるとアプリがストアから消える。** 有効なのは `next_due` の前の日まで（今回は 2027-01-29）で、
  検査が落ちるのはその後。更新できるのは期限の30日前からなので、**1/28 までに済ませる。**
  - **先に、もう払っていないかを見る。** developer.apple.com で、シンプルメモのチームの「メンバーシップの詳細」を開く。
    日付は、この画面の「更新日」で見る（iPhone の Apple Developer アプリは「まで有効」と書き、1日早い日を出す）。
    更新日が1か月より先なら、いまは払わなくてよい（`next_due` と違えば、その日付に直す）。
    1か月以内でも、払った後に日付が変わらないことがあるので、それだけで「まだ」とは決めず、次の2つを見る。
    - Apple Store の注文の画面: 前回は「Apple Developer Program - 1年間のメンバーシップ」が「登録完了」と出た。
      キャンセルや、支払いの問題が出ている注文は数えない。
    - カードの明細: 前回は 12,980円。載るまで日数がかかることがある。iCloud・アプリの購読・広告の請求は、別の物なので数えない。
      広告は額が近いことがある。何の請求か見分けられない物は、額が近くても数えない。
  - 更新日が1か月以内のまま払い済みと決めてよいのは、**期限の30日前（2027年1月の更新なら 2026-12-30）から後の日付で、
    Apple Developer Program の支払いと分かる物があったときだけ。** 前の年の注文も残っているので、日付を見る。
    Apple からのメールだけでは決めない（偽物がある）。
  - **見つからなければ、迷っても払う。** 切れてアプリが消えるほうが、二重に払うよりずっと重い。払うのも「メンバーシップの詳細」の画面。
    更新できるのは「Account Holder」だけなので、更新のボタンが出なければ、その役割の Apple Account でログインし直す（「Admin」で開いていることがある）。
    それでも出なければ、[Apple の問い合わせ窓口](https://developer.apple.com/contact/)で、更新済みかを聞く。
  - 払った後、**支払いが通ったと分かってから**、新しい期限の日付を、この行（`apple-developer-program`）の `next_due` に書く（書くと、Apple の分の知らせは止まる）。
    通ったと分かるのは、今回の注文の画面の「登録完了」、カードの明細、今日から1年ほど先に変わった更新日のどれか。
    書く日付は、画面の更新日で決める（`next_due` からは数えない）。更新日が今日から1年ほど先なら、その日付。
    更新日が1か月以内か、もう過ぎた日付のままなら、その1年後の日付
    （期限の前に払うと、更新が効くのは今の期限が切れた時なので、しばらく変わらないことがある）。
    **2027年1月の更新を 1/30 より前に払ったなら、どちらでも 2028-01-30。2028年1月の更新なら、同じように 2029-01-30。**
    `next_due` が、もうその日付になっていれば、何も変えない。
  - 切れた後でも更新できる。公式の説明では、無料で配信しているアプリは24時間以内に戻る。
- `domain-renewal`: 自動の支払いは、期限の30日前（2026-12-31 ごろ）に1回だけ。
  - **ムームードメインの管理画面の「ドメイン一覧」で、契約期間が1年延びたことを見る**（今回は 2027/01/30 まで → 2028/01/30 まで）。
    一覧は、左のメニューの「ドメイン管理」か「ドメイン操作」の中にある。「自動更新中」の表示だけでは決めない。
    支払いが通った日には「自動更新が完了しました」という件名のメールも来る。よく似た偽のメールがあるので、それだけでは決めず、リンクも開かない。
  - **公開の登録情報の日付は、証拠にしない。** 期限を過ぎると、支払いが無くても1年延びる。
  - 失敗すると自動更新が外れ、カードを直しても払われない。「各種お支払い」>「ドメイン支払い」から、すぐに手で払う。
    **遅くとも、期限の前の平日まで**（2027-01-30 は土曜。銀行振込は土日に確認されない）。
    規約の手続きの期限は10日前（1/20）。公式の案内では、それを過ぎても期限の前なら払える。
    期限を過ぎても、30日以内なら同じ画面から更新できる。回復手数料がかかることがある。
  - 確かめたら、見た日を `domain-renewal` の行の `auto_renew_confirmed_at` に書く（同じ名前の欄が Apple の行にもある。そちらに書いても止まらない）。
    `renew-apple-domain` のメールは Apple と共通で、**両方済むと**次の朝の回で止まる。
    まだ来るなら、Apple が残っていないかを先に見る。手で払って `auto_renew_confirmed` を false に直したときは、
    この日付では止まらない。下の `--write` で `next_due` が翌年になると止まる。
  - 期限の日付は `node scripts/check-domain-expiry.mjs --write` で書く。期限の日からは `--paid-confirmed` も付ける（付けないと書かれない）。
    ターミナルが使えないときや、登録情報の日付が動かないときは、画面で見た日付を手で書く。**手で書くのは期限の翌日から。**
    先に書くと、登録情報が動くまで、週次の取り込みが元の日付へ戻す。
- `corporate-tax`・`consumption-tax`・`social-insurance`・`legal-record-statutory`: 税理士か自分の控えで、提出済みかを確かめる。
  - `next_due` は**期限の日の朝9時を過ぎてから**翌年の同じ日付にする。**前倒しで変えると、かえって落ちる。**
    行や検査の文に「手で書き換えない」とあるが、書く道具は無い。検査が「導出 2028-01-31」のように出した日付を、そのまま書く。
  - `social-insurance`（算定基礎届。毎年7月1日〜10日）は、税理士ではなく自分で出す。
  - `legal-record-statutory`（法定調書）: 令和8年分（2027年1月に出す分）から、給与の源泉徴収票は、市区町村へ給与支払報告書を出せば
    税務署へ出したとみなされる。ほかに出す物（報酬の支払調書など）が無ければ合計表も要らず、e-Tax の受信通知も来ない。
    **税理士が「提出不要」と答えたときも、済みとして日付を進める。**
    法律上の期限は 2027-02-01（月）だが、検査は 1/31（日）の朝9時から落ちる。税理士には、その前の平日までに聞いておく。
    `deadlines` のメールは 1/29 から来るが、この行は 1/31 の朝9時までは何もしなくてよい
    （Apple の行と 4-6 は先に済ませる。ドメインは、支払いの確認だけ先に済ませる。日付は、`--write` で書ければ先に、
    手で書くなら 1/31 になってから、この行と同じ PR で直す）。
- 「**改定で戻されたまま 14 日を過ぎた**」と出たとき: 週次の取り込み（4-9）が、その会社の規約の変更を見つけて、前の判定を消した。
  取り込んだ日から15日目の朝9時に落ちる。`contract_review` のその会社の行の `source` を開いて読み、`unreviewed` の項目
  （`liability_cap` 責任の上限・`ip` 作った物の権利・`personal_data` 個人情報・`governing_law` 準拠法）を `ok` か `risk` にし、
  `reviewed_at` を読んだ日に変えて `"reviewed_by": "human"` を足す。`risk` があれば `"risk_note": "何が困るか"` も足す。
  前の判定と理由は、ファイルの「History」で、`reset_at` の日より前の版を開くと見られる。
  **読まずに書かない。** 5 の1回をここに使ってもよい。

### 4-4. App Store の表示

準備と PR の作り方は、3 の「ターミナルで直すとき」。

1. `node scripts/check-store-facts.mjs --net --write` を動かし、出た文を見る。
   - 「取得できなかった」: 何も変わっていない。日付は変えず、少し待って、もう一度動かす。
   - 「台帳を更新した」: 評価か版が変わった。日付も入ったので、そのまま 2 へ。
   - 「ずれなし」: **日付は進んでいない。**[data/site-constants.json](../../data/site-constants.json) の `ratingNote` と `appVersionNote` の中の
     日付を今日に変える（もう今日になっていれば、そのまま）。
   - その下の「公開表示: 問題」は、直す前の日付の話。「評価」「評価件数」「公開バージョン」の行は気にしない。
     「**月額**」「**年額**」の行があれば、App Store Connect で月額と年額（円・ドル）を見て、同じなら `priceNote` の中の日付を、見た日に変える。
     違っていたら、日付だけを変えずに AI が使える日を待つ（多くのページに書いてある）。
2. 日付を直し終えてから、下を上から順に動かす（全部で3〜7分）。**1 をもう一度動かした日も、3つとも動かす。**

   ```
   node scripts/sync_constants.js --write
   python3 scripts/build_site_translations.py --write
   python3 scripts/generate_sitemap.py
   ```

3. `node scripts/check-store-facts.mjs --check` で「問題なし」と出たら、PR を作る。
   評価か版が変わった回は、100以上のファイルが変わる。それで正しい。**その日のうちに「Merged」まで進める。**
   サイトマップに今日の日付が入るので、次の日になると落ちる。落ちたら、新しいブランチで 1 からやり直す。

### 4-5. アプリの版の記録

**たいていは、人だけでは通らない。** 30日の間に新しい版が出ていると、`/autopilot/` の数字と8言語の訳も直すことになる
（2026-12 までの4回は、どれもそうだった）。**AI を使えるうちに、5 で一緒に頼む。** 使えないときは、下で新しい版が無いかを確かめる。

準備と PR の作り方は、3 の「ターミナルで直すとき」。

1. simplememo-ios を、このリポジトリの**隣**に、全部の履歴つきで置く。
   - 無いとき: `git clone https://github.com/simplememofast/simplememo-ios.git ../simplememo-ios`
   - もうあるとき: `git -C ../simplememo-ios switch main && git -C ../simplememo-ios pull --ff-only --tags`。
     **古いままでもエラーは出ず、記録の欠けた物ができる。**
2. `node scripts/app-releases.mjs --write`（1分ほど）、続けて `node scripts/check-autopilot-page.mjs --as-stamped`。
3. 「台帳の値と一致」と出れば、PR を作る。「台帳と食い違い」と出たら、新しい版が増えている。PR を作っても公開されないので、
   `git restore .` で変更を捨て、5 で頼む。

### 4-6. 予備の仕組みの写し

準備と PR の作り方は、3 の「ターミナルで直すとき」。

1. simplememo-ios と simplememo-api を、このリポジトリの隣に置く。もうあるときは、両方を最新にする（やり方は 4-5 の1と同じ）。
   **古いままだと、古い中身に今日の日付が付き、検査も通ってしまう。**
2. `node scripts/check-degradation.mjs --sync` を動かし、変わったファイルで PR を作る。

### 4-7. リンクの保留の期限

[data/link-gate-deferrals.json](../../data/link-gate-deferrals.json) の `until` の翌日0時に落ちる。`reason` に、何を待っているかが書いてある。

- 待っている物がまだ終わっていなければ、`until` を2週間以内で延ばし、`reason` の終わりに「いつ・何を見て・なぜまだか」を足す。
- 終わっていれば、リンクを足して行を消す。多くのページが変わるので、人だけなら上の延長にとどめる。
- **`experiments.json` の実験だけを「終わり」にしない。** その瞬間に保留が切れて落ちる。

### 4-8. 鍵の期限

`expires_at` の**8日前の朝9時**に落ちる（6月19日なら6月11日）。どの鍵かは、赤い段の上のほうの「期限切れ間近」に出る。
[data/credential-expiry.json](../../data/credential-expiry.json) のその行の `renewal` のとおりに更新し、`expires_at` を新しい期限にする。

GitHub の `GH_PAT` は、右上の自分の画像 > Settings > Developer settings > Personal access tokens > Fine-grained tokens の「Generate new token」で**新しく**作る
（「Regenerate」は使わない）。対象はこのリポジトリだけ、権限は Contents と Pull requests の読み書き。
[リポジトリの secret](https://github.com/simplememofast/simplememo/settings/secrets/actions) の `GH_PAT` を入れ替え、次の Autopilot Act の PR で検証が動いたのを見てから、古い鍵を消す。**鍵の値はファイルにも Issue にも書かない。**

`article_route_publish_token`（記事を自動で公開する経路の鍵）も、GitHub の同じ画面で、同じ対象・同じ権限で新しく作る。
入れ替えるのは GitHub の secret ではなく、Cloudflare の「Workers & Pages」>「simplememo-article」の設定にある `PUBLISH_TOKEN`。
確かめ方も違う。Autopilot Act はこの鍵を使わないので、次の記事の PR（`claude/article-` で始まるブランチ）ができたのを見てから、古い鍵を消す。

### 4-9. 検索・売上のデータが届かない

検索は、[growth/data/gsc](../../growth/data/gsc/) の一番新しい日付から10日目の朝9時に赤くなる。売上は、[data/revenue-series.json](../../data/revenue-series.json) の `source_generated_at`（日本時間は9時間あと）から丸5日たつと赤くなる。

- 検索: PR の一覧で `claude/seo-weekly-snapshot` の PR を開く。「Intent axes」で赤いとき、ページの名前は PR のログには出ない。
  Actions の [SEO Daily (BigQuery)](https://github.com/simplememofast/simplememo/actions/workflows/seo-daily.yml) の今朝の回 → `measure` →
  「Ingest snapshot of record」を開き、「宣言まわりの問題」の下を読む。
  - 「未宣言」のページは、`data/relevance-undecided.json` の `pages` に
    `{ "page": "/en/blog/…", "reason": "誰が何を探しているか、まだ分からない理由" }` を足す。「もう未宣言ではない」のページは、行を消す。
  - **3 と違い、新しい枝は作らない。** 左上の枝を `main` から `claude/seo-weekly-snapshot` に切り替えてからファイルを開き、
    「Commit directly to the `claude/seo-weekly-snapshot` branch」を選ぶ。
  - この枝は、取り込まれるまで毎朝6時すぎに作り直され、直した分も消える。その日のうちに「Merged」まで見る。
- 売上: 公開側の写しの同期（普段は AI の定期作業）か、simplememo-ios の売上の取得が止まっている。新しい写しが入るまで赤いままで、サイトの公開は止まらない。

## 5. AI を1回だけ使えるなら

**`check-vendors.mjs`（使っているサービスの条件の見直し）に使う。**
検査は、22社あまりについて4つの観点の判断と証拠の文書を求め、判断した者が AI であることも見ている。
人の判断で代えるには検査の決まりを変える必要があり、オーナーの承認が要る。
**日付だけを変えない。** 検査はそれを見分けられず、通ってしまう。見直していないのに「見直した」という公開の記録になる。

頼み方: 「`docs/vendor-operating-review-renewal-` の一番新しい文書と同じやり方で、業者の運用審査を更新して。
同じ PR で、隣の simplememo-ios を最新にしてから `node scripts/app-releases.mjs --write` を動かし、`/autopilot/` の数字と訳も合わせて（前の例は #2682）。
コミットに `Co-Authored-By` の行は付けないで。PR が「Merged」になるまで見届けて」。
2つは同じ頃に期限が来る。片方だけだと、もう片方で落ちて公開されない。
期限は [data/vendor-operating-review.json](../../data/vendor-operating-review.json) の `valid_until` の翌朝9時。
作った日から最長32日なので、**枠があるうちに早めに行ってよい。**

## 6. いまの期限（2026-12-24 に時計を進めて確かめた）

| 落ちる時刻（JST） | 検査 | 手順 |
| --- | --- | --- |
| 2027-01-02 9:00 | `check-mentions.mjs`（以後、記録から11日目の9:00） | 4-1 |
| 2027-01-14 0:00 | `check-pr-release-ledger.mjs` | 4-2 |
| 2027-01-21 0:00 | `seo-check.js`（`/obsidian/` のハブ） | 4-7 |
| 2027-01-23 9:00 | `app-releases.mjs` と `check-vendors.mjs` | 4-5、5 |
| 2027-01-31 9:00 | `check-corporate.mjs`（Apple・ドメイン・法定調書。**Apple は 1/29 で切れるので、1/28 までに払う**）と `check-degradation.mjs` | 4-3、4-6 |
| 2027-02-04 9:00 | `check-store-facts.mjs` | 4-4 |
| 2027-03-15 9:00 | `check-expiry.mjs`（記事の公開に使う鍵 `article_route_publish_token`） | 4-8 |
| 2027-03-22 9:00 | `check-store-facts.mjs`（価格） | 4-4 |
| 2027-04-30 9:00 | `check-corporate.mjs`（法人税・消費税） | 4-3 |
| 2027-06-11 9:00 | `check-expiry.mjs`（`GH_PAT`） | 4-8 |
| 2027-07-10 9:00 | `check-corporate.mjs`（社会保険） | 4-3 |

この表は書いた日の値で、更新すると先へ動く。いまの期限は1の Issue で見る。
