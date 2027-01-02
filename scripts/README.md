# scripts/ の棚卸し

100本超あるが、役割は4分類しかない。**どの分類でも、パス（ファイル名）は
自由に変えられない**——理由は最後の節。

## 1. ゲートで走る（seo-check.yml）

CI「SEO Validation」が実行する本体。`check-*.mjs` 全部、`autopilot-*.mjs`、
`autonomy-*.mjs`、`automation-rate` / `ai-unit-cost` / `code-authorship` /
`daily-brief` / `feature-score` / `health-intake` / `property-tests` /
`recover-ingest` / `release-gate-run` / `review-intake` / `roadmap` /
`vendor-*.mjs`、`seo-check.js` / `sync_constants.js` / `tag-cta-placements.js` /
`apply-cpp-ppid.js` / `indexnow-notify.js`、`generate_sitemap.py --check` /
`inject_locale_seed.py --check`（growth/scripts の12本も同枠）。
正確な一覧はワークフローから導出できる:

    grep -ohE '(node|python3) (growth/)?scripts/[A-Za-z0-9_./-]+' \
      .github/workflows/seo-check.yml | sort -u

**全部の検査を手元で回す道具は `node scripts/preflight.mjs`**。seo-check.yml から
Node・Python・複数ファイルの `node --test` 実行行を導出する。
条件付きステップ・合成コマンド・変数を含む行等は理由つきで実行対象から外すため、
CI全体の成功を意味しない。対象の一覧は `--list`、
絞り込みは `--only <文字列>`。不明な書式・不正な引数・0件の選択は失敗する。
別の作業コピー（`git worktree`）で動いていれば、終わるのを待ってから始める（最長30分。`--only` は待たない）。

**作業の途中と押す前は `node scripts/preflight.mjs --changed`**。`origin/main` から変わった
ファイル（未コミットも含む）に関係する検査だけを、4本ずつ同時に回す。
ページ全体を子プロセスに分けて読む検査は同時に1本だけで、子プロセスは `--jobs` の数まで。
生成器を実際に動かす検査は、先に単独で回る。
`--changed --list` は、選んだ検査と理由を出すだけで何も回さない。
検査ごとの担当表は無く、検査のコードを読んで毎回選ぶ（`lib/preflight-scope.mjs`）。
広めに選ぶが、選び漏れはあり得る。CI は変えた所によらず全部を回すので、
通ったら、手元で全部の検査を重ねない。

手元の事前検査は翻訳の検査に `--cache` を付ける。単独で繰り返すときは
`python3 scripts/build_site_translations.py --check --cache`。同じ作業コピーで、
全件検査が通ってから生成物を含む追跡ファイルの内容・変更時刻と Python の環境が同じなら、
前回の結果を使う。記録は作業コピーの Git 管理領域に置き、ページ本文は保存しない。
未追跡のページがあるときや、実行中にファイルが変わったときは結果を記録しない。
`--cache` のない検査、CI と公開時の検査は常に全件を作り直して照合する。

**ページを直した後の作り直しは `python3 scripts/site_build.py --write`**（`--plan` で下見）。
変えた物から、要る生成器だけを正しい順に回す。順番の表は、このファイルの `STEPS` だけに置く。

**CI の Node を上げるときは `.github/node-version` の1行**。ワークフローはこのファイルを読む。
別に数字を持つのは3つだけ: `autopilot-act.yml` と `obsidian-autopilot.yml`（触ると運転台帳の当日の行が
要るので、その行がある PR で直す）、`perf/lighthouse_runtime.cjs`（計測の環境を固定する写し。試験と一緒に直す）。
決まりは `ci-security.test.mjs` が見張る。

隣接する `simplememo-api` / `simplememo-ios` がある場合、検査はその作業ツリーを
参照する。古い checkout は根拠ファイルの欠落や収益データの旧形式を持つため、
先に検証用の3リポジトリを最新の main に揃える。作業中の変更がある場合は、
別の親ディレクトリに各リポジトリ名で worktree を作って検証する。
収益の写しが古ければ、最新の実測を参照する `growth/scripts/revenue-series.mjs --write`
で再生成し、生成物も同じ変更に含める。保護条件や根拠の台帳を削って通さない。

生成器の検査は隣接リポジトリを参照できる一時コピーで実行する。
コピー作成失敗・シンボリックリンク・Gitの作業先を上書きする環境変数がある場合は
生成器を実行しない。元の作業ツリーへフォールバックしない。
これらの回帰検査は `node scripts/refactor.test.mjs`（CIでも実行）。

## 2. 別ワークフローで走る

- seo-daily.yml … growth の ingest/analyze/weekly-report と `bq-preflight`、
  `recover-ingest`、`check-domain-expiry`、`check-store-facts`、`vendor-terms`、
  `should-snapshot --decide`（`--selftest` は seo-check.yml 側でも走る）
- index-status.yml … `growth/scripts/index-status.mjs`（登録状態の毎日の検査。手引きは docs/ops/index-status.md）
- viewport-full-report.yml … `check-viewport-overflow`（全ページの実描画）/ `viewport-scope`（その描画が要る PR か）
- obsidian-autopilot.yml … `autopilot-budget` / `autopilot-selfheal` / `check-model-routing`
- autopilot-act.yml … `autopilot-act` / `autopilot-budget` / `autopilot-runs`
- autopilot-act.yml（続き） … `autonomy-eligibility --write` / `autonomy-score --snapshot`
  … L1適格性ゲートの判定と、自律スコアの1点。**アクチュエータが台帳を更新した後に走る**
  （先に判定すると、その日に立った候補と閉じた候補を見ずに前日の姿を採点する）

## 3. import されるか、台帳経由で実行される

ワークフローに名前が出ないが生きている。例:

- `autopilot-gate.mjs` … ゲート判断の純関数核。5本の検査が import
- `pr-hero-layout.mjs` … check-pr-hero が import
- `i18n_config.py` … generate_sitemap.py / normalize_i18n_head.py が import
- `site_build_lib/` … 公開ページを作る Python の道具が共有する部品（CSS の読み取り、タグの位置、`?v=` の
  付け方、どのページに CSS をどの形で配るか、複数のプロセスでの分け方）。同じ計算を道具ごとに書かず、
  ここへ足す。自己テストは `site_build.py --selftest` が一緒に回す
- `shared_parts.py` … `sync_shared_chrome.py` と `sync_page_design.py` の共通の流れ（読む → 直す → 比べる）
- `sitemap_signatures.py` … サイトマップ用に、過去のページの内容を照合した結果を手元に保存する。
  単独で生成するときは `python3 scripts/generate_sitemap.py --cache`、検査だけなら
  `python3 scripts/generate_sitemap.py --check --cache`。初回は過去の版を読み、次から同じ版の計算結果を使う。
  現在のページと日付は毎回確かめる。手元の `site_build.py` と事前検査では指定済み。
  CI や記録を使わずに検算するときは `--cache` を外す。
- `indexnow_content_changes.py` … indexnow-notify.js がパスで呼ぶ比較器（**名前を変えない**）。
  変更 .html のうち内容が変わったものを、sitemap_lastmod.py の content_signature で選ぶ。
  自己テストは indexnow-notify.js の `--selftest` が中から回す
- `check-asc-landed.mjs` … data/operating-memory.json の script_ok 検証として
  autopilot-act が実行
- `lib/` … selftest.mjs（自己テストの実行）、read-ledger.mjs（13本）、
  read-json.mjs、site-files.js、edge-middleware.mjs、blindspot-*（監査手法として
  data/check-blindspots.json / guard-shapes.json が言及）
  と preflight-runner.mjs（一時コピー作成・検査実行・後片付け）・
  preflight-scope.mjs（`--changed` が検査を選ぶ決まり）

`seo-check.js` は CLI とレポートの集約を持ち、ページ本文の検査は
`lib/seo-page.js`、サイト全体の検査は `lib/seo-site.js` に分けている。
`lib/site-files.js` の `collectHtmlFiles` は配列、`walkHtmlFiles` は遅延列挙を返す。
`lib/link-deferrals.js` はリンクゲート（[HUB]/[ORPHAN]/[CHILD]）の期限つき保留
（data/link-gate-deferrals.json）を解釈する1本で、`seo-check.js`（lib/seo-site.js 経由）と
`check-content-graph.mjs` が共用する。CommonJS なので check-guard-shapes の走査（top-level の
*.mjs のみ）には入らない —— 台帳が無い・壊れているときは何も外さない形で書いてある。
隠しファイル・除外名・読み取りエラーの扱いは呼び出し側の既存方針に合わせる。
これらと運用アクションの振る舞いは `lib/refactor-behavior.test.mjs` で検査し、
既存の `refactor.test.mjs` から実行する。

## 4. 手動ツールと完了済み一回限り

- 手書きのページを探すには `python3 scripts/search_pages.py '保存先'`。
  翻訳台帳の `existing` にある全言語の HTML から文字列をそのまま探し、各ページの最初の一致を
  行番号と前後40文字付きで20ページまで表示する。`--limit 0` で全件、`--locale en` で英語だけに絞れる。
  終了コードは一致ありで0、なしで1、エラーで2。自動翻訳・未登録ページを含む全体の確認には
  `git grep -nF -e '保存先' -- '*.html'` を使う。
- 手動: `preflight.mjs`、`dashboard.mjs`、`generate-og-*.js`、`generate-pr-hero.mjs`、
  `generate-qr-codes.mjs`、`normalize_i18n_head.py`（月次）、`build_font_delta.py`、
  `build_admin_drafts.py`、`bing-reconsent.py`（約30日ごと）、`build-videos.py`、`analyze-launch-recording.py`、
  `inject_lang_switcher.py`、`extract_en_page.py` など
- 完了済みスイープ（効果は HTML に焼き付き済み・**消さない**）: `add-next-step.py` や
  `inject_app_schema.py` などは配信中の HTML 内マーカーコメントが名前を持つ。
  `add-hreflang.js` / `strip_dual_dom.py` / `inject_faq_schema.py` 等は docs/ が参照。
  参照ゼロを3リポジトリ横断 grep で確認できた5本は 2026-09 に削除済み

## なぜリネーム・移動ができないか

- **seo-check.yml のステップ行はデータ。**check-selftests.mjs と preflight.mjs が
  YAML を正規表現で読み、data/check-selftests.json と突き合わせる。
  ステップの集約・改名は wired 集合を変えて落ちる
- **data/*.json 台帳がパスと本文をピンする。**generators.json（--write 等の
  フラグがそのファイル内にあること）、guard-shapes.json（file+ガード式の逐語）、
  review-gate-pin.json / rollout-gate-pin.json（特定ファイルの指紋。隣のリポジトリが
  照合する）、operating-memory.json（script_ok が literal パスで実行）
- **スクリプト間 import が名前をピンする**（autopilot-gate 5本、automation-rate 4本 等）
- check-generators / check-guard-shapes の走査は **top-level の *.mjs のみ**。
  write-flag やピン済みガード式を lib/ へ動かすと台帳との照合が壊れる

迷ったら、動かした後に `node scripts/preflight.mjs --changed` で確かめること。

## 2026-09-06: 言語切替ツールの回帰検査

`inject_lang_switcher.py` は手動保守ツールとして残す。その既存テスト
`inject_lang_switcher_test.py` は実行経路が無かったため、SEO Validation の
無条件ステップへ接続した。`preflight.mjs` も同じ行から取り込む。
挿入・再生成・冪等性・アンカー無し・日英ラベルを検査する。
一時コピーで Cookie の SameSite 属性を変えると exit 1 になることを確認した。
これは検証漏れの修正であり、不要テスト削除の実績や自動化率の加点にはしない。

### AIによる設計採用の記録

`node scripts/feature-score.mjs --record-design <既存候補ID> --decision-file <JSON>` は、設計文書・受入条件・既存根拠に結び付くAIの採用判断をバックログへ保存する。採用は点数から自動決定しない。リスク付き候補の承認を代替せず、既存判断を上書きしない。通常の採点とロードマップの両方が採用した文書を表示する。具体例は `docs/designs/obsidian-nested-destinations.md` と `folder_pick_ux.design_decision`。
