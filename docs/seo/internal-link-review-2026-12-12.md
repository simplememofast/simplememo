# 記事内リンクの改善記録（2026-12-12 JST）

既存の日本語・英語のブログと開発記事から、本文に専門用語や機能名があり、対応する同言語の解説に直接移れない箇所を抽出。初案は60点と仮定した。初案でも全ページに到達できるが、選んだ100組には記事から解説への直通リンクがない。一方で、すべての出現箇所にリンクすると本文の読みやすさを損なう。

各回で候補を1件選び、追加後の経路を検討し、直前までの採用結果を反映して次の候補を判定した。距離はサイトマップにあるURL間のHTMLリンクを幅優先探索した最短クリック数。採用時は元の本文への復元と再適用の一致を確認した。既存の編集リンク上限5件に加え、今回は各記事に最大1件、各リンク先に最大3件とした。これは今回の編集方針であり検索順位の基準ではない。

## 結果と辛口レビュー

100回のうち50件を採用し、日本語26記事・英語24記事から31ページへリンクした。46組は2クリックから、4組は3クリックから、いずれも1クリックになった。続いて、8言語のトップからObsidian連携への導線を加え、日本語とその翻訳では関連ページを用途別に整理した。Captioの代替アプリ比較から同じページに戻るリンクを移行手順に替え、自分宛てメールの案内や開発記録も関連する一覧から直接読めるようにした。英語のObsidian案内には公式同期、QuickAdd、Templaterへのリンクを加えた。

|トップからの最短クリック数|変更前|記事の改善後|案内ページの改善後|
|---|---:|---:|---:|
|0|1|1|1|
|1|26|26|26|
|2|327|329|336|
|3|1,895|1,901|1,969|
|4|83|75|0|
|到達不能|0|0|0|
|同言語リンク数|43,212|43,262|43,372|

計測対象はサイトマップの2,332ページ。表には言語切り替えも含めた。別途、各言語のトップから同一言語だけをたどった場合も全10言語で3クリック以内に収まった。再検査は `node scripts/check-link-depth.mjs`、同言語リンク数は `node scripts/seo-check.js` で確認できる。3クリックは今回の目標値で、検索エンジンの要件ではない。

用語名をそのままリンクにしたため、読者や検索システムが定義や手順を参照できる一方、用語解説は個々の製品仕様を裏づける一次資料にはならない。

150点を目指す上で残る課題は、リンクが読者の疑問を解決したか、検索流入やAI回答の引用に寄与したかの検証。公開後は該当記事からの遷移、Search Consoleの検索語別推移、同じ質問に対する引用先を比較する。静的検査だけでは判定できない。

|回|記事|本文|解説|距離の変化|判定|
|---:|---|---|---|---|---|
|1|`/blog/obsidian-voice-input`|iCloud Drive|`/obsidian/sync/icloud/`|2→1|採用|
|2|`/en/blog/memo-app-service-shutdown-risk`|Obsidian Sync|`/en/obsidian/sync/official-sync/`|3→1|採用|
|3|`/en/blog/obsidian-iphone-memo`|iCloud Drive|`/en/obsidian/sync/icloud/`|2→1|採用|
|4|`/en/blog/email-to-obsidian`|Obsidian URI|`/en/obsidian/uri-scheme/`|2→1|採用|
|5|`/blog/email-to-obsidian`|Obsidian Sync|`/obsidian/sync/official-sync/`|3→1|採用|
|6|`/en/blog/ai-vs-simple-memo`|AI Auto-Tagging|`/en/ai-tags/`|2→1|採用|
|7|`/en/blog/captio-discontinued`|AI Auto-Tagging|`/en/ai-tags/`|2→1|採用|
|8|`/en/blog/how-to-email-yourself-note-iphone`|AI Auto-Tagging|`/en/ai-tags/`|2→1|採用|
|9|`/blog/obsidian-unfinished-tasks`|デイリーノート|`/obsidian/daily-note/`|2→1|採用|
|10|`/blog/obsidian-voice-input`|デイリーノート|`/obsidian/daily-note/`|2→2|記事あたり追加1件まで|
|11|`/en/blog/obsidian-voice-input`|daily note|`/en/obsidian/daily-note/`|2→1|採用|
|12|`/blog/memo-app-hikaku-matome`|グラフビュー|`/obsidian/graph-view/`|3→1|採用|
|13|`/en/blog/memo-app-hikaku-matome`|graph view|`/en/obsidian/graph-view/`|3→1|採用|
|14|`/blog/idea-memo-organization`|マインドマップ|`/glossary/mind-map/`|2→1|採用|
|15|`/en/blog/digital-vs-handwritten-notes`|mind map|`/en/glossary/mind-map/`|2→1|採用|
|16|`/blog/memo-app-service-shutdown-risk`|SMTP|`/glossary/smtp/`|2→1|採用|
|17|`/en/blog/memo-app-service-shutdown-risk`|SMTP|`/en/glossary/smtp/`|2→2|記事あたり追加1件まで|
|18|`/devlog/outbox-architecture`|Outboxパターン|`/glossary/outbox-architecture/`|2→1|採用|
|19|`/en/devlog/outbox-architecture`|Outbox pattern|`/en/glossary/outbox-architecture/`|2→1|採用|
|20|`/devlog/privacy-first-design`|AES-GCM|`/glossary/aes-gcm/`|2→1|採用|
|21|`/en/devlog/outbox-architecture`|AES-GCM|`/en/glossary/aes-gcm/`|2→2|記事あたり追加1件まで|
|22|`/blog/reading-notes-guide`|Zettelkasten|`/methods/zettelkasten/`|2→1|採用|
|23|`/en/blog/reading-notes-guide`|Zettelkasten|`/en/methods/zettelkasten/`|2→1|採用|
|24|`/blog/remote-work-memo`|Gmailのフィルタ|`/guides/gmail/`|2→1|採用|
|25|`/blog/memo-app-security-comparison`|Obsidian連携|`/obsidian/`|2→1|採用|
|26|`/en/blog/memo-app-security-comparison`|Obsidian integration|`/en/obsidian/`|2→1|採用|
|27|`/en/blog/memo-app-hikaku-matome`|second brain|`/en/methods/second-brain/`|2→2|記事あたり追加1件まで|
|28|`/blog/obsidian-iphone-memo`|Markdown|`/glossary/markdown/`|2→2|既存枠上限|
|29|`/en/blog/obsidian-iphone-memo`|Markdown|`/en/glossary/markdown/`|2→2|記事あたり追加1件まで|
|30|`/blog/brain-science-memo`|GTD|`/glossary/gtd/`|2→1|採用|
|31|`/en/blog/brain-science-memo`|GTD|`/en/glossary/gtd/`|2→1|採用|
|32|`/blog/email-management-tips`|GTD|`/glossary/gtd/`|2→2|表・FAQ等を除外|
|33|`/en/blog/email-management-tips`|GTD|`/en/glossary/gtd/`|2→2|表・FAQ等を除外|
|34|`/blog/instant-capture-workflow`|AES-GCM|`/glossary/aes-gcm/`|2→1|採用|
|35|`/blog/journaling-for-beginners`|エンドツーエンド暗号化|`/glossary/e2e-encryption/`|2→1|採用|
|36|`/en/blog/journaling-for-beginners`|end-to-end encryption|`/en/glossary/e2e-encryption/`|2→1|採用|
|37|`/devlog/privacy-first-design`|エンドツーエンド暗号化|`/glossary/e2e-encryption/`|2→2|記事あたり追加1件まで|
|38|`/en/devlog/privacy-first-design`|E2EE|`/en/glossary/e2e-encryption/`|2→1|採用|
|39|`/blog/captio-discontinued`|GTD|`/glossary/gtd/`|2→1|採用|
|40|`/en/blog/captio-discontinued`|GTD|`/en/glossary/gtd/`|2→2|記事あたり追加1件まで|
|41|`/blog/memo-taking-tips`|Zettelkasten|`/methods/zettelkasten/`|2→1|採用|
|42|`/en/blog/memo-taking-tips`|Zettelkasten|`/en/methods/zettelkasten/`|2→1|採用|
|43|`/blog/inbox-zero-workflow-tips-2026`|Inbox Zero|`/methods/inbox-zero/`|2→1|採用|
|44|`/en/blog/inbox-zero-workflow-tips-2026`|Inbox Zero|`/en/methods/inbox-zero/`|2→1|採用|
|45|`/blog/obsidian-voice-input`|コミュニティプラグイン|`/obsidian/plugins/`|2→2|記事あたり追加1件まで|
|46|`/en/blog/obsidian-voice-input`|Community plugins|`/en/obsidian/plugins/`|2→2|記事あたり追加1件まで|
|47|`/blog/open-source-memo-apps`|Markdown|`/glossary/markdown/`|2→1|採用|
|48|`/en/blog/open-source-memo-apps`|Markdown|`/en/glossary/markdown/`|2→1|採用|
|49|`/blog/work-efficiency-memo`|GTD|`/glossary/gtd/`|2→1|採用|
|50|`/en/blog/work-efficiency-memo`|GTD|`/en/glossary/gtd/`|2→1|採用|
|51|`/blog/email-to-obsidian`|デイリーノート|`/obsidian/daily-note/`|2→2|記事あたり追加1件まで|
|52|`/en/blog/email-to-obsidian`|daily note|`/en/obsidian/daily-note/`|2→2|記事あたり追加1件まで|
|53|`/blog/email-to-obsidian`|Vault|`/obsidian/what-is-vault/`|2→2|記事あたり追加1件まで|
|54|`/en/blog/email-to-obsidian`|vault|`/en/obsidian/what-is-vault/`|2→2|記事あたり追加1件まで|
|55|`/blog/email-to-obsidian`|Markdown|`/glossary/markdown/`|2→2|記事あたり追加1件まで|
|56|`/en/blog/email-to-obsidian`|Markdown|`/en/glossary/markdown/`|2→2|記事あたり追加1件まで|
|57|`/blog/email-yourself-app-comparison`|エンドツーエンド暗号化|`/glossary/e2e-encryption/`|2→1|採用|
|58|`/en/blog/email-yourself-app-comparison`|end-to-end encryption|`/en/glossary/e2e-encryption/`|2→2|表・FAQ等を除外|
|59|`/blog/email-yourself-memo`|E2EE|`/glossary/e2e-encryption/`|2→1|採用|
|60|`/blog/free-memo-apps-ranking`|E2EE|`/glossary/e2e-encryption/`|2→2|同一リンク先への追加3件まで|
|61|`/en/blog/free-memo-apps-ranking`|E2EE|`/en/glossary/e2e-encryption/`|2→1|採用|
|62|`/blog/how-to-choose-memo-app`|コミュニティプラグイン|`/obsidian/plugins/`|2→1|採用|
|63|`/en/blog/how-to-choose-memo-app`|community plugins|`/en/obsidian/plugins/`|2→1|採用|
|64|`/blog/how-to-choose-memo-app`|AES-GCM|`/glossary/aes-gcm/`|2→2|記事あたり追加1件まで|
|65|`/blog/how-to-email-yourself-note-iphone`|GTD|`/glossary/gtd/`|2→2|同一リンク先への追加3件まで|
|66|`/en/blog/how-to-email-yourself-note-iphone`|GTD|`/en/glossary/gtd/`|2→2|記事あたり追加1件まで|
|67|`/blog/instant-capture-workflow`|GTD|`/glossary/gtd/`|2→2|記事あたり追加1件まで|
|68|`/en/blog/instant-capture-workflow`|GTD|`/en/glossary/gtd/`|2→1|採用|
|69|`/blog/ios-quick-capture-comparison`|Markdown|`/glossary/markdown/`|2→1|採用|
|70|`/en/blog/ios-quick-capture-comparison`|Markdown|`/en/glossary/markdown/`|2→1|採用|
|71|`/blog/ios-quick-capture-comparison`|エンドツーエンド暗号化|`/glossary/e2e-encryption/`|2→2|記事あたり追加1件まで|
|72|`/en/blog/ios-quick-capture-comparison`|end-to-end encryption|`/en/glossary/e2e-encryption/`|2→2|記事あたり追加1件まで|
|73|`/blog/ios-quick-capture-comparison`|AES-GCM|`/glossary/aes-gcm/`|2→2|記事あたり追加1件まで|
|74|`/blog/iphone-memo-katsuyou`|エンドツーエンド暗号化|`/glossary/e2e-encryption/`|2→2|同一リンク先への追加3件まで|
|75|`/blog/meeting-memo-template`|Markdown|`/glossary/markdown/`|2→1|採用|
|76|`/en/blog/meeting-memo-template`|Markdown|`/en/glossary/markdown/`|2→1|採用|
|77|`/blog/memo-app-hikaku-matome`|Markdown|`/glossary/markdown/`|2→2|記事あたり追加1件まで|
|78|`/en/blog/memo-app-hikaku-matome`|Markdown|`/en/glossary/markdown/`|2→2|記事あたり追加1件まで|
|79|`/blog/memo-app-hikaku-matome`|GTD|`/glossary/gtd/`|2→2|記事あたり追加1件まで|
|80|`/en/blog/memo-app-hikaku-matome`|GTD|`/en/glossary/gtd/`|2→2|記事あたり追加1件まで|
|81|`/blog/memo-app-hikaku-matome`|エンドツーエンド暗号化|`/glossary/e2e-encryption/`|2→2|記事あたり追加1件まで|
|82|`/en/blog/memo-app-hikaku-matome`|end-to-end encryption|`/en/glossary/e2e-encryption/`|2→2|記事あたり追加1件まで|
|83|`/blog/memo-app-service-shutdown-risk`|Markdown|`/glossary/markdown/`|2→2|記事あたり追加1件まで|
|84|`/en/blog/memo-app-service-shutdown-risk`|Markdown|`/en/glossary/markdown/`|2→2|記事あたり追加1件まで|
|85|`/blog/memo-app-service-shutdown-risk`|エンドツーエンド暗号化|`/glossary/e2e-encryption/`|2→2|記事あたり追加1件まで|
|86|`/blog/memo-app-service-shutdown-risk`|AES-GCM|`/glossary/aes-gcm/`|2→2|記事あたり追加1件まで|
|87|`/blog/memo-habit`|GTD|`/glossary/gtd/`|2→2|同一リンク先への追加3件まで|
|88|`/en/blog/memo-habit`|GTD|`/en/glossary/gtd/`|2→2|同一リンク先への追加3件まで|
|89|`/blog/memo-habit`|AES-GCM|`/glossary/aes-gcm/`|2→1|採用|
|90|`/blog/memo-taking-tips`|GTD|`/glossary/gtd/`|2→2|記事あたり追加1件まで|
|91|`/en/blog/memo-taking-tips`|GTD|`/en/glossary/gtd/`|2→2|記事あたり追加1件まで|
|92|`/blog/obsidian-iphone-memo`|コミュニティプラグイン|`/obsidian/plugins/`|2→2|既存枠上限|
|93|`/blog/obsidian-unfinished-tasks`|コミュニティプラグイン|`/obsidian/plugins/`|2→2|記事あたり追加1件まで|
|94|`/blog/obsidian-voice-fastest-route`|コミュニティプラグイン|`/obsidian/plugins/`|2→2|表・FAQ等を除外|
|95|`/blog/offline-first-comparison`|エンドツーエンド暗号化|`/glossary/e2e-encryption/`|2→2|同一リンク先への追加3件まで|
|96|`/en/blog/offline-first-comparison`|end-to-end encryption|`/en/glossary/e2e-encryption/`|2→2|同一リンク先への追加3件まで|
|97|`/blog/offline-memo-apps`|E2EE|`/glossary/e2e-encryption/`|2→2|同一リンク先への追加3件まで|
|98|`/blog/productivity-methods-comparison`|GTD|`/glossary/gtd/`|2→2|同一リンク先への追加3件まで|
|99|`/en/blog/productivity-methods-comparison`|GTD|`/en/glossary/gtd/`|2→2|同一リンク先への追加3件まで|
|100|`/blog/productivity-methods-comparison`|Zettelkasten|`/methods/zettelkasten/`|2→1|採用|
