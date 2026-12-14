import JSZip from 'jszip';
import type { FoliateBook, FoliateMetadata, FoliateTocItem } from 'foliate-js/epub.js';
import type { BookChapter, BookSourceType, ParsedBook } from '../types';
import { tokenizeText } from './rsvp';

function stripExtension(filename: string): string {
  return (
    filename
      .replace(/\.fb2\.zip$/i, '')
      .replace(/\.(txt|fb2|fbz|epub|mobi|azw|azw3|kf8|docx|zip)$/i, '')
      .trim() || 'Без названия'
  );
}

export function decodeTextBuffer(buffer: ArrayBuffer, encodingHint?: string): string {
  if (encodingHint) {
    try {
      return new TextDecoder(encodingHint).decode(buffer);
    } catch {
      // Fallback to auto-detection below
    }
  }

  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    try {
      return new TextDecoder('windows-1251').decode(buffer);
    } catch {
      return new TextDecoder('utf-8').decode(buffer);
    }
  }
}

function detectXmlEncoding(buffer: ArrayBuffer): string | undefined {
  const headBytes = new Uint8Array(buffer.slice(0, 512));
  const asciiHead = Array.from(headBytes)
    .map((b) => (b < 128 ? String.fromCharCode(b) : ' '))
    .join('');
  const match = asciiHead.match(/encoding=["']([^"']+)["']/i);
  return match?.[1];
}

function isZipBuffer(buffer: ArrayBuffer): boolean {
  if (buffer.byteLength < 4) return false;
  const b = new Uint8Array(buffer, 0, 4);
  return b[0] === 0x50 && b[1] === 0x4b && (b[2] === 0x03 || b[2] === 0x05 || b[2] === 0x07);
}

function parseXmlResilient(xmlText: string): Document {
  const parser = new DOMParser();
  let doc = parser.parseFromString(xmlText, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length === 0) {
    return doc;
  }

  // Fix common unescaped ampersands in older FB2 / EPUB files
  const sanitized = xmlText.replace(
    /&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[\da-fA-F]+);)/g,
    '&amp;'
  );
  doc = parser.parseFromString(sanitized, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length === 0) {
    return doc;
  }

  return parser.parseFromString(xmlText, 'text/html');
}

function firstByLocalName(root: Document | Element, localName: string): Element | null {
  const ns = root.getElementsByTagNameNS('*', localName);
  if (ns.length > 0) return ns[0];
  const plain = root.getElementsByTagName(localName);
  return plain.length > 0 ? plain[0] : null;
}

function allByLocalName(root: Document | Element, localName: string): Element[] {
  const ns = Array.from(root.getElementsByTagNameNS('*', localName));
  if (ns.length > 0) return ns;
  return Array.from(root.getElementsByTagName(localName));
}

function extractLangString(val: unknown): string | undefined {
  if (!val) return undefined;
  if (typeof val === 'string') return val.replace(/\s+/g, ' ').trim() || undefined;
  if (typeof val === 'object') {
    const rec = val as Record<string, unknown>;
    const preferred = rec.ru ?? rec.en ?? Object.values(rec)[0];
    if (typeof preferred === 'string') {
      return preferred.replace(/\s+/g, ' ').trim() || undefined;
    }
  }
  return undefined;
}

function extractFoliateMeta(
  meta: FoliateMetadata | undefined,
  fallbackTitle: string
): { title: string; author?: string } {
  const title = extractLangString(meta?.title) || fallbackTitle;
  let author: string | undefined;

  const rawAuthor = meta?.author;
  if (rawAuthor) {
    const list = Array.isArray(rawAuthor) ? rawAuthor : [rawAuthor];
    const names = list
      .map((entry) =>
        typeof entry === 'string'
          ? entry.trim()
          : extractLangString((entry as { name?: unknown })?.name)
      )
      .filter((s): s is string => Boolean(s));
    if (names.length > 0) {
      author = names.join(', ');
    }
  }

  return { title, author };
}

const BLOCK_TAGS = new Set([
  'p',
  'div',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'li',
  'blockquote',
  'pre',
  'tr',
  'td',
  'th',
  'section',
  'article',
  'aside',
  'header',
  'footer',
  'figure',
  'figcaption',
  'dt',
  'dd',
  'hr',
]);

const SKIP_TAGS = new Set(['script', 'style', 'svg', 'nav', 'head', 'noscript', 'template']);

/**
 * Extracts ALL visible text from a chapter Document in exact reading order,
 * preserving paragraph breaks across <p>, <div>, <h1>-<h6>, <li>, <br>, etc.
 * Never drops text inside <div> even when <h1>/<p> tags are also present.
 */
function extractTextFromDocument(doc: Document): string[] {
  const root = doc.body ?? doc.documentElement;
  if (!root) return [];

  const paragraphs: string[] = [];
  let buffer = '';

  const flush = () => {
    const cleaned = buffer.replace(/\s+/g, ' ').trim();
    if (cleaned) {
      paragraphs.push(cleaned);
    }
    buffer = '';
  };

  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      buffer += node.nodeValue ?? '';
      return;
    }

    if (node.nodeType !== Node.ELEMENT_NODE) return;

    const el = node as Element;
    const tag = el.localName.toLowerCase();
    if (SKIP_TAGS.has(tag)) return;

    if (tag === 'br') {
      flush();
      return;
    }

    const isBlock = BLOCK_TAGS.has(tag);
    if (isBlock) flush();

    for (let child = el.firstChild; child; child = child.nextSibling) {
      walk(child);
    }

    if (isBlock) flush();
  };

  walk(root);
  flush();

  return paragraphs;
}

function extractChapterHeading(doc: Document): string | null {
  const heading = doc.querySelector(
    'h1, h2, h3, .title1, .title2, .title, .chapter-title, .heading'
  );
  const hText = heading?.textContent?.replace(/\s+/g, ' ').trim();
  if (hText && hText.length <= 120) return hText;

  const titleText = doc.querySelector('title')?.textContent?.replace(/\s+/g, ' ').trim();
  if (titleText && titleText.length <= 120) return titleText;
  return null;
}

function normalizeHrefKey(href: string): string {
  const noAnchor = href.split('#')[0].split('?')[0].replace(/^\.?\//, '');
  try {
    return decodeURIComponent(noAnchor).toLowerCase();
  } catch {
    return noAnchor.toLowerCase();
  }
}

function buildTocLabelMap(items?: FoliateTocItem[]): Map<string, string> {
  const map = new Map<string, string>();
  if (!items || items.length === 0) return map;

  const visit = (list: FoliateTocItem[]) => {
    for (const item of list) {
      const label = item.label?.replace(/\s+/g, ' ').trim();
      if (label && item.href) {
        const full = normalizeHrefKey(item.href);
        if (full && !map.has(full)) {
          map.set(full, label);
        }
        const base = full.includes('/') ? full.slice(full.lastIndexOf('/') + 1) : full;
        if (base && !map.has(base)) {
          map.set(base, label);
        }
      }
      if (item.subitems && item.subitems.length > 0) {
        visit(item.subitems);
      }
    }
  };

  visit(items);
  return map;
}

function lookupTocLabel(map: Map<string, string>, sectionId: string): string | null {
  if (!sectionId || map.size === 0) return null;
  const full = normalizeHrefKey(sectionId);
  if (map.has(full)) return map.get(full)!;
  const base = full.includes('/') ? full.slice(full.lastIndexOf('/') + 1) : full;
  if (map.has(base)) return map.get(base)!;
  return null;
}

function isLikelyTocSection(sectionId: string, doc: Document): boolean {
  const lower = sectionId.toLowerCase();
  const base = lower.includes('/') ? lower.slice(lower.lastIndexOf('/') + 1) : lower;
  if (/^(toc|nav|contents|tableofcontents)\.(xhtml|html|htm)$/.test(base)) {
    return true;
  }

  // Detect EPUB2 TOC pages where almost all text is inside <a> links
  const body = doc.body ?? doc.documentElement;
  if (!body) return false;
  const links = body.querySelectorAll('a');
  if (links.length >= 5) {
    const totalLen = (body.textContent ?? '').replace(/\s+/g, '').length;
    let linkLen = 0;
    links.forEach((a) => {
      linkLen += (a.textContent ?? '').replace(/\s+/g, '').length;
    });
    if (totalLen > 0 && linkLen / totalLen > 0.75) {
      return true;
    }
  }
  return false;
}

function extractTextFromHtml(html: string): { paragraphs: string[]; heading: string | null; isToc: boolean } {
  // Expand XHTML self-closing raw-text tags (e.g. <title/>) which otherwise
  // swallow the entire document body when parsed with the HTML5 text/html parser.
  const htmlSafe = html.replace(
    /<(title|script|style|textarea|iframe|noembed|noframes|xmp)(\b[^>]*?)\s*\/>/gi,
    '<$1$2></$1>'
  );
  const parser = new DOMParser();
  const doc = parser.parseFromString(htmlSafe, 'text/html');
  return {
    paragraphs: extractTextFromDocument(doc),
    heading: extractChapterHeading(doc),
    isToc: isLikelyTocSection('', doc),
  };
}

async function extractFoliateBook(
  book: FoliateBook,
  sourceType: BookSourceType,
  fallbackTitle: string,
  loadSectionHtml?: (sectionId: unknown) => Promise<string | null>
): Promise<ParsedBook> {
  try {
    const { title, author } = extractFoliateMeta(book.metadata, fallbackTitle);
    const sections = book.sections ?? [];
    const tocMap = buildTocLabelMap(book.toc);
    const paragraphs: string[] = [];
    const chapters: BookChapter[] = [];
    let wordOffset = 0;

    for (const section of sections) {
      if (section.linear === 'no') continue;

      let sectionParagraphs: string[] = [];
      let heading: string | null = null;
      let isToc = false;
      const sectionIdStr = typeof section.id === 'string' ? section.id : '';

      // Prefer forgiving text/html parsing of raw section HTML when available
      // (avoids strict application/xhtml+xml <parsererror> dropping entire chapters)
      if (loadSectionHtml && sectionIdStr) {
        try {
          const rawHtml = await loadSectionHtml(sectionIdStr);
          if (rawHtml) {
            const parsedHtml = extractTextFromHtml(rawHtml);
            sectionParagraphs = parsedHtml.paragraphs;
            heading = parsedHtml.heading;
            isToc =
              parsedHtml.isToc ||
              isLikelyTocSection(sectionIdStr, new DOMParser().parseFromString(rawHtml, 'text/html'));
          }
        } catch {
          // Fall through to createDocument()
        }
      }

      if (sectionParagraphs.length === 0 && section.createDocument) {
        try {
          const doc = await section.createDocument();
          if (doc && doc.getElementsByTagName('parsererror').length === 0) {
            sectionParagraphs = extractTextFromDocument(doc);
            heading = extractChapterHeading(doc);
            isToc = isLikelyTocSection(sectionIdStr, doc);
          }
        } catch {
          // Fall through to section.load()
        }
      }

      if (sectionParagraphs.length === 0 && section.load) {
        try {
          const url = await section.load();
          if (url && typeof fetch === 'function') {
            const resp = await fetch(url);
            if (resp.ok) {
              const rawHtml = await resp.text();
              const parsedHtml = extractTextFromHtml(rawHtml);
              sectionParagraphs = parsedHtml.paragraphs;
              heading = parsedHtml.heading;
              isToc = parsedHtml.isToc;
            }
          }
        } catch {
          // Skip broken individual section
        }
      }

      // Skip standalone TOC/nav pages when the book has multiple sections
      if (isToc && sections.length > 2) {
        continue;
      }

      if (sectionParagraphs.length > 0) {
        const chapterTitle = lookupTocLabel(tocMap, sectionIdStr) ?? heading;
        if (chapterTitle) {
          chapters.push({ title: chapterTitle, wordIndex: wordOffset });
        }
        const sectionText = sectionParagraphs.join('\n\n');
        wordOffset += tokenizeText(sectionText).length;
        paragraphs.push(...sectionParagraphs);
      }
    }

    const content = paragraphs.join('\n\n').trim();
    if (!content) {
      throw new Error('foliate-js extracted empty content');
    }

    return {
      title,
      author,
      sourceType,
      content,
      chapters: chapters.length > 1 ? chapters : undefined,
    };
  } finally {
    try {
      book.destroy?.();
    } catch {
      // Ignore cleanup errors
    }
  }
}

/**
 * Builds a JSZip-backed loader compatible with foliate-js EPUB (works reliably in Android WebView & jsdom).
 */
function makeFoliateZipLoader(zip: JSZip) {
  const entries = Object.values(zip.files)
    .filter((f) => !f.dir)
    .map((f) => ({ filename: f.name }));

  const loadText = async (name: string): Promise<string | null> => {
    const entry = findZipEntry(zip, name);
    if (!entry) return null;
    const buf = await entry.async('arraybuffer');
    return decodeTextBuffer(buf, detectXmlEncoding(buf));
  };

  const loadBlob = async (name: string, type?: string): Promise<Blob | null> => {
    const entry = findZipEntry(zip, name);
    if (!entry) return null;
    const buf = await entry.async('arraybuffer');
    return new Blob([buf], type ? { type } : undefined);
  };

  const getSize = (name: string): number => {
    const entry = findZipEntry(zip, name) as
      | (JSZip.JSZipObject & { _data?: { uncompressedSize?: number } })
      | null;
    return entry?._data?.uncompressedSize ?? 0;
  };

  return { entries, loadText, loadBlob, getSize };
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function guessImageMime(filename: string): string {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.gif')) return 'image/gif';
  return 'image/jpeg';
}

async function compressDataUrl(dataUrl: string): Promise<string> {
  if (typeof Image === 'undefined' || typeof document === 'undefined') {
    return dataUrl;
  }
  // Skip compression if already small enough (< 45 KB)
  if (dataUrl.length < 60_000) return dataUrl;

  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const maxW = 180;
        const scale = img.width > maxW ? maxW / img.width : 1;
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(dataUrl);
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL('image/jpeg', 0.78));
      } catch {
        resolve(dataUrl);
      }
    };
    img.onerror = () => resolve(dataUrl);
    img.src = dataUrl;
  });
}

function extractFb2CoverDataUrl(doc: Document): string | undefined {
  const coverpage = firstByLocalName(doc, 'coverpage');
  if (!coverpage) return undefined;
  const imgEl = firstByLocalName(coverpage, 'image');
  if (!imgEl) return undefined;

  let href =
    imgEl.getAttribute('l:href') ??
    imgEl.getAttribute('xlink:href') ??
    imgEl.getAttribute('href') ??
    '';
  if (!href) {
    for (const attr of Array.from(imgEl.attributes)) {
      if (attr.localName === 'href') {
        href = attr.value;
        break;
      }
    }
  }
  const binId = href.replace(/^#/, '').trim();
  if (!binId) return undefined;

  const binaries = allByLocalName(doc, 'binary');
  const target = binaries.find((b) => b.getAttribute('id') === binId);
  if (!target?.textContent) return undefined;

  const mime = target.getAttribute('content-type') || 'image/jpeg';
  const b64 = target.textContent.replace(/\s+/g, '');
  if (!b64) return undefined;
  return `data:${mime};base64,${b64}`;
}

async function extractEpubCoverDataUrl(zip: JSZip): Promise<string | undefined> {
  try {
    let opfPath: string | null = null;
    const containerEntry = findZipEntry(zip, 'META-INF/container.xml');
    if (containerEntry) {
      const containerDoc = parseXmlResilient(await containerEntry.async('text'));
      opfPath = firstByLocalName(containerDoc, 'rootfile')?.getAttribute('full-path') ?? null;
    }
    let opfEntry = opfPath ? findZipEntry(zip, opfPath) : null;
    if (!opfEntry) {
      opfEntry =
        Object.values(zip.files).find(
          (f) => !f.dir && f.name.toLowerCase().endsWith('.opf')
        ) ?? null;
      opfPath = opfEntry?.name ?? null;
    }

    let coverEntry: JSZip.JSZipObject | null = null;
    if (opfEntry && opfPath) {
      const opfDir = opfPath.includes('/')
        ? opfPath.slice(0, opfPath.lastIndexOf('/'))
        : '';
      const opfBuf = await opfEntry.async('arraybuffer');
      const opfDoc = parseXmlResilient(decodeTextBuffer(opfBuf, detectXmlEncoding(opfBuf)));
      const items = allByLocalName(opfDoc, 'item');

      // 1. EPUB3 properties="cover-image"
      const epub3Cover = items.find((it) =>
        (it.getAttribute('properties') ?? '').split(/\s+/).includes('cover-image')
      );
      let href = epub3Cover?.getAttribute('href') ?? null;

      // 2. EPUB2 <meta name="cover" content="id"/>
      if (!href) {
        const metaCover = allByLocalName(opfDoc, 'meta').find(
          (m) => m.getAttribute('name')?.toLowerCase() === 'cover'
        );
        const coverId = metaCover?.getAttribute('content');
        if (coverId) {
          const byId = items.find((it) => it.getAttribute('id') === coverId);
          href = byId?.getAttribute('href') ?? null;
        }
      }

      // 3. Item with "cover" in id or href and image media-type
      if (!href) {
        const heuristic = items.find((it) => {
          const mt = (it.getAttribute('media-type') ?? '').toLowerCase();
          const id = (it.getAttribute('id') ?? '').toLowerCase();
          const h = (it.getAttribute('href') ?? '').toLowerCase();
          return mt.startsWith('image/') && (id.includes('cover') || h.includes('cover'));
        });
        href = heuristic?.getAttribute('href') ?? null;
      }

      if (href) {
        coverEntry = findZipEntry(zip, resolveZipPath(opfDir, href));
      }
    }

    // 4. Fallback: any image file in zip containing "cover"
    if (!coverEntry) {
      coverEntry =
        Object.values(zip.files).find(
          (f) =>
            !f.dir &&
            /cover/i.test(f.name) &&
            /\.(jpe?g|png|webp)$/i.test(f.name)
        ) ?? null;
    }

    if (!coverEntry) return undefined;
    const buf = await coverEntry.async('arraybuffer');
    if (buf.byteLength === 0 || buf.byteLength > 8 * 1024 * 1024) return undefined;
    const rawDataUrl = `data:${guessImageMime(coverEntry.name)};base64,${arrayBufferToBase64(buf)}`;
    return await compressDataUrl(rawDataUrl);
  } catch {
    return undefined;
  }
}

export function parseFb2Xml(xmlText: string, fallbackTitle: string): ParsedBook {
  const doc = parseXmlResilient(xmlText);

  const titleInfo = firstByLocalName(doc, 'title-info') ?? doc;
  const titleEl =
    firstByLocalName(titleInfo, 'book-title') ?? firstByLocalName(doc, 'book-title');
  const title = titleEl?.textContent?.replace(/\s+/g, ' ').trim() || fallbackTitle;

  const authorEl = firstByLocalName(titleInfo, 'author');
  let author: string | undefined;
  if (authorEl) {
    const parts = [
      firstByLocalName(authorEl, 'first-name')?.textContent?.trim(),
      firstByLocalName(authorEl, 'middle-name')?.textContent?.trim(),
      firstByLocalName(authorEl, 'last-name')?.textContent?.trim(),
    ].filter(Boolean);
    if (parts.length > 0) {
      author = parts.join(' ');
    }
  }

  const bodies = allByLocalName(doc, 'body');
  const mainBody =
    bodies.find((b) => {
      const name = b.getAttribute('name')?.toLowerCase();
      return name !== 'notes' && name !== 'comments';
    }) ?? bodies[0];

  const paragraphs: string[] = [];
  const chapters: BookChapter[] = [];
  let wordOffset = 0;

  if (mainBody) {
    const walker = doc.createTreeWalker(mainBody, NodeFilter.SHOW_ELEMENT);
    let current = walker.nextNode() as Element | null;
    while (current) {
      const tag = current.localName.toLowerCase();
      if (tag === 'title' && current.parentElement?.localName.toLowerCase() === 'section') {
        const titleText = current.textContent?.replace(/\s+/g, ' ').trim();
        if (titleText && titleText.length <= 120) {
          chapters.push({ title: titleText, wordIndex: wordOffset });
        }
      }
      if (tag === 'p' || tag === 'v' || tag === 'subtitle' || tag === 'text-author') {
        const text = current.textContent?.replace(/\s+/g, ' ').trim();
        if (text) {
          paragraphs.push(text);
          wordOffset += tokenizeText(text).length;
        }
      }
      current = walker.nextNode() as Element | null;
    }
  }

  const content = paragraphs.join('\n\n').trim();
  if (!content) {
    throw new Error('Не удалось извлечь текст из FB2 файла');
  }

  const coverDataUrl = extractFb2CoverDataUrl(doc);

  return {
    title,
    author,
    sourceType: 'fb2',
    content,
    chapters: chapters.length > 1 ? chapters : undefined,
    coverDataUrl,
  };
}

function safeDecodeUri(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

function resolveZipPath(baseDir: string, relativePath: string): string {
  const withoutHash = relativePath.split('#')[0];
  const cleanRel = safeDecodeUri(withoutHash).replace(/^\/+/, '');
  if (!baseDir) return cleanRel;
  const parts = `${baseDir}/${cleanRel}`.split('/');
  const resolved: string[] = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') resolved.pop();
    else resolved.push(part);
  }
  return resolved.join('/');
}

function findZipEntry(zip: JSZip, targetPath: string): JSZip.JSZipObject | null {
  const candidates = [
    targetPath,
    targetPath.replace(/^\/+/, ''),
    safeDecodeUri(targetPath).replace(/^\/+/, ''),
  ];

  for (const c of candidates) {
    const exact = zip.file(c);
    if (exact && !exact.dir) return exact;
  }

  const lowerTargets = new Set(candidates.map((c) => c.toLowerCase()));
  for (const entry of Object.values(zip.files)) {
    if (entry.dir) continue;
    const norm = entry.name.replace(/^\/+/, '').toLowerCase();
    if (lowerTargets.has(norm) || lowerTargets.has(safeDecodeUri(norm))) {
      return entry;
    }
  }

  return null;
}

async function parseEpubFallback(zip: JSZip, fallbackTitle: string): Promise<ParsedBook> {
  let rootfilePath: string | null = null;

  const containerEntry = findZipEntry(zip, 'META-INF/container.xml');
  if (containerEntry) {
    const containerDoc = parseXmlResilient(await containerEntry.async('text'));
    const rootfile = firstByLocalName(containerDoc, 'rootfile');
    rootfilePath = rootfile?.getAttribute('full-path') ?? null;
  }

  let opfEntry = rootfilePath ? findZipEntry(zip, rootfilePath) : null;
  if (!opfEntry) {
    opfEntry =
      Object.values(zip.files).find(
        (f) => !f.dir && f.name.toLowerCase().endsWith('.opf')
      ) ?? null;
    rootfilePath = opfEntry?.name ?? null;
  }

  let title = fallbackTitle;
  let author: string | undefined;
  const chapterEntries: JSZip.JSZipObject[] = [];
  const seenPaths = new Set<string>();

  if (opfEntry && rootfilePath) {
    const opfDir = rootfilePath.includes('/')
      ? rootfilePath.slice(0, rootfilePath.lastIndexOf('/'))
      : '';
    const opfBuffer = await opfEntry.async('arraybuffer');
    const opfXml = decodeTextBuffer(opfBuffer, detectXmlEncoding(opfBuffer));
    const opfDoc = parseXmlResilient(opfXml);

    title =
      firstByLocalName(opfDoc, 'title')?.textContent?.replace(/\s+/g, ' ').trim() ||
      fallbackTitle;
    author =
      firstByLocalName(opfDoc, 'creator')?.textContent?.replace(/\s+/g, ' ').trim() ||
      undefined;

    const manifestMap = new Map<string, { href: string; mediaType: string }>();
    allByLocalName(opfDoc, 'item').forEach((item) => {
      const id = item.getAttribute('id');
      const href = item.getAttribute('href');
      const mediaType = item.getAttribute('media-type') ?? '';
      if (id && href) {
        manifestMap.set(id, { href, mediaType });
      }
    });

    const spineIds = allByLocalName(opfDoc, 'itemref')
      .map((ref) => ref.getAttribute('idref'))
      .filter((id): id is string => Boolean(id));

    for (const idref of spineIds) {
      const item = manifestMap.get(idref);
      if (!item) continue;
      const chapterPath = resolveZipPath(opfDir, item.href);
      const entry = findZipEntry(zip, chapterPath);
      if (entry && !seenPaths.has(entry.name)) {
        seenPaths.add(entry.name);
        chapterEntries.push(entry);
      }
    }

    if (chapterEntries.length === 0) {
      for (const item of manifestMap.values()) {
        const lowerHref = item.href.toLowerCase();
        if (
          item.mediaType.includes('html') ||
          lowerHref.endsWith('.xhtml') ||
          lowerHref.endsWith('.html') ||
          lowerHref.endsWith('.htm')
        ) {
          const chapterPath = resolveZipPath(opfDir, item.href);
          const entry = findZipEntry(zip, chapterPath);
          if (entry && !seenPaths.has(entry.name)) {
            seenPaths.add(entry.name);
            chapterEntries.push(entry);
          }
        }
      }
    }
  }

  if (chapterEntries.length === 0) {
    const htmlFiles = Object.values(zip.files)
      .filter(
        (f) =>
          !f.dir &&
          /\.(xhtml|html|htm)$/i.test(f.name) &&
          !f.name.startsWith('__MACOSX')
      )
      .sort((a, b) => a.name.localeCompare(b.name));
    chapterEntries.push(...htmlFiles);
  }

  const paragraphs: string[] = [];
  const chapters: BookChapter[] = [];
  let wordOffset = 0;

  for (const entry of chapterEntries) {
    const buf = await entry.async('arraybuffer');
    const html = decodeTextBuffer(buf, detectXmlEncoding(buf));
    const parsedHtml = extractTextFromHtml(html);
    if (
      chapterEntries.length > 2 &&
      (parsedHtml.isToc ||
        isLikelyTocSection(entry.name, new DOMParser().parseFromString(html, 'text/html')))
    ) {
      continue;
    }
    if (parsedHtml.paragraphs.length > 0) {
      if (parsedHtml.heading) {
        chapters.push({ title: parsedHtml.heading, wordIndex: wordOffset });
      }
      wordOffset += tokenizeText(parsedHtml.paragraphs.join('\n\n')).length;
      paragraphs.push(...parsedHtml.paragraphs);
    }
  }

  const content = paragraphs.join('\n\n').trim();
  if (!content) {
    throw new Error(
      'Не удалось извлечь текст из EPUB файла (возможно, файл защищён DRM или состоит только из картинок)'
    );
  }

  return {
    title,
    author,
    sourceType: 'epub',
    content,
    chapters: chapters.length > 1 ? chapters : undefined,
  };
}

async function parseEpubZip(zip: JSZip, fallbackTitle: string): Promise<ParsedBook> {
  const coverPromise = extractEpubCoverDataUrl(zip);

  // Primary engine: foliate-js EPUB parser with forgiving text/html chapter extraction
  let foliateResult: ParsedBook | null = null;
  try {
    const { EPUB } = await import('foliate-js/epub.js');
    const loader = makeFoliateZipLoader(zip);
    const book = await new EPUB(loader).init();
    foliateResult = await extractFoliateBook(book, 'epub', fallbackTitle, (id) =>
      typeof id === 'string' ? loader.loadText(id) : Promise.resolve(null)
    );
  } catch {
    foliateResult = null;
  }

  // Completeness guard: if foliate-js failed or returned suspiciously short text
  // (e.g. only TOC/cover while archive has more chapters), compare with fallback parser
  if (!foliateResult || foliateResult.content.length < 1500) {
    try {
      const fallbackResult = await parseEpubFallback(zip, fallbackTitle);
      if (
        !foliateResult ||
        fallbackResult.content.length > foliateResult.content.length * 1.25
      ) {
        const coverDataUrl = await coverPromise;
        return {
          ...fallbackResult,
          title:
            foliateResult?.title && foliateResult.title !== fallbackTitle
              ? foliateResult.title
              : fallbackResult.title,
          author: foliateResult?.author ?? fallbackResult.author,
          coverDataUrl,
        };
      }
    } catch {
      if (foliateResult) {
        return { ...foliateResult, coverDataUrl: await coverPromise };
      }
      throw new Error(
        'Не удалось извлечь текст из EPUB файла (возможно, файл защищён DRM или состоит только из картинок)'
      );
    }
  }

  return { ...foliateResult!, coverDataUrl: await coverPromise };
}

async function parseDocxZip(zip: JSZip, fallbackTitle: string): Promise<ParsedBook> {
  const docEntry = findZipEntry(zip, 'word/document.xml');
  if (!docEntry) {
    throw new Error('Некорректный DOCX файл');
  }
  const xml = await docEntry.async('text');
  const doc = parseXmlResilient(xml);
  const pNodes = allByLocalName(doc, 'p');
  const paragraphs: string[] = [];
  for (const p of pNodes) {
    const text = p.textContent?.replace(/\s+/g, ' ').trim();
    if (text) paragraphs.push(text);
  }
  const content = paragraphs.join('\n\n').trim();
  if (!content) {
    throw new Error('DOCX файл не содержит текста');
  }
  return {
    title: fallbackTitle,
    sourceType: 'docx',
    content,
  };
}

/**
 * Universal book parser powered by foliate-js (EPUB, FB2, MOBI, AZW3, KF8)
 * with resilient fallbacks + DOCX/TXT + magic-bytes detection.
 */
export async function parseBookBuffer(
  buffer: ArrayBuffer,
  filename: string
): Promise<ParsedBook> {
  const parsed = await parseBookBufferInternal(buffer, filename);
  return {
    ...parsed,
    fileName: parsed.fileName || filename,
  };
}

async function parseBookBufferInternal(
  buffer: ArrayBuffer,
  filename: string
): Promise<ParsedBook> {
  const name = filename.toLowerCase();
  const fallbackTitle = stripExtension(filename);

  // 1. ZIP-based formats (.epub, .fb2.zip, .docx, zipped .txt)
  if (isZipBuffer(buffer)) {
    let zip: JSZip;
    try {
      zip = await JSZip.loadAsync(buffer);
    } catch {
      throw new Error('Не удалось распаковать архив книги (файл повреждён)');
    }

    const entries = Object.values(zip.files).filter((f) => !f.dir);
    const hasContainer = Boolean(findZipEntry(zip, 'META-INF/container.xml'));
    const hasOpf = entries.some((f) => f.name.toLowerCase().endsWith('.opf'));
    const hasDocx = Boolean(findZipEntry(zip, 'word/document.xml'));
    const fb2Entry = entries.find((f) => f.name.toLowerCase().endsWith('.fb2'));
    const txtEntry = entries.find((f) => f.name.toLowerCase().endsWith('.txt'));

    if (hasDocx || name.endsWith('.docx')) {
      return parseDocxZip(zip, fallbackTitle);
    }
    if (hasContainer || hasOpf || name.endsWith('.epub')) {
      return parseEpubZip(zip, fallbackTitle);
    }
    if (fb2Entry) {
      const fb2Buf = await fb2Entry.async('arraybuffer');
      const xmlText = decodeTextBuffer(fb2Buf, detectXmlEncoding(fb2Buf));
      try {
        return parseFb2Xml(xmlText, fallbackTitle);
      } catch {
        const { makeFB2 } = await import('foliate-js/fb2.js');
        const book = await makeFB2(new Blob([fb2Buf]));
        return await extractFoliateBook(book, 'fb2', fallbackTitle);
      }
    }
    if (txtEntry) {
      const txtBuf = await txtEntry.async('arraybuffer');
      const content = decodeTextBuffer(txtBuf).trim();
      if (!content) throw new Error('TXT файл в архиве пустой');
      return { title: fallbackTitle, sourceType: 'txt', content };
    }

    const hasHtml = entries.some((f) => /\.(xhtml|html|htm)$/i.test(f.name));
    if (hasHtml) {
      return parseEpubFallback(zip, fallbackTitle);
    }

    throw new Error('В ZIP-архиве не найдены книги (.epub, .fb2, .docx или .txt)');
  }

  // 2. MOBI / AZW / AZW3 / KF8 via foliate-js
  const blob = new Blob([buffer]);
  try {
    const { isMOBI, MOBI } = await import('foliate-js/mobi.js');
    if (await isMOBI(blob)) {
      const { unzlibSync } = await import('foliate-js/vendor/fflate.js');
      const book = await new MOBI({ unzlib: unzlibSync }).open(blob);
      return await extractFoliateBook(book, 'mobi', fallbackTitle);
    }
  } catch {
    if (/\.(mobi|azw|azw3|kf8)$/i.test(name)) {
      throw new Error('Не удалось прочитать MOBI/AZW3 (возможно, книга защищена DRM)');
    }
  }

  // 3. Plain XML / FB2 via foliate-js + resilient fallback
  const encoding = detectXmlEncoding(buffer);
  const decoded = decodeTextBuffer(buffer, encoding);
  const head = decoded.slice(0, 1024);

  if (name.endsWith('.fb2') || /<FictionBook\b/i.test(head)) {
    try {
      return parseFb2Xml(decoded, fallbackTitle);
    } catch {
      const { makeFB2 } = await import('foliate-js/fb2.js');
      const book = await makeFB2(blob);
      return await extractFoliateBook(book, 'fb2', fallbackTitle);
    }
  }

  // 4. Plain text (.txt or extensionless text document)
  const content = decoded.trim();
  if (!content) {
    throw new Error('Файл пустой');
  }
  return {
    title: fallbackTitle,
    sourceType: 'txt',
    content,
  };
}

export async function parseBookFile(file: File): Promise<ParsedBook> {
  const buffer = await file.arrayBuffer();
  return parseBookBuffer(buffer, file.name);
}
