/**
 * /memo-inbox/ が、利用者のメモを失わないことを確かめる試験。
 * メモはその人のブラウザにしか無いので、壊れた保存や取り込みはあとから直せない。
 *
 *   core … バックアップの読み書き、取り込みの突き合わせ、書き出し
 *   notebook … タブごとの保存と、取り込むファイルの検査
 *   app  … 画面からの操作と、保存を断ったあとに何が残るか
 *
 * ファイル名には中身の番号が付く（app.<番号>.js）。名前はページと import から読むので、
 * 番号が変わってもこの試験は直さなくてよい。
 *
 * 実行: node --test scripts/memo-inbox.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createHash } from 'node:crypto';
import { crc32 } from 'node:zlib';

const DIR = new URL('../memo-inbox/', import.meta.url);
const page = fs.readFileSync(new URL('index.html', DIR), 'utf8');
const [, appFile] = page.match(/<script type="module" src="(app\.[0-9a-f]{12}\.js)"><\/script>/);
const appSource = fs.readFileSync(new URL(appFile, DIR), 'utf8');
// 画面だけを代役の DOM で動かす。実際に import した名前だけを渡す。
const namedImport = /^import \{([^}\n]+)\} from '\.\/([a-z-]+\.[0-9a-f]{12}\.js)';$/gm;
const imports = [...appSource.matchAll(namedImport)];
const appBindings = {};
for (const [, names, file] of imports) {
  const module = await import(new URL(file, DIR));
  for (const name of names.split(',').map(value => value.trim())) {
    assert.ok(Object.hasOwn(module, name), name);
    assert.ok(!Object.hasOwn(appBindings, name), name);
    appBindings[name] = module[name];
  }
}
const [, , coreFile] = imports.find(([, , file]) => file.startsWith('core.'));
const { Notebook } = appBindings;
const core = await import(new URL(coreFile, DIR));
const { STORAGE_KEY, MAX_IMPORT_BYTES, parseBackup, backup, mergeNotes, tagsFromText, filterNotes, exportEntries, zipBytes } = core;

const DAY = '2026-01-02T03:04:05.000Z';
const note = (id, over = {}) => ({ id, title: `題 ${id}`, body: `本文 ${id}`, tags: [], createdAt: DAY, updatedAt: DAY, deletedAt: null, ...over });
const many = count => Array.from({ length: count }, (_, i) => note(`n${i}`));
const refuses = (action, message) => assert.throws(action, { message });

// ── core ────────────────────────────────────────────────

test('バックアップは、書き出して読み戻すと同じメモになる（ゴミ箱の中も）', () => {
  const notes = [note('a', { tags: ['読書', 'idea'], body: '一行目\n二行目 😀' }), note('b', { deletedAt: DAY })];
  assert.deepEqual(parseBackup(backup(notes)), notes);
  // 知らない項目は持ち込まない。
  assert.deepEqual(parseBackup(backup([{ ...note('a'), extra: 1 }])), [note('a')]);
});

test('項目の上限ちょうどは読み、1つでも超えたら1件も取り込まない', () => {
  const full = note('x'.repeat(100), { title: 't'.repeat(200), body: 'b'.repeat(200000), tags: Array.from({ length: 30 }, (_, i) => String(i).padStart(50, '0')) });
  assert.deepEqual(parseBackup(backup([full])), [full]);
  const invalid = 'This backup contains an invalid or duplicate note. Nothing was imported.';
  for (const over of [{ id: 'x'.repeat(101) }, { id: '' }, { id: 'a b' }, { title: 't'.repeat(201) }, { body: 'b'.repeat(200001) },
    { tags: Array(31).fill('t') }, { tags: ['t'.repeat(51)] }, { tags: [1] }, { tags: 'a' }, { body: null },
    { createdAt: 'いつか' }, { updatedAt: undefined }, { deletedAt: undefined }, { deletedAt: 'いつか' }]) {
    refuses(() => parseBackup(backup([note('ok'), { ...note('a'), ...over }])), invalid);
  }
  refuses(() => parseBackup(backup([note('same'), note('same')])), invalid);
  refuses(() => parseBackup(backup([null])), invalid);
});

test('Memo Inbox のバックアップでない物は読まない', () => {
  refuses(() => parseBackup('{broken'), 'This file is not valid JSON.');
  for (const text of ['null', '[]', '{}', '{"format":"memo-inbox","version":2,"notes":[]}', '{"format":"other","version":1,"notes":[]}', '{"format":"memo-inbox","version":1,"notes":{}}']) {
    refuses(() => parseBackup(text), 'Choose a Memo Inbox version 1 backup.');
  }
});

test('大きさの上限は 4 MiB（バイト数）で、ちょうどは読む', () => {
  const text = backup([note('a', { body: 'あ'.repeat(1000) })]);
  const exact = text + ' '.repeat(MAX_IMPORT_BYTES - new TextEncoder().encode(text).length);
  assert.equal(MAX_IMPORT_BYTES, 4 * 1024 * 1024);
  assert.equal(parseBackup(exact).length, 1);
  assert.ok(exact.length + 1 < MAX_IMPORT_BYTES, '文字数では上限に届いていない');
  refuses(() => parseBackup(`${exact} `), 'This backup is larger than 4 MB.');
});

test('5,000 件までは読み、5,001 件は1件も取り込まない', () => {
  assert.equal(parseBackup(backup(many(5000))).length, 5000);
  refuses(() => parseBackup(backup(many(5001))), 'A backup can contain at most 5,000 notes.');
  const existing = many(4999);
  assert.equal(mergeNotes(existing, [note('one')]).notes.length, 5000);
  refuses(() => mergeNotes(existing, [note('one'), note('two')]), 'Import would exceed 5,000 notes. Nothing was imported.');
  assert.deepEqual(existing, many(4999), '断ったときも、元の一覧はそのまま');
});

test('取り込みは、同じメモを飛ばし、食い違うメモを新しい ID で両方残す', () => {
  const existing = [note('a', { tags: ['元'] }), note('b')];
  const before = structuredClone(existing);
  const ids = ['b', 'a', 'new']; // 使われている ID は選び直す
  const result = mergeNotes(existing, [note('b'), note('a', { body: '別の本文' }), note('c')], () => ids.shift());
  assert.deepEqual(result, { added: 2, skipped: 1, conflicts: 1, notes: [...before, note('new', { title: '題 a', body: '別の本文' }), note('c')] });
  result.notes[0].tags.push('足した');
  result.notes[0].body = '書き換えた';
  assert.deepEqual(existing, before, '戻り値を直しても、元の一覧は変わらない');
});

test('タグは「,」と「、」で分け、30個・50文字まで', () => {
  assert.deepEqual(tagsFromText(' 読書 ,idea、読書,, 仕事 '), ['読書', 'idea', '仕事']);
  assert.equal(tagsFromText(Array.from({ length: 30 }, (_, i) => String(i).padStart(50, '0')).join()).length, 30);
  for (const text of [Array.from({ length: 31 }, (_, i) => `t${i}`).join(), 't'.repeat(51)]) refuses(() => tagsFromText(text), 'Use up to 30 tags, each at most 50 characters.');
});

test('検索は全角半角と大文字小文字を区別せず、新しい順に並べる', () => {
  const notes = [note('a', { title: 'ＡＢＣ' }), note('b', { body: 'abc', updatedAt: '2026-02-01T00:00:00.000Z' }), note('c', { tags: ['Abc'] }), note('d'), note('e', { body: 'abc', deletedAt: DAY })];
  const ids = options => filterNotes(notes, options).map(n => n.id).join('');
  assert.equal(ids({ query: ' aBc ' }), 'bac');
  assert.equal(ids({ tag: 'Abc' }), 'c');
  assert.equal(ids({ trash: true }), 'e');
  assert.equal(ids(), 'bacd');
});

test('Markdown の書き出しはゴミ箱を含めず、名前に使えない文字を置き換え、読める ZIP になる', () => {
  const entries = exportEntries([note('a', { title: 'a/b:c?', tags: ['t'] }), note('x', { deletedAt: DAY }), note('b', { title: '', body: '😀\n' })]);
  assert.deepEqual(entries.map(e => e.name), ['0001-a-b-c-.md', '0002-Untitled.md']);
  assert.equal(entries[0].text, `---\ntitle: "a/b:c?"\ncreated: "${DAY}"\nupdated: "${DAY}"\ntags: ["t"]\n---\n\n本文 a\n`);

  const zip = Buffer.from(zipBytes(entries));
  const end = zip.length - 22;
  assert.equal(zip.readUInt32LE(end), 0x06054b50);
  assert.equal(zip.readUInt16LE(end + 10), entries.length);
  let at = zip.readUInt32LE(end + 16);
  for (const { name, text } of entries) {
    const [crc, size, nameLength, local] = [zip.readUInt32LE(at + 16), zip.readUInt32LE(at + 24), zip.readUInt16LE(at + 28), zip.readUInt32LE(at + 42)];
    assert.equal(zip.toString('utf8', at + 46, at + 46 + nameLength), name);
    const data = zip.subarray(local + 30 + nameLength, local + 30 + nameLength + size);
    assert.equal(data.toString('utf8'), text);
    assert.equal(crc32(data), crc);
    assert.equal(zip.readUInt32LE(local + 14), crc);
    at += 46 + nameLength;
  }
  assert.equal(at, end);
});

test('ZIP の CRC が空、標準例、多言語、長い本文で外部の計算と一致し、繰り返しても変わらない', () => {
  const entries = ['', '123456789', '本文🌏 e\u0301\nمرحبا', 'あ'.repeat(65537)]
    .map((text, i) => ({ name: 'ノート-' + i + '.md', text }));
  for (const list of [entries, [...entries].reverse(), entries]) {
    const bytes = Buffer.from(zipBytes(list));
    let directory = bytes.readUInt32LE(bytes.length - 6);
    for (const { name, text } of list) {
      const local = bytes.readUInt32LE(directory + 42);
      const length = Buffer.byteLength(name);
      const body = Buffer.from(text);
      const expected = crc32(body);
      if (text === '123456789') assert.equal(expected, 0xcbf43926);
      assert.equal(bytes.readUInt32LE(local + 14), expected);
      assert.equal(bytes.readUInt32LE(directory + 16), expected);
      const start = local + 30 + length;
      assert.deepEqual(bytes.subarray(start, start + body.length), body);
      directory += 46 + length;
    }
    assert.equal(directory, bytes.length - 22);
  }
});

function checkAssets(directory, entry) {
  const numbered = fs.readdirSync(directory).filter(name => /^(app|core|notebook|style)\..*\.(js|css)$/.test(name));
  assert.ok(numbered.includes(entry), entry);
  for (const name of numbered) {
    const bytes = fs.readFileSync(new URL(name, directory));
    if (name.endsWith('.js')) {
      for (const [, , dependency] of bytes.toString().matchAll(namedImport))
        assert.ok(numbered.includes(dependency), name + ' → ' + dependency);
    }
    const digest = createHash('sha256').update(bytes).digest('hex');
    assert.ok(name.includes(`.${digest.slice(0, 12)}.`), `${name}: 中身を直したら、名前と読み込み元を新しい番号にする`);
  }
}

const site = new URL('../', DIR);
const { pages } = JSON.parse(fs.readFileSync(new URL('data/i18n/pages.json', site)));
const inbox = pages.find(topic => topic.source === 'memo-inbox/index.html');

test('各ページが対応する言語のモジュールを読み、旧版も含めて内容の番号と依存先が合う', () => {
  for (const [locale, file] of Object.entries(inbox.pages)) {
    const html = fs.readFileSync(new URL(file, site), 'utf8');
    const [, prefix, entry] = html.match(/<script type="module" src="([^"]*?)(app\.[0-9a-f]{12}\.js)"><\/script>/);
    assert.equal(prefix, locale === inbox.sourceLocale ? '' : '/js/i18n/' + locale + '/');
    checkAssets(prefix ? new URL('.' + prefix, site) : DIR, entry);
  }
});

test('見出しの折り返しを含む専用 CSS は、リンクと埋め込みのどちらでも全言語で一致する', () => {
  const [, style] = page.match(/data-inbox-source="(style\.[0-9a-f]{12}\.css)"/);
  const css = fs.readFileSync(new URL(style, DIR), 'utf8');
  // WebKit 26.0 で es の幅 390px、pt-BR の 320px など、手動改行のある見出しで描画が止まった。
  assert.match(css, /\.intro h1:has\(br\)\s*\{\s*text-wrap:\s*wrap\s*;?\s*\}/);
  for (const [locale, file] of Object.entries(inbox.pages)) {
    const html = fs.readFileSync(new URL(file, site), 'utf8');
    const expected = locale === inbox.sourceLocale ? style : '/memo-inbox/' + style;
    const inline = html.match(/<style data-inbox-source="([^"]+)">([^<]*)<\/style>/);
    if (inline) {
      assert.equal(inline[1], expected, file);
      assert.equal(inline[2], css, file);
    } else {
      assert.ok(html.includes('<link rel="stylesheet" href="' + expected + '">'), file);
    }
  }
});

// ── app ─────────────────────────────────────────────────

/** 画面の部品の代わり。app が使う分だけを持つ。 */
class Part {
  constructor(id = '') { Object.assign(this, { id, value: '', textContent: '', hidden: false, disabled: false, style: {}, children: [], handlers: {} }); }
  get options() { return this.children; }
  attributes = new Map();
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  addEventListener(type, handler) { this.handlers[type] = handler; }
  replaceChildren(...parts) { this.children = parts; this.value = ''; }
  append(...parts) { this.children.push(...parts); }
  add(option) { this.children.push(option); }
  remove() {}
  focus() {}
  click() { this.clicked = true; }
}

/** ブラウザの保存場所の代わり。saved が中身、full は容量切れ。 */
const storageWith = saved => ({
  saved, writes: 0, full: false, blocked: false,
  getItem(key) { assert.equal(key, STORAGE_KEY); if (this.blocked) throw new Error('SecurityError'); return this.saved; },
  setItem(key, value) { assert.equal(key, STORAGE_KEY); if (this.full) throw new Error('QuotaExceededError'); this.saved = value; this.writes += 1; },
});

/** ページを開く。部品はページの id から作るので、app が使う id がページに無ければここで落ちる。 */
function open(storage, { answer = true } = {}) {
  const parts = Object.fromEntries([...page.matchAll(/\sid="([^"]+)"/g)].map(([, id]) => [id, new Part(id)]));
  const windowEvents = new Part();
  const downloads = [];
  const app = { parts, storage, downloads, answer, asked: 0 };
  const environment = {
    ...appBindings,
    document: { getElementById: id => parts[id] ?? null, createElement: () => new Part(), body: new Part() },
    window: windowEvents,
    localStorage: storage,
    confirm: () => { app.asked += 1; return app.answer; },
    Option: class { constructor(text, value) { Object.assign(this, { text, value }); } },
    URL: { createObjectURL: blob => { downloads.push(blob); return 'blob:'; }, revokeObjectURL() {} },
    setTimeout: () => {},
  };
  vm.compileFunction(appSource.replace(namedImport, ''), Object.keys(environment), { filename: appFile })(...Object.values(environment));
  return Object.assign(app, {
    windowEvents,
    write(fields) { for (const [id, value] of Object.entries(fields)) { parts[id].value = value; parts[id].handlers.input(); } },
    save() { parts['note-form'].onsubmit({ preventDefault() {} }); return app.said(); },
    press(id) { assert.ok(!parts[id].hidden && !parts[id].disabled, `${id} は押せる状態`); parts[id].onclick(); return app.said(); },
    openNote(index) { parts['note-list'].children[index].onclick(); },
    async choose(id, files) { const target = { files, value: 'chosen' }; await parts[id].onchange({ target }); assert.equal(target.value, '', '同じファイルをもう一度選べる'); return app.said(); },
    /** 知らせの文。断った知らせには「NG 」を付ける。 */
    said() { return (parts.status.style.color ? 'NG ' : '') + parts.status.textContent; },
    editor() { return ['title', 'body', 'tags'].map(id => parts[id].value); },
    saved() { return storage.saved === null ? null : JSON.parse(storage.saved).notes; },
  });
}
const PAUSED = 'NG Editing is paused because browser storage is unavailable.';
const OTHER_TAB = 'NG Notes changed in another tab. Copy any unsaved text, then reload this page before saving.';
const TOO_BIG = 'NG The 4 MB storage limit was reached. Download a backup before importing more notes.';
const INVALID = 'NG This backup contains an invalid or duplicate note. Nothing was imported.';
const FULL = 'NG Browser storage is full or unavailable. Your edit has not been saved. Copy the text or download a backup.';

test('保存先を取得できないタブは、あとで取得できても読み直すまで書かない', () => {
  const storage = storageWith(backup([note('a')]));
  let accesses = 0;
  const book = new Notebook(() => {
    if (++accesses === 1) throw new Error('SecurityError');
    return storage;
  });
  assert.equal(book.readOnly, true);
  assert.deepEqual(book.notes, []);
  refuses(() => book.merge([note('b')]), PAUSED.slice(3));
  assert.equal(accesses, 1);
  assert.equal(storage.writes, 0);
});

test('保存先が書き込みを受け付けるまで、一覧は直前の v1 のまま', () => {
  const original = [note('a')];
  const storage = storageWith(JSON.stringify({ format: 'memo-inbox', version: 1, notes: original }));
  const book = new Notebook(() => storage);
  const before = book.notes;
  let during;
  storage.setItem = (key, value) => { during = { key, value, snapshot: book.notes }; };
  book.merge([note('b')]);
  assert.deepEqual(during.snapshot, original);
  assert.equal(during.snapshot, before);
  assert.equal(during.key, 'memo-inbox-v1');
  assert.equal(during.value, JSON.stringify({ format: 'memo-inbox', version: 1, notes: [...original, note('b')] }, null, 2));
  assert.deepEqual(book.notes, [...original, note('b')]);
});

test('画面や書き出し側で、保存を経由せずに一覧・本文・タグを書き換えられない', () => {
  const storage = storageWith(backup([note('a')]));
  const book = new Notebook(() => storage);
  const check = () => {
    assert.throws(() => book.notes.pop(), TypeError);
    assert.throws(() => { book.notes[0].body = '別の本文'; }, TypeError);
    assert.throws(() => book.notes[0].tags.push('別のタグ'), TypeError);
    assert.equal(backup(book.notes), storage.saved);
  };
  check();
  book.save('a', { title: '題', body: '正しく保存した本文', tags: '読書' });
  check();
});

test('5,000件のままなら編集できる。5,001件目を断った後も編集を続けられる', () => {
  const storage = storageWith(backup(many(5000)));
  const book = new Notebook(() => storage);
  const edit = { title: '題', body: '追記', tags: '' };
  refuses(() => book.save(null, edit), 'A backup can contain at most 5,000 notes.');
  assert.equal(storage.writes, 0);
  assert.equal(book.notes.length, 5000);
  assert.equal(book.save('n4999', edit), 'n4999');
  assert.equal(storage.writes, 1);
  assert.equal(parseBackup(storage.saved)[4999].body, edit.body);
});

test('保存できる上限は整形後の UTF-8 で 4 MiB。1バイト超えたら前の内容を残す', () => {
  const notes = Array.from({ length: 7 }, (_, i) => note('n' + i, { body: i ? 'あ'.repeat(200000) : '' }));
  const remaining = MAX_IMPORT_BYTES - Buffer.byteLength(backup(notes));
  notes[0].body = 'あ'.repeat(Math.floor(remaining / 3)) + 'a'.repeat(remaining % 3);
  const storage = storageWith(null);
  const book = new Notebook(() => storage);
  book.merge(notes);
  assert.equal(Buffer.byteLength(storage.saved), MAX_IMPORT_BYTES);
  const { id, title, body } = notes[0];
  refuses(() => book.save(id, { title, body: body + '!', tags: '' }), TOO_BIG.slice(3));
  assert.equal(storage.writes, 1);
  assert.equal(book.notes[0].body, body);
  assert.equal(backup(book.notes), storage.saved);
});

test('画面は core と notebook を直接読み、同じ版の core を共有する', () => {
  assert.equal(appSource.match(/^\s*import\b/gm).length, imports.length);
  const files = imports.map(([, , file]) => file);
  assert.deepEqual(files.map(file => file.split('.')[0]).sort(), ['core', 'notebook']);
  const notebook = fs.readFileSync(new URL(files.find(file => file.startsWith('notebook.')), DIR), 'utf8');
  assert.deepEqual([...notebook.matchAll(namedImport)].map(([, , file]) => file), [coreFile]);
});

test('書いたメモは、保存して開き直しても残る', () => {
  const storage = storageWith(null);
  const app = open(storage);
  app.write({ title: ' 題 ', body: ' 本文\n', tags: '読書, idea' });
  assert.equal(app.parts['save-state'].textContent, 'Unsaved changes');
  assert.equal(app.save(), 'Note saved.');
  assert.equal(app.parts['save-state'].textContent, 'Saved in this browser');
  const [first] = app.saved();
  assert.deepEqual([first.title, first.body, first.tags, first.deletedAt], ['題', ' 本文\n', ['読書', 'idea'], null]);
  assert.equal(first.createdAt, first.updatedAt);

  const again = open(storage);
  again.openNote(0);
  assert.deepEqual(again.editor(), ['題', ' 本文\n', '読書, idea']);
});

test('5,000件の一覧で選ぶメモを変えても、カードとタグの選択肢を作り直さない', () => {
  const app = open(storageWith(backup(many(5000))));
  const list = app.parts['note-list'];
  const cards = [...list.children];
  const tag = app.parts['tag-filter'].options[0];
  assert.equal(cards.length, 5000);
  for (const index of [4999, 0, 2500, 2500]) {
    app.openNote(index);
    assert.equal(app.editor()[0], cards[index].children[0].textContent);
    assert.equal(list.children.length, cards.length);
    assert.ok(cards.every((card, i) => list.children[i] === card &&
      card.getAttribute('aria-current') === String(i === index)));
    assert.equal(app.parts['tag-filter'].options[0], tag);
  }
  assert.equal(app.storage.writes, 0);
});

test('未保存の編集を残したら選択も残し、同じメモを開き直したら保存済みの本文に戻す', () => {
  const app = open(storageWith(backup([note('a'), note('b')])), { answer: false });
  app.openNote(0);
  app.write({ body: '未保存' });
  app.openNote(1);
  assert.equal(app.asked, 1);
  assert.deepEqual(app.editor(), ['題 a', '未保存', '']);
  const selection = () => app.parts['note-list'].children.map(card => card.getAttribute('aria-current'));
  assert.deepEqual(selection(), ['true', 'false']);
  app.answer = true;
  app.openNote(0);
  assert.equal(app.asked, 2);
  assert.deepEqual(app.editor(), ['題 a', '本文 a', '']);
  assert.deepEqual(selection(), ['true', 'false']);
  app.openNote(1);
  assert.deepEqual(selection(), ['false', 'true']);
  assert.equal(app.storage.writes, 0);
});

test('検索、保存直後の並べ替え、ごみ箱で、今の一覧だけに選択を示す', () => {
  const app = open(storageWith(backup([note('a'), note('b'), note('c', { deletedAt: DAY })])));
  const selection = () => app.parts['note-list'].children.map(card => card.getAttribute('aria-current'));
  app.openNote(0);
  app.parts.search.value = '本文 b';
  app.parts.search.oninput();
  assert.deepEqual(selection(), ['false']);
  app.openNote(0);
  assert.deepEqual(selection(), ['true']);
  app.parts.search.value = '';
  app.parts.search.oninput();
  assert.deepEqual(selection(), ['false', 'true']);
  app.write({ body: '更新' });
  assert.equal(app.save(), 'Note saved.');
  assert.deepEqual(selection(), ['true', 'false']);
  app.openNote(1);
  assert.equal(app.editor()[0], '題 a');
  assert.deepEqual(selection(), ['false', 'true']);
  app.press('trash-tab');
  assert.deepEqual(selection(), ['false']);
  app.openNote(0);
  assert.deepEqual(selection(), ['true']);
  assert.equal(app.parts.body.disabled, true);
  app.press('restore-note');
  assert.deepEqual(selection(), []);
  app.press('inbox-tab');
  assert.deepEqual(selection(), ['false', 'false', 'false']);
  assert.equal(app.parts.body.disabled, false);
});

test('直したメモは、ID と作った日時を変えず、直した日時だけが進む', () => {
  const app = open(storageWith(backup([note('a'), note('b')])));
  app.openNote(1);
  app.write({ body: '直した本文' });
  assert.equal(app.save(), 'Note saved.');
  const { updatedAt } = app.saved()[1];
  assert.ok(updatedAt > DAY);
  assert.deepEqual(app.saved(), [note('a'), note('b', { body: '直した本文', updatedAt })]);
});

test('本文が空なら保存しない', () => {
  const app = open(storageWith(null));
  app.write({ title: '題だけ', body: ' \n' });
  assert.equal(app.save(), 'NG Write a note before saving.');
  assert.equal(app.saved(), null);
});

test('保存の前に確かめる順序。断ったら、保存済みのメモと画面の編集の両方が残る', () => {
  const heavy = Array.from({ length: 6 }, (_, i) => note(`h${i}`, { body: 'あ'.repeat(200000) }));
  const big = { title: 't'.repeat(201), body: 'あ'.repeat(200000), tags: '' };
  // 下へ行くほど理由を1つずつ減らす。先に出るのは、いつも残っている中でいちばん上の理由。
  for (const [expected, saved, edit, trouble] of [
    [PAUSED, '{broken', big, { saved: '{changed', full: true }],
    [OTHER_TAB, backup(heavy), big, { saved: backup([note('other')]), full: true }],
    [TOO_BIG, backup(heavy), big, { full: true }],
    [INVALID, backup([note('a')]), { ...big, body: '短い' }, { full: true }],
    [FULL, backup([note('a')]), { ...big, title: '題', body: '短い' }, { full: true }],
  ]) {
    const storage = storageWith(saved);
    const app = open(storage);
    app.write(edit);
    Object.assign(storage, trouble);
    const before = storage.saved;
    assert.equal(app.save(), expected);
    assert.equal(storage.saved, before, '保存済みの中身は変えない');
    assert.equal(storage.writes, 0);
    assert.deepEqual(app.editor(), [edit.title, edit.body, edit.tags], '書いた物は画面に残す');
    assert.equal(app.parts['save-state'].textContent, 'Unsaved changes');
  }
});

test('容量切れで断られても、空きができればそのまま保存できる', () => {
  const storage = storageWith(backup([note('a')]));
  const app = open(storage);
  storage.full = true;
  app.write({ body: '新しい本文' });
  assert.equal(app.save(), FULL);
  storage.full = false;
  assert.equal(app.save(), 'Note saved.');
  assert.deepEqual(app.saved().map(n => n.body), ['本文 a', '新しい本文']);
});

test('別のタブで変わったあとは、開き直すまで何も書かない', async () => {
  const storage = storageWith(backup([note('a')]));
  const app = open(storage);
  const other = open(storage);
  other.write({ body: '別のタブ' });
  assert.equal(other.save(), 'Note saved.');
  const kept = storage.saved;
  app.windowEvents.handlers.storage({ key: STORAGE_KEY });
  assert.equal(app.said(), 'NG Notes changed in another tab. Copy unsaved text and reload to use the latest version.');
  app.write({ body: 'こちらのタブ' });
  assert.equal(app.save(), OTHER_TAB);
  assert.equal(app.press('demo'), OTHER_TAB);
  assert.equal(await app.choose('backup-file', [new File([backup([note('z')])], 'b.json')]), OTHER_TAB);
  assert.equal(await app.choose('text-files', [new File(['z'], 'z.txt')]), OTHER_TAB);
  assert.equal(storage.saved, kept);
});

test('保存済みの中身が読めないときは、編集を止めて一度も書かない', async () => {
  for (const make of [() => storageWith('{broken'), () => storageWith('{"format":"memo-inbox","version":2,"notes":[]}'), () => Object.assign(storageWith(backup([note('a')])), { blocked: true })]) {
    const storage = make();
    const kept = storage.saved;
    const app = open(storage);
    assert.equal(app.parts['storage-error'].hidden, false);
    assert.match(app.parts['storage-error'].textContent, /^Saved notes could not be read\. Editing is paused/);
    for (const id of ['title', 'body', 'tags', 'save-note', 'export-backup']) assert.equal(app.parts[id].disabled, true, id);
    app.parts.body.value = '書けてしまった本文';
    assert.equal(app.save(), PAUSED);
    assert.equal(app.press('demo'), PAUSED);
    assert.equal(await app.choose('backup-file', [new File([backup([note('z')])], 'b.json')]), PAUSED);
    assert.equal(await app.choose('text-files', [new File(['z'], 'z.md')]), PAUSED);
    assert.deepEqual([storage.saved, storage.writes], [kept, 0]);
  }
});

test('保存していない編集は、捨ててよいと答えるまで残る', () => {
  const storage = storageWith(backup([note('a'), note('b')]));
  const app = open(storage, { answer: false });
  app.openNote(0);
  assert.equal(app.asked, 0, '編集が無ければ聞かない');
  app.write({ title: '題 a', body: '書きかけ' });
  const kept = storage.saved;
  const ways = [() => app.openNote(1), ...['new-note', 'trash-note', 'inbox-tab', 'trash-tab', 'demo', 'import-text', 'import-backup'].map(id => () => app.press(id))];
  for (const way of ways) way();
  assert.equal(app.asked, ways.length);
  assert.deepEqual(app.editor(), ['題 a', '書きかけ', '']);
  assert.equal(storage.saved, kept);
  assert.ok(!app.parts['text-files'].clicked && !app.parts['backup-file'].clicked);

  let warned = 0;
  app.windowEvents.handlers.beforeunload({ preventDefault() { warned += 1; } });
  assert.equal(warned, 1, 'ページを離れる前に知らせる');
  app.answer = true;
  app.openNote(1);
  assert.deepEqual(app.editor(), ['題 b', '本文 b', '']);
  app.windowEvents.handlers.beforeunload({ preventDefault() { warned += 1; } });
  assert.equal(warned, 1);
});

test('ゴミ箱へ移したメモは、本文を変えずに元へ戻せる', () => {
  const app = open(storageWith(backup([note('a', { tags: ['t'] }), note('b')])));
  app.openNote(0);
  assert.equal(app.press('trash-note'), 'Note moved to trash. You can restore it from the Trash tab.');
  const [trashed, other] = app.saved();
  assert.deepEqual(trashed, note('a', { tags: ['t'], deletedAt: trashed.updatedAt, updatedAt: trashed.updatedAt }));
  assert.deepEqual(other, note('b'));
  app.press('trash-tab');
  app.openNote(0);
  assert.equal(app.parts.body.disabled, true, 'ゴミ箱の中は直せない');
  assert.equal(app.parts['save-note'].hidden, true);
  assert.equal(app.press('restore-note'), 'Note restored to the inbox.');
  assert.deepEqual(app.saved()[0], note('a', { tags: ['t'], updatedAt: app.saved()[0].updatedAt }));
});

test('バックアップの取り込みは、いまのメモに足すだけで、食い違いは両方残す', async () => {
  const app = open(storageWith(backup([note('a'), note('b')])));
  assert.equal(await app.choose('backup-file', [new File([backup([note('a'), note('b', { body: '別の本文' }), note('c')])], 'b.json')]),
    'Restored 2 notes. Skipped 1 identical notes. Kept 1 conflicting notes as separate copies.');
  assert.deepEqual(app.saved().map(n => n.body), ['本文 a', '本文 b', '別の本文', '本文 c']);
  assert.equal(new Set(app.saved().map(n => n.id)).size, 4);
  const kept = app.storage.saved;
  assert.equal(await app.choose('backup-file', [new File(['{broken'], 'b.json')]), 'NG This file is not valid JSON.');
  assert.equal(await app.choose('backup-file', [new File([backup([note('d'), note('d')])], 'b.json')]), INVALID);
  assert.equal(await app.choose('backup-file', [new File([' '.repeat(MAX_IMPORT_BYTES + 1)], 'b.json')]), 'NG Choose a backup smaller than 4 MB.');
  assert.equal(app.storage.saved, kept);
});

test('テキストの取り込みは、1つでも読めないファイルがあれば全部をやめる', async () => {
  const app = open(storageWith(backup([note('a')])));
  assert.equal(await app.choose('text-files', [new File(['一つ目'], '日記.md'), new File([' \n'], 'empty.txt'), new File(['二つ目'], 'memo.TXT')]),
    'Imported 2 notes. Original files were not changed.');
  assert.deepEqual(app.saved().map(n => [n.title, n.body]), [['題 a', '本文 a'], ['日記', '一つ目'], ['memo', '二つ目']]);
  const kept = app.storage.saved;
  const good = new File(['読める'], 'good.txt');
  for (const [bad, message] of [
    [new File(['x'], 'photo.png'), 'NG Only UTF-8 .txt and .md files are supported.'],
    [new File(['x'.repeat(200001)], 'long.txt'), 'NG A text file exceeds 200,000 characters. Nothing was imported.'],
    [new File(['x'.repeat(MAX_IMPORT_BYTES)], 'big.txt'), 'NG Select text files totaling less than 4 MB.'],
  ]) assert.equal(await app.choose('text-files', [good, bad]), message);
  assert.match(await app.choose('text-files', [good, new File([Uint8Array.of(0x82, 0xa0)], 'sjis.txt')]), /^NG /);
  assert.equal(app.storage.saved, kept);
});

test('書き出すバックアップは、ゴミ箱も含めてそのまま読み戻せる', async () => {
  const notes = [note('a'), note('b', { deletedAt: DAY })];
  const app = open(storageWith(backup(notes)));
  app.press('export-backup');
  assert.deepEqual(parseBackup(await app.downloads[0].text()), notes);
  app.press('export-markdown');
  assert.deepEqual(new Uint8Array(await app.downloads[1].arrayBuffer()), zipBytes(exportEntries(notes)));
});

test('容量不足で断った操作は一覧も編集欄も変えず、空きができたら1回だけ反映する', async () => {
  for (const [kind, act, expected] of [
    ['trash', app => app.press('trash-note'), notes => assert.ok(notes[0].deletedAt)],
    ['restore', app => app.press('restore-note'), notes => assert.equal(notes[0].deletedAt, null)],
    ['demo', app => app.press('demo'), notes => assert.deepEqual(notes.map(n => n.id), ['a', 'demo-reading', 'demo-idea'])],
    ['backup', app => app.choose('backup-file', [new File([backup([note('b')])], 'b.json')]),
      notes => assert.deepEqual(notes, [note('a'), note('b')])],
    ['text', app => app.choose('text-files', [new File(['二つ目'], 'b.md')]),
      notes => assert.deepEqual(notes.map(n => n.body), ['本文 a', '二つ目'])],
  ]) {
    const original = backup([note('a', { deletedAt: kind === 'restore' ? DAY : null })]);
    const storage = storageWith(original);
    const app = open(storage);
    if (kind === 'restore') app.press('trash-tab');
    app.openNote(0);
    if (kind !== 'restore') app.write({ body: 'まだ保存していない編集' });
    const before = app.editor();
    const card = app.parts['note-list'].children[0];
    storage.full = true;
    assert.equal(await act(app), FULL, kind);
    assert.deepEqual([storage.saved, storage.writes], [original, 0], kind);
    assert.deepEqual(app.editor(), before, kind);
    assert.equal(app.parts['note-list'].children[0], card, kind);
    app.press('export-backup');
    assert.equal(await app.downloads[0].text(), original, kind);
    storage.full = false;
    assert.doesNotMatch(await act(app), /^NG /, kind);
    assert.equal(storage.writes, 1, kind);
    expected(app.saved());
    app.press('export-backup');
    assert.equal(await app.downloads[1].text(), storage.saved, kind);
  }
});

test('比較には読み込んだ文字列をそのまま使い、保存するたびに基準を移す', async () => {
  const original = backup([note('a')]);
  const storage = storageWith(original + '\n');
  const app = open(storage);
  app.openNote(0);
  app.write({ body: '一度目' });
  storage.saved = original; // 同じメモでも、タブを開いたときとは違う
  assert.equal(app.save(), OTHER_TAB);
  assert.equal(storage.writes, 0);
  storage.saved += '\n';
  assert.equal(app.save(), 'Note saved.');
  app.write({ body: '二度目' });
  assert.equal(app.save(), 'Note saved.');
  assert.equal(storage.writes, 2);
  storage.saved = null;
  app.windowEvents.handlers.storage({ key: null });
  assert.match(app.said(), /^NG Notes changed in another tab/);
  app.write({ body: '三度目' });
  assert.equal(app.save(), OTHER_TAB);
  assert.equal(storage.saved, null);
  assert.deepEqual(app.editor(), ['題 a', '三度目', '']);
  app.press('export-backup');
  assert.equal(parseBackup(await app.downloads[0].text())[0].body, '二度目');
});

test('ファイルを読んでいる間の同じタブの保存を残し、別タブでの保存は上書きしない', async () => {
  for (const otherTab of [false, true]) {
    for (const field of ['backup-file', 'text-files']) {
      const storage = storageWith(null);
      const app = open(storage);
      const writer = otherTab ? open(storage) : app;
      const pending = Promise.withResolvers();
      const file = { name: 'b.txt', size: 10, text: () => pending.promise, arrayBuffer: () => pending.promise };
      const importing = app.choose(field, [file]);
      writer.write({ body: '読込中の保存' });
      assert.equal(writer.save(), 'Note saved.');
      const kept = storage.saved;
      pending.resolve(field === 'backup-file' ? backup([note('b')]) : new TextEncoder().encode('本文 b'));
      const result = await importing;
      if (otherTab) {
        assert.equal(result, OTHER_TAB);
        assert.deepEqual([storage.saved, storage.writes], [kept, 1]);
      } else {
        assert.doesNotMatch(result, /^NG /);
        assert.deepEqual(app.saved().map(n => n.body), ['読込中の保存', '本文 b']);
        assert.equal(storage.writes, 2);
      }
    }
  }
});
