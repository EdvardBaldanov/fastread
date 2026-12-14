declare module 'foliate-js/epub.js' {
  export interface FoliateSection {
    id?: string | number;
    createDocument?: () => Promise<Document>;
    load?: () => Promise<string>;
    linear?: string;
  }
  export interface FoliateMetadata {
    title?: string | Record<string, string>;
    author?:
      | string
      | { name?: string | Record<string, string> }
      | Array<string | { name?: string | Record<string, string> }>;
  }
  export interface FoliateTocItem {
    label?: string;
    href?: string;
    subitems?: FoliateTocItem[];
  }
  export interface FoliateBook {
    metadata?: FoliateMetadata;
    sections?: FoliateSection[];
    toc?: FoliateTocItem[];
    destroy?: () => void;
  }
  export class EPUB {
    constructor(loader: {
      entries?: Array<{ filename: string }>;
      loadText: (name: string) => Promise<string | null>;
      loadBlob: (name: string, type?: string) => Promise<Blob | null>;
      getSize: (name: string) => number;
    });
    init(): Promise<FoliateBook>;
  }
}

declare module 'foliate-js/fb2.js' {
  import type { FoliateBook } from 'foliate-js/epub.js';
  export function makeFB2(file: Blob): Promise<FoliateBook>;
}

declare module 'foliate-js/mobi.js' {
  import type { FoliateBook } from 'foliate-js/epub.js';
  export function isMOBI(file: Blob): Promise<boolean>;
  export class MOBI {
    constructor(options: { unzlib: (data: Uint8Array) => Uint8Array });
    open(file: Blob): Promise<FoliateBook>;
  }
}

declare module 'foliate-js/vendor/fflate.js' {
  export function unzlibSync(data: Uint8Array): Uint8Array;
}
