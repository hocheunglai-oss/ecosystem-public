import { expect } from '@playwright/test';

export async function backToList(dialog) {
  if (dialog.page().viewportSize().width > 760) return;
  const back = dialog.getByRole('button', { name: 'Back to enquiries' });
  if (await back.isVisible()) await back.click();
  await expect(dialog.locator('.center-queue-new')).toBeVisible();
}

export async function mobileNew(dialog) {
  if (dialog.page().viewportSize().width > 760) return;
  await backToList(dialog);
  await dialog.getByRole('button', { name: /^New enquiry$/i }).click();
  await expect(dialog.getByLabel('Raw enquiry', {exact:true})).toBeVisible();
}

export async function expandEnquiry(dialog, label) {
  if (dialog.page().viewportSize().width > 760) return;
  const control = dialog.locator('summary').filter({hasText:label});
  await expect(control).toBeVisible();
  if (!await control.evaluate(node => node.parentElement.open)) await control.click();
}

export async function actionsFor(dialog, card) {
  if (dialog.page().viewportSize().width > 760) return card;
  await backToList(dialog);
  await card.getByRole('button',{name:/^Open /}).click();
  const editor = dialog.locator('.center-editor-grid');
  await expect(editor.locator('.center-lifecycle, .center-draft-actions').first()).toBeVisible();
  return editor;
}
