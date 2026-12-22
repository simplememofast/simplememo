# 内部リンクの決め方

ページどうしのつながりは、4つの道具で決める。どれも、検索から来た人を、次に読むページへ案内するために置く。

| どこ | 決め方 | データ | 確かめる所 |
|---|---|---|---|
| ページの下の「関連コンテンツ」 | 話題（cluster）ごとに自動で作る | `data/topic-clusters.json` | `scripts/related_links.py --check` |
| 記事の本文の中 | 人が場所と言葉を選ぶ | `data/editorial-internal-links.json` | 訳のビルド（`scripts/editorial_internal_links.py`） |
| `/obsidian/` の親と子 | 親のページから必ず子へ届く | `data/content-graph.json` | `scripts/check-content-graph.mjs` |
| 記事の一覧（ハブ） | 新しい記事は `blog/index.html` に足す | — | `scripts/seo-check.js` の [ORPHAN] と [HUB] |

## 「関連コンテンツ」の欄

2026-12-22 まで、この欄は記事の内容にかかわらず同じ4〜5ページ（`/captio-alternative/`、`/vs/`、`/guides/`、
`/faq`、`/blog/`）を指していた。検索でよく読まれるページほど、内側からのリンクが少なかった。
いまは、話題ごとに次の順で6つまで選ぶ。

1. その話題でいちばん読まれているページ（`pages` の先頭3つ。言語ごとに違うときは `lead`）
2. 話題の中で、自分の次に並ぶページ（どのページにも、必ずどこかから届くようにするため）
3. 次に読む話題のページ（`next`）

本文ですでにリンクしているページ、検索に出さないページ、測定の途中のページ（`hold`）は入らない。

### 新しいページを足すとき

1. `data/topic-clusters.json` の、いちばん近い話題の `pages` に足す。並びは、伸ばしたい順
2. `labels` に、日本語と英語のリンクの名前を足す（検索する人が使う言葉で、行き先が分かる短い名前）
3. `python3 scripts/site_build.py --write` を回す。欄は、この手順が10言語ぶん作る

ほかの言語のリンクの名前は、そのページのタイトルのうち「｜」や「 | 」より前から作る。不自然なときは、
ページのタイトル（`data/i18n/editorial-titles.json`）を直す。

### 見直すとき

- `python3 scripts/related_links.py --report` で、どのページが何本受け取っているか、名前がタイトルから離れていないかを見る
- 並びは、Search Console の表示回数と順位から決める。表示が多いのに順位が低いページを、先頭へ上げる
- 測定の途中のページは `hold` に入れる。判定が終わったら消す

## 本文の中のリンク

- 読んでいる人が、その言葉で次に知りたくなる所に置く。1ページに5つまで
- リンクの言葉は、行き先が分かる名前にする（「こちら」「詳細」にしない）
- 同じ行き先への2本目は置かない。ページの下の欄は、本文にあるリンク先を自動で避ける
- 訳のある記事に足すときは、文を変えずに `data/editorial-internal-links.json` で既にある言葉を包む。訳の追加が要らない

## 孤立したページを見つけたら

`node scripts/seo-check.js` が [ORPHAN]（どこからもリンクが無い）と [HUB]（一覧から漏れている）を出す。

1. `data/topic-clusters.json` の話題に入れる
2. `blog/index.html` の一覧に足す
3. 近い記事の本文から1本リンクする
