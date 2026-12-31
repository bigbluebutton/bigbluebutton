import hocuspocus from "../../hocuspocus";
import { createServerEditor } from "../../blocknote/editor";
import config from '../../config';
import { Logger } from '../../common/logger';
import { embedImagesInBlocks } from './embedSharedNotesImages';

const logger = new Logger('exportDocumentToMarkdown');

export async function exportDocumentToMarkdown(documentName: string): Promise<string> {
  const connection = await hocuspocus.openDirectConnection(documentName);

  try {
    const doc = connection.document;

    if (!doc) {
      throw new Error('document_not_found');
    }

    const fragment = doc.getXmlFragment("doc");

    // An empty document is a valid state: export it as empty markdown instead
    // of returning an error. See issue #25122.
    if (fragment.length === 0) {
      return '';
    }

    // Create a ServerBlockNoteEditor instance
    const editor = createServerEditor();

    // Convert Yjs XML Fragment to BlockNote blocks
    const blocks = editor.yXmlFragmentToBlocks(fragment);
    const embedded = await embedImagesInBlocks(blocks as any, documentName, {
      endpoint: config.fileUpload.endpoint,
      logger,
    });
    logger.info('Prepared shared notes images for Markdown export', {
      documentName,
      embeddedOccurrences: embedded.stats.embeddedOccurrences,
      embeddedBytes: embedded.stats.embeddedBytes,
    });

    // Convert blocks to Markdown (using type assertion to handle schema differences)
    return await editor.blocksToMarkdownLossy(embedded.blocks as any);
  } finally {
    await connection.disconnect();
  }
}
