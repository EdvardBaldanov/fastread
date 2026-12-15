import React, { useEffect, useState } from 'react';
import { Button, Input, Modal, Toggle } from '@config-studio/ui';
import { Cloud, Trash2 } from 'lucide-react';
import { listWebDavDirectory } from '../core/nativeBridge';
import type { WebDavServer } from '../types';

interface WebDavModalProps {
  isOpen: boolean;
  initialServer?: WebDavServer | null;
  onClose: () => void;
  onSave: (server: WebDavServer) => void;
  onDelete?: (id: string) => void;
}

const PRESETS = [
  { label: 'Яндекс.Диск', url: 'https://webdav.yandex.ru/' },
  { label: 'Mail.ru', url: 'https://webdav.cloud.mail.ru/' },
  { label: 'Nextcloud', url: 'https://example.com/remote.php/dav/files/USER/' },
];

export const WebDavModal: React.FC<WebDavModalProps> = ({
  isOpen,
  initialServer,
  onClose,
  onSave,
  onDelete,
}) => {
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [allowSelfSigned, setAllowSelfSigned] = useState(false);
  const [testing, setTesting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setName(initialServer?.name ?? '');
    setUrl(initialServer?.url ?? '');
    setUsername(initialServer?.username ?? '');
    setPassword(initialServer?.password ?? '');
    setAllowSelfSigned(Boolean(initialServer?.allowSelfSigned));
    setError(null);
    setTesting(false);
  }, [isOpen, initialServer]);

  const handleSave = async () => {
    const cleanUrl = url.trim();
    if (!cleanUrl) {
      setError('Укажите адрес WebDAV-сервера');
      return;
    }
    if (!/^https?:\/\//i.test(cleanUrl)) {
      setError('URL должен начинаться с https:// или http://');
      return;
    }

    setTesting(true);
    setError(null);
    try {
      await listWebDavDirectory({
        url: cleanUrl,
        username: username.trim(),
        password,
        allowSelfSigned,
      });

      const derivedName =
        name.trim() ||
        (() => {
          try {
            return new URL(cleanUrl).hostname;
          } catch {
            return 'WebDAV';
          }
        })();

      onSave({
        id:
          initialServer?.id ??
          `dav-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        name: derivedName,
        url: cleanUrl.endsWith('/') ? cleanUrl : `${cleanUrl}/`,
        username: username.trim(),
        password,
        allowSelfSigned,
      });
      onClose();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Не удалось подключиться к серверу'
      );
    } finally {
      setTesting(false);
    }
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} size="md">
      <Modal.Header
        title={initialServer ? 'Настройка WebDAV' : 'Подключить WebDAV'}
        onClose={onClose}
      />
      <Modal.Body className="space-y-4">
        {/* Quick presets */}
        {!initialServer && (
          <div className="space-y-1.5">
            <div className="text-[11px] font-medium uppercase tracking-wider text-[var(--text-muted)]">
              Быстрый выбор
            </div>
            <div className="flex flex-wrap gap-1.5">
              {PRESETS.map((p) => (
                <button
                  key={p.label}
                  type="button"
                  onClick={() => {
                    setName(p.label);
                    setUrl(p.url);
                    setError(null);
                  }}
                  className="text-xs px-2.5 py-1 rounded-lg border border-[var(--color-border)] bg-[var(--color-base)] text-[var(--text-secondary)] hover:border-[var(--color-accent)] transition-colors"
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>
        )}

        <Input
          label="Название"
          placeholder="Например: Мои книги"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />

        <Input
          label="Адрес сервера (URL)"
          placeholder="https://webdav.yandex.ru/"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
        />

        <Input
          label="Логин"
          placeholder="user@example.com"
          value={username}
          onChange={(e) => setUsername(e.target.value)}
        />

        <Input
          label="Пароль (или пароль приложения)"
          type="password"
          placeholder="••••••••"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />

        <Toggle
          checked={allowSelfSigned}
          onChange={setAllowSelfSigned}
          label="Самоподписанный SSL-сертификат"
          description="Включите для домашнего NAS или локального Nextcloud"
        />

        {error && (
          <div className="text-xs text-red-400 bg-red-500/10 border border-red-500/30 rounded-lg px-3 py-2">
            {error}
          </div>
        )}
      </Modal.Body>
      <Modal.Footer justify="between">
        {initialServer && onDelete ? (
          <Button
            variant="danger"
            size="sm"
            icon={<Trash2 className="w-4 h-4" />}
            onClick={() => {
              onDelete(initialServer.id);
              onClose();
            }}
          >
            Удалить
          </Button>
        ) : (
          <div />
        )}
        <div className="flex items-center gap-2">
          <Button variant="ghost" onClick={onClose}>
            Отмена
          </Button>
          <Button
            variant="primary"
            loading={testing}
            icon={<Cloud className="w-4 h-4" />}
            onClick={handleSave}
          >
            Проверить и сохранить
          </Button>
        </div>
      </Modal.Footer>
    </Modal>
  );
};
