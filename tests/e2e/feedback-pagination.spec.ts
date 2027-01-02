/**
 * Copyright (c) 2027 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { expect, test } from '@playwright/test';

test('feedback leaves the last pagination controls tappable and supports the keyboard', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  // Use the shared root launcher without needing a signed-in organizer or a
  // long registration list. Keep marketing chrome out of the organizer fixture.
  await page.route('**/api/public/next-event', route => route.fulfill({ json: null }));
  await page.goto('/');
  const launcher = page.getByRole('button', { name: 'Report a bug / feedback', exact: true });
  await launcher.evaluate(button => {
    const controls = document.createElement('nav');
    controls.setAttribute('aria-label', 'Test pagination');
    controls.style.cssText = 'display:flex;justify-content:flex-end;gap:12px;padding:16px';
    for (const label of ['Previous', 'Next']) {
      const item = document.createElement('button');
      item.textContent = label;
      item.style.cssText = 'min-width:64px;height:44px';
      item.onclick = () => { controls.dataset.pressed = label; };
      controls.append(item);
    }
    button.parentElement!.before(controls);
    window.scrollTo(0, document.documentElement.scrollHeight);
  });

  const controls = page.getByRole('navigation', { name: 'Test pagination' });
  for (const name of ['Previous', 'Next']) {
    const link = controls.getByRole('button', { name, exact: true });
    await link.click({ timeout: 3000 });
    await expect(controls).toHaveAttribute('data-pressed', name);
  }
  await launcher.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog', { name: 'Report a bug / feedback' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(launcher).toBeFocused();
});
