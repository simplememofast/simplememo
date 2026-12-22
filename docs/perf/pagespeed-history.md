# PageSpeed と TBT: 経緯と実測

> 2026-12-22 に `CLAUDE.md` から一字も変えずに移した記録。**いまの決まりは `CLAUDE.md`「PageSpeed と TBT」。**古い所: 「予算は一度も割っていない」「未達ではない」（09-25）は 10-31 に失効した。「遅い計測機の日に閾値をまたぐ」を誤報と見た 11-10 の読みは、11-11 に向きが逆と分かった。TBT を合計で判定していたのは 11-11 まで（いまは自サイトの分）。Cloudflare の preview URL は 2026-10-20 から Cloudflare Access の認証が要る。

### PageSpeed の production browser checks — 09-19 に止まり、09-24 に日次で戻した

上の節の「未確認」を潰した。**5日間走っていなかった。**

`pagespeed-audit.yml` は `paths` 絞り込み（`index.html` / `en/index.html` /
`assets/**` / `scripts/perf/**` / 自分自身）で、**当時 `schedule` が無かった。**
PR でも push でも local と production の両方を Lighthouse で3回ずつ測るが、
**`PERF_BASE_URL=https://simplememofast.com` を渡す `browser_checks.cjs` だけは
`Measure mobile pages` ステップの中の条件分岐でしか走らない。**この環境変数を
production へ向ける経路は**リポジトリ内に他に無い**（`grep -rn PERF_BASE_URL`）。

auto-merge の `GITHUB_TOKEN` マージは push run を起こさないので、
**2026-09-19T02:35Z 以降 0 回。**その間に監査対象パスへ触れて main に入った
コミットは **8件**（#1477 #1484 #1491 #1510 #1532 #1555 #1562 #1564）。
**PR 側の run は代わりにならない** —— PR も production を測るが、それは
**そのマージが出る前の本番**である。

**意図的ではないと台帳で確かめた。**`escalation-rules.json` の
`post-merge-performance-budget` は who: self_then_owner / within_hours: 24 /
channel: daily_report で、**2026-09-18 にオーナーが明示承認**している（PR #1449）。
その規則が拾うはずの監査が**翌日から**止まり、`monitoring-coverage.json` の
`autopilot_failure_intake` は今もこの種別を `covers_failure_class` に載せていた。
**規則は生きているのに経路が死んでいて、被覆台帳は見張っていることになっていた。**

**直し方（PR #1570）:** `schedule`（cron `30 20 * * *`）を足し、production browser
checks のガードに `schedule` を含めた。Python は変えていない ——
`verify_production.cjs` は `event_name != 'push'` で既に走るので schedule でも
`verified` が立ち、`summarize.py` の `require_production` を push 限定に残したので
デプロイ反映中に硬直的に落ちない。

### 初回の scheduled run で確かめた（2026-09-24T23:18Z）

**反証条件（`Production is an unverified baseline observation` が出ること）は
起きなかった。**

    Enforced groups: local-ja, local-en, production-ja, production-en
    SUCCESS

広げたガードが効いた直接証拠は、`browser_checks.cjs` の PASS 行が**2本**出ること:

    PASS: 20 ... scenarios at http://127.0.0.1:8765.
    PASS: 20 ... scenarios at https://simplememofast.com.   ← push / schedule でだけ出る

**日次 cron は毎日必ず配信されるが、約2時間50分遅れる。**Autopilot Act
（cron `0 0 * * *`）の実配信は 09-19 02:42Z / 09-20 02:54Z / 09-21 02:51Z /
09-22 02:52Z / 09-23 02:52Z / 09-24 02:42Z で**6日連続で欠けなし**。PageSpeed も
公称 20:30Z に対し実配信 23:18Z（2時間48分遅れ）。
**「公称時刻に来ていないから壊れている」と読まない。**

**頻度の違う cron を対照に使わない。**15分間隔の Decision Monitor は1日96回要求に
対し本日の配信が5回で、これを見て「GitHub が間引いているから日次 cron も不確実だ」と
結論しかけた。**誤り。**合流されるのは高頻度 cron のほうで、日次は上記のとおり欠けない。
**対照は同じ頻度のものから取る。**

### production-ja は 91 前後へ漂流した。原因は特定できていない（2026-09-25）

監査を戻したので5点取れた。**すべて SUCCESS・0 below / 0 above で、予算は一度も割っていない。**

    時刻(UTC)      種別   ja スコア min/中央/max   ja LCP 中央   ja TBT      en 中央
    09-24 09:20Z   PR     95 / 97 / 99            2.39 s        30-31 ms    98
    09-24 19:09Z   PR     95 / 95 / 96            2.61 s        68-74 ms    97
    09-24 23:24Z   日次   90 / 90 / 92            3.22 s        79-82 ms    97
    09-25 12:25Z   PR     90 / 92 / 93            3.05 s        77-80 ms    98
    09-25 23:31Z   日次   91 / 91 / 92            3.06 s        64-96 ms    98

**時刻の効果ではない。**09-25 の昼（12:25Z）が夜と同じ水準を出している。
**段差でもない** —— 97 → 95 → 90 → 92 → 91 と漂流し、直近3点（2つの時刻・2日）が
90-92 / LCP 約3.05s に落ち着いている。en は 97-98 で動いていない。

**リポジトリの変更のせいだという証拠は無い。**窓（09-24 09:20Z〜23:24Z）には11マージ・
うち7件が本番配信ファイルに触れており、大きいのは #1573（55ファイル・日本語フォント
サブセット差し替え）と #1575（43ファイル）。**だが両方より後の 19:09Z がまだ 95 だった。**
ホームページ自体も窓の前後で **+533 bytes / 180KB**、script 12→12、style 5→5、
woff2 参照 8→8 でしかない。差し替えたフォント3本は本番で `cf-cache-status: HIT`
（新しい方は 15852 bytes で旧 16008 より小さい）。

### この調査で使った計器の誤り3つ

**① 候補を PageSpeed の `paths` で絞った。**`paths` は**ワークフローを起動するかの条件**で、
本番が配信する内容の範囲ではない。これで「候補は #1573 の1件」と報告しかけた。実際は7件。

**② 「local が動いていないからページのバイトではない」と読んだ。**
`local` は**全5本で TBT が 0**。TBT の変化を検出できない計器なので、動かないことは
何の証拠にもならない。localhost は網が無いので LCP も CPU 律速になる。

**③ 「97」1本を基準線として扱った。**前側の標本が n=1。5点並べると 97 は最高値であって
安定した基準ではない。MAD は 13-79ms あり、`MEASUREMENT` の但し書きどおり小標本。

### 次にこれを切り分けるなら

**手元の Lighthouse で commit を前後比較しても空振りする**（②のとおり local は鈍い）。
効く道具は2つ:

- **Cloudflare のコミット別 preview URL** を同じハーネスで測る。同じCDN・違う内容で並べられる
- **日次監査の点を増やす。**いまは毎日1点入るので、週単位で水準が見える

**予算を割るまでは規則（`escalation-rules.json` の post-merge-performance-budget /
stop_automation: false）は発火しない。**いま失っているのは余裕であって、未達ではない。

### 2026-11-10 — TBT の予算を割り始めた。ページの変化では説明できない（計測機の速さを要約に出した）

**上の「未達ではない」は 10-31 に失効した。**日次の監査は 10-31 以降の10回のうち7回が落ちている。
各回のジョブログの FAILURE 行は7回とも `production-en: median TBT exceeds 200 ms`（うち2回は
production-ja の同じ行も）で、スコア・LCP・CLS の行は無い。その前の 10-29〜10-30 の3回は別の失敗で、
`CHROME_VERSION_CHANGED` のため計測そのものが無い。

**ページの側は動いていない。**最後に通った 10-27 の回から、落ち始めた 10-31 の回までの
間に、`index.html`・`en/index.html`・`js/`・`assets/home-perf/`・`assets/css/` を変えたコミットは無い
（`git log` で確認。この間に配信に触れたのは #2220 の `functions/_middleware.js` だけ）。
TBT の閾値（200ms）も 09-16 から変わっていない。

**同じ期間に動いたのは計測の側。**#2218（10-31）が監査のブラウザをランナーの Chrome から
Chrome for Testing 155.0.8059.39 に固定し、その数日前にランナーのイメージが替わっている
（10-29・10-30 の `CHROME_VERSION_CHANGED` がその跡）。**どちらが効いたかは分けられていない。**

**読み（未確定）:** 計測機が遅い日に、simulate の TBT が閾値をまたぐ。Lighthouse は計測の前に計測機の
CPU を測り（`environment.benchmarkIndex`。高いほど速い）、1000 以下だと「slower CPU」の警告を
`runWarnings` に入れる（12.8.2 の `core/gather/driver/environment.js` を読んで確認）。
**この値はこれまで要約に出しておらず**、ログからは確かめようが無かった。

いまは `scripts/perf/summarize.py` が、各回の benchmarkIndex と警告の有無を
「Measuring machine」の節に出す。**判定には使わない**（遅い計測機を理由に予算の失敗を通さない。
`test_summarize.py` の `test_a_slow_measuring_machine_never_excuses_a_budget_failure`）。

- **数日ぶん並べてから読む。**落ちる日の benchmarkIndex が通る日より低ければ、この読みが当たり。
  そのときの選択肢は計測の較正（`cpuSlowdownMultiplier`）か判定の扱いで、**オーナーが決める**
- **反証条件:** 落ちる日と通る日で benchmarkIndex が変わらなければ、この読みは外れ。
  ブラウザの固定版（Chrome for Testing）の側か、まだ見ていない要因を疑う
- **閾値を上げて緑にしない。**規則 `post-merge-performance-budget` は発火している状態

### 2026-11-11 — 5本を並べた。計測機が遅いほど TBT が高い。**ただし「遅い計測機のせいで落ちる」とは読まない**

反証条件は起きなかった（落ちた回の benchmarkIndex は通った回より低い）。手動で3本足して、5本を並べた。

| run | 時刻（UTC） | 起動 | benchmarkIndex（production-en の中央値） | production-en の TBT（3回） | production-ja の TBT（3回） | 結果 |
| --- | --- | --- | ---: | --- | --- | --- |
| 42835011072 | 11-10 14:31 | PR | 3436 | 136 / 132 / 120 | 130 / 113 / 117 | SUCCESS |
| 42930175507 | 11-11 00:18 | PR | 3938 | 89 / 96 / 102 | 109 / 99 / 101 | SUCCESS |
| 42930326051 | 11-11 00:19 | 手動 | 2026 | 224 / 220 / 216 | 200 / 212 / 198 | **FAILURE**（en） |
| 42932183520 | 11-11 00:33 | 手動 | 2601 | 147 / 149 / 176 | 148 / 162 / 162 | SUCCESS |
| 42933237256 | 11-11 00:41 | 手動 | 2029 | 218 / 194 / 175 | 196 / 194 / 193 | SUCCESS（en の中央値 194） |

- **5本とも、benchmarkIndex が低いほど production の TBT が高い。**benchmarkIndex × TBT（en の中央値）は
  38万〜45万でほぼ一定。2本目と3本目は計測の区間が重なっていて（00:18〜00:24 UTC）、同じ本番を測っている。
  違うのは割り当てられたランナーだけ
- **理由は Lighthouse の作り。**simulate は、観測した CPU の作業時間に固定の倍率（`cpuSlowdownMultiplier` = 4）を
  掛ける（12.8.2 が使う Lantern の `simulation/Simulator.js` の `cpuNode.duration / 1000 * multiplier` と、
  `core/audits/mainthread-work-breakdown.js`・`bootup-time.js` の同じ掛け算を読んで確認）。
  計測機が半分の速さなら、数字はほぼ倍になる

**「遅い計測機を外せば緑」と読まない。**Lighthouse の `docs/throttling.md`（v12.8.2）は、既定の4倍を
「benchmarkIndex 1500〜2000 の計測機（High-End Desktop）を mid-tier mobile に落とす倍率」と書き、
計測機の速さが違うなら倍率を較正するよう求めている。**想定に近いのは遅い方（約2000）で、速い方
（3400〜3900）は絞りが足りない。**想定に近い2本では production-en の TBT の中央値が 220・194ms、
production-ja が 200・194ms —— **予算（200ms）の境目にいる。通っていた回のほうが甘かった。**
（資料の表は Chrome 86 の頃のもので、その後に指標の大きさが動いた可能性は残る。確かめていない。）

**11-10 の読みは向きが逆だった。**上の節は「計測機が遅い日に閾値をまたぐ」と書き、遅い計測機を誤報の
原因のように扱っていた。計測機の値が取れたあと、**「どの速さが想定か」を一次資料で読んで**向きが分かった。
値が仮説と同じ向きに動いたことを、仮説の結論（誤報）まで当たった証拠にしかけた。

- **分けられていないこと:** (a) 日次の失敗は英語トップに偏っている（10-31 以降の7回とも en、うち2回は ja も）が、
  **この5本では en と ja の TBT はほぼ同じ**（中央値は en が高い回が2本、ja が高い回が2本、同じが1本）。
  境目の上で en がわずかに高く出やすいのか、偶然なのかは分けられていない。要約の Script bootup で `/en/` の行が
  `/` の約2倍に出るが、これは帰属の違い（日本語側は URL の付かない作業に入る）の可能性がある —— 手元で1回ずつ
  測った主スレッドの総量は同程度だった（en 1534ms・ja 1563ms。本番ではなく手元の配信、計測は1回ずつ）。
  計測レポート本体（成果物）はエージェントの作業環境から取れず、要約に出るのは上位3項目だけ。
  (b) 9月（TBT 30〜96ms）の計測機の速さは記録が無い。ページが重くなったのか、計測機が変わったのかは分けられない
- **決めていないこと（オーナー判断）:** 計測を較正して計測機によらず同じ端末を模すか（速い計測機では倍率を
  上げる。判定は安定するが、いまのページは境目〜超過になる）、ページ側の主スレッドの仕事を減らすか、その両方か
- **変えていないこと:** 閾値（200ms）と判定。`test_a_slow_measuring_machine_never_excuses_a_budget_failure`
  （遅い計測機を理由に通さない）は、資料の読みとも合うのでそのまま

### 2026-11-11（続き）— TBT を作っているのは Google タグ（gtag.js）の評価だった

要約に long task と第三者の blocking time を出すようにして（#2303）、その PR 自身の実行（run 42937965524、
benchmarkIndex 2443〜2528、TBT は en 154 / 163 / 156・ja 158 / 160 / 152）で読めた。

| 群 | long task（模擬の開始＋長さ、ms） | 第三者の blocking time |
| --- | --- | --- |
| production-en（3本とも） | gtag.js 3532〜3580 + 145〜162、gtag.js 3680〜3742 + 242〜246、文書 1032〜1086 + 100〜101 | Google Tag Manager 287〜307、ほかは 0 |
| production-ja（3本とも） | gtag.js 3693〜3921 + 155〜169、gtag.js 3852〜4076 + 244〜261、文書 1069〜1227 + 123〜126（2本には帰属の無い 50〜126 も。開始 1005〜1153） | Google Tag Manager 303〜319、ほかは 0 |
| local（6本とも） | 文書 777〜914 + 97〜123（2本には帰属の無い 52〜82 も。開始 752）。gtag.js は無い | ahrefs.com 0（en は fazier.com 0 も） |

- **本番の TBT は gtag.js の2つの作業だけで出来ている。**文書に帰属する作業と帰属の無い作業（50〜126ms）は開始が
  1.0〜1.2s で、FCP（1.9〜2.0s）より前なので数えられていない
- **TBT（152〜163ms）は Google Tag Manager の blocking time のほぼ半分。**Lantern は TBT を楽観と悲観の見積もりの
  0.5 ずつで出す（12.8.2 が使う `lantern/metrics/TotalBlockingTime.js` の `coefficients` を読んで確認）
- **手元（local）の TBT が 0 なのは、gtag のスニペットが本番のホスト名でしか動かないから**
  （`index.html` の先頭の `location.hostname` の判定）。local が緑でも、本番の TBT については何も言っていない
- 上の5本の「benchmarkIndex が低いほど TBT が高い」は、**gtag.js の評価時間が計測機の速さに比例している**と読める
  （この回の2つの作業の長さを benchmarkIndex 2000 と 3900 に換算すると TBT は 約205ms と 約80ms で、実測の 194〜220・96 とおおよそ合う）

**だから、CSS・レイアウト・自サイトのスクリプトを削っても本番の TBT は動かない。**動かせるのは Google タグの
読み込み方だけで、それは計測の取り方を変える判断になる（`Do not remove analytics ... to improve scores` はそのまま）。

- **手元で見えたこと（参考）:** 起動直後のブラウザの最初の Layout は1回で 77〜131ms かかり、同じブラウザで2回目に
  開くと 4〜7ms（作業環境の Chromium 153・各5回の中央値）。Web フォントを止めても、sans-serif を強制しても
  変わらない。上の表の「文書」の long task がこれにあたると読んでいるが、FCP より前なので TBT には入らない
- **オーナーの判断（2026-11-11）:** 判定を自サイトの分と Google タグの分に分ける。候補とそれぞれが変えるものは
  次の節、決めた形はその次の節。閾値は動かしていない

### 2026-11-11（続き2）— 直し方の候補を一次資料で読んだ。**どの案も、計測か判定のどちらかを変える判断になる**

- **較正の行き先は読めない。**`docs/throttling.md` が案内する計算機（`patrickhulce/lighthouse-cpu-throttling-calculator`
  の `pages/index.js`）は benchmarkIndex 1533 で4倍・2000 で6倍、その先は 233 ごとに1倍ずつ上げる。上の6本
  （2026〜3938）なら 6.1〜14.3倍で、Lantern の掛け算でそのまま換算すると production-en の TBT の中央値は
  約320〜500ms（計算機が自分で付ける幅の下限でも 約230〜300ms）。**額面どおりなら、上の節の「約2000 の計測機は境目」は甘い**
  —— 表の幅（1500〜2000）だけを読み、同じ文書が案内する計算機を読んでいなかった。ただし対応表は Chrome 86
  （2020年）の時点のままで（11-11 の main の文書も同じ）、その後に同じ機械の benchmarkIndex がどれだけ
  上がったかは分からない。**換算は計算で、測っていない。較正後の水準は上にも下にも外れうる**
- **Lighthouse 自身も第三者コードを不合格にしている。**`third-party-summary` は blocking time の合計が 250ms を
  超えると不合格（12.8.2 の `PASS_THRESHOLD_IN_MS`）。本番は 287〜319ms
- **Cloudflare Zaraz へ移す案は、GA4 の取り方の作り直しになる。**Cloudflare の文書（`cloudflare-docs` の
  `zaraz/faq.mdx`・`advanced/datalayer-compatibility.mdx`・`pricing-info.mdx`）: 拡張計測の自動イベントは出ない
  （Page View・Session Start・First Visit だけ）。`dataLayer.push` の互換は `event` キーを持つオブジェクトだけで、
  このサイトの `dataLayer.push(arguments)`（`js/app-store-tracking.js`）は通らない。無料は月100万イベントまでで、
  超えると有料に切り替えない限り翌月まで止まる。公開されている GA4 部品（`managed-components/google-analytics-4` の
  `src/requestBuilder.ts`）は、client id の無い訪問者に UUID を振り、engaged の判定が「10秒以上・コンバージョン
  1件以上・2ページ以上」の**全部**（GA4 の定義はどれか1つ）。Zaraz が gtag の `_ga` を引き継ぐか、動いている版が
  公開ソースと同じかは確かめていない
- **読み込みを遅らせる案も計測が変わる。**最初の操作や一定秒数まで待つと、その前に離脱した訪問の `session_start`・
  `page_view` が記録されない。GA4 ファネル（`growth/` の `measurement_version=2026-09-05`）の分母が動き、進行中の
  実験と比べられなくなる。主スレッドの仕事そのものは減らず、起きる時刻が後ろへずれるだけ
- **自サイトの側で減らせる分は、あっても小さい。**上の節の回では本番の TBT に入る自サイトの作業は読めなかった
  （0 と書いたのは言い過ぎで、下の実測では英語トップに最大 57〜64ms が残る）

### 2026-11-11（決定）— TBT の判定を、自サイトの分と Google タグの分に分けた（オーナー判断）

オーナーが選んだのは「判定を2つに分ける」。**GA4 の取り方も、計測（Google タグ込みで測る）も変えていない。**
変えたのは `scripts/perf/summarize.py` の判定だけ。

- **自サイトの分（予算は 200ms のまま）:** 各回の `TBT − 0.5 × Google タグの TBT impact` の中央値で判定する。
  impact は、Lighthouse の `third-party-summary` が URL ごとに出す `tbtImpact` のうち、ホストが
  `www.googletagmanager.com`（と `googletagmanager.com`）のものの合計。**半分だけ引くのは、Lighthouse 12.8.2 の
  TBT が楽観と悲観の見積もりを 0.5 ずつで混ぜた値で、表の `tbtImpact` は悲観の側だから**（Lantern の
  `TotalBlockingTime.js` と `core/computed/tbt-impact-tasks.js` を読んで確認）。楽観の窓は悲観の窓の内側に
  あるので、こう引いた残りは自サイトの本当の分より小さくならない（大きく出ることはある）
- **表が読めない回は、何も引かない。**監査が無い・形が違う・URL や数値が読めないときは、その回の TBT を丸ごと
  自サイトの分にする。読めないことで通ることは無い
- **Google タグの分（記録と見張り）:** 要約の「TBT split」に、合計・タグの impact・自サイトの分・重さの指数
  （impact × benchmarkIndex ÷ 1000）を毎回出す。指数の中央値が 1200 を超えたとき・量れないときは
  「Google tag watch」に出し、**日次（schedule）の回だけ落とす。**PR の回は落とさない
  （Google のスクリプトが重くなったことで、関係の無い PR を止めない）
- **見張りの水準 1200 の置き方:** 11-10・11-11 の6本を合計から換算すると、指数は 約730〜910
  （benchmarkIndex 2026〜3938）。観測の最大より約3割上に、測り足す前に置いた。**予算ではなく見張りの水準**で、
  超えたら「タグが重くなった」という知らせ。水準を動かすのはオーナー
- **最初の実測（この変更の PR の回、run 42947273642、benchmarkIndex 1926〜2058）:**

  | 群 | TBT の合計 | Google タグの impact | 自サイトの分（最大） | 重さの指数 |
  | --- | --- | --- | --- | --- |
  | production-ja | 225 / 197 / 244 | 450 / 394 / 444 | 0 / 0 / 22 | 904 / 796 / 914 |
  | production-en | 243 / 240 / 253 | 370 / 366 / 379 | 58 / 57 / 64 | 733 / 739 / 730 |
  | local-ja | 0 / 0 / 38 | 0 | 0 / 0 / 38 | 0 |
  | local-en | 0 / 0 / 0 | 0 | 0 | 0 |

  **合計で判定していたら、この回は英語（中央値 243）も日本語（225）も落ちていた。**日本語の2本は合計が impact の
  ちょうど半分で、全部が Google タグ。英語に残る 57〜64ms は、自サイトの作業か、Google タグの作業が楽観の窓にも
  入った分かを、この要約からは分けられない（どちらでも「最大」の中に入る）。local-ja の1本の 38ms は
  `js/app-store-tracking.js` の作業（FCP の後に 125ms）で、**自サイトの作業が TBT に入る回はある**
- **benchmarkIndex は自サイトの判定に入らない**（`test_the_machine_speed_never_enters_the_site_budget`）。
  使うのは、タグの重さを計測機の速さで揃えるところだけ
- **残る限界:** (a) Performance スコア（90 以上）には今も Google タグの分が入っている。遅い計測機の日にスコアの側で
  落ちたら、この分割では通らない（その形はまだ起きていない） (b) 0.5 は Lighthouse 12.8.2 の係数。`read_run()` は
  ほかの版を受け付けないので、版を上げるときに係数を読み直す (c) 利用者の端末で Google タグが主スレッドを使う
  時間は減っていない。減らす案（読み込みの遅延・Zaraz）は上の節で、計測を作り直す判断になる
