/**
 * 文字数を数える欄（js/char-counter.js）が、読む人の見た目どおりに数えることを確かめる。
 * 数え方は、欄のすぐ下にも書いてある。変えるときは両方を直す。
 *
 * 実行: node --test scripts/char-counter.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const { count } = createRequire(import.meta.url)('../js/char-counter.js');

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
