import assert from 'node:assert/strict';
import { test } from 'node:test';
import { matchesFilm } from './film-search.ts';

test('an empty search matches every film', () => {
  assert.ok(matchesFilm('Godzilla Minus Zero', ''));
  assert.ok(matchesFilm('Godzilla Minus Zero', '   '));
});

test('capitals, word order and unfinished words do not matter', () => {
  assert.ok(matchesFilm('Godzilla Minus Zero', 'GODZ'));
  assert.ok(matchesFilm('Godzilla Minus Zero', 'zero god'));
});

test('punctuation, accents and spacing do not matter', () => {
  assert.ok(matchesFilm('Spider-Man: Brand New Day', 'spiderman'));
  assert.ok(matchesFilm('Spider-Man: Brand New Day', 'spider man'));
  assert.ok(matchesFilm('Amélie', 'amelie'));
  assert.ok(matchesFilm("Ocean's Eleven", 'oceans'));
});

test('a short search matches the start of a word, not its middle', () => {
  assert.ok(!matchesFilm('Focker In-Law', 'oc'));
  assert.ok(matchesFilm('Focker In-Law', 'la'));
});

test('a film missing one of the words does not match', () => {
  assert.ok(!matchesFilm('Godzilla Minus Zero', 'godzilla kong'));
});
