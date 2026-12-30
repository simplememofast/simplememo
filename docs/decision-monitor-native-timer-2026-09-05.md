# Decision Monitorの独立した定時起動

> **2026-10-20 退役。** このMacのlaunchdタイマーは、セキュリティ監査（F7）を受けたオーナー判断で退役した。
> Decision MonitorはGitHub（`.github/workflows/decision-monitor.yml`）からだけ動く。
> `scripts/decision-monitor-local.py` は、旧フラグを副作用なしで拒否する墓標になった。
> 以下は2026-09-05〜10-20の記録で、導入・更新の手順は実行しない。
> 理由・残るもの・失うもの・撤去と戻し方は、末尾の「2026-10-20: 退役」節にある。

2026-09-05。GitHub側は15分間隔の定義でも、実際のscheduled runは
05:43:50 UTC（33947963249）→09:28:45（33958089720）→13:00:15
（33967627428）と、3時間44分55秒・3時間31分30秒空いていた。
workflowはactiveで、マージ後のworkflow_runは動いている。
[GitHubの公式説明](https://docs.github.com/en/actions/how-tos/troubleshoot-workflows#scheduled-workflows-running-at-unexpected-times)
はscheduleの遅延・欠落がありうるとしているが、この事例の原因は未特定。

[既存の欠落監視](decision-monitor-schedule-health-2026-09-04.md)は日次のGitHub
schedule自身に依存する。そのため、既存のMac実行環境にモデルを使わないlaunchdの
15分タイマーを追加する。同じ `decision-monitor.mjs --apply` を検証済みmainから実行し、
成果の決済・次の判断への反映・宣言した静的変更に限る復旧を既存の制約内で行う。
GitHubの定時・マージ後起動も維持する。新しいトークン、Cloudflareの資格情報、
モデル支出は追加しない。GitHubには既存のgh認証をそのプロセスだけで使う。

## 実行と待機

- workflowのID・パス・active状態を実APIで確認する。明示的な無効化は尊重する。
- queued/in_progress/waiting/pending/requestedを個別に読む。古いrunでも実行中の
  handleがあれば待ち、キャンセルや再起動をしない。APIエラー・部分一覧・未知状態は停止する。
- schedule/workflow_runの成功runに含まれる実際のmonitor stepの完了時刻を読む。
  15分以内なら待つ。runのupdated_atや手動dry-runを代用しない。
- 自身の直近の成功証跡も15分間有効。処理が失敗・観測不能・公開待ちだった場合は
  成功証跡を書かず、次回を抑止しない。ローカルの同時実行はflockで待つ。
- 専用cacheのGitからmainをfetchし、毎回新しい一時worktreeを使う。
  global/Act緊急停止と、インストールしたlauncherがmainの実体と一致することを確認する。
  mainから自己検査3本を通してから、同じmonitorを実行する。
- 公開待ちのdecision-observe PRは、番号・head・main・同一リポジトリ・変更ファイル
  全件・remote refを再確認して待つ。draftも待ち、意図的な保留を解除しない。
- 2つの時計が同じmainを処理しても、観測PRのブランチ名は開始SHAから一意に決める。
  既存ブランチを拒否し、force pushを使わない。mainが進んだ場合も次回へ渡す。
  既存のSEO Validation成功と検証済みSHAによる自動マージを必ず経由する。

## 無人実行の証跡

`DECISION_MONITOR_NATIVE_TIMER=1`だけでは無人実行とはしない。NodeからOSに問い合わせ、
親PIDが `com.simplememo.decision-monitor` の実行中PIDであること、ProgramArgumentsが
`/usr/bin/python3 ~/.local/libexec/simplememo-decision-monitor.py --once`と一致すること、
`launchctl blame`が `interval` であることを確認する。

隔離サービスの実測では初回起動は `speculative`、自然な定時起動は `interval`、
手動kickstartは `non-ipc demand` だった。隔離サービスは試験後に削除した。
`man launchctl`はblameを診断用の不安定なインターフェースとしているため、
未知の形式は無人扱いせず非0終了する。将来のmacOS変更には再検証が必要。

証跡は起動理由・PID・launcherのSHA256・実行main SHA・観測時刻とchecksumを持つ。
checksumは記録の整合性検査であり、外部の署名や改ざん不能性を主張しない。
起動元はその場のOS照合で確認し、後の読取時にchecksumと必須フィールドを照合する。
手動関与を含む既存の障害は、後続が自然起動でも無人障害に変えない。
配点・成果要件・判定期限は維持し、試験や手動probeを復旧・価値の実績に加点しない。

## 導入・停止・更新

**（退役済み。この節の導入・更新は実行しない。`--install` は exit 2 で拒否される。
撤去は末尾の「2026-10-20: 退役」節を使う。）**

検証済みPRがmainへ着地してから、そのmainの作業ディレクトリで実行する。
`--install`はファイルを配置するだけでサービスを起動しない。

```sh
# （退役済み。実行しない）
python3 scripts/decision-monitor-local.py --install
launchctl bootstrap "gui/$(id -u)" "$HOME/Library/LaunchAgents/com.simplememo.decision-monitor.plist"
```

plistはStartInterval=900、RunAtLoad=false。launcherは0700、plist・ログ・成功証跡は0600、
cacheディレクトリは0700。初回から自然なintervalを待つ。手動kickstartで実績を作らない。
ログと成功証跡は `~/Library/Caches/com.simplememo.decision-monitor/` に置く。
トークン・生API応答・コマンドstderrはログに保存しない。成功した観測結果と
公開待ち/実行中/停止/観測不能を分けて記録する。

サービスを停止する場合:

```sh
launchctl bootout "gui/$(id -u)/com.simplememo.decision-monitor"
```

更新は既存サービスをbootoutしてから、検証済みmainの `--install` とbootstrapを行う。
停止が明示されていた場合は、更新のために自動で再開しない。
診断用の `--probe` は手動の読み取りであり、公開も成功証跡の保存も行わない。
Macが停止・ログアウト中ならこの経路も停止する。独立しているのは起動時計であり、
GitHub APIや既存gh認証の障害まで回避できるとは主張しない。

## 検証と残る実測

7本のPython自己検査で実際のrunner入口、API不完全応答、古いlive handle、実stepの時刻、
手動probe、緊急停止、失敗時の成功証跡抑制を検査した。Node側では実CLIの公開待ち、
OS由来の判定、過去の人手介入保持、実Gitの2つのcheckoutからの競合を検査する。
6本のPython変異と5本のNode変異は全て検査を非0終了させた。

導入前のこれらは検体による証拠。導入後の自然なinterval実行は別途実ログで確認する。
成果契約の最初の判定は9月6日のJST全日が閉じた9月7日以降であり、前倒ししない。
自然発生した静的回帰の検知→PR→本番復旧も、実際に発生して確認できるまで未実証とする。


## 2026-09-06: 2回目以降の実行がGit設定で停止する問題

05:39 UTCの実サービス確認で、launchdはruns=22・last exit code=1、
runner.logの直近2行は `Command failed: git exit 5` だった。
ログに失敗時刻が含まれないため、障害の開始時刻は確定できない。
直前に確認済みの全処理成功は02:13 UTCの9回目で、
その後にはGitHubの処理を確認して待機した回もある。

専用cloneのcredential helperには、空値による継承解除と既存ghプログラムの
2エントリがあった。linked worktreeはこの設定を共有するため、
次回の単一値 `git config ... ''` が多値の上書きを拒否してexit 5となる。
実Gitの隔離検体でも1回目は成功し、2回目の同じ設定でexit 5を再現した。

設定の初期化を `--replace-all` に変更し、続けて既存のgh helperを追加する。
使う認証・権限・15分間隔・待機判定・緊急停止・成功証跡の条件は同じ。
8本目のPython自己検査ではローカルの実Git remoteから3回続けてclone/fetch/
worktree/config/cleanupの処理を行い、helperが毎回同じ2エントリであることを確認する。
NodeとGitHubの受付判定だけを検体に置き換え、手動probeは成功証跡を残さない。
全8検査が成功し、`--replace-all`を外した変異は2回目の実Git exit 5で失敗した。

これは自然に発生した監視サービス障害の診断と手動修正であり、
検体成功を本番の自動復旧・成果決済の実績に加えない。
検証済みmainから導入した後、自然なintervalでの全処理成功を別途確認する。

## 2026-09-20: 配信確認が既定の30件から落ちる問題

PR #1470 の実際のmerge SHAには42件のcheck runがあり、Cloudflare Pagesの
成功記録は既定の先頭30件に含まれていなかった。宣言・実装順・SEO検証・
本番の宣言JSONは確認できたが、monitorは配信未確認のまま評価を進められなかった。

配信・SEO確認はcheck名で絞り込み、100件ずつ最大5ページを読む。
総件数・各ページ件数・重複ID・名前・対象SHAを確認し、不完全な一覧や
途中の件数変化、上限超過は停止する。配信は引き続き最大IDの記録を使うため、
新しい失敗を古い成功で置き換えない。既存の所有者と起動間隔を維持する。

この修正の読み取り検証では元の配信時刻が2026-09-19 02:35:22 UTCと確認できた。
元の1日評価窓は9月20日のJST全日で、9月21日0時より前はpendingのまま。
宣言・台帳・評価期間・算式は変更せず、元のmonitorによる期間満了後の実測決済を待つ。

## 2026-10-20: 退役（セキュリティ監査 F7・オーナー判断）

セキュリティ監査の指摘（F7）を受け、オーナーがこのMacの定時起動を止めると決めた。
Decision Monitorの無人実行はGitHub Actions上の1系統に集約し、
使う資格情報はそのworkflowのsecret（`GH_PAT`。無い場合は読み取りだけの `GITHUB_TOKEN`）だけになる。

### 残るもの（GitHub側）

- 定時起動 `7,37 * * * *`（30分間隔。2026-12 までは `7,22,37,52 * * * *` の15分間隔）と、`Auto-merge Claude PRs` 成功後の `workflow_run`。
  どちらも同じ自己検査3本と `decision-monitor.mjs --apply` を実行する。
  台帳・公開ブランチ名・公開待ち・停滞判定・緊急停止の扱いは変わらない。
- 手動の実行は `gh workflow run decision-monitor.yml -f dry_run=false`（以前の手動kickstartの代わり）。
  起動元は `workflow_dispatch` と記録され、無人起動の実績には数えない。
- 報告ページの2つ目の書き手として、Autopilot Actの `decision-monitor.mjs --publish-report`
  （`.github/workflows/autopilot-act.yml`）が残る。公開の共有クレームは変えない。
- 定時起動の欠落は従来どおり `cron-health.yml` が検知する（`scripts/lib/cron-silence.mjs`、180分）。

### 失うもの

2つ目の時計。GitHubのscheduleが遅れる日は、決済・復旧・公開がその分遅れる。
遅れの実測は、このページ冒頭の09-05が3時間44分55秒と3時間31分30秒、
[ロードマップ](zero-preneur-autonomy-roadmap-2026-09-24.md)のB-03が1時間41分〜2時間27分（5回）。
オーナーはこの遅れを受け入れた。
なお監査時（2026-10-20）のMac側の実行記録では、10-07以降の夜間公開（JST 0時）は
Mac側が時間切れで完了しておらず、すでにGitHub側だけが行っていた。

### Macからの撤去（オーナーが実行。リポジトリのコードは使わない）

実行中の回が無い（`launchctl print "gui/$(id -u)/com.simplememo.decision-monitor"` に
`pid =` の行が無い）ことを確かめてから実行する。パスは下の完全一致だけを使い、
同じMacの他の `com.simplememo.*` ジョブとそのファイルには触れない。

```sh
L=com.simplememo.decision-monitor
launchctl bootout "gui/$(id -u)/$L"
launchctl disable "gui/$(id -u)/$L"
rm -f "$HOME/Library/LaunchAgents/$L.plist" "$HOME/.local/libexec/simplememo-decision-monitor.py"
rm -rf "$HOME/Library/Caches/$L"
```

確認: `launchctl print "gui/$(id -u)/$L"` がサービス無しで失敗し、
`launchctl print-disabled "gui/$(id -u)"` でこのラベルが無効と表示されること。

### 墓標と戻し方

`scripts/decision-monitor-local.py` は `--once` / `--probe` / `--install` を、
ファイル・git・gh・node・サービス管理のどれにも触れずに拒否する。
`{"state":"retired",...}` を1行出してexit 2で終わる。
CIは従来どおり `--selftest` だけを実行する。

戻す場合は、まずこの変更をrevertするPRをmainへ入れ、その検証済みmainから導入し直す。
旧launcherはmain上の同名ファイルと自分のハッシュの一致を要求し、墓標は `--install` を拒否するため。
戻すと、退役の理由（F7）もそのまま戻る。

`scripts/lib/decision-origin.mjs` などにあるlaunchd起動元の判定は、意図して休眠のまま残す
（この時計が無い限り到達しない）。削除は後日の任意の整理とする。
