import {STORAGE_KEY, MAX_IMPORT_BYTES, backup, parseBackup, tagsFromText, mergeNotes} from './core.775ee2c99e50.js';

// Both the editor and exporters read this list. Only a successful commit can replace it.
function readSnapshot(baseline) {
  const notes = baseline ? parseBackup(baseline) : [];
  for (const note of notes) {
    Object.freeze(note.tags);
    Object.freeze(note);
  }
  return {baseline, notes: Object.freeze(notes)};
}

// One tab owns one snapshot. Its baseline is the exact string last read or written.
export class Notebook {
  #getStorage;
  #snapshot = null;

  constructor(getStorage) {
    this.#getStorage = getStorage;
    try {
      // Accessing localStorage itself can throw, even before getItem.
      this.#snapshot = readSnapshot(getStorage().getItem(STORAGE_KEY));
    } catch {
      // Leave the notebook read-only. Existing data may still be recoverable.
    }
  }

  get readOnly() { return this.#snapshot === null; }
  get notes() { return this.#snapshot?.notes ?? []; }

  #commit(notes) {
    if (this.readOnly) throw new Error(globalThis.SimpleMemoI18n.text("Editing is paused because browser storage is unavailable."));
    const storage = this.#getStorage();
    if (storage.getItem(STORAGE_KEY) !== this.#snapshot.baseline)
      throw new Error(globalThis.SimpleMemoI18n.text("Notes changed in another tab. Copy any unsaved text, then reload this page before saving."));

    const serialized = backup(notes);
    if (new TextEncoder().encode(serialized).length > MAX_IMPORT_BYTES)
      throw new Error(globalThis.SimpleMemoI18n.text("The 4 MB storage limit was reached. Download a backup before importing more notes."));
    const next = readSnapshot(serialized);
    try {
      storage.setItem(STORAGE_KEY, serialized);
    } catch {
      throw new Error(globalThis.SimpleMemoI18n.text("Browser storage is full or unavailable. Your edit has not been saved. Copy the text or download a backup."));
    }
    this.#snapshot = next;
  }

  save(id, {title, body, tags}) {
    if (!body.trim()) throw new Error(globalThis.SimpleMemoI18n.text("Write a note before saving."));
    const old = this.notes.find(note => note.id === id);
    const now = new Date().toISOString();
    const note = {
      id: old?.id || crypto.randomUUID(), title: title.trim(), body, tags: tagsFromText(tags),
      createdAt: old?.createdAt || now, updatedAt: now, deletedAt: null,
    };
    this.#commit(old ? this.notes.map(n => n.id === id ? note : n) : [...this.notes, note]);
    return note.id;
  }

  setTrashed(id, deleted) {
    const now = new Date().toISOString();
    this.#commit(this.notes.map(note => note.id === id
      ? {...note, deletedAt: deleted ? now : null, updatedAt: now}
      : note));
  }

  merge(incoming) {
    const {notes, ...counts} = mergeNotes(this.notes, incoming);
    this.#commit(notes);
    return counts;
  }

  addExamples(examples) {
    const now = new Date().toISOString();
    const fresh = examples.filter(example => !this.notes.some(note => note.id === example.id))
      .map(example => ({...example, createdAt: now, updatedAt: now, deletedAt: null}));
    this.#commit([...this.notes, ...fresh]);
    return fresh[0]?.id ?? null;
  }
}

// Read the whole selection before merging it with the tab's latest snapshot.
export async function readBackupFile(file) {
  if (file.size > MAX_IMPORT_BYTES) throw new Error(globalThis.SimpleMemoI18n.text("Choose a backup smaller than 4 MB."));
  return parseBackup(await file.text());
}

export async function readTextFiles(files) {
  if (files.reduce((total, file) => total + file.size, 0) > MAX_IMPORT_BYTES)
    throw new Error(globalThis.SimpleMemoI18n.text("Select text files totaling less than 4 MB."));
  const incoming = [];
  for (const file of files) {
    if (!/\.(txt|md)$/i.test(file.name)) throw new Error(globalThis.SimpleMemoI18n.text("Only UTF-8 .txt and .md files are supported."));
    const body = new TextDecoder('utf-8', {fatal: true}).decode(await file.arrayBuffer());
    if (!body.trim()) continue;
    if (body.length > 200000) throw new Error(globalThis.SimpleMemoI18n.text("A text file exceeds 200,000 characters. Nothing was imported."));
    const now = new Date().toISOString();
    incoming.push({
      id: crypto.randomUUID(), title: file.name.replace(/\.(txt|md)$/i, '').slice(0, 200),
      body, tags: [], createdAt: now, updatedAt: now, deletedAt: null,
    });
  }
  return incoming;
}
