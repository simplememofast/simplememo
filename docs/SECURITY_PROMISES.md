# 守っている約束（安全とプライバシー）

このサイトと、その運用がいま守れていることの一覧。**ここにある行を弱める変更は、入れる前にオーナーへ確かめる。**

- 「どこで守るか」は、変えるときに読むファイル。「見張り」は、外れたときに落ちる検査や試験
- 見張りは、どれも SEO Validation（`.github/workflows/seo-check.yml`）で回る。手元では `node scripts/preflight.mjs --changed`
- 約束を足すときは、見張りを先に作り、わざと1か所壊すと落ちることを確かめてから、ここに1行足す
- この表が指すファイルと名前が今のコードにあることは、[refactor.test.mjs](../scripts/refactor.test.mjs) が見る
- アプリと API の約束は、それぞれのリポジトリの `docs/SECURITY_PROMISES.md`

## 配る物

| 約束 | どこで守るか | 見張り |
|---|---|---|
| 作業用のファイル（`docs/`・`scripts/`・`growth/` と、`data/` の一部）は、サイトから配らない。符号化した書き方や、`/` を重ねた書き方でも同じ。リポジトリは公開なので、秘密にする仕組みではない | [_middleware.js](../functions/_middleware.js) の `INTERNAL_PREFIXES` と `UNSERVED_DATA`、[route-decision.js](../functions/lib/route-decision.js) の `decide` | [check-url-normalization.mjs](../scripts/check-url-normalization.mjs) |
| 配る物と配らない物を、1つずつ台帳に書く。書いていないファイルを足すと落ちる | [publication-policy.json](../data/publication-policy.json) | [check-publication.mjs](../scripts/check-publication.mjs) |
| 404 と 410 の返事は、途中の控えにも検索結果にも残させない | [_middleware.js](../functions/_middleware.js) の `UNLISTED` | [check-url-normalization.mjs](../scripts/check-url-normalization.mjs) |
| 管理画面は置かない。`/admin/` は、何も動かさずに 410 を返す | [admin/_middleware.js](../functions/admin/_middleware.js) | [admin-retirement.test.mjs](../scripts/admin-retirement.test.mjs) |
| 長く控えてよいのは、中身で名前が決まる物だけ。ページは毎回確かめ直させる | [_headers](../_headers)、[home-perf/_middleware.js](../functions/assets/home-perf/_middleware.js) の `cachePolicy` | [cache-contract.test.mjs](../scripts/cache-contract.test.mjs) |

## 読む人

| 約束 | どこで守るか | 見張り |
|---|---|---|
| 同意の要る地域と、国が分からない相手には、計測のタグ（GA4・Ahrefs）を読ませない。元のページにタグは無く、許す地域にだけ足す | [ga-geo.js](../functions/lib/ga-geo.js) の `applyAnalyticsPolicy` | [ga4-consent-region.test.mjs](../scripts/ga4-consent-region.test.mjs) |
| ページに直接書いてよいスクリプトは、台帳にある物だけ | [inline-scripts.json](../data/inline-scripts.json) | [check-inline-scripts.mjs](../scripts/check-inline-scripts.mjs) |
| アンケートの受け口は、本文を上限まで読んだらやめる。読めない返事の中身を、画面に出さない | [survey.js](../functions/api/survey.js) の `MAX_BODY_BYTES` | [survey-receiver.test.mjs](../scripts/survey-receiver.test.mjs) |
| 外のサービスは、台帳に書いて規約を確かめてから使う | [vendor-register.json](../data/vendor-register.json) | [check-vendors.mjs](../scripts/check-vendors.mjs) |

## 出荷と運用

| 約束 | どこで守るか | 見張り |
|---|---|---|
| main へ入る（＝本番に出る）のは、検証を通ったコミットだけ。コミットの名義も、決めた物だけ | [auto-merge.yml](../.github/workflows/auto-merge.yml)、[merge-identity-check.js](../scripts/merge-identity-check.js) の `approvedPrincipal` | [merge-identity-check.js](../scripts/merge-identity-check.js)（自己試験） |
| 無人の運転は、台帳より外の変更を、人の承認なしに出さない | [autopilot-approval-check.mjs](../scripts/autopilot-approval-check.mjs) | [autopilot-approval-check.mjs](../scripts/autopilot-approval-check.mjs)（自己試験） |
| ワークフローが使う鍵は、台帳にある物だけ。鍵ごとに、止め方と、止めると何が止まるかを書く | [credential-expiry.json](../data/credential-expiry.json) | [check-credentials.mjs](../scripts/check-credentials.mjs) |
| 外の人が書いた文字を、ワークフローのコマンドとして動かさない | [injection-surface.json](../data/injection-surface.json) | [check-injection-surface.mjs](../scripts/check-injection-surface.mjs) |
| CI の部品は動かない版だけ。権限と鍵は、要る仕事にだけ渡す | [.github/workflows/](../.github/workflows/)、[node-version](../.github/node-version) | [ci-security.test.mjs](../scripts/ci-security.test.mjs) |
| 作業する AI は、どれも同じ1枚の決めごとを読む（写しを作らない） | [CLAUDE.md](../CLAUDE.md)。Codex が読む `AGENTS.md` は、そこへのリンク | [refactor.test.mjs](../scripts/refactor.test.mjs) |
