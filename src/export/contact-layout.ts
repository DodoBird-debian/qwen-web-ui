import { validateExportSize } from './encode';

export const CONTACT_TILE = 256, CONTACT_LABEL = 64, CONTACT_PAD = 12;
export interface ContactPage { start: number; end: number; columns: number; width: number; height: number }
export function contactDimensions(count: number, columns: number) {
  return { width: columns * (CONTACT_TILE + CONTACT_PAD) + CONTACT_PAD,
    height: Math.ceil(count / columns) * (CONTACT_TILE + CONTACT_LABEL + CONTACT_PAD) + CONTACT_PAD };
}

/** Pages end on row boundaries; neither axis nor the canvas pixel cap is relaxed. */
export function contactLayout(count: number, columns: number, compact = false): ContactPage[] {
  if (!Number.isInteger(count) || count < 1 || count > 100 ||
      !Number.isInteger(columns) || columns < 1 || columns > 10)
    throw new Error('Select 1–100 cells and 1–10 contact sheet columns.');
  if (compact) columns = Math.min(10, Math.ceil(Math.sqrt(count)));
  let rows = Math.ceil(count / columns);
  for (; rows > 0; rows--) {
    const { width, height } = contactDimensions(rows * columns, columns);
    try { validateExportSize(width, height); break; } catch { /* Try a shorter bounded page. */ }
  }
  if (!rows) throw new Error('No bounded contact sheet layout is available.');
  const pages: ContactPage[] = [], size = rows * columns;
  for (let start = 0; start < count; start += size) {
    const end = Math.min(count, start + size);
    pages.push({ start, end, columns, ...contactDimensions(end - start, columns) });
  }
  return pages;
}
