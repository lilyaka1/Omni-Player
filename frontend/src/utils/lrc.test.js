import assert from 'node:assert/strict';
import test from 'node:test';
import { parseLrc } from './lrc.js';

test('parses metadata and timestamped lyric lines', () => {
  const result = parseLrc(
    '[ti:Apple Pie]\n[ar:Travis Scott]\n[00:15.61] First line\n[00:19.610] Second line',
  );

  assert.deepEqual(result.metadata, { ti: 'Apple Pie', ar: 'Travis Scott' });
  assert.deepEqual(result.lines, [
    { time: 15.61, text: 'First line' },
    { time: 19.61, text: 'Second line' },
  ]);
});

test('supports offsets, repeated timestamps, and out-of-order lines', () => {
  const result = parseLrc(
    '[offset:500]\n[00:02.00][00:01.50] Later and earlier\n[00:00.25] First',
  );

  assert.deepEqual(result.lines, [
    { time: 0.75, text: 'First' },
    { time: 2, text: 'Later and earlier' },
    { time: 2.5, text: 'Later and earlier' },
  ]);
});
