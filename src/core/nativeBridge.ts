import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import type { FolderBookEntry, WebDavEntry } from '../types';

export type IncomingImportPayload =
  | { kind: 'file'; name: string; base64: string }
  | { kind: 'text'; text: string; title?: string }
  | { kind: 'error'; message: string };

export interface NativeBookMeta {
  title?: string;
  author?: string;
  coverDataUrl?: string;
}

interface FastReadNativePlugin {
  pickBookFolder(): Promise<{ uri: string; name: string }>;
  getSavedFolder(): Promise<{ uri: string | null; name: string | null }>;
  clearSavedFolder(): Promise<void>;
  scanFolder(options?: { uri?: string }): Promise<{ files: FolderBookEntry[] }>;
  readContentUri(options: { uri: string }): Promise<{ name: string; base64: string }>;
  extractBookMeta(options: { uri: string; name: string }): Promise<NativeBookMeta>;
  setKeepScreenOn(options: { enabled: boolean }): Promise<void>;
  setVolumeKeysEnabled(options: { enabled: boolean }): Promise<void>;
  setStatusBarStyle(options: { lightBackground: boolean }): Promise<void>;
  setStatusBarHidden(options: { hidden: boolean }): Promise<void>;
  setScreenBrightness(options: { brightness: number }): Promise<void>;
  webdavList(options: {
    url: string;
    username: string;
    password: string;
    allowSelfSigned?: boolean;
  }): Promise<{ items: WebDavEntry[] }>;
  webdavDownload(options: {
    url: string;
    username: string;
    password: string;
    allowSelfSigned?: boolean;
  }): Promise<{ name: string; base64: string }>;
  minimizeApp(): Promise<void>;
  getPendingImport(): Promise<{ item: IncomingImportPayload | null }>;
  addListener(
    eventName: 'incomingImport',
    listenerFunc: (payload: IncomingImportPayload) => void
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'volumeKey',
    listenerFunc: (payload: { direction: 'up' | 'down' }) => void
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'backPressed',
    listenerFunc: () => void
  ): Promise<PluginListenerHandle>;
}

const FastReadNative = registerPlugin<FastReadNativePlugin>('FastRead');

export const isNativeAndroid = (): boolean =>
  Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';

export function base64ToArrayBuffer(base64: string): ArrayBuffer {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

export async function setKeepScreenOn(enabled: boolean): Promise<void> {
  if (!isNativeAndroid()) return;
  try {
    await FastReadNative.setKeepScreenOn({ enabled });
  } catch {
    // Ignore on unsupported platforms
  }
}

export async function setVolumeKeysEnabled(enabled: boolean): Promise<void> {
  if (!isNativeAndroid()) return;
  try {
    await FastReadNative.setVolumeKeysEnabled({ enabled });
  } catch {
    // Ignore
  }
}

export async function setStatusBarStyle(lightBackground: boolean): Promise<void> {
  if (!isNativeAndroid()) return;
  try {
    await FastReadNative.setStatusBarStyle({ lightBackground });
  } catch {
    // Ignore
  }
}

export async function setStatusBarHidden(hidden: boolean): Promise<void> {
  if (!isNativeAndroid()) return;
  try {
    await FastReadNative.setStatusBarHidden({ hidden });
  } catch {
    // Ignore
  }
}

export async function setScreenBrightness(brightness: number | null): Promise<void> {
  if (!isNativeAndroid()) return;
  try {
    const val =
      brightness === null
        ? -1
        : Math.max(0.01, Math.min(1, brightness));
    await FastReadNative.setScreenBrightness({ brightness: val });
  } catch {
    // Ignore
  }
}

export async function listWebDavDirectory(options: {
  url: string;
  username: string;
  password: string;
  allowSelfSigned?: boolean;
}): Promise<WebDavEntry[]> {
  const res = await FastReadNative.webdavList(options);
  return res.items ?? [];
}

export async function downloadWebDavFile(options: {
  url: string;
  username: string;
  password: string;
  allowSelfSigned?: boolean;
}): Promise<{ name: string; buffer: ArrayBuffer }> {
  const res = await FastReadNative.webdavDownload(options);
  return {
    name: res.name,
    buffer: base64ToArrayBuffer(res.base64),
  };
}

export async function minimizeApp(): Promise<void> {
  if (!isNativeAndroid()) return;
  try {
    await FastReadNative.minimizeApp();
  } catch {
    // Ignore
  }
}

export async function pickBookFolder(): Promise<{ uri: string; name: string }> {
  return FastReadNative.pickBookFolder();
}

export async function getSavedFolder(): Promise<{ uri: string | null; name: string | null }> {
  if (!isNativeAndroid()) return { uri: null, name: null };
  return FastReadNative.getSavedFolder();
}

export async function scanSavedFolder(uri?: string): Promise<FolderBookEntry[]> {
  const res = await FastReadNative.scanFolder(uri ? { uri } : undefined);
  return res.files ?? [];
}

export async function readNativeBookUri(
  uri: string
): Promise<{ name: string; buffer: ArrayBuffer }> {
  const res = await FastReadNative.readContentUri({ uri });
  return {
    name: res.name,
    buffer: base64ToArrayBuffer(res.base64),
  };
}

export async function extractNativeBookMeta(
  uri: string,
  name: string
): Promise<NativeBookMeta> {
  if (!isNativeAndroid()) return {};
  try {
    return await FastReadNative.extractBookMeta({ uri, name });
  } catch {
    return {};
  }
}

export async function getPendingImport(): Promise<IncomingImportPayload | null> {
  if (!isNativeAndroid()) return null;
  try {
    const res = await FastReadNative.getPendingImport();
    return res.item ?? null;
  } catch {
    return null;
  }
}

export async function listenIncomingImports(
  handler: (payload: IncomingImportPayload) => void
): Promise<(() => void) | null> {
  if (!isNativeAndroid()) return null;
  try {
    const handle = await FastReadNative.addListener('incomingImport', handler);
    return () => {
      handle.remove();
    };
  } catch {
    return null;
  }
}

export async function listenVolumeKeys(
  handler: (direction: 'up' | 'down') => void
): Promise<(() => void) | null> {
  if (!isNativeAndroid()) return null;
  try {
    const handle = await FastReadNative.addListener('volumeKey', (ev) =>
      handler(ev.direction)
    );
    return () => {
      handle.remove();
    };
  } catch {
    return null;
  }
}

export async function listenBackPressed(
  handler: () => void
): Promise<(() => void) | null> {
  if (!isNativeAndroid()) return null;
  try {
    const handle = await FastReadNative.addListener('backPressed', handler);
    return () => {
      handle.remove();
    };
  } catch {
    return null;
  }
}
