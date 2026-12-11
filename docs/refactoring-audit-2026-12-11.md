# SimpleMemo Web のリファクタリング調査と次版の実施計画

対象は `simplememofast/simplememo` の `09158e9ba4469dc728e127c1c9116f6fea05ad26`。調査日は 2026-12-11。ファイル名・行番号・件数はこの版を基準とする。

**次版で先に守るのは、利用者が保存したメモ、フォームの送信結果、アプリへの遷移の3点。** この3点に対する最初の変更は、架空のデータだけでこの3点を再現するテストに絞る。次に HTML の生成・配信・計測を小さく分ける。公開や投稿を制御するコードは、それを呼ぶ仕組みと検査の対応が確認できた段階で別の PR にする。

本稿の件数は Git 管理下のファイルの集計結果である。実装案・追加テスト・出荷条件は今後の作業を示す。既存テストのファイル名は検証対象を示すもので、実行結果は別途記録する。実機でのアプリ遷移、CDN、実際の問い合わせ受信や解析サービスの配信状態は静的な調査からは判断できない。

今回実装した範囲は検索語の集計だけで、[PR #2547](https://github.com/simplememofast/simplememo/pull/2547) に分けた。第6節に実行結果を記録した。

## 1. 変更がどこまで広がるか

### ソースと生成物の内訳

追跡ファイルは 5,685。うち `.js`、`.mjs`、`.cjs`、`.py` は計 640 ファイル。表の行数は各ファイルの改行数で、コメント・テスト・生成物・過去の調査用コードを含む。行数を削減目標に使うと、検査や翻訳資産の削除を成果として数えてしまう。

| 領域 | 4拡張子のファイル数 | 行数 | 主な変更単位 |
|---|---:|---:|---|
| `scripts/` | 360 | 110,525 | HTML生成、SEO、リリース判定、運用、性能 |
| `growth/` | 128 | 27,951 | 取得、集計、実験、証跡の突合 |
| `js/` | 103 | 7,821 | 13本の直下スクリプト、90本の言語別出力 |
| `functions/` | 13 | 1,234 | Pages配信、地域別計測、アンケート中継 |
| `tools/` | 6 | 1,262 | ローカル画像合成、配信、テスト |
| `memo-inbox/` | 2 | 213 | ローカル保存、バックアップ、表示 |
| `docs/` | 28 | 2,362 | 過去の調査・検算。現行配信経路とは別に扱う |
| **計** | **640** | **151,368** | このほか 29 ワークフロー、11 SQL、HTML 内の処理がある |

静的ファイルも変更の中心になる。たとえば `scripts/perf/` の 564 ファイル中 508 は CSS。共通のスタイルを直す前に、派生 CSS の作成手順と出力先を確認する必要がある。HTML や言語別 JS の同一部分を一律にまとめると、次の生成で元に戻ったり、キャッシュされたページが古い名前のファイルを参照したりする。

### ページ数の照合

`data/i18n/pages.json` の `pages` と `existing` を展開し、各言語の HTML と3本の子サイトマップの `<loc>` を照合した。URL は `index.html` をディレクトリ形式に、その他の `.html` を拡張子なしに変換して比較した。

| 項目 | 実測 | 何を固定するか |
|---|---:|---|
| 管理対象の HTML | 2,540 | 254主題 × 10言語。各ファイル名は一意 |
| 編集済みの原本 | 458 | 日本語240、英語210、他8言語各1。原本を翻訳で上書きしない |
| 生成対象 | 2,082 | 原本との差分。翻訳元の言語は254主題中、日本語240、英語14 |
| 子サイトマップ内の異なる URL | 2,332 | 日本語251、英語246、その他1,835。登録外の URL は0 |
| 登録済みでサイトマップ外 | 208 | 208件すべてで robots の `noindex` を確認。言語メニューからは辿れる設計 |
| 登録外の HTML | 5 | 旧管理画面3件、`fixtures/engine-divergence.html`、`docs/press-release-next-media/preview.html` |

10言語は `ja`、`en`、`zh-Hans`、`zh-Hant`、`ko`、`es`、`pt-BR`、`id`、`ar`、`tr`。URL からの推定だけでは誤る。簡体字は `/zh/`、Memo Inbox の英語は `/memo-inbox/`、日本語は `/ja/memo-inbox/`。ルート配下が常に日本語という仮定は使えない。

登録済み HTML の文字列照合では、`data-site-header` が2,540件、`app-store-tracking.js` が2,459件、`data-ga4` が2,480件、`data-ahrefs` が2,099件、`/js/lang.js` が120件。これらは**ファイルに含まれる印の件数**であり、実行・同意・計測件数は表さない。共通部品の変更では、件数に加えて「どの URL に何があるか」の集合を変更前後で照合する。

## 2. 次版で先に追加する回帰テスト

### W1　Memo Inbox の保存、復元、書き出し

**現状。** `memo-inbox/core.956223ee98e9.js` 6–70行はバックアップの読込、検索、競合処理、Markdown 出力を持つ。83行以降は ZIP の組み立て。`memo-inbox/app.2233c4a06867.js` 8–16行は、前回読み出した文字列と保存先を比較し、サイズと内容を検査してから保存し、成功後に画面側の基準値を更新する。71–101行ではバックアップとテキストを異なる規則で取り込む。

翻訳のテストにはメモ用スクリプトの処理例がある。一方、追跡済みのテストから実際の `parseBackup` と `mergeNotes` を直接呼び、復元結果を検証する経路は今回の検索で確認できなかった。データの互換性を確認するテストを表示変更より先に置く。

| 入力・操作 | 維持する結果 |
|---|---|
| v1 の JSON を復元、保存、再読込 | `memo-inbox-v1`、本文、タグの順序、日時、削除状態を保持する |
| 同じ ID と同じ内容、同じ ID と異なる内容を順に取り込む | 同一はスキップ。異なる内容は別の ID で両方残す。追加・除外・競合の各件数も比較する |
| 4 MiB 境界の UTF-8、5,000件境界、壊れた JSON、重複 ID | 成否を固定し、失敗前後で保存済みの文字列が不変。ファイルサイズと整形後の保存サイズの両方を試す |
| 読込不能、書込容量不足、別タブの更新 | 既存データを上書きせず、保存に失敗した編集内容をコピーできる。再読込を求める表示も確認する |
| ごみ箱、同じ表題、結合文字、絵文字、空の表題 | バックアップはごみ箱を含む。Markdown ZIP はごみ箱を除き、連番と名前、本文、UTF-8、CRC を別の ZIP 読取器で確認する |
| 全角・半角、同じ更新時刻、複数タグ | 検索は NFKC と小文字化、更新日時降順、同時刻時の ID 順。タグは完全一致を保つ |

**分け方。** `core` の関数をそのままテストできる。競合で使う ID は既存の `makeId` 引数から固定値を渡す。次の段階で保存読み書きの境界だけを切り出し、`persist` の検査順と更新順を保つ。比較が `JSON.stringify` に依存するため、プロパティ順を変える整理でも競合件数が変わり得る。永続形式・同一判定の改善は個別の仕様変更として扱う。言語別の `js/i18n/*/app.*` と `core.*` は元ファイルから再生成し、実際に HTML が読み込む組合せを確認する。

### W2　問い合わせとアンケート

送信経路ごとに成功の意味が異なる。HTTP が 2xx だったことだけで入力欄を消去しない。

| 項目 | 問い合わせ | ロードマップのアンケート |
|---|---|---|
| 入口 | `contact.html`、`js/contact-form.js` | `roadmap/index.html` 619–666行、各言語版 |
| 経路 | ブラウザから `/v1/inquiry` へ | 同一オリジンの `/api/survey` を経て `/v1/survey/response` へ |
| 成功 | `success === true`。自動返信表示は `auto_replied` に従う | `ok` 成功でフォームを無効化。送信完了のイベントに自由記述は渡さない |
| 失敗 | 429、送信不能、一般エラーを区別し、再入力不要にする。メールの連絡手段も残す | 受付停止・上限・空回答・通信失敗を区別し、送信ボタンを戻す |
| 回帰の土台 | `scripts/contact-form.test.mjs` の DOM と fetch の代替実装 | `functions/api/survey.js` の Handler をローカルで直接呼ぶテストを追加する |

問い合わせでは本文に見出しと記入済みの再現手順が加わる。合成後の 3,999・4,000・4,001 文字、改行、絵文字、任意欄の空白、入力した端末情報と未入力を区別する。成功時だけフォームとカウンターを初期化し、エラーの読み上げ属性とフォーカスも検査する。`currentLocale()` は英語とそれ以外の2系統。たとえばアラビア語版の表示文は `SimpleMemoI18n.text` で差し替わる一方、送信時の区分は `ja` になる。10言語の表示と送信値を別々に期待値にする。送信値の拡張には API 側の合意が必要になる。

アンケート中継は `functions/api/survey.js` 31–57行に語彙と上限、58–135行に読込・転送・応答の変換、138行以降にメソッド別処理がある。テストでは実通信を禁止し、架空の応答で次を固定する。

- POST 成功、OPTIONS 204、その他 405、入力不備。転送回数を確認し、回答が保存されたと誤認させる表示を避ける。
- `survey_disabled`、`db_unavailable`、`rate_limited`、`empty_response` をページが表示できる形で維持する。未知の上流エラーは `survey_unavailable`、非 JSON と通信失敗は 502 系の既存応答を比較する。本文の再掲や自動再送は加えない。
- 16 KiB 付近の日本語と英数字について、申告された長さと読込後の文字列の長さを区別する。単位の統一は独立した互換性レビューを経る。自由記述・メール・同意欄は合成データのみ使用する。

最初は応答を UI の状態に写す部分をそれぞれ独立した関数にする。処理を共通化する場合も、入力の保存、成功の判定、送信先の選択は各フォームに残す。

### W3　メールからアプリに戻る経路

`.well-known/apple-app-site-association` の対象は `/verify` と `/compose`。`_headers` 121–152行に配信形式と検索制御があり、`scripts/site_translation_units.py` 220行付近で多言語版の戻り先を生成する。`verify.html` 48行以降はコード表示を数字最大6文字に限定し、空欄時に代替表示を使う。

1. AASA の JSON、2つの対象パス、配信の Content-Type、直接取得できることを確認する。`scripts/check-url-normalization.mjs` と `scripts/site-route-inventory.test.mjs` で URL の分類も保持する。
2. ダミー値で言語ごとのリンク先、クエリとフラグメントの保持、コード表示、アプリ未導入時の画面を比較する。検証に使う URL の値や本文を CI ログに保存しない。
3. リンクのパスやメール記載 URL を変更する場合だけ、Web・API・iOS の3者で旧版と次版の組合せを確認する。iOS のアプリ導入済み・未導入の挙動と Apple のキャッシュ反映は別に実機で確認する。

## 3. 配信と生成を小さく分ける

### W4　URL 変換と配信ポリシー

`functions/_middleware.js` は509行。`onRequest` は347行から末尾までに処理順、HTTP 応答の作成、下流呼出しを持つ。最初に経路ごとの期待結果を固定し、URL の変換を通信しない関数として抽出する。入口と下流呼出しは既存の場所に残す。

| 経路 | 変えてはいけない動作 | 主な検査 |
|---|---|---|
| 旧管理画面 | 専用処理の 410 を維持。停止済みの投稿処理を起動しない | `scripts/admin-retirement.test.mjs` |
| サイト内部の作業資料 | 公開ポリシー通りに非配信。配信対象のダウンロード資料と区別する | `scripts/check-publication.mjs` |
| 別名ホスト、旧 URL、言語指定 | 対象をまとめて1回の 301 にし、既存の広告計測パラメータを保持。廃止扱いは 410 | `scripts/check-url-normalization.mjs` と `scripts/check-internal-redirects.mjs` |
| ダウンロード資産 | 種類ごとの索引制御が 200 と 304 で一致。バイナリの本文を作り替えない | `scripts/cache-contract.test.mjs`、URL検査 |
| HTML | 取得後に地域別の規則を適用。本文のない HEAD にも必要なヘッダーを付与 | `scripts/ga4-consent-region.test.mjs` |

比較対象には status、Location、キャッシュと索引のヘッダー、下流取得の回数、および未加工の本文を含める。`_redirects` にもある旧 URL は、同じ入力表を使って差を確認する。Functions と Pages 単体で異なる仕様は表の列を分けて残す。配信対象の正本は `data/publication-policy.json`。自動作成される領域を手で直さない。サイトで非配信の文書も公開リポジトリから読めるので個人情報や秘密値は置かない。

### W5　計測の可否とキャッシュ

`functions/lib/ga-geo.js` 109–120、256–319行には、地域の判断、HTML の書換え、レスポンスの扱いがある。Google と Ahrefs では対象地域に差がある。判定結果を「両方なし」「Ahrefs のみ」「両方を許可」の3通りに分けて検査する。対象外の文書や処理できない場合は現行の静的既定状態を守る。

- 国不明、保護地域、両者の適用範囲が異なる地域、許可地域、地域フラグありの条件を比較する。静的 HTML と書換え後の HTML、CSP の許可先、タグの順序を組み合わせて検査する。
- GET、HEAD、条件付き取得、HTML でない資産、404、書換え器が使えない場合について、本文、ETag、Last-Modified、Content-Length、CDN のキャッシュ可否を固定する。変更前後で第三者への送信対象を増やさない。
- `functions/assets/home-perf/_middleware.js` は対象形式と内容ハッシュを確認して、長期保存できる資産を限定する。manifest は再検証する。HTML の方針と混ぜず、読み取り回数・サイズ・ヘッダーの契約を保つ。

### W6　翻訳と SEO

`scripts/build_site_translations.py` 221–419行の `translate_document` は、翻訳単位の復元、リンクや資産の書換え、動的文言の注入、見出しなどの最終処理が連続する。変更順に意味があり、元の文字列を指すオフセットと置換後のオフセットは混ぜられない。

| 順序 | 分離する責務 | 受け入れ条件 |
|---|---|---|
| 1 | `site_translation_units.py` と `site_translation_validation.py` の抽出・復元 | 単位 ID、原文、保護記号、入れ子、数値、固有語、ファイル名、リンクが一致。不完全な翻訳は生成前に停止 |
| 2 | `map_reference`、`map_srcset`、CSS 内 URL | 既存のページ対応、アンカー、クエリ、フラグメント、画像候補、RTL の向きを保持 |
| 3 | `site_translation_dynamic.py` と `data/i18n/dynamic-text.json` | 承認済みの UI 文だけを置換。利用者のメモ、既存の URI、計測値は変えない |
| 4 | 共有ヘッダー、FAQ、検索用 CSS、編集リンク | 同じ入力で2回実行して差分ゼロ。生成し直した HTML と資産のハッシュが一致 |
| 5 | `localization_registry.py`、`generate_sitemap.py`、`sitemap_lastmod.py` | 言語メニューの集合と検索対象の集合を区別。全 URL と言語対応が一致し、本文未変更なら更新日を動かさない |

生成チェックの終了コードと出力文も契約である。`scripts/lib/translation-check.mjs` は未翻訳、日付、未登録、古い出力、中断を区別する。見た目だけのログ変更でも判定が変わる。出力文を変更する場合は、まず同じ意味の結果を返すテストを両方に置く。

`js/i18n/` の90ファイルは SHA-256 で36種類だった。30は辞書、残りは6種のスクリプトが10言語に展開されたもの。共通 URL 化を検討するには、転送量、キャッシュの再利用、従来 URL の寿命を先に測る。ファイル数だけを理由に削除しない。

### W7　ブラウザ表示、アクセシビリティ、性能

| 対象 | 変更案 | 観察する差分 |
|---|---|---|
| `js/site-chrome.js`、`js/lang.js`、`scripts/sync_shared_chrome.py` | 読み込まれた言語、言語の選択、ナビゲーションの開閉を個別に確認してから共通部を抽出 | キーボードの移動、現在言語の読み上げ、見出し、目次、タイトル・canonical・リンク先、JavaScript 無効時の遷移 |
| `js/home-compose-motion.js`、`js/home-depth.js`、`js/home-film.js` | アニメーションの開始・停止を各機能の小さな関数に閉じ込める | 動きを減らす設定の途中切替、画面外からの再表示、同じイベントの重複、動画の再試行と手動再生 |
| `js/obsidian-*.js`、`js/meeting-template-tools.js`、`js/aes-gcm-demo.js` | 入力の加工と DOM 操作を分離し、例示用データ、コピーする値、翻訳文を区別 | 日本語・空白を含む URI、テンプレートの改行、コピー失敗の表示、サンプルの復元。入力を計測に含めない |
| `scripts/perf/build_home.py`、`assets/home-perf/` | トップページの原本・フォント・画像・manifest を一緒に管理 | インライン CSS の順序、フォントの文字集合、AVIF と代替画像。現状の資産は AVIF 75、WOFF2 52、WebP 1、manifest 1 |
| `scripts/perf/search-css-profiles.json` | 5ページの派生 CSS は元の `assets/css/` と対応させ、該当分のみ再作成 | 320・390・768・1440 CSS px、長いテキスト、メニュー展開、RTL、WebKit と Chromium の差分。元 CSS と出力のハッシュも確認 |

性能比較では `scripts/perf/summarize.py` と `.github/workflows/pagespeed-audit.yml` を基準にする。Lighthouse 12.8.2 の同じ条件で、日本語・英語とローカル・本番を区別し、それぞれ3回測る。現行の自サイト分の TBT 予算は 200 ms。Google タグの影響を差し引く係数は 0.5 で、影響を読めない場合は全体値を使う。タグの監視値 1,200 は別指標。計測を消したり、測定条件を変えて改善と判断したりしない。

### W8　ストア誘導と流入計測

`js/app-store-tracking.js` の経路選択、イベント属性、クリック、表示判定は順に 70–130、132–175、177行以降、232行以降。現在の HTML に `data-sitewide-app-routes` は0件。`scripts/enable-sitewide-app-routes.mjs` は名前に反して、退役済みの設定を取り除き既存タグの版を揃える。変数名・ファイル名の変更前に、役割を利用者向けの説明と CLI のヘルプに明記する。

- App Store 直リンク、Smart App Banner、QR、Universal Link、過去の経路の分類を分ける。検索用の正規化と、ストアへのパラメータ引継ぎも別の処理として保つ。
- 現行のクリックのイベント名と属性、表示率 50% の境界、同一要素で何回計上するか、監視機能のないブラウザの挙動を固定する。計測対象外ページへスクリプトを追加しない。
- 旧経路のコード削除は独立した変更にする。HTML に埋め込む版と全言語への波及の確認が必要になる。現に掲載中の CTA の行き先と、前月までの集計が一致することを `growth/lib/cta-tracking.test.mjs`、`scripts/qr-routing.test.mjs`、`growth/tests/full-funnel-retirement.test.mjs` で確認する。

## 4. 検査、集計、運用コードの扱い

### W9　CI で何が検証されるかを記録する

`.github/workflows/seo-check.yml` の `seo-check` は `seo-core`、`seo-translations`、`seo-pages`、`seo-generators`、`seo-company` の5ジョブを集約する。運用観測は `scripts/lib/routine-ci-scope.mjs` による条件や `routine-health` も確認する。条件による省略は検証済みと数えない。

`.test.mjs` は85ファイル。29ワークフロー内にそのリポジトリ相対パスが文字列で現れるのは53件だった。差の32件には別のテストから読み込まれるものやワイルドカード経由のものが含まれる。

| 例 | 読み込み経路・扱い |
|---|---|
| 旧管理画面、運用アクション、互換性の検査 | `scripts/refactor.test.mjs` 1–6行から import |
| ストア誘導と経路一覧 | `growth/lib/cta-tracking.test.mjs` から import |
| 運用の診断 | `scripts/autopilot-diagnostics.mjs` の `--selftest` が動的に読み込む |
| ホーム画面のセクション | `home-sections.yml` の `section*.test.mjs` |
| 検索用 CSS の保護、月次集計の互換性 | `scripts/perf/search_css_safety.test.mjs` と `growth/tests/full-funnel-retirement.test.mjs` は、今回の調査ではワークフローや他テストからの呼出しを特定できなかった。前者は `scripts/perf/search-css-profiles.md` に手動手順あり |

**提案。** CI で、対象ファイル、起点のジョブ、直接実行か間接実行か、実行数、失敗・スキップ件数、対象の SHA を記録する。上記2本は第6節のローカル検査に含めた。CIでの重複がなければ既存のテスト入口へ接続する。`scripts/preflight.mjs` 35行付近の `TEST_FILE_RE` は `scripts/` と `growth/lib/` の直下だけを認識する。上の2本を単にワークフローに追記した場合、`scripts/perf/` と `growth/tests/` は同じ扱いにならない。対応する入口の追加と `scripts/refactor.test.mjs` の抽出テストを組み合わせ、引数・実行順・不明なコマンドを受理しない性質を維持する。

`scripts/lib/preflight-runner.mjs` 64行以降は、書込みを伴う生成器の検査だけを一時コピーで行う。コピー作成失敗時には検査を失敗させる。単純に全コマンドを同じ作業先で並列化しない。隣接する API・iOS のデータ、JST の日付境界、Git 履歴による差分は、3リポジトリの SHA と検証日を記録して切り分ける。

### W10　SEO 判定とファイル走査

`docs/refactor-behavior-preservation-2026-09-30.md` の整理により、すでに `scripts/lib/seo-page.js` と `scripts/lib/seo-site.js` に判定が分かれ、列挙は `scripts/lib/site-files.js` に集約されている。この構造を使い、次は各スクリプトが選ぶ除外対象、読み取り失敗の扱い、遅延列挙の要否をテスト表にする。

`scripts/seo-check.js` 90–121行はページ単位、サイトマップ、robots、URL、配信規則、孤立ページ、情報鮮度の順で集計する。終了コードは正常0、警告1、エラー2。ファイル名だけでなく出力順、警告とエラーの区別、事実確認日の境界も `scripts/lib/refactor-behavior.test.mjs` と既存の自己テストで保つ。過去の検証件数は今回の実行件数に加算しない。

### W11　集計と実験

集計は入力の可用性、算出結果、公開用の表現の3段階を分ける。`growth/lib/gsc-privacy.mjs` の公開用加工を維持し、個々の検索語や利用者の内容をテスト用ファイルやログに転記しない。

| 変更箇所 | 守るべき境界 | 比較方法 |
|---|---|---|
| `growth/lib/bigquery.mjs`、`gsc.mjs`、`growth/scripts/ingest-*.mjs` | 観測期間、取込完了、欠測、集計可能なゼロの区別 | 合成データで日付の欠落、重複、最終日未確定、境界時刻を個別に投入 |
| `growth/queries/`、`growth/sql/` | 流入元、分母、期間、イベント、重複排除、クエリ定義の版 | `growth/tests/ga4-*-sql.test.py` 4本と `scripts/check-query-definitions.mjs --check` を組み合わせる |
| `growth/lib/company-evaluation.mjs` | 準備・実行・完了を分け、同じ実験を二重に確定しない | 206、262、310行付近の境界で、根拠の変更、処理の中断、再実行を模擬。判断と保存件数を比較 |
| `growth/scripts/revenue-series.mjs`、`data/revenue-series.json` | 元データの観測日と公開側の集計を区別 | 同じ入力での差分と、隣接リポジトリの更新に伴う鮮度差を分けて報告。数値や閾値を都合よく変更しない |

### W12　運用アクションと外部公開

大きいファイルのうち、`scripts/autopilot-act.mjs` は5,869行だが、3,131行から5,610行付近には自己テストが集中する。`scripts/devlog-syndication.mjs` も3,352行中2,197行から自己テストが始まる。関数の移動は、動作とテストの両方に影響する。

| 場所 | 最初に分ける候補 | 保存する契約 |
|---|---|---|
| `autopilot-act.mjs` 574–594、1,248、1,402行付近 | アクションの導出、既存台帳への統合、再判定の各入力と出力をテストで固定 | 同じ順序、担当、保留理由、重複抑制、終了判定。確認不能なら未完了 |
| 同 2,108、2,231、5,699行付近 | 実行結果の解釈を入出力処理から切り離す | 不明と失敗の区別、診断の優先順位、同一記録での再実行結果、書込回数 |
| `devlog-syndication.mjs` 1,317–1,536行付近 | Markdown の整形、表・リスト・コードの処理 | 媒体ごとの見出し、リンク、開示文、公開済み記事との対応を合成例で比較。外部送信は行わない |
| `autopilot-publish.mjs`、`decision-monitor.mjs` | 検証結果と公開可否の対応を明示する | 検証した内容が変わったときは再検証。停止・承認・予算・追記制限を維持 |

`scripts/autopilot-act.mjs` のパス文字列は `data/` 配下の JSON 12ファイルと3ワークフローに現れる。すべてが実行時依存とは限らないが、移動時の照合が必要になる。`scripts/README.md` のとおり、生成器とガード式の検査は走査範囲が限定される。CLI のパス、フラグ、公開する関数、判定式は当面そのままにし、まず副作用を持たない処理を1組だけ取り出す。

### W13　共通化を見送る場所

- `scripts/decision-monitor-local.py` と `scripts/routine-observer-local.py` は行構成が近い。どちらも退役済みの処理を止め、旧フラグに対して JSON と終了コード2を返す。個別に検査する対象が異なり、統合の利益が小さい。
- `scripts/lib/jst.mjs` の `todayJst`、`autopilot-act.mjs` の `jstToday`、`pr-evaluation-due.mjs` の `todayJst` は引数の型や実装が異なる。境界は JST 0時の直前・直後、月末、年末、うるう日で確認する。集計定義のハッシュを含むファイルは別途レビューする。
- レビュー返信、段階公開、リリースの3つの判定は、`scripts/check-{review,rollout,release}-gate-pin.mjs` で依存ファイルと指紋を照合する。一部の計算はすでに共有されている。実行側と照合側で指紋が一致しないときの停止を保ち、承認や指紋の更新を機械的に一括処理しない。
- `tools/package.json` の現行コマンドは画像合成とローカルサーバー。`tools/generate-all.js` と `generate-slide.js` が参照する追加 SDK は現行の依存一覧にない。現行の `tools/server.js`、`server-guard.js`、`compose-slides.js` を `scripts/tools-runtime.test.mjs` で検査し、別用途の生成や退役済み投稿を通常の起動に組み込まない。

## 5. 次版の実施順序と切り戻し

| 順序 | PR の粒度 | 出荷前に確認すること | 止める条件と戻し方 |
|---|---|---|---|
| 1 | W1–W3 のテストを保存・フォーム・遷移の単位で追加 | 変更前の実装で既存挙動を再現し、異常系で期待通り失敗する。実サービスへの送信は0 | 現行挙動と期待の差は先に調査し、仕様変更を混ぜない |
| 2 | W9 のテスト呼出し、W10 の列挙条件を明示 | CI とローカルの対象一覧、実行本数、順序、終了状態を比較 | 既存検査が消える場合は接続変更を戻す |
| 3 | W1、W2 の内部処理を機能ごとに分離 | 保存形式と送信 JSON、失敗時の入力、翻訳済み画面の一致 | 復元件数・送信回数の差で停止。コードと参照先の資産を一緒に戻し、利用者の保存データは変更しない |
| 4 | W6–W8 の生成と表示を1処理ずつ整理 | 同じ入力での再生成差分、全言語とサイトマップ、主要幅の視覚比較、計測対象を確認 | 予定外の URL・文言・資産変更で停止。原本、生成物、manifest を同じ単位で戻す |
| 5 | W4、W5 の配信規則を別 PR で整理 | 301、404、410、304、HEAD、地域別の本文・ヘッダー、キャッシュを比較 | 配信可否や地域差が変われば停止。直前の配信ロジックへ戻し、再取得結果を確認 |
| 6 | W11、W12 の集計・運用を分けて整理 | 過去分と同一の合成入力で判断・出力・処理順が一致。照合先が有効 | 観測欠落や重複処理があれば公開を止める。処理済みの台帳を巻き戻さず、反映済み範囲を先に照合 |

### 開発者が再確認する手順

作業ディレクトリはリポジトリ直下。Node は SEO Validation と同じ 24.22.3 を使う。画像合成は `tools/` のロックファイル、SQL テストは `growth/tests/requirements-sql.txt`、トップページ資産は Python 3.13 と `scripts/perf/requirements-fonts.txt` に従い、Python の2環境は分ける。依存物のハッシュ検証を維持する。

```sh
# 主要な互換性、ルーティング、送信結果
node --test scripts/refactor.test.mjs scripts/contact-form.test.mjs scripts/qr-routing.test.mjs
node --test scripts/cache-contract.test.mjs scripts/ga4-consent-region.test.mjs scripts/ga4-tag-order.test.mjs
node --test growth/lib/cta-tracking.test.mjs scripts/perf/search_css_safety.test.mjs growth/tests/full-funnel-retirement.test.mjs
node scripts/check-url-normalization.mjs
node scripts/check-publication.mjs --check

# 制作物の差分と索引の整合性
python3 scripts/build_site_translations.py --selftest
python3 scripts/build_site_translations.py --check
python3 scripts/sync_shared_chrome.py --check
python3 scripts/generate_sitemap.py --check
node scripts/check-css-version.mjs
node scripts/seo-check.js

# CI から導出したローカル検査の範囲と実行
node scripts/preflight.mjs --list
node scripts/preflight.mjs
```

ローカル一括検査には個別コマンドとの重複がある。件数を合算しない。対象機能の検査を先に実行し、全体確認は1回にまとめる。条件付き処理、シェル変数を含む処理、ブラウザ実測、SQL、外部連携は導出対象と実行履歴を個別に照合する。0件、未実施、スキップ、失敗、成功を区別する。

### リリース記録に残す項目

- 対象ブランチと検証した SHA、実施日、必要に応じて隣接2リポジトリの SHA。自動生成したファイルの一覧と、意図した URL の変更範囲。
- 検証済みの PR の内容、集約ジョブの結果、マージ後のファイルの一致。squash 後のコミット ID は検証時の ID と異なる。マージ後にファイルの内容で確認する。
- `README.md` と `.github/workflows/auto-merge.yml` によると、Web は main の更新で Cloudflare Pages の本番デプロイが始まる。マージ、デプロイ完了、実際の配信確認を別々に記録する。iOS のバージョン更新や API の反映はそれぞれのリリース記録で確認する。
- 公開用の連絡は対象機能、確認結果、既知の制約のみ。秘密値、個人名、問い合わせ本文、メモ、検索語、実際の認証用 URL は記録しない。

## 6. 今回の実装と検証結果

### 検索語の集計処理を共通化

`growth/lib/clusters.mjs` の `summarizeClusters` は、表示回数・クリック数の合計と掲載順位の加重平均を求める処理を、通常の集計と会話形式の語の集計に重複して持っていた。今回の変更で集計先のリストに会話形式の集計を条件付きで加え、トピック別、分類別、全体と同じ加算処理を使う。トピック別と分類別で重複していた表示・クリックの構成比も `finishWithShares` にまとめた。グループの作成時に複製していた未使用の分類情報を省いた。

順位が未取得、0以下、非有限でも、表示回数とクリック数には加える。掲載順位の加重平均では当該行の表示回数を分母にも入れない。全体のクリック数が0ならクリック構成比は `null` とする。分類ルール、分類バージョン、出力するJSONのキー・順序、検索語の公開範囲、表示ページに変更はない。

- Node.js 24.22.3。既存の `node --test growth/lib/measurement.test.mjs` は6件合格。境界条件を2件追加し、変更前と変更後の実装でともに8件合格した。会話形式の順位加重、順位欠損、同数時の並び、0と未定義の区別を確認した。
- 作業用ディレクトリで実行した `node scripts/autopilot-data.mjs --selftest` と `node scripts/autopilot-data.mjs --check` はともに成功した。
- 保存済みの18期間、計40,788行の入力と、固定シード 20261211 で生成した欠損・空集合・非有限値・日英混在を含む1万組の入力で、旧実装と新実装に同じ入力を渡した。各結果は構造およびJSON文字列の両方で一致した。検索語自体は出力していない。比較スクリプトは一時検証用でPRには含めない。
- 変更は集計処理と自動テストの2ファイルに限られる。回帰があれば当該変更をrevertし、同期間の集計結果と照合する。データ移行は不要。

### 検証した範囲

- PR #2547 の先頭コミットは `fbb2e607f`。main の `fb0248935` と変更2ファイルの一致を確認した。関連する Node テストは下記の組み合わせで190件成功、失敗・スキップ0。前述の計測テスト8件を含む。
- Python 3.13 の専用環境で、合成イベントを使った GA4 SQL 4ファイルの77件が成功。集計定義8本の版・ハッシュを照合した。トップページの資産12件がバイト単位で再現した。
- SEO 検査は HTML 2,534件を処理。登録ファイル数と検査対象数は異なる。エラー0件、説明文の長さ1,584件とタイトルの長さ528件の警告で終了値1。変更前後の出力は同一だった。警告の修正には翻訳と検索表示の判断が必要になるので集計変更から外した。
- ローカルの Pages Functions で日本語と英語のトップは200かつ対応する言語属性、廃止済み管理画面は410、資料ディレクトリは404を確認。

```sh
node --test scripts/ci-security.test.mjs scripts/tools-runtime.test.mjs scripts/contact-form.test.mjs scripts/admin-retirement.test.mjs growth/lib/measurement.test.mjs growth/lib/ingest-gsc.test.mjs growth/lib/ai-gsc-export.test.mjs growth/lib/gsc-privacy.test.mjs growth/lib/cta-tracking.test.mjs growth/lib/analytics.test.mjs scripts/cache-contract.test.mjs scripts/ga4-consent-region.test.mjs scripts/perf/search_css_safety.test.mjs growth/tests/full-funnel-retirement.test.mjs
```

### W1・W2 の比較に使える動作例

次の独立した確認も成功した。架空のメモと応答だけを使った。ブラウザの保存容量、タブ間同期、実際の送信結果は別途確認する。リポジトリ直下で実行し、資産名が変わったときは同じ版の HTML の参照と合わせる。

```bash
set -eu
node --input-type=module <<'JS'
import assert from 'node:assert/strict';
import * as box from './memo-inbox/core.956223ee98e9.js';
import {onRequest} from './functions/api/survey.js';
const d = '2026-01-02T03:04:05.000Z';
const a = {id:'a',title:'例',body:'Ｍｅｍｏ📝',tags:['a','b'],createdAt:d,updatedAt:d,deletedAt:null};
const b = {...a,id:'b',deletedAt:d};
const rows = [a,b];
assert.deepEqual(box.parseBackup(box.backup(rows)), rows);
assert.deepEqual(box.filterNotes(rows,{query:'memo'}),[a]);
assert.deepEqual(box.filterNotes(rows,{trash:true}),[b]);
assert.deepEqual(box.exportEntries(rows).map(e=>e.name),['0001-例.md']);
assert.throws(()=>box.parseBackup(box.backup([a,a])),/duplicate/);
const changed = {...a,body:'別の原稿'};
assert.deepEqual(box.mergeNotes([a],[a,changed],()=>'new'),{
  notes:[a,{...changed,id:'new'}], added:1, skipped:1, conflicts:1,
});
const many = Array.from({length:5000},(_,i)=>({...a,id:'m'+i}));
assert.equal(box.parseBackup(box.backup(many)).length,5000);
assert.throws(()=>box.parseBackup(box.backup([...many,a])),/5,000/);
const json = box.backup(rows);
const padded = json + ' '.repeat(box.MAX_IMPORT_BYTES-new TextEncoder().encode(json).length);
assert.deepEqual(box.parseBackup(padded),rows);
assert.throws(()=>box.parseBackup(padded+' '),/larger/);

for (const [code, reply, status, expected] of [
  [200, {ok:true}, 200, {ok:true}],
  [429, {error:'rate_limited'}, 429, {error:'rate_limited'}],
  [404, {error:'not_found'}, 404, {ok:false,error:'survey_unavailable'}],
  [500, 'html', 502, {ok:false,error:'upstream_error'}],
  [0, null, 502, {ok:false,error:'upstream_unreachable'}],
]) {
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    if (!code) throw new Error('offline');
    return new Response(typeof reply==='string'?reply:JSON.stringify(reply),{status:code});
  };
  const request = new Request('https://example.invalid/api/survey',{method:'POST',body:'{}'});
  const response = await onRequest({request});
  assert.equal(calls,1);
  assert.equal(response.status,status);
  assert.equal(response.headers.get('cache-control'),'no-store');
  assert.deepEqual(await response.json(),expected);
}
console.log('Memo Inbox and survey checks passed');
JS
```

### simplememo の変更履歴

全 5,685 ファイル中、対象は 612 本。対象に触れた履歴は 333 件、変更されたファイルは 524 本。以下は変更回数の上位10本。

|対象|変更回数|基準版の行数|同じ変更に最もよく含まれた別ファイル|同時変更回数|
|---|---:|---:|---|---:|
|`scripts/check-css-version.mjs`|24|227|`scripts/perf/build_home.py`|6|
|`growth/lib/company.test.mjs`|21|497|`growth/lib/company-loop.mjs`|11|
|`functions/_middleware.js`|19|509|`scripts/build_site_translations.py`|6|
|`scripts/gsc-crawled-indexing.mjs`|19|936|`functions/_middleware.js`|3|
|`scripts/perf/build_home.py`|19|667|`scripts/perf/browser_checks.cjs`|9|
|`scripts/decision-ci.mjs`|18|698|`growth/lib/company.test.mjs`|5|
|`growth/lib/company-loop.mjs`|17|329|`growth/lib/company.test.mjs`|11|
|`scripts/autopilot-act.mjs`|16|5,869|`scripts/lib/codex-run-intake.mjs`|5|
|`scripts/build_site_translations.py`|16|586|`scripts/site_translation_pipeline_test.py`|9|
|`growth/lib/company-data.mjs`|14|412|`growth/lib/company-review.mjs`|5|

ホームページのビルドとブラウザ検査が9回、翻訳ビルドと検査も9回ともに変わった。生成側を動かす前の期待値を残し、同じ変更でテストの期待値をずらさない。

対象は`functions`、`js`、`scripts`、`growth`、`tools`、`memo-inbox` 配下の JS、MJS、CJS、Python。各章の基準コミットまで、2026-09-12 00:00 UTC 以降の第一親の履歴を使った。基準版に残るパスについて、同じコミット内の変更は1回と数えた。改名は追跡せず、同率の場合はパス順とした。行数は改行数。まとめて出荷した変更や生成物も含むため、同時変更は結合の強さを調べる手がかりとして扱う。
