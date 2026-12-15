import {
  DEFAULT_SETTINGS,
  type BookItem,
  type FolderBookMeta,
  type ParsedBook,
  type ReaderSettings,
  type SortDirection,
  type SortField,
  type WebDavServer,
} from '../types';
import { tokenizeText } from './rsvp';

const DB_NAME = 'fastread_db';
const DB_VERSION = 2;
const STORE_BOOKS = 'books';
const STORE_FOLDER_META = 'folder_meta';
const SETTINGS_KEY = 'fastread_settings_v1';
const SEEDED_KEY = 'fastread_seeded_v1';
const WEBDAV_SERVERS_KEY = 'fastread_webdav_servers_v1';
const SORT_PREFS_KEY = 'fastread_sort_prefs_v1';

const DEMO_BOOK_CONTENT = `Добро пожаловать в FastRead — приложение для скорочтения методом RSVP.

В обычном чтении глаза постоянно совершают короткие скачки по строкам — саккады. Именно на перемещение взгляда уходит большая часть времени.

Здесь каждое слово появляется строго в одной точке экрана. Красная буква находится в оптимальной точке распознавания — примерно на трети длины слова. Вам не нужно двигать глазами: просто расслабьте взгляд, смотрите на красную букву и позвольте мозгу считывать смысл напрямую.

Попробуйте прямо сейчас увеличить скорость до 400 или 600 слов в минуту. Тап по центру экрана ставит чтение на паузу, свайп влево или вправо перематывает слова, а в библиотеке можно загружать свои книги в форматах TXT, FB2 и EPUB или вставлять любой текст из буфера обмена.`;

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_BOOKS)) {
        const store = db.createObjectStore(STORE_BOOKS, { keyPath: 'id' });
        store.createIndex('updatedAt', 'updatedAt', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_FOLDER_META)) {
        db.createObjectStore(STORE_FOLDER_META, { keyPath: 'cacheKey' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export function loadSettings(): ReaderSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    return { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(settings: ReaderSettings): void {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage quota errors
  }
}

export async function listBooks(): Promise<BookItem[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_BOOKS, 'readonly');
    const req = tx.objectStore(STORE_BOOKS).getAll();
    req.onsuccess = () => {
      const items = (req.result as BookItem[]).sort(
        (a, b) => b.updatedAt - a.updatedAt
      );
      resolve(items);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function addBook(parsed: ParsedBook): Promise<BookItem> {
  const tokens = tokenizeText(parsed.content);
  if (tokens.length === 0) {
    throw new Error('Текст не содержит слов для чтения');
  }

  const now = Date.now();
  const item: BookItem = {
    id: crypto.randomUUID ? crypto.randomUUID() : `book-${now}-${Math.random().toString(36).slice(2)}`,
    title: parsed.title.trim() || 'Без названия',
    author: parsed.author?.trim() || undefined,
    fileName: parsed.fileName?.trim() || undefined,
    sourceType: parsed.sourceType,
    content: parsed.content,
    wordCount: tokens.length,
    currentIndex: 0,
    chapters: parsed.chapters,
    coverDataUrl: parsed.coverDataUrl,
    createdAt: now,
    updatedAt: now,
  };

  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_BOOKS, 'readwrite');
    tx.objectStore(STORE_BOOKS).put(item);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });

  return item;
}

export async function updateBookProgress(
  id: string,
  currentIndex: number
): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_BOOKS, 'readwrite');
    const store = tx.objectStore(STORE_BOOKS);
    const getReq = store.get(id);
    getReq.onsuccess = () => {
      const existing = getReq.result as BookItem | undefined;
      if (!existing) return;
      existing.currentIndex = Math.max(0, Math.min(currentIndex, existing.wordCount - 1));
      existing.updatedAt = Date.now();
      store.put(existing);
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function deleteBook(id: string): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_BOOKS, 'readwrite');
    tx.objectStore(STORE_BOOKS).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function loadAllFolderMeta(): Promise<Record<string, FolderBookMeta>> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_FOLDER_META, 'readonly');
    const req = tx.objectStore(STORE_FOLDER_META).getAll();
    req.onsuccess = () => {
      const map: Record<string, FolderBookMeta> = {};
      for (const item of req.result as FolderBookMeta[]) {
        map[item.cacheKey] = item;
      }
      resolve(map);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function saveFolderMeta(meta: FolderBookMeta): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_FOLDER_META, 'readwrite');
    tx.objectStore(STORE_FOLDER_META).put(meta);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function seedDemoBookIfNeeded(): Promise<BookItem[]> {
  const existing = await listBooks();
  if (existing.length > 0 || localStorage.getItem(SEEDED_KEY)) {
    return existing;
  }

  localStorage.setItem(SEEDED_KEY, '1');
  const demo = await addBook({
    title: 'Как работает скорочтение RSVP',
    author: 'FastRead',
    sourceType: 'text',
    content: DEMO_BOOK_CONTENT,
  });
  return [demo];
}

export function loadWebDavServers(): WebDavServer[] {
  try {
    const raw = localStorage.getItem(WEBDAV_SERVERS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveWebDavServers(servers: WebDavServer[]): void {
  try {
    localStorage.setItem(WEBDAV_SERVERS_KEY, JSON.stringify(servers));
  } catch {
    // Ignore
  }
}

export interface SortPrefs {
  field: SortField;
  direction: SortDirection;
}

export function loadSortPrefs(): SortPrefs {
  try {
    const raw = localStorage.getItem(SORT_PREFS_KEY);
    if (!raw) return { field: 'recent', direction: 'desc' };
    const parsed = JSON.parse(raw);
    if (
      (parsed.field === 'recent' || parsed.field === 'title' || parsed.field === 'author') &&
      (parsed.direction === 'asc' || parsed.direction === 'desc')
    ) {
      return parsed;
    }
    return { field: 'recent', direction: 'desc' };
  } catch {
    return { field: 'recent', direction: 'desc' };
  }
}

export function saveSortPrefs(prefs: SortPrefs): void {
  try {
    localStorage.setItem(SORT_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore
  }
}
