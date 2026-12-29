# Static page localization

`data/i18n/pages.json` associates each topic with ten language routes. Its
`existing` entries identify editorial documents that the translation builder
must preserve. Other entries are generated from the group's `source` document.
The registry is shared by language menus, canonical/hreflang generation and
sitemaps. Links to a translated topic retain the original query and fragment.
For editorial pages with different section IDs, the registry's `anchors`
maps the same section to its actual ID in each locale. Shared-page metadata
(`og:url` and `twitter:url`) uses the translated canonical URL as well.

## Updating translations

1. Edit the editorial source. Extract the current translation units into a
   local working file:

   ```sh
   python3 scripts/build_site_translations.py --extract /path/to/catalog.json
   ```

2. Translate each required unit without changing its protected markers.
   Draft JSONL records have `id`, `source` (the exact extracted text), `text`
   (the translation), and `target` (the target locale). Files are named
   `translations-SOURCE-TARGET.jsonl`. Reviewed corrections belong in
   `data/i18n/overrides/TARGET.json`, keyed by unit ID, with `source` and `text`.
   Imports reject stale corrections instead of silently discarding them.

3. Import drafts, inspect the report, and correct incomplete records:

   ```sh
   python3 scripts/import_site_translations.py /path/to/drafts --write --report /path/to/report.json
   ```

   Partial catalogs can be saved for continuing work. An incomplete import
   returns a nonzero status and does not publish HTML.

4. Review meaning as well as structure. Confirm negation, who performed an
   action, what was actually observed, inclusive/exclusive bounds, quantities,
   prices, Free plan limits, filenames and instructions. Machine translation
   and a structurally valid catalog do not establish linguistic correctness.

   While you correct one topic, you can write only its pages and look at them:

   ```sh
   python3 scripts/build_site_translations.py --write --only guides/index.html
   ```

   This is a preview. It does not look at the other topics, so step 5 is still needed.

5. Generate the complete site:

   ```sh
   python3 scripts/build_site_translations.py --selftest
   python3 scripts/site_build.py --write
   ```

   `site_build.py` runs the generators that your changes need, in the right
   order, and checks the result (`--plan` shows them first). The order is kept
   only in that file. The translation builder collects all missing or invalid
   translations before writing public HTML. An unregistered public page also
   fails the build. Re-run the full repository validation and check the
   deployed pages after merging.

## Local pre-PR check

After committing, run `node scripts/decision-ci.mjs --verify-local`. When the
change requires translation verification, the command checks the whole site
with `python3 -E -s scripts/build_site_translations.py --check`. On macOS and
Linux outside CI, it uses up to six workers, limited by available CPUs and
memory. The publish job keeps its single process. Both checks have a
nine-minute limit. An interrupted or timed-out check is reported as
`unchecked` and must pass before opening the PR.

## Protected content

### Page-specific editorial links

`data/editorial-internal-links.json` stores reviewed inline link placements by
published page. Each entry preserves the exact original HTML context and wraps
only an existing phrase. It contains public page text and routes, not search
analytics or private review evidence.

The translation builder removes only these exact wrappers before extracting
source units, then applies each output page's own plan after localization.
Links therefore survive regeneration without changing catalog IDs or spreading
to other languages. Existing editorial pages are checked against their plans
too. Missing or ambiguous context, unsafe placement, self-links, repeated or
already-linked destinations, and more than five new links per page fail closed.
When editing a planned passage, review and update its context and offsets rather
than disabling the check. Then repeat step 5 before publishing.

### Translation protections

- Inline HTML structure, links, tracking parameters and identities are
  preserved. New markup from translation output is rejected.
- Generated pages retain the editorial source's CTA placement, campaign and
  approved CPP destination, including its existing QR code. Translation alone
  is not evidence that the App Store destination has localized CPP assets.
  Existing editorial routes keep their own independently verified mappings.
- Quantities with Japanese magnitude units are converted exactly before being
  restored. Free's daily allowance uses reviewed language-specific phrases.
- Download attributes, inline code and local ZIP members identify literal
  example filenames. Those names remain consistent with the actual downloads.
  Original screenshots, code samples and spoken Siri examples are retained.
- URI actions and parameter names, the `.obsidian` folder, `.md` extension,
  email addresses and product labels are protected from translation. A product
  name such as Keep is distinguished from the ordinary English verb.
- Korean particles after protected product names use a reviewed pronunciation
  list when the markers are restored. Unknown names and ordinary words are not
  guessed; the translation's markup and literal product names stay intact.
- FAQ structured data comes from the translated visible questions and answers.
  Do not separately translate its JSON-LD text.
- Arabic documents use `dir="rtl"`. Check actual mobile and desktop rendering,
  keyboard operation and mixed-direction content before publishing.
  Shared styles load the Arabic subset of Noto Sans Arabic locally; its SIL
  Open Font License is stored beside the font in `assets/fonts/`. The font is
  requested only where Arabic glyphs are used.
- Copyright lines come from the reviewed locale entries in
  `data/site-constants.json`; the generator and constants checker use the same
  text. Brand and publisher names retain their official spelling.

## Explanatory diagrams

`data/i18n/diagrams.json` contains reviewed labels for the explanatory SVGs.
The builder checks source labels, translates visible and accessible text, and
preserves the chart geometry and data. Long footnotes wrap without dropping
qualifiers; Arabic labels use right-to-left positioning. Generated SVG paths
include content hashes, and both generated and existing editorial pages receive
the corresponding display references. Links with a `download` attribute retain
their original source files, matching their descriptions of the original data.
Original app screenshots and evidence images remain unchanged.

## Dynamic interface text

`data/i18n/dynamic-text.json` records approved interface literals, source-script
hashes and exact ranges. Changed scripts fail until their bindings are reviewed
and updated. Parameterized messages preserve the original expressions; user
notes, recipients and other form values are not translation inputs.
Some pages insert these messages as HTML. Translated text is decoded once and
fails the build if the decoded value could open markup (`<` followed by a
letter, `/`, `!`, `?` or `{`); tags and skipped elements such as `<code>` keep
their source encoding.

Generated scripts in `js/i18n/LOCALE/` are named by their final content hashes.
Module imports are rewritten before hashing. Generated HTML loads only the
runtime and localized scripts it uses. Utility language links preserve their
query and fragment, and app-opening links retain their original root route.

### Memo Inbox

Start at the module referenced by `memo-inbox/index.html` (English). Its
`app` module owns the editor and DOM events. `notebook` reads files and
commits a new snapshot only after browser storage accepts it. Both import
the same `core` module for the v1 backup format, merging and export.

When editing a module, update its importers from the dependency outward.
Name each file with the first 12 hex digits of its final SHA-256 and point
the English page at the new app. Review the affected literals, ranges and
hashes in `data/i18n/dynamic-text.json`. Run
`python3 scripts/site_build.py --write` to regenerate the other languages.
Keep the previous modules for cached pages. Run
`node --test scripts/memo-inbox.test.mjs` to check storage compatibility,
failure recovery and the module references.

Catalogs are public build inputs in this public repository. They must contain
no credentials, private paths, personal records or review screenshots. The
site middleware does not serve `/data/i18n/`; browsers receive generated HTML
and interface scripts instead. Keep translation engine logs and private review
artifacts outside the repository.

The Japanese URI results page is also pinned as secondary HTML in
`data/full-public-assets-manifest.json`. When shared navigation or language
metadata changes it, review that its evidence body, title, canonical and
`noindex,follow` remain intact before updating its source byte count and hash.
Keep the original raw-asset pins unchanged. The existing controlled-request
asset regressions run in SEO Validation and local preflight without HTTP.

The viewport sweep still covers every page at all existing widths in Chromium
and WebKit. Chromium reuses a bounded pool of renderers, clearing cookies,
origin storage and session storage before each measurement. Failed renderers
are replaced and their failed measurements remain in the report. A required
CI browser integration test checks that the pool actually measures every
requested combination before the report-only sweep begins. The enlarged sweep
has a 60-minute ceiling and emits progress so incomplete runs remain visible.
