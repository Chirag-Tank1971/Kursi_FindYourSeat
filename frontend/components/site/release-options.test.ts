import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FALLBACK, releaseOptions } from './release-options.ts';

test('a big English action film: dubbed for the south, every format', () => {
  const film = releaseOptions({ language: 'en', genres: ['Action', 'Adventure', 'Science Fiction'], runtime: 141 });
  assert.deepEqual(film.languages, ['English', 'Hindi', 'Tamil', 'Telugu']);
  assert.equal(film.original, 'English');
  assert.deepEqual(film.formats, ['2D', '3D', 'IMAX', '4DX']);
});

test('an English horror film: English and Hindi, 2D and 4DX only', () => {
  const film = releaseOptions({ language: 'en', genres: ['Horror', 'Thriller'], runtime: 104 });
  assert.deepEqual(film.languages, ['English', 'Hindi']);
  assert.deepEqual(film.formats, ['2D', '4DX']);
});

test('an English drama: no 3D, IMAX or 4DX', () => {
  assert.deepEqual(releaseOptions({ language: 'en', genres: ['Drama', 'Romance'] }).formats, ['2D']);
});

test('a big Telugu film goes pan-India; a small one gets a Hindi dub', () => {
  assert.deepEqual(releaseOptions({ language: 'te', genres: ['Action'] }).languages, ['Telugu', 'Hindi', 'Tamil', 'Kannada', 'Malayalam']);
  assert.deepEqual(releaseOptions({ language: 'te', genres: ['Drama'] }).languages, ['Telugu', 'Hindi']);
});

test('a Hindi drama plays in Hindi only; a Marathi film in Marathi only', () => {
  assert.deepEqual(releaseOptions({ language: 'hi', genres: ['Drama'] }).languages, ['Hindi']);
  assert.deepEqual(releaseOptions({ language: 'mr', genres: ['Action'] }).languages, ['Marathi']);
});

test('a big budget counts as a wide release even without a spectacle genre', () => {
  assert.deepEqual(releaseOptions({ language: 'hi', genres: ['Drama'], budget: 60_000_000 }).languages, ['Hindi', 'Tamil', 'Telugu']);
});

test('IMAX needs scale: a short action film does not get it', () => {
  assert.ok(!releaseOptions({ language: 'en', genres: ['Action'], runtime: 95 }).formats.includes('IMAX'));
  assert.ok(releaseOptions({ language: 'en', genres: ['Action'], runtime: 95, budget: 150_000_000 }).formats.includes('IMAX'));
});

test('a Japanese anime: original, English and Hindi, in 3D', () => {
  const film = releaseOptions({ language: 'ja', genres: ['Animation', 'Fantasy'] });
  assert.deepEqual(film.languages, ['Japanese', 'English', 'Hindi']);
  assert.ok(film.formats.includes('3D'));
});

test('an unknown language falls back to English and Hindi', () => {
  const film = releaseOptions({ language: 'xx', genres: [] });
  assert.deepEqual(film.languages, FALLBACK.languages);
  assert.equal(film.original, null);
});
