# Route-specific CSS delivery for high-traffic search pages

The stylesheet source of truth is still `assets/css/`. This separate delivery
layer applies only to the exact route keys in `scripts/perf/search-css-profiles.json`.
The recipes and inline build inputs live under the existing non-served /scripts namespace.
Original CSS link tags stay in the recipe so the shared chrome, page design and
translation generators see canonical HTML. They still execute their full
ordinary transforms. An optimized locale gets its own profile after generation;
optimized Japanese source does not change its sibling locales.

`install-paths.txt` is a separate, sorted list of routes, without traffic or
ranking data. `install_path.py` applies the local, script-free navigation and
reading prompts after CSS selection. The note-flight layer runs last and
does not repeat an article's download prompt in the footer. Both layers
remove their additions in reverse order before every
authoring pass, so neither the copy nor the link placement leaks into another
translation. Existing Store URLs, experiment parameters and placement tags
stay on their original anchors. Tools without a Store link point to the
localized download guide. Selected Japanese and English Obsidian guides
link the introductory answer to the two-day example in that guide. The
link is local and works without scripts. The route list and localized
labels are in install_path.py. Memo Inbox keeps its local-only workspace and uses
the original content-hashed stylesheet inline only when it is self-contained.
On selected Arabic pages the bundled font has an optional first-paint alias
to avoid reflow when it arrives late. The English home selection retains the
pricing grid so deferred styling cannot switch an active scroll-snap container
to a grid after the first paint.

To change the route set, edit the list, regenerate the affected first-paint
selections with `node scripts/perf/critical_css.cjs ROUTE.html` when needed,
then run `python3 scripts/sync_shared_chrome.py --write`. Test the controls
at 320, 375, 390 and desktop widths, including RTL and long translated labels.
Use `python3 scripts/critical_css.py --report` to check any fallback.

Derivatives use the existing `purge_unused` rules, with tokens collected from
canonical HTML plus local scripts and the explicit dynamic tokens in
`search_css_profiles.py`. Source with escapes/at-import/closing-style syntax
and site-chrome.css is not selector-pruned. Voice-input derivatives are
unminified selector selections. The other four profiles additionally use
CSSO 5.0.5, `minify(selection, {restructure: false}).css`.
Any new browser state introduced by a script needs the same visual review as new
markup. All referenced CSS URLs are absolute/root-relative, fragment or data
URLs; CSS order and font hint behavior are unchanged.

The manifest pins source, selector selection and final derivative SHA-256.
The delivered CSS filename is content-addressed. Inline recipes use
checked-in CSS data (including the reviewed sections for the pricing and
free-app comparison pages), inserted at the exact positions of the original links,
without introducing requests. The viewport guard checks an active exact
variant in the specified route and recomputes the asset and source digests.

On a stylesheet or selector-selection change, the normal generator checks
stop with the affected route and stylesheet instead of shipping stale CSS.
Regenerate only the affected variants, including their manifest digests and
content-addressed paths, and verify 320/390/768/1440 CSS and interaction parity
before shipping. To discontinue a profile, restore the canonical tags listed
in the manifest, remove its profile entry and only its unreferenced derivatives,
then rerun all three generator checks and the viewport guard. Do not apply a
scope bypass to make a stale derivative pass.

If a common CSS change must ship before variant review, revert the single
commit that introduced these profiles first, then regenerate the ordinary
stylesheet URLs using the site's standard CSS update workflow. This restores
all five exact canonical pages and their previous generators. Do not revert
the separate Google Keep or Templater delivery changes. A dry run against the
reviewed worktree is `git show --format= --binary <profile-commit> | git apply
--reverse --check`; use an ordinary revert/review for release rather than
force-pushing a prior tree.

Local guard checks:

```sh
python3 scripts/search_css_profiles_test.py
node --test scripts/perf/search_css_safety.test.mjs
python3 scripts/sync_shared_chrome.py --check
python3 scripts/sync_page_design.py --check
python3 scripts/build_site_translations.py --check
node scripts/check-viewport-overflow.mjs --static
```
