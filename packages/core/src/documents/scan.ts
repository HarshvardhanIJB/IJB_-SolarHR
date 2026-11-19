/*
 * Virus-scan hook. No scanner is integrated: the default implementation reports every file as
 * not scanned. A deployment registers a real scanner once at start-up with `setVirusScanner`.
 */

export type ScanVerdict = { status: 'clean' | 'infected' | 'not_scanned'; detail?: string };

export interface VirusScanner {
  scan(input: { bytes: Uint8Array; fileName: string; mediaType: string }): Promise<ScanVerdict>;
}

export const noopVirusScanner: VirusScanner = {
  async scan() {
    return { status: 'not_scanned' };
  },
};

let scanner: VirusScanner = noopVirusScanner;

export function getVirusScanner(): VirusScanner {
  return scanner;
}

export function setVirusScanner(next: VirusScanner | undefined): void {
  scanner = next ?? noopVirusScanner;
}
