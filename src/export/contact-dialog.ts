import { button, download, node } from '../lib/dom';
import { contactLayout } from './contact-layout';
import { contactSheet } from './contact-sheet';
import { createArchive } from './archive';

export interface ContactItem { blob?: Blob; label: string; selected?: boolean }
export function openContactSheet(items: ContactItem[], columns: number, matrix = false) {
  const dialog = node('dialog', 'export-dialog contact-sheet-dialog');
  const title = node('h2', '', 'Contact sheet layout');
  const modeLabel = node('label', 'field', 'Layout');
  const mode = node('select'); mode.setAttribute('aria-label', 'Contact sheet layout');
  for (const [value, label] of [['preserve', 'Keep comparison columns · bounded pages'], ['compact', 'Wrap selected cells into a compact sheet']]) {
    const option = node('option', '', label); option.value = value; mode.append(option);
  }
  mode.value = matrix ? 'preserve' : 'compact'; modeLabel.append(mode);
  const summary = node('p', 'notice'); summary.setAttribute('role', 'status');
  const note = node('p', 'subtle');
  const selection = () => {
    const compact = mode.value === 'compact';
    const chosen = matrix && !compact ? items.map(item => item.selected === false
      ? { label: `${item.label} · not selected` } : item) : items.filter(item => item.selected !== false);
    return { chosen, pages: contactLayout(chosen.length, columns, compact) };
  };
  let closed = false;
  const save = button('Download', async () => {
    const { chosen, pages } = selection();
    mode.disabled = true;
    try {
      const files = [];
      for (const [index, page] of pages.entries()) {
        const cells = chosen.slice(page.start, page.end);
        const blob = await contactSheet(cells, page.columns);
        if (closed) return;
        files.push({ name: `contact-sheet-page-${index + 1}.png`, blob,
          metadata: { ...page, cells: cells.map(item => item.label) } });
      }
      const blob = files.length === 1 ? files[0].blob : await createArchive(files);
      if (!closed) download(blob, files.length === 1 ? 'qwen-contact-sheet.png' : 'qwen-contact-sheets.zip');
    } finally { mode.disabled = false; }
  });
  function update() {
    const { pages } = selection();
    summary.textContent = `${pages.length} page${pages.length === 1 ? '' : 's'} · ${pages.map(page => `${page.width} × ${page.height} px`).join('; ')}`;
    save.textContent = pages.length === 1 ? 'Download PNG' : `Download ${pages.length} pages ZIP`;
    note.textContent = matrix && mode.value === 'preserve'
      ? 'Comparison columns and cell order stay unchanged. Unselected cells are left blank. Multiple pages include a label manifest.'
      : 'Selected cells keep their order and labels; column placement is wrapped for export.';
  }
  mode.addEventListener('change', update);
  dialog.append(title, button('Close', () => dialog.close(), 'text-button'), modeLabel, summary, note, save);
  dialog.addEventListener('close', () => { closed = true; dialog.remove(); });
  update(); document.body.append(dialog); dialog.showModal();
}
