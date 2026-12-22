/**
 * POST /api/survey
 *
 * Same-origin receiver for the roadmap survey on /roadmap/ and /en/roadmap/.
 * Validates cheaply, then forwards the body server-side to the Relay Worker
 * (`POST https://api.simplememofast.com/v1/survey/response`), which is what
 * actually writes to D1 `survey_responses`.
 *
 * Why the hop exists rather than posting to the Worker from the browser:
 *
 *   1. The survey route on the Worker answers no CORS preflight (see
 *      simplememo-api src/survey.ts), so a JSON POST from the page would be
 *      refused by the browser. Adding preflight handling to a hardened API so
 *      a marketing page can submit a form is the wrong trade — this keeps the
 *      browser talking only to its own origin.
 *   2. CSP is no longer what stops it. When this function was written
 *      (2026-08-22) connect-src did not list the API host; since 2026-08-26
 *      `_headers` allows https://api.simplememofast.com for the contact form
 *      (/v1/inquiry, the only Worker routes that answer CORS).
 *
 * No secrets and no bindings are required here, so this deploys with the
 * static site and needs no Cloudflare Pages dashboard configuration.
 *
 * Upstream JSON is passed through when the page has wording for it. That is
 * deliberate: when the survey gate is off or the D1 migration has not been
 * applied yet, the reader is told the form is not accepting answers instead of
 * watching a spinner succeed into a void. Any other upstream failure collapses
 * to `survey_unavailable` so it cannot surface as a misleading message.
 */

const UPSTREAM = 'https://api.simplememofast.com/v1/survey/response';

/** Matches the Worker's own ceiling; free text is capped at 1000 chars there. */
const MAX_BODY_BYTES = 16 * 1024;

/**
 * The most bytes a body inside the limit can occupy. The check after reading
 * counts UTF-16 units; UTF-8 needs at most 3 bytes for one of them, and
 * decoding drops a leading byte order mark (3 more). A longer body is over the
 * limit whatever it contains, so readText() stops there.
 */
const MAX_READ_BYTES = 3 * MAX_BODY_BYTES + 3;

/**
 * Upstream error codes the page has its own wording for. Anything outside this
 * set is collapsed to `survey_unavailable` rather than reaching the reader as
 * an unexplained failure — see the note at the bottom of onRequestPost.
 */
const PAGE_HANDLED_ERRORS = new Set([
  'survey_disabled',
  'db_unavailable',
  'rate_limited',
  'empty_response',
]);

const JSON_HEADERS = {
  'Content-Type': 'application/json',
  // A survey POST must never sit in a cache.
  'Cache-Control': 'no-store',
};

function json(payload, status = 200) {
  return new Response(JSON.stringify(payload), { status, headers: JSON_HEADERS });
}

/** `request.text()`, except that it stops and gives null past MAX_READ_BYTES. */
async function readText(request) {
  if (!request.body) return '';
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  for (let part = await reader.read(); !part.done; part = await reader.read()) {
    size += part.value.byteLength;
    if (size > MAX_READ_BYTES) {
      // Not awaited: the answer does not depend on the sender stopping.
      reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(part.value);
  }
  // The runtime's own text() decodes, so byte order marks and malformed bytes
  // come out the same as when it reads the request directly.
  return new Response(new Blob(chunks)).text();
}

export async function onRequestPost(context) {
  const { request } = context;

  // Same-origin only. Comparing against the request's OWN origin (rather than
  // a hard-coded apex) keeps *.pages.dev preview deployments working, which a
  // literal allowlist would silently break every time a PR preview is opened.
  const origin = request.headers.get('Origin');
  if (origin && origin !== new URL(request.url).origin) {
    return json({ ok: false, error: 'bad_origin' }, 403);
  }

  const declaredLength = parseInt(request.headers.get('content-length') || '', 10);
  if (Number.isFinite(declaredLength) && declaredLength > MAX_BODY_BYTES) {
    return json({ ok: false, error: 'too_large' }, 413);
  }

  let raw;
  try {
    raw = await readText(request);
  } catch {
    return json({ ok: false, error: 'bad_body' }, 400);
  }
  if (raw === null || raw.length > MAX_BODY_BYTES) {
    return json({ ok: false, error: 'too_large' }, 413);
  }

  let body;
  try {
    body = JSON.parse(raw);
  } catch {
    return json({ ok: false, error: 'bad_json' }, 400);
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return json({ ok: false, error: 'bad_json' }, 400);
  }

  let upstream;
  try {
    upstream = await fetch(UPSTREAM, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        // Preserve the reader's IP so the Worker's per-day cap counts people
        // rather than counting this one Pages Function.
        'cf-connecting-ip': request.headers.get('cf-connecting-ip') || '',
      },
      body: JSON.stringify(body),
    });
  } catch {
    return json({ ok: false, error: 'upstream_unreachable' }, 502);
  }

  const text = await upstream.text();
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    // Upstream answered with something that isn't JSON. Don't echo it — an
    // HTML error page from an edge would land in the reader's browser as our
    // own markup.
    return json({ ok: false, error: 'upstream_error' }, 502);
  }

  // Anything the page knows how to explain goes through untouched. Everything
  // else that failed becomes one honest code the page maps to "not accepting
  // answers right now".
  //
  // The case that made this necessary: the page shipped ahead of the Worker
  // route, so /v1/survey/response answered 404 { error: 'not_found' }. The
  // page had no branch for that code and fell through to its generic
  // "check your connection and try again" — blaming the reader's network for
  // an endpoint we had not deployed yet, and inviting them to retype a survey
  // that could never send.
  if (!upstream.ok && !PAGE_HANDLED_ERRORS.has(parsed && parsed.error)) {
    return json({ ok: false, error: 'survey_unavailable' }, upstream.status);
  }
  return json(parsed, upstream.status);
}

/** Anything but POST. Keeps a stray GET from rendering the 404 page as JSON. */
export async function onRequest(context) {
  if (context.request.method === 'POST') return onRequestPost(context);
  if (context.request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: { Allow: 'POST, OPTIONS' } });
  }
  return json({ ok: false, error: 'method_not_allowed' }, 405);
}
