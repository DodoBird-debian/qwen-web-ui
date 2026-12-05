import { expect, it } from 'vitest';
import { contactLayout } from '../../src/export/contact-layout';
import { validateExportSize } from '../../src/export/encode';

it.each([{ count: 49, columns: 1, sizes: [49] }, { count: 50, columns: 1, sizes: [49, 1] },
  { count: 64, columns: 1, sizes: [49, 15] }, { count: 100, columns: 1, sizes: [49, 49, 2] },
  { count: 100, columns: 2, sizes: [98, 2] }, { count: 100, columns: 10, sizes: [100] }])
  ('pages $count cells in $columns columns without changing comparison order', ({ count, columns, sizes }) => {
    const pages = contactLayout(count, columns);
    expect(pages.map(page => page.end - page.start)).toEqual(sizes);
    expect(pages.flatMap(page => Array.from({ length: page.end - page.start }, (_, i) => page.start + i)))
      .toEqual(Array.from({ length: count }, (_, i) => i));
    for (const page of pages) {
      expect(page.columns).toBe(columns); expect(page.start % columns).toBe(0);
      expect(() => validateExportSize(page.width, page.height)).not.toThrow();
    }
  });

it.each([1, 49, 50, 64, 100])('wraps %s selected cells into one bounded compact page', count => {
  const pages = contactLayout(count, 1, true);
  expect(pages).toHaveLength(1); expect(pages[0].end).toBe(count);
  expect(() => validateExportSize(pages[0].width, pages[0].height)).not.toThrow();
});

it.each([[0, 1], [101, 1], [1.5, 1], [5, 0], [5, 11], [5, 1.5]])
  ('rejects invalid contact sheet count/columns %s/%s before allocation', (count, columns) => {
    expect(() => contactLayout(count, columns)).toThrow();
  });
