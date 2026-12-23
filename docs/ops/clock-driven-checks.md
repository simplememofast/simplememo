# 暦だけで落ちる検査: 経緯と実測

> 2026-12-22 に `CLAUDE.md` から一字も変えずに移した記録。**いまの決まりは `CLAUDE.md`「暦だけで落ちる検査」。**古い所: 「公開ページを1日更新しないと、main も全PRも同じ6件で落ちる」とその説明は 2026-10-27 より前の動き（その上の囲みが今の動き）。`sitemap_lastmod.py` の行番号は当時の物。

## 日付の先読み — 暦だけで落ちる検査を、落ちる前に見つける（2026-11-10）

SEO Validation の検査のいくつかは**期限**を持つ（リンクゲートの保留の until、言及ウォッチの鮮度、
App Store 表示の確認日など）。期限は誰もコミットしなくても過ぎ、過ぎた瞬間に main も全PRも同じ検査で
落ちる。**原因がどのPRにも出ない。**

2026-11-09 0時（JST）、保留7行（until 11-08）が失効して全PRが落ち、Decision Monitor の公開PR
#2281 がそこで落ちて39時間詰まった（前日までは緑。#2284 で復旧）。11-10 に時計をずらして測ると、
7日以内に同じ形が3件あった（11-15 00:00 /obsidian/ ハブの保留、11-15 09:00 言及ウォッチ、
11-17 09:00 App Store 表示）。

**いまは `.github/workflows/date-lookahead.yml` が毎日（04:23 JST）測る。**時計を7日先にずらして
SEO Validation の検査を回し（libfaketime）、いまは通るのに先では落ちる検査を、最初に落ちる時刻つきで
Issue（label `ops/date-lookahead`）に出す。`scripts/health-intake.mjs` がそれをアクション台帳へ運ぶ。

- **Issue が開いていたら、期限の前に直す。**出ているのは「いまのデータのまま日付だけ進めたら落ちる」
  という予告で、直し方は検査ごとに違う（保留ならリンクを足すか新しい根拠で延長、定点観測なら実施、
  確認日なら実物と突き合わせて台帳を更新）。期限が無くなり、いま落ちている検査も無ければ、次の回が Issue を閉じる
- **手元で測る**: `sudo apt-get install -y faketime` のあと `node scripts/date-lookahead.mjs --run`
  （検査を1周するので15〜25分）。1本だけ確かめるなら
  `faketime '2026-11-15 00:30:00' node scripts/check-content-graph.mjs`（時刻は UTC で渡す）
- **ジョブが赤いときは「測れなかった」**（faketime が入らない・導出が壊れた等）。期限が無いという
  意味ではない。Issue はその回は触らない
- **Issue の「この先読みのジョブの中では、本物の時計でも落ちた検査」は、main が赤いという意味ではない。**
  先読みのジョブはブラウザ（playwright-core）を入れないので、`viewport-pool-browser.test.mjs` は
  毎回その行に出る（その検査は CI=true のとき playwright-core を要る。日付の期限は無い）。
  その行に見慣れない検査が増えたら、main の日次検証でその検査が落ちていないかを見る
- **実ランナーの初回（2026-11-11 00:32 JST、run 42845301207）**: 248本を20分で回し、期限4件
  （11-15 00:30 JST の `seo-check.js` と `check-content-graph.mjs`、11-17 09:30 JST の
  `check-store-facts.mjs --check` と `check-generators.mjs --run`）を、同じ main を手元で測った結果と
  同じ時刻で出した。CI だけで出る時計ずらしの副作用は無かった（除外は台帳の1件のまま）
- **初回の定期実行（2026-11-11）**: 公称 04:23 JST に対し、起動は 09:06 JST（4時間43分遅れ）。同じ朝に
  #2292 で期限2件（/obsidian/ ハブの保留・App Store 表示の確認日）を消し、そのあとの回が Issue #2297 を
  閉じた（09:41 JST）。**Issue の作成・更新・クローズの3経路とも、実ランナーで確かめた**
- **時計ずらしの副作用で落ちる検査**は `data/date-lookahead.json` の `known_artifacts` に理由つきで
  名指しする（子プロセスを環境変数を絞って起動する自己テストは、親だけ時計が進む）。
  **期限のある検査をここへ入れると、その期限は誰にも見えなくなる**
- **見ないもの**: `if:` つきの段（運転台帳の当日行など、データが毎日入る前提の検査）。
  固定したデータで日付だけ進めると必ず落ちるので、先読みの対象にしていない

## /autopilot/ の自律スコアは日付で動く（2026-09-19）

> **【2026-10-27 提案、同日オーナー承認（選択肢「Claudeにマージを任せる」）】**
> main に `scripts/lib/routine-ci-scope.mjs` の `AUTOPILOT_PAGE_PATHS` があれば、この変更は入っている。
> そのとき全PRは `check-autopilot-page.mjs --as-stamped` で照合する。自律スコアはページの
> `data-decision-date` の日付で計算するので、**暦が進むだけでは落ちない。**
> 今日の値かどうか（`--check`）を公開条件にするのは、運用に触るPR（日次の Act PR）と、
> `/autopilot/` のページ・検査器・スコア・公開器に触るPRだけ。main と日次は routine-health で
> `--check` を回し、古ければ赤くなる。
> 以下は導入前の記録。**「全PRが同じ6件で落ちる」は、この変更が無い main でだけ起きる。**
> 変更が入った main では、まず routine-health の「Autopilot page freshness health」を見る。

**公開ページを1日更新しないと、main も全PRも同じ6件で落ちる。**
PR側の変更が無関係でも落ちるので、原因がPRに出ない。

`/autopilot/` §5 のスコアは `scripts/autonomy-score.mjs` が `todayJst()` 基準で計算する。
**同じデータのまま日付だけ変えると値が動く**（実測）:

    09-16 47.65   09-17 48.23   09-18 48.48   09-19 48.09   09-20 47.60

`scripts/check-autopilot-page.mjs` は `autonomyScore(loadScoreContext())`＝**今日**の値と
ページの数字を突き合わせる。**ページの `data-decision-date` は見ていない。**
だから JST の日付が変わった瞬間にページは「古い」判定になる。

2026-09-18T15:00Z（JST 09-19 00:00）以降、main（`3bd3c5b`）と open PR 5本が全滅した。
PR #1459 のCI失敗もこれで、**中身は無関係**（main と #1459 のマージツリーで検査の出力が
バイト単位で一致することを確認した）。

### 直すはずの自動機構が、PRを1本開いたままにしていたせいで止まっていた

`scripts/decision-monitor.mjs` の `--apply` は冒頭でこれを通る:

    const pending = pendingPublication();
    if (pending.length) { …'waiting_for_publication'… ; return; }

head が `Codex/decision-observe-*` の open PR が**1本でもある**と、`publishReport()` に
到達しない。PR #1430 が 2026-09-16 から開きっぱなしで、15分毎の run が **4.7秒で return**
し続けていた（run 35406523045）。**その #1430 自身は当日の別検査（`台帳が 2 日書かれていない`）
で落ちてマージできず**、自分で自分を塞いでいた。

**2026-10-30 から、待つのは Monitor 自身の公開 PR だけ**（このリポジトリのブランチから main へ、
`simplememofast` が開いたもの）。フォークや別のアカウントが同じ名前で開いた PR は、番号を
stderr に出して先へ進む。再監査で、外の人が PR を1本開くだけで `--apply` が毎回止まると分かったため。

**open PR が全部同じ6件で落ちていたら、まず main を疑う。**
`node scripts/check-autopilot-page.mjs --check` を main で走らせれば1分で分かる。

### 直し方

**手で数字を置き換えない。**`node scripts/decision-monitor.mjs --publish-report` が正。
成分の本文（出荷◯件・故障◯件・週◯回）も同じ生成器が一緒に書き換えるので、
**点数だけ直すと本文が取り残される。**ページを変えたら
`python3 scripts/build_site_translations.py --write` と `python3 scripts/generate_sitemap.py` を
**この順に**回し、同じコミットに入れる。

**/autopilot/ は 2026-10-08（#2031）から8言語の生成翻訳を持つ。**日本語のページだけを
書き換えた PR は SEO Validation の「All public topics have complete current translations」で
落ちる。2026-10-09〜13 は日次アクチュエータがこれで毎日落ち（#2039 #2041 #2042 #2048 #2050）、
運転台帳と運転表が main に入らないまま main の日次検証が赤だった（Act は #2052 で直した）。
訳はサイトマップの日付の元になるので、訳 → サイトマップの順を崩さない。
Decision Monitor の公開経路も #2054 で訳を持った。**ただし 10/05 の #2004 を8日間待って止まっていた
あいだ、Monitor の run は毎回3秒で緑に終わっていた。**いまは draft 以外の待ちPRが6時間を
超えると run が赤になる（`stalledPublication`）。閉じるのは人かセッションで、Monitor は閉じない。

止まっていたあいだは、夜間の公開も、本番の自動巻き戻しの判断も止まっていた（`pendingPublication` で
return するので、契約の観測ループに入らない）。これはロードマップの B-04（公開キューが1本で、
/autopilot/ の書き手が複数）で、#1430・#1548 に続く3回目の閉塞。**公開 PR が検査で落ちたら、
閉じる前に落ちた段を確かめ、日付の検査なら先に main を直す**（直さずに閉じると、作り直した PR も
同じ段で落ちる）。書き手が複数なので、日次アクチュエータの同期が先に入ると、同じ日の公開 PR が
運転表の同じ行（自律スコアの合計）でぶつかって dirty になることがある。この形は rebase しても
同じ行がぶつかるので、閉じて Monitor に main から作り直させる（2026-10-13、#2056 が先に入って
#2060 を閉じ、Monitor が #2061 を作り直した）。公開の直前に main が進んでいると、Monitor は
`main advanced` で赤く終わり、次の run がやり直す（同じ日に1回あった）。これは故障ではない。

**`Codex/decision-observe-*` を merge で更新しない。**main を merge すると、マージコミットが
first-parent 比較で `/en/`・`/en/blog/`・`/blog/fastest-memo-app-benchmark` など
**無関係ページの `lastmod` まで動かす**（実測: `sitemap-en.xml` が3行）。
`pendingPublication()` の `reportSitemapChange` スコープを外れるので、その形でマージすると
Monitor は15分毎に `unverified scope` で**落ちる** —— 詰まりが「止まる」から「失敗する」に
変わるだけで良くならない。**rebase で載せ替える。**

**生成器のテンプレートに無い文言を、ページへ手で足さない。**2026-09-19、PR #1461 が ep の本文に
分母を足した（「エスカレーション**26件のうち**必要性を判定済みなのは23件」）。
`renderReport()` の `notes.ep` にその分母は無いので、**Monitor が復帰した最初の run で消える。**
残したいなら `scripts/decision-monitor.mjs` 側に入れること（`c.ep.precision.n` に 26 が入っている）。

### 2026-09-24 — 反証条件が満たされた。赤窓は残っていない

**上の節が置いた「窓（15:00Z〜日次同期）は毎晩赤」という読みは外れ。**
5晩ぶんの SEO Validation を数えたら、窓の中で緑に終わった run が並んでいる:

    09-20 15:10Z success   09-21 15:15Z success   09-22 15:07Z success
    （いずれも Codex/decision-observe-* ＝ Monitor 自身のPR）

**Monitor は JST 0時の7〜15分後に走って `publishReport()` を通している。**
PR #1430 を閉じた時点で窓は9時間から十数分に縮んでいて、**構造は残っていなかった。**
9時間という形が成り立っていたのは、Monitor が詰まっていた 09-16〜09-19 の4日間だけ。

**「構造は残っている」と書いたのは、詰まりが解ける前の状態を一般化したから。**
1晩の観測から毎晩の形を推定し、反証条件だけ書いて放置した。
**反証条件を書くのは確かめるまでの仮置きであって、確かめたことにはならない。**

### 境界で落ちるのは、スコアより先に sitemap の lastmod

窓の中の失敗を1件ずつ開いたら、**中身が違った。**09-22 15:22Z（run 35746908253）は
自律スコアではない:

    WRONG LASTMOD sitemap-ja.xml: https://simplememofast.com/: 2026-09-22 -> 2026-09-23
    （/contact・/legal・/en/ 系も同じ。計7件）

**最初はここに「コミット日時の JST 日付から引くので、0時をまたいでコミットを足すと
手元で生成済みの sitemap だけが古くなる。直し方は push 直前にもう一度回すだけ」と
書いた。測ったら誤り。**`scripts/sitemap_lastmod.py` には基準が2つある:

    basis=git_content_change  … そのファイルを変えた first-parent コミットの JST 日付
    basis=unpublished_content … **実行時の today（JST）**（157 / 184 / 199 行）

現在の内容が「最後にそのファイルを触った first-parent コミットの after blob」と
一致しないと後者に落ちる。**後者はコミットに焼かれていない、実行した瞬間の日付。**
だから「押す直前に回す」では直らない —— #1532 のコミットメッセージが切り分けている:

    ブランチ単体で --check   → 2026-09-22 で一致（ページ編集コミットが 09-22 JST）
    refs/pull/1532/merge 上  → 2026-09-23（**CI が実際に見るのはこちら**）

squash 後に main へ載るコミットもその日付になるので **09-23 側が正しい。**
直し方は**マージ参照の上で `generate_sitemap.py` を回し、その出力を採用する。**

**この差は 2026-09-24 には再現できていない**（#1554 の head と
`refs/pull/1554/merge` の両方で `--check` が通る）。境界をまたいでいない日には出ない。
**再現できた条件は #1532 の1件だけで、こちらの手では確かめ直せていない。**

**時刻だけで「窓の赤」とまとめない。**同じ時間帯の 09-23 15:14Z（run 35880089345）は、
日付と無関係なベンダー規約の未確認8社で落ちている。この時間帯は他の鮮度ゲート
（言及ウォッチの10日上限など）も一緒に鳴るので、**落ちた時刻ではなく落ちたステップで
切り分けること。**
