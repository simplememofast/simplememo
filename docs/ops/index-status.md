# 登録状態の毎日の検査（index-status）

サイトマップの全ページが Google に登録されているかを、毎日 12:17 JST に GitHub Actions が調べる。
AI は使わない。費用は無料枠の中で、コミットも PR も作らない。

- 動く所: [index-status.yml](../../.github/workflows/index-status.yml)、中身は `growth/scripts/index-status.mjs`
- 止まったとき: 外の見張りからもメールが来る（`index-status`。設定は [alerts.md](alerts.md)）
- 結果: ラベル [`ops/index-status`](https://github.com/simplememofast/simplememo/issues?q=is%3Aissue+label%3Aops%2Findex-status) の Issue 1件。毎日書き換わる
- **しないこと**: 登録の申請、サイトマップの送信、ページの書き換え。登録を頼む公式の API は一般のページ向けに無い

## 見方

| 出る物 | 意味 |
| --- | --- |
| 登録済み | Google の索引に入っている。検索結果に出ることや順位は意味しない |
| 検出のみ・読まれたが未登録・まだ知らない | Google 側の待ち。公開から28日、待ちが14日続くまでは「様子見」。3つの間の行き来では数え直さない |
| 設定と食い違う判断 | noindex・robots・リダイレクト・取得エラー。サイトマップのページでは起きないはずなので、**すぐ見る**。robots.txt での拒否は、まだ登録に残っているページも数える |
| Google が別の正規URLを選んだ・重複・別のページの代わり | Google はほかのURLを代表とみなし、このページは登録していない。公開から28日で候補に入る。選ばれたのがサイトマップにあるページなら、`show` の表に名前が出る。無いURLは残さないので、Search Console の画面で見る |
| 知らない区分 | Google の新しい文言。文言は `show` の最後に出る。`growth/lib/index-status.mjs` の一覧に足す |
| 外れた | 前は登録済みだったページが未登録になった。2回見て、2回とも未登録のときだけ数える。2回目は同じ回の最後、見直せなければ次の日 |
| 確認待ち | 外れたように見えるが、まだ決めていないページ。表では登録済みに数え、次の日にもう一度見る。何と判断されたかは `show` に出る |

- 登録済みのページは7日で一巡する。変化が起きた日には最大7日の幅がある。
- サイトマップから外したページの記録は、その日に消える。戻したときは、基準から作り直す。
- 読めなかったページは「失敗」。「未登録」にも「変化」にも数えない。3回続けて読めないページの名前は `show` に出る。
- 一度に多く（20件以上で、かつ調べた登録済みページの5%以上）外れた日は、2回見ても「確認待ち」にして、次の日も外れていたら確定する。
  確定した後は、多く外れる日が7日続けて無くなるまで「要確認」のまま。赤くなるのは、確認待ちの日と確定した日だけ。
  「要確認」の間でも、この7日に外れた数が確定した日の4倍になる日は、新しい出来事とみなして、もう一度「確認待ち」から始める。
- コメントで知らせるのは、人の確認が要ることが変わった日だけ: 一度に多く外れた（確認待ち・確定・落ち着いた）、
  設定と食い違う判断がおおよそ倍か半分以下になった、サイトマップのエラーの数が変わった、人が直す失敗が起きた・直った。
  何もしなくてよい失敗（下の表の1行目）では知らせない。続いたときは、実行の失敗として `ops/cron-failure` の Issue に載る。
- 1日に見るのは950件まで。未登録が増えて入りきらない日は、残りを次の日へ回し、その件数を出す。登録済みの一巡は先に取る。
- Google が見せるのは索引にある版で、今のページをその場で調べた結果ではない。直してから反映まで日数がかかる。

### どのページか

Issue には出ない（下の「公開しない理由」）。見る方法は2つ。

1. Search Console の「ページ」の画面
2. 分析用の受け手の鍵がある Mac で `node growth/scripts/index-status.mjs show`。
   ファイルにするなら `show --out <リポジトリの外のパス>`

一覧の「公開から28日以上たち、登録されないままのページ」は、直す候補。測定中のページと料金記事は出さない。
並んでいる数値（本文からのリンク数・字数・公開日）は手がかりで、原因の証明ではない。

## 最初の設定（1回だけ）

2026-12-23 に済み、`probe` で「制限付き」のまま検査まで通った。やり直すとき（鍵のアカウントを替えたときなど）の手順。記録が一度もできていないうちは「準備待ち」と出て、緑で終わる。
一度でも記録ができた後は、鍵のアカウントを替えたときも、権限が外れたときも、終わるまで「失敗」で赤くなる。

1. Google Cloud（`GCP_SERVICE_ACCOUNT_JSON` のプロジェクト）で **Google Search Console API** を有効にする。
2. Search Console >「設定」>「ユーザーと権限」で、同じ鍵のサービス アカウントを**「制限付き」**で追加する。
   アドレスは Google Cloud の「サービス アカウント」の画面にある。**公開の場所に書かない。**
3. 1件だけ試す: `gh workflow run index-status.yml -f mode=probe`。
   実行の要約に `permission=siteRestrictedUser … inspect=ok seconds=…` と出れば、次の定期実行から始まる。
   `seconds` は1ページの検査にかかった秒数。25分で950件を読むので、15秒を超えるようなら時間切れで赤くなることがある。
   すぐ始めるなら `-f mode=run`。全ページの基準がそろうまで3日かかる。
   1日の分は太平洋時間で数える（日本時間の17時、夏は16時に替わる）。それより後に手で動かすと、翌日の定期実行と同じ日の分になり、
   翌日の回は残りだけを読む。使い切っていれば、何も読まずに緑で終わる（赤い回をやり直したときは、赤のまま）。

`probe` は3〜4回だけ読んで終わる。記録も Issue も変えない。

## 赤くなったとき

Issue の先頭に理由が出る。

| 出る説明（語） | すること |
| --- | --- |
| 上限・時間切れ・Google 側の失敗（`quota` `call_limit` `time_limit` `unstable` `low_success` `server_error` `transport` `rejected` `malformed`） | 何もしない。残りは次の回が先に読む。3日続いたら、Issue の「失敗」の後ろに出る理由（`rejected 41` など）と実行の記録を見る |
| 権限が無い（`permission_denied`） | 上の「最初の設定」の2。外れた理由も確かめる。`probe` の記録に `permission=siteRestrictedUser` まで出て、その後で断られたなら、Google 側の条件が変わったと見る（2026-12-23 は「制限付き」で通った）。オーナーが「フル」に上げるかを決める（要る権限は、公式の文書に書かれていない） |
| API が有効でない（`api_disabled`） | 同じく1 |
| 鍵で認証できない・読めない（`authentication_failed` `credential_unavailable`） | `data/credential-expiry.json` の `gcp_service_account` の手順で鍵を直す |
| 一度に多く外れた（`mass_waiting`） | 次の日の結果を待つ。その間に本番のページが開けるか、noindex や robots.txt を変えていないかを見る |
| 翌日も同じだった（`mass_confirmed`） | Search Console の「ページ」「手動による対策」「セキュリティの問題」を見る |
| 測定中のページの一覧が読めない（`holds_unreadable`） | 台帳の形が変わった。`growth/lib/index-status-site.mjs` の `heldPages` を合わせる。検査の記録は残っている |
| 公開鍵が確かめられない（`recipient_unavailable`） | 変数 `ANALYTICS_RECIPIENT_PUBLIC_KEY_BASE64` と `growth/lib/acquisition-handoff.mjs` の指紋を合わせる。検査の記録は残っている |
| 前回の記録が壊れている（`state_invalid` `record_invalid`） | 一番新しい成果物 `index-status-…` を GitHub の画面で消す。次の回は一つ前を使う |
| サイトマップ・ページ・台帳が読めない（`sitemap_invalid` `pages_unreadable` `snapshots_unreadable` `stop_route_missing` `unexpected`） | もう一度動かしても直らない。直前に入った PR で形が変わっていないかを見て、`growth/lib/index-status-site.mjs` か台帳を合わせる。Issue は変わらないので、実行の記録で見る |
| `show` が止まる（`recipient_key_missing` `no_record` `out_exists` `out_folder_missing` `out_inside_repository` `github_unreadable`） | 順に、受け手の鍵が無い Mac・記録がまだ無い・同じ名前のファイルがもうある・書き先のフォルダが無い・書き先がリポジトリの中・`gh` が無いかログインしていない |
| Issue が変わらず、実行も赤（`github_unreadable`） | GitHub 側の一時的な失敗。もう一度動かす |
| 古い回をやり直したら赤（`newer_record`） | 何もしない。新しい回の記録を巻き戻さないために止めた。今日の分を足すなら「Run workflow」で `run` |

鍵を取り替えた次の回は、前回の記録を読めないので、基準を3日かけて作り直す。Issue にそう出る。作業は要らない。

## 止め方・戻し方

止めるときは、次を実行して `data/emergency-stop.json` を書き換え、PR で入れる。次の回から何も読まずに終わる。

```
node scripts/check-emergency-stop.mjs --trip index-status --reason emergency_stop --by human
```

止めるのは AI でもよい（そのときは `--by ai`）。**戻すのは人だけ**: 同じファイルの `index-status` の所で、`stopped` を `false`、`reason` を `null` に
変える PR を入れる（`stopped_at` と `stopped_by` は残してよい）。90日以内なら続きから始まる。

- 止めている間、Issue は最後の内容のまま残る。更新の日付で見分ける。
- 日本時間の0時から、その朝の運転の記録が入るまで（9時半ごろ）は、この PR の検査が通らない。
  急ぐときは、Search Console の「ユーザーと権限」から鍵のアカウントを外す。その後の回は赤くなるが、1ページも読まない。

**GitHub の「Disable workflow」は使わない。**起動しなかったことを見張る `scripts/lib/cron-silence.mjs` に載っているので、
cron-health が毎朝落ちる。

やめるときは、次を1つの PR で消し、Search Console からアカウントを外す（一部だけ消すと、台帳の照合が落ちる）。
監視の Issue（`ops/cron-failure`）に index-status の記録が残っているうちは消さない。復旧を確かめられず、Issue が自動で閉じなくなる。

- `.github/workflows/index-status.yml`、`growth/scripts/index-status.mjs`、`growth/lib/index-status*.mjs`、`.github/workflows/seo-check.yml` の試験の段
- 台帳: `data/emergency-stop.json` の経路、`data/credential-expiry.json` の `agents`、`data/injection-surface.json`、`scripts/lib/cron-silence.mjs` の行
- 文書: この手引き、`docs/README.md`・`scripts/README.md` の行
- 外の見張り: `scripts/stop-alerts.test.mjs` の `CALLERS`、[alerts.md](alerts.md) の表、healthchecks.io の `index-status`（残すと「合図なし」のメールが来る）
- **業者の台帳（`data/vendor-register.json`・`data/vendor-operating-review.json`）は、この PR では触らない。**用途の文を消すと、業者の審査のやり直しを
  求めて検査が落ちる。用途の文は、次の月の審査のときに消す

## 公開しない理由

Google の API の規約（Google APIs Terms §5(e)）は、API から受け取った内容の公開表示を制限している。
そのため、公開する Issue・ログ・要約には件数だけを出し、ページごとの結果は暗号化した成果物にだけ入れる。
成果物は90日で消える。動いている間は、最新の行を次の回が書き写して使う。
成果物の大きさは誰でも見られるので、1ページの変化が大きさに出ないよう、空白で埋めてそろえている。
読んだ規約と判断は [vendor-search-console-api-review-2026-12-23.md](../vendor-search-console-api-review-2026-12-23.md)。

- 次の回が読む記録（`state.enc.json`）: Google の鍵から作った鍵で暗号化する。新しい秘密を増やさない。
  **その Google の鍵が漏れたら、鍵を消すだけでなく、成果物 `index-status-…` も全部消す**（漏れた鍵で開ける）
- ページごとの結果（`detail.enc.json`）: 分析用の受け手の公開鍵で暗号化する。開けるのは受け手の鍵がある Mac だけ
