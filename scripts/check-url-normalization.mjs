#!/usr/bin/env node
/**
 * Behavioural tests for functions/_middleware.js — the edge URL normalizer.
 *
 * Every case here is a URL shape Google Search Console actually reported for
 * simplememofast.com. The GSC "Page with redirect" / "Alternate page with
 * proper canonical tag" buckets are fed by two things: variants that resolve
 * with 200 (true duplicates) and variants that take more than one hop (GSC
 * counts every intermediate URL separately). So the assertions are not just
 * "does it redirect" but:
 *
 *   1. the right status (301 / 410 / 404 / pass-through),
 *   2. the right destination, and
 *   3. ONE HOP — feeding any 301 destination back through the middleware must
 *      produce no further redirect.
 *
 * Usage: node scripts/check-url-normalization.mjs
 * Exit 0 = all pass, 1 = failures.
 */

import { readFileSync, existsSync, readdirSync, statSync, lstatSync, readlinkSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadEdgeMiddleware, edgeResult } from "./lib/edge-middleware.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ORIGIN = "https://simplememofast.com";
// The bare Cloudflare Pages production alias (functions/_middleware.js
// HOST_ALIASES). Previews live on `<hash>.` / `<branch>.` subdomains of it.
const PAGES_ALIAS = "https://simplememo-596.pages.dev";

// ロードのしかた（ファイルの URL で import する理由）は lib/edge-middleware.mjs 参照。
const onRequest = await loadEdgeMiddleware(ROOT);

async function run(urlPath) {
  // Accept either a path (checked against the canonical origin) or an
  // absolute URL (for host-normalization cases, e.g. the www host).
  const absolute = urlPath.startsWith("https://") ? urlPath : ORIGIN + urlPath;
  return edgeResult(onRequest, absolute, ORIGIN);
}

const failures = [];
let checked = 0;

function fail(msg) {
  failures.push(msg);
}

/** Assert a single 301 to `to`, and that `to` is itself terminal. */
async function redirects(from, to, { checkStaticDestination = true } = {}) {
  checked++;
  const r = await run(from);
  if (r.kind !== "redirect") {
    return fail(`${from} → expected 301 to ${to}, got ${JSON.stringify(r)}`);
  }
  if (r.status !== 301) {
    return fail(`${from} → expected status 301, got ${r.status}`);
  }
  if (r.to !== to) {
    return fail(`${from} → expected ${to}, got ${r.to}`);
  }
  const second = await run(r.to);
  if (second.kind === "redirect") {
    fail(
      `${from} → ${r.to} is NOT one hop: destination redirects again to ${second.to}`,
    );
  } else if (second.kind !== "pass") {
    fail(`${from} → ${r.to} is NOT a live destination: ${JSON.stringify(second)}`);
  } else if (checkStaticDestination) {
    // Middleware pass-through is not a 200: Pages may still redirect a
    // directory without a trailing slash, or return 404 for a missing file.
    const pathname = new URL(r.to, ORIGIN).pathname;
    const file = path.join(ROOT, decodeURIComponent(pathname));
    const target = pathname.endsWith("/") ? path.join(file, "index.html") : file + ".html";
    if (!existsSync(target) || !statSync(target).isFile()) {
      fail(`${from} → ${r.to} has no directly served HTML destination`);
    }
  }
}

/**
 * A 404 / 410 the middleware makes itself. No cache may keep it and no search
 * engine may list it, or a path blocked today outlives the day it is opened
 * again (UNLISTED in functions/_middleware.js).
 */
function isUnlisted(urlPath, headers) {
  const wanted = { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" };
  for (const [name, value] of Object.entries(wanted)) {
    if (headers.get(name) !== value) {
      fail(`${urlPath} → expected ${name}: ${value}, got ${JSON.stringify(headers.get(name))}`);
    }
  }
}

async function gone(urlPath) {
  checked++;
  const r = await run(urlPath);
  if (r.kind !== "status" || r.status !== 410) {
    return fail(`${urlPath} → expected 410 Gone, got ${JSON.stringify(r)}`);
  }
  isUnlisted(urlPath, r.headers);
  const type = r.headers.get("Content-Type");
  if (type !== "text/plain; charset=utf-8") {
    fail(`${urlPath} → expected a plain text 410, got Content-Type ${JSON.stringify(type)}`);
  }
}

async function notFound(urlPath) {
  checked++;
  const r = await run(urlPath);
  if (r.kind !== "status" || r.status !== 404) {
    return fail(`${urlPath} → expected 404, got ${JSON.stringify(r)}`);
  }
  isUnlisted(urlPath, r.headers);
}

async function servesDirectly(urlPath) {
  checked++;
  const r = await run(urlPath);
  if (r.kind !== "pass") {
    fail(`${urlPath} → expected pass-through (200), got ${JSON.stringify(r)}`);
  }
}

/**
 * Assert a pass-through whose final response carries X-Robots-Tag: noindex.
 * The asset here has no headers of its own, as the asset server answers when
 * no _headers rule matched the spelling, so only the middleware can supply the
 * header. With `noindex: false`, assert that it does not.
 *
 * Both 200 and 304: a 304 without the header would leave the copy that a
 * crawler cached before the rule existed indexable for as long as it is reused.
 */
async function servesWithNoindex(urlPath, { noindex = true } = {}) {
  checked++;
  const absolute = urlPath.startsWith("https://") ? urlPath : ORIGIN + urlPath;
  for (const status of [200, 304]) {
    const res = await onRequest({
      request: new Request(absolute),
      next: async () => new Response(status === 304 ? null : "asset body", { status }),
    });
    const robots = res.headers.get("X-Robots-Tag");
    const hasNoindex = /\bnoindex\b/i.test(robots ?? "");
    if (res.status !== status || hasNoindex !== noindex) {
      fail(
        `${urlPath} → expected ${status} ${noindex ? "with" : "without"} X-Robots-Tag: noindex, ` +
          `got ${res.status} with X-Robots-Tag ${JSON.stringify(robots)}`,
      );
    }
  }
}

// ── 自己テスト（**この検査が落ちることを確かめる**） ─────────────────
//
// 本体は本番の middleware をそのまま走らせているので、「middleware が正しいか」は
// 見ている。だが **判定そのものが効いているか**は別で、helper が黙って何も
// 見ていなければ全部緑になる —— check-pr-facts で実際に踏んだ形（行ごとの走査
// だったので、折り返された文には規則が一度も当たらなかった）。
//
// そこで**わざと逆の期待を当てて、失敗が増えることを確かめる。**
// 期待どおりのときに増えないことも同時に見る（片方だけでは足りない。
// 常に落ちる検査も、常に通る検査と同じく何も見ていない）。
if (process.argv.includes("--selftest")) {
  const policy = JSON.parse(
    readFileSync(path.join(ROOT, "data/publication-policy.json"), "utf8"),
  );
  const entries = Object.entries(policy.files);
  const servedName = entries.find(([, v]) => v.served_by_site)?.[0];
  const blockedName = entries.find(([, v]) => !v.served_by_site)?.[0];
  if (!servedName || !blockedName) {
    console.error(
      "自己テストの前提が崩れている: 配信・遮断の両方が publication-policy に要る",
    );
    process.exit(1);
  }
  const served = `/data/${servedName}`;
  const blocked = `/data/${blockedName}`;

  let bad = 0;
  let ran = 0;
  const expect = async (name, fn, shouldFail) => {
    ran += 1;
    failures.length = 0;
    await fn();
    const failed = failures.length > 0;
    if (failed !== shouldFail) {
      bad += 1;
      const why = shouldFail
        ? "落ちるべきなのに落ちなかった（**この判定は何も見ていない**）"
        : `落ちてはいけないのに落ちた: ${failures[0]}`;
      console.log(`  FAIL ${name}\n       ${why}`);
    } else {
      console.log(`  ok   ${name}`);
    }
    failures.length = 0;
  };

  await expect(`配信するものは通る（${served}）`, () => servesDirectly(served), false);
  await expect(`**配信するものを404扱いすると落ちる**（${served}）`, () => notFound(served), true);
  await expect(`遮断するものは404（${blocked}）`, () => notFound(blocked), false);
  await expect(`**遮断するものを配信扱いすると落ちる**（${blocked}）`, () => servesDirectly(blocked), true);
  await expect("正しい行き先の 301 は通る（/faq.html → /faq）", () => redirects("/faq.html", "/faq"), false);
  await expect("**行き先が違う 301 は落ちる**（301 が出たことだけで通さない）", () => redirects("/faq.html", "/そんなページは無い"), true);
  await expect("**410 でないものを gone 扱いすると落ちる**", () => gone(served), true);
  await expect("**存在しない転送先は落ちる**", () => redirects("/__normalization-test-missing.html", "/__normalization-test-missing"), true);
  await expect("**Pages で再転送されるディレクトリは落ちる**", () => redirects("/en?lang=ja", "/en"), true);
  await expect(`符号化した配信データは noindex 付きで通る（/%64ata/${servedName}）`, () => servesWithNoindex(`/%64ata/${servedName}`), false);
  await expect("**noindex の無い応答を noindex 扱いすると落ちる**（/faq）", () => servesWithNoindex("/faq"), true);
  const unlisted = { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" };
  await expect("保存も索引もさせない 404 は通る", () => isUnlisted("/x", new Headers(unlisted)), false);
  await expect("**保存してよい 404 は落ちる**", () => isUnlisted("/x", new Headers({ ...unlisted, "Cache-Control": "max-age=60" })), true);
  await expect("**索引させない印の無い 404 は落ちる**", () => isUnlisted("/x", new Headers({ "Cache-Control": "no-store" })), true);

  console.log(`\n  自己テスト ${ran} 件中 ${bad} 件失敗`);
  process.exit(bad === 0 ? 0 : 1);
}

// ── 0. Host: www → apex, folded into the same single 301 ─────────────────
// GSC 2026-08-17 "Page with redirect" carries http://www.simplememofast.com/.
// The http→https upgrade is the edge's own 301 (Always Use HTTPS, before
// anything in this repo); what this middleware owns is that NOTHING after it
// adds a second hop — a www URL that also needs a path or query fix must not
// mint an intermediate `https://www…/fixed-path` URL for GSC to count.
await redirects("https://www.simplememofast.com/", "/");
await redirects("https://www.simplememofast.com/blog/meeting-memo-template.html", "/blog/meeting-memo-template");
// Host + .html + ?lang= + retirement, all in ONE 301.
await redirects(
  "https://www.simplememofast.com/blog/captio-discontinued.html?lang=ja",
  "/blog/captio-discontinued",
);
await redirects("https://www.simplememofast.com/vs/trello/?lang=en", "/vs/");
// A www URL that needs no other fix still leaves via one hop (here the
// middleware's own 301; _redirects remains the fallback if Functions fail).
await redirects("https://www.simplememofast.com/vs/notion/", "/vs/notion/");
// /admin/* keeps its Cloudflare Access auth chain even on the www host;
// _redirects moves it to the apex after auth.
await servesDirectly("https://www.simplememofast.com/admin/");
// Preview/other hosts are untouched — the match is exact, not a suffix.
await servesDirectly("https://claude-branch.simplememo.pages.dev/vs/notion/");

// ── 0a. Bare Pages production alias → apex, same single 301 ─────────────
// Owner decision 2026-10-31. `simplememo-596.pages.dev` served the production
// HTML with 200 (canonical → apex, robots index,follow) and a web search for
// the brand returned two URLs on the alias host. Only the exact host moves;
// path and query are kept.
await redirects(PAGES_ALIAS + "/", "/");
await redirects(PAGES_ALIAS + "/obsidian/", "/obsidian/");
// Analytics params survive the host move, as they do on the apex.
await redirects(
  PAGES_ALIAS + "/obsidian/?utm_source=search&gclid=abc123",
  "/obsidian/?utm_source=search&gclid=abc123",
);
// Host + another fix still cost ONE hop: .html, ?lang=, a referral param, a
// retired path, duplicate slashes and the /en directory alias.
await redirects(PAGES_ALIAS + "/faq.html?lang=ja&utm_medium=email", "/faq?utm_medium=email");
await redirects(PAGES_ALIAS + "/obsidian/index.html?ref=search", "/obsidian/");
await redirects(PAGES_ALIAS + "/vs/trello/?lang=en", "/vs/");
await redirects(PAGES_ALIAS + "//blog///instant-capture-workflow", "/blog/instant-capture-workflow");
await redirects(PAGES_ALIAS + "/en", "/en/");
// `URL` lowercases the host, so letter case cannot walk around the exact match.
await redirects("https://SIMPLEMEMO-596.Pages.Dev/obsidian/", "/obsidian/");
// The fully qualified spelling (trailing dot) and a non-default port reach
// Functions with that part kept in request.url (both observed on the alias,
// 2026-10-31). Neither may walk around the match, and neither may survive
// into the Location — the canonical URL has no dot and no port.
await redirects(PAGES_ALIAS + "./obsidian/", "/obsidian/");
await redirects(PAGES_ALIAS + ":8443/faq.html?lang=ja", "/faq");
await redirects(PAGES_ALIAS + ".:8443/obsidian/?utm_source=search", "/obsidian/?utm_source=search");
await redirects("https://www.simplememofast.com.:8443/vs/notion/", "/vs/notion/");
// The apex's own trailing-dot / port forms are not aliases: left as they were.
await servesDirectly(ORIGIN + "./obsidian/");
await servesDirectly(ORIGIN + ":8443/obsidian/");
// /admin/* keeps the terminal retirement path on the alias too. Cloudflare
// Access answers there before Functions; an authenticated request reaches the
// same 410 as on the apex, so no redirect is added.
await servesDirectly(PAGES_ALIAS + "/admin");
await servesDirectly(PAGES_ALIAS + "/admin/");
await servesDirectly(PAGES_ALIAS + "/admin/api/upload?lang=en");
// Internal paths stay 404 and GONE slugs stay 410 on the alias itself, with
// no redirect first (the host move must not walk around the block).
await notFound(PAGES_ALIAS + "/docs/seo/FULL-AUDIT-REPORT-2026-07-07.md");
await notFound(PAGES_ALIAS + "//growth//experiments/experiments.json");
await notFound(PAGES_ALIAS + "/CLAUDE.md");
await gone(PAGES_ALIAS + "/blog/energy-budget-field-notes.html?lang=ja");
// Every other host is untouched — hashed previews and branch aliases
// (Access-protected; the preview-cache CI measures the hashed ones), the
// dashboard project name used as a host (`simplememo.pages.dev` is not our
// assigned suffix), look-alikes, and production itself. They keep their own
// host even when a path fix applies.
for (const host of [
  "https://1234abcd.simplememo-596.pages.dev",
  // Dropping the trailing dot must not turn the match into a suffix match.
  "https://1234abcd.simplememo-596.pages.dev.",
  "https://claude-pages-dev-alias.simplememo-596.pages.dev",
  "https://main.simplememo-596.pages.dev",
  "https://simplememo.pages.dev",
  "https://evil-simplememo-596.pages.dev",
  "https://simplememo-596-pages.dev",
  "https://simplememo-596.pages.dev.evil.test",
  ORIGIN,
]) {
  const kept = host === ORIGIN ? "" : host;
  await servesDirectly(host + "/obsidian/");
  await servesDirectly(host + "/obsidian/?utm_source=search");
  await redirects(host + "/faq.html?lang=ja", kept + "/faq");
}

// ── 1. Duplicate slashes ─────────────────────────────────────────────────
// GSC 2026-08-05, "Alternate page with proper canonical tag" (5 of 7 rows).
// Pages resolves these to 200, so the canonical tag was the only thing
// holding them out of the index.
await redirects("/en/vs/note-to-self-mail//", "/en/vs/note-to-self-mail/");
await redirects("/en/vs/notion//", "/en/vs/notion/");
await redirects("/en/vs/obsidian//", "/en/vs/obsidian/");
await redirects("/en/vs/apple-notes//", "/en/vs/apple-notes/");
await redirects("/en/vs/evernote//", "/en/vs/evernote/");
await redirects("/blog///instant-capture-workflow", "/blog/instant-capture-workflow");
await redirects("//", "/");

// ── 2. .html variants, now site-wide ─────────────────────────────────────
// GSC 2026-08-05, "Page with redirect" — 30+ rows are bare `.html` variants.
await redirects("/blog/meeting-memo-template.html", "/blog/meeting-memo-template");
await redirects("/blog/email-yourself-memo.html", "/blog/email-yourself-memo");
await redirects("/blog/second-brain-capture-first.html", "/blog/second-brain-capture-first");
await redirects("/devlog/day1.html", "/devlog/day1");
await redirects("/faq.html", "/faq");
await redirects("/contact.html", "/contact");
await redirects("/legal.html", "/legal");
await redirects("/en/faq.html", "/en/faq");
await redirects("/en/blog/best-memo-apps-2026.html", "/en/blog/best-memo-apps-2026");
// index.html must fold to the directory form, never to `/…/index`.
await redirects("/index.html", "/");
await redirects("/en/index.html", "/en/");
await redirects("/vs/notion/index.html", "/vs/notion/");
await redirects("/glossary/pkm/index.html", "/glossary/pkm/");
// Pages' own error document keeps its extension.
await servesDirectly("/404.html");

// ── 3. ?lang= — never a real parameter on this site ──────────────────────
await redirects("/?lang=en", "/");
await redirects("/?lang=ja", "/");
await redirects("/vs/ticktick/?lang=en", "/vs/ticktick/");
await redirects("/guides/?lang=ja", "/guides/");
await redirects("/blog/fastest-memo-app-benchmark?lang=en", "/blog/fastest-memo-app-benchmark");
// The combination that used to cost three hops.
await redirects("/blog/line-keep-alternative.html?lang=ja", "/blog/line-keep-alternative");
await redirects("/blog/iphone-memo-tips.html?lang=ja", "/blog/iphone-memo-tips");

// ── 4. Referral / attribution params ─────────────────────────────────────
await redirects("/?ref=launches.uicomet.com", "/");
await redirects("/?ref=producthunt", "/");
await redirects("/blog/?q=%7Bsearch_term_string%7D", "/blog/");
// utm_* must survive: GA4 reads them off the landing URL.
await redirects(
  "/?from=AppAgg.com&utm_campaign=AppAgg.com&utm_medium=referral&utm_source=AppAgg.com",
  "/?utm_campaign=AppAgg.com&utm_medium=referral&utm_source=AppAgg.com",
);
await servesDirectly("/?utm_source=newsletter&utm_medium=email");
await servesDirectly("/?gclid=abc123");

// ── 5. Retired paths — one hop from every variant ────────────────────────
await redirects("/blog/captio-alternatives-comparison", "/captio-alternative/");
await redirects("/blog/captio-alternatives-comparison.html", "/captio-alternative/");
await redirects("/blog/captio-alternatives-comparison?lang=ja", "/captio-alternative/");
await redirects("/blog/captio-alternatives-comparison.html?lang=ja", "/captio-alternative/");
await redirects("/blog/memo-shuukan-tips", "/blog/memo-habit");
await redirects("/blog/memo-shuukan-tips.html", "/blog/memo-habit");
await redirects("/en/blog/why-captio-died", "/en/captio-alternative/");
await redirects("/en/blog/why-captio-died.html", "/en/captio-alternative/");
await redirects("/en/blog/revenue-report-2025", "/en/blog/");
await redirects("/en/blog/revenue-report-2025.html", "/en/blog/");
await redirects("/blog/memo-app-free-guide", "/blog/free-memo-apps-ranking");
await redirects("/blog/memo-app-free-guide.html", "/blog/free-memo-apps-ranking");
await redirects("/blog/memo-app-free-guide?lang=ja", "/blog/free-memo-apps-ranking");
await redirects("/devlog/captio-alternative", "/captio-alternative/");
await redirects("/devlog/captio-alternative.html", "/captio-alternative/");
await redirects("/devlog/captio-alternative?lang=en", "/captio-alternative/");
await redirects("/blog/line-keep-migration", "/blog/line-keep-alternative");
await redirects("/blog/line-keep-migration.html", "/blog/line-keep-alternative");
await redirects("/blog/line-keep-migration.html?lang=ja", "/blog/line-keep-alternative");
await redirects("/vs/mem/", "/vs/");
// _redirects already has /vs/mem. Without the same middleware entry,
// stripping a query or .html first minted /vs/mem as an intermediate URL.
await redirects("/vs/mem", "/vs/");
await redirects("/vs/mem?lang=en", "/vs/");
await redirects("/vs/mem.html?lang=en", "/vs/");
await redirects("https://www.simplememofast.com/vs/mem?lang=en&utm_source=newsletter", "/vs/?utm_source=newsletter");
await redirects("/vs/mem/index.html", "/vs/");
await redirects("/vs/mem/?lang=en", "/vs/");
await redirects("/privacy-policy", "/privacy");
await redirects("/privacy-policy/", "/privacy");
await redirects("/vs/whatsapp/", "/vs/");
await redirects("/vs/telegram/", "/vs/");
await redirects("/vs/trello/", "/vs/");
await redirects("/vs/slack-self-dm/", "/vs/");
await redirects("/vs/telegram/?lang=ja", "/vs/");

// The stray-paren backlink, in both the raw and percent-encoded spellings.
// `_redirects` has always caught the bare form, but only as a SECOND hop
// after this middleware passed it through — so the `?lang=` variants cost
// two 301s until the rule was mirrored into RETIRED.
await redirects("/)", "/");
await redirects("/%29", "/");
await redirects("/)?lang=ja", "/");
await redirects("/%29?lang=ja", "/");

// ── 6. 410 Gone — known nonexistent slugs reported by GSC ────────────────
for (const slug of [
  "/blog/ios-share-extension-five-boundaries",
  "/blog/field-notes-from-a-year-of-pairing-with-an-ai-working-alone",
  "/blog/offline-first-outbox-teardown",
  "/blog/email-inbox-as-task-manager",
  "/blog/energy-budget-field-notes",
  "/blog/ios-cold-start-1-4s-to-287ms",
  "/blog/i-was-wrong-about-todo-debt",
  "/blog/no-third-party-deps-ios-18-months",
]) {
  await gone(slug);
  await gone(slug + ".html");
  await gone(slug + "?lang=ja");
  await gone(slug + "/");
  await gone(slug + "/index.html?ref=external");
  await gone(slug.replace("/blog/", "//blog//") + ".html?lang=en");
  await gone("https://www.simplememofast.com" + slug + "?utm_source=external");
}

// ── 7. Internal-only paths stay unreachable, extra slashes and all ───────
await notFound("/docs/seo/FULL-AUDIT-REPORT-2026-07-07.md");
await notFound("//docs//seo/FULL-AUDIT-REPORT-2026-07-07.md");
await notFound("/scripts/seo-check.js");
await notFound("/data/i18n/pages.json");
await notFound("/data/i18n/translations/en.json");
await notFound("/tools/");
await notFound("/CLAUDE.md");
await notFound("/AGENTS.md");
await notFound(PAGES_ALIAS + "/AGENTS.md");
// AGENTS.md must stay a link: a copy goes stale, and the agents that read it
// would then miss the current rules (naming, no new outbound channels, deploys).
checked++;
if (!lstatSync(path.join(ROOT, "AGENTS.md"), { throwIfNoEntry: false })?.isSymbolicLink()
  || readlinkSync(path.join(ROOT, "AGENTS.md")) !== "CLAUDE.md") {
  fail("AGENTS.md は CLAUDE.md へのリンクのままにする（写しにすると、直した決めごとが届かない）");
}
await notFound("/README.md");
// growth/ carries committed GSC snapshots and App Store exports. Pages deploys
// every tracked file, so without the block these are click, impression and
// revenue figures sitting at a guessable URL.
await notFound("/growth/data/gsc/2026-08-09/queries.json");
await notFound("//growth//experiments/experiments.json");
await notFound("/growth/");
// Dot directories are uploaded by Pages too (2026-11-10 監査). Workflows and
// agent instructions are not part of the site; /.well-known stays served.
await notFound("/.github/workflows/auto-merge.yml");
await notFound("//.github//workflows/auto-merge.yml");
await notFound("/.agents/skills/autonomy-audit/SKILL.md");
await notFound("/%2Egithub/workflows/auto-merge.yml");
await notFound(PAGES_ALIAS + "/.github/workflows/auto-merge.yml");
await servesDirectly("/.well-known/apple-app-site-association");

// data/*.json のうち「配信しない」と決めたもの。
//
// [2026-08-26] **2026-08-25 にこれを _redirects へ書いたが、一度も効いていなかった。**
// Cloudflare Pages は実在する静的ファイルを優先し、そのパスの _redirects を無視する。
// 本番での対照実験:
//
//   /privacy-policy               → 301  （ファイルが無い → _redirects が効く）
//   /data/credential-expiry.json  → 200  （ファイルが在る → 無視される）
//   /growth/experiments/...json   → 404  （middleware は効く）
//
// **設定に書いてあることを確かめる検査は、効くことを確かめない。**
// ここは middleware を実際に走らせて status を見るので、効果を確かめている。
// 一覧は data/publication-policy.json から読む（テストが方針とずれない）。
{
  const policy = JSON.parse(
    readFileSync(path.join(ROOT, "data/publication-policy.json"), "utf8"),
  );
  const entries = Object.entries(policy.files);
  const unserved = entries.filter(([, v]) => !v.served_by_site).map(([f]) => f);
  const served = entries.filter(([, v]) => v.served_by_site).map(([f]) => f);
  if (unserved.length === 0) fail("publication-policy に「配信しない」が1件も無い");
  if (served.length === 0) fail("publication-policy に「配信する」が1件も無い");
  for (const f of unserved) await notFound(`/data/${f}`);
  // **配信すると決めたものは通す。**全部404にして「守った」ことにしない。
  for (const f of served) {
    checked++;
    const r = await run(`/data/${f}`);
    if (r.kind !== "pass") {
      fail(`/data/${f} は配信する分類なのに middleware が止めた（${JSON.stringify(r)}）`);
    }
  }
  // Pages の素の別名ホストでも同じ線引き: 配信しないものはその場で404、
  // 配信するものは他のページと同じく apex へ1回の301で移る。
  for (const f of unserved) await notFound(`${PAGES_ALIAS}/data/${f}`);
  for (const f of served) {
    await redirects(`${PAGES_ALIAS}/data/${f}`, `/data/${f}`, { checkStaticDestination: false });
  }
}

// ── 7b. Percent-encoded spellings of the blocked paths (2026-11-10 監査) ──
// The middleware used to decide from the raw pathname only, but the Pages
// asset server decodes the path once before it looks up the file. Run through
// the pre-fix middleware, none of these was stopped: the .html one and the
// pages.dev one got a 301 that kept the encoded spelling, and the rest passed
// straight through. Every target names a file in the repo. These cases pin
// the middleware's decision, not what the asset server answers: the two
// dot-segment ones reach their file only where the lookup resolves `.` / `..`
// after decoding, which wrangler's local asset server does (path.resolve) and
// production was not probed for.
for (const encoded of [
  "/%64ocs/seo/FULL-AUDIT-REPORT-2026-07-07.md",
  "/docs%2Fseo%2FFULL-AUDIT-REPORT-2026-07-07.md",
  "/CLAUDE%2Emd",
  "/README%2Emd",
  "/data%2Fcredential-expiry.json",
  "/data/credential-expiry%2Ejson",
  "/data%2Fi18n%2Fpages.json",
  "/%67rowth/data/gsc/2026-08-09/queries.json",
  "/scripts%2Fseo-check.js",
  "/fixtures%2Fengine-divergence.html",
  "/admin%2Fbrand/",
  "/%61dmin/",
  "/admin%2F",
  // Dot segments that only appear once decoded.
  "/zz/%2E%2E%2Fdocs/seo/FULL-AUDIT-REPORT-2026-07-07.md",
  "/%2E%2Fgrowth/data/gsc/2026-08-09/queries.json",
  PAGES_ALIAS + "/docs%2Fseo%2FFULL-AUDIT-REPORT-2026-07-07.md",
]) {
  await notFound(encoded);
}
// Encoded spellings of public paths are not affected: only the blocked
// destinations change, and a malformed escape is left to the asset server.
await servesDirectly("/bl%6Fg/instant-capture-workflow");
await servesDirectly("/x%ZZ/docs");
await servesDirectly("/assets/downloads/obsidian-publish/%E5%8F%82%E8%80%83.md");

// Served raw text/data files keep their noindex under an encoded spelling too.
// The asset server decodes once to find the file but matches _headers against
// the raw spelling, so `/data%2Fx.json` gets no _headers rule and the
// middleware's header is the only one it can get. HTML pages carry their own
// meta robots and are left alone.
{
  const policy = JSON.parse(
    readFileSync(path.join(ROOT, "data/publication-policy.json"), "utf8"),
  );
  if (policy.files["autopilot-status.json"]?.served_by_site !== true) {
    fail("publication-policy no longer serves autopilot-status.json; pick another served file here");
  }
  for (const p of [
    "/data/autopilot-status.json",
    "/data%2Fautopilot-status.json",
    "/%64ata/autopilot-status.json",
    "/data/autopilot-status%2Ejson",
    "/assets/downloads/obsidian-publish/%E5%8F%82%E8%80%83.md",
    "/assets%2Fdownloads/obsidian-publish/%E5%8F%82%E8%80%83.md",
    "/assets%2Fevidence/uri-scheme-20260930/cases/S-N02.json",
    "/memo-inbox%2FLICENSE",
    "/memo-inbox/LICENS%45",
  ]) {
    await servesWithNoindex(p);
  }
  await servesWithNoindex("/bl%6Fg/instant-capture-workflow", { noindex: false });
  await servesWithNoindex("/assets%2Fdownloads/example.pdf", { noindex: false });
}

// ── 8. /admin/* keeps its Cloudflare Access auth chain ───────────────────
await servesDirectly("/admin/");
await servesDirectly("/admin/api/upload");
// …but a slash-padded variant is normalized first, then re-enters as /admin/.
// This is an authenticated Function endpoint, not a static HTML page.
await redirects("//admin/api/upload", "/admin/api/upload", { checkStaticDestination: false });

// The complete 65-URL GSC "Crawled — currently not indexed" sample.
// Expected destinations were independently verified with live HTTP requests.
// Redirects are intentional; their final documents must remain indexable.
{
  const { cases } = JSON.parse(readFileSync(
    path.join(ROOT, "docs/seo/gsc-crawled-cases-2026-09-05.json"), "utf8",
  ));
  if (cases.length !== 65 || new Set(cases.map(c => c.from)).size !== 65) {
    fail("GSC crawled sample must contain exactly 65 distinct URLs");
  }
  const sitemap = readFileSync(path.join(ROOT, "sitemap-ja.xml"), "utf8");
  for (const c of cases) {
    if (c.status === 301) await redirects(c.from, c.to);
    else if (c.status === 200 && c.from === c.to) await servesDirectly(c.from);
    else fail(`Invalid GSC expectation: ${JSON.stringify(c)}`);
    const filename = c.to.endsWith("/") ? `${c.to}index.html` : `${c.to}.html`;
    const full = path.join(ROOT, filename.slice(1));
    checked++;
    if (!existsSync(full)) { fail(`${c.to}: final document is missing`); continue; }
    const html = readFileSync(full, "utf8");
    const canonical = html.match(/<link\b[^>]*rel="canonical"[^>]*href="([^"]+)"/i)?.[1];
    if (canonical !== ORIGIN + c.to) fail(`${c.to}: final canonical differs (${canonical})`);
    if (/<meta\b[^>]*name="robots"[^>]*content="[^"]*noindex/i.test(html)) {
      fail(`${c.to}: final document is noindex`);
    }
    if (!sitemap.includes(`<loc>${ORIGIN}${c.to}</loc>`)) {
      fail(`${c.to}: final document is absent from the Japanese sitemap`);
    }
  }
}

// ── 9. Canonical URLs must never redirect ────────────────────────────────
for (const p of [
  "/",
  "/en/",
  "/faq",
  "/blog/instant-capture-workflow",
  "/vs/notion/",
  "/glossary/pkm/",
  "/siri/",
  "/devlog/day1",
]) {
  await servesDirectly(p);
}

// ── 10. Structural invariant behind the site-wide .html strip ────────────
// Stripping `.html` is only unambiguous while no `X.html` has a sibling
// directory `X/`. Assert that here so a future page can't silently break it.
function walk(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    if (entry === ".git" || entry === "node_modules" || entry === "docs") continue;
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (entry.endsWith(".html") && entry !== "index.html") out.push(full);
  }
  return out;
}
for (const file of walk(ROOT)) {
  checked++;
  const twin = file.slice(0, -".html".length);
  if (existsSync(twin) && statSync(twin).isDirectory()) {
    fail(
      `ambiguous path: ${path.relative(ROOT, file)} and ${path.relative(ROOT, twin)}/ ` +
        `both exist, so stripping .html is undefined`,
    );
  }
}

// ── Report ───────────────────────────────────────────────────────────────
if (failures.length) {
  console.error(`\nURL normalization: ${failures.length} FAILED of ${checked} checks\n`);
  for (const f of failures) console.error("  ✗ " + f);
  process.exit(1);
}
console.log(`URL normalization: ${checked} checks passed`);
