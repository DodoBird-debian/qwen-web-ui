import { expect, test, type Page } from '@playwright/test';
async function setup(page: Page) {
  await page.route('**/config.json', r => r.fulfill({ json: { endpointId: 'mentions-fixture', serverAuth: true } }));
  await page.route('**/api/runpod/**', r => r.fulfill({ status: 404, json: {} }));
  await page.goto('/');
  await page.evaluate(async () => {
    const path = '/src/references/mentions.ts', { bindMentions } = await import(path);
    const root = document.createElement('section'); root.id = 'mention-fixture';
    root.innerHTML = '<textarea id="mention-a"></textarea><textarea id="mention-b">avoid blur</textarea><div id="mention-list" hidden></div><button id="mention-open">Open fixture tags</button><button id="mention-after">After</button>';
    document.body.prepend(root);
    const w = window as any;
    w.mentionBindings = [{ id: 'one', alias: 'Product', role: '' }, { id: 'two', alias: 'Prop', role: '' }];
    const mentions = bindMentions([root.querySelector('#mention-a')!, root.querySelector('#mention-b')!] as HTMLTextAreaElement[],
      root.querySelector('#mention-list')!, () => w.mentionBindings);
    w.fixtureMentions = mentions;
    root.querySelector('#mention-open')!.addEventListener('click', () => mentions.open());
    w.mentionEvents = [];
    root.addEventListener('keydown', (event: any) => w.mentionEvents.push({ key: event.key, composing: event.isComposing,
      prevented: event.defaultPrevented, trusted: event.isTrusted }));
  });
}
for (const key of ['Enter', 'Tab']) for (const direction of ['forward', 'back']) {
  test(`mention range never crosses fields on ${key}, ${direction}`, async ({ page }) => {
    await setup(page);
    const source = page.locator(direction === 'forward' ? '#mention-a' : '#mention-b');
    const destination = page.locator(direction === 'forward' ? '#mention-b' : '#mention-a');
    await destination.fill('avoid blur'); await source.fill('abcdefgh@Pro');
    await expect(page.locator('#mention-list')).toBeVisible();
    await destination.focus(); await destination.evaluate((area: HTMLTextAreaElement) => area.setSelectionRange(8, 10));
    await destination.press(key);
    await expect(source).toHaveValue('abcdefgh@Pro');
    await expect(destination).toHaveValue(key === 'Enter' ? 'avoid bl\n' : 'avoid blur');
    const events = await page.evaluate(() => (window as any).mentionEvents);
    expect(events.at(-1)).toMatchObject({ key, prevented: false, trusted: true });
  });
}
for (const action of ['caret', 'value', 'bindings', 'detached']) {
  test(`stale mention ${action} cannot replace text`, async ({ page }) => {
    await setup(page); await page.locator('#mention-a').fill('abcdefgh@Pro');
    await page.evaluate(action => {
      const area = document.querySelector('#mention-a') as HTMLTextAreaElement;
      const option = document.querySelector('#mention-list button') as HTMLButtonElement;
      if (action === 'caret') area.setSelectionRange(2, 2);
      if (action === 'value') area.value = 'New untouched text';
      if (action === 'bindings') (window as any).mentionBindings.reverse();
      if (action === 'detached') area.dispatchEvent(new Event('input', { bubbles: true }));
      option.click();
    }, action);
    await expect(page.locator('#mention-a')).toHaveValue(action === 'value' ? 'New untouched text' : 'abcdefgh@Pro');
  });
}
test('normal keyboard, pointer and explicit selection insertion remain usable', async ({ page }) => {
  await setup(page); const area = page.locator('#mention-a');
  await area.fill('Use @Pro'); await area.press('ArrowDown'); await area.press('Enter');
  await expect(area).toHaveValue('Use <image2>');
  await area.fill('Use @Pro'); await page.locator('#mention-list button').first().click();
  await expect(area).toHaveValue('Use <image1>');
  await area.fill('Replace this'); await area.evaluate((a: HTMLTextAreaElement) => a.setSelectionRange(8, 12));
  await page.locator('#mention-open').click(); await page.locator('#mention-list button').first().click();
  await expect(area).toHaveValue('Replace <image1>');
  await area.fill('@Pro'); await area.press('Escape'); await area.press('Enter'); await expect(area).toHaveValue('@Pro\n');
});
for (const key of ['Enter', 'ArrowDown', 'ArrowUp', 'Escape', 'Tab']) for (const field of ['a', 'b']) {
  test(`native composition ${key} is not intercepted in field ${field}`, async ({ page, context }) => {
    await setup(page); const area = page.locator(`#mention-${field}`);
    await area.fill('abcdefgh@'); await expect(page.locator('#mention-list')).toBeVisible();
    const cdp = await context.newCDPSession(page);
    await cdp.send('Input.imeSetComposition', { text: 'Pro', selectionStart: 3, selectionEnd: 3 });
    await area.press(key);
    const events = await page.evaluate(() => (window as any).mentionEvents);
    expect(events.findLast((event: any) => event.key === key)).toMatchObject({ composing: true, prevented: false, trusted: true });
    expect(await area.inputValue()).not.toContain('<image');
    await expect(page.locator('#mention-list')).toBeHidden();
    await cdp.detach();
  });
}
test('composition completion refreshes a committed query and legacy 229 bypasses acceptance', async ({ page, context }) => {
  await setup(page); const area = page.locator('#mention-a'); await area.fill('@');
  const cdp = await context.newCDPSession(page);
  await cdp.send('Input.imeSetComposition', { text: 'Pro', selectionStart: 3, selectionEnd: 3 });
  await cdp.send('Input.insertText', { text: 'Pro' });
  await expect(page.locator('#mention-list')).toBeVisible();
  const prevented = await area.evaluate((a: HTMLTextAreaElement) => {
    const event = new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229, bubbles: true, cancelable: true });
    a.dispatchEvent(event); return event.defaultPrevented;
  });
  expect(prevented).toBe(false); await expect(area).toHaveValue('@Pro');
  await area.press('Enter'); await expect(area).toHaveValue('<image1>'); await cdp.detach();
});

test('switching to an empty field keeps ordinary Enter and leaves the source query intact', async ({ page }) => {
  await setup(page); await page.locator('#mention-a').fill('@Pro'); await page.locator('#mention-b').fill('');
  await page.locator('#mention-b').press('Enter');
  await expect(page.locator('#mention-b')).toHaveValue('\n'); await expect(page.locator('#mention-a')).toHaveValue('@Pro');
});
test.describe('touch mention acceptance', () => {
  test.use({ hasTouch: true });
  test('tap preserves the owner caret and accepts its current query', async ({ page }) => {
    await setup(page); await page.locator('#mention-a').fill('Touch @Pro');
    await page.locator('#mention-list button').first().tap();
    await expect(page.locator('#mention-a')).toHaveValue('Touch <image1>');
    await expect(page.locator('#mention-b')).toHaveValue('avoid blur');
  });
});
for (const prefix of ['@', 'No mention ']) {
  test(`empty/cancelled composition and explicit insertion preserve committed text: ${prefix}`, async ({ page, context }) => {
    await setup(page); const area = page.locator('#mention-a'); await area.fill(prefix);
    const cdp = await context.newCDPSession(page);
    await cdp.send('Input.imeSetComposition', { text: 'Pro', selectionStart: 3, selectionEnd: 3 });
    await page.evaluate(() => (window as any).fixtureMentions.open());
    await expect(page.locator('#mention-list')).toBeHidden(); await expect(area).toHaveValue(prefix + 'Pro');
    await cdp.send('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 });
    await expect(area).toHaveValue(prefix);
    if (prefix === '@') await expect(page.locator('#mention-list')).toBeVisible();
    else await expect(page.locator('#mention-list')).toBeHidden();
    await cdp.detach();
  });
}
