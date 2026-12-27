import { sha256Hex } from '@solarhr/core/storage';
import type { VaultExportFile } from '@solarhr/db';
import JSZip from 'jszip';
import { csvOf } from './csv';

/*
 * Files into numbered zip parts with one index across them. The index lists every file with its
 * SHA-256, its dates and its signatures, and which part holds it; a copy of it is in every part.
 */

export interface BundleFile {
  /** Where the file sits inside its part. */
  path: string;
  bytes: Uint8Array;
  group: string;
  title: string;
  typeName: string;
  documentId: string | null;
  version: number | null;
  created: string;
  expires: string;
  signatures: string[];
  /** Said beside the file, for example that it was removed from the person's file. */
  note: string;
}

export interface BundleInfo {
  title: string;
  madeAt: string;
  requestedBy: string;
  approvedBy: string;
  reason: string;
  identifiers: 'masked' | 'in full';
  /** Lines about the person or the period, printed at the head of the index. */
  summary: [string, string][];
  /** Records held that the requester could not open, counted by group. */
  omitted: Record<string, number>;
  /** Approved files that were gone or made again before the bundle was made. */
  gone: number;
  /** Listed but not included: each carries an identity or account number in full. */
  withheld: { title: string; typeName: string; group: string; sha256: string[] }[];
}

export interface BundlePart {
  part: number;
  bytes: Buffer;
}

/** Safe inside a zip and on any file system, and never the same name twice. */
export function pathNamer(): (folder: string, name: string) => string {
  const used = new Set<string>();
  return (folder, name) => {
    const clean = (text: string) =>
      text
        .replace(/[^\p{L}\p{M}\p{N} ._()-]+/gu, '_')
        .replace(/\s+/g, ' ')
        .replace(/^[. ]+/, '') || 'file';
    const at = clean(name);
    const dot = at.lastIndexOf('.');
    // Only a short tail counts as the extension; the title before it is what gets cut.
    const [whole, ext] =
      dot > 0 && at.length - dot <= 6 ? [at.slice(0, dot), at.slice(dot)] : [at, ''];
    const version = / v\d+$/.exec(whole)?.[0] ?? '';
    const stem = whole.slice(0, whole.length - version.length).slice(0, 90) + version;
    let path = `${clean(folder)}/${stem}${ext}`;
    for (let n = 2; used.has(path.toLowerCase()); n += 1) {
      path = `${clean(folder)}/${stem} (${n})${ext}`;
    }
    used.add(path.toLowerCase());
    return path;
  };
}

/** Which part each file goes in: filled in order; a file larger than a part has one of its own. */
export function splitIntoParts(sizes: readonly number[], partBytes: number): number[] {
  let part = 1;
  let filled = 0;
  return sizes.map((size) => {
    if (filled > 0 && filled + size > partBytes) {
      part += 1;
      filled = 0;
    }
    filled += size;
    return part;
  });
}

const WITHHELD_NOTE = 'withheld: holds identity or account numbers in full';

export function indexOf(
  info: BundleInfo,
  files: readonly BundleFile[],
  partOf: readonly number[],
): { entries: VaultExportFile[]; csv: string; json: string } {
  const entries = files.map((file, i) => ({
    path: file.path,
    sha256: sha256Hex(file.bytes),
    sizeBytes: file.bytes.length,
    documentId: file.documentId,
    part: partOf[i]!,
  }));
  const csv = csvOf(
    [
      'Part',
      'File',
      'SHA-256',
      'Bytes',
      'Group',
      'Type',
      'Title',
      'Version',
      'Created',
      'Expires',
      'Signatures',
      'Note',
    ],
    [
      ...files.map((file, i) => [
        partOf[i]!,
        file.path,
        entries[i]!.sha256,
        file.bytes.length,
        file.group,
        file.typeName,
        file.title,
        file.version ?? '',
        file.created,
        file.expires,
        file.signatures.join('; '),
        file.note,
      ]),
      ...info.withheld.map((held) => [
        '',
        '',
        held.sha256.join(' '),
        '',
        held.group,
        held.typeName,
        held.title,
        '',
        '',
        '',
        '',
        WITHHELD_NOTE,
      ]),
    ],
  );
  const json = JSON.stringify(
    {
      ...info,
      parts: partOf.length === 0 ? 1 : Math.max(...partOf),
      files: files.map((file, i) => ({
        ...entries[i]!,
        group: file.group,
        type: file.typeName,
        title: file.title,
        version: file.version,
        created: file.created,
        expires: file.expires || null,
        signatures: file.signatures,
        note: file.note || null,
      })),
    },
    null,
    2,
  );
  return { entries, csv, json };
}

export async function makeBundle(
  info: BundleInfo,
  files: readonly BundleFile[],
  partBytes: number,
): Promise<{ parts: BundlePart[]; entries: VaultExportFile[] }> {
  const partOf = splitIntoParts(
    files.map((file) => file.bytes.length),
    partBytes,
  );
  const { entries, csv, json } = indexOf(info, files, partOf);
  const count = partOf.length === 0 ? 1 : Math.max(...partOf);
  const parts: BundlePart[] = [];
  for (let part = 1; part <= count; part += 1) {
    const zip = new JSZip();
    zip.file('index.csv', csv);
    zip.file('index.json', json);
    files.forEach((file, i) => {
      if (partOf[i] === part) zip.file(file.path, file.bytes);
    });
    parts.push({
      part,
      bytes: await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }),
    });
  }
  return { parts, entries };
}
