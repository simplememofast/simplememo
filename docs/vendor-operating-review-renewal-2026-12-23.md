# 外部サービスの運用審査の更新 — 2026-12-23

対象は [11月30日の審査](vendor-operating-review-renewal-2026-11-30.md) と同じ登録11件・追加依存先11件。各社について契約・プラン、処理、規約・再委託先、事故、終了の契機を、公開原本、リポジトリ、既存台帳のうち確認できる範囲で再点検した。DPA、データ利用、SLA、撤退の4観点と過去の人による判断を引き継ぎ、変更点と未確認を下記に記録する。結論は [運用審査台帳](../data/vendor-operating-review.json) の「既存範囲で条件付き継続」。休止・終了済み経路の再開は含まない。

オーナーは12月23日に記録の更新を認めた。新しい契約、規約への同意、支払い、設定変更、権限付与、データの追加送信・削除は承認していない。公開規約が読めることと契約への適用は別。本書は運用判断であり、法的判断ではない。管理画面の個別契約、請求、受諾版、設定、障害の全数は今回の確認範囲外。記録の無い部分を「変更なし」や「事故なし」とは扱わない。

## 読み取りで確認した範囲

- サイト main の審査基点: [d8819881](https://github.com/simplememofast/simplememo/commit/d8819881b)。11月30日以降のサイト履歴、台帳、API・iOS の関連 PR を確認した。API・iOS は特定した差分を読んだもので、本番設定や非公開ログの総点検ではない。非公開リポジトリで進む公開前の作業は、この公開の記録に中身を書かない。確認した差分の中に、新しい提供元の追加は見つからなかった。
- 登録11件の規約の指紋は、12月22日の週次取得（[法人義務台帳](../data/corporate-obligations.json) の取得日）で11件とも取得でき、12月8日と15日に付け直した記録（[#2501](https://github.com/simplememofast/simplememo/pull/2501)、[#2502](https://github.com/simplememofast/simplememo/pull/2502)、[#2601](https://github.com/simplememofast/simplememo/pull/2601)）の後に新しい差は出ていない。今回の環境から直接読めたのは Apple、Anthropic、Google Cloud の3件で、いずれも台帳と一致。残り8件は週次取得の記録に頼った。
- 追加依存先11件は指紋の監視が無い。各社の公開ページ、更新履歴、発表を読んだ。読めなかったものは下の表に書いた。

## 期限の前に動きがあるもの

- **2027-01-01**: Google Cloud の Service Specific Terms の General Terms 第17条（AIなどの道具で API や MCP に接続するときの条件）。適用開始日は公開ページの本文には無く、提供元からの案内による。
- **2027-01-15**: Cloudflare の Self-Serve Subscription Agreement とプライバシーポリシーの改定版。
- **2027-02-23**: Notion の MCP の旧方式（SSE）の終了。
- **2027-03-16**: freee 会計 API のエラー応答の形の変更。

## 22件の判断

| 依存先 | 今回の根拠と境界 |
| --- | --- |
| Apple | 規約の指紋は一致。12月18日に App Store Connect のプライバシー回答に合わせて、アプリのプライバシーマニフェストを直した（[iOS #810](https://github.com/simplememofast/simplememo-ios/pull/810)、[#811](https://github.com/simplememofast/simplememo-ios/pull/811)）。版の公開は既存の App Store 経路。初回ダウンロードの日別の数を自社 API に送る段が増えた（[iOS #812](https://github.com/simplememofast/simplememo-ios/pull/812)）。Apple から読んだ集計を自社側に置くもので、Apple に渡すものは増えていない。個別の SLA、再委託先、移管の適格性は未確認。 |
| Cloudflare | 現行規約の指紋の変化は案内文で、条項は同文（[#2601](https://github.com/simplememofast/simplememo/pull/2601)）。[改定版の契約](https://www.cloudflare.com/terms-update/) は2027年1月15日に発効する。読んだ範囲では、§6.1 の DPA の組み込み、§12 の直前12か月の支払額の上限、§2.6 の無料サービスの免責、§13 のカリフォルニア州法は今の記録と同じ向き。ベータは「現状のまま」（§5）、ネットワークデータは Cloudflare に属する（§2.5.5）、料金の変更は30日以上前の通知（§4.2）、仲裁条項（§17）が明文にある。[発表](https://blog.cloudflare.com/terms-and-privacy-policy-update/) は顧客コンテンツの定義と DPA の約束は変わらないとする。発効後に4観点を付け直す。処理では、最初の3日間の画面の件数を受ける別の Worker と専用の D1 が増えた（[API #567](https://github.com/simplememofast/simplememo-api/pull/567)、[#569](https://github.com/simplememofast/simplememo-api/pull/569)、公開の説明は [#2615](https://github.com/simplememofast/simplememo/pull/2615)）。識別子と IP アドレスを持たず、400日で消す設計。[Observability の課金](https://developers.cloudflare.com/observability/pricing/) は12月1日から。実際の使用量と請求は未確認。[API #536](https://github.com/simplememofast/simplememo-api/pull/536)、#541、#543、#547、#442 は未マージ。 |
| Resend | [再委託先の一覧](https://resend.com/legal/subprocessors) は12月9日更新で22社、いずれも米国の表記。12月15日12時39分から41分（UTC）に一部の送信要求が失敗し、受け付けられなかったという障害の記録がある（二次情報。提供元の障害ページは直接読めていない）。当社の送信への影響は未確認。[API #483](https://github.com/simplememofast/simplememo-api/pull/483) は下書きのまま。署名済み DPA と公開版の差、本番の設定の上書き、過去の Contact の削除は未確認。 |
| Anthropic | Commercial Terms の指紋は一致。[Trust Center の更新](https://trust.anthropic.com/updates) を読んだ。11月30日以降は、12月8日の SOC 2 Type 2、12月12日のアクセシビリティ報告、12月22日の ISO 27701 などの証明書。再委託先の追加の告知は10月14日の2社が最後。対象アカウントの経路と実際の送信は未確認。CI 経路の範囲の制限を維持。 |
| Google Cloud | 規約は12月4日更新。条項の変更は BigQuery の利用に関わらない（[#2501](https://github.com/simplememofast/simplememo/pull/2501)）。[Service Specific Terms の General Terms 第17条](https://cloud.google.com/terms/service-terms) を読んだ。AI などの道具で API や MCP に接続して得た「技術情報」（構成、権限、費用、スキーマなど。顧客データは含まない）を、30日を超えて保存すること、許可された作業以外に使うこと、学習や評価データに使うことを禁じ、第三者の道具の行為に Google は責任を負わないとする。当社の自動化は BigQuery を読むので当てはまりうる。集計の結果そのものは顧客データと読めるが、法的な確認はしていない。リポジトリに残る構成の記録がこの「技術情報」に当たるかは未判断。Cloud DPA の日付は今回の取得では読めなかった。 |
| Search Console | 指紋の変化は表示の1語で、規約は同文（[#2601](https://github.com/simplememofast/simplememo/pull/2601)）。取得の範囲は変わっていない。同意、SLA、履歴全体の復元は未確認。欠測はゼロと扱わない。 |
| Firebase | 規約は12月4日更新で、Starter Tier の除外の追加（[#2501](https://github.com/simplememofast/simplememo/pull/2501)）。12月の開発キットの更新は読めた範囲で認証と App Check を壊す変更は見つからなかった（ページは一部だけ読めた）。DPA の受諾、Identity Platform の有効化、地域は未確認。 |
| AppsFlyer | 11月30日に残した指紋の差は解けた。12月8日の付け直しで、変わったのは再販業者向けの契約へのリンクだけと確認した（[#2501](https://github.com/simplememofast/simplememo/pull/2501)）。表示日は2024年12月16日のまま。サイト側の日次集計は11月30日に両方の入口で止めた（[#2453](https://github.com/simplememofast/simplememo/pull/2453)）。DPA は公開版の表示が2023年2月のまま。障害の履歴は読めなかった。旧版からの到着、保存、削除、Welcome プランの満了後は未確認。 |
| GitHub | 規約は同文で、変化はメニュー（[#2601](https://github.com/simplememofast/simplememo/pull/2601)）。運転用の資格は12月19日に作り直し、期限は2027年6月19日（[#2618](https://github.com/simplememofast/simplememo/pull/2618)）。ダウンロード数の書き込み専用の資格を1つ足した（[#2614](https://github.com/simplememofast/simplememo/pull/2614)、[#2619](https://github.com/simplememofast/simplememo/pull/2619)）。個別の実効権限、プラン、SLA は未確認。 |
| PR TIMES | 規約の指紋は一致。サービスのドメインが12月17日に prtimes.jp から prtimes.com へ移った（[案内](https://prtimes.jp/common/file/20261203_domain_change.pdf)）。旧 URL は転送、アカウントと予約は継続と案内されている。監視の取得先は旧ドメインのまま。オーナーは12月23日に、12月13日の確認以降の新しい配信も予約も無いと答えた。管理画面は見ていない。 |
| ムームードメイン | 規約の指紋は一致（[#2502](https://github.com/simplememofast/simplememo/pull/2502) で本文だけの範囲にした）。**運営会社の事故**: GMOペパボは11月27日、[ロリポップ!などへの不正アクセスで516,564件の顧客情報が漏れた](https://lolipop.jp/info/news/8279/)と公表した。同じ公表の Q16 は、ムームードメインについて顧客情報への影響は確認されていないとする。ただし、ムームードメイン経由でロリポップ!を申し込んだ人は対象に入る。当社がそれに当たるか、個別の通知があったか、管理画面の状態は未確認。登録済みドメインの停止は確認していない。判断が付くまでリスクを赤に上げる。 |
| Notion | [API の新しい版 2026-12-01](https://developers.notion.com/guides/get-started/upgrade-guide-2026-12-01) に7つの互換性の無い変更がある。当社の API は 2026-03-11 の版を指定しているので、今は影響しない。旧版の終了日は確認していない。MCP の旧方式は2027年2月23日に終わる。規約と DPA の受諾、対象ワークスペースの設定は未確認。 |
| freee | [会計 API の変更](https://developer.freee.co.jp/accounting/accounting-improvement/8133) が12月3日に案内され、エラー応答の形が2027年3月16日に変わる。読み取り連携のエラー処理への影響は未確認。freee サインのアカウント統合は別の製品。個別の契約とプランは未確認。 |
| OpenAI | [Service Terms](https://openai.com/policies/service-terms/) は12月14日更新。11月13日版との差は比べていない。Codex の条項が第4条にあることだけ確認した。12月から ChatGPT と Codex の利用枠が一部のプランでまとめられた。アカウントの DPA、データ設定、SLA は未確認。 |
| 1Password | [原因と対策の報告](https://1password.com/blog/security-incident-root-cause-remediation-nov-2026) が12月17日に出た。盗まれた開発者の GitHub の資格から11月19日に不正なコードが本番に入り、米国環境（1Password.com）の一部の利用者のアカウント記録が写し取られた。カナダと欧州の環境は対象外。保管庫と鍵に触れた証拠は無く、アプリと拡張機能は変えられていないとする。対象の顧客には全員に通知したとある。当社のアカウントが対象か、通知があったかは未確認。Developer Environments への個別の言及は無い。 |
| Postiz | [プライバシーポリシー](https://postiz.com/privacy-policy) が12月20日に更新された。前の版との差は比べていない。停止を維持。発行元での失効、アカウントとデータの削除は未確認。 |
| Microsoft | Bing の読み取りが戻った。10月14日から続いた auth_required は11月30日の実行まで残り、12月3日の実行からは取得できている。12月19日は一部だけ取得、12月22日は取得済み。直った理由と、いまの同意の範囲は未確認。権限の追加や URL の送信はしていない。公開 DPA は11月1日版で、Bing への適用は書かれていない。 |
| DEV Community | [公開利用規約](https://dev.to/terms) の表示日は2024年11月21日。投稿の停止を維持。受諾版、アカウントの削除、公開済みの記事の扱いは未確認。 |
| はてな | [規約の改定履歴](https://policies.hatena.ne.jp/rule) の最新は2023年7月1日。投稿の停止を維持。契約の適用と画像の移行は未確認。 |
| ライブドアブログ | 11月30日に残した株式の譲渡は終わった。[会社の発表](https://press.livedoor.co.jp/archives/31230010.html) によると、12月15日付で SBI ホールディングスの完全子会社になった。発表に規約やプライバシーの変更は書かれていない。前の親会社と共通の方針が今後変わる可能性はある。投稿の停止を維持し、再開を考えるときは先に新しい規約、データの扱い、出口を読む。 |
| Google Analytics | 公開のデータ処理条件のページに日付は無く、変化は確認できなかった。受諾、共有、保持の設定は未確認。新しいイベントや識別子は足さない。 |
| Ahrefs | [Web Analytics](https://ahrefs.com/web-analytics) の説明は、Cookie を使わない、月100万イベントまで無料、履歴の期限なし。会社の契約、プラン、DPA の範囲は未確認。既存の集計だけを続ける。 |

## 残す確認

- Cloudflare は2027年1月15日の発効後に、改定版の本文で4観点を付け直す。Observability の使用量は、認可済みの読み取りがそろったときに見る。
- Google Cloud は第17条の適用開始までに、AI が読んだ構成の記録を30日を超えて残す運用が当てはまるかをオーナーが判断する。それまで、新しい構成情報の保存や学習への利用を広げない。
- ムームードメインと 1Password は、対象のアカウントに通知があったかをオーナーが提供元の画面で確かめる。
- Resend の12月15日の障害は、送信の記録と突き合わせていない。
- OpenAI、Postiz は版の差を比べる。Notion と freee は期限の前に、当社のコードへの影響を確かめる。
- 既存の当事業所固有の契約・アカウント・本番条件について、管理画面や原契約を読んでいない項目を明示した状態を維持。今後も契約・プラン、処理、規約・再委託先、事故、終了に動きがあれば期限を待たず再審査する。
