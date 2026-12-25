/** An Excel file of up to this many rows downloads at once; a larger one is made by the worker. */
export const DIRECT_EXPORT_MAX_ROWS = 2000;
/** A PDF is always made by the worker (it has the browser that draws it), up to this many rows. */
export const PDF_MAX_ROWS = 5000;
export const EXCEL_MAX_ROWS = 100_000;
/** Days a file made by the worker can be downloaded; then it is removed. */
export const EXPORT_KEEP_DAYS = 7;
/** The screen shows at most this many rows; a file holds them all. */
export const SCREEN_MAX_ROWS = 2000;

export const DOCUMENT_TYPE = 'report_export';
export const OWNER_TYPE = 'reports.export';
/**
 * The read permission of an export file. It is granted to no role (and matches no role's wildcard),
 * so the file opens only through `downloadExport`, which lets the person who asked for it in.
 */
export const FILE_ACCESS = 'report_files.export.access';

export const AUDIT_EXPORT = 'reports.export';
export const QUEUES = { exports: 'reports.exports' } as const;
export const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
