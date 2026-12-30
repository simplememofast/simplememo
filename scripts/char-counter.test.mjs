/**
 * 文字数を数える欄（js/char-counter.js）が、読む人の見た目どおりに数えることを確かめる。
 * 数え方は、欄のすぐ下にも書いてある。変えるときは両方を直す。
 *
 * 実行: node --test scripts/char-counter.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';

const { count } = createRequire(import.meta.url)('../js/char-counter.js');
const source = await readFile(new URL('../js/char-counter.js', import.meta.url), 'utf8');

test('文字数は、半角・全角の空白と改行を除く。含めた数は別に出す', () => {
  assert.deepEqual(count('今日は 雨\n傘を　持つ'), { main: 8, all: 11, lines: 2, sheets: 1 });
});

test('空のとき、行数と原稿用紙は 0', () => {
  assert.deepEqual(count(''), { main: 0, all: 0, lines: 0, sheets: 0 });
});

test('絵文字・濁点の分かれた文字・国旗は、見た目の1文字を1と数える', () => {
  assert.equal(count('👨‍👩‍👧').main, 1);
  assert.equal(count('🇯🇵').main, 1);
  assert.equal(count('か\u3099').main, 1);
  assert.equal(count('𠮷野家').main, 3);
});

test('Windows の改行も1つの改行として数える', () => {
  assert.deepEqual(count('一\r\n二\r三'), { main: 3, all: 5, lines: 3, sheets: 1 });
});

test('原稿用紙は400字ごとに1枚。401字で2枚になり、改行は数に入れない', () => {
  assert.equal(count('あ'.repeat(400)).sheets, 1);
  assert.equal(count('あ'.repeat(400) + '\n').sheets, 1);
  assert.equal(count('あ'.repeat(401)).sheets, 2);
});

function counterWith(intl) {
  const module = { exports: {} };
  runInNewContext(source, { Intl: intl, module });
  return value => ({ ...module.exports.count(value) });
}

// 高速化前と同じく、空白や改行を取り除いた結果ごとに分割して照合する。
const segmenter = new Intl.Segmenter('ja', { granularity: 'grapheme' });
function reference(value, useSegmenter = true) {
  const text = String(value).replace(/\r\n?/g, '\n');
  const length = s => Array.from(useSegmenter ? segmenter.segment(s) : s).length;
  return {
    main: length(text.replace(/\s/g, '')),
    all: length(text),
    lines: text ? text.split('\n').length : 0,
    sheets: Math.ceil(length(text.replace(/\n/g, '')) / 400),
  };
}

test('一般的な和文・英文は分割を省き、対象範囲の全文字で従来の数と一致する', () => {
  const fast = counterWith({ Segmenter: class { segment() { assert.fail('分割が呼ばれた'); } } });
  const ranges = [[0x20, 0x7e], [0x3000, 0x301f], [0x3041, 0x3096], [0x309d, 0x30ff], [0x4e00, 0x9fff], [0xff01, 0xff5e]];
  const alphabet = ranges.map(([a, b]) => Array.from({ length: b - a + 1 }, (_, i) => String.fromCharCode(a + i)).join('')).join('');
  for (const text of [alphabet, '\t\r\n \r　\n', '会議のメモ。「ガイド」\t12:00 ＡＢＣ！\n'.repeat(100)]) {
    assert.deepEqual(fast(text), reference(text));
  }
});

const cases = [
  '', '\r\n\r\n\r', ' \t　\n', '\v\f\u00a0\u0085\u1680\u2002\u2028\u2029\u202f\u205f\ufeff',
  'が か\u3099 ぱ は\u309a カ\u3099 ｶﾞ ﾊﾟ 漢\u302a 𠮷 葛\u{e0100}',
  '👩🏽‍💻 Aか\u3099🇯🇵  \n', '1\ufe0f\u20e3', 'e\u0301', '각', 'क्ष', '\ud800x\udfff',
  'あ'.repeat(400) + '\r\n　', '字'.repeat(50000) + 'か\u3099',
];
for (const gap of [' ', '　', '\t', '\n', '\r\n', '\u00a0']) {
  // 空白や改行で分かれていた2文字が、除去後は1文字になる場合。原稿用紙の境界も確認する。
  for (const [left, right] of [['か', '\u3099'], ['ﾊ', 'ﾟ'], ['🇯', '🇵'], ['👩‍', '💻'], ['\ud83d', '\ude00']]) {
    cases.push('あ'.repeat(399) + left + gap + right);
  }
}

test('結合文字・異体字・絵文字・空白を除くとつながる文字を従来どおり数える', () => {
  for (const value of cases) assert.deepEqual(count(value), reference(value));
});

test('Intl または Segmenter が無い環境では、従来どおりコードポイントを数える', () => {
  for (const intl of [undefined, {}]) {
    const fallback = counterWith(intl);
    for (const value of cases) assert.deepEqual(fallback(value), reference(value, false));
  }
});

test('長い和文の途中に絵文字や結合文字があっても、連続部分の両端を正しく分割する', () => {
  const run = '来週の会議で確認。　\r\n次の予定を記録 123'.repeat(80);
  const inputs = [
    '👩🏾‍💻' + run, run + '📔', run + '🇯🇵' + run, run + '𠮷' + run,
    '\u0600' + run + '\u0301', run + '1\ufe0f\u20e3', run + 'か\n\u3099' + run,
    '✍️' + 'あ'.repeat(398) + 'a\u0301', 'a'.repeat(399) + 'a\u0301\n\t\u0301',
    run + '\ud83d\n\ude00' + run, run + '👩\u200d \n💻' + run,
    'a'.repeat(4000) + '🪼'.repeat(80) + run,
  ];
  const fallback = counterWith({});
  for (const value of inputs) {
    assert.deepEqual(count(value), reference(value));
    assert.deepEqual(fallback(value), reference(value, false));
  }
});

test('長い和文の末尾に絵文字が1つあっても本文全体を分割しない', () => {
  const sizes = [];
  const measured = counterWith({ Segmenter: class {
    segment(text) { sizes.push(text.length); return segmenter.segment(text); }
  } });
  const value = 'あ'.repeat(2000) + '🙂';
  assert.deepEqual(measured(value), reference(value));
  assert.ok(sizes.length > 0 && sizes.every(n => n < 20));
});
