import { describe, expect, it } from 'vitest';
import {
  calculateOrpIndex,
  createWordToken,
  findPreviousSentenceStart,
  formatRemainingTime,
  getWordDelayMs,
  tokenizeText,
} from '../rsvp';

describe('RSVP ORP engine', () => {
  it('highlights the exact ORP letter matching Spritz rules (взрослый -> р)', () => {
    const token = createWordToken('взрослый', false);
    expect(token.left).toBe('вз');
    expect(token.orp).toBe('р');
    expect(token.right).toBe('ослый');
  });

  it('skips leading quotes and punctuation when calculating ORP', () => {
    const token = createWordToken('«взрослый»!', false);
    expect(token.left).toBe('«вз');
    expect(token.orp).toBe('р');
    expect(token.right).toBe('ослый»!');
  });

  it('handles short and very long words properly', () => {
    expect(calculateOrpIndex('я')).toBe(0);
    expect(calculateOrpIndex('дом')).toBe(1);
    expect(calculateOrpIndex('приложение')).toBe(3);
    expect(calculateOrpIndex('достопримечательность')).toBe(4);
  });

  it('tokenizes multi-paragraph text and marks sentence/paragraph endings', () => {
    const tokens = tokenizeText('Привет, мир!\n\nВторой абзац.');
    expect(tokens.map((t) => t.raw)).toEqual(['Привет,', 'мир!', 'Второй', 'абзац.']);
    expect(tokens[0].isClauseEnd).toBe(true);
    expect(tokens[1].isSentenceEnd).toBe(true);
    expect(tokens[1].isParagraphEnd).toBe(true);
    expect(tokens[3].isParagraphEnd).toBe(true);
  });

  it('computes accurate delays with and without punctuation pauses', () => {
    const plain = createWordToken('слово', false);
    const sentenceEnd = createWordToken('слово.', false);

    expect(getWordDelayMs(plain, 600, false)).toBe(100);
    expect(getWordDelayMs(sentenceEnd, 600, false)).toBe(100);
    expect(getWordDelayMs(sentenceEnd, 600, true)).toBe(150);
  });

  it('rewinds to previous sentence start', () => {
    const tokens = tokenizeText('Первое предложение. Второе предложение. Третье.');
    // Index 3 is "предложение." -> should rewind to index 2 ("Второе")
    expect(findPreviousSentenceStart(tokens, 3)).toBe(2);
    // Index 2 is "Второе" -> should rewind to index 0 ("Первое")
    expect(findPreviousSentenceStart(tokens, 2)).toBe(0);
  });

  it('formats remaining reading time', () => {
    expect(formatRemainingTime(0, 300)).toBe('0 сек');
    expect(formatRemainingTime(150, 300)).toBe('30 сек');
    expect(formatRemainingTime(600, 300)).toBe('2 мин');
  });
});
