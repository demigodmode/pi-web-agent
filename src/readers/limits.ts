/** Max characters a special-content reader returns. Large enough for a typical transcript
 *  or a medium PDF; very long documents still truncate (section-aware chunking is future work). */
export const READER_TEXT_CAP = 24000;

/** Largest PDF a local-file read will load. Remote PDFs have no byte cap yet, only a timeout. */
export const PDF_MAX_BYTES = 25 * 1024 * 1024;
