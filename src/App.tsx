import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useToast } from '@config-studio/ui';
import { AddTextModal } from './components/AddTextModal';
import { LibraryView, type LibraryTab } from './components/LibraryView';
import { RsvpReader } from './components/RsvpReader';
import { SettingsModal } from './components/SettingsModal';
import {
  base64ToArrayBuffer,
  downloadWebDavFile,
  getPendingImport,
  listenBackPressed,
  listenIncomingImports,
  minimizeApp,
  readNativeBookUri,
  setStatusBarHidden,
  setStatusBarStyle,
  type IncomingImportPayload,
} from './core/nativeBridge';
import { parseBookBuffer } from './core/parsers';
import {
  addBook,
  deleteBook,
  listBooks,
  loadSettings,
  saveSettings,
  seedDemoBookIfNeeded,
  updateBookProgress,
} from './core/storage';
import type {
  BookItem,
  FolderBookEntry,
  ParsedBook,
  ReaderSettings,
  ReaderTheme,
  WebDavEntry,
  WebDavServer,
} from './types';

const THEME_META_COLOR: Record<ReaderTheme, string> = {
  dark: '#161b22',
  light: '#ffffff',
  sepia: '#efe6d1',
  'dark-sepia': '#201813',
};

export const App: React.FC = () => {
  const toast = useToast();
  const [books, setBooks] = useState<BookItem[]>([]);
  const [activeBookId, setActiveBookId] = useState<string | null>(null);
  const [libraryTab, setLibraryTab] = useState<LibraryTab>('library');
  const [settings, setSettings] = useState<ReaderSettings>(loadSettings);
  const [isAddOpen, setIsAddOpen] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isChaptersOpen, setIsChaptersOpen] = useState(false);
  const libraryBackRef = useRef<(() => boolean) | null>(null);

  // Keep latest navigation state in ref for Android hardware Back button
  const navRef = useRef({
    activeBookId,
    libraryTab,
    isAddOpen,
    isSettingsOpen,
    isChaptersOpen,
  });
  useEffect(() => {
    navRef.current = {
      activeBookId,
      libraryTab,
      isAddOpen,
      isSettingsOpen,
      isChaptersOpen,
    };
  }, [activeBookId, libraryTab, isAddOpen, isSettingsOpen, isChaptersOpen]);

  useEffect(() => {
    let unsub: (() => void) | null = null;
    listenBackPressed(() => {
      if (libraryBackRef.current?.()) {
        return;
      }
      const s = navRef.current;
      if (s.isSettingsOpen) {
        setIsSettingsOpen(false);
        return;
      }
      if (s.isAddOpen) {
        setIsAddOpen(false);
        return;
      }
      if (s.isChaptersOpen) {
        setIsChaptersOpen(false);
        return;
      }
      if (s.activeBookId !== null) {
        setActiveBookId(null);
        return;
      }
      if (s.libraryTab !== 'library') {
        setLibraryTab('library');
        return;
      }
      minimizeApp();
    }).then((fn) => {
      unsub = fn;
    });

    return () => {
      unsub?.();
    };
  }, []);

  // Sync theme classes & Android status bar theme-color
  useEffect(() => {
    const html = document.documentElement;
    html.classList.remove(
      'dark',
      'theme-dark',
      'theme-light',
      'theme-sepia',
      'theme-dark-sepia'
    );
    html.classList.add(`theme-${settings.theme}`);
    const isDarkTheme =
      settings.theme === 'dark' || settings.theme === 'dark-sepia';
    if (isDarkTheme) {
      html.classList.add('dark');
    }

    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      meta.setAttribute('content', THEME_META_COLOR[settings.theme]);
    }
    setStatusBarStyle(!isDarkTheme);
    setStatusBarHidden(settings.hideStatusBar);
  }, [settings.theme, settings.hideStatusBar]);

  // Initial load of library
  useEffect(() => {
    seedDemoBookIfNeeded()
      .then(setBooks)
      .catch(() => toast.error('Не удалось загрузить библиотеку'));
  }, [toast]);

  const handleChangeSettings = useCallback((patch: Partial<ReaderSettings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      saveSettings(next);
      return next;
    });
  }, []);

  const handleAddBook = useCallback(
    async (parsed: ParsedBook) => {
      const created = await addBook(parsed);
      const updated = await listBooks();
      setBooks(updated);
      setActiveBookId(created.id);
      toast.success(`Добавлено: ${created.title}`);
    },
    [toast]
  );

  // Handle "Open with FastRead" and "Share to FastRead" Android intents
  const handleIncomingImport = useCallback(
    async (payload: IncomingImportPayload) => {
      if (payload.kind === 'error') {
        toast.error(payload.message);
        return;
      }

      if (payload.kind === 'text') {
        const trimmed = payload.text.trim();
        if (!trimmed) return;
        const derivedTitle =
          payload.title ||
          trimmed.split(/\s+/).slice(0, 5).join(' ').slice(0, 48) +
            (trimmed.length > 48 ? '…' : '');
        try {
          await handleAddBook({
            title: derivedTitle,
            sourceType: 'text',
            content: trimmed,
          });
        } catch (err) {
          toast.error(
            err instanceof Error ? err.message : 'Не удалось добавить текст'
          );
        }
        return;
      }

      if (payload.kind === 'file') {
        try {
          const buffer = base64ToArrayBuffer(payload.base64);
          const parsed = await parseBookBuffer(buffer, payload.name);
          await handleAddBook(parsed);
        } catch (err) {
          toast.error(
            err instanceof Error ? err.message : 'Не удалось открыть файл книги'
          );
        }
      }
    },
    [handleAddBook, toast]
  );

  useEffect(() => {
    let cleanup: (() => void) | null = null;
    getPendingImport().then((pending) => {
      if (pending) {
        handleIncomingImport(pending);
      }
    });
    listenIncomingImports(handleIncomingImport).then((unsub) => {
      cleanup = unsub;
    });
    return () => {
      cleanup?.();
    };
  }, [handleIncomingImport]);

  const handleImportFolderFile = useCallback(
    async (entry: FolderBookEntry) => {
      try {
        const { name, buffer } = await readNativeBookUri(entry.uri);
        const parsed = await parseBookBuffer(buffer, name || entry.name);
        await handleAddBook(parsed);
      } catch (err) {
        toast.error(
          err instanceof Error ? err.message : 'Не удалось открыть книгу'
        );
      }
    },
    [handleAddBook, toast]
  );

  const handleImportWebDavFile = useCallback(
    async (server: WebDavServer, entry: WebDavEntry) => {
      try {
        const { name, buffer } = await downloadWebDavFile({
          url: entry.url,
          username: server.username,
          password: server.password,
          allowSelfSigned: server.allowSelfSigned,
        });
        const parsed = await parseBookBuffer(buffer, entry.name || name);
        await handleAddBook(parsed);
      } catch (err) {
        toast.error(
          err instanceof Error ? err.message : 'Не удалось скачать книгу'
        );
      }
    },
    [handleAddBook, toast]
  );

  const handleDeleteBook = useCallback(
    async (id: string) => {
      await deleteBook(id);
      setBooks((prev) => prev.filter((b) => b.id !== id));
      if (activeBookId === id) {
        setActiveBookId(null);
      }
      toast.info('Книга удалена');
    },
    [activeBookId, toast]
  );

  const handleSaveProgress = useCallback((bookId: string, currentIndex: number) => {
    setBooks((prev) =>
      prev.map((b) =>
        b.id === bookId
          ? { ...b, currentIndex, updatedAt: Date.now() }
          : b
      )
    );
    updateBookProgress(bookId, currentIndex).catch(() => {
      // Ignore transient IndexedDB write failures
    });
  }, []);

  const activeBook = books.find((b) => b.id === activeBookId) ?? null;

  return (
    <div className="h-full w-full overflow-hidden">
      {activeBook ? (
        <RsvpReader
          key={activeBook.id}
          book={activeBook}
          settings={settings}
          onChangeSettings={handleChangeSettings}
          onSaveProgress={handleSaveProgress}
          onBack={() => {
            setIsChaptersOpen(false);
            setActiveBookId(null);
          }}
          onOpenSettings={() => setIsSettingsOpen(true)}
          isChaptersOpen={isChaptersOpen}
          onSetChaptersOpen={setIsChaptersOpen}
        />
      ) : (
        <LibraryView
          books={books}
          activeTab={libraryTab}
          onChangeTab={setLibraryTab}
          onOpenBook={(b) => setActiveBookId(b.id)}
          onImportFolderFile={handleImportFolderFile}
          onImportWebDavFile={handleImportWebDavFile}
          onDeleteBook={handleDeleteBook}
          onOpenAdd={() => setIsAddOpen(true)}
          onOpenSettings={() => setIsSettingsOpen(true)}
          backInterceptorRef={libraryBackRef}
        />
      )}

      <AddTextModal
        isOpen={isAddOpen}
        onClose={() => setIsAddOpen(false)}
        onAdd={handleAddBook}
      />

      <SettingsModal
        isOpen={isSettingsOpen}
        onClose={() => setIsSettingsOpen(false)}
        settings={settings}
        onChange={handleChangeSettings}
      />
    </div>
  );
};

export default App;
