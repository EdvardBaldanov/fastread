import type { WordToken } from '../types';

const LETTER_OR_DIGIT_RE = /[\p{L}\p{N}]/u;
const SENTENCE_END_RE = /[.!?…]["'»”)\]]*$/;
const CLAUSE_END_RE = /[,;:—–-]["'»”)\]]*$/;

/**
 * Calculates the Optimal Recognition Point (ORP) index for a word.
 * Matches classic Spritz/RSVP rules:
 * 1 char -> 0, 2-5 -> 1, 6-9 -> 2 ("взрослый" -> "р"), 10-13 -> 3, 14+ -> 4.
 * Leading punctuation (quotes, brackets) is skipped so a real letter is highlighted.
 */
export function calculateOrpIndex(word: string): number {
  const chars = Array.from(word);
  if (chars.length <= 1) return 0;

  let start = 0;
  while (start < chars.length && !LETTER_OR_DIGIT_RE.test(chars[start])) {
    start++;
  }

  let end = chars.length - 1;
  while (end > start && !LETTER_OR_DIGIT_RE.test(chars[end])) {
    end--;
  }

  // Fallback if word consists purely of punctuation/symbols
  if (start >= chars.length) {
    return Math.floor(chars.length / 2);
  }

  const coreLen = end - start + 1;
  let offset: number;
  if (coreLen <= 1) offset = 0;
  else if (coreLen <= 5) offset = 1;
  else if (coreLen <= 9) offset = 2;
  else if (coreLen <= 13) offset = 3;
  else offset = 4;

  return Math.min(start + offset, chars.length - 1);
}

export function createWordToken(raw: string, isParagraphEnd: boolean): WordToken {
  const chars = Array.from(raw);
  const orpIdx = calculateOrpIndex(raw);
  return {
    raw,
    left: chars.slice(0, orpIdx).join(''),
    orp: chars[orpIdx] ?? '',
    right: chars.slice(orpIdx + 1).join(''),
    isSentenceEnd: SENTENCE_END_RE.test(raw),
    isClauseEnd: CLAUSE_END_RE.test(raw),
    isParagraphEnd,
  };
}

/**
 * Splits raw text into an array of RSVP WordTokens while preserving paragraph boundaries.
 */
export function tokenizeText(text: string): WordToken[] {
  const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
  if (!normalized) return [];

  const paragraphs = normalized.split(/\n+/).map((p) => p.trim()).filter(Boolean);
  const tokens: WordToken[] = [];

  for (const paragraph of paragraphs) {
    const rawWords = paragraph.split(/\s+/).filter(Boolean);
    const expanded: string[] = [];

    for (const w of rawWords) {
      // Split overly long hyphenated compounds (>18 chars) so they fit mobile screens
      if (w.length > 18 && w.includes('-')) {
        const parts = w.split('-').filter(Boolean);
        parts.forEach((part, idx) => {
          expanded.push(idx < parts.length - 1 ? `${part}-` : part);
        });
      } else {
        expanded.push(w);
      }
    }

    expanded.forEach((word, idx) => {
      tokens.push(createWordToken(word, idx === expanded.length - 1));
    });
  }

  return tokens;
}

/**
 * Computes display duration for a single word in milliseconds.
 */
export function getWordDelayMs(
  token: WordToken,
  wpm: number,
  punctuationPause: boolean
): number {
  const safeWpm = Math.max(50, Math.min(2000, wpm));
  const baseMs = 60000 / safeWpm;

  if (!punctuationPause) {
    return baseMs;
  }

  let multiplier = 1;
  if (token.isParagraphEnd) {
    multiplier = 1.75;
  } else if (token.isSentenceEnd) {
    multiplier = 1.5;
  } else if (token.isClauseEnd) {
    multiplier = 1.25;
  }

  if (token.raw.length >= 11) {
    multiplier = Math.max(multiplier, 1.15);
  }

  return baseMs * multiplier;
}

/**
 * Finds the start index of the current or previous sentence for quick rewind.
 */
export function findPreviousSentenceStart(
  tokens: WordToken[],
  currentIndex: number
): number {
  if (tokens.length === 0 || currentIndex <= 0) return 0;

  // Start at currentIndex - 1: if inside a sentence, jumps to its start;
  // if already at sentence start, jumps to the previous sentence start.
  let idx = Math.max(0, currentIndex - 1);
  while (idx > 0) {
    if (tokens[idx - 1].isSentenceEnd || tokens[idx - 1].isParagraphEnd) {
      return idx;
    }
    idx--;
  }
  return 0;
}

export function formatRemainingTime(wordsLeft: number, wpm: number): string {
  if (wordsLeft <= 0) return '0 сек';
  const totalSeconds = Math.ceil((wordsLeft / Math.max(50, wpm)) * 60);
  if (totalSeconds < 60) {
    return `${totalSeconds} сек`;
  }
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes < 60) {
    return seconds > 0 ? `${minutes} мин ${seconds} сек` : `${minutes} мин`;
  }
  const hours = Math.floor(minutes / 60);
  const remMin = minutes % 60;
  return `${hours} ч ${remMin} мин`;
}
