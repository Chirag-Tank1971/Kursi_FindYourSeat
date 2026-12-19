/**
 * Film search by title, forgiving about how people type: capitals, accents and
 * punctuation don't matter, words can be in any order and unfinished, and
 * "spiderman" finds "Spider-Man". Unit-tested in film-search.test.ts.
 */
const plain = (text: string) =>
  text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/&/g, ' and ').replace(/['’]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

export function matchesFilm(title: string, query: string): boolean {
  const wanted = plain(query);
  if (!wanted) return true;
  const name = plain(title);
  const words = name.split(' ');
  // Every typed word starts a word of the title...
  if (wanted.split(' ').every(part => words.some(word => word.startsWith(part)))) return true;
  // ...or the whole thing matches once spaces are ignored.
  const joined = wanted.replace(/ /g, '');
  return joined.length >= 3 && name.replace(/ /g, '').includes(joined);
}
