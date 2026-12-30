import {STORAGE_KEY, backup, filterNotes, exportEntries, zipBytes} from './core.9810e1d86d2b.js';
import {Notebook, readBackupFile, readTextFiles} from './notebook.c43ebd4b2ba8.js';

const $ = id => document.getElementById(id);
const notebook = new Notebook(() => localStorage);
let selected = null;
let dirty = false;
let trash = false;

if (notebook.readOnly) {
  $('storage-error').hidden = false;
  $('storage-error').textContent = globalThis.SimpleMemoI18n.text("Saved notes could not be read. Editing is paused so existing data is not overwritten. Check your browser storage settings or recover a backup in a separate browser profile.");
}

function status(text, error = false) {
  $('status').textContent = text;
  $('status').style.color = error ? '#803a1c' : '';
}

function attempt(action) {
  try { action(); } catch (error) { status(error.message, true); }
}

function discard() {
  return !dirty || confirm(globalThis.SimpleMemoI18n.text("Discard the unsaved changes in this editor?"));
}

function markDirty() {
  dirty = true;
  $('save-state').textContent = globalThis.SimpleMemoI18n.text("Unsaved changes");
}

function renderList() {
  const {notes} = notebook;
  $('inbox-count').textContent = notes.filter(n => !n.deletedAt).length;
  $('trash-count').textContent = notes.filter(n => n.deletedAt).length;
  $('inbox-tab').setAttribute('aria-pressed', String(!trash));
  $('trash-tab').setAttribute('aria-pressed', String(trash));

  const oldTag = $('tag-filter').value;
  $('tag-filter').replaceChildren(new Option(globalThis.SimpleMemoI18n.text("All tags"), ''));
  const tags = notes.filter(n => Boolean(n.deletedAt) === trash).flatMap(n => n.tags);
  for (const tag of [...new Set(tags)].sort()) $('tag-filter').add(new Option(tag, tag));
  if ([...$('tag-filter').options].some(o => o.value === oldTag)) $('tag-filter').value = oldTag;

  const shown = filterNotes(notes, {query: $('search').value, tag: $('tag-filter').value, trash});
  $('note-list').replaceChildren();
  let currentCard = null;
  for (const note of shown) {
    const button = document.createElement('button');
    button.className = 'note-card';
    const current = note.id === selected;
    button.setAttribute('aria-current', String(current));
    if (current) currentCard = button;
    const title = document.createElement('strong');
    title.textContent = note.title || globalThis.SimpleMemoI18n.text("Untitled");
    const detail = document.createElement('small');
    detail.textContent = note.tags.length ? note.tags.join(' · ') : note.body.slice(0, 90);
    button.append(title, detail);
    button.onclick = () => {
      if (!discard()) return;
      fillEditor(note.id);
      // Selecting a note leaves this list, its order and its filters intact.
      if (currentCard === button) return;
      currentCard?.setAttribute('aria-current', 'false');
      button.setAttribute('aria-current', 'true');
      currentCard = button;
    };
    $('note-list').append(button);
  }
  $('list-empty').hidden = shown.length > 0;
  $('list-empty').textContent = $('search').value || $('tag-filter').value
    ? globalThis.SimpleMemoI18n.text("No notes match these filters.")
    : trash ? globalThis.SimpleMemoI18n.text("Trash is empty. Removed notes can be restored here.") : globalThis.SimpleMemoI18n.text("Your next idea goes here.");
  $('export-markdown').disabled = !notes.some(n => !n.deletedAt);
  $('export-backup').disabled = notebook.readOnly;
}

function fillEditor(id) {
  selected = id;
  dirty = false;
  const note = notebook.notes.find(n => n.id === id);
  const deleted = Boolean(note?.deletedAt);
  $('title').value = note?.title || '';
  $('body').value = note?.body || '';
  $('tags').value = note?.tags.join(', ') || '';
  $('editor-state').textContent = deleted ? globalThis.SimpleMemoI18n.text("IN TRASH") : note ? globalThis.SimpleMemoI18n.text("SAVED NOTE") : globalThis.SimpleMemoI18n.text("NEW NOTE");
  $('note-date').textContent = note ? new Date(note.updatedAt).toLocaleDateString() : '';
  $('save-state').textContent = note ? globalThis.SimpleMemoI18n.text("Saved in this browser") : globalThis.SimpleMemoI18n.text("Not saved yet");
  for (const field of ['title', 'body', 'tags']) $(field).disabled = deleted || notebook.readOnly;
  $('save-note').hidden = deleted;
  $('save-note').disabled = notebook.readOnly;
  $('trash-note').hidden = !note || deleted;
  $('restore-note').hidden = !deleted;
}

function openNote(id) {
  fillEditor(id);
  renderList();
}

for (const id of ['title', 'body', 'tags']) $(id).addEventListener('input', markDirty);
$('note-form').onsubmit = event => {
  event.preventDefault();
  attempt(() => {
    const id = notebook.save(selected, {title: $('title').value, body: $('body').value, tags: $('tags').value});
    openNote(id);
    status(globalThis.SimpleMemoI18n.text("Note saved."));
  });
};

$('new-note').onclick = () => {
  if (!discard()) return;
  trash = false;
  openNote(null);
  $('body').focus();
};

for (const [id, deleted] of [['trash-note', true], ['restore-note', false]]) {
  $(id).onclick = () => {
    if (!discard()) return;
    attempt(() => {
      notebook.setTrashed(selected, deleted);
      openNote(null);
      status(deleted ? globalThis.SimpleMemoI18n.text("Note moved to trash. You can restore it from the Trash tab.") : globalThis.SimpleMemoI18n.text("Note restored to the inbox."));
    });
  };
}

for (const [id, value] of [['inbox-tab', false], ['trash-tab', true]]) {
  $(id).onclick = () => {
    if (!discard()) return;
    trash = value;
    openNote(null);
  };
}
$('search').oninput = renderList;
$('tag-filter').onchange = renderList;

function download(name, data, type) {
  const url = URL.createObjectURL(new Blob([data], {type}));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

$('export-backup').onclick = () => {
  download(`memo-inbox-${new Date().toISOString().slice(0, 10)}.json`, backup(notebook.notes), 'application/json');
  status(globalThis.SimpleMemoI18n.text("Backup downloaded, including trash. Unsaved editor changes are not included."));
};
$('export-markdown').onclick = () => {
  download('memo-inbox-markdown.zip', zipBytes(exportEntries(notebook.notes)), 'application/zip');
  status(globalThis.SimpleMemoI18n.text("Markdown downloaded for all saved inbox notes. Trash and unsaved changes are not included."));
};

function bindImport(button, input, action) {
  $(button).onclick = () => { if (discard()) $(input).click(); };
  $(input).onchange = async ({target}) => {
    const files = [...target.files];
    if (!files.length) return;
    try {
      await action(files);
    } catch (error) {
      status(error.message, true);
    } finally {
      target.value = '';
    }
  };
}

bindImport('import-backup', 'backup-file', async ([file]) => {
  const result = notebook.merge(await readBackupFile(file));
  openNote(null);
  status(globalThis.SimpleMemoI18n.format("Restored {0} notes. Skipped {1} identical notes. Kept {2} conflicting notes as separate copies.",[result.added,result.skipped,result.conflicts]));
});

bindImport('import-text', 'text-files', async files => {
  const incoming = await readTextFiles(files);
  notebook.merge(incoming);
  trash = false;
  openNote(incoming[0]?.id || null);
  status(globalThis.SimpleMemoI18n.format("Imported {0} notes. Original files were not changed.",[incoming.length]));
});

$('demo').onclick = () => {
  if (!discard()) return;
  attempt(() => {
    const first = notebook.addExamples([
      {
        id: 'demo-reading', title: 'A line worth keeping',
        body: globalThis.SimpleMemoI18n.text("The most useful reading note might be the one you can find again.\n\nWrite one sentence about why this passage matters to you."),
        tags: ['reading'],
      },
      {
        id: 'demo-idea', title: globalThis.SimpleMemoI18n.text("小さなアイデア 🌱"),
        body: globalThis.SimpleMemoI18n.text("散歩中に浮かんだアイデアを一行で残す。\n\nあとで検索して、育てていく。"),
        tags: ['ideas', globalThis.SimpleMemoI18n.text("日本語")],
      },
    ]);
    trash = false;
    openNote(first);
    status(first ? globalThis.SimpleMemoI18n.text("Example notes added. Edit them or move them to trash whenever you like.") : globalThis.SimpleMemoI18n.text("Example notes have already been added."));
  });
};

window.addEventListener('beforeunload', event => {
  if (dirty) {
    event.preventDefault();
    event.returnValue = '';
  }
});
window.addEventListener('storage', event => {
  if (event.key === STORAGE_KEY || event.key === null)
    status(globalThis.SimpleMemoI18n.text("Notes changed in another tab. Copy unsaved text and reload to use the latest version."), true);
});
openNote(null);
