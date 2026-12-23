# docs/ の入口

文書は200本を超える。**全部は読まない。**下の表から、いまの作業に要る物だけを開く。
**名前に日付がある文書は、その日の記録。**いまの手順や数字として使わない。

## いまの決まり

| いつ | 読む物 |
| --- | --- |
| どの作業でも、最初に | [CLAUDE.md](../CLAUDE.md) |
| 訴求・キャッチコピー・比較表を変える前 | `../simplememo-ios/docs/VISION.md`（iOS のリポジトリ） |
| 道具を動かす・足す・直す。手元で検査する | [scripts/README.md](../scripts/README.md) |
| CI がいつ起動し、どのジョブに分かれるか | [seo-validation-triggers.md](seo-validation-triggers.md) |
| 運用のファイルを触る PR で、何の鮮度まで公開条件になるか | [routine-ci-scope.md](routine-ci-scope.md) |
| AI の開発・運用にお金を使う作業の前 | [cost-delegation.md](cost-delegation.md) |
| 配る物・計測のタグ・鍵・ワークフローの守りを変える前 | [SECURITY_PROMISES.md](SECURITY_PROMISES.md) |
| 計測と実験の台帳（`growth/`） | [growth/README.md](../growth/README.md) |
| 記事を作る自律運転（Autopilot）の手順と停止条件 | [obsidian/AUTOPILOT_RUNBOOK.md](obsidian/AUTOPILOT_RUNBOOK.md)、[codex-autopilot-execution.md](codex-autopilot-execution.md) |
| 日次の計測と判断（Company OS）の運転 | [autonomy/OPERATING_RUNBOOK.md](autonomy/OPERATING_RUNBOOK.md) |

CLAUDE.md の決まりの**理由**（経緯・実測・事故）は [ops/auto-merge.md](ops/auto-merge.md)、
[ops/clock-driven-checks.md](ops/clock-driven-checks.md)、[perf/pagespeed-history.md](perf/pagespeed-history.md)。

## 作業ごとの手引き

**ページを作る・直す**

- [site-design-system.md](site-design-system.md) — 共通のデザインと、回す生成器
- [home-ja-notes.md](home-ja-notes.md) — 日本語トップ（`index.html`）を直す前に
- [site-localization.md](site-localization.md) — 10言語の訳を足す・直す
- [seo-architecture.md](seo-architecture.md)、[content-linking-rules.md](content-linking-rules.md) — URL の設計、ページ同士のリンク
- [seo-checks.md](seo-checks.md) — `scripts/seo-check.js` が見る物と終了コード
- [seo/SITEMAP-LASTMOD.md](seo/SITEMAP-LASTMOD.md)、[indexnow-setup.md](indexnow-setup.md) — サイトマップの日付、検索エンジンへの更新通知
- [citation-assets.md](citation-assets.md)、[pr-thumbnail-spec.md](pr-thumbnail-spec.md) — `/press/` などの生成物、PR TIMES の画像

**測る**

- [growth/measurement-coexistence-policy.md](growth/measurement-coexistence-policy.md) — 全サイトの観測と記事ごとの実験を両立させる決まり
- [growth/site-acquisition-collection.md](growth/site-acquisition-collection.md)、[bing-webmaster-collection.md](bing-webmaster-collection.md) — 獲得と Bing の取り込み
- [ops/index-status.md](ops/index-status.md) — 全ページの登録状態の毎日の検査。見方・赤くなったとき・止め方
- [seo/AI-VISIBILITY-MEASUREMENT.md](seo/AI-VISIBILITY-MEASUREMENT.md)、[codex-ai-visibility.md](codex-ai-visibility.md) — AI 検索での見え方（週1回の観測は 2026-12-23 に停止）
- [webkit-measurement-diagnostics.md](webkit-measurement-diagnostics.md)、[perf/lighthouse-chrome155-compatibility.md](perf/lighthouse-chrome155-compatibility.md) — 画面幅の検査と PageSpeed 監査が測れなかったとき
- [prtimes-d14-capture.md](prtimes-d14-capture.md) — プレスリリースの14日後の指標

**止める・調べる**

- [ops/no-ai-runbook.md](ops/no-ai-runbook.md) — AI が使えない週に、期限を越えてサイトを止めない手順
- [ops/alerts.md](ops/alerts.md) — 止まったこと・期限の知らせ。どこへ届くか、外の見張りの設定と試し方、Bing の許可の取り直し方
- [stop-drill-runbook.md](stop-drill-runbook.md) — 止める仕組みの訓練
- [canary-testflight.md](canary-testflight.md)、[canary-first-run.md](canary-first-run.md) — アプリの機能をサーバから止める確認、段階公開
- [obsidian/PROGRESS_DIAGNOSTICS.md](obsidian/PROGRESS_DIAGNOSTICS.md) — 自律運転が途中で終わったとき
- [contact-reproduction-intake.md](contact-reproduction-intake.md)、[vendor-plan-dates.md](vendor-plan-dates.md) — 問い合わせの再現手順、外部サービスの契約期限
- [autonomy/HUMAN_BLOCKERS.md](autonomy/HUMAN_BLOCKERS.md) — 人の操作を待っている物

**企画・発信**

- [prd-queue.md](prd-queue.md) と `prd/`、`designs/` — 機能の企画書と実装の状態
- [story-seeds.md](story-seeds.md)、[trend-radar-prompt.md](trend-radar-prompt.md) — 記事のネタ、トレンドの監視項目
- [syndication/RUNBOOK.md](syndication/RUNBOOK.md) — 開発記録の外部配信（2026-10-31 から停止中）

## 名前に日付が無いが、当時の記録

いまの手順だと思って使わない。数字は書いた日のもの。

- 題名に日付がある計画: `obsidian/` の `OBSIDIAN_*`・`*_PLAN.md`、`autonomy/` の `*_GOAL.md`
- 初期の SEO・多言語・画像: `SEO_AIO_REPORT.md`・`SEO_AIO_STRATEGY_v1.md`・`seo-audit.md`・
  `final-seo-implementation-report.md`・`i18n-remaining-work.md`・`ogp-design-spec.md`・`dr-*.md`・
  `en-captio-*.md`・`aso_metadata_*.md`
- 自律化の計画と証跡: `autopilot-roadmap.md`・`autopilot-maturity-backlog.md`・`ai-execution-*.md`・
  `autonomy-95-gap.md`（いまの数字は `node scripts/autonomy-gap.mjs`）
- 役目を終えた観測: `codex-routine-observation.md`・`routine-snapshot-setup.md`。`routine-observer.md` も
  2026-10-20 に退役した観測の文書で、いま効くのは末尾の「退役」の条件だけ

## 文書を足すとき

1. 先に、上の表の文書へ足せないかを見る。
2. 1回きりの調査・作業の記録は、名前に日付を付ける。ここには載せない。
3. 何度も使う決まり・手引きは日付を付けず、上の表に1行足す。
4. **移動・改名をしない。**台帳とスクリプトがパスで引いている（`git grep -l 'docs/<名前>'` で分かる）。
5. 本番のサイトでは `docs/` は 404 だが、**GitHub では誰でも読める。**書いてはいけない物は CLAUDE.md の
   「対外的な名乗り」に従う。
