import { JSDOM } from 'jsdom';
import { Logger } from '../../common/logger';
import { IMAGE_EXTENSIONS, meetingIdFromDocumentName, parseFileUploadUrl } from '../../common/fileUploadUrl';

const MAX_IMAGE_OCCURRENCES = 50;
const MAX_EMBEDDED_BYTES = 20 * 1024 * 1024;
const MAX_CONCURRENT_FETCHES = 4;
const FETCH_TIMEOUT_MS = 10_000;
const RESOURCE_SELECTOR = 'img, video, audio, source, iframe, object, embed';
const MIME_BY_EXTENSION: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
};

type ExportMode = 'html' | 'pdf' | 'txt' | 'md';
type FetchLike = typeof fetch;

interface InlineOptions {
  endpoint: string;
  fetchImpl?: FetchLike;
  fetchTimeoutMs?: number;
  logger?: Pick<Logger, 'info' | 'error'>;
}

interface EmbeddedImage {
  dataUrl: string;
  bytes: number;
}

export interface EmbedStats {
  embeddedOccurrences: number;
  embeddedBytes: number;
}

class ImageInliner {
  private readonly cache = new Map<string, Promise<EmbeddedImage | undefined>>();
  private processedOccurrences = 0;
  private embeddedOccurrences = 0;
  private embeddedBytes = 0;
  private limitReached = false;
  private prefetchByteLimitReached = false;

  constructor(
    private readonly documentName: string,
    private readonly meetingId: string,
    private readonly options: InlineOptions,
  ) {}

  stats(): EmbedStats {
    return {
      embeddedOccurrences: this.embeddedOccurrences,
      embeddedBytes: this.embeddedBytes,
    };
  }

  async prefetch(urls: string[]): Promise<void> {
    const occurrences: [string, string][] = [];
    for (const url of urls) {
      const parsed = parseFileUploadUrl(url, this.meetingId, IMAGE_EXTENSIONS);
      if (!parsed) continue;
      if (occurrences.length >= MAX_IMAGE_OCCURRENCES) break;
      occurrences.push([parsed.fileName, parsed.extension]);
    }

    let next = 0;
    let accounted = 0;
    let prefetchedBytes = 0;
    const settled = new Map<number, EmbeddedImage | undefined>();
    const inFlight = new Map<number, Promise<{ index: number; image: EmbeddedImage | undefined }>>();

    const schedule = () => {
      while (
        !this.prefetchByteLimitReached
        && next < occurrences.length
        && inFlight.size < MAX_CONCURRENT_FETCHES
        && next - accounted < MAX_CONCURRENT_FETCHES
      ) {
        const index = next;
        const [fileName, extension] = occurrences[index];
        next += 1;
        let pending = this.cache.get(fileName);
        if (!pending) {
          pending = this.fetchImage(fileName, extension);
          this.cache.set(fileName, pending);
        }
        inFlight.set(index, pending.then((image) => ({ index, image })));
      }
    };

    schedule();
    while (inFlight.size > 0) {
      const { index, image } = await Promise.race(inFlight.values());
      inFlight.delete(index);
      settled.set(index, image);

      while (!this.prefetchByteLimitReached && settled.has(accounted)) {
        const settledImage = settled.get(accounted);
        settled.delete(accounted);
        if (settledImage && prefetchedBytes + settledImage.bytes > MAX_EMBEDDED_BYTES) {
          this.prefetchByteLimitReached = true;
          break;
        }
        if (settledImage) prefetchedBytes += settledImage.bytes;
        accounted += 1;
      }
      schedule();
    }
  }

  async inline(url: string): Promise<string | undefined> {
    if (this.limitReached) return undefined;

    const parsed = parseFileUploadUrl(url, this.meetingId, IMAGE_EXTENSIONS);
    if (!parsed) return undefined;

    if (this.processedOccurrences >= MAX_IMAGE_OCCURRENCES) {
      this.reachLimit();
      return undefined;
    }
    this.processedOccurrences += 1;

    let pending = this.cache.get(parsed.fileName);
    if (!pending) {
      if (this.prefetchByteLimitReached) {
        this.reachLimit();
        return undefined;
      }
      pending = this.fetchImage(parsed.fileName, parsed.extension);
      this.cache.set(parsed.fileName, pending);
    }
    const image = await pending;
    if (!image) return undefined;

    if (this.embeddedBytes + image.bytes > MAX_EMBEDDED_BYTES) {
      this.reachLimit();
      return undefined;
    }

    this.embeddedOccurrences += 1;
    this.embeddedBytes += image.bytes;
    return image.dataUrl;
  }

  private reachLimit(): void {
    if (this.limitReached) return;
    this.limitReached = true;
    this.options.logger?.info('Shared notes image export limit reached', {
      documentName: this.documentName,
      embeddedOccurrences: this.embeddedOccurrences,
      embeddedBytes: this.embeddedBytes,
    });
  }

  private async fetchImage(fileName: string, extension: string): Promise<EmbeddedImage | undefined> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.options.fetchTimeoutMs ?? FETCH_TIMEOUT_MS);
    const url = `${this.options.endpoint.replace(/\/$/, '')}/${this.meetingId}/${fileName}`;
    try {
      const response = await (this.options.fetchImpl ?? fetch)(url, { signal: controller.signal });
      const expectedMime = MIME_BY_EXTENSION[extension];
      const contentType = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
      if (!response.ok || contentType !== expectedMime) {
        throw new Error(`HTTP ${response.status}, content-type ${contentType ?? 'missing'}`);
      }
      const body = Buffer.from(await response.arrayBuffer());
      return {
        dataUrl: `data:${expectedMime};base64,${body.toString('base64')}`,
        bytes: body.length,
      };
    } catch (error) {
      this.options.logger?.error('Failed to embed a shared notes image', {
        documentName: this.documentName,
        fileName,
        error: error instanceof Error ? error.message : String(error),
      });
      return undefined;
    } finally {
      clearTimeout(timeout);
    }
  }
}

export async function embedImagesInHtml(
  html: string,
  documentName: string,
  mode: Exclude<ExportMode, 'md'>,
  options: InlineOptions,
): Promise<{ html: string; stats: EmbedStats }> {
  const meetingId = meetingIdFromDocumentName(documentName);
  if (!meetingId) throw new Error('invalid_document_name');

  const dom = new JSDOM('<!doctype html><template id="content"></template>');
  const template = dom.window.document.querySelector('template') as HTMLTemplateElement;
  template.innerHTML = html;
  const inliner = new ImageInliner(documentName, meetingId, options);

  if (mode !== 'txt') {
    await inliner.prefetch([...template.content.querySelectorAll('img')]
      .map((element) => element.getAttribute('src') ?? ''));
  }

  for (const element of [...template.content.querySelectorAll(RESOURCE_SELECTOR)]) {
    if (!(element instanceof dom.window.HTMLImageElement)) {
      element.remove();
      continue;
    }

    const source = element.getAttribute('src') ?? '';
    const parsed = parseFileUploadUrl(source, meetingId, IMAGE_EXTENSIONS);
    if (!parsed) {
      element.remove();
      continue;
    }

    if (mode === 'txt') {
      element.replaceWith(dom.window.document.createTextNode('[image]'));
      continue;
    }

    const dataUrl = await inliner.inline(source);
    if (!dataUrl) {
      element.remove();
      continue;
    }
    element.setAttribute('src', dataUrl);
    if (mode === 'html') {
      // Presentation playback keeps the body, so the image must carry its sizing.
      const { style } = element as HTMLImageElement;
      style.maxWidth = '100%';
      style.height = 'auto';
    }
    if (mode === 'pdf') element.removeAttribute('alt');
  }

  for (const element of [...template.content.querySelectorAll('a[href]')]) {
    const href = element.getAttribute('href') ?? '';
    if (parseFileUploadUrl(href, meetingId, IMAGE_EXTENSIONS)) element.remove();
  }

  for (const element of [...template.content.querySelectorAll('[data-url], [data-name], [data-caption]')]) {
    for (const attribute of ['data-url', 'data-name', 'data-caption']) {
      element.removeAttribute(attribute);
    }
  }

  return { html: template.innerHTML, stats: inliner.stats() };
}

type Block = {
  type?: string;
  props?: Record<string, unknown>;
  children?: Block[];
};

export async function embedImagesInBlocks(
  blocks: Block[],
  documentName: string,
  options: InlineOptions,
): Promise<{ blocks: Block[]; stats: EmbedStats }> {
  const meetingId = meetingIdFromDocumentName(documentName);
  if (!meetingId) throw new Error('invalid_document_name');
  const inliner = new ImageInliner(documentName, meetingId, options);

  const imageUrls: string[] = [];
  const collectImageUrls = (items: Block[]) => {
    for (const block of items) {
      if (block.type === 'image' && typeof block.props?.url === 'string') imageUrls.push(block.props.url);
      if (block.children) collectImageUrls(block.children);
    }
  };
  collectImageUrls(blocks);
  await inliner.prefetch(imageUrls);

  const visit = async (items: Block[]): Promise<Block[]> => {
    const result: Block[] = [];
    for (const block of items) {
      if (['audio', 'file', 'video'].includes(block.type ?? '')) {
        if (block.children) result.push(...await visit(block.children));
        continue;
      }
      if (block.type === 'image') {
        const source = typeof block.props?.url === 'string' ? block.props.url : '';
        const dataUrl = await inliner.inline(source);
        if (!dataUrl) {
          if (block.children) result.push(...await visit(block.children));
          continue;
        }
        result.push({
          ...block,
          props: { ...block.props, url: dataUrl },
          children: block.children ? await visit(block.children) : block.children,
        });
        continue;
      }
      result.push({
        ...block,
        children: block.children ? await visit(block.children) : block.children,
      });
    }
    return result;
  };

  return { blocks: await visit(blocks), stats: inliner.stats() };
}
