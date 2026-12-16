import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { IconButton, Modal } from '@config-studio/ui';
import {
  ArrowLeft,
  ArrowUpDown,
  FastForward,
  Hand,
  List,
  Minus,
  MoveHorizontal,
  Plus,
  Rewind,
  SlidersHorizontal,
  Sun,
} from 'lucide-react';
import {
  formatRemainingTime,
  getWordDelayMs,
  tokenizeText,
} from '../core/rsvp';
import {
  listenVolumeKeys,
  setKeepScreenOn,
  setScreenBrightness,
  setVolumeKeysEnabled,
} from '../core/nativeBridge';
import {
  MAX_WPM,
  MIN_WPM,
  type BookItem,
  type ReaderFont,
  type ReaderSettings,
} from '../types';

interface RsvpReaderProps {
  book: BookItem;
  settings: ReaderSettings;
  onChangeSettings: (patch: Partial<ReaderSettings>) => void;
  onSaveProgress: (bookId: string, index: number) => void;
  onBack: () => void;
  onOpenSettings: () => void;
  isChaptersOpen: boolean;
  onSetChaptersOpen: (open: boolean) => void;
}

const FONT_CLASS: Record<ReaderFont, string> = {
  serif: 'font-reader-serif',
  sans: 'font-reader-sans',
  mono: 'font-reader-mono',
};

const FONT_FAMILY_MEASURE: Record<ReaderFont, string> = {
  serif: 'Georgia, Cambria, "Times New Roman", Times, serif',
  sans: 'ui-sans-serif, system-ui, -apple-system, sans-serif',
  mono: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
};

let measureCtx: CanvasRenderingContext2D | null = null;
function getMeasureCtx(): CanvasRenderingContext2D | null {
  if (measureCtx) return measureCtx;
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  measureCtx = canvas.getContext('2d');
  return measureCtx;
}

const WPM_STEP = 25;

export const RsvpReader: React.FC<RsvpReaderProps> = ({
  book,
  settings,
  onChangeSettings,
  onSaveProgress,
  onBack,
  onOpenSettings,
  isChaptersOpen,
  onSetChaptersOpen,
}) => {
  const tokens = useMemo(() => tokenizeText(book.content), [book.content]);
  const [index, setIndex] = useState(() =>
    Math.max(0, Math.min(book.currentIndex, Math.max(0, tokens.length - 1)))
  );
  const [isPlaying, setIsPlaying] = useState(false);
  const [wpmFlash, setWpmFlash] = useState(false);
  const flashTimerRef = useRef<number | null>(null);
  const [brightnessHud, setBrightnessHud] = useState<{
    visible: boolean;
    value: number | null;
    side: 'left' | 'right';
  }>({ visible: false, value: settings.brightness, side: 'left' });
  const brightnessHideTimerRef = useRef<number | null>(null);

  // Refs for jitter-free high-speed rAF loop
  const indexRef = useRef(index);
  const settingsRef = useRef(settings);
  const nextWordAtRef = useRef(0);
  const rafIdRef = useRef<number | null>(null);
  const touchStartRef = useRef<{
    x: number;
    y: number;
    time: number;
    edgeSide: 'left' | 'right' | null;
    startBrightness: number;
    mode: 'idle' | 'brightness';
    lastBrightness: number;
  } | null>(null);

  useEffect(() => {
    indexRef.current = index;
  }, [index]);

  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);

  // Keep screen awake while actively reading
  useEffect(() => {
    setKeepScreenOn(isPlaying);
    return () => {
      setKeepScreenOn(false);
    };
  }, [isPlaying]);

  // Apply custom reader brightness while in reader; restore system brightness on exit
  useEffect(() => {
    setScreenBrightness(settings.brightness);
  }, [settings.brightness]);

  useEffect(() => {
    return () => {
      setScreenBrightness(null);
      if (brightnessHideTimerRef.current !== null) {
        window.clearTimeout(brightnessHideTimerRef.current);
      }
    };
  }, []);

  // Persist progress when paused or leaving reader
  useEffect(() => {
    if (!isPlaying) {
      onSaveProgress(book.id, indexRef.current);
    }
  }, [isPlaying, book.id, onSaveProgress]);

  useEffect(() => {
    return () => {
      onSaveProgress(book.id, indexRef.current);
    };
  }, [book.id, onSaveProgress]);

  // High-precision rAF scheduler
  useEffect(() => {
    if (!isPlaying || tokens.length === 0) {
      if (rafIdRef.current !== null) {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
      return;
    }

    const initialToken = tokens[indexRef.current];
    nextWordAtRef.current =
      performance.now() +
      getWordDelayMs(
        initialToken,
        settingsRef.current.wpm,
        settingsRef.current.punctuationPause
      );

    const tick = (now: number) => {
      if (now >= nextWordAtRef.current) {
        const nextIdx = indexRef.current + 1;
        if (nextIdx >= tokens.length) {
          setIsPlaying(false);
          return;
        }
        indexRef.current = nextIdx;
        setIndex(nextIdx);

        const delay = getWordDelayMs(
          tokens[nextIdx],
          settingsRef.current.wpm,
          settingsRef.current.punctuationPause
        );
        // Keep rhythm tight without drift, but avoid catch-up bursts after tab switch
        nextWordAtRef.current = Math.max(now + delay * 0.5, nextWordAtRef.current + delay);
      }

      rafIdRef.current = requestAnimationFrame(tick);
    };

    rafIdRef.current = requestAnimationFrame(tick);
    return () => {
      if (rafIdRef.current !== null) {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
    };
  }, [isPlaying, tokens]);

  const jumpTo = useCallback(
    (target: number) => {
      const clamped = Math.max(0, Math.min(target, Math.max(0, tokens.length - 1)));
      indexRef.current = clamped;
      setIndex(clamped);
      if (!isPlaying) {
        onSaveProgress(book.id, clamped);
      }
    },
    [tokens.length, isPlaying, book.id, onSaveProgress]
  );

  const togglePlay = useCallback(() => {
    if (tokens.length === 0) return;
    if (!isPlaying && indexRef.current >= tokens.length - 1) {
      indexRef.current = 0;
      setIndex(0);
    }
    setIsPlaying((prev) => !prev);
  }, [isPlaying, tokens.length]);

  const adjustWpm = useCallback(
    (delta: number) => {
      const next = Math.max(
        MIN_WPM,
        Math.min(MAX_WPM, settingsRef.current.wpm + delta)
      );
      onChangeSettings({ wpm: next });
      setWpmFlash(true);
      if (flashTimerRef.current !== null) {
        window.clearTimeout(flashTimerRef.current);
      }
      flashTimerRef.current = window.setTimeout(() => setWpmFlash(false), 650);
    },
    [onChangeSettings]
  );

  // Android hardware volume keys while reader is mounted
  useEffect(() => {
    const enabled = settings.volumeKeysMode !== 'off';
    setVolumeKeysEnabled(enabled);
    if (!enabled) return;

    let unsub: (() => void) | null = null;
    listenVolumeKeys((direction) => {
      const mode = settingsRef.current.volumeKeysMode;
      if (mode === 'speed') {
        adjustWpm(direction === 'up' ? WPM_STEP : -WPM_STEP);
      } else if (mode === 'pause') {
        togglePlay();
      }
    }).then((fn) => {
      unsub = fn;
    });

    return () => {
      unsub?.();
      setVolumeKeysEnabled(false);
    };
  }, [settings.volumeKeysMode, adjustWpm, togglePlay]);

  // Keyboard shortcuts for desktop/browser testing
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'Space') {
        e.preventDefault();
        togglePlay();
      } else if (e.code === 'ArrowLeft') {
        e.preventDefault();
        jumpTo(indexRef.current - 1);
      } else if (e.code === 'ArrowRight') {
        e.preventDefault();
        jumpTo(indexRef.current + 1);
      } else if (e.code === 'ArrowUp') {
        e.preventDefault();
        adjustWpm(WPM_STEP);
      } else if (e.code === 'ArrowDown') {
        e.preventDefault();
        adjustWpm(-WPM_STEP);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [togglePlay, jumpTo, adjustWpm]);

  const scheduleHideBrightnessHud = useCallback(() => {
    if (brightnessHideTimerRef.current !== null) {
      window.clearTimeout(brightnessHideTimerRef.current);
    }
    brightnessHideTimerRef.current = window.setTimeout(() => {
      setBrightnessHud((prev) => ({ ...prev, visible: false }));
    }, 1500);
  }, []);

  const handleResetBrightnessAuto = useCallback(
    (e: React.MouseEvent | React.TouchEvent) => {
      e.stopPropagation();
      setScreenBrightness(null);
      onChangeSettings({ brightness: null });
      setBrightnessHud((prev) => ({ ...prev, value: null, visible: true }));
      scheduleHideBrightnessHud();
    },
    [onChangeSettings, scheduleHideBrightnessHud]
  );

  // Touch gestures on the central stage:
  // - vertical swipe on left or right edge = brightness slider (like Librera)
  // - horizontal swipe = seek words
  // - tap = play/pause
  const handleTouchStart = (e: React.TouchEvent) => {
    const t = e.touches[0];
    if (!t) return;
    const width = window.innerWidth || 360;
    const edgeZone = Math.max(56, width * 0.24);
    const edgeSide: 'left' | 'right' | null =
      t.clientX <= edgeZone
        ? 'left'
        : t.clientX >= width - edgeZone
          ? 'right'
          : null;
    const startBrightness = settingsRef.current.brightness ?? 0.5;
    touchStartRef.current = {
      x: t.clientX,
      y: t.clientY,
      time: Date.now(),
      edgeSide,
      startBrightness,
      mode: 'idle',
      lastBrightness: startBrightness,
    };
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    const start = touchStartRef.current;
    if (!start || !start.edgeSide) return;
    const t = e.touches[0];
    if (!t) return;

    const dx = t.clientX - start.x;
    const dy = t.clientY - start.y;

    if (
      start.mode === 'idle' &&
      Math.abs(dy) > 12 &&
      Math.abs(dy) > Math.abs(dx) * 1.15
    ) {
      start.mode = 'brightness';
    }

    if (start.mode === 'brightness') {
      const next = Math.max(0.01, Math.min(1, start.startBrightness - dy / 260));
      start.lastBrightness = next;
      setScreenBrightness(next);
      if (brightnessHideTimerRef.current !== null) {
        window.clearTimeout(brightnessHideTimerRef.current);
      }
      setBrightnessHud({
        visible: true,
        value: next,
        side: start.edgeSide,
      });
    }
  };

  const handleTouchEnd = (e: React.TouchEvent) => {
    const start = touchStartRef.current;
    touchStartRef.current = null;
    if (!start) return;

    if (start.mode === 'brightness') {
      const saved = Number(start.lastBrightness.toFixed(2));
      onChangeSettings({ brightness: saved });
      scheduleHideBrightnessHud();
      return;
    }

    const t = e.changedTouches[0];
    if (!t) return;

    const dx = t.clientX - start.x;
    const dy = t.clientY - start.y;
    const absX = Math.abs(dx);
    const absY = Math.abs(dy);

    // Horizontal swipe
    if (absX > 36 && absX > absY * 1.4) {
      const step = absX > 120 ? 10 : 1;
      if (dx > 0) {
        // Swipe right -> rewind
        jumpTo(indexRef.current - step);
      } else {
        // Swipe left -> forward
        jumpTo(indexRef.current + step);
      }
      return;
    }

    // Tap
    if (absX < 15 && absY < 15) {
      togglePlay();
    }
  };

  const stageBoxRef = useRef<HTMLDivElement | null>(null);
  const [stageWidth, setStageWidth] = useState<number>(() =>
    typeof window !== 'undefined' ? Math.min(window.innerWidth - 24, 576) : 360
  );

  useEffect(() => {
    const el = stageBoxRef.current;
    if (!el) return;
    const update = () => {
      if (el.clientWidth > 0) setStageWidth(el.clientWidth);
    };
    update();
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(update);
      ro.observe(el);
      return () => ro.disconnect();
    }
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, []);

  const currentToken = tokens[index];
  const wordsLeft = Math.max(0, tokens.length - 1 - index);
  const progressPct =
    tokens.length > 1 ? Math.round((index / (tokens.length - 1)) * 100) : 100;

  const currentChapterTitle = useMemo(() => {
    const chs = book.chapters;
    if (!chs || chs.length === 0) return null;
    let active: string | null = null;
    for (let i = 0; i < chs.length; i++) {
      if (chs[i].wordIndex <= index) {
        active = chs[i].title;
      } else {
        break;
      }
    }
    return active;
  }, [book.chapters, index]);

  const contextBefore = useMemo(() => {
    if (!settings.showContextLines || index <= 0) return '';
    const start = Math.max(0, index - 24);
    return tokens
      .slice(start, index)
      .map((t) => t.raw)
      .join(' ');
  }, [settings.showContextLines, tokens, index]);

  const contextAfter = useMemo(() => {
    if (!settings.showContextLines || index >= tokens.length - 1) return '';
    return tokens
      .slice(index + 1, index + 25)
      .map((t) => t.raw)
      .join(' ');
  }, [settings.showContextLines, tokens, index]);

  // Keep font size strictly constant for all normal words; only shrink when
  // a very long word's left or right half would physically overflow the screen edge.
  const dynamicFontSize = useMemo(() => {
    if (!currentToken) return settings.fontSize;
    const halfAvail = Math.max(100, stageWidth / 2 - 10);
    const ctx = getMeasureCtx();
    if (ctx) {
      ctx.font = `500 ${settings.fontSize}px ${FONT_FAMILY_MEASURE[settings.font]}`;
      const orpHalf = ctx.measureText(currentToken.orp).width / 2;
      const leftPx = ctx.measureText(currentToken.left).width + orpHalf;
      const rightPx = ctx.measureText(currentToken.right).width + orpHalf;
      const neededHalf = Math.max(leftPx, rightPx);
      if (neededHalf <= halfAvail) return settings.fontSize;
      return Math.max(18, Math.floor(settings.fontSize * (halfAvail / neededHalf)));
    }
    // Fallback if canvas context unavailable
    const maxHalf = Math.max(currentToken.left.length, currentToken.right.length);
    const estHalfPx = (maxHalf + 0.5) * settings.fontSize * 0.58;
    if (estHalfPx <= halfAvail) return settings.fontSize;
    return Math.max(18, Math.floor(settings.fontSize * (halfAvail / estHalfPx)));
  }, [currentToken, settings.fontSize, settings.font, stageWidth]);

  return (
    <div
      className="h-full flex flex-col justify-between transition-colors duration-200"
      style={{
        backgroundColor: 'var(--reader-bg)',
        color: 'var(--text-primary)',
      }}
    >
      {/* Top Bar: Back + Book Title + Current Chapter */}
      <header
        className={`safe-top px-3 pb-2 flex items-center gap-2 transition-opacity duration-300 ${
          isPlaying ? 'opacity-25 hover:opacity-100' : 'opacity-100'
        }`}
      >
        <IconButton
          icon={<ArrowLeft className="w-5 h-5" />}
          variant="ghost"
          size="md"
          aria-label="Назад в библиотеку"
          onClick={() => {
            setIsPlaying(false);
            onSaveProgress(book.id, indexRef.current);
            onBack();
          }}
        />

        <div className="min-w-0 flex-1 text-center pr-10">
          <div className="text-sm font-medium truncate">{book.title}</div>
          {currentChapterTitle && (
            <div className="text-[11px] font-medium truncate text-[var(--color-accent)] mt-0.5">
              {currentChapterTitle}
            </div>
          )}
          <div className="text-[11px] text-[var(--text-muted)] tabular-nums">
            {progressPct}% · осталось {formatRemainingTime(wordsLeft, settings.wpm)}
          </div>
        </div>
      </header>

      {/* Center RSVP Stage */}
      <div
        className="relative flex-1 flex flex-col items-center justify-center px-3 cursor-pointer select-none touch-none"
        onClick={(e) => {
          // Avoid double trigger on touch devices (handled in onTouchEnd)
          if (e.detail === 0) return;
          togglePlay();
        }}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={(e) => {
          e.preventDefault();
          handleTouchEnd(e);
        }}
      >
        {/* Librera-style vertical brightness slider HUD */}
        {brightnessHud.visible && (
          <div
            onClick={(e) => e.stopPropagation()}
            onTouchStart={(e) => e.stopPropagation()}
            onTouchEnd={(e) => e.stopPropagation()}
            className={`absolute top-1/2 -translate-y-1/2 z-20 flex flex-col items-center gap-2 rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)]/95 px-2.5 py-3 shadow-lg backdrop-blur-sm ${
              brightnessHud.side === 'left' ? 'left-3' : 'right-3'
            }`}
          >
            <Sun className="w-4 h-4 text-[var(--color-accent)] shrink-0" />
            <div className="relative w-2 h-36 rounded-full bg-[var(--color-border)] overflow-hidden">
              <div
                className="absolute bottom-0 left-0 right-0 rounded-full bg-[var(--color-accent)] transition-all duration-75"
                style={{
                  height: `${Math.round((brightnessHud.value ?? 0.5) * 100)}%`,
                }}
              />
            </div>
            <span className="text-[11px] font-semibold tabular-nums text-[var(--text-primary)]">
              {brightnessHud.value === null
                ? 'Авто'
                : `${Math.round(brightnessHud.value * 100)}%`}
            </span>
            {brightnessHud.value !== null && (
              <button
                type="button"
                onClick={handleResetBrightnessAuto}
                className="text-[10px] font-medium px-1.5 py-0.5 rounded-md bg-[var(--color-base)] border border-[var(--color-border)] text-[var(--text-secondary)] active:scale-95"
              >
                Авто
              </button>
            )}
          </div>
        )}
        {/* 3 subtle lines BEFORE current word */}
        {settings.showContextLines && (
          <div
            aria-hidden="true"
            className={`context-fade-top w-full max-w-xl px-2 mb-5 h-[4.5em] flex flex-col justify-end overflow-hidden text-center text-[13px] leading-relaxed text-[var(--text-muted)] transition-opacity duration-200 ${
              FONT_CLASS[settings.font]
            } ${isPlaying ? 'opacity-45' : 'opacity-65'}`}
          >
            <p className="m-0">{contextBefore}</p>
          </div>
        )}

        <div ref={stageBoxRef} className="w-full max-w-xl relative py-8">
          {/* Focus guides */}
          {settings.showGuides && (
            <>
              <div
                className="absolute top-0 left-0 right-0 h-[1px]"
                style={{ backgroundColor: 'var(--reader-guide)' }}
              />
              <div
                className="absolute top-0 left-1/2 -translate-x-1/2 w-[2px] h-3.5"
                style={{ backgroundColor: 'var(--reader-guide)' }}
              />
              <div
                className="absolute bottom-0 left-0 right-0 h-[1px]"
                style={{ backgroundColor: 'var(--reader-guide)' }}
              />
              <div
                className="absolute bottom-0 left-1/2 -translate-x-1/2 w-[2px] h-3.5"
                style={{ backgroundColor: 'var(--reader-guide)' }}
              />
            </>
          )}

          {/* Fixed-ORP 3-column grid: center column is ALWAYS locked to X = 50% */}
          {currentToken ? (
            <div
              className={`grid w-full items-baseline leading-none ${FONT_CLASS[settings.font]}`}
              style={{
                gridTemplateColumns: '1fr auto 1fr',
                fontSize: `${dynamicFontSize}px`,
              }}
            >
              <span className="text-right whitespace-pre">
                {currentToken.left}
              </span>
              <span
                className="text-center font-medium"
                style={{ color: settings.orpColor }}
              >
                {currentToken.orp}
              </span>
              <span className="text-left whitespace-pre">
                {currentToken.right}
              </span>
            </div>
          ) : (
            <div className="text-center text-[var(--text-muted)]">Нет слов</div>
          )}
        </div>

        {/* 3 subtle lines AFTER current word */}
        {settings.showContextLines && (
          <div
            aria-hidden="true"
            className={`context-fade-bottom w-full max-w-xl px-2 mt-5 h-[4.5em] overflow-hidden text-center text-[13px] leading-relaxed text-[var(--text-muted)] transition-opacity duration-200 ${
              FONT_CLASS[settings.font]
            } ${isPlaying ? 'opacity-45' : 'opacity-65'}`}
          >
            <p className="m-0 line-clamp-3">{contextAfter}</p>
          </div>
        )}
      </div>

      {/* Status strip above toolbar: Speed readout + compact gesture icon hints */}
      <div
        className={`px-4 py-1.5 flex items-center justify-between gap-2 transition-opacity duration-300 ${
          isPlaying && !wpmFlash ? 'opacity-30' : 'opacity-90'
        }`}
      >
        <div
          className={`text-xs font-medium tabular-nums transition-all duration-150 ${
            wpmFlash
              ? 'text-[var(--color-accent)] scale-105 font-semibold'
              : 'text-[var(--text-secondary)]'
          }`}
        >
          {settings.wpm} слов/мин
        </div>

        <div
          className="flex items-center gap-3 text-[11px] text-[var(--text-muted)]"
          aria-label="Подсказки жестов"
        >
          <span className="inline-flex items-center gap-1" title="Тап — старт/пауза">
            <Hand className="w-3.5 h-3.5" />
            <span>{isPlaying ? 'пауза' : 'старт'}</span>
          </span>
          <span className="inline-flex items-center gap-1" title="Свайп влево/вправо — перемотка">
            <MoveHorizontal className="w-3.5 h-3.5" />
          </span>
          <span
            className="inline-flex items-center gap-0.5"
            title="Свайп вверх/вниз по краям — яркость"
          >
            <Sun className="w-3.5 h-3.5" />
            <ArrowUpDown className="w-3 h-3 opacity-80" />
          </span>
        </div>
      </div>

      {/* Bottom Controls */}
      <footer
        className={`safe-bottom px-4 pt-3 space-y-3 border-t border-[var(--color-border)] bg-[var(--color-surface)]/95 backdrop-blur transition-opacity duration-300 ${
          isPlaying ? 'opacity-30 hover:opacity-100' : 'opacity-100'
        }`}
      >
        {/* Word progress scrubber */}
        <div className="space-y-1">
          <input
            type="range"
            min={0}
            max={Math.max(0, tokens.length - 1)}
            value={index}
            onChange={(e) => jumpTo(Number(e.target.value))}
            aria-label="Позиция в тексте"
            className="rsvp-slider"
          />
          <div className="flex justify-between text-[11px] text-[var(--text-muted)] tabular-nums">
            <span>
              Слово {(index + 1).toLocaleString('ru-RU')} из{' '}
              {tokens.length.toLocaleString('ru-RU')}
            </span>
            <span>{progressPct}%</span>
          </div>
        </div>

        {/* Action row: TOC | -10 | +10 | Settings */}
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => {
              setIsPlaying(false);
              onSetChaptersOpen(true);
            }}
            aria-label="Оглавление"
            className="w-11 h-10 rounded-xl border border-[var(--color-border)] bg-[var(--color-base)] flex items-center justify-center text-[var(--text-secondary)] active:scale-95 transition shrink-0"
          >
            <List className="w-5 h-5" />
          </button>

          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => jumpTo(indexRef.current - 10)}
              aria-label="Назад на 10 слов"
              className="px-4 h-10 rounded-xl border border-[var(--color-border)] bg-[var(--color-base)] flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)] active:scale-95 transition"
            >
              <Rewind className="w-4 h-4" />
              <span>−10</span>
            </button>

            <button
              type="button"
              onClick={() => jumpTo(indexRef.current + 10)}
              aria-label="Вперёд на 10 слов"
              className="px-4 h-10 rounded-xl border border-[var(--color-border)] bg-[var(--color-base)] flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)] active:scale-95 transition"
            >
              <span>+10</span>
              <FastForward className="w-4 h-4" />
            </button>
          </div>

          <button
            type="button"
            onClick={() => {
              setIsPlaying(false);
              onOpenSettings();
            }}
            aria-label="Настройки чтения"
            className="w-11 h-10 rounded-xl border border-[var(--color-border)] bg-[var(--color-base)] flex items-center justify-center text-[var(--text-secondary)] active:scale-95 transition shrink-0"
          >
            <SlidersHorizontal className="w-5 h-5" />
          </button>
        </div>

        {/* Speed slider 100 - 1200 WPM */}
        <div className="flex items-center gap-2.5 pt-0.5">
          <button
            type="button"
            onClick={() => adjustWpm(-WPM_STEP)}
            aria-label="Медленнее"
            className="w-10 h-10 rounded-lg border border-[var(--color-border)] flex items-center justify-center text-[var(--text-secondary)] active:scale-95 shrink-0"
          >
            <Minus className="w-4 h-4" />
          </button>

          <input
            type="range"
            min={MIN_WPM}
            max={MAX_WPM}
            step={WPM_STEP}
            value={settings.wpm}
            onChange={(e) => onChangeSettings({ wpm: Number(e.target.value) })}
            aria-label="Скорость чтения"
            className="rsvp-slider"
          />

          <button
            type="button"
            onClick={() => adjustWpm(WPM_STEP)}
            aria-label="Быстрее"
            className="w-10 h-10 rounded-lg border border-[var(--color-border)] flex items-center justify-center text-[var(--text-secondary)] active:scale-95 shrink-0"
          >
            <Plus className="w-4 h-4" />
          </button>
        </div>
      </footer>

      <Modal
        isOpen={isChaptersOpen}
        onClose={() => onSetChaptersOpen(false)}
        size="md"
        height="fixed"
      >
        <Modal.Header
          title="Оглавление"
          subtitle={
            book.chapters && book.chapters.length > 0
              ? `${book.chapters.length} глав`
              : 'Быстрая навигация'
          }
          icon={<List className="w-4 h-4" />}
          onClose={() => onSetChaptersOpen(false)}
        />
        <Modal.Body className="p-2 space-y-1">
          {book.chapters && book.chapters.length > 0 ? (
            book.chapters.map((ch, idx) => {
              const nextWordIndex = book.chapters![idx + 1]?.wordIndex ?? tokens.length;
              const isCurrent = index >= ch.wordIndex && index < nextWordIndex;
              const chPct =
                tokens.length > 1
                  ? Math.round((ch.wordIndex / (tokens.length - 1)) * 100)
                  : 0;
              return (
                <button
                  key={`${ch.wordIndex}-${idx}`}
                  type="button"
                  onClick={() => {
                    jumpTo(ch.wordIndex);
                    onSetChaptersOpen(false);
                  }}
                  className={`w-full text-left px-3 py-2.5 rounded-lg flex items-center justify-between gap-3 transition ${
                    isCurrent
                      ? 'bg-[var(--color-accent)]/15 text-[var(--color-accent)] font-medium'
                      : 'hover:bg-[var(--color-surface-hover)] text-[var(--text-primary)]'
                  }`}
                >
                  <span className="text-sm line-clamp-2">{ch.title}</span>
                  <span className="text-xs text-[var(--text-muted)] tabular-nums shrink-0">
                    {chPct}%
                  </span>
                </button>
              );
            })
          ) : (
            <div className="p-3 text-sm text-[var(--text-muted)] text-center">
              В этой книге главы не размечены. Если книга добавлена в старой версии — удалите её и откройте заново.
            </div>
          )}
        </Modal.Body>
      </Modal>
    </div>
  );
};
