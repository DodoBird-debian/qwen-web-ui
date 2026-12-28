import { test, expect } from '@playwright/test';
import { openTab } from './_ribbon';

for (const kind of ['single', 'series']) {
test(`structured delivery maps a saved missing seed for ${kind}`, async ({page}) => {
  let posts = 0;
  let pixels = '';
  await page.route('**/config.json', route => route.fulfill({json:{endpointId:'delivery-test',serverAuth:true}}));
  await page.route('**/api/runpod/**', route => {
    if (route.request().url().endsWith('/run')) {
      posts++;
      return route.fulfill({json:{id:'job',status:'IN_QUEUE'}});
    }
    return route.fulfill({json:{id:'job',status:'COMPLETED',output:{
      images:[42,44].map(seed=>({seed,width:256,height:256,mime_type:'image/png',image_base64:pixels})),
      delivery:{requested_images:3,returned_images:2,partial:true,warnings:['Partial response.'],
        seeds:[42,43,44].map(seed=>({seed:String(seed),generated:true,returned:seed!==43,recovery_saved:true,reason:seed===43?'size_limit':'returned'}))},
    }}});
  });
  await page.goto('/');
  pixels = await page.evaluate(() => {
    const canvas=document.createElement('canvas');canvas.width=canvas.height=256;
    canvas.getContext('2d')!.fillRect(0,0,256,256);
    return canvas.toDataURL().split(',')[1];
  });
  await page.locator('#prompt').fill('A vase');
  await page.locator('#seed').fill(kind === 'single' ? '-1' : '42');
  await page.locator('#width').fill('256');
  await page.locator('#height').fill('256');
  await openTab(page, 'grid');
  await page.locator('#run-kind').selectOption(kind);
  await openTab(page, 'generation');
  if (kind === 'series') {
    await page.locator('#series-total').fill('3');
    await page.locator('#series-batch').selectOption('3');
  } else await page.locator('#image-count').selectOption('3');
  await expect(page.locator('#generate')).toBeEnabled();
  await page.locator('#generate').click();
  if (kind === 'series') await expect(page.locator('#run-progress')).toContainText('stopped · 2 / 3');
  await expect(page.locator('.result-seed')).toHaveText(['Seed 42','Seed 44']);
  await expect(page.locator('[data-cell-id]').filter({hasText:'Seed 43'})).toContainText('saved on the worker recovery volume');
  if (kind === 'series') {
    page.once('dialog', dialog => {
    expect(dialog.message()).toContain('creates new charges');
    return dialog.dismiss();
    });
    await page.locator('#series-continue').click();
  }
  expect(posts).toBe(1);
});
}
