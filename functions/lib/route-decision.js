// Which answer one URL gets. This only decides; functions/_middleware.js owns the lists
// (what is blocked, where retired paths moved, ...) and turns the answer into a response.
//
// The steps run in this order and every fix is folded into one 301. Why each step exists,
// and why it sits where it does: the header comment of functions/_middleware.js.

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

// Raw text and data formats that search results should not show (see the last step).
const isRawTextFile = (p) =>
  (p.startsWith("/data/") && /\.(?:json|csv)$/.test(p)) ||
  (p.startsWith("/assets/downloads/") && /\.(?:md|json|csv|swift|canvas|txt)$/.test(p)) ||
  (p.startsWith("/assets/evidence/") && /\.(?:md|json)$/.test(p)) ||
  p === "/memo-inbox/LICENSE";

/**
 * @param {string} requestUrl
 * @param {{ canonicalHost: string, hostAliases: Set<string>, isUnserved: (path: string) => boolean,
 *   strippedParams: string[], retired: Record<string, string>, directoryAliases: Record<string, string>,
 *   gone: Set<string> }} rules
 * @returns {{ kind: "admin" | "blocked" | "gone" | "redirect" | "raw-text" | "page", location?: string }}
 */
export function decide(requestUrl, rules) {
  const url = new URL(requestUrl);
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
  if (path === "/admin" || path.startsWith("/admin/")) return { kind: "admin" };

  // A percent-encoded spelling of a path blocked below (or of /admin/, whose
  // retirement handler only matches the raw path) gets the same 404. See
  // decodedLookupPath. Paths without escapes are untouched.
  const decodedPath = decodedLookupPath(path);
  if (
    decodedPath !== null &&
    (decodedPath === "/admin" || decodedPath.startsWith("/admin/") || rules.isUnserved(decodedPath))
  ) {
    return { kind: "blocked" };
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
  if (rules.hostAliases.has(url.hostname.replace(/\.$/, ""))) {
    url.hostname = rules.canonicalHost;
    url.port = "";
    needsRedirect = true;
  }

  // 0b. Collapse runs of duplicate slashes before anything else inspects the
  //    path. Pages treats `//docs//x` as `/docs/x`, so the internal-path
  //    block below has to reason about the collapsed form or it can be
  //    walked around with an extra slash.
  let pathname = path.includes("//") ? path.replace(/\/{2,}/g, "/") : path;

  // Internal working files must not be publicly served — see isUnservedPath
  // and INTERNAL_PREFIXES (_middleware.js) for what and why.
  if (rules.isUnserved(pathname)) return { kind: "blocked" };

  // 1. Drop ?lang= (case-sensitive — URLSearchParams is, and we never use
  //    other casings either way).
  if (url.searchParams.has("lang")) {
    url.searchParams.delete("lang");
    needsRedirect = true;
  }

  // 1b. Drop referral/attribution params that carry no content meaning —
  //     see STRIPPED_PARAMS (_middleware.js) for why these four and why
  //     `utm_*`/`gclid`/`fbclid` stay.
  for (const param of rules.strippedParams) {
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
  //    intermediate). The RETIRED map (_middleware.js) mirrors _redirects,
  //    which stays in place as the fallback if a Function deploy ever fails
  //    — keep the two in sync.
  if (rules.retired[pathname]) {
    pathname = rules.retired[pathname];
  }

  if (rules.directoryAliases[pathname]) {
    pathname = rules.directoryAliases[pathname];
  }

  // 4. Slugs that never existed on this site answer 410 Gone — see the
  //    GONE set (_middleware.js) for the list and rationale. Match a trailing
  //    slash too, including the directory form produced by /index.html.
  if (rules.gone.has(pathname.replace(/\/$/, ""))) return { kind: "gone" };

  if (pathname !== path) {
    url.pathname = pathname;
    needsRedirect = true;
  }

  if (needsRedirect) return { kind: "redirect", location: url.toString() };

  // Public data, downloadable examples and raw evidence remain available to
  // readers. Search results should show their explanatory HTML pages. Limit
  // this policy to raw text/data formats: image, audio, video and PDF assets
  // keep their existing indexing policy. Mirror these paths in _headers.
  // Set noindex on the final response too: unchanged assets can retain cached
  // responses with old headers, and _headers does not cover Function responses.
  // Test the decoded spelling as well (see decodedLookupPath): the asset server
  // serves `/data%2Fx.json` or `/%64ata/x.json` as /data/x.json, but matches
  // _headers against the raw spelling, so only this header reaches them.
  if (isRawTextFile(pathname) || (decodedPath !== null && isRawTextFile(decodedPath))) return { kind: "raw-text" };

  return { kind: "page" };
}
