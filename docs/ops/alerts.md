# 止まったこと・期限の知らせ

定期処理が落ちた・止まった・期限が近い、を人へ知らせる道は2本ある。どちらも AI は使わない。

1. **GitHub の中**: 見張りが Issue を立てる → 毎朝の Autopilot Act が台帳へ運ぶ → 日報のメールに載る
2. **GitHub の外**: 定期処理が毎回 healthchecks.io へ合図を送る。失敗の合図が来るか、合図が来なくなると、向こうがメールする

2 を足した理由（2026-12-23）: 12-13〜23 は Autopilot Act が落ち続け、1 の道が丸ごと止まって誰も気づかなかった。
1 は全部が GitHub の定期実行の上にあるので、自分が止まったことは知らせられない。

## 何が起きると、どこへ出るか

| 起きたこと | GitHub の中 | 外からのメール |
| --- | --- | --- |
| 定期実行が失敗した・時間切れになった | 次の朝 07:00 に `ops/cron-failure` の Issue。失敗したジョブと段の名前も出る | 下の7つは、失敗の合図ですぐ |
| 定期実行が始まらない | 同じ Issue（対象は `scripts/lib/cron-silence.mjs`） | 下の7つは、合図が1日と猶予の間来なければ |
| 見張り（Cron Health）自身が止まった | `ops/cron-health-silent` の Issue（Autopilot Health が見る） | `cron-health` |
| 7日以内に、暦だけで検査が落ちる | `ops/date-lookahead` の Issue | 残り3日を切るか、期限を過ぎて落ちている間は `deadlines` |
| Autopilot Act が落ちた・始まらない | `ops/cron-failure`。ただし台帳とメールへは運ばれない | `autopilot-act` |
| GitHub Actions 全体が止まった | 何も出ない | 7つとも合図が来なくなる |

Autopilot Health と Cron Health は、互いの起動を見張っている。**どちらも GitHub の「Disable workflow」で止めない。**

## 外の見張りの7つの名前

「DOWN」「UP」のメールの件名に出る名前と、最初に見る所。毎日の催促（「Reminder: …」）は件名に数しか出ないので、本文の名前で引く。
時刻は予定で、起動は遅れることがある。

| 名前 | 合図（JST） | 失敗か合図なしのとき、困ること | 最初に見る所 |
| --- | --- | --- | --- |
| `deadlines` | 毎日 04:23 の回 | **期限を過ぎると、サイトの更新が全部止まる。** 残り3日を切ったか、もう過ぎたか、期限を測れなかった | `ops/date-lookahead` の Issue。無ければ Date Lookahead の最新の回。直し方は [no-ai-runbook.md](no-ai-runbook.md) |
| `renew-apple-domain` | 毎日 04:23 の回 | **切れるとアプリがストアから消え、サイトとメールも止まる。** Apple かドメインの期限まで14日以内か、期限を見られなかった。払えるのはオーナーだけ。両方を台帳に書くまで毎日続く | Date Lookahead の最新の回で、ジョブ `lookahead` の「Owner renewals」の段。「更新が近い: …」なら、出た物ごとに、**先に払い済みかを確かめ、まだなら払う**（払い済みの物も、台帳に書くまで出る。ドメインは自動で払われていることがある）。「14日以内に更新する物は無い」なら、合図が届かなかっただけ。どちらの行も無ければ、期限を見られなかった（この段は失敗しても赤くならない）ので、両方を同じように確かめる。確かめ方と払い方は [no-ai-runbook.md](no-ai-runbook.md) の 4-3 |
| `site-checks` | 毎日 10:37 の回 | 公開中のサイトの検査か、運転の記録の検査が落ちている。前者なら更新が公開されない | Main Daily Validation の最新の回。赤いジョブが `routine-health` だけなら、公開は止まっていない |
| `autopilot-act` | 毎日 09:00 | GitHub の中の知らせが、台帳と日報のメールへ運ばれない | Autopilot Act の最新の回 |
| `cron-health` | 毎日 07:00 | ほかの定期実行が落ちても、Issue が立たない | Cron Health の最新の回 |
| `seo-daily` | 毎日 06:00 | 検索の数値の取り込みが止まる | SEO Daily の最新の回。赤いジョブが `Bing search read-only` だけなら、下の「Bing の許可を取り直す」 |
| `index-status` | 毎日 12:17 | 登録状態の検査が止まる。急がない | [index-status.md](index-status.md) の「赤くなったとき」 |

メールが来たら: 表の「最初に見る所」を開き、赤い段を読む（読み方は [no-ai-runbook.md](no-ai-runbook.md) の1）。
`deadlines` と `renew-apple-domain` は日付があるので先に見る。この2つは、回が全部緑でもメールが来る。赤い段が無くても、表に書いた所を読む。
ほかは、その日のうちに気づけば足りる。
直したあと「UP」に戻るのは、次の定期実行のとき。「Run workflow」で手で動かした回は合図を送らない。

## Bing の許可を取り直す（約30日ごと・5分・AI なし）

Bing の検索の数値を読む許可は、約30日で切れる（実測は1回）。前に取り直した日は、GitHub の Secrets の画面で
`BING_WEBMASTER_REFRESH_TOKEN` の更新日を見る。切れる前に取り直してもよい。
2026-12-23 は、同じ手順を別の道具で本物の Bing に通し、次の朝の回で合格した。下の道具で取り直すのは次が初めてなので、**最初の1回は AI が使える日に行う。**

`simplememofast` で `gh auth login` してある Mac のターミナルに、2行とも貼る（リポジトリの写しは要らない）。

```sh
gh api -H 'Accept: application/vnd.github.raw' repos/simplememofast/simplememo/contents/scripts/bing-reconsent.py > ~/bing-reconsent.py
python3 ~/bing-reconsent.py
```

案内のとおりに、Bing の画面から2つの値を写し、ブラウザで「許可」を押す。あとは道具が、読み取りを1回試してから
GitHub の Secret 3つを入れ替える。値は画面にもファイルにも出ない。

- 合格は、次の朝の `Bing search read-only` が成功したとき。
- 止まるのは Bing の数値だけで、サイトもほかの数値も止まらない。ただし直すまで `seo-daily` は「DOWN」のままで、
  ほかの失敗が重なっても気づけない。すぐに直せないなら、[変数の画面](https://github.com/simplememofast/simplememo/settings/variables/actions)で
  `BING_API_ENABLED` を `false` にし、取り直したら `true` に戻す。**戻し忘れると、止まったまま知らせも来ない。**
- 接続の名前と仕組みは [bing-webmaster-collection.md](../bing-webmaster-collection.md) の「Re-consent」。

## 最初の設定（2026-12-23 に済み。作り直すときの手順）

7つとも周期1日・猶予12時間にしてある。後から足した `renew-apple-domain` は、2026-12-25 に1時間から直した。
GitHub の定期実行からの最初の合図は、ほかの6つが 2026-12-24、`renew-apple-domain` が 2026-12-25 に届いた。
下の手順6の「Remind me daily」も、設定のあいだだけ使った「API key」の「Revoke」も、2026-12-23 に済んでいる。
合図が来なくなったときのメールは、周期と猶予を1分にした試験で受け取った。
失敗の合図ですぐ来るメールは、2026-12-24 に、使っていない見本の見張り（一覧の「My First Check」）で受け取った。
落ちたままの間に毎日来るメール（件名は「Reminder: 1 check still down」）は、2026-12-25 に、同じ見本を落としたままにして受け取った。
見本は、試し終わったので、同じ日に「Pause」で一時停止にした。**見本の「Ping Now!」は押さない**（合図が届くと動き出し、1日あまり後から、またメールが毎日来る）。
押してしまったら、もう一度「Pause」を押す。
鍵が無い間は何も送らない。ジョブは「HC_PING_KEY が無いので何も送らない」と書いて成功で終わる。

1. [healthchecks.io](https://healthchecks.io/) で登録する。要るのはメールアドレスだけ。
   無料の Hobbyist（20件まで。ここで使うのは7件）のままでよい。氏名・会社名は入れない。
   最初からある見本の「My First Check」は使わない。消してよい。
2. プロジェクトの「Settings」の「Ping key」で「Create」を押す。「API key」は作らない（要らない）。
3. GitHub の secret `HC_PING_KEY` に入れる。端末なら `gh secret set HC_PING_KEY --repo simplememofast/simplememo`。
   **値をチャット・Issue・ファイルに書かない。**
4. 次の定期実行が、7つの見張りを自動で作る。手で作らない。1日でそろう。
5. そろったら、7つとも「Change Schedule…」で Grace Time を **12 hours** にする（最初は1 hour）。Period は 1 day のまま。
   このボタンは詳細の画面にある。詳細は、一覧の行の右端の「…」で開く（名前を押すと、名前の変更が開く）。
   GitHub の定期実行は遅れることがあり、2026年12月の初めには、前の回から32時間たって動いた日が2回あった。
   1時間のままだと、何でもない日にメールが来る。
6. 「Account Settings」>「Email Reports」で「Remind me daily」を選ぶ。
   選ばないと、落ちたままの間は最初の1通しか来ない。選ぶと、最初に落ちてから24時間ごとに、落ちている物をまとめた1通が来る。
   メールの「Unsubscribe」は、どれも開かない。催促と月ごとの報告のメールなら、その2つがまとめて止まる。
   「DOWN」「UP」のメールなら、「DOWN」「UP」の知らせそのものが来なくなる。

## 知らせが届くかを試す

GitHub 側は触らない。設定のあとに1回と、宛先を変えたときに行う。
2026-12-23 に合格した（「DOWN」が 20:37、戻したあとの「UP」が 20:39 に届いた）。

1. healthchecks.io の一覧で、`index-status` の行の右端の「…」を押す。「Change Schedule…」で Period と Grace Time を両方 1 minute にする。
2. 「Ping Now!」を押す。**押さないとメールは出ない**（画面で周期を変えて「止まった」になったときは知らせない作り）。
3. 2〜5分で「DOWN」のメールが届けば合格。先に「UP」のメールが来ることがあるが、待つのは「DOWN」の方。迷惑メールも見る。
4. Period 1 day、Grace Time 12 hours に戻し、もう一度「Ping Now!」を押して「UP」にする。

## 足す・減らす・やめる

- 足す: 呼び出し側のワークフローの最後に `heartbeat` ジョブを1つ足し、上の表と `scripts/stop-alerts.test.mjs` の
  `CALLERS` に名前を書く。送るのは定期実行の回だけ。見張りが自動でできたら、上の手順5と同じように猶予を 12 hours にする。
- 減らす: ジョブを消し、healthchecks.io でもその見張りを消す。**片方だけだと「合図なし」のメールが来る。**
- 全部やめる: GitHub の secret `HC_PING_KEY` を消す（次の回から何も送らない）。続けて healthchecks.io の見張りを消す。
- **定期実行そのものをやめるとき:**
  - `scripts/lib/cron-silence.mjs` の一覧に載っている物は、同じ PR でその行も外す。残すと、起動しないことを毎朝知らせ続ける。
    残したまま GitHub で無効にしたりファイルを消したりすると、Cron Health が落ちて、ほかの失敗も Issue に載らなくなる。
  - 最後の回が失敗のままだと、`ops/cron-failure` の Issue は自動では閉じない（次の回が来ないので、直ったことを確かめられない）。
    一覧から外した物の「起動の欠落」が Issue に残っているときも同じ。
  - その失敗から28時間たち、Issue に出ている物のうち**いまも動いている定期実行**の最新の回がどれも成功しているのを見てから、
    理由を書いて手で閉じる。やめた物と、GitHub で無効にした物は数えない。28時間より前に閉じると、次の朝に同じ失敗で新しい Issue が立つ。
- 鍵が漏れたら: healthchecks.io の「Ping key」で「Revoke」→「Create」、secret を入れ直す。
  漏れた鍵でできるのは、偽の合図を送ることと見張りを足すことだけ。記録の閲覧やサイトの変更はできない。

## 送る物と、相手

- 送るのは名前と成否だけ。本文・ログ・数値・ページの URL は送らない（`scripts/stop-alerts.test.mjs` が見張る）。
- 相手に残るのは、名前・時刻・成否・GitHub の実行機の IP アドレスと、登録したメールアドレス。
- 相手は1人で運営していて、数日止まることもあると自分で書いている。保証は無い。
  だから 1 の道は残す。見直した記録は [vendor-healthchecks-review-2026-12-23.md](../vendor-healthchecks-review-2026-12-23.md)。
- **1年に1回はログインする。** 合図が毎日届いていても、1年ログインが無いと「Inactive Account Notification」が届き、
  30日後にアカウントごと消される。
