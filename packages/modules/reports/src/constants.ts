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
export const AUDIT_SAVED = 'reports.saved';
export const AUDIT_SCHEDULE = 'reports.schedule';
export const AUDIT_DELIVERY = 'reports.delivery';
export const AUDIT_BOARD = 'reports.dashboard';
/** A scheduled report's file: its own type (CSV too) and owner type, swept on its own. */
export const DELIVERY_DOCUMENT_TYPE = 'report_delivery';
export const DELIVERY_OWNER_TYPE = 'reports.delivery';
/** Days a delivered file can be downloaded. */
export const DELIVERY_KEEP_DAYS = 30;
export const CSV_TYPE = 'text/csv';
export const QUEUES = { exports: 'reports.exports', schedules: 'reports.schedules' } as const;
export const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
