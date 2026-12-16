import React from 'react';
import {
  Button,
  ColorPicker,
  Modal,
  PillTabs,
  Toggle,
} from '@config-studio/ui';
import { SlidersHorizontal } from 'lucide-react';
import type {
  ReaderFont,
  ReaderSettings,
  ReaderTheme,
  VolumeKeysMode,
} from '../types';
import { createWordToken } from '../core/rsvp';

interface SettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  settings: ReaderSettings;
  onChange: (patch: Partial<ReaderSettings>) => void;
}

const PREVIEW_TOKEN = createWordToken('взрослый', false);

const FONT_CLASS: Record<ReaderFont, string> = {
  serif: 'font-reader-serif',
  sans: 'font-reader-sans',
  mono: 'font-reader-mono',
};

const ORP_PRESETS = ['#ef4444', '#f97316', '#00d2b4', '#3b82f6', '#a855f7'];

export const SettingsModal: React.FC<SettingsModalProps> = ({
  isOpen,
  onClose,
  settings,
  onChange,
}) => {
  return (
    <Modal isOpen={isOpen} onClose={onClose} size="md">
      <Modal.Header
        title="Настройки чтения"
        icon={<SlidersHorizontal className="w-4 h-4" />}
        onClose={onClose}
      />
      <Modal.Body className="space-y-5">
        {/* Live ORP Preview */}
        <div
          className="rounded-xl border py-5 px-3 relative overflow-hidden"
          style={{
            backgroundColor: 'var(--reader-bg)',
            borderColor: 'var(--color-border)',
          }}
        >
          {settings.showGuides && (
            <>
              <div
                className="absolute top-0 left-1/2 -translate-x-1/2 w-[2px] h-3"
                style={{ backgroundColor: 'var(--reader-guide)' }}
              />
              <div
                className="absolute bottom-0 left-1/2 -translate-x-1/2 w-[2px] h-3"
                style={{ backgroundColor: 'var(--reader-guide)' }}
              />
            </>
          )}
          <div
            className={`grid w-full items-baseline leading-none ${FONT_CLASS[settings.font]}`}
            style={{
              gridTemplateColumns: '1fr auto 1fr',
              fontSize: `${Math.min(settings.fontSize, 48)}px`,
            }}
          >
            <span className="text-right whitespace-pre">{PREVIEW_TOKEN.left}</span>
            <span
              className="text-center font-medium"
              style={{ color: settings.orpColor }}
            >
              {PREVIEW_TOKEN.orp}
            </span>
            <span className="text-left whitespace-pre">{PREVIEW_TOKEN.right}</span>
          </div>
        </div>

        {/* Theme */}
        <div className="space-y-2">
          <div className="text-xs font-medium uppercase tracking-wider text-[var(--text-muted)]">
            Тема
          </div>
          <PillTabs
            variant="segmented"
            size="sm"
            activeId={settings.theme}
            onChange={(id) => onChange({ theme: id as ReaderTheme })}
            items={[
              { id: 'dark', label: 'Тёмная' },
              { id: 'light', label: 'Светлая' },
              { id: 'sepia', label: 'Сепия' },
              { id: 'dark-sepia', label: 'Эспрессо' },
            ]}
          />
        </div>

        {/* Font */}
        <div className="space-y-2">
          <div className="text-xs font-medium uppercase tracking-wider text-[var(--text-muted)]">
            Шрифт
          </div>
          <PillTabs
            variant="segmented"
            size="md"
            activeId={settings.font}
            onChange={(id) => onChange({ font: id as ReaderFont })}
            items={[
              { id: 'serif', label: 'С засечками' },
              { id: 'sans', label: 'Без засечек' },
              { id: 'mono', label: 'Моно' },
            ]}
          />
        </div>

        {/* Font size */}
        <div className="space-y-2">
          <div className="flex items-center justify-between text-xs font-medium">
            <span className="uppercase tracking-wider text-[var(--text-muted)]">
              Размер слова
            </span>
            <span className="tabular-nums text-[var(--text-secondary)]">
              {settings.fontSize} px
            </span>
          </div>
          <input
            type="range"
            min={24}
            max={64}
            step={2}
            value={settings.fontSize}
            onChange={(e) => onChange({ fontSize: Number(e.target.value) })}
            className="rsvp-slider"
          />
        </div>

        {/* ORP color */}
        <ColorPicker
          label="Цвет центральной буквы"
          value={settings.orpColor}
          presets={ORP_PRESETS}
          onChange={(hex) => onChange({ orpColor: hex })}
        />

        {/* Volume keys behavior */}
        <div className="space-y-2">
          <div className="text-xs font-medium uppercase tracking-wider text-[var(--text-muted)]">
            Кнопки громкости при чтении
          </div>
          <PillTabs
            variant="segmented"
            size="sm"
            activeId={settings.volumeKeysMode}
            onChange={(id) => onChange({ volumeKeysMode: id as VolumeKeysMode })}
            items={[
              { id: 'speed', label: 'Скорость ±25' },
              { id: 'pause', label: 'Пауза / Старт' },
              { id: 'off', label: 'Выкл' },
            ]}
          />
        </div>

        {/* Toggles */}
        <div className="space-y-3 pt-1">
          <Toggle
            checked={settings.showGuides}
            onChange={(checked) => onChange({ showGuides: checked })}
            label="Направляющие фокуса"
            description="Тонкие риски сверху и снизу центральной буквы"
          />
          <Toggle
            checked={settings.showContextLines}
            onChange={(checked) => onChange({ showContextLines: checked })}
            label="Контекст вокруг слова"
            description="По 3 приглушённые строки текста выше и ниже текущего слова"
          />
          <Toggle
            checked={settings.punctuationPause}
            onChange={(checked) => onChange({ punctuationPause: checked })}
            label="Паузы на знаках препинания"
            description="Короткая задержка на точках, запятых и длинных словах"
          />
          <Toggle
            checked={settings.hideStatusBar}
            onChange={(checked) => onChange({ hideStatusBar: checked })}
            label="Скрывать панель уведомлений"
            description="Полноэкранный режим без верхней шторки (появляется по свайпу сверху)"
          />
        </div>
      </Modal.Body>
      <Modal.Footer justify="end">
        <Button variant="primary" onClick={onClose}>
          Готово
        </Button>
      </Modal.Footer>
    </Modal>
  );
};
