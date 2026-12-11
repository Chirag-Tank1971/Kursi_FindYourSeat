/**
 * Which languages and formats a film would play in at an Indian cinema,
 * worked out from its TMDB details (original language, genres, runtime,
 * budget). Kursi's screenings are simulated, but the options follow how films
 * are actually released here:
 *
 * - A film always plays in its original language.
 * - English films are dubbed in Hindi; big ones also in Tamil and Telugu.
 * - Tamil, Telugu, Kannada and Malayalam films get a Hindi dub; big ones go
 *   "pan-India" in all four South Indian languages.
 * - Other Indian-language films play in their own language only.
 * - Foreign-language films play in the original, plus English and Hindi.
 * - 2D always; 3D for animation, science fiction, fantasy and adventure;
 *   IMAX for large-scale action, adventure and science fiction; 4DX (moving
 *   seats) for action, adventure, science fiction and horror.
 *
 * Plain data in, plain data out: unit-tested with Node (release-options.test.ts).
 */

export type ReleaseInfo = {
  /** TMDB original_language, an ISO 639-1 code such as "en" or "te". */
  language: string | null;
  genres: string[];
  runtime?: number | null;
  budget?: number | null;
};

export type Format = '2D' | '3D' | 'IMAX' | '4DX';
export type ReleaseOptions = { languages: string[]; original: string | null; formats: Format[] };

export const LANGUAGE_NAMES: Record<string, string> = {
  en: 'English', hi: 'Hindi', ta: 'Tamil', te: 'Telugu', kn: 'Kannada', ml: 'Malayalam',
  mr: 'Marathi', bn: 'Bengali', pa: 'Punjabi', gu: 'Gujarati', or: 'Odia',
  ko: 'Korean', ja: 'Japanese', zh: 'Mandarin', cn: 'Cantonese', es: 'Spanish', fr: 'French',
  de: 'German', it: 'Italian', pt: 'Portuguese', ru: 'Russian', th: 'Thai', id: 'Indonesian', tr: 'Turkish',
};
/** Every format any film can have, in the order they are shown. */
export const FORMATS: Format[] = ['2D', '3D', 'IMAX', '4DX'];
/** When a film's details can't be loaded. */
export const FALLBACK: ReleaseOptions = { languages: ['English', 'Hindi'], original: null, formats: ['2D', '3D'] };

const SOUTH = ['ta', 'te', 'kn', 'ml'];
const OTHER_INDIAN = ['mr', 'bn', 'pa', 'gu', 'or'];
const SPECTACLE = ['Action', 'Adventure', 'Science Fiction', 'Fantasy', 'Animation'];

export function releaseOptions(film: ReleaseInfo): ReleaseOptions {
  const code = film.language ?? '';
  const original = LANGUAGE_NAMES[code] ?? null;
  const has = (...genres: string[]) => genres.some(genre => film.genres.includes(genre));
  // A wide release: a spectacle genre, or a big budget.
  const big = has(...SPECTACLE) || (film.budget ?? 0) >= 50_000_000;

  let codes: string[];
  if (code === 'en') codes = big ? ['en', 'hi', 'ta', 'te'] : ['en', 'hi'];
  else if (code === 'hi') codes = big ? ['hi', 'ta', 'te'] : ['hi'];
  else if (SOUTH.includes(code)) codes = big ? [code, 'hi', ...SOUTH.filter(other => other !== code)] : [code, 'hi'];
  else if (OTHER_INDIAN.includes(code)) codes = [code];
  else if (original) codes = [code, 'en', 'hi'];
  else return { ...FALLBACK, formats: formatsFor(film, has) };

  return { languages: codes.map(item => LANGUAGE_NAMES[item]!), original, formats: formatsFor(film, has) };
}

function formatsFor(film: ReleaseInfo, has: (...genres: string[]) => boolean): Format[] {
  const formats: Format[] = ['2D'];
  if (has('Animation', 'Science Fiction', 'Fantasy', 'Adventure')) formats.push('3D');
  // IMAX is for scale: the genre and either a long running time or a big budget.
  if (has('Action', 'Adventure', 'Science Fiction') && ((film.runtime ?? 0) >= 120 || (film.budget ?? 0) >= 80_000_000)) formats.push('IMAX');
  if (has('Action', 'Adventure', 'Science Fiction', 'Horror')) formats.push('4DX');
  return formats;
}

/** One line under each format, so the choice means something. */
export const FORMAT_NOTES: Record<Format, string> = {
  '2D': 'Standard screen',
  '3D': 'Glasses at the door',
  IMAX: 'Floor-to-ceiling screen',
  '4DX': 'Seats that move with the film',
};
