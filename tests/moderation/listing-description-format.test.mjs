import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';

const root = process.env.FAM_TEST_ROOT || process.cwd();
const html = readFileSync(resolve(root, 'index.html'), 'utf8');
const start = html.indexOf('  function normalizeDescriptionForEditor(');
const end = html.indexOf('  function makeDescriptionTemplate(', start);
assert.ok(start >= 0 && end > start, 'description formatter boundaries must exist');
const normalize = runInNewContext('(' + html.slice(start, end).trim() + ')');

test('decimal commas remain inside numbers in listing descriptions', () => {
  assert.equal(normalize('цена 3,14 руб'), 'Цена 3,14 руб.');
  assert.equal(normalize('масса 0,5 кг'), 'Масса 0,5 кг.');
  assert.equal(normalize('размеры 12,25 и 8,5'), 'Размеры 12,25 и 8,5.');
});
test('ordinary punctuation and line formatting still work', () => {
  assert.equal(normalize('книга,ручка!'), 'Книга, ручка!');
  assert.equal(normalize('первая строка\r\nвторая строка'), 'Первая строка.\nВторая строка.');
});
