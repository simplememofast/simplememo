# SimpleMemo - Development Guide

このファイルは毎回のセッションで読み込まれる。**いま守る決まりだけを書く**（上限 16 KB。`scripts/refactor.test.mjs` が見る）。
経緯・実測・事故の記録は `docs/ops/` と `docs/perf/` に置いてリンクする。道具の入口は `scripts/README.md`。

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
- `claude/`・`Codex/` ブランチのPRは、**SEO Validation が成功したときだけ**自動マージされる

## Workflow

1. `claude/`プレフィックス（Codex は `Codex/`）のブランチで作業する
2. ページ・訳・共有の CSS / JS・共有の枠を変えたら `python3 scripts/site_build.py --write`。要る生成器だけを
   正しい順に回して確かめる（`--plan` で下見）。順番はこのファイルの `STEPS` だけにある
3. 押す前に `node scripts/preflight.mjs --changed`。変えた所に関係する検査だけを手元で回す
   （どれを選んだかは `--changed --list`。CI は全部を回す）。変更をコミットしてpushする
4. PRを作成する
5. SEO Validation が通ると auto-merge がマージする
6. Cloudflare Pagesが自動でデプロイする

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
- **記事の経路 `claude/article-<YYYYMMDD>` の承認は1回だけ**（2026-12-23 オーナー判断）。オーナーが Cloudflare の承認の画面で
  全文を読んで押したものだけを、その画面の仕組みが PR にする。GitHub の承認は待たず、検証が通れば自動マージ。
  変えてよい範囲は `scripts/lib/article-route.mjs`。この名前のブランチを手で作らない。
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
writes (except `press/` and `en/press/`, which it writes inlined itself) and the byte-pinned pages in `data/full-public-assets-manifest.json`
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
  spelled out in the script or added to `DYNAMIC` in `scripts/site_build_lib/css_text.py`.
- Right after the last inline block, these pages also carry the same chapter deferral
  as first-paint routes (`critical_css.DEFER`: from the third `.lp-section` or
  `.ce-chapter` on, `content-visibility:auto` until it nears the viewport). The
  generator keeps it with the inline blocks; `page_css_inline.py --write --defer
  [routes]` adds it to pages that do not have it yet. Pages with nothing to defer
  (fewer than three chapters or sections) and pages whose own head styles set
  `content-visibility` do not get it.
