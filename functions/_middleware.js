// Site-wide URL normalizer for canonical-redirect cleanup.
//
// Cloudflare Pages serves three URL shapes that resolve to the same content:
//
//   /blog/<slug>            ← canonical (no extension)
//   /blog/<slug>.html       ← Pages serves the .html file directly
//   /blog/<slug>?lang=ja    ← query string ignored by Pages, same content
//
// Each blog post's HTML carries <link rel="canonical"> pointing at the clean
// extension-less URL, so Google correctly skips indexing the variants — but
// it still crawls them and reports them as "Crawled — currently not indexed"
// in Search Console (54 entries as of the 2026-05-08 snapshot). The clutter
// is harmless to rankings but wastes crawl budget and obscures real index
// issues.
//
// This middleware fixes that by returning a 301 from the variants to the
// canonical URL. Google can retain the source in GSC's "Page with redirect"
// report; a 301 does not guarantee that the target is indexed or that the
// report clears on a particular schedule. Bonus: human users
// who land on an old `?lang=en` bookmark get redirected to the canonical
// page, which is a better UX than serving identical content from two URLs.
//
// Normalizations, in order (all folded into a single 301 so no request ever
// costs more than one hop):
//
//   0. Host: `www.simplememofast.com` → apex. `_redirects` has the same rule,
//      but `_redirects` runs AFTER Pages Functions — so before this was
//      mirrored here, a www URL that also needed a path or query fix cost two
//      hops (`https://www…/x.html` → 301 middleware, host kept → `https://www…/x`
//      → 301 `_redirects` → apex) and the intermediate www URL became one more
//      GSC "Page with redirect" row. The `_redirects` rule stays as the
//      fallback if a Functions deploy ever fails. HTTP handling can happen
//      outside Pages (HTTPS settings / the www Worker); verify the deployed
//      response separately instead of inferring its hop count here.
//
//      2026-10-31 (owner decision): the bare Pages production alias
//      `simplememo-596.pages.dev` joins the same rule. It served the
//      production HTML with 200 (canonical pointing at the apex, robots
//      index,follow, no X-Robots-Tag), and a web search for the brand
//      returned two URLs on the alias host. Nothing is added to `_redirects`
//      for it: Cloudflare's Pages redirects documentation lists domain-level
//      redirects as unsupported there. (By the same table the www line in
//      `_redirects` may not be a working fallback either — not verified.)
//      See HOST_ALIASES for which hosts are matched and why the match is
//      exact.
//
//   0b. Collapse runs of duplicate slashes (`/en/vs/notion//` → `/en/vs/notion/`).
//      Pages resolves the extra slashes and serves 200, so these are true
//      duplicate URLs — the 2026-08-05 GSC snapshot had five of them parked
//      in "Alternate page with proper canonical tag" (all `/en/vs/*//`).
//      The canonical tag was doing its job, but a canonical is a hint;
//      a 301 removes the duplicate outright. Runs first so every later rule
//      sees a clean path.
//
//   1. Strip any `?lang=*` query parameter. The site does not use this
//      parameter — locale is determined by path (`/en/*` for EN, root for
//      JA). This 301 is the SOLE handler for `?lang=`: robots.txt
//      deliberately does NOT Disallow it, because a robots block would
//      stop Googlebot from ever fetching the URL and therefore from ever
//      seeing this redirect (it would just sit in GSC as "blocked by
//      robots.txt" instead of being dropped from the index).
//
//   2. Strip `.html` site-wide (was: `/blog/*.html` only). Every page on
//      this site is canonically extension-less, and Pages itself already
//      308-redirects `X.html` → `X`. Handling it here instead upgrades that
//      308 to a 301 and, more importantly, folds it into the SAME hop as
//      the `?lang=` strip and the retired-path lookup — `/blog/x.html?lang=ja`
//      is one 301, not three. `index.html` maps to the directory form
//      (`/vs/notion/index.html` → `/vs/notion/`), never to `/vs/notion/index`,
//      which would 404. `/404.html` is exempt: it is Pages' error document,
//      not a page with a canonical URL.
//
//      Verified safe: no `X.html` on this site has a sibling directory `X/`,
//      so stripping the extension can never make a path ambiguous
//      (`scripts/check-internal-redirects.js` re-checks this on every run).
//
//   3. Strip referral/attribution params (`ref`, `from`, `source`, `q`) that
//      identify a traffic source rather than a document. Analytics params
//      (`utm_*`, `gclid`, `fbclid`) are left intact — see the note at the
//      call site.
//
//   4. Map retired paths to their live targets, and answer 410 Gone for
//      slugs that never existed here.
//
// /admin/* is retired by its terminal middleware (HTTP 410).
// We must pass those requests through unmodified — root middleware runs
// FIRST; pass these paths to the terminal retirement response.
//
// 5. 2026-11-16（EU 監査 E34・D11）、2026-11-17 に静的既定オフへ: HTML の応答は、
//    最後に applyAnalyticsPolicy()（functions/lib/ga-geo.js）を通る。静的な HTML は
//    GA4 を持たない（実行されない目印だけ）。EEA・英国・スイスでも国不明でもない訪問に
//    だけ、目印を GA4 のローダーに置き換え、CSP に GA のホストを足す。
//    国で中身が変わるので、HTML の応答には Cloudflare-CDN-Cache-Control: no-store
//    も付く。理由と、障害・キャッシュについて確かめたことは ga-geo.js の冒頭。

import { applyAnalyticsPolicy } from "./lib/ga-geo.js";

// BEGIN data-publication (scripts/check-publication.mjs --write)
// **サイトが配信しない data/*.json。**一覧は data/publication-policy.json が正。
// 手で編集しない —— `node scripts/check-publication.mjs --write` が書く。
//
// **これは非公開化ではない。**リポジトリ自体が公開なので、同じ内容は GitHub 上で
// 読める（publication-policy.json の repository_is_public）。ここで止めているのは
// サイト経由の配信・索引・キャッシュだけ。
const UNSERVED_DATA = new Set([
  "audit-charter.json",
  "audit-findings.json",
  "autopilot-actions-report.json",
  "autopilot-actions.json",
  "benchmark.json",
  "check-blindspots.json",
  "check-selftests.json",
  "content-graph.json",
  "corporate-obligations.json",
  "cpp-map.json",
  "credential-expiry.json",
  "crossrepo-probes.json",
  "date-lookahead.json",
  "editorial-internal-links.json",
  "emergency-stop.json",
  "escalation-rules.json",
  "execution-priorities.json",
  "expert-escalation.json",
  "feature-backlog.json",
  "feature-outcomes.json",
  "financial-policy.json",
  "generators.json",
  "guard-shapes.json",
  "ingest-recovery.json",
  "injection-surface.json",
  "inline-scripts.json",
  "kpi-definitions.json",
  "link-gate-deferrals.json",
  "model-eval-set.json",
  "model-routing.json",
  "monitoring-coverage.json",
  "obsidian-feature-observation-20260911.json",
  "one-release-local-quality.schema.json",
  "pr-claims.json",
  "pr-release-ledger.json",
  "press-release-next.json",
  "prior-art.json",
  "publication-policy.json",
  "release-gate-pin.json",
  "release-gate.json",
  "relevance-undecided.json",
  "revenue-series.json",
  "review-gate-pin.json",
  "review-intake.json",
  "review-replies.json",
  "rollout-gate-pin.json",
  "rollout-promotion.json",
  "routine-runs.json",
  "signal-ledger.json",
  "site-constants.json",
  "spend-approvals.json",
  "sql-query-definitions.json",
  "stop-drill-auto-merge-observation-20260909.json",
  "stop-drills.json",
  "vendor-operating-review.json",
  "vendor-register.json",
  "waiting-progress.json",
]);
// END data-publication

function isBlockedDataPath(pathname) {
  if (!pathname.startsWith("/data/")) return false;
  return UNSERVED_DATA.has(pathname.slice("/data/".length));
}

// Internal working files must not be publicly served — see INTERNAL_PREFIXES
// for what and why.
//
// 【2026-08-26】**data/*.json の遮断はここでしか効かない。**
//
// 2026-08-25 に _redirects へ `/data/x.json /404.html 404` を並べたが、
// **一度も効いていなかった。**Cloudflare Pages は実在する静的ファイルを
// 優先し、そのパスの _redirects を無視する。対照実験（2026-08-26・本番）:
//
//   /privacy-policy               → 301  （ファイルが無い → _redirects が効く）
//   /data/credential-expiry.json  → 200  （ファイルが在る → 無視される）
//   /growth/experiments/...json   → 404  （この middleware は効く）
//
// Functions は静的アセットより先に走るので、ここに置けば実在しても止まる。
// check-publication.mjs は「_redirects にブロックが在ること」を検査していたが、
// **在ることと効くことは別だった。**設定を grep する検査は、効果を確かめない。
function isUnservedPath(p) {
  return (
    INTERNAL_PREFIXES.some((x) => p === x || p.startsWith(x + "/")) ||
    p === "/CLAUDE.md" ||
    // A symlink to CLAUDE.md: Codex reads only this name (2026-12-22).
    p === "/AGENTS.md" ||
    // 2026-11-12: the repository README (operations notes) was live 200 at
    // /README.md. It is read on GitHub; the site has no page for it.
    p === "/README.md" ||
    isBlockedDataPath(p)
  );
}

// 【2026-11-10 監査】The path the static asset server actually looks up, when
// it differs from the raw one. The checks in onRequest read
// `new URL(request.url).pathname`, which keeps percent-escapes, but the Pages
// asset server decodes the path once before it finds the file. So
// `/docs%2Fx.md`, `/%64ocs/x.md`, `/CLAUDE%2Emd` or `/%61dmin/` walked past
// every block here and the asset server served the file (reproduced locally on
// wrangler's pages-shared asset server). Decode once, like it does; on a
// malformed escape it keeps the raw path, so there is nothing to compare.
// `.` / `..` segments that only appear after decoding (`/a/%2E%2E%2Fdocs/x`)
// are resolved as well. Returns null when decoding changes nothing.
function decodedLookupPath(rawPath) {
  let decoded;
  try { decoded = decodeURIComponent(rawPath); } catch { return null; }
  if (decoded === rawPath) return null;
  const out = [];
  for (const seg of decoded.replace(/\\/g, "/").split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") out.pop();
    else out.push(seg);
  }
  const joined = "/" + out.join("/");
  return decoded.endsWith("/") && joined !== "/" ? joined + "/" : joined;
}

// Hosts that answer with the production site under another name (step 0).
// Each is folded into the canonical host inside the same single 301.
//
// Exact names only — never a suffix match. Hashed previews and branch aliases
// (`<hash>.simplememo-596.pages.dev`, `<branch>.simplememo-596.pages.dev`)
// share the bare alias as a suffix and sit behind Cloudflare Access; the
// hashed ones are what the preview-cache CI measures
// (scripts/perf/cache_access_*.cjs, PREVIEW_SUFFIX). Redirecting them would
// send that CI, and anyone reviewing a preview, to production instead.
// `URL` lowercases the hostname, so letter case cannot dodge the match, and
// step 0 compares it without a trailing dot (see there). A look-alike such as
// `simplememo-596.pages.dev.evil.test` is a different host and is left alone.
const CANONICAL_HOST = "simplememofast.com";
const HOST_ALIASES = new Set([
  "www.simplememofast.com",
  // Cloudflare Pages production alias (owner decision 2026-10-31; see step 0
  // in the header comment).
  "simplememo-596.pages.dev",
]);

// /docs/, /scripts/, /tools/, /growth/ and /CLAUDE.md hold internal working
// files that live in the repo but must not be publicly served (Cloudflare
// Pages deploys every tracked file). 2026-07-07 audit: /CLAUDE.md, /scripts/*
// and /tools/.env.example were live 200 — ops-intel leak, no public pages
// under any of these paths.
//
// /growth/ matters more than the others: it holds committed Search Console
// snapshots and App Store Connect exports. Without this block, click,
// impression and revenue figures would be readable at a guessable URL,
// indexable by search engines and cacheable by intermediaries.
//
// 2026-08-26: this block does NOT make those files private. The repository
// itself is public (api.github.com/repos/simplememofast/simplememo returns
// private: false), so every path 404'd here is still readable on GitHub.
// What the block buys is that the site does not serve, link or expose them
// to crawlers — not confidentiality. See data/publication-policy.json
// (`repository_is_public`); do not read these 404s as "not public".
// 2026-09-03: `/fixtures` を追加。**検査のための見本で、サイトの一部ではない。**
// `fixtures/engine-divergence.html` はエンジン差を出すためにわざと壊してあり
// （Blink では収まり WebKit でははみ出す）、`allPages()` の走査からも外してある。
// **Pages はリポジトリをそのまま配信するので、置いただけで公開される** ——
// 追加した当日、`https://simplememofast.com/fixtures/engine-divergence.html` が 200 を返していた。
// `noindex,nofollow` は索引だけを止める。配信を止めるのはここ。
// Translation catalogs are build inputs; browsers use generated HTML and
// localized JS. They remain readable in the public repository.
// 2026-11-10 監査: `/.github` と `/.agents` を追加。Pages のアップロードは
// ドット始まりのディレクトリも除かない（`.well-known` が配信されるのはその
// ためで、AASA は _headers が Content-Type を付けて配っている）。ワークフローと
// エージェント向けの手順書はサイトの一部ではないので、他の作業ファイルと同じく
// サイトからは配信しない。`.well-known` はここに入れない。
const INTERNAL_PREFIXES = ["/docs", "/scripts", "/tools", "/growth", "/fixtures", "/data/i18n", "/.github", "/.agents"];

// Referral/attribution params that carry no content meaning (step 1b).
// Each one mints a distinct crawlable URL for the same page — GSC has
// collected `/?ref=launches.uicomet.com`, `/?from=AppAgg.com&…` and
// `/blog/?q={search_term_string}` (a literal from a since-removed
// SearchAction schema) that way. A 301 folds the backlink into the
// canonical URL instead of leaving a near-duplicate parked in the index.
//
// `utm_*`, `gclid` and `fbclid` are deliberately NOT stripped: GA4 and
// the ad platforms read them off the landing URL, so a redirect would
// silently break campaign attribution. Those URLs are handled by the
// self-referencing canonical instead, which is also why robots.txt no
// longer Disallows them — a robots block would stop Googlebot from
// fetching the page and therefore from ever seeing the canonical
// (same reasoning as `?lang=` in step 1).
const STRIPPED_PARAMS = ["ref", "from", "source", "q"];

// Native Pages directory aliases that must share the query/host redirect.
// /en?lang=en otherwise becomes /en (301) then /en/ (308). Match only
// this known directory; do not guess directory shapes for arbitrary paths.
const DIRECTORY_ALIASES = { "/en": "/en/" };

// Retired paths → their final targets (step 3). Mirrors _redirects, which
// stays in place as the fallback if a Function deploy ever fails — keep the
// two in sync.
const RETIRED = {
  "/blog/captio-alternatives-comparison": "/captio-alternative/",
  "/blog/line-keep-migration": "/blog/line-keep-alternative",
  "/blog/memo-app-free-guide": "/blog/free-memo-apps-ranking",
  "/blog/memo-shuukan-tips": "/blog/memo-habit",
  "/devlog/captio-alternative": "/captio-alternative/",
  "/en/blog/revenue-report-2025": "/en/blog/",
  "/en/blog/why-captio-died": "/en/captio-alternative/",
  "/zh/glossary/outbox-arch": "/zh/glossary/outbox-architecture/",
  "/zh/glossary/outbox-arch/": "/zh/glossary/outbox-architecture/",
  "/privacy-policy": "/privacy",
  "/privacy-policy/": "/privacy",
  "/vs/whatsapp": "/vs/",
  "/vs/whatsapp/": "/vs/",
  "/vs/telegram": "/vs/",
  "/vs/telegram/": "/vs/",
  "/vs/trello": "/vs/",
  "/vs/trello/": "/vs/",
  "/vs/mem": "/vs/",
  "/vs/mem/": "/vs/",
  "/vs/slack-self-dm": "/vs/",
  "/vs/slack-self-dm/": "/vs/",
  // A backlink (featureupvote.com, DR72) carries a stray closing paren.
  // `_redirects` has caught the bare form since it was added, but only
  // AFTER this middleware passed it through — so `/)?lang=ja` cost two
  // hops (301 here to `/)`, then 301 from `_redirects` to `/`) and GSC
  // counts every intermediate URL separately. Mirroring it here folds
  // both variants into the single hop the rest of this map already gets.
  "/)": "/",
  "/%29": "/",
};

// Known nonexistent slugs reported by GSC. Keep the existing 410 policy for
// URLs we will not publish; do not redirect them to unrelated live articles.
// Google treats 404 and 410 alike for indexing, so this does not promise a
// faster removal or a cleared GSC report. The two additions from the August
// report are absent from the available Git history, current content and
// sitemaps; their discovery source is unverified. See
// docs/seo/gsc-404-audit-2026-09-05.md (step 4).
const GONE = new Set([
  "/blog/ios-share-extension-five-boundaries",
  "/blog/field-notes-from-a-year-of-pairing-with-an-ai-working-alone",
  "/blog/offline-first-outbox-teardown",
  "/blog/email-inbox-as-task-manager",
  "/blog/energy-budget-field-notes",
  "/blog/ios-cold-start-1-4s-to-287ms",
  "/blog/i-was-wrong-about-todo-debt",
  "/blog/no-third-party-deps-ios-18-months",
]);

export const onRequest = async (context) => {
  const url = new URL(context.request.url);
  const path = url.pathname;

  // Preserve the terminal retirement response for /admin/*. On the www host this
  // passes through too — `_redirects` still moves it to the apex afterwards,
  // with the retirement response still taking precedence.
  //
  // The bare Pages alias passes through as well, and nothing moves it to the
  // apex afterwards. That is deliberate: Cloudflare Access answered /admin/
  // there before Functions ran (302 to the Access login, observed 2026-10-31),
  // so an anonymous crawler does not get this far, and an authenticated
  // request gets the same terminal 410 (noindex, nofollow) as on the apex.
  // Redirecting it would only add a second Access login for that session,
  // and no indexable duplicate exists under /admin/ to fold away.
  if (path === "/admin" || path.startsWith("/admin/")) {
    return context.next();
  }

  // A percent-encoded spelling of a path blocked below (or of /admin/, whose
  // retirement handler only matches the raw path) gets the same 404. See
  // decodedLookupPath. Paths without escapes are untouched.
  const decodedPath = decodedLookupPath(path);
  if (
    decodedPath !== null &&
    (decodedPath === "/admin" || decodedPath.startsWith("/admin/") || isUnservedPath(decodedPath))
  ) {
    return new Response("Not Found", {
      status: 404,
      headers: { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" },
    });
  }

  let needsRedirect = false;

  // 0. Host: www and the bare Pages alias → apex, folded into the same 301 as
  //    every fix below. Exact-match (HOST_ALIASES) so preview deployments
  //    (`<hash>.` / `<branch>.simplememo-596.pages.dev`) are untouched.
  //    Internal paths and GONE slugs below still answer 404 / 410 on the
  //    alias host itself instead of redirecting first.
  //
  //    Two spellings of the same alias reach Functions with the extra part
  //    kept in request.url (both observed on the bare Pages alias,
  //    2026-10-31): the fully qualified `simplememo-596.pages.dev.` and a
  //    non-default port such as `:8443`. So the match ignores one trailing
  //    dot, and the port is cleared — the hostname setter alone keeps it,
  //    which would land on `https://simplememofast.com:8443/…` instead of the
  //    canonical URL. The apex's own trailing-dot / port forms are not
  //    aliases here and are left as they were.
  if (HOST_ALIASES.has(url.hostname.replace(/\.$/, ""))) {
    url.hostname = CANONICAL_HOST;
    url.port = "";
    needsRedirect = true;
  }

  // 0b. Collapse runs of duplicate slashes before anything else inspects the
  //    path. Pages treats `//docs//x` as `/docs/x`, so the internal-path
  //    block below has to reason about the collapsed form or it can be
  //    walked around with an extra slash.
  let pathname = path.includes("//") ? path.replace(/\/{2,}/g, "/") : path;

  // Internal working files must not be publicly served — see isUnservedPath
  // and INTERNAL_PREFIXES (module scope) for what and why.
  if (isUnservedPath(pathname)) {
    return new Response("Not Found", {
      status: 404,
      headers: { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" },
    });
  }

  // 1. Drop ?lang= (case-sensitive — URLSearchParams is, and we never use
  //    other casings either way).
  if (url.searchParams.has("lang")) {
    url.searchParams.delete("lang");
    needsRedirect = true;
  }

  // 1b. Drop referral/attribution params that carry no content meaning —
  //     see STRIPPED_PARAMS (module scope) for why these four and why
  //     `utm_*`/`gclid`/`fbclid` stay.
  for (const param of STRIPPED_PARAMS) {
    if (url.searchParams.has(param)) {
      url.searchParams.delete(param);
      needsRedirect = true;
    }
  }

  // 2. Strip .html site-wide (canonical form is extensionless everywhere).
  //    `/404.html` is Pages' error document and has no canonical URL of its
  //    own, so it is left alone. `index.html` collapses to the directory
  //    form — `/vs/notion/index.html` → `/vs/notion/`, not `/vs/notion/index`.
  if (pathname !== "/404.html" && pathname.endsWith(".html")) {
    pathname = pathname.endsWith("/index.html")
      ? pathname.slice(0, -"index.html".length)
      : pathname.slice(0, -".html".length);
  }

  // 3. Retired paths → their final targets, applied to the ALREADY
  //    normalized pathname so every variant of a retired URL costs exactly
  //    one hop. Before this, `/blog/memo-shuukan-tips.html?lang=ja` went
  //    .html-strip → 301 → _redirects → 301 (two hops, and GSC reports every
  //    intermediate). The RETIRED map (module scope) mirrors _redirects,
  //    which stays in place as the fallback if a Function deploy ever fails
  //    — keep the two in sync.
  if (RETIRED[pathname]) {
    pathname = RETIRED[pathname];
  }

  if (DIRECTORY_ALIASES[pathname]) {
    pathname = DIRECTORY_ALIASES[pathname];
  }

  // 4. Slugs that never existed on this site answer 410 Gone — see the
  //    GONE set (module scope) for the list and rationale. Match a trailing
  //    slash too, including the directory form produced by /index.html.
  if (GONE.has(pathname.replace(/\/$/, ""))) {
    return new Response("Gone", {
      status: 410,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Robots-Tag": "noindex",
      },
    });
  }

  if (pathname !== path) {
    url.pathname = pathname;
    needsRedirect = true;
  }

  if (needsRedirect) {
    return Response.redirect(url.toString(), 301);
  }

  // Public data, downloadable examples and raw evidence remain available to
  // readers. Search results should show their explanatory HTML pages. Limit
  // this policy to raw text/data formats: image, audio, video and PDF assets
  // keep their existing indexing policy. Mirror these paths in _headers.
  // Set noindex on the final response too: unchanged assets can retain cached
  // responses with old headers, and _headers does not cover Function responses.
  // Test the decoded spelling as well (see decodedLookupPath): the asset server
  // serves `/data%2Fx.json` or `/%64ata/x.json` as /data/x.json, but matches
  // _headers against the raw spelling, so only this header reaches them.
  const isRawTextFile = (p) =>
    (p.startsWith("/data/") && /\.(?:json|csv)$/.test(p)) ||
    (p.startsWith("/assets/downloads/") && /\.(?:md|json|csv|swift|canvas|txt)$/.test(p)) ||
    (p.startsWith("/assets/evidence/") && /\.(?:md|json)$/.test(p)) ||
    p === "/memo-inbox/LICENSE";
  if (isRawTextFile(pathname) || (decodedPath !== null && isRawTextFile(decodedPath))) {
    const asset = await context.next();
    // A conditional request can return 304 with no body. It still needs the
    // new directive so an older cached 200 does not hide the indexing policy.
    if (!asset.ok && asset.status !== 304) return asset;
    const response = new Response(asset.body, asset);
    response.headers.set("X-Robots-Tag", "noindex");
    return response;
  }

  // 5. Region-scoped Google and Ahrefs analytics — see ga-geo.js.
  //    Non-HTML responses come back unchanged.
  return applyAnalyticsPolicy(context);
};
