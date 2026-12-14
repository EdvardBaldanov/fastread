import React, { useState } from 'react';
import {
  Button,
  Dropzone,
  Input,
  Modal,
  PillTabs,
  Textarea,
  useToast,
} from '@config-studio/ui';
import { ClipboardPaste, FileText, Plus, Upload } from 'lucide-react';
import { parseBookFile } from '../core/parsers';
import type { ParsedBook } from '../types';

interface AddTextModalProps {
  isOpen: boolean;
  onClose: () => void;
  onAdd: (book: ParsedBook) => Promise<void>;
}

export const AddTextModal: React.FC<AddTextModalProps> = ({
  isOpen,
  onClose,
  onAdd,
}) => {
  const toast = useToast();
  const [tab, setTab] = useState<'paste' | 'file'>('paste');
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [loading, setLoading] = useState(false);

  const resetAndClose = () => {
    setTitle('');
    setContent('');
    setLoading(false);
    onClose();
  };

  const handlePasteFromClipboard = async () => {
    try {
      const clipText = await navigator.clipboard.readText();
      if (!clipText.trim()) {
        toast.warning('Буфер обмена пуст');
        return;
      }
      setContent(clipText);
      toast.success('Текст вставлен из буфера');
    } catch {
      toast.info('Нажмите и удерживайте поле текста, чтобы вставить вручную');
    }
  };

  const handleSubmitText = async () => {
    const trimmed = content.trim();
    if (!trimmed) {
      toast.error('Введите или вставьте текст');
      return;
    }

    const derivedTitle =
      title.trim() ||
      trimmed.split(/\s+/).slice(0, 5).join(' ').slice(0, 48) +
        (trimmed.length > 48 ? '…' : '');

    setLoading(true);
    try {
      await onAdd({
        title: derivedTitle,
        sourceType: 'text',
        content: trimmed,
      });
      resetAndClose();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Ошибка добавления текста');
      setLoading(false);
    }
  };

  const handleFileSelected = async (file: File) => {
    setLoading(true);
    try {
      const parsed = await parseBookFile(file);
      await onAdd(parsed);
      resetAndClose();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Не удалось прочитать файл');
      setLoading(false);
    }
  };

  return (
    <Modal isOpen={isOpen} onClose={resetAndClose} size="md">
      <Modal.Header
        title="Добавить текст или книгу"
        icon={<Plus className="w-4 h-4" />}
        onClose={resetAndClose}
      />
      <Modal.Body className="space-y-4">
        <PillTabs
          variant="segmented"
          size="md"
          activeId={tab}
          onChange={(id) => setTab(id as 'paste' | 'file')}
          items={[
            { id: 'paste', label: 'Вставить текст', icon: <FileText className="w-4 h-4" /> },
            { id: 'file', label: 'Загрузить файл', icon: <Upload className="w-4 h-4" /> },
          ]}
        />

        {tab === 'paste' ? (
          <div className="space-y-3">
            <Input
              label="Название (необязательно)"
              placeholder="Например: Статья про память"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-[var(--text-secondary)]">
                  Текст для чтения
                </span>
                <Button
                  variant="ghost"
                  size="xs"
                  icon={<ClipboardPaste className="w-3.5 h-3.5" />}
                  onClick={handlePasteFromClipboard}
                >
                  Из буфера
                </Button>
              </div>
              <Textarea
                rows={7}
                placeholder="Вставьте сюда любой текст, статью или главу книги..."
                value={content}
                onChange={(e) => setContent(e.target.value)}
                className="select-text"
              />
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <Dropzone
              loading={loading}
              icon={<Upload className="w-7 h-7" />}
              title="Выберите файл книги"
              subtitle="EPUB, FB2, FB2.ZIP, MOBI, AZW3, DOCX и TXT"
              onFileSelected={handleFileSelected}
            />
            <p className="text-xs text-[var(--text-muted)] text-center">
              Кодировки UTF-8 и Windows-1251 определяются автоматически.
            </p>
          </div>
        )}
      </Modal.Body>
      {tab === 'paste' && (
        <Modal.Footer justify="end">
          <Button variant="ghost" onClick={resetAndClose}>
            Отмена
          </Button>
          <Button
            variant="primary"
            loading={loading}
            onClick={handleSubmitText}
          >
            Добавить и открыть
          </Button>
        </Modal.Footer>
      )}
    </Modal>
  );
};
