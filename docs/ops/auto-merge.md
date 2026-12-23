# 自動マージ: 経緯と実測

> 2026-12-22 に `CLAUDE.md` から一字も変えずに移した記録。**いまの決まりは `CLAUDE.md`「自動マージの挙動」。**古い所: 「`auto-merge.yml` の105行目」は当時の行番号。「GSC / Autopilot Health は依然として未確認」のうち GSC Crawled URL Checks は、いまは自動マージの後に `workflow_run` で起動する（Autopilot Health は1日4回の定期実行で、自動マージの後には走らない）。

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
- **記事の経路（`claude/article-<YYYYMMDD>`）は、GitHub の承認を待たない**（2026-12-23 オーナー判断「承認は1回だけ」）——
  Cloudflare で記事を1本ずつ作る経路。2026-12-23 の時点では、受け付ける側だけを入れてあり、作る側はまだ動いていない。
  オーナーが承認の画面で日本語の全文を読んで押すと、その中身のハッシュに結び付いた承認だけが
  `autopilot-publish.mjs --route cloudflare`（`--verify`・`--push`・`--open-pr`）へ進む。同じ人が同じ中身に2回押しても
  確かめられることはほとんど増えない、という判断。訳の文章は承認の画面に出ない（ページ数だけ）。
  代わりに範囲を狭めた: ページ・画像・訳のカタログ・登録の一覧と sitemap だけで、削除・スクリプト・運転の台帳は断る。
  ページに今の main に無いスクリプト・フォーム・埋め込みを足すことも断る。停止は `data/emergency-stop.json` の
  `agents.cloudflare`（項目が無い・読めない・true なら止まる）。
  **項目は `true`（止めたまま）で入れてある。**2つの鍵の行は `data/credential-expiry.json` にある。`false` にするのは、オーナーが
  1本を動かすと決めた日だけで、終わったら止め直す。**この経路の回は運転台帳に数えない。**オーナーが1本ごとに全文を承認するので、
  自動運転の成績に混ぜない。運転の無かった日の自動の記帳（`scripts/lib/no-run-days.mjs`）は続き、その日の記事の PR の番号を注記に残す。訳のカタログは1つ約10MBあり、共通の上限
  （1ファイル5MB・合計50MB）では訳つきの記事が必ず断られるので、この経路だけ増えた量（1ファイルにつき1MBまで。ファイル自体は16MBまで）で測る。
  **この名前のブランチを手で作らない。auto-merge はブランチ名しか見ない。**承認の有無は GitHub からは見えず、守りは、PR を作る鍵を承認の仕組みだけが持つこと。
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
