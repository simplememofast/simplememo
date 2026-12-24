# 週次AI検索露出調査 — Codexへの移管

> **2026-12-23 停止（オーナー判断）。** 週1回の取得と、毎朝の鮮度の検査をやめた。
> `--scheduled` と引数なしの実行は、モデルを呼ばずに `stopped_by_owner` を返して終わる。故障ではない。
> 理由・失うもの・1回だけ測る方法・戻し方は、末尾の「2026-12-23: 停止」にある。以下は停止までの記録。

2026-09-13、オーナーの「Codex側で巻き取るようにして」に基づく移管。
Claudeの組織利用許可の変更・再認証は不要。旧失敗runやClaude実費は保存する。

## 予約と実行

- 初回移管記録ではCodex heartbeat `simplememo-ai`、毎週水曜06:47 JST、初回9/16と記載していた。
  9/13の再調査では現在のscheduler DB・legacy ID・コードパスを含む目的検索・実行履歴・設定に
  この所有者が存在しない。過去の記載を現存・自然実行成功の証拠として扱わない。
- 現在の所有者は既存 `obsidian` 日次主系。毎日06:00 JSTの運転で
  `python3 scripts/codex-ai-visibility-probe.py --scheduled` を読む。
  水曜06:47 JSTより前は取得せず、通常は木曜06:00の主系で未取得分を補完する。
  新しい予約は作らない。同週の検証済み結果は再利用し、失敗・不明を含む定期取得の着手も
  週1回に予約してから実行する。自動で有料の5問を繰り返さず、元ログを診断する。
  新所有者による将来の自然起動と配送は、その実記録が届くまで未観測。
- HTTPS用のプロキシが環境変数に設定されている場合、定期取得は既存のログイン・停止・予算の
  検査後、予約の直前に `curl` で `https://chatgpt.com/` へ認証情報や質問を付けずに HEAD を送る。
  プロキシが CONNECT を 403 で拒否した場合は、モデルを呼ばずに失敗し、週の予約を消費しない。
  通信許可が反映されれば、既存の日次実行で補完できる。サイト自身の応答コードは判定に使わない。
  `curl` がない場合や確認がタイムアウトした場合は従来の予約と取得へ進む。
  予約済みの週は確認を繰り返さず、失敗・中断済みの予約を自動で解除しない。
- 最新mainの専用worktreeで `python3 scripts/codex-ai-visibility-probe.py` を実行する。
  作業中checkoutを切り替えない。過去の会話から5問に回答せず、スクリプトが
  固定質問ごとに別のCodex CLIセッションを起動する。
- 先に同週の観測PRとmainを確認する。進行中のPRがあれば再取得せず完了させる。
  スクリプトにも全worktree共通のローカルロックと、JSTのISO週単位の成功済み判定がある。
  取得後・PR作成前に中断した場合も、共通ローカル領域の検証済み結果を新worktreeへ再利用する。
  コマンドの成功だけで配送済みとせず、PR・CI・mainのデータまで照合する。

## 観測の契約

系列は `codex-astra-web-v1`。要求モデルは設定済みの `gpt-6-astra`、推論はmedium。
CLIイベントには実際のモデル名がないため、要求モデルとCLIの版を記録する。
Q1〜Q5の質問は旧系列と同じで、指名質問Q5を非指名言及率の分母から除外する。
モデルと実行基盤が変わるので、Claude系列や旧手動3社系列との連続比較はしない。

空の一時ディレクトリ、`--ephemeral`、ユーザー設定を読み込まない実行、
`project_doc_max_bytes=0`でリポジトリ・過去回答・AGENTSの文脈を除く。
シェル、apps、plugins、記憶、追加エージェントを無効にしてlive web searchを使う。
検索IDの開始/完了対応、searchアクション、回答、正常終了、別々の実タスクIDが
そろったものだけ有効とする。単なるURL、ページを開く操作、検索失敗は数えない。

停止キーは全体と `owner-session`。既存の全体月次枠・analysis月次枠・未レビュー超過のゲートを
各問の前に確認する。1問180秒でプロセス群を終了、5問まで、内部再試行なし。
既存ChatGPTログインを毎回確認し、保存済みAPIキー認証やAPIキー環境変数があれば停止する。APIキー追加、
利用枠リセット、上限解除はしない。Codex CLIのtoken usageは保存できるが、
ドル実費は観測不能なのでnull。旧Claudeの0.25ドル上限をCodexで強制できるとは
主張せず、Claude実費台帳へ推計や0ドルを追記しない。

## 保存・検査・監視

最新値は既存の `data/ai-visibility-probe.json`、各回の結果は
`data/ai-visibility-history/`へ保存する。旧Claudeの最終結果も同ディレクトリに
退避済み。原JSONLとstderrは `~/.config/simplememo/ai-visibility/runs/` のローカル
領域に残し、公開するのは中立な質問・回答・検索クエリ・ID・ハッシュ・使用量だけ。
回答はモデルの観測結果であり、製品の機能や推奨の正しさを保証するものではない。

```sh
python3 scripts/ai-visibility-probe.test.py
python3 scripts/codex-ai-visibility-probe.test.py
python3 scripts/codex-ai-visibility-probe.py --check-report
python3 scripts/codex-ai-visibility-probe.py --health
```

SEO Validationは観測形式とテストを確認する。過去のPRを時間経過で失敗させない。
GitHubの既存 `AI Visibility Probe` は毎日06:47 JSTにmainの結果を読む監視へ変更。
Claude実行、秘密鍵、モデル課金、観測PRの発行は行わない。有効5問が欠ける場合、
または観測から8日を超える場合に失敗し、既存Cron HealthのIssue経路で検知する。
MacやCodexが動かず観測されなかった週も、古いデータを成功とは判定し続けない。

### 期限の警告・失敗が出たとき

日次の `--health` は有効期限まで残り48時間以内になると、Actions の警告に期限を表示する。
観測からちょうど8日までは有効で、8日を超えると失敗する。未来の日時や不完全な結果も失敗する。
監視の再実行では観測は更新されない。

1. 最新の main、同週の未完了PR、既存の取得担当の予約・実行記録を順に確認する。
   取得担当の稼働状況は監視ジョブの起動だけでは分からない。停止中の担当を勝手に再開しない。
2. 同週の検証済み結果があれば、公開を再開する。取得途中の失敗・通信エラーの場合は、
   非公開の実行記録で原因と実行済みの問数を確認する。予約を削除したり別の環境で取り直したりしない。
   ChatGPT のログイン状態と、実行環境からモデルへの接続可否は別に確認する。
   プロキシが接続を拒否した場合、認証情報の入れ替えやAPIキーの追加で回避しない。
3. 新しい観測の公開時は上記4コマンドを実行し、最新値と今回の履歴ファイルが同一かを
   `cmp` で確認する。日時だけを更新しない。マージ後は main と配信結果を照合し、
   既存の AI Visibility Probe を main で実行して成功を確認する。

初回の移管確認は2026-09-13 00:10〜00:12 JST、run
`63f96a63-0dad-4ebf-827e-3a838a9ea417`。5問すべて別セッションで検索完了を確認。
Q1〜Q4は本文言及・自社引用とも0/4、Q5は両方あり。サンプルは各問1回に限る。
これは手動での移管確認であり、週次予約からの無人成功とは区別する。

Issue #1193のClaude利用許可待ちは、今回の移管により不要になる。
main反映後の新監視が成功するまでAI担当で追跡し、成功確認後に移管完了として
閉じる。旧Claudeの定期runが復旧したとは記録しない。汎用のcron復旧条件は変更しない。

## 反映時に回収した既存の運転記録

9月13日への日付変更で、CIの既存運転台帳が9月11日から未更新として停止した。
9月12日のCodex主系06:00・補完09:20・12:20は実際には起動済みで、完了タスクと
保存済みローカル台帳から3行を共有台帳へ回収した。いずれも修理担当タスクの
実行状態が不明なため着手前に止まった `skipped_gate`。成功・出荷・実費には加算しない。
公開状態の観測日は9月12日とし、集計と公開ページを既存生成器で同期した。
この作業で過去の着手拒否を解除したとは記録しない。

Codex実行の仕様: [OpenAI公式の非対話実行](https://learn.chatgpt.com/docs/non-interactive-mode)。

## 2026-12-23: 停止（オーナー判断）

### 理由

- **続かなかった。** 取得は Codex の日次の運転に任せていて、それが動かない週は抜ける。AI の利用枠が切れた週もそうなる。
  毎朝の検査は、9/13〜12/23 の定期実行102回のうち71回が失敗だった（9/28〜30、10/9〜12/12、12/21〜23）。
  10月の最初の抜けは Codex の利用上限の期間と重なる。その後の抜けの原因は確かめられていない（Codex を使えていた週にも抜けた）。
- **失敗の知らせが続き、本当の故障と見分けにくかった。** 監視の Issue（`ops/cron-failure`）に、毎朝同じ失敗が並んだ。
- **測るたびに同じ結果だった。** Codex の系列の4回（9/13・9/20・9/30・12/12、日本時間）とも、
  製品名を出さない4問での言及は 0/4、自社サイトの引用も 0/4。

### 失うもの

- AI 検索の回答に、製品名を出さなくてもシンプルメモが挙がるか・引用されるかの移り変わり。0 から増えても自動では気づかない。
- Growth の見直し（`scripts/company-os.mjs`）に入る AI 検索の数字。8日を超えた観測は、これまでと同じく
  `ai_visibility` の「使えない」（`existing_probe_health_validation_failed`）になる。停止の結果で、直す物ではない。
  古い数字を判断に使わない決まりは変えていない。

### 残すもの

- これまでの観測（`data/ai-visibility-probe.json` と `data/ai-visibility-history/`）と、PR ごとの形式の検査。日付では落ちない。
- 6つの検索語の週1回の記録（`growth/data/mentions/`）。別の観測で、止めていない。

### 1回だけ測る（オーナーが頼んだときだけ）

- AI で: 最新の main の専用 worktree で `python3 scripts/codex-ai-visibility-probe.py --owner-requested`。
  できた2つのファイルを通常の PR で出す。5問そろわずに失敗で終わったら、ファイルが残っていても出さない。
  マージしたら `AI Visibility Probe` を GitHub の「Run workflow」で動かし、成功を確かめる。
- AI の枠が無いとき: 画面で聞いて記録する（[AI_PROBE_PROTOCOL.md](../growth/input/AI_PROBE_PROTOCOL.md)）。系列が違うので、上の数字とは比べない。

### 戻し方

先に、抜けた原因を確かめるか、Codex の日次の運転に頼らずに誰が測るかを決める。決めずに戻すと、また抜ける。
次を1つの PR で行う。1 と 2 は、片方だけだとテストが落ちる。

1. `scripts/codex-ai-visibility-probe.py` の `COLLECTION_STOPPED_ON` を `None` にする
2. `.github/workflows/ai-visibility-probe.yml` の `on:` に `schedule`（`47 21 * * *`）を戻し、先頭の停止の注記を外す
3. 新しい観測を入れる。入れないと、次の朝から失敗する
4. 停止の記述を外す: この文書、`docs/autonomy/OPERATING_RUNBOOK.md`、`docs/autonomy/AUTOMATION_CONSOLIDATION.md`、
   `growth/input/AI_PROBE_PROTOCOL.md`、`docs/seo/AI-VISIBILITY-MEASUREMENT.md`、`docs/ops/no-ai-runbook.md`、`docs/README.md`、
   `data/automation-coverage.json`（この作業の注記と `known_limits` の1行）
5. 分類と公開の数字を戻す。2026-12-24 に、`data/automation-coverage.json` のこの作業を `ai_executes_gated` から
   対象外（`intentional_no`）へ移した。戻すのは、分類・`since`・`scope_exclusion`、`data/autonomy-timeline.json` と図、
   `/autopilot/` とその訳、トップページ、`data/pr-claims.json`。
   数字は昔の値を書き戻さず、`node scripts/automation-rate.mjs` の出力に合わせる。`scope_revisions` には、戻した記録を1件足す（前の記録は消さない）
6. Growth の `ai_citations` の計測を使うなら、`growth/lib/company-measurement.mjs` を先に直す。検査の時刻をミリ秒に
   切り捨てるので、本物の観測が「未来の観測」として落ちる（2026-12-23 に確かめた。止めている間は影響が無い）
