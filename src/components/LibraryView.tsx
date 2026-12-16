import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Badge,
  Button,
  Card,
  ConfirmModal,
  EmptyState,
  IconButton,
  PillTabs,
  ProgressBar,
  SearchInput,
  useToast,
} from '@config-studio/ui';
import {
  ArrowDown,
  ArrowUp,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Cloud,
  FileText,
  Folder,
  FolderOpen,
  Play,
  Plus,
  RefreshCw,
  Settings2,
  SlidersHorizontal,
  Trash2,
  Zap,
} from 'lucide-react';
import {
  extractNativeBookMeta,
  getSavedFolder,
  isNativeAndroid,
  listWebDavDirectory,
  pickBookFolder,
  scanSavedFolder,
} from '../core/nativeBridge';
import {
  loadAllFolderMeta,
  loadSortPrefs,
  loadWebDavServers,
  saveFolderMeta,
  saveSortPrefs,
  saveWebDavServers,
  type SortPrefs,
} from '../core/storage';
import type {
  BookItem,
  BookSourceType,
  FolderBookEntry,
  FolderBookMeta,
  SortField,
  WebDavEntry,
  WebDavServer,
} from '../types';
import { WebDavModal } from './WebDavModal';

export type LibraryTab = 'library' | 'folder' | 'webdav';

interface LibraryViewProps {
  books: BookItem[];
  activeTab: LibraryTab;
  onChangeTab: (tab: LibraryTab) => void;
  onOpenBook: (book: BookItem) => void;
  onImportFolderFile: (entry: FolderBookEntry) => Promise<void>;
  onImportWebDavFile: (server: WebDavServer, entry: WebDavEntry) => Promise<void>;
  onDeleteBook: (id: string) => Promise<void>;
  onOpenAdd: () => void;
  onOpenSettings: () => void;
  backInterceptorRef: React.MutableRefObject<(() => boolean) | null>;
}

const SORT_LABELS: Record<SortField, string> = {
  recent: 'Дата',
  title: 'Название',
  author: 'Автор',
};

const SORT_ORDER: SortField[] = ['recent', 'title', 'author'];

function compareStringsRu(a: string, b: string): number {
  return a.localeCompare(b, 'ru', { sensitivity: 'base', numeric: true });
}

const SOURCE_LABEL: Record<BookSourceType, string> = {
  text: 'ТЕКСТ',
  txt: 'TXT',
  fb2: 'FB2',
  epub: 'EPUB',
  mobi: 'MOBI',
  docx: 'DOCX',
};

const COVER_GRADIENTS = [
  'from-teal-600/80 to-emerald-900/90',
  'from-indigo-600/80 to-slate-900/90',
  'from-amber-600/80 to-stone-900/90',
  'from-rose-600/80 to-zinc-900/90',
  'from-sky-600/80 to-slate-900/90',
  'from-violet-600/80 to-neutral-900/90',
];

function pickGradient(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  }
  return COVER_GRADIENTS[Math.abs(hash) % COVER_GRADIENTS.length];
}

const BookCoverThumb: React.FC<{
  coverDataUrl?: string;
  title: string;
  badge: string;
}> = ({ coverDataUrl, title, badge }) => {
  if (coverDataUrl) {
    return (
      <div className="w-12 h-[68px] rounded-lg overflow-hidden shrink-0 border border-[var(--color-border)] bg-[var(--color-base)] shadow-sm">
        <img
          src={coverDataUrl}
          alt={title}
          loading="lazy"
          className="w-full h-full object-cover"
        />
      </div>
    );
  }

  return (
    <div
      className={`w-12 h-[68px] rounded-lg shrink-0 border border-white/10 bg-gradient-to-br ${pickGradient(
        title
      )} flex flex-col items-center justify-between p-1.5 text-white/90 shadow-sm`}
    >
      <BookOpen className="w-4 h-4 opacity-80 mt-1" />
      <span className="text-[9px] font-bold tracking-wider uppercase opacity-90 truncate max-w-full">
        {badge}
      </span>
    </div>
  );
};

function formatFileSize(bytes: number): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} Б`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} КБ`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} МБ`;
}

function getExtBadge(filename: string): string {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.fb2.zip')) return 'FB2';
  const dot = lower.lastIndexOf('.');
  return dot >= 0 ? lower.slice(dot + 1).toUpperCase() : 'FILE';
}

function cleanDisplayFilename(filename: string): string {
  return filename
    .replace(/\.fb2\.zip$/i, '')
    .replace(/\.(txt|fb2|fbz|epub|mobi|azw|azw3|kf8|docx|zip)$/i, '')
    .replace(/_/g, ' ')
    .trim();
}

function makeMetaCacheKey(file: FolderBookEntry): string {
  return `${file.uri}::${file.lastModified}::${file.size}`;
}

export const LibraryView: React.FC<LibraryViewProps> = ({
  books,
  activeTab,
  onChangeTab,
  onOpenBook,
  onImportFolderFile,
  onImportWebDavFile,
  onDeleteBook,
  onOpenAdd,
  onOpenSettings,
  backInterceptorRef,
}) => {
  const toast = useToast();
  const showFolderTab = isNativeAndroid();

  const [query, setQuery] = useState('');
  const [sortPrefs, setSortPrefs] = useState<SortPrefs>(loadSortPrefs);
  const [bookToDelete, setBookToDelete] = useState<BookItem | null>(null);
  const [deleting, setDeleting] = useState(false);

  // WebDAV state
  const [davServers, setDavServers] = useState<WebDavServer[]>(loadWebDavServers);
  const [activeDavId, setActiveDavId] = useState<string | null>(
    () => loadWebDavServers()[0]?.id ?? null
  );
  const [davPathStack, setDavPathStack] = useState<Array<{ url: string; label: string }>>([]);
  const [davEntries, setDavEntries] = useState<WebDavEntry[]>([]);
  const [davLoading, setDavLoading] = useState(false);
  const [davOpeningUrl, setDavOpeningUrl] = useState<string | null>(null);
  const [davModalOpen, setDavModalOpen] = useState(false);
  const [editingDavServer, setEditingDavServer] = useState<WebDavServer | null>(null);

  const activeDavServer = useMemo(
    () => davServers.find((s) => s.id === activeDavId) ?? davServers[0] ?? null,
    [davServers, activeDavId]
  );

  const loadWebDavFolder = useCallback(
    async (server: WebDavServer, targetUrl: string) => {
      setDavLoading(true);
      try {
        const items = await listWebDavDirectory({
          url: targetUrl,
          username: server.username,
          password: server.password,
          allowSelfSigned: server.allowSelfSigned,
        });
        setDavEntries(items);
      } catch (err) {
        toast.error(
          err instanceof Error ? err.message : 'Не удалось загрузить папку WebDAV'
        );
      } finally {
        setDavLoading(false);
      }
    },
    [toast]
  );

  // When switching to WebDAV tab or changing active server, open its root folder
  useEffect(() => {
    if (activeTab !== 'webdav' || !activeDavServer) return;
    const rootUrl = activeDavServer.url.endsWith('/')
      ? activeDavServer.url
      : `${activeDavServer.url}/`;
    setDavPathStack([{ url: rootUrl, label: activeDavServer.name }]);
    loadWebDavFolder(activeDavServer, rootUrl);
  }, [activeTab, activeDavServer, loadWebDavFolder]);

  const handleDavEnterDir = (entry: WebDavEntry) => {
    if (!activeDavServer) return;
    const nextUrl = entry.url.endsWith('/') ? entry.url : `${entry.url}/`;
    setDavPathStack((prev) => [...prev, { url: nextUrl, label: entry.name }]);
    setQuery('');
    loadWebDavFolder(activeDavServer, nextUrl);
  };

  const handleDavGoUp = useCallback(() => {
    if (!activeDavServer || davPathStack.length <= 1) return false;
    const nextStack = davPathStack.slice(0, -1);
    const parent = nextStack[nextStack.length - 1];
    setDavPathStack(nextStack);
    setQuery('');
    loadWebDavFolder(activeDavServer, parent.url);
    return true;
  }, [activeDavServer, davPathStack, loadWebDavFolder]);

  const handleSaveDavServer = (server: WebDavServer) => {
    setDavServers((prev) => {
      const exists = prev.some((s) => s.id === server.id);
      const next = exists
        ? prev.map((s) => (s.id === server.id ? server : s))
        : [...prev, server];
      saveWebDavServers(next);
      return next;
    });
    setActiveDavId(server.id);
    toast.success(`WebDAV подключён: ${server.name}`);
  };

  const handleDeleteDavServer = (id: string) => {
    setDavServers((prev) => {
      const next = prev.filter((s) => s.id !== id);
      saveWebDavServers(next);
      if (activeDavId === id) {
        setActiveDavId(next[0]?.id ?? null);
      }
      return next;
    });
    setDavEntries([]);
    setDavPathStack([]);
    toast.info('Подключение WebDAV удалено');
  };

  const handleOpenDavFile = async (entry: WebDavEntry) => {
    if (!activeDavServer || davOpeningUrl) return;
    setDavOpeningUrl(entry.url);
    try {
      await onImportWebDavFile(activeDavServer, entry);
    } finally {
      setDavOpeningUrl(null);
    }
  };

  const cycleSortField = () => {
    setSortPrefs((prev) => {
      const idx = SORT_ORDER.indexOf(prev.field);
      const nextField = SORT_ORDER[(idx + 1) % SORT_ORDER.length];
      const nextDir = nextField === 'recent' ? 'desc' : 'asc';
      const next: SortPrefs = { field: nextField, direction: nextDir };
      saveSortPrefs(next);
      return next;
    });
  };

  const toggleSortDirection = () => {
    setSortPrefs((prev) => {
      const next: SortPrefs = {
        ...prev,
        direction: prev.direction === 'asc' ? 'desc' : 'asc',
      };
      saveSortPrefs(next);
      return next;
    });
  };

  // Intercept Android Back gesture for local modals and WebDAV folder navigation
  useEffect(() => {
    backInterceptorRef.current = () => {
      if (bookToDelete) {
        setBookToDelete(null);
        return true;
      }
      if (davModalOpen) {
        setDavModalOpen(false);
        return true;
      }
      if (activeTab === 'webdav' && davPathStack.length > 1) {
        return handleDavGoUp();
      }
      return false;
    };
    return () => {
      backInterceptorRef.current = null;
    };
  }, [bookToDelete, davModalOpen, activeTab, davPathStack.length, handleDavGoUp, backInterceptorRef]);

  // SAF Folder state
  const [folderUri, setFolderUri] = useState<string | null>(null);
  const [folderName, setFolderName] = useState<string | null>(null);
  const [folderFiles, setFolderFiles] = useState<FolderBookEntry[]>([]);
  const [folderMeta, setFolderMeta] = useState<Record<string, FolderBookMeta>>({});
  const [scanning, setScanning] = useState(false);
  const [openingUri, setOpeningUri] = useState<string | null>(null);
  const metaAbortRef = useRef(0);

  // Hydrate cached folder metadata from IndexedDB
  useEffect(() => {
    if (!showFolderTab) return;
    loadAllFolderMeta()
      .then(setFolderMeta)
      .catch(() => {
        // Ignore cache read failures
      });
  }, [showFolderTab]);

  // Background progressive extraction of book titles, authors & covers for SAF folder files
  useEffect(() => {
    if (!showFolderTab || folderFiles.length === 0) return;

    const runId = ++metaAbortRef.current;
    const toFetch = folderFiles.filter((file) => {
      const lower = file.name.toLowerCase();
      if (
        !lower.endsWith('.epub') &&
        !lower.endsWith('.fb2') &&
        !lower.endsWith('.fb2.zip') &&
        !lower.endsWith('.fbz')
      ) {
        return false;
      }
      return !folderMeta[makeMetaCacheKey(file)];
    });

    if (toFetch.length === 0) return;

    let cancelled = false;
    (async () => {
      const batchSize = 3;
      for (let i = 0; i < toFetch.length; i += batchSize) {
        if (cancelled || metaAbortRef.current !== runId) break;
        const batch = toFetch.slice(i, i + batchSize);
        const results = await Promise.all(
          batch.map(async (file) => {
            const cacheKey = makeMetaCacheKey(file);
            const raw = await extractNativeBookMeta(file.uri, file.name);
            const entry: FolderBookMeta = {
              cacheKey,
              title: raw.title || undefined,
              author: raw.author || undefined,
              coverDataUrl: raw.coverDataUrl || undefined,
            };
            saveFolderMeta(entry).catch(() => {});
            return entry;
          })
        );

        if (cancelled || metaAbortRef.current !== runId) break;
        setFolderMeta((prev) => {
          const next = { ...prev };
          for (const item of results) {
            next[item.cacheKey] = item;
          }
          return next;
        });
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [showFolderTab, folderFiles]);

  const loadFolderContents = useCallback(
    async (uri: string) => {
      setScanning(true);
      try {
        const files = await scanSavedFolder(uri);
        setFolderFiles(files);
      } catch (err) {
        toast.error(
          err instanceof Error ? err.message : 'Не удалось просканировать папку'
        );
      } finally {
        setScanning(false);
      }
    },
    [toast]
  );

  useEffect(() => {
    if (!showFolderTab) return;
    getSavedFolder()
      .then((saved) => {
        if (saved.uri) {
          setFolderUri(saved.uri);
          setFolderName(saved.name);
          loadFolderContents(saved.uri);
        }
      })
      .catch(() => {
        // Ignore initial SAF check errors
      });
  }, [showFolderTab, loadFolderContents]);

  const handlePickFolder = async () => {
    try {
      const picked = await pickBookFolder();
      setFolderUri(picked.uri);
      setFolderName(picked.name);
      await loadFolderContents(picked.uri);
      toast.success(`Папка подключена: ${picked.name}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (!msg.includes('отменён')) {
        toast.error(msg || 'Не удалось выбрать папку');
      }
    }
  };

  const handleOpenFolderFile = async (entry: FolderBookEntry) => {
    if (openingUri) return;
    setOpeningUri(entry.uri);
    try {
      await onImportFolderFile(entry);
    } finally {
      setOpeningUri(null);
    }
  };

  const filteredBooks = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = q
      ? books.filter(
          (b) =>
            b.title.toLowerCase().includes(q) ||
            (b.author && b.author.toLowerCase().includes(q)) ||
            (b.fileName && b.fileName.toLowerCase().includes(q))
        )
      : [...books];

    const dir = sortPrefs.direction === 'asc' ? 1 : -1;
    list.sort((a, b) => {
      if (sortPrefs.field === 'title') {
        return compareStringsRu(a.title, b.title) * dir;
      }
      if (sortPrefs.field === 'author') {
        const aa = a.author?.trim() || '';
        const ba = b.author?.trim() || '';
        if (!aa && !ba) return compareStringsRu(a.title, b.title);
        if (!aa) return 1;
        if (!ba) return -1;
        const cmp = compareStringsRu(aa, ba) * dir;
        return cmp !== 0 ? cmp : compareStringsRu(a.title, b.title);
      }
      return (a.updatedAt - b.updatedAt) * dir;
    });
    return list;
  }, [books, query, sortPrefs]);

  const filteredFolderFiles = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = q
      ? folderFiles.filter((f) => {
          const meta = folderMeta[makeMetaCacheKey(f)];
          return (
            f.name.toLowerCase().includes(q) ||
            f.relativePath.toLowerCase().includes(q) ||
            (meta?.title && meta.title.toLowerCase().includes(q)) ||
            (meta?.author && meta.author.toLowerCase().includes(q))
          );
        })
      : [...folderFiles];

    const dir = sortPrefs.direction === 'asc' ? 1 : -1;
    list.sort((a, b) => {
      const ma = folderMeta[makeMetaCacheKey(a)];
      const mb = folderMeta[makeMetaCacheKey(b)];
      const titleA = ma?.title || cleanDisplayFilename(a.name);
      const titleB = mb?.title || cleanDisplayFilename(b.name);

      if (sortPrefs.field === 'title') {
        return compareStringsRu(titleA, titleB) * dir;
      }
      if (sortPrefs.field === 'author') {
        const aa = ma?.author?.trim() || '';
        const ba = mb?.author?.trim() || '';
        if (!aa && !ba) return compareStringsRu(titleA, titleB);
        if (!aa) return 1;
        if (!ba) return -1;
        const cmp = compareStringsRu(aa, ba) * dir;
        return cmp !== 0 ? cmp : compareStringsRu(titleA, titleB);
      }
      return (a.lastModified - b.lastModified) * dir;
    });
    return list;
  }, [folderFiles, folderMeta, query, sortPrefs]);

  const filteredDavEntries = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = q
      ? davEntries.filter((e) => e.name.toLowerCase().includes(q))
      : [...davEntries];

    const dir = sortPrefs.direction === 'asc' ? 1 : -1;
    list.sort((a, b) => {
      if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
      if (a.isDir) return compareStringsRu(a.name, b.name);
      if (sortPrefs.field === 'recent') {
        return (a.lastModified - b.lastModified) * dir;
      }
      return compareStringsRu(cleanDisplayFilename(a.name), cleanDisplayFilename(b.name)) * dir;
    });
    return list;
  }, [davEntries, query, sortPrefs]);

  const lastReadBook = useMemo(() => {
    if (books.length === 0) return null;
    return books.reduce((latest, cur) =>
      cur.updatedAt > latest.updatedAt ? cur : latest
    );
  }, [books]);

  const handleConfirmDelete = async () => {
    if (!bookToDelete) return;
    setDeleting(true);
    try {
      await onDeleteBook(bookToDelete.id);
    } finally {
      setDeleting(false);
      setBookToDelete(null);
    }
  };

  return (
    <div className="h-full flex flex-col bg-[var(--color-base)] text-[var(--text-primary)]">
      {/* Minimal Top Header: Title & Version only */}
      <header className="safe-top px-4 pb-2.5 border-b border-[var(--color-border)] bg-[var(--color-surface)] shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded-xl bg-[var(--color-accent)]/15 text-[var(--color-accent)] flex items-center justify-center shrink-0">
            <Zap className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <h1
              className="text-base font-semibold leading-tight truncate"
              style={{ color: 'var(--text-primary)' }}
            >
              FastRead{' '}
              <span className="text-[11px] font-normal text-[var(--text-muted)]">
                v1.10
              </span>
            </h1>
            <p className="text-[11px] text-[var(--text-muted)] leading-tight">
              RSVP-скорочтение
            </p>
          </div>
        </div>
      </header>

      {/* Content + Floating "Last Book" FAB */}
      <div className="relative flex-1 min-h-0 flex flex-col">
        <main
          className={`flex-1 overflow-y-auto px-4 py-3 space-y-3 ${
            lastReadBook ? 'pb-20' : ''
          }`}
        >
        {activeTab === 'library' ? (
          <>
            {books.length === 0 ? (
              <EmptyState
                icon={<BookOpen className="w-10 h-10" />}
                title="Библиотека пуста"
                description="Вставьте текст из буфера, подключите папку с книгами или загрузите файл EPUB, FB2, MOBI, DOCX, TXT."
                action={
                  <Button
                    variant="primary"
                    icon={<Plus className="w-4 h-4" />}
                    onClick={onOpenAdd}
                  >
                    Добавить текст или книгу
                  </Button>
                }
                className="mt-10"
              />
            ) : filteredBooks.length === 0 ? (
              <EmptyState
                icon={<BookOpen className="w-8 h-8" />}
                title="Ничего не найдено"
                description="Попробуйте изменить поисковый запрос."
                className="mt-8"
              />
            ) : (
              <div className="space-y-3">
                {filteredBooks.map((book) => {
                  const pct =
                    book.wordCount > 1
                      ? Math.round((book.currentIndex / (book.wordCount - 1)) * 100)
                      : 100;

                  return (
                    <Card
                      key={book.id}
                      interactive
                      onClick={() => onOpenBook(book)}
                      className="active:scale-[0.99] transition-transform"
                    >
                      <Card.Body className="p-3 flex items-stretch gap-3">
                        <BookCoverThumb
                          coverDataUrl={book.coverDataUrl}
                          title={book.title}
                          badge={SOURCE_LABEL[book.sourceType]}
                        />

                        <div className="min-w-0 flex-1 flex flex-col justify-between gap-2">
                          <div className="flex items-start justify-between gap-1.5">
                            <div className="min-w-0 flex-1">
                              <h2 className="text-sm font-semibold text-[var(--text-primary)] line-clamp-2 leading-snug">
                                {book.title}
                              </h2>
                              {book.author && (
                                <div className="text-xs text-[var(--text-secondary)] truncate mt-0.5">
                                  {book.author}
                                </div>
                              )}
                              <div className="flex items-center gap-2 mt-1 text-xs text-[var(--text-muted)]">
                                <Badge variant="neutral" size="xs">
                                  {SOURCE_LABEL[book.sourceType]}
                                </Badge>
                                <span className="tabular-nums shrink-0">
                                  {book.wordCount.toLocaleString('ru-RU')} сл.
                                </span>
                              </div>
                            </div>

                            <IconButton
                              icon={<Trash2 className="w-4 h-4" />}
                              variant="ghost"
                              size="sm"
                              aria-label="Удалить"
                              onClick={(e) => {
                                e.stopPropagation();
                                setBookToDelete(book);
                              }}
                            />
                          </div>

                          <ProgressBar
                            value={pct}
                            max={100}
                            size="xs"
                            variant="accent"
                            showValue
                            valueLabel={`${pct}%`}
                          />
                        </div>
                      </Card.Body>
                    </Card>
                  );
                })}
              </div>
            )}
          </>
        ) : activeTab === 'folder' ? (
          !folderUri ? (
          <EmptyState
            icon={<FolderOpen className="w-10 h-10" />}
            title="Подключите папку с книгами"
            description="Выберите папку (например, Download или Books) один раз — FastRead сам найдёт все FB2, EPUB, MOBI, DOCX и TXT внутри."
            action={
              <Button
                variant="primary"
                icon={<FolderOpen className="w-4 h-4" />}
                onClick={handlePickFolder}
              >
                Выбрать папку
              </Button>
            }
            className="mt-8"
          />
        ) : (
          <div className="space-y-3">
            {/* Folder bar */}
            <div className="flex items-center justify-between gap-2 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2">
              <div className="min-w-0 flex items-center gap-2">
                <FolderOpen className="w-4 h-4 text-[var(--color-accent)] shrink-0" />
                <span className="text-xs font-medium truncate">
                  {folderName || 'Папка книг'}
                </span>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <IconButton
                  icon={
                    <RefreshCw
                      className={`w-4 h-4 ${scanning ? 'animate-spin' : ''}`}
                    />
                  }
                  variant="ghost"
                  size="sm"
                  aria-label="Обновить список"
                  onClick={() => loadFolderContents(folderUri)}
                />
                <Button variant="ghost" size="xs" onClick={handlePickFolder}>
                  Сменить
                </Button>
              </div>
            </div>

            {scanning && folderFiles.length === 0 ? (
              <EmptyState
                loading
                loadingText="Сканируем папку..."
                className="mt-8"
              />
            ) : filteredFolderFiles.length === 0 ? (
              <EmptyState
                icon={<FileText className="w-8 h-8" />}
                title="Книги не найдены"
                description="В выбранной папке нет файлов .fb2, .fb2.zip, .epub, .mobi, .azw3, .docx или .txt."
                className="mt-8"
              />
            ) : (
              <div className="space-y-2.5">
                {filteredFolderFiles.map((file) => {
                  const isBusy = openingUri === file.uri;
                  const meta = folderMeta[makeMetaCacheKey(file)];
                  const displayTitle = meta?.title || cleanDisplayFilename(file.name);
                  const badge = getExtBadge(file.name);

                  return (
                    <Card
                      key={file.uri}
                      interactive
                      onClick={() => handleOpenFolderFile(file)}
                      className={`active:scale-[0.99] transition-transform ${
                        isBusy ? 'opacity-60' : ''
                      }`}
                    >
                      <Card.Body className="p-3 flex items-center gap-3">
                        <BookCoverThumb
                          coverDataUrl={meta?.coverDataUrl}
                          title={displayTitle}
                          badge={badge}
                        />

                        <div className="min-w-0 flex-1">
                          <div className="text-sm font-semibold text-[var(--text-primary)] line-clamp-2 leading-snug">
                            {displayTitle}
                          </div>
                          {meta?.author && (
                            <div className="text-xs text-[var(--text-secondary)] truncate mt-0.5">
                              {meta.author}
                            </div>
                          )}
                          <div className="flex items-center gap-2 mt-1">
                            <Badge variant="neutral" size="xs">
                              {badge}
                            </Badge>
                            {file.size > 0 && (
                              <span className="text-[11px] text-[var(--text-muted)] tabular-nums">
                                {formatFileSize(file.size)}
                              </span>
                            )}
                            {file.relativePath && (
                              <span className="text-[11px] text-[var(--text-muted)] truncate">
                                · {file.relativePath}
                              </span>
                            )}
                          </div>
                        </div>

                        {isBusy && (
                          <RefreshCw className="w-4 h-4 animate-spin text-[var(--color-accent)] shrink-0" />
                        )}
                      </Card.Body>
                    </Card>
                  );
                })}
              </div>
            )}
          </div>
        )
        ) : !activeDavServer ? (
          <EmptyState
            icon={<Cloud className="w-10 h-10" />}
            title="Подключите WebDAV"
            description="Яндекс.Диск, Nextcloud, Облако Mail.ru или свой сервер — открывайте книги прямо из облака."
            action={
              <Button
                variant="primary"
                icon={<Plus className="w-4 h-4" />}
                onClick={() => {
                  setEditingDavServer(null);
                  setDavModalOpen(true);
                }}
              >
                Добавить сервер
              </Button>
            }
            className="mt-8"
          />
        ) : (
          <div className="space-y-3">
            {/* Server selector bar if multiple servers */}
            {davServers.length > 1 && (
              <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
                {davServers.map((srv) => (
                  <button
                    key={srv.id}
                    type="button"
                    onClick={() => setActiveDavId(srv.id)}
                    className={`px-3 py-1.5 rounded-xl text-xs font-medium shrink-0 border transition-colors ${
                      srv.id === activeDavServer.id
                        ? 'bg-[var(--color-accent)] text-white border-transparent'
                        : 'bg-[var(--color-surface)] text-[var(--text-secondary)] border-[var(--color-border)]'
                    }`}
                  >
                    {srv.name}
                  </button>
                ))}
              </div>
            )}

            {/* Current WebDAV path bar */}
            <div className="flex items-center justify-between gap-2 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 py-2">
              <div className="min-w-0 flex items-center gap-1.5">
                {davPathStack.length > 1 ? (
                  <IconButton
                    icon={<ChevronLeft className="w-4 h-4" />}
                    variant="ghost"
                    size="sm"
                    aria-label="На уровень вверх"
                    onClick={handleDavGoUp}
                  />
                ) : (
                  <Cloud className="w-4 h-4 text-[var(--color-accent)] shrink-0 ml-1" />
                )}
                <span className="text-xs font-medium truncate">
                  {davPathStack[davPathStack.length - 1]?.label || activeDavServer.name}
                </span>
              </div>
              <div className="flex items-center gap-0.5 shrink-0">
                <IconButton
                  icon={
                    <RefreshCw
                      className={`w-4 h-4 ${davLoading ? 'animate-spin' : ''}`}
                    />
                  }
                  variant="ghost"
                  size="sm"
                  aria-label="Обновить"
                  onClick={() => {
                    const cur = davPathStack[davPathStack.length - 1];
                    if (cur) loadWebDavFolder(activeDavServer, cur.url);
                  }}
                />
                <IconButton
                  icon={<Settings2 className="w-4 h-4" />}
                  variant="ghost"
                  size="sm"
                  aria-label="Настроить сервер"
                  onClick={() => {
                    setEditingDavServer(activeDavServer);
                    setDavModalOpen(true);
                  }}
                />
                <IconButton
                  icon={<Plus className="w-4 h-4" />}
                  variant="ghost"
                  size="sm"
                  aria-label="Добавить сервер"
                  onClick={() => {
                    setEditingDavServer(null);
                    setDavModalOpen(true);
                  }}
                />
              </div>
            </div>

            {davLoading && davEntries.length === 0 ? (
              <EmptyState
                loading
                loadingText="Загружаем список файлов..."
                className="mt-8"
              />
            ) : filteredDavEntries.length === 0 ? (
              <EmptyState
                icon={<FileText className="w-8 h-8" />}
                title="Пусто"
                description="В этой папке нет подпапок и книг (.fb2, .epub, .mobi, .docx, .txt)."
                className="mt-8"
              />
            ) : (
              <div className="space-y-2">
                {filteredDavEntries.map((entry) => {
                  if (entry.isDir) {
                    return (
                      <Card
                        key={entry.url}
                        interactive
                        onClick={() => handleDavEnterDir(entry)}
                        className="active:scale-[0.99] transition-transform"
                      >
                        <Card.Body className="p-3 flex items-center gap-3">
                          <div className="w-10 h-10 rounded-xl bg-[var(--color-accent)]/12 text-[var(--color-accent)] flex items-center justify-center shrink-0">
                            <Folder className="w-5 h-5" />
                          </div>
                          <div className="min-w-0 flex-1 text-sm font-medium text-[var(--text-primary)] truncate">
                            {entry.name}
                          </div>
                          <ChevronRight className="w-4 h-4 text-[var(--text-muted)] shrink-0" />
                        </Card.Body>
                      </Card>
                    );
                  }

                  const isBusy = davOpeningUrl === entry.url;
                  const badge = getExtBadge(entry.name);
                  const displayTitle = cleanDisplayFilename(entry.name);

                  return (
                    <Card
                      key={entry.url}
                      interactive
                      onClick={() => handleOpenDavFile(entry)}
                      className={`active:scale-[0.99] transition-transform ${
                        isBusy ? 'opacity-60' : ''
                      }`}
                    >
                      <Card.Body className="p-3 flex items-center gap-3">
                        <BookCoverThumb
                          title={displayTitle}
                          badge={badge}
                        />
                        <div className="min-w-0 flex-1">
                          <div className="text-sm font-semibold text-[var(--text-primary)] line-clamp-2 leading-snug">
                            {displayTitle}
                          </div>
                          <div className="flex items-center gap-2 mt-1">
                            <Badge variant="neutral" size="xs">
                              {badge}
                            </Badge>
                            {entry.size > 0 && (
                              <span className="text-[11px] text-[var(--text-muted)] tabular-nums">
                                {formatFileSize(entry.size)}
                              </span>
                            )}
                          </div>
                        </div>
                        {isBusy && (
                          <RefreshCw className="w-4 h-4 animate-spin text-[var(--color-accent)] shrink-0" />
                        )}
                      </Card.Body>
                    </Card>
                  );
                })}
              </div>
            )}
          </div>
        )}
        </main>

        {lastReadBook && (
          <button
            type="button"
            onClick={() => onOpenBook(lastReadBook)}
            aria-label={`Продолжить: ${lastReadBook.title}`}
            className="absolute right-4 bottom-4 z-10 flex items-center gap-2 max-w-[220px] pl-3.5 pr-4 py-2.5 rounded-full bg-[var(--color-accent)] text-white shadow-lg shadow-black/30 active:scale-95 transition-transform"
          >
            <Play className="w-4 h-4 fill-current shrink-0" />
            <span className="text-xs font-semibold truncate">
              {lastReadBook.title}
            </span>
          </button>
        )}
      </div>

      {/* Mirrored Bottom Dock: Search+Sort -> Tabs -> Settings+Add */}
      <footer className="safe-bottom px-4 pt-2.5 border-t border-[var(--color-border)] bg-[var(--color-surface)] space-y-2.5 shrink-0">
        {((activeTab === 'library' && books.length > 0) ||
          (activeTab === 'folder' && Boolean(folderUri) && folderFiles.length > 0) ||
          (activeTab === 'webdav' && Boolean(activeDavServer) && davEntries.length > 0)) && (
          <div className="flex items-center gap-1.5">
            <div className="flex-1 min-w-0">
              <SearchInput
                value={query}
                onChange={setQuery}
                onClear={() => setQuery('')}
                placeholder="Поиск..."
              />
            </div>
            <div className="flex items-center shrink-0 rounded-xl border border-[var(--color-border)] bg-[var(--color-base)] overflow-hidden">
              <button
                type="button"
                onClick={cycleSortField}
                title="Переключить сортировку"
                className="px-2.5 py-2 text-xs font-medium text-[var(--text-secondary)] active:bg-[var(--color-surface-hover)] whitespace-nowrap"
              >
                {SORT_LABELS[sortPrefs.field]}
              </button>
              <button
                type="button"
                onClick={toggleSortDirection}
                aria-label="Направление сортировки"
                className="px-2 py-2 border-l border-[var(--color-border)] text-[var(--text-secondary)] active:bg-[var(--color-surface-hover)]"
              >
                {sortPrefs.direction === 'asc' ? (
                  <ArrowUp className="w-3.5 h-3.5" />
                ) : (
                  <ArrowDown className="w-3.5 h-3.5" />
                )}
              </button>
            </div>
          </div>
        )}

        {showFolderTab && (
          <PillTabs
            variant="segmented"
            size="sm"
            activeId={activeTab}
            onChange={(id) => {
              onChangeTab(id as LibraryTab);
              setQuery('');
            }}
            items={[
              {
                id: 'library',
                label: 'Книги',
                icon: <BookOpen className="w-3.5 h-3.5" />,
                badge: books.length > 0 ? books.length : undefined,
              },
              {
                id: 'folder',
                label: 'Папка',
                icon: <FolderOpen className="w-3.5 h-3.5" />,
                badge: folderFiles.length > 0 ? folderFiles.length : undefined,
              },
              {
                id: 'webdav',
                label: 'WebDAV',
                icon: <Cloud className="w-3.5 h-3.5" />,
                badge: davServers.length > 0 ? davServers.length : undefined,
              },
            ]}
          />
        )}

        <div className="grid grid-cols-2 gap-2 pt-0.5">
          <Button
            variant="secondary"
            size="sm"
            icon={<SlidersHorizontal className="w-4 h-4" />}
            onClick={onOpenSettings}
            className="w-full justify-center"
          >
            Настройки
          </Button>
          <Button
            variant="primary"
            size="sm"
            icon={<Plus className="w-4 h-4" />}
            onClick={onOpenAdd}
            className="w-full justify-center"
          >
            Добавить
          </Button>
        </div>
      </footer>

      <WebDavModal
        isOpen={davModalOpen}
        initialServer={editingDavServer}
        onClose={() => setDavModalOpen(false)}
        onSave={handleSaveDavServer}
        onDelete={handleDeleteDavServer}
      />

      <ConfirmModal
        isOpen={Boolean(bookToDelete)}
        onClose={() => setBookToDelete(null)}
        onConfirm={handleConfirmDelete}
        loading={deleting}
        variant="danger"
        title="Удалить из библиотеки?"
        message={
          bookToDelete
            ? `«${bookToDelete.title}» и сохранённый прогресс чтения будут удалены.`
            : ''
        }
        confirmText="Удалить"
        cancelText="Отмена"
      />
    </div>
  );
};
