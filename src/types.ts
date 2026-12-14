export type ReaderTheme = 'dark' | 'light' | 'sepia';
export type ReaderFont = 'serif' | 'sans' | 'mono';
export type BookSourceType = 'text' | 'txt' | 'fb2' | 'epub' | 'mobi' | 'docx';
export type VolumeKeysMode = 'speed' | 'pause' | 'off';

export interface ReaderSettings {
  wpm: number;
  theme: ReaderTheme;
  font: ReaderFont;
  fontSize: number;
  orpColor: string;
  showGuides: boolean;
  punctuationPause: boolean;
  volumeKeysMode: VolumeKeysMode;
  hideStatusBar: boolean;
}

export interface WordToken {
  raw: string;
  left: string;
  orp: string;
  right: string;
  isSentenceEnd: boolean;
  isClauseEnd: boolean;
  isParagraphEnd: boolean;
}

export interface BookChapter {
  title: string;
  wordIndex: number;
}

export interface BookItem {
  id: string;
  title: string;
  author?: string;
  fileName?: string;
  sourceType: BookSourceType;
  content: string;
  wordCount: number;
  currentIndex: number;
  chapters?: BookChapter[];
  coverDataUrl?: string;
  createdAt: number;
  updatedAt: number;
}

export interface ParsedBook {
  title: string;
  author?: string;
  fileName?: string;
  sourceType: BookSourceType;
  content: string;
  chapters?: BookChapter[];
  coverDataUrl?: string;
}

export interface FolderBookEntry {
  uri: string;
  name: string;
  size: number;
  lastModified: number;
  relativePath: string;
}

export interface FolderBookMeta {
  cacheKey: string;
  title?: string;
  author?: string;
  coverDataUrl?: string;
}

export const DEFAULT_SETTINGS: ReaderSettings = {
  wpm: 300,
  theme: 'dark',
  font: 'serif',
  fontSize: 44,
  orpColor: '#ef4444',
  showGuides: true,
  punctuationPause: true,
  volumeKeysMode: 'speed',
  hideStatusBar: false,
};

export const MIN_WPM = 100;
export const MAX_WPM = 1200;
