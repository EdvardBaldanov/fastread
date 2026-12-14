import { describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import { parseBookFile, parseFb2Xml } from '../parsers';

function makeTestFile(data: ArrayBuffer | string, name: string, type = ''): File {
  const bytes =
    typeof data === 'string' ? new TextEncoder().encode(data).buffer : data;
  const file = new File([bytes], name, { type });
  if (!file.arrayBuffer) {
    Object.defineProperty(file, 'arrayBuffer', {
      value: async () => bytes,
    });
  }
  return file;
}

describe('Book parsers', () => {
  it('parses FB2 XML with metadata, unescaped ampersands, and skips notes body', () => {
    const xml = `<?xml version="1.0" encoding="utf-8"?>
    <FictionBook>
      <description>
        <title-info>
          <author><first-name>Антон</first-name><last-name>Чехов</last-name></author>
          <book-title>Рассказ & Повесть</book-title>
        </title-info>
      </description>
      <body>
        <section>
          <p>Первый абзац рассказа.</p>
          <p>Второй абзац & тест.</p>
        </section>
      </body>
      <body name="notes">
        <section><p>Сноска не должна попасть.</p></section>
      </body>
    </FictionBook>`;

    const book = parseFb2Xml(xml, 'fallback');
    expect(book.title).toBe('Рассказ & Повесть');
    expect(book.author).toBe('Антон Чехов');
    expect(book.content).toContain('Первый абзац');
    expect(book.content).toContain('Второй абзац & тест.');
    expect(book.content).not.toContain('Сноска');
  });

  it('detects FB2 inside ZIP even without .fb2.zip extension (Android content:// URI)', async () => {
    const zip = new JSZip();
    zip.file(
      'book.fb2',
      `<?xml version="1.0" encoding="utf-8"?>
      <FictionBook>
        <description><title-info><book-title>Книга из архива</book-title></title-info></description>
        <body><section><p>Текст из fb2.zip архива.</p></section></body>
      </FictionBook>`
    );
    const buffer = await zip.generateAsync({ type: 'arraybuffer' });
    const file = makeTestFile(buffer, 'document');

    const parsed = await parseBookFile(file);
    expect(parsed.sourceType).toBe('fb2');
    expect(parsed.title).toBe('Книга из архива');
    expect(parsed.content).toContain('Текст из fb2.zip архива.');
  });

  it('parses EPUB with opf: prefixes, URL-encoded Cyrillic paths, #anchors, and div chapters', async () => {
    const zip = new JSZip();
    zip.file(
      'META-INF/container.xml',
      `<?xml version="1.0"?>
      <container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
        <rootfiles>
          <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
        </rootfiles>
      </container>`
    );
    zip.file(
      'OEBPS/content.opf',
      `<?xml version="1.0" encoding="UTF-8"?>
      <opf:package xmlns:opf="http://www.idpf.org/2007/opf" version="3.0">
        <opf:metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
          <dc:title>Сложный EPUB</dc:title>
          <dc:creator>Иван Иванов</dc:creator>
        </opf:metadata>
        <opf:manifest>
          <opf:item id="ch1" href="%D0%B3%D0%BB%D0%B0%D0%B2%D0%B0%201.xhtml#start" media-type="application/xhtml+xml"/>
        </opf:manifest>
        <opf:spine>
          <opf:itemref idref="ch1"/>
        </opf:spine>
      </opf:package>`
    );
    zip.file(
      'OEBPS/глава 1.xhtml',
      `<html><body><div>Текст внутри div без параграфов.</div></body></html>`
    );

    const buffer = await zip.generateAsync({ type: 'arraybuffer' });
    // Even without .epub extension
    const file = makeTestFile(buffer, 'downloaded_file');

    const parsed = await parseBookFile(file);
    expect(parsed.sourceType).toBe('epub');
    expect(parsed.title).toBe('Сложный EPUB');
    expect(parsed.author).toBe('Иван Иванов');
    expect(parsed.content).toContain('Текст внутри div без параграфов.');
  });

  it('extracts full chapter text even when XHTML chapter has HTML entities / unclosed tags alongside valid TOC', async () => {
    const zip = new JSZip();
    zip.file(
      'META-INF/container.xml',
      `<?xml version="1.0"?>
      <container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
        <rootfiles>
          <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
        </rootfiles>
      </container>`
    );
    zip.file(
      'OEBPS/content.opf',
      `<?xml version="1.0" encoding="UTF-8"?>
      <package xmlns="http://www.idpf.org/2007/opf" version="2.0">
        <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
          <dc:title>Книга с оглавлением</dc:title>
        </metadata>
        <manifest>
          <item id="toc" href="toc.xhtml" media-type="application/xhtml+xml"/>
          <item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
        </manifest>
        <spine>
          <itemref idref="toc"/>
          <itemref idref="ch1"/>
        </spine>
      </package>`
    );
    zip.file(
      'OEBPS/toc.xhtml',
      `<?xml version="1.0" encoding="UTF-8"?>
      <html xmlns="http://www.w3.org/1999/xhtml"><body><p>Содержание</p><p>Глава 1</p></body></html>`
    );
    // Deliberately non-strict XHTML (HTML entity &mdash; and unclosed <br>)
    zip.file(
      'OEBPS/ch1.xhtml',
      `<html xmlns="http://www.w3.org/1999/xhtml"><body>
        <h1>Глава 1</h1>
        <p>Основной текст книги &mdash; это важная часть,<br> которая не должна пропадать.</p>
      </body></html>`
    );

    const buffer = await zip.generateAsync({ type: 'arraybuffer' });
    const file = makeTestFile(buffer, 'book.epub');
    const parsed = await parseBookFile(file);
    expect(parsed.content).toContain('Основной текст книги');
    expect(parsed.content).toContain('которая не должна пропадать.');
  });

  it('extracts div-based body paragraphs even when chapter also has h1 headings', async () => {
    const zip = new JSZip();
    zip.file(
      'META-INF/container.xml',
      `<?xml version="1.0"?>
      <container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
        <rootfiles>
          <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
        </rootfiles>
      </container>`
    );
    zip.file(
      'OEBPS/content.opf',
      `<?xml version="1.0" encoding="UTF-8"?>
      <package xmlns="http://www.idpf.org/2007/opf" version="2.0">
        <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
          <dc:title>Книга с div абзацами</dc:title>
        </metadata>
        <manifest>
          <item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
        </manifest>
        <spine>
          <itemref idref="ch1"/>
        </spine>
      </package>`
    );
    zip.file(
      'OEBPS/ch1.xhtml',
      `<html xmlns="http://www.w3.org/1999/xhtml"><body>
        <h1>Глава 1. Начало</h1>
        <div class="p">Первый абзац в div, который раньше пропадал из-за наличия h1.</div>
        <div class="p">Второй абзац с <em>курсивом</em> внутри.</div>
      </body></html>`
    );

    const buffer = await zip.generateAsync({ type: 'arraybuffer' });
    const file = makeTestFile(buffer, 'div-book.epub');
    const parsed = await parseBookFile(file);
    expect(parsed.content).toContain('Глава 1. Начало');
    expect(parsed.content).toContain('Первый абзац в div');
    expect(parsed.content).toContain('Второй абзац с курсивом внутри.');
  });
});
