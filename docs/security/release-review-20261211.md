# Web 配信前のセキュリティ対策と回帰試験

次回の配信では、表示と問い合わせの継続、地域ごとの計測方針、配信対象の区分をまとめて確認する。本書は 2026 年 12 月 11 日の開発時点の記録で、実運用での確認事項は末尾に示す。

## Web サイトと配信のセキュリティ確認

2026年12月11日 UTC に `simplememo` の `09158e9ba4469dc728e127c1c9116f6fea05ad26` を Linux 上で確認した。対象は静的ページ、Pages Functions、サイト運営ツール、公開前の自動検査。文書の追加に伴うサイトの動作変更はない。ローカルでは既存の表示・転送・管理画面の停止を再確認できた。実際の CDN 配信、地域別の通信、外部サービスへの送信、GitHub 上の権限はこの結果だけでは判定できない。

### 実行結果

| 対象 | 結果 | この結果が示す範囲 |
|---|---|---|
| Web・CI・地域別計測・問い合わせ・ローカルツール | 122件成功 | Node.js のテスト。画像の実生成とローカルサーバーの起動を含む |
| プレビューのキャッシュ検証 | 275件成功 | 合成データを使った承認、応答、結果の扱い。実環境のプレビューには接続していない |
| 自動公開、ブランチ処理、リリース判定 | 114件成功、3件スキップ | ローカルのテスト用 Git と合成データを使用。翻訳を再生成する任意の統合試験3件は標準設定で対象外 |
| 上記3群の合計 | **514件中511件成功、失敗0、スキップ3** | `node --test` の集計。以下の独立した検査は加算していない |
| URL 正規化、HTML 構造 | 1,372件成功、2,545面で構造の不整合0 | `scripts/check-url-normalization.mjs` と `scripts/check-script-tags.mjs`。転送先やタグの整合を確認 |
| 資格情報の検出規則 | 追跡5,685ファイルのうちバイナリ739件を除外、読取不能0、規則への一致0 | `scripts/check-secret-shapes.mjs` の自己テストと本検査。過去の履歴、バイナリ、規則にない形式は対象外 |
| データの配信方針 | JSON 90件中、配信34件、配信対象外56件。分類、参照、遮断の不整合0 | `scripts/check-publication.mjs` の自己テスト33件と本検査。GitHub の公開範囲は CI で別途照合する |
| ローカルツールの依存関係 | `tools` の固定版126パッケージを導入。実施時点の `npm audit --json` は全重要度で報告0件 | npm で照合できた既知の勧告。CDN 側のコンポーネント、Actions、本番インフラはこの件数に含まない |
| 分析用 SQL | 合成イベントの 69 件が成功。導線 41、行動履歴 18、行動を促すページ 10 | ハッシュを照合して導入した依存を使用。実データへの接続なし |
| SEO | 自己テスト81件成功。2,534面に対してエラー0、警告2,112件 | 内訳は説明文1,584件、タイトル528件。終了値1は `.github/workflows/seo-check.yml` が許容する警告。警告の解消は別途必要 |

### 守る機能と確認した対策

| 利用者・運用への影響 | 現在の制御と根拠 | 次の変更で維持する条件 |
|---|---|---|
| トップ、各言語、規約、問い合わせが表示できる | `_headers` は HSTS、CSP、フレーム表示拒否、MIME 判定制限、参照元・端末機能の制限を指定。静的資産の CORS を HTML と分ける | 日英のページで文字、画像、フォント、ストアへの導線が動作する。通信先を増やすときは用途・送信項目・許可範囲をレビューに残す |
| 旧 URL から正しいページに着く | `functions/_middleware.js` がホスト名と URL を正規化し、公開用ページと作業用ファイルを区別。配信の判断は `data/publication-policy.json` と照合 | 旧リンクは意図した宛先へ転送される。新しいデータは公開可否とサイトでの利用目的を先に決める。サイトで非配信でも公開 Git 履歴は閲覧できる |
| 地域ごとの計測方針を守る | 静的 HTML は計測を既定で停止。`functions/lib/ga-geo.js` と `scripts/ga4-consent-region.test.mjs` は EEA・英国・スイス・国不明の扱いと、許可地域だけの計測処理を確認 | 制限地域でタグの取得がないことを検証用ブラウザで確認。許可地域でも計測より先にページが使え、異なる地域向けの HTML を共有キャッシュに残さない |
| 検索・分析データに連絡先を残さない | `growth/lib/gsc-privacy.test.mjs` が検索語の連絡先の除外と集計の維持を確認 | レポートには集計値を使用。実際の検索語、問い合わせ本文、端末情報をログや PR に転記しない |
| 問い合わせで内容が失われない | `scripts/contact-form.test.mjs` が必須本文、任意情報の省略、文字数超過時の送信防止を検証 | 通常の問い合わせに不要な診断項目を付けず、長い本文を無断で切り詰めない。対象 API との接続確認はテスト用の宛先で行う |
| アンケートの成功・停止・再試行を区別できる | `functions/api/survey.js` は送信元情報がある場合に照合し、入力サイズと JSON を確認。応答は `no-store`。転送先を模擬し成功、受付停止、件数制限、未定義エラー、非 JSON、通信断の6例が期待どおり | 正常応答を維持し、受付停止中や通信断を成功として表示しない。試験では実データの送信・保存を行っていない |
| 更新後もページと画像がそろう | `_headers`、`functions/assets/home-perf/`、`scripts/cache-contract.test.mjs` は HTML の再検証と版付き資産の長期キャッシュを区別 | 内容の変わる HTML やエラーを長期固定しない。資産変更時は参照元と版をそろえ、通常表示と再読み込みの双方を確認 |
| 退役した管理画面・投稿処理が再開しない | `functions/admin/_middleware.js` と `scripts/admin-retirement.test.mjs` が 410 応答と旧投稿ジョブの停止を確認 | 旧管理画面は保存不可の 410 を維持し、外部へ投稿しない。通常ページの閲覧には影響を与えない |
| 画像作成ツールで作業を続けられる | `scripts/tools-runtime.test.mjs` が画像生成、ZIP 配布、ループバック限定の待ち受けを検証 | 依存更新時も実画像生成と ZIP の読み出しを試験。外部公開せず、選択した出力だけを扱う |
| 作成物と公開権限を切り分ける | `scripts/ci-security.test.mjs`、`scripts/autopilot-publish.test.mjs`、`scripts/autopilot-approval-check.mjs` が成果物の扱い、承認、公開名義を確認 | 生成結果はデータとして検証し、信頼する実行コードと分ける。承認、名義、検証対象のコミットが確認できない場合は公開しない |
| 関連する出荷判断が意図せず変わらない | `scripts/check-release-gate-pin.mjs`、`scripts/check-review-gate-pin.mjs`、`scripts/check-rollout-gate-pin.mjs` は Web 側の記録と対象ファイルの整合を確認 | 判定処理の実装や依存が変わるときは、その差分をレビューし、実行側でも照合する。公開側の検査成功だけで出荷済みとは扱わない |

### ローカルの動作と再現手順

Node.js 24.22.3、npm 11.19.1、Ruby 3.3.8、Wrangler 4.133.0 を使用した。静的ファイルのビルドは不要。次の検査はリポジトリ直下で Bash を使って実施できる。ツールのテストはローカルのポート3456を使う。

```bash
(cd tools && npm ci --ignore-scripts --no-audit && npm audit --json)
node --test --test-concurrency=2 scripts/{ci-security,cache-contract,ga4-consent-region,ga4-tag-order,admin-retirement,contact-form,tools-runtime}.test.mjs growth/lib/gsc-privacy.test.mjs
node --test --test-concurrency=2 scripts/perf/cache_access*.test.cjs
node --test --test-concurrency=2 scripts/{autopilot-publish,delete-branch-workflow,one-release-local-quality}.test.mjs
node scripts/check-secret-shapes.mjs --selftest && node scripts/check-secret-shapes.mjs
node scripts/check-publication.mjs --selftest && node scripts/check-publication.mjs --check
node scripts/check-url-normalization.mjs
node scripts/check-script-tags.mjs
node scripts/seo-check.js --selftest && node scripts/seo-check.js
```

追加で資格情報の参照範囲、公開の承認と名義、緊急停止、権限分担、監査の独立性、契約の網羅性、出荷判定処理の整合性を既存の検査で確認し、いずれも完了した。設定が実際に GitHub 上で有効かどうかは運用時に確認する。

Pages のローカル互換日は同梱ランタイムが対応する `2026-09-23` を使用。起動と再起動の両方で次を確認した。

| リクエスト | 観測結果 |
|---|---|
| `/`、`/en/`、`/privacy`、`/contact` | 200、想定言語とタイトル、`nosniff`、フレーム表示拒否、CSP の `object-src 'none'` |
| `/faq.html` | 301、転送先のパスは `/faq` |
| `/admin/` | 410、キャッシュ保存不可 |

Wrangler は `_redirects` の絶対 URL 指定1件を読み飛ばした。ホスト名の正規化はミドルウェアの検査対象。配信環境でのホスト別の挙動は未確認。実利用者の地域情報は取得せず、地域差はテスト用データで確認した。

### 次版の判定と復旧

1. **マージ前に Web 担当が確認する。** 機密情報や個人名の有無を公開前に点検する。最新の PR コミットで SEO Validation を確認し、キャッシュ関連変更にはプレビュー検査も適用する。今回のローカル検査は GitHub Actions 全体の実行を代替しない。
2. **配信担当が反映先を照合する。** `.github/workflows/auto-merge.yml` は対象ブランチの検証済みコミットを確認して squash する。`main` 更新で Pages 配信が始まるため、マージ後のファイル内容、対象のデプロイ、公開応答を個別に照合する。
3. **配信後に表示とプライバシーを確認する。** 日英の主要ページ、問い合わせ画面、転送先、地域別の計測、キャッシュの適用範囲を確認する。確認記録にはコミット、日時、期待値と実測値、担当を残し、入力本文や認証情報を含めない。
4. **異常時は新たな配信を止める。** 公開範囲の誤り、地域ごとの計測の不一致、主要ページの表示不能があれば、最後に確認できた版と比較し、該当差分を戻す PR を同じ検査に通す。復旧後は通常アクセスと再読み込みで再確認する。秘密情報が公開された場合は失効と再発行を優先し、履歴・配布物・ログの影響範囲を非公開で調査する。

### 付録　依存関係の再確認

`tools/package-lock.json` のルートを除く 150 項目にはすべて integrity がある。実際に導入する数はプラットフォームに依存する。`.github/workflows/*.yml` 29 本を対象に、単一行の外部 `uses` 参照 111 件がすべて 40 桁のコミット SHA で指定されていることを確認した。バージョン更新時は上流の変更内容と実行権限も確認する。

分析の検査はリポジトリ直下から以下で実行できる。

```bash
set -e
venv=$(mktemp -d)
python3 -m venv "$venv"
"$venv/bin/python" -m pip install --require-hashes --only-binary=:all: -r growth/tests/requirements-sql.txt
for s in funnel journey cta-pages; do
  "$venv/bin/python" "growth/tests/ga4-$s-sql.test.py"
done
```
