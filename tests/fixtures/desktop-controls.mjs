import { expect } from '@playwright/test';

// Exercise desktop-only launchers through a real resize, then keep testing
// the open form at its original width. Resizing must never discard a draft.
export async function withDesktopControls(page, action) {
  const original = page.viewportSize();
  if (original.width > 760) return action();
  try {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await expect(page.locator('html')).toHaveAttribute('data-interface', 'desktop');
    return await action();
  } finally {
    await page.setViewportSize(original);
    await expect(page.locator('html')).toHaveAttribute('data-interface', 'mobile');
  }
}

export async function openDesktopControl(button) {
  const page = button.page();
  if (page.viewportSize().width <= 760) await expect(button).toHaveCount(0);
  await withDesktopControls(page, () => button.click());
}
