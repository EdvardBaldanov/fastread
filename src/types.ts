export type ReaderTheme = 'dark' | 'light' | 'sepia' | 'dark-sepia';
export type ReaderFont = 'serif' | 'sans' | 'mono';
export type BookSourceType = 'text' | 'txt' | 'fb2' | 'epub' | 'mobi' | 'docx';
export type VolumeKeysMode = 'speed' | 'pause' | 'off';
export type SortField = 'recent' | 'title' | 'author';
export type SortDirection = 'asc' | 'desc';

export interface ReaderSettings {
  wpm: number;
  theme: ReaderTheme;
  font: ReaderFont;
  fontSize: number;
  orpColor: string;
  showGuides: boolean;
  showContextLines: boolean;
  punctuationPause: boolean;
  volumeKeysMode: VolumeKeysMode;
  hideStatusBar: boolean;
  /** null = system/auto brightness, 0.01..1.0 = manual reader brightness */
  brightness: number | null;
}

export interface WebDavServer {
  id: string;
  name: string;
  url: string;
  username: string;
  password: string;
  allowSelfSigned?: boolean;
}

export interface WebDavEntry {
  name: string;
  url: string;
  isDir: boolean;
  size: number;
  lastModified: number;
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
  showContextLines: true,
  punctuationPause: true,
  volumeKeysMode: 'speed',
  hideStatusBar: false,
  brightness: null,
};

export const MIN_WPM = 100;
export const MAX_WPM = 1200;
