/**
 * A rendered report, provider-agnostic.
 *
 * Every export in the app builds one of these and hands it to the
 * {@link ExportService}, which knows how to turn it into CSV or PDF. Endpoints
 * therefore never touch a formatting concern, and adding a new export is a
 * query plus a column list.
 */

export type ExportFormat = 'csv' | 'pdf';

export interface ReportColumn<Row> {
  /** Column heading, used verbatim in both CSV and PDF. */
  header: string;
  /** Pull the cell value out of a row. Return '' for blank, never null. */
  value: (row: Row) => string;
  /**
   * Relative width when laying out the PDF table. Columns share the page in
   * proportion to these; ignored by CSV. Defaults to 1.
   */
  width?: number;
  align?: 'left' | 'right';
}

export interface ReportSpec<Row> {
  /** "Student roster", "Fee balances" — the heading on the page. */
  title: string;
  /** The filters this report was run under, shown under the title. */
  subtitle?: string;
  /** Filename stem; the extension is added per format. */
  fileName: string;
  columns: ReportColumn<Row>[];
  rows: Row[];
  /** Optional totals line rendered at the foot of the table. */
  summary?: { label: string; value: string }[];
}

/** School identity stamped onto every export. */
export interface Branding {
  schoolName: string;
  /** PNG/JPEG bytes, or null when the school has not uploaded a logo. */
  logo: Buffer | null;
  /** Printed under the school name — campus, subdomain, contact line. */
  strapline?: string;
}
