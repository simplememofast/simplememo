# Memo Inbox static distribution

Source: https://github.com/simplememofast/memo-inbox/tree/ee7a487bbb5f397d474dae7c7439451ee872b148

MIT-licensed browser app. This distribution adapts asset paths, site metadata and translations. When a reader opens a note, the editor and the selection on the current list update in place. The Markdown exporter builds a CRC-32 lookup table on first use and reuses it for every entry. Saving a note or changing a filter still rebuilds the list. JavaScript/CSS filenames include SHA-256 prefixes for immutable caching. No analytics scripts or Cloudflare permission changes are added.

The app lives at `/memo-inbox/`, and its user guide at `/memo-inbox/guide`. Browser storage belongs to the current origin, so GitHub Pages notes do not migrate automatically. Use JSON backup and restore to move notes.

Validation upstream: 11 core tests, independent Python ZIP checks, and browser verification of save/reload/search/import/recovery and multi-tab conflict handling.

After refreshing the app from upstream, run `node --test scripts/memo-inbox.test.mjs`. The selection tests check that switching between 5,000 saved notes preserves the cards and tag options, that canceling a switch keeps unsaved edits, and that a new list reflects the current selection.
