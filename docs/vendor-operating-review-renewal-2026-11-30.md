# 外部サービスの運用審査の更新 — 2026-11-30

対象は [11月4日の審査](vendor-operating-review-renewal-2026-11-04.md) と同じ登録11件・追加依存先11件。各社について契約・プラン、処理、規約・再委託先、事故、終了の契機を、公開原本、リポジトリ、既存台帳のうち確認できる範囲で再点検した。DPA、データ利用、SLA、撤退の4観点と過去の人による判断を引き継ぎ、変更点と未確認を下記に記録する。結論は [運用審査台帳](../data/vendor-operating-review.json) の「既存範囲で条件付き継続」。休止・終了済み経路の再開は含まない。

新しい契約、規約への同意、支払い、設定変更、権限付与、データの追加送信・削除は承認していない。公開規約が読めることと契約への適用は別。本書は運用判断であり、法的判断ではない。管理画面の個別契約、請求、受諾版、設定、障害の全数は今回の確認範囲外。記録の無い部分を「変更なし」や「事故なし」とは扱わない。

## 読み取りで確認した範囲

- サイト main の審査基点: [52c9dd53](https://github.com/simplememofast/simplememo/commit/52c9dd5351c2ff7613aafa1749a99e6e22fdebd1)。11月4日以降のサイト履歴、台帳、公開された API・iOS の関連 PR を確認した。API・iOS は特定した差分を読んだもので、本番設定や非公開ログの総点検ではない。
- 11月30日の `node scripts/vendor-terms.mjs` を書き込み無しで実行。登録11件のうち一致9件、Cloud Terms は当環境から HTTP 403、AppsFlyer MSA は当環境の指紋が台帳と不一致。11月30日に取り込まれた [法人義務台帳の差分](https://github.com/simplememofast/simplememo/commit/8d5caae65020393642f13c3e81fc60b34ed673a6) では AppsFlyer の取得日だけが更新され、指紋は据え置きだった。両取得の本文差分が確定していないため、改定とも表示差とも断定しない。規約4観点の歴史的記録を書き換えていない。
- 「利用範囲の減少」は該当するコード・公開説明の確認で、旧データの消去、旧クライアントの停止、提供元のログ削除とは別。公開説明でアプリの版が確かめられても、同一ビルドの実機署名や全通信の証明にはしない。

## 22件の判断

| 依存先 | 今回の根拠と境界 |
| --- | --- |
| Apple | [DPLAの主本文差分 #2427](https://github.com/simplememofast/simplememo/pull/2427) は国リストへの2か国追加として既に点検され、再取得は台帳の指紋と一致。 [5.9.37 の配信観測](https://github.com/simplememofast/simplememo-ios/commit/d1f641d68f24a01b7b290a782b0816af01366e9f) は既存の App Store 経路の利用で、新製品・別契約の根拠ではない。iOS の任意購読分析をやめたことと、Apple の署名付き取引通知・請求記録は別。Apple 側記録の消去、個別 SLA や移管適格性を約束しない。 |
| Cloudflare | [API #529](https://github.com/simplememofast/simplememo-api/pull/529) は新しい認証KV値から平文メールを除くコード。既存値の一括消去は別。[API #545](https://github.com/simplememofast/simplememo-api/pull/545) は運用通知の宛先を既存経路上で変更、[API #548](https://github.com/simplememofast/simplememo-api/pull/548) は送信・認証・Apple通知の監視を旧利用イベントから分離。[API #536](https://github.com/simplememofast/simplememo-api/pull/536) は未マージで、旧端末からの受け入れを全面停止したとしない。 [Observability の12月1日課金](https://developers.cloudflare.com/observability/pricing/) は料金の再確認契機。公式 Paid の含有枠は共有で取り込み50 GBとストレージ10 GB-month（別枠）、現契約・実測使用量・請求見込みは未確認。元のサービス別復旧条件、保存管理、メール移行保留を継続する。 |
| Resend | [API #529](https://github.com/simplememofast/simplememo-api/pull/529) の既定は同意がある場合だけ新規 Contact を作成。既存 Contact の読み取りと設定による上書きは別、現行本番のフラグや過去データの削除は未確認。[API #483](https://github.com/simplememofast/simplememo-api/pull/483) は開いたままで、Contact ID 再利用・未完了レコードの解決は確定しない。[API #545](https://github.com/simplememofast/simplememo-api/pull/545) は宛先変更で、提供元の追加や契約変更ではない。署名済み DPA、送信障害の切替、旧データの出口条件を維持。 |
| Anthropic | Commercial Terms の対象本文は一致。 [Usage Policy](https://www.anthropic.com/news/2026-usage-policy-update) の11月12日発効に対する11月4日のオーナー判断と CI 経路の範囲制限は維持。 [Trust Center](https://trust.anthropic.com/updates) の10月14日告知で Parallel Web Systems と hCaptcha の追加を確認したが、対象アカウントの経路・実際の送信は未確認。 [#2315](https://github.com/simplememofast/simplememo/pull/2315) に11月12日の資格更新と直前の401を記録。新規の利用、資格や共用範囲の拡張、SLA保証は認めない。 |
| Google Cloud | [#2427](https://github.com/simplememofast/simplememo/pull/2427) の本文差分は §2.1 の選択制クレジット。自環境での Cloud Terms の直接再取得は403だったので、既存の一致した前後資料と区別。[公開Cloud DPA](https://cloud.google.com/terms/data-processing-addendum) は10月30日表示を確認、アカウント採用版ではない。[GAの地域制御 #2385](https://github.com/simplememofast/simplememo/pull/2385) はサイトの入口であり、BigQuery 保持や契約を変更した証拠ではない。集計範囲、結合禁止、設定の確認、移行時の復元検証を維持。 |
| Search Console | [11月30日観測 #2367](https://github.com/simplememofast/simplememo/pull/2367) の保存済みスナップショットと [#2422](https://github.com/simplememofast/simplememo/pull/2422) の自社ホスト限定の経路監査を確認。後者は監査接続先の制限であり、取得対象や共有先の拡張ではない。 [GoogleのBulk Export説明](https://developers.google.com/search/blog/2023/02/bulk-data-export) の BigQuery は別サービス。同意・SLA・履歴全体の復元は未確認で、欠測はゼロと扱わない。 |
| Firebase | 監視本文の指紋は一致。 [iOS #768](https://github.com/simplememofast/simplememo-ios/pull/768) の iOS・Watch 任意分析の停止はアプリ側の当該経路に限定。通常の認証、App Check、旧版 API の別経路が消えたとはしない。提供元の [App Check仕様](https://firebase.google.com/docs/app-check) と既存の適用条件を区別し、Identity Platform の有効化、SLA・データ所在地・DPAを推定しない。 |
| AppsFlyer | [iOS #768](https://github.com/simplememofast/simplememo-ios/pull/768) と [公開版説明 #2438](https://github.com/simplememofast/simplememo/pull/2438) は任意利用・購読分析の廃止。v5.9.11、v5.9.32 のタグ付きソースには Apple の Attribution Report Endpoint があり、v5.9.35 には無い（[Appleの仕様](https://developer.apple.com/documentation/BundleResources/Information-Property-List/NSAdvertisingAttributionReportEndpoint)）。SDK、OSのコピー、サイトと集計 API は別経路。到着・保存・完全停止は未確認。[公開MSA](https://www.appsflyer.com/legal/msa) の表示日は2024年12月16日のままだが指紋相違（台帳 63ecaea35a53、今回 f3adde1f9248）。[公開DPA](https://www.appsflyer.com/legal/dpa/) のリンクを再確認したが、アカウントの受諾版・契約主体・現行DPAは未確認。既存の限定利用から拡張しない。 |
| GitHub | 条項の対象本文は一致。[#2433](https://github.com/simplememofast/simplememo/pull/2433) はオーナーの運転用資格更新・12月28日の期限の記録。[#2434](https://github.com/simplememofast/simplememo/pull/2434) は更新後の自動でのPR記録であって、個別の実効権限の一覧、プラン、SLA、学習設定の証拠ではない。既存の秘密・顧客データ制限、運転締切の独立監視と代替経路検証を維持。 |
| PR TIMES | 11月1日改定後の監視対象本文は一致。[#2428](https://github.com/simplememofast/simplememo/pull/2428) は11月26日時点のオーナー回答と公開配信一覧の照合。その後の予約の有無・別製品の利用をこの記録から判断しない。審査・確定・配信・取り消しの境界、受託個人情報を搬入しない方針、配信履歴の保存を維持。 |
| ムームードメイン | [公開規約](https://muumuu-domain.com/?mode=kiyaku) の監視指紋は一致。登録・DNS・メール送信名の既存用途を維持。契約の受諾版、ドメインの更新状態、移管要件、SLA は規約指紋からは分からない。DNS・MX・TLS と移管継続手順を保持する。 |
| Notion | [公式の接続案内](https://www.notion.com/help/add-and-manage-connections-with-the-api) で利用者の選択権限・解除の境界を確認。[規約一覧](https://app.notion.com/terms) は読めたが、今回の契約本文の差分や対象ワークスペースの受諾・設定は未確認。現行の利用者指示の範囲、不要な情報の拒否、退会とNotion内ページ削除の区別を維持。 |
| freee | [公式の事業所・アカウント連携案内](https://support.freee.co.jp/hc/ja/articles/62053219625881) は freee **サイン** の管理経路。既存の freee **会計** 読み取り連携への変更や同意を示さない。会計は既存の読み取りのまま、個別適用、税務資料の保存・移行、障害の独立確認を維持。 |
| OpenAI | [11月13日版](https://openai.com/policies/service-terms/) と [10月16日版](https://openai.com/policies/service-terms/revisions/2026-10-16/) で Codex §4 の第三者ライセンス条項を照合し、同文。11月版では GPT/Business Agents やカスタム Apps の文言が更新されており、既存のコード作業とは分ける。 [11月20日の Usage Policies 発効](https://help.openai.com/en/articles/12092907-were-updating-our-usage-policies) を確認。アカウントのDPA・データ設定・SLA・履歴搬出は未確認。既存の許可範囲と入力制限を維持。 |
| 1Password | [公開規約](https://1password.com/legal/terms-of-service) は11月2日表示。[11月25日の障害公表](https://1password.com/blog/update-on-nov-2026-security-incident) で一部の顧客アカウントメタデータ等の流出を確認。提供元は保管庫と鍵は影響なしと報告。対象会社の通知、Developer Environments 特有の適用や今後の RCA は未確認。[11月10日の CLI ベータ](https://releases.1password.com/developers/cli-beta/) は機能の提供情報であり、本組織での利用や許可ではない。既存のメタデータのみの範囲を超えない。 |
| Postiz | [#2301](https://github.com/simplememofast/simplememo/pull/2301) で旧 GitHub 側の写しの削除を確認。発行元失効や対象アカウント・データの削除結果ではない。[公開ポリシー](https://postiz.com/privacy-policy) は10月19日表示。停止を維持し、受諾版、残存データ、発行元での失効の確認を分ける。 |
| Microsoft | [公開DPA](https://www.microsoft.com/licensing/docs/view/Microsoft-Products-and-Services-Data-Protection-Addendum-DPA) は11月版を掲示。Bing Webmaster にこの製品条件が適用される証拠にはならない。[11月29日付近の既存実行](https://github.com/simplememofast/simplememo/actions/runs/46213300228) の Bing は既存記録上 auth_required。原因と現在の契約は未確認。再同意や新権限・URL送信はこの審査の範囲外。 |
| DEV Community | [公開利用規約](https://dev.to/terms) を読み、公開規約の受諾版や全改定履歴は確定できない。[停止の変更 #2212](https://github.com/simplememofast/simplememo/pull/2212) と main の停止条件を確認。公開物の原本と権利、投稿停止、既存記事の扱い、アカウント削除を分ける。 |
| はてな | [公開規約・改定履歴](https://policies.hatena.ne.jp/rule) と main の [停止条件 #2212](https://github.com/simplememofast/simplememo/pull/2212) を確認。別の観測ジョブの読み取りは AtomPub 投稿の復旧ではない。対象ブログの権利と原本、既存鍵の境界、未確認の契約適用を維持。 |
| ライブドアブログ | [11月13日締結と臨時株主総会資料](https://fs2.magicalir.net/tdnet/2026/4436/20261116581403.pdf) でライブドア全株式の譲渡契約の締結を確認。12月11日の承認等が条件で、12月15日実行予定。契約締結、株式譲渡完了、ブログの約款・個別データの変更は別。投稿停止を維持し、移管が確認されたら先に新しい適用範囲と出口を再確認する。 |
| Google Analytics | [#2385](https://github.com/simplememofast/simplememo/pull/2385) の静的ページは既定停止、地域が不明・EEA・英国・スイスではサイトのタグを出さない制御。推定される本番キャッシュ例外の有無、当事業所の [データ処理条件](https://support.google.com/analytics/answer/3379636) の受諾、共有・保持、別の BigQuery の写しは未確認。別契約・別経路とし、新イベントや利用者識別子を追加しない。 |
| Ahrefs | [公式Web Analytics](https://ahrefs.com/web-analytics) は無料枠、Cookieを使わない等の一般的な製品情報。公式サイトの現行コードでタグ用記述が残ることを確認。会社契約・支払プラン・DPA、タグの全通信と出口の実測は未確認。既存の集計用途のみとし、欠測・追加機能・解約は別扱い。 |

## 残す確認

- AppsFlyer の MSA は同一条件で本文差分を取り、表示差と改定を切り分ける。版ごとの SDK 送信・OSコピー・受領・消去を混同しない。各社の契約、購入、提供元側の操作は別途オーナーの判断。
- Cloudflare の新しい観測料金は既存の認可済み読み取りで契約区分と両方の使用量がそろえば再判定する。料金試算を実績として扱わず、現在の設定を触らない。
- 1Password は公式 RCA と対象アカウントへの正式な通知を根拠に見直す。ライブドアは実行確認後に規約・データ取扱い・撤退の影響を見直す。
- 既存の当事業所固有の契約・アカウント・本番条件について、管理画面や原契約を読んでいない項目を明示した状態を維持。今後も契約・プラン、処理、規約・再委託先、事故、終了に動きがあれば期限を待たず再審査する。
