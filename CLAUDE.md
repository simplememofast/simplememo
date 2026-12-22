# SimpleMemo - Development Guide

## プロダクトビジョン（訴求を変える前に必ず読む）

**`../simplememo-ios/docs/VISION.md` — Capture OS。**
（GitHub: https://github.com/simplememofast/simplememo-ios/blob/main/docs/VISION.md）

このサイトは市場での名乗り方そのものなので、ページを足す・キャッチコピーを変える・
比較表を書くときは設計に入る前に読むこと。特に効くのは次の3点。

- **市場定義**（VISION §1）。狙うのは `Quick Capture App`（Captio / Drafts /
  Apple Notes と並べられる枠）ではなく **Universal Personal Capture Layer**。
  Obsidian も Notion も Reminders も競合ではなく Destination として書く。
- **AIを前面に出さない**（VISION §0）。売り文句は「AIが賢い」ではなく
  **「何も整理しなくても、思いついたことが正しい場所に残っている」**。
- **競争軸の移り先**（VISION §10）。起動0.4秒などの速度は引き続き資産だが、
  その先の軸は「何秒で保存できるか」ではなく
  **「保存について何回考えなければならないか」**（Zero-decision Capture Rate）。
  ただし **Zero-decision の数値はまだ実測が無い**。実測が出るまでサイトに数値を書かない
  （速度の実測値と同じ基準で扱う）。

## 対外的な名乗り（外部へ何か送る前に必ず読む）

**このリポジトリは public。開発者個人の実名を、コード・文書・コミットメッセージ・
PR本文・そして外部へ送る本文のどこにも書かない。**

対外的に使ってよいのは次の3つだけ。

| 用途 | 使う表記 |
| --- | --- |
| 送信者名・署名・本文の名乗り | `SimpleMemo Developer`（日本語なら「シンプルメモ開発者」） |
| 個人名の記入が必須の欄だけ | `AI ATAKA` |
| 会社名 | 株式会社ユリカ / YURIKA, K.K. |

返信先は `support@simplememofast.com`。詳細は私有の identity policy が正本で、
ここはその要約。**迷ったら送らずに人に確認する。**

対象は、問い合わせフォーム・掲載依頼・プレスリリース・寄稿提案・レビュー依頼・
awesome系リストのPR本文・外部サービスのプロフィール欄など、**社外の人が読む全て**。

**送信直前に、送信者欄・本文・署名・引用・添付名・画像を読み戻して照合すること。**
フォームは入力と送信が一瞬なので、書いた直後の自分の文面を信用しない。

> 2026-09-22、この規則を読まずに4媒体へ実名入りで送信した。送信済みは取り消せない。
> 経緯は `docs/seo/directory-registration-2026-09.md` §5.8。
> 規則が私有 Runbook と下書き文書にしか無く、ここに無かったことが直接の原因。

### 新しい種類の対外送信は、錠前ができるまで始めない（2026-09-24 オーナー判断）

- AI（Claude・Codex・Cowork のセッション、定期タスク）は、**これまでに実行したことの無い種類の
  対外送信**（新しい媒体への掲載依頼・フォーム送信・寄稿応募・プロフィール変更・新しい宛先への
  メール）を始めない。解けるのは、送信ツールの手前で送信者欄・署名を名前一覧と**機械で照合する錠前**が
  できたとき（名前一覧はリポジトリの外に置く）。
- 既存の自動送信（App Store レビューへの自動返信・X の定期投稿・下書き10のプレス配信委任など）は
  この規則では止めない。止めるかどうかは、経路の棚卸しを見てオーナーが1つずつ決める。
- **止める方向の規則なので、例外は人が名指しで出す。**迷ったら送らない。
- 経緯は 2026-09-24 のオーナー判断（L4-03）。対外送信の経路の棚卸しは、錠前ができるまで弱点の一覧に
  なるので公開リポジトリに置かず、オーナーが非公開で持つ。

## Deployment

- Cloudflare Pagesでホスティング (https://simplememofast.com)
- **mainブランチへのpushで自動デプロイ**される
- `claude/`ブランチのPRは、**SEO Validation が成功したときだけ**自動マージされる

## Workflow

1. `claude/`プレフィックスのブランチで作業する
2. 変更をコミットしてpushする
3. PRを作成する
4. SEO Validation が通ると auto-merge がマージする
5. Cloudflare Pagesが自動でデプロイする

### 自動マージの挙動（.github/workflows/auto-merge.yml）

経緯と実測は `docs/ops/auto-merge.md`。

- main へのマージ＝本番デプロイ。SEO Validation が `success` の、**検証済みの SHA だけ**を squash でマージする。
- **draft の PR は対象外。**保留するときは draft にする。Ready にすると検証がやり直され、成功したらマージされる。
- 緑になった後の push は拾われず、ブランチに取り残されることがある。続けて push したら、**マージされたかを内容で
  確かめる**（squash なので `git merge-base --is-ancestor` では分からない）。取り残しは新しい PR で出す。
- **無人の自律運転ブランチ `claude/obsidian-auto-<YYYYMMDD>` は、台帳だけの PR を除いてオーナーの承認待ち**
  （Environment `autopilot-approval`）。承認は検証と同じ JST の日のうちに。日をまたいだら生成物を作り直して push し直す。
  `autopilot-runs.json` と `autopilot-cost.json` は中身も見て、決まった追記・補完の形でないとき・読めないときも承認待ち。
  required reviewer に simplememofast がいなければマージしない。判定は `scripts/autopilot-approval-check.mjs` と
  `scripts/lib/ledger-append-only.mjs`。
- **ワークフローのファイルを触る PR が 403 で止まったら（ラベル `needs-main-sync`）、main を取り込んで push し直す。**
  head のそのファイルの blob がマージ結果と同じでないと拒まれる、という読み（GitHub の仕様としては未確認）。
  **反証条件:** head が main を全部含んでもなお 403 なら、この読みは外れている。
- 開いたままの PR を見たら、ラベルと auto-merge.yml の run の `failure` の両方を見る。
- `auto-merge.yml` 自体の変更は、main に入って初めて効く。
- マージ後に main の push run が無いのは設計どおり（`GITHUB_TOKEN` のマージは run を起こさない。IndexNow は auto-merge が
  送る）。**run が無いことを故障の証拠にしない。**

## 暦だけで落ちる検査

期限を持つ検査は、誰も何も変えなくても落ちる。経緯と実測は `docs/ops/clock-driven-checks.md`。

- **open PR が全部同じ検査で落ちていたら、まず main を疑う。**落ちた時刻ではなく、**落ちた段**で切り分ける。
- **Issue `ops/date-lookahead` が開いていたら、期限の前に直す**（`date-lookahead.yml` が毎日、時計を7日先にずらして測る）。
  このジョブが赤いのは「測れなかった」で、期限が無いという意味ではない。Issue の「本物の時計でも落ちた検査」に
  `viewport-pool-browser.test.mjs` が出るのは平常。`if:` つきの段は測っていない。
- **期限のある検査を `data/date-lookahead.json` の `known_artifacts` に入れない。**その期限が誰にも見えなくなる。
- 1本だけ確かめる: `faketime '2026-11-15 00:30:00' node scripts/check-content-graph.mjs`（時刻は UTC で渡す）。
- 運用のパス（`scripts/lib/routine-ci-scope.mjs` の一覧）を変える PR は、運転台帳と観測の鮮度も公開条件になる
  （どの PR で何が要るかは `docs/routine-ci-scope.md`）。

### /autopilot/ の自律スコアは日付で動く

- 全 PR は `check-autopilot-page.mjs --as-stamped`（ページの `data-decision-date` の日付で計算する）。今日の値かを見る
  `--check` は、運用のパスかこのページ・検査器・スコア・公開器を触る PR と、main・日次の routine-health だけ。
  古いかどうかは、まず routine-health の「Autopilot page freshness health」を見る。
- **数字を手で置き換えない。**次の3つを**この順に**回し、同じコミットに入れる:
  `node scripts/decision-monitor.mjs --publish-report` → `python3 scripts/build_site_translations.py --write` →
  `python3 scripts/generate_sitemap.py`。
- **生成器のテンプレートに無い文言を、ページへ手で足さない。**次の run で消える。足すなら `decision-monitor.mjs` の側。
- Decision Monitor は、自分の公開 PR が開いているあいだ止まる。draft 以外が6時間を超えると run が赤になる。閉じるのは
  人かセッション。**閉じる前に落ちた段を確かめ、日付の検査なら先に main を直す。**
- 日次の Act の PR が先に入って同じ行でぶつかったら（dirty）、閉じて Monitor に main から作り直させる。`main advanced` で
  赤いのは故障ではない（次の run がやり直す）。
- **`Codex/decision-observe-*` を merge で更新しない。rebase で載せ替える。**merge は無関係なページの lastmod を動かし、
  Monitor が落ちるようになる。

### sitemap の lastmod

- ページを変えたら、翻訳 → サイトマップの順に作り直す（訳がサイトマップの日付の元になる）。
- JST 0時をまたいで日付が食い違ったら、**マージ参照（`refs/pull/<番号>/merge`）の上で** `generate_sitemap.py` を回し、
  その出力を採用する。

## PageSpeed と TBT

経緯と実測は `docs/perf/pagespeed-history.md`。

- **TBT の予算 200 ms を上げて緑にしない。**判定は自サイトの分（`TBT − 0.5 × Google タグの impact` の中央値）。impact の表が
  読めない回は何も引かない。計測機の速さ（benchmarkIndex）は判定に入れない。
- Google タグの重さの指数が 1200 を超えたとき・量れないときは、日次の回だけ落ちる（見張り。水準はオーナーが決める）。
- 本番の TBT はほぼ Google タグの評価で出来ていて、CSS や自サイトのスクリプトを削ってもほとんど動かない。**計測を外して
  点を上げない。**GA4 の読み込み方を変えること・計測を較正することはオーナー判断。
- **手元の Lighthouse では本番の TBT は測れない**（タグは本番のホスト名でだけ動く）。Cloudflare のコミット別 preview URL か、
  日次監査の点を並べて比べる。
- Lighthouse の版を上げるときは、0.5 の係数を読み直す。
- 日次 cron は数時間遅れて届く（実測で2時間40分〜5時間半）。遅れを故障と読まない。比べる相手は**同じ頻度の** cron にする。
- **原因を書く前に測る。**時期が重なること・辻褄が合うことを、原因の証明に使わない（ここで何度も誤読した形）。

### 自動マージの挙動（.github/workflows/auto-merge.yml）

mainへのマージ＝本番デプロイなので、検証を通ったコミットだけが出荷される
ように組んである。以下は意図的な設計。

- **CI完了を待つ** — SEO Validation の `workflow_run` で発火し、
  `conclusion == 'success'` のときだけマージする。
  （旧実装は `pull_request` で発火して即マージしており、検証結果を
  一切待たずに本番へ出ていた）
- **検証済みSHAだけをマージ** — `pulls.merge` に `sha` を渡している。
  検証後にpushした場合はマージされず、そのpushが起こす次の検証が拾う。
  **ただし「次の検証が拾う」は、そのPRがまだ開いているときだけ成り立つ。**
  2026-09-04、PR #851 で実際に外れた —— 検証が緑になった瞬間に auto-merge が
  検証済みSHAをマージしてPRを閉じ、**その後にpushした1コミットが拾われないまま
  ブランチに取り残された。**マージ済みPRは再利用できないので、
  取り残しは新しいPR（#852）を立て直すしかない。
  **短い間隔で2回pushすると、この競合に当たる。**同じPRへ追加pushしたときは、
  **マージされたかを内容で確かめること** —— auto-merge は squash なので、
  コミットIDの祖先判定（`git merge-base --is-ancestor`）では確かめられない。
- **draft PR は対象外** — 出荷を保留したいときは draft にしておけばよい。
  Ready にすると、次の検証成功時にマージされる。
- **無人の自律運転ブランチ（`claude/obsidian-auto-<YYYYMMDD>`）は、台帳以外を変えるならオーナーの承認待ち**
  （2026-10-20 オーナー判断・セキュリティ監査 F2/F3）—— 台帳（`data/autopilot-status.json`・
  `data/autopilot-runs.json`・`data/autopilot-cost.json`・`docs/obsidian/AUTOPILOT_LOG.md`・
  新しく足した `data/decision-intents|decision-rejections/*.json`）だけの PR はこれまでどおり自動マージ。
  それ以外（ページ・スクリプト・/autopilot/ と翻訳・sitemap の生成物も含む）は PR を開いたまま
  `autopilot:owner-approval` を付け、同じ run の `merge-after-approval` ジョブが Environment
  `autopilot-approval` の承認を待つ。承認すると、検証済みの SHA・ファイル一覧・名義を確かめ直して
  同じ squash でマージする。Environment に simplememofast の required reviewer が無ければマージしない。
  **承認は検証と同じ JST の日のうちに** —— 日をまたぐと sitemap の lastmod（squash の JST 日付）が
  ずれるので、ジョブはマージせず、生成物を作り直して push し直す必要がある。判定は
  `scripts/autopilot-approval-check.mjs`。ほかのブランチ（オーナーのセッション、Act の
  `claude/autopilot-act-*`、`Codex/*` など）の自動マージは変わらない。
  **封じ込めと予算を決める2つの台帳（`autopilot-runs.json`・`autopilot-cost.json`）は、
  ファイル名だけでなく中身も見る**（2026-10-26 オーナー判断）。マージの土台と検証済みの head を
  API で読み比べ、Runbook どおりの形（runs は当日の1行の追記で `repair_of` なし、cost は §5-3 の形の
  行の追記（`cap_review`・`cost_expectation` なし）と欠けた結果の補完）でなければ、台帳だけの PR でも
  承認待ちにする。読めないときも承認待ち。
  publish ジョブもモデルのコミットに同じ規則を当て、外れたら `rejected_ledger_<理由>` で何も
  公開しない。規則は `scripts/lib/ledger-append-only.mjs`。
- **ワークフローファイルを触る PR は、head の blob がマージ結果の blob と一致しないと
  マージできない（読み。GitHubの仕様としては未確認）** —— 2026-09-05、PR #938
  （`seo-check.yml` に2行追加）で auto-merge が2回 `403 refusing to allow a GitHub App
  to create or update workflow .github/workflows/seo-check.yml without workflows
  permission` を返した。main へ rebase して押し直したら**同じ内容がそのまま通った**。
  `seo-check.yml` の blob を測ると、効いている変数が1つに絞れる:

        403時   head 80c1eb8 = 563edd3   main 067ddcd = 19350bc   squashの結果 = 9e14cea
        成功時  head dab0e07 = 9e14cea   main 562e52d = 19350bc   squashの結果 = 9e14cea

  **書かれる内容は両方とも 9e14cea で、1バイトも違わない。**違うのは
  **head のコミットがその blob を既に持っているかどうか**だけ。403 の側では head が
  563edd3 で、GITHUB_TOKEN（`workflows` 権限なし）が3-wayマージで**新しく作った内容を
  書く**形になる。rebase 後は head の blob がそのまま採用されるので、App は何も
  authoring していない。**これが discriminator だと読んでいる。**

  **最初はここに「squash が作る 3-way マージ後の内容（どのコミットにも無い新しい内容）を
  書こうとして拒まれる」と書いた。測ったら誤り。**内容は新しくない —— 20分後に
  同じ 9e14cea が問題なく書かれている。**「新しい内容だから」で説明していたら、
  次に同じ形が来たとき『内容は同じだから通るはず』と読み違える。**
  このファイルは 08-26 と 08-27 にも同じ種類の誤り（辻褄が合うことを原因の証明に使う）を
  している。**推測を書く前に blob を測る。**

  交絡は潰してある: 403 とマージの間に #939 / #940 が main に入ったが、どちらも
  ワークフローを触っていない（`seo-check.yml` の blob は 067ddcd → 562e52d で 19350bc の
  まま）。それでも**各条件1データ点ずつ**で、GitHub の仕様を読んで確かめたわけではない。

  **直し方:** main を取り込んで押し直す（rebase でも merge でもよい）。head の
  ワークフローファイルがマージ結果と同一になれば、次の検証成功で auto-merge が拾う。
  **反証条件:** 同一にしてもなお 403 なら、この読みは外れている。
  **この 403 は、もとは PR 側に何も出なかった**（PR は `mergeable_state: clean` のまま
  open で残り、チェックは全部緑に見える）。今は auto-merge がその PR に `needs-main-sync` を
  付ける（下の段落）。ただし反証条件に当たったとき・main と比べられないとき・ラベルを付けられ
  なかったときは run が落ちるので、**開いたままの PR を見たら、ラベルと auto-merge.yml の run
  一覧の `failure` の両方を見る。**

  **2026-10-26 に同じ形で再現した（#2179）。**head の `obsidian-autopilot.yml` は
  2e109ff、squash の結果は 3b635d8 で、403 が2回。PR の土台（45cd6fd）より後に
  #2175 が同じファイルを変えていた。それまでに GITHUB_TOKEN でマージできた、
  ワークフローを触る PR（#2132・#2156・#2163・#2175）は、どれも head とマージ結果の
  blob が同一だった。**この読みと矛盾するデータ点はまだ無い**（GitHub の仕様としては
  未確認のまま）。最初は「同じ日に #2175 が Actions の版を上げたから」と読んで誤った
  —— 時期が重なることを原因の証明に使った。**ここでも、推測を書く前に blob を測る。**

  **2026-10-27 の点検で、リポジトリ全体を数え直した。**auto-merge の run がこの 403 で
  落ちたのは 08-26 から 10-26 までに 20 回（10 本の PR、11 個の head）で、どれも head の blob と
  squash の結果の blob が違った。GITHUB_TOKEN でマージされた、ワークフローを触る PR（211 本、
  279 ファイルの変更）は、どれも head と結果の blob が同一だった。#647（08-26）は #938 と同じ
  形の2つ目の例で、403 のとき head は 4992cea・結果は 3fdb79a、main を取り込んで 3fdb79a を
  持った head が4分後にマージされた。#1753（09-30）は土台より後に main が同じファイルを変えて
  いたのに、head と結果が同じ 74a16ae で、そのままマージされた —— **main より古いこと自体は
  条件ではない。**（件数は点検が数えた。#647 と #1753 は blob を測り直した。）ただし「head が
  結果の blob を持たない」と「どのコミットもその blob を持たない」は、このデータでは区別
  できない（11 回とも、結果の blob が最初に現れたのは 403 の後）。

  auto-merge はこの 403 を受けると、その PR に `needs-main-sync` を付けて要約を書き、
  run は落とさずに終える。マージできたときにラベルを外す。次のときは run を落とす:
  head が main を全部含む（`behind_by` が 0。squash の結果が head と同じになる）のに 403
  —— **反証条件に当たった**。main と比べられない。ラベルを付けられない。それ以外の
  失敗も今までどおり落とす。

`workflow_run` で起動するワークフローは常にデフォルトブランチの定義が
使われるため、auto-merge.yml 自体を変更した場合、その変更はmainに
マージされて初めて有効になる。


## 日付の先読み — 暦だけで落ちる検査を、落ちる前に見つける（2026-11-10）

SEO Validation の検査のいくつかは**期限**を持つ（リンクゲートの保留の until、言及ウォッチの鮮度、
App Store 表示の確認日など）。期限は誰もコミットしなくても過ぎ、過ぎた瞬間に main も全PRも同じ検査で
落ちる。**原因がどのPRにも出ない。**

2026-11-09 0時（JST）、保留7行（until 11-08）が失効して全PRが落ち、Decision Monitor の公開PR
#2281 がそこで落ちて39時間詰まった（前日までは緑。#2284 で復旧）。11-10 に時計をずらして測ると、
7日以内に同じ形が3件あった（11-15 00:00 /obsidian/ ハブの保留、11-15 09:00 言及ウォッチ、
11-17 09:00 App Store 表示）。

**いまは `.github/workflows/date-lookahead.yml` が毎日（04:23 JST）測る。**時計を7日先にずらして
SEO Validation の検査を回し（libfaketime）、いまは通るのに先では落ちる検査を、最初に落ちる時刻つきで
Issue（label `ops/date-lookahead`）に出す。`scripts/health-intake.mjs` がそれをアクション台帳へ運ぶ。

- **Issue が開いていたら、期限の前に直す。**出ているのは「いまのデータのまま日付だけ進めたら落ちる」
  という予告で、直し方は検査ごとに違う（保留ならリンクを足すか新しい根拠で延長、定点観測なら実施、
  確認日なら実物と突き合わせて台帳を更新）。期限が無くなれば、次の回が Issue を閉じる
- **手元で測る**: `sudo apt-get install -y faketime` のあと `node scripts/date-lookahead.mjs --run`
  （検査を1周するので15〜25分）。1本だけ確かめるなら
  `faketime '2026-11-15 00:30:00' node scripts/check-content-graph.mjs`（時刻は UTC で渡す）
- **ジョブが赤いときは「測れなかった」**（faketime が入らない・導出が壊れた等）。期限が無いという
  意味ではない。Issue はその回は触らない
- **Issue の「この先読みのジョブの中では、本物の時計でも落ちた検査」は、main が赤いという意味ではない。**
  先読みのジョブはブラウザ（playwright-core）を入れないので、`viewport-pool-browser.test.mjs` は
  毎回その行に出る（その検査は CI=true のとき playwright-core を要る。日付の期限は無い）。
  その行に見慣れない検査が増えたら、main の日次検証でその検査が落ちていないかを見る
- **実ランナーの初回（2026-11-11 00:32 JST、run 42845301207）**: 248本を20分で回し、期限4件
  （11-15 00:30 JST の `seo-check.js` と `check-content-graph.mjs`、11-17 09:30 JST の
  `check-store-facts.mjs --check` と `check-generators.mjs --run`）を、同じ main を手元で測った結果と
  同じ時刻で出した。CI だけで出る時計ずらしの副作用は無かった（除外は台帳の1件のまま）
- **初回の定期実行（2026-11-11）**: 公称 04:23 JST に対し、起動は 09:06 JST（4時間43分遅れ）。同じ朝に
  #2292 で期限2件（/obsidian/ ハブの保留・App Store 表示の確認日）を消し、そのあとの回が Issue #2297 を
  閉じた（09:41 JST）。**Issue の作成・更新・クローズの3経路とも、実ランナーで確かめた**
- **時計ずらしの副作用で落ちる検査**は `data/date-lookahead.json` の `known_artifacts` に理由つきで
  名指しする（子プロセスを環境変数を絞って起動する自己テストは、親だけ時計が進む）。
  **期限のある検査をここへ入れると、その期限は誰にも見えなくなる**
- **見ないもの**: `if:` つきの段（運転台帳の当日行など、データが毎日入る前提の検査）。
  固定したデータで日付だけ進めると必ず落ちるので、先読みの対象にしていない

## /autopilot/ の自律スコアは日付で動く（2026-09-19）

> **【2026-10-27 提案、同日オーナー承認（選択肢「Claudeにマージを任せる」）】**
> main に `scripts/lib/routine-ci-scope.mjs` の `AUTOPILOT_PAGE_PATHS` があれば、この変更は入っている。
> そのとき全PRは `check-autopilot-page.mjs --as-stamped` で照合する。自律スコアはページの
> `data-decision-date` の日付で計算するので、**暦が進むだけでは落ちない。**
> 今日の値かどうか（`--check`）を公開条件にするのは、運用に触るPR（日次の Act PR）と、
> `/autopilot/` のページ・検査器・スコア・公開器に触るPRだけ。main と日次は routine-health で
> `--check` を回し、古ければ赤くなる。
> 以下は導入前の記録。**「全PRが同じ6件で落ちる」は、この変更が無い main でだけ起きる。**
> 変更が入った main では、まず routine-health の「Autopilot page freshness health」を見る。

**公開ページを1日更新しないと、main も全PRも同じ6件で落ちる。**
PR側の変更が無関係でも落ちるので、原因がPRに出ない。

`/autopilot/` §5 のスコアは `scripts/autonomy-score.mjs` が `todayJst()` 基準で計算する。
**同じデータのまま日付だけ変えると値が動く**（実測）:

    09-16 47.65   09-17 48.23   09-18 48.48   09-19 48.09   09-20 47.60

`scripts/check-autopilot-page.mjs` は `autonomyScore(loadScoreContext())`＝**今日**の値と
ページの数字を突き合わせる。**ページの `data-decision-date` は見ていない。**
だから JST の日付が変わった瞬間にページは「古い」判定になる。

2026-09-18T15:00Z（JST 09-19 00:00）以降、main（`3bd3c5b`）と open PR 5本が全滅した。
PR #1459 のCI失敗もこれで、**中身は無関係**（main と #1459 のマージツリーで検査の出力が
バイト単位で一致することを確認した）。

### 直すはずの自動機構が、PRを1本開いたままにしていたせいで止まっていた

`scripts/decision-monitor.mjs` の `--apply` は冒頭でこれを通る:

    const pending = pendingPublication();
    if (pending.length) { …'waiting_for_publication'… ; return; }

head が `Codex/decision-observe-*` の open PR が**1本でもある**と、`publishReport()` に
到達しない。PR #1430 が 2026-09-16 から開きっぱなしで、15分毎の run が **4.7秒で return**
し続けていた（run 35406523045）。**その #1430 自身は当日の別検査（`台帳が 2 日書かれていない`）
で落ちてマージできず**、自分で自分を塞いでいた。

**2026-10-30 から、待つのは Monitor 自身の公開 PR だけ**（このリポジトリのブランチから main へ、
`simplememofast` が開いたもの）。フォークや別のアカウントが同じ名前で開いた PR は、番号を
stderr に出して先へ進む。再監査で、外の人が PR を1本開くだけで `--apply` が毎回止まると分かったため。

**open PR が全部同じ6件で落ちていたら、まず main を疑う。**
`node scripts/check-autopilot-page.mjs --check` を main で走らせれば1分で分かる。

### 直し方

**手で数字を置き換えない。**`node scripts/decision-monitor.mjs --publish-report` が正。
成分の本文（出荷◯件・故障◯件・週◯回）も同じ生成器が一緒に書き換えるので、
**点数だけ直すと本文が取り残される。**ページを変えたら
`python3 scripts/build_site_translations.py --write` と `python3 scripts/generate_sitemap.py` を
**この順に**回し、同じコミットに入れる。

**/autopilot/ は 2026-10-08（#2031）から8言語の生成翻訳を持つ。**日本語のページだけを
書き換えた PR は SEO Validation の「All public topics have complete current translations」で
落ちる。2026-10-09〜13 は日次アクチュエータがこれで毎日落ち（#2039 #2041 #2042 #2048 #2050）、
運転台帳と運転表が main に入らないまま main の日次検証が赤だった（Act は #2052 で直した）。
訳はサイトマップの日付の元になるので、訳 → サイトマップの順を崩さない。
Decision Monitor の公開経路も #2054 で訳を持った。**ただし 10/05 の #2004 を8日間待って止まっていた
あいだ、Monitor の run は毎回3秒で緑に終わっていた。**いまは draft 以外の待ちPRが6時間を
超えると run が赤になる（`stalledPublication`）。閉じるのは人かセッションで、Monitor は閉じない。

止まっていたあいだは、夜間の公開も、本番の自動巻き戻しの判断も止まっていた（`pendingPublication` で
return するので、契約の観測ループに入らない）。これはロードマップの B-04（公開キューが1本で、
/autopilot/ の書き手が複数）で、#1430・#1548 に続く3回目の閉塞。**公開 PR が検査で落ちたら、
閉じる前に落ちた段を確かめ、日付の検査なら先に main を直す**（直さずに閉じると、作り直した PR も
同じ段で落ちる）。書き手が複数なので、日次アクチュエータの同期が先に入ると、同じ日の公開 PR が
運転表の同じ行（自律スコアの合計）でぶつかって dirty になることがある。この形は rebase しても
同じ行がぶつかるので、閉じて Monitor に main から作り直させる（2026-10-13、#2056 が先に入って
#2060 を閉じ、Monitor が #2061 を作り直した）。公開の直前に main が進んでいると、Monitor は
`main advanced` で赤く終わり、次の run がやり直す（同じ日に1回あった）。これは故障ではない。

**`Codex/decision-observe-*` を merge で更新しない。**main を merge すると、マージコミットが
first-parent 比較で `/en/`・`/en/blog/`・`/blog/fastest-memo-app-benchmark` など
**無関係ページの `lastmod` まで動かす**（実測: `sitemap-en.xml` が3行）。
`pendingPublication()` の `reportSitemapChange` スコープを外れるので、その形でマージすると
Monitor は15分毎に `unverified scope` で**落ちる** —— 詰まりが「止まる」から「失敗する」に
変わるだけで良くならない。**rebase で載せ替える。**

**生成器のテンプレートに無い文言を、ページへ手で足さない。**2026-09-19、PR #1461 が ep の本文に
分母を足した（「エスカレーション**26件のうち**必要性を判定済みなのは23件」）。
`renderReport()` の `notes.ep` にその分母は無いので、**Monitor が復帰した最初の run で消える。**
残したいなら `scripts/decision-monitor.mjs` 側に入れること（`c.ep.precision.n` に 26 が入っている）。

### 2026-09-24 — 反証条件が満たされた。赤窓は残っていない

**上の節が置いた「窓（15:00Z〜日次同期）は毎晩赤」という読みは外れ。**
5晩ぶんの SEO Validation を数えたら、窓の中で緑に終わった run が並んでいる:

    09-20 15:10Z success   09-21 15:15Z success   09-22 15:07Z success
    （いずれも Codex/decision-observe-* ＝ Monitor 自身のPR）

**Monitor は JST 0時の7〜15分後に走って `publishReport()` を通している。**
PR #1430 を閉じた時点で窓は9時間から十数分に縮んでいて、**構造は残っていなかった。**
9時間という形が成り立っていたのは、Monitor が詰まっていた 09-16〜09-19 の4日間だけ。

**「構造は残っている」と書いたのは、詰まりが解ける前の状態を一般化したから。**
1晩の観測から毎晩の形を推定し、反証条件だけ書いて放置した。
**反証条件を書くのは確かめるまでの仮置きであって、確かめたことにはならない。**

### 境界で落ちるのは、スコアより先に sitemap の lastmod

窓の中の失敗を1件ずつ開いたら、**中身が違った。**09-22 15:22Z（run 35746908253）は
自律スコアではない:

    WRONG LASTMOD sitemap-ja.xml: https://simplememofast.com/: 2026-09-22 -> 2026-09-23
    （/contact・/legal・/en/ 系も同じ。計7件）

**最初はここに「コミット日時の JST 日付から引くので、0時をまたいでコミットを足すと
手元で生成済みの sitemap だけが古くなる。直し方は push 直前にもう一度回すだけ」と
書いた。測ったら誤り。**`scripts/sitemap_lastmod.py` には基準が2つある:

    basis=git_content_change  … そのファイルを変えた first-parent コミットの JST 日付
    basis=unpublished_content … **実行時の today（JST）**（157 / 184 / 199 行）

現在の内容が「最後にそのファイルを触った first-parent コミットの after blob」と
一致しないと後者に落ちる。**後者はコミットに焼かれていない、実行した瞬間の日付。**
だから「押す直前に回す」では直らない —— #1532 のコミットメッセージが切り分けている:

    ブランチ単体で --check   → 2026-09-22 で一致（ページ編集コミットが 09-22 JST）
    refs/pull/1532/merge 上  → 2026-09-23（**CI が実際に見るのはこちら**）

squash 後に main へ載るコミットもその日付になるので **09-23 側が正しい。**
直し方は**マージ参照の上で `generate_sitemap.py` を回し、その出力を採用する。**

**この差は 2026-09-24 には再現できていない**（#1554 の head と
`refs/pull/1554/merge` の両方で `--check` が通る）。境界をまたいでいない日には出ない。
**再現できた条件は #1532 の1件だけで、こちらの手では確かめ直せていない。**

**時刻だけで「窓の赤」とまとめない。**同じ時間帯の 09-23 15:14Z（run 35880089345）は、
日付と無関係なベンダー規約の未確認8社で落ちている。この時間帯は他の鮮度ゲート
（言及ウォッチの10日上限など）も一緒に鳴るので、**落ちた時刻ではなく落ちたステップで
切り分けること。**

### main への push で run が起きないのは、故障ではない

2026-09-19T02:35Z 以降、**全ワークフローを通して main の push run が1本も無い。**
その間に #1478〜#1555 がマージされている。これを「CIが止まった」と読みかけたが、
`auto-merge.yml` の105行目に理由が書いてある —— `GITHUB_TOKEN` によるマージ push は
GitHub の再帰防止でワークフローを発火させない。だから **auto-merge 自身が
IndexNow 通知まで責任を持つ。**設計どおりである。

**ただし補われているのは IndexNow だけ。**PageSpeed Audit / GSC Crawled URL Checks /
Autopilot Health の main push 分は走らない。**PageSpeed は下の節で意図的でないと確かめ、
日次 schedule で戻した（PR #1570）。GSC / Autopilot Health は依然として未確認。**

**run が無いことを故障の証拠にしない。**このファイルが 08-26 / 08-27 / 09-19 と
繰り返している誤りと同じ形で、あと一歩で4回目だった。


### PageSpeed の production browser checks — 09-19 に止まり、09-24 に日次で戻した

上の節の「未確認」を潰した。**5日間走っていなかった。**

`pagespeed-audit.yml` は `paths` 絞り込み（`index.html` / `en/index.html` /
`assets/**` / `scripts/perf/**` / 自分自身）で、**当時 `schedule` が無かった。**
PR でも push でも local と production の両方を Lighthouse で3回ずつ測るが、
**`PERF_BASE_URL=https://simplememofast.com` を渡す `browser_checks.cjs` だけは
`Measure mobile pages` ステップの中の条件分岐でしか走らない。**この環境変数を
production へ向ける経路は**リポジトリ内に他に無い**（`grep -rn PERF_BASE_URL`）。

auto-merge の `GITHUB_TOKEN` マージは push run を起こさないので、
**2026-09-19T02:35Z 以降 0 回。**その間に監査対象パスへ触れて main に入った
コミットは **8件**（#1477 #1484 #1491 #1510 #1532 #1555 #1562 #1564）。
**PR 側の run は代わりにならない** —— PR も production を測るが、それは
**そのマージが出る前の本番**である。

**意図的ではないと台帳で確かめた。**`escalation-rules.json` の
`post-merge-performance-budget` は who: self_then_owner / within_hours: 24 /
channel: daily_report で、**2026-09-18 にオーナーが明示承認**している（PR #1449）。
その規則が拾うはずの監査が**翌日から**止まり、`monitoring-coverage.json` の
`autopilot_failure_intake` は今もこの種別を `covers_failure_class` に載せていた。
**規則は生きているのに経路が死んでいて、被覆台帳は見張っていることになっていた。**

**直し方（PR #1570）:** `schedule`（cron `30 20 * * *`）を足し、production browser
checks のガードに `schedule` を含めた。Python は変えていない ——
`verify_production.cjs` は `event_name != 'push'` で既に走るので schedule でも
`verified` が立ち、`summarize.py` の `require_production` を push 限定に残したので
デプロイ反映中に硬直的に落ちない。

### 初回の scheduled run で確かめた（2026-09-24T23:18Z）

**反証条件（`Production is an unverified baseline observation` が出ること）は
起きなかった。**

    Enforced groups: local-ja, local-en, production-ja, production-en
    SUCCESS

広げたガードが効いた直接証拠は、`browser_checks.cjs` の PASS 行が**2本**出ること:

    PASS: 20 ... scenarios at http://127.0.0.1:8765.
    PASS: 20 ... scenarios at https://simplememofast.com.   ← push / schedule でだけ出る

**日次 cron は毎日必ず配信されるが、約2時間50分遅れる。**Autopilot Act
（cron `0 0 * * *`）の実配信は 09-19 02:42Z / 09-20 02:54Z / 09-21 02:51Z /
09-22 02:52Z / 09-23 02:52Z / 09-24 02:42Z で**6日連続で欠けなし**。PageSpeed も
公称 20:30Z に対し実配信 23:18Z（2時間48分遅れ）。
**「公称時刻に来ていないから壊れている」と読まない。**

**頻度の違う cron を対照に使わない。**15分間隔の Decision Monitor は1日96回要求に
対し本日の配信が5回で、これを見て「GitHub が間引いているから日次 cron も不確実だ」と
結論しかけた。**誤り。**合流されるのは高頻度 cron のほうで、日次は上記のとおり欠けない。
**対照は同じ頻度のものから取る。**

### production-ja は 91 前後へ漂流した。原因は特定できていない（2026-09-25）

監査を戻したので5点取れた。**すべて SUCCESS・0 below / 0 above で、予算は一度も割っていない。**

    時刻(UTC)      種別   ja スコア min/中央/max   ja LCP 中央   ja TBT      en 中央
    09-24 09:20Z   PR     95 / 97 / 99            2.39 s        30-31 ms    98
    09-24 19:09Z   PR     95 / 95 / 96            2.61 s        68-74 ms    97
    09-24 23:24Z   日次   90 / 90 / 92            3.22 s        79-82 ms    97
    09-25 12:25Z   PR     90 / 92 / 93            3.05 s        77-80 ms    98
    09-25 23:31Z   日次   91 / 91 / 92            3.06 s        64-96 ms    98

**時刻の効果ではない。**09-25 の昼（12:25Z）が夜と同じ水準を出している。
**段差でもない** —— 97 → 95 → 90 → 92 → 91 と漂流し、直近3点（2つの時刻・2日）が
90-92 / LCP 約3.05s に落ち着いている。en は 97-98 で動いていない。

**リポジトリの変更のせいだという証拠は無い。**窓（09-24 09:20Z〜23:24Z）には11マージ・
うち7件が本番配信ファイルに触れており、大きいのは #1573（55ファイル・日本語フォント
サブセット差し替え）と #1575（43ファイル）。**だが両方より後の 19:09Z がまだ 95 だった。**
ホームページ自体も窓の前後で **+533 bytes / 180KB**、script 12→12、style 5→5、
woff2 参照 8→8 でしかない。差し替えたフォント3本は本番で `cf-cache-status: HIT`
（新しい方は 15852 bytes で旧 16008 より小さい）。

### この調査で使った計器の誤り3つ

**① 候補を PageSpeed の `paths` で絞った。**`paths` は**ワークフローを起動するかの条件**で、
本番が配信する内容の範囲ではない。これで「候補は #1573 の1件」と報告しかけた。実際は7件。

**② 「local が動いていないからページのバイトではない」と読んだ。**
`local` は**全5本で TBT が 0**。TBT の変化を検出できない計器なので、動かないことは
何の証拠にもならない。localhost は網が無いので LCP も CPU 律速になる。

**③ 「97」1本を基準線として扱った。**前側の標本が n=1。5点並べると 97 は最高値であって
安定した基準ではない。MAD は 13-79ms あり、`MEASUREMENT` の但し書きどおり小標本。

### 次にこれを切り分けるなら

**手元の Lighthouse で commit を前後比較しても空振りする**（②のとおり local は鈍い）。
効く道具は2つ:

- **Cloudflare のコミット別 preview URL** を同じハーネスで測る。同じCDN・違う内容で並べられる
- **日次監査の点を増やす。**いまは毎日1点入るので、週単位で水準が見える

**予算を割るまでは規則（`escalation-rules.json` の post-merge-performance-budget /
stop_automation: false）は発火しない。**いま失っているのは余裕であって、未達ではない。

### 2026-11-10 — TBT の予算を割り始めた。ページの変化では説明できない（計測機の速さを要約に出した）

**上の「未達ではない」は 10-31 に失効した。**日次の監査は 10-31 以降の10回のうち7回が落ちている。
各回のジョブログの FAILURE 行は7回とも `production-en: median TBT exceeds 200 ms`（うち2回は
production-ja の同じ行も）で、スコア・LCP・CLS の行は無い。その前の 10-29〜10-30 の3回は別の失敗で、
`CHROME_VERSION_CHANGED` のため計測そのものが無い。

**ページの側は動いていない。**最後に通った 10-27 の回から、落ち始めた 10-31 の回までの
間に、`index.html`・`en/index.html`・`js/`・`assets/home-perf/`・`assets/css/` を変えたコミットは無い
（`git log` で確認。この間に配信に触れたのは #2220 の `functions/_middleware.js` だけ）。
TBT の閾値（200ms）も 09-16 から変わっていない。

**同じ期間に動いたのは計測の側。**#2218（10-31）が監査のブラウザをランナーの Chrome から
Chrome for Testing 155.0.8059.39 に固定し、その数日前にランナーのイメージが替わっている
（10-29・10-30 の `CHROME_VERSION_CHANGED` がその跡）。**どちらが効いたかは分けられていない。**

**読み（未確定）:** 計測機が遅い日に、simulate の TBT が閾値をまたぐ。Lighthouse は計測の前に計測機の
CPU を測り（`environment.benchmarkIndex`。高いほど速い）、1000 以下だと「slower CPU」の警告を
`runWarnings` に入れる（12.8.2 の `core/gather/driver/environment.js` を読んで確認）。
**この値はこれまで要約に出しておらず**、ログからは確かめようが無かった。

いまは `scripts/perf/summarize.py` が、各回の benchmarkIndex と警告の有無を
「Measuring machine」の節に出す。**判定には使わない**（遅い計測機を理由に予算の失敗を通さない。
`test_summarize.py` の `test_a_slow_measuring_machine_never_excuses_a_budget_failure`）。

- **数日ぶん並べてから読む。**落ちる日の benchmarkIndex が通る日より低ければ、この読みが当たり。
  そのときの選択肢は計測の較正（`cpuSlowdownMultiplier`）か判定の扱いで、**オーナーが決める**
- **反証条件:** 落ちる日と通る日で benchmarkIndex が変わらなければ、この読みは外れ。
  ブラウザの固定版（Chrome for Testing）の側か、まだ見ていない要因を疑う
- **閾値を上げて緑にしない。**規則 `post-merge-performance-budget` は発火している状態

### 2026-11-11 — 5本を並べた。計測機が遅いほど TBT が高い。**ただし「遅い計測機のせいで落ちる」とは読まない**

反証条件は起きなかった（落ちた回の benchmarkIndex は通った回より低い）。手動で3本足して、5本を並べた。

| run | 時刻（UTC） | 起動 | benchmarkIndex（production-en の中央値） | production-en の TBT（3回） | production-ja の TBT（3回） | 結果 |
| --- | --- | --- | ---: | --- | --- | --- |
| 42835011072 | 11-10 14:31 | PR | 3436 | 136 / 132 / 120 | 130 / 113 / 117 | SUCCESS |
| 42930175507 | 11-11 00:18 | PR | 3938 | 89 / 96 / 102 | 109 / 99 / 101 | SUCCESS |
| 42930326051 | 11-11 00:19 | 手動 | 2026 | 224 / 220 / 216 | 200 / 212 / 198 | **FAILURE**（en） |
| 42932183520 | 11-11 00:33 | 手動 | 2601 | 147 / 149 / 176 | 148 / 162 / 162 | SUCCESS |
| 42933237256 | 11-11 00:41 | 手動 | 2029 | 218 / 194 / 175 | 196 / 194 / 193 | SUCCESS（en の中央値 194） |

- **5本とも、benchmarkIndex が低いほど production の TBT が高い。**benchmarkIndex × TBT（en の中央値）は
  38万〜45万でほぼ一定。2本目と3本目は計測の区間が重なっていて（00:18〜00:24 UTC）、同じ本番を測っている。
  違うのは割り当てられたランナーだけ
- **理由は Lighthouse の作り。**simulate は、観測した CPU の作業時間に固定の倍率（`cpuSlowdownMultiplier` = 4）を
  掛ける（12.8.2 が使う Lantern の `simulation/Simulator.js` の `cpuNode.duration / 1000 * multiplier` と、
  `core/audits/mainthread-work-breakdown.js`・`bootup-time.js` の同じ掛け算を読んで確認）。
  計測機が半分の速さなら、数字はほぼ倍になる

**「遅い計測機を外せば緑」と読まない。**Lighthouse の `docs/throttling.md`（v12.8.2）は、既定の4倍を
「benchmarkIndex 1500〜2000 の計測機（High-End Desktop）を mid-tier mobile に落とす倍率」と書き、
計測機の速さが違うなら倍率を較正するよう求めている。**想定に近いのは遅い方（約2000）で、速い方
（3400〜3900）は絞りが足りない。**想定に近い2本では production-en の TBT の中央値が 220・194ms、
production-ja が 200・194ms —— **予算（200ms）の境目にいる。通っていた回のほうが甘かった。**
（資料の表は Chrome 86 の頃のもので、その後に指標の大きさが動いた可能性は残る。確かめていない。）

**11-10 の読みは向きが逆だった。**上の節は「計測機が遅い日に閾値をまたぐ」と書き、遅い計測機を誤報の
原因のように扱っていた。計測機の値が取れたあと、**「どの速さが想定か」を一次資料で読んで**向きが分かった。
値が仮説と同じ向きに動いたことを、仮説の結論（誤報）まで当たった証拠にしかけた。

- **分けられていないこと:** (a) 日次の失敗は英語トップに偏っている（10-31 以降の7回とも en、うち2回は ja も）が、
  **この5本では en と ja の TBT はほぼ同じ**（中央値は en が高い回が2本、ja が高い回が2本、同じが1本）。
  境目の上で en がわずかに高く出やすいのか、偶然なのかは分けられていない。要約の Script bootup で `/en/` の行が
  `/` の約2倍に出るが、これは帰属の違い（日本語側は URL の付かない作業に入る）の可能性がある —— 手元で1回ずつ
  測った主スレッドの総量は同程度だった（en 1534ms・ja 1563ms。本番ではなく手元の配信、計測は1回ずつ）。
  計測レポート本体（成果物）はエージェントの作業環境から取れず、要約に出るのは上位3項目だけ。
  (b) 9月（TBT 30〜96ms）の計測機の速さは記録が無い。ページが重くなったのか、計測機が変わったのかは分けられない
- **決めていないこと（オーナー判断）:** 計測を較正して計測機によらず同じ端末を模すか（速い計測機では倍率を
  上げる。判定は安定するが、いまのページは境目〜超過になる）、ページ側の主スレッドの仕事を減らすか、その両方か
- **変えていないこと:** 閾値（200ms）と判定。`test_a_slow_measuring_machine_never_excuses_a_budget_failure`
  （遅い計測機を理由に通さない）は、資料の読みとも合うのでそのまま

### 2026-11-11（続き）— TBT を作っているのは Google タグ（gtag.js）の評価だった

要約に long task と第三者の blocking time を出すようにして（#2303）、その PR 自身の実行（run 42937965524、
benchmarkIndex 2443〜2528、TBT は en 154 / 163 / 156・ja 158 / 160 / 152）で読めた。

| 群 | long task（模擬の開始＋長さ、ms） | 第三者の blocking time |
| --- | --- | --- |
| production-en（3本とも） | gtag.js 3532〜3580 + 145〜162、gtag.js 3680〜3742 + 242〜246、文書 1032〜1086 + 100〜101 | Google Tag Manager 287〜307、ほかは 0 |
| production-ja（3本とも） | gtag.js 3693〜3921 + 155〜169、gtag.js 3852〜4076 + 244〜261、文書 1069〜1227 + 123〜126（2本には帰属の無い 50〜126 も。開始 1005〜1153） | Google Tag Manager 303〜319、ほかは 0 |
| local（6本とも） | 文書 777〜914 + 97〜123（2本には帰属の無い 52〜82 も。開始 752）。gtag.js は無い | ahrefs.com 0（en は fazier.com 0 も） |

- **本番の TBT は gtag.js の2つの作業だけで出来ている。**文書に帰属する作業と帰属の無い作業（50〜126ms）は開始が
  1.0〜1.2s で、FCP（1.9〜2.0s）より前なので数えられていない
- **TBT（152〜163ms）は Google Tag Manager の blocking time のほぼ半分。**Lantern は TBT を楽観と悲観の見積もりの
  0.5 ずつで出す（12.8.2 が使う `lantern/metrics/TotalBlockingTime.js` の `coefficients` を読んで確認）
- **手元（local）の TBT が 0 なのは、gtag のスニペットが本番のホスト名でしか動かないから**
  （`index.html` の先頭の `location.hostname` の判定）。local が緑でも、本番の TBT については何も言っていない
- 上の5本の「benchmarkIndex が低いほど TBT が高い」は、**gtag.js の評価時間が計測機の速さに比例している**と読める
  （この回の2つの作業の長さを benchmarkIndex 2000 と 3900 に換算すると TBT は 約205ms と 約80ms で、実測の 194〜220・96 とおおよそ合う）

**だから、CSS・レイアウト・自サイトのスクリプトを削っても本番の TBT は動かない。**動かせるのは Google タグの
読み込み方だけで、それは計測の取り方を変える判断になる（`Do not remove analytics ... to improve scores` はそのまま）。

- **手元で見えたこと（参考）:** 起動直後のブラウザの最初の Layout は1回で 77〜131ms かかり、同じブラウザで2回目に
  開くと 4〜7ms（作業環境の Chromium 153・各5回の中央値）。Web フォントを止めても、sans-serif を強制しても
  変わらない。上の表の「文書」の long task がこれにあたると読んでいるが、FCP より前なので TBT には入らない
- **オーナーの判断（2026-11-11）:** 判定を自サイトの分と Google タグの分に分ける。候補とそれぞれが変えるものは
  次の節、決めた形はその次の節。閾値は動かしていない

### 2026-11-11（続き2）— 直し方の候補を一次資料で読んだ。**どの案も、計測か判定のどちらかを変える判断になる**

- **較正の行き先は読めない。**`docs/throttling.md` が案内する計算機（`patrickhulce/lighthouse-cpu-throttling-calculator`
  の `pages/index.js`）は benchmarkIndex 1533 で4倍・2000 で6倍、その先は 233 ごとに1倍ずつ上げる。上の6本
  （2026〜3938）なら 6.1〜14.3倍で、Lantern の掛け算でそのまま換算すると production-en の TBT の中央値は
  約320〜500ms（計算機が自分で付ける幅の下限でも 約230〜300ms）。**額面どおりなら、上の節の「約2000 の計測機は境目」は甘い**
  —— 表の幅（1500〜2000）だけを読み、同じ文書が案内する計算機を読んでいなかった。ただし対応表は Chrome 86
  （2020年）の時点のままで（11-11 の main の文書も同じ）、その後に同じ機械の benchmarkIndex がどれだけ
  上がったかは分からない。**換算は計算で、測っていない。較正後の水準は上にも下にも外れうる**
- **Lighthouse 自身も第三者コードを不合格にしている。**`third-party-summary` は blocking time の合計が 250ms を
  超えると不合格（12.8.2 の `PASS_THRESHOLD_IN_MS`）。本番は 287〜319ms
- **Cloudflare Zaraz へ移す案は、GA4 の取り方の作り直しになる。**Cloudflare の文書（`cloudflare-docs` の
  `zaraz/faq.mdx`・`advanced/datalayer-compatibility.mdx`・`pricing-info.mdx`）: 拡張計測の自動イベントは出ない
  （Page View・Session Start・First Visit だけ）。`dataLayer.push` の互換は `event` キーを持つオブジェクトだけで、
  このサイトの `dataLayer.push(arguments)`（`js/app-store-tracking.js`）は通らない。無料は月100万イベントまでで、
  超えると有料に切り替えない限り翌月まで止まる。公開されている GA4 部品（`managed-components/google-analytics-4` の
  `src/requestBuilder.ts`）は、client id の無い訪問者に UUID を振り、engaged の判定が「10秒以上・コンバージョン
  1件以上・2ページ以上」の**全部**（GA4 の定義はどれか1つ）。Zaraz が gtag の `_ga` を引き継ぐか、動いている版が
  公開ソースと同じかは確かめていない
- **読み込みを遅らせる案も計測が変わる。**最初の操作や一定秒数まで待つと、その前に離脱した訪問の `session_start`・
  `page_view` が記録されない。GA4 ファネル（`growth/` の `measurement_version=2026-09-05`）の分母が動き、進行中の
  実験と比べられなくなる。主スレッドの仕事そのものは減らず、起きる時刻が後ろへずれるだけ
- **自サイトの側で減らせる分は、あっても小さい。**上の節の回では本番の TBT に入る自サイトの作業は読めなかった
  （0 と書いたのは言い過ぎで、下の実測では英語トップに最大 57〜64ms が残る）

### 2026-11-11（決定）— TBT の判定を、自サイトの分と Google タグの分に分けた（オーナー判断）

オーナーが選んだのは「判定を2つに分ける」。**GA4 の取り方も、計測（Google タグ込みで測る）も変えていない。**
変えたのは `scripts/perf/summarize.py` の判定だけ。

- **自サイトの分（予算は 200ms のまま）:** 各回の `TBT − 0.5 × Google タグの TBT impact` の中央値で判定する。
  impact は、Lighthouse の `third-party-summary` が URL ごとに出す `tbtImpact` のうち、ホストが
  `www.googletagmanager.com`（と `googletagmanager.com`）のものの合計。**半分だけ引くのは、Lighthouse 12.8.2 の
  TBT が楽観と悲観の見積もりを 0.5 ずつで混ぜた値で、表の `tbtImpact` は悲観の側だから**（Lantern の
  `TotalBlockingTime.js` と `core/computed/tbt-impact-tasks.js` を読んで確認）。楽観の窓は悲観の窓の内側に
  あるので、こう引いた残りは自サイトの本当の分より小さくならない（大きく出ることはある）
- **表が読めない回は、何も引かない。**監査が無い・形が違う・URL や数値が読めないときは、その回の TBT を丸ごと
  自サイトの分にする。読めないことで通ることは無い
- **Google タグの分（記録と見張り）:** 要約の「TBT split」に、合計・タグの impact・自サイトの分・重さの指数
  （impact × benchmarkIndex ÷ 1000）を毎回出す。指数の中央値が 1200 を超えたとき・量れないときは
  「Google tag watch」に出し、**日次（schedule）の回だけ落とす。**PR の回は落とさない
  （Google のスクリプトが重くなったことで、関係の無い PR を止めない）
- **見張りの水準 1200 の置き方:** 11-10・11-11 の6本を合計から換算すると、指数は 約730〜910
  （benchmarkIndex 2026〜3938）。観測の最大より約3割上に、測り足す前に置いた。**予算ではなく見張りの水準**で、
  超えたら「タグが重くなった」という知らせ。水準を動かすのはオーナー
- **最初の実測（この変更の PR の回、run 42947273642、benchmarkIndex 1926〜2058）:**

  | 群 | TBT の合計 | Google タグの impact | 自サイトの分（最大） | 重さの指数 |
  | --- | --- | --- | --- | --- |
  | production-ja | 225 / 197 / 244 | 450 / 394 / 444 | 0 / 0 / 22 | 904 / 796 / 914 |
  | production-en | 243 / 240 / 253 | 370 / 366 / 379 | 58 / 57 / 64 | 733 / 739 / 730 |
  | local-ja | 0 / 0 / 38 | 0 | 0 / 0 / 38 | 0 |
  | local-en | 0 / 0 / 0 | 0 | 0 | 0 |

  **合計で判定していたら、この回は英語（中央値 243）も日本語（225）も落ちていた。**日本語の2本は合計が impact の
  ちょうど半分で、全部が Google タグ。英語に残る 57〜64ms は、自サイトの作業か、Google タグの作業が楽観の窓にも
  入った分かを、この要約からは分けられない（どちらでも「最大」の中に入る）。local-ja の1本の 38ms は
  `js/app-store-tracking.js` の作業（FCP の後に 125ms）で、**自サイトの作業が TBT に入る回はある**
- **benchmarkIndex は自サイトの判定に入らない**（`test_the_machine_speed_never_enters_the_site_budget`）。
  使うのは、タグの重さを計測機の速さで揃えるところだけ
- **残る限界:** (a) Performance スコア（90 以上）には今も Google タグの分が入っている。遅い計測機の日にスコアの側で
  落ちたら、この分割では通らない（その形はまだ起きていない） (b) 0.5 は Lighthouse 12.8.2 の係数。`read_run()` は
  ほかの版を受け付けないので、版を上げるときに係数を読み直す (c) 利用者の端末で Google タグが主スレッドを使う
  時間は減っていない。減らす案（読み込みの遅延・Zaraz）は上の節で、計測を作り直す判断になる

## Site Structure

- 静的HTMLサイト（日本語/英語の2言語対応）
- ルートにindex.html（日本語）、en/index.html（英語）
- robots.txt, sitemap.xml あり
- JSON-LD構造化データ、FAQ、hreflangタグ実装済み

## Homepage performance assets

The Japanese and English homepages inline the shared styles at their original
cascade positions and use page-specific Noto subsets and responsive AVIF sources.
Shared source CSS and all original image fallbacks remain authoritative.
After editing either homepage, its source CSS, fonts or banner images, run:

```sh
python3.13 -m venv ~/.venvs/simplememo-fonts   # once, outside the repo; never add brotlicffi
~/.venvs/simplememo-fonts/bin/python -m pip install --require-hashes --only-binary=:all: -r scripts/perf/requirements-fonts.txt
~/.venvs/simplememo-fonts/bin/python scripts/perf/build_home.py --write
~/.venvs/simplememo-fonts/bin/python scripts/perf/build_home.py --check
node scripts/check-css-version.mjs
```

`build_home.py` and `build_font_delta.py` stop before reading any WOFF2 unless
fontTools would decode it with brotli >= 1.2.1 (`scripts/perf/woff2_guard.py`).
PageSpeed Audit installs the same file. Its hashes cover CPython 3.13 on Apple
Silicon and Linux x86_64 only. On macOS a bare `python3` may be Apple's 3.9,
which cannot install these pins; if `python3.13` is missing, `brew install python@3.13`.

Commit the changed HTML, content-addressed `assets/home-perf/` files and manifest
together. The existing SEO CSS check rejects stale inline CSS, missing/corrupt
assets and an outdated glyph inventory. Do not remove analytics or gate content
on user-agent strings to improve scores. PageSpeed Audit measures without such
bypasses; lab scores are not CrUX field data.

## Article pages carry their shared CSS inline

Every public page except the homepages (`index.html`, `<locale>/index.html`),
`admin/`, `memo-inbox/`, the reviewed routes in
`scripts/perf/search-css-profiles.json`, the first-paint CSS routes in
`scripts/perf/critical-css.json`, the pages `scripts/build-citation-assets.py`
writes and the byte-pinned pages in `data/full-public-assets-manifest.json`
can deliver its shared stylesheets
(`style.min.css`, `site-design.css`, `site-chrome.css`, `capture-*.css` and the
like) as `<style data-inline-css="/assets/css/NAME.css?v=HASH" …>` blocks, cut
to the rules whose class/id names occur in the page's markup or scripts.
The files in `assets/css/` stay the source of truth; never edit an inline block.
On a phone this removes 5–9 render-blocking requests (see the conversion PR for the lab runs).

- After changing a shared stylesheet: `node scripts/check-css-version.mjs --write`
  (it re-cuts the inline copies of the pages it touches).
- After adding markup with a new class to a page: run the generator you already
  use (`sync_page_design.py --write`, `sync_shared_chrome.py --write`,
  `build_site_translations.py --write`) or `page_css_inline.py --write`.
- Forgetting either makes `sync_page_design.py --check` (and the other generator
  checks) list the page as stale; `page_css_inline.py --check` says the same.
- New pages written by other tools keep ordinary `<link>` tags and stay valid;
  `page_css_inline.py --write` converts them.
- A class built at run time from a prefix (`'status--' + kind`) is kept when the
  prefix appears in the page or its scripts. Any other run-time name needs to be
  spelled out in the script or added to `DYNAMIC` in `scripts/page_css_inline.py`.
