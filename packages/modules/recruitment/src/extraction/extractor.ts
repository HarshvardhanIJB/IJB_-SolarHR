import JSZip from 'jszip';

/*
 * The seam between the pipeline and whatever reads resumes (REC-05). The module defines the
 * interface; a Claude implementation lives in `claude.server.ts` (server only) and tests use the
 * fake in `fake.ts`. Nothing here logs resume text or model output.
 */

export interface ResumeInput {
  fileName: string;
  mediaType: string;
  bytes: Uint8Array;
}

export interface ResumeExtractor {
  /** The model that reads resumes, recorded with every run. */
  readonly model: string;
  /**
   * Returns the model's raw answer (JSON text or an object). The caller validates and cleans it
   * with `parseExtraction`; an extractor never writes to the database.
   */
  extract(input: ResumeInput, signal?: AbortSignal): Promise<unknown>;
}

/** Why an extraction run did not happen, for the screen. */
export type ExtractionAvailability = 'not_configured' | 'disabled' | 'ready';

/** Environment-only configuration: no key means "not set up". */
export interface ExtractionConfig {
  apiKey: string | null;
  model: string;
}

/** The model used when `RESUME_EXTRACTION_MODEL` is empty. */
export const DEFAULT_EXTRACTION_MODEL = 'claude-opus-5-5';

export function extractionConfigFrom(env: Record<string, string | undefined>): ExtractionConfig {
  const key = env.ANTHROPIC_API_KEY?.trim();
  return {
    apiKey: key ? key : null,
    model: env.RESUME_EXTRACTION_MODEL?.trim() || DEFAULT_EXTRACTION_MODEL,
  };
}

export const DOCX_MEDIA_TYPE =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

/** The most resume text sent to a model. */
export const MAX_RESUME_CHARS = 60_000;
const MAX_DOCX_XML_BYTES = 8 * 1024 * 1024;

/** Plain text of a .docx: paragraphs and tabs kept, markup dropped, entities decoded, capped. */
export async function docxText(bytes: Uint8Array): Promise<string> {
  const zip = await JSZip.loadAsync(bytes);
  const entry = zip.file('word/document.xml');
  if (!entry) return '';
  // A small file can inflate enormously: refuse an entry that claims to be too large.
  const claimed = (entry as unknown as { _data?: { uncompressedSize?: number } })._data
    ?.uncompressedSize;
  if (typeof claimed === 'number' && claimed > MAX_DOCX_XML_BYTES) return '';
  const xml = await entry.async('string');
  if (xml.length > MAX_DOCX_XML_BYTES) return '';
  return xml
    .replace(/<w:tab\b[^>]*\/>/g, '\t')
    .replace(/<\/w:p>/g, '\n')
    .replace(/<w:br\b[^>]*\/>/g, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, MAX_RESUME_CHARS);
}
