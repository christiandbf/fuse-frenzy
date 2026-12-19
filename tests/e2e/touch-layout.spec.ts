import { expect, test } from '@playwright/test';

// A phone: a coarse pointer shows the touch pad, and the viewport meta applies.
test.use({ hasTouch: true, isMobile: true });

const SCREENS = [
  { name: 'landscape', width: 852, height: 393 },
  { name: 'small landscape', width: 568, height: 320 },
  { name: 'tiny portrait', width: 320, height: 568 },
  { name: 'small portrait', width: 375, height: 667 },
  { name: 'portrait', width: 393, height: 852 },
];

for (const { name, width, height } of SCREENS) {
  test(`every control and the whole Board fit on a ${width}x${height} ${name} phone`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto('/');
    await page.click('#solo');
    await expect(page.locator('#boom')).toBeVisible();
    await expect(page.locator('#score span')).toHaveCount(4);

    const boxes = await page.evaluate(() =>
      ['#c', '#dirs', '#boom', '#start', '#back', '#mute', '#score', '#status'].map(selector => {
        const box = document.querySelector(selector)?.getBoundingClientRect();
        if (!box) throw new Error(`Missing ${selector}`);
        return { selector, left: box.left, top: box.top, right: box.right, bottom: box.bottom };
      }),
    );
    const offScreen = boxes.filter(
      box => box.left < 0 || box.top < 0 || box.right > width || box.bottom > height,
    );
    expect(offScreen).toEqual([]);

    // Nothing to press may cover anything else to press, or the Board.
    const solid = boxes.filter(box => !['#score', '#status'].includes(box.selector));
    const overlapping = solid.flatMap((a, i) =>
      solid
        .slice(i + 1)
        .filter(b => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom)
        .map(b => `${a.selector} and ${b.selector}`),
    );
    expect(overlapping).toEqual([]);

    // The Board keeps a playable size, and the pad's buttons never shrink.
    const board = await page.locator('#c').boundingBox();
    expect(Math.min(board?.width ?? 0, board?.height ?? 0)).toBeGreaterThan(190);
    expect(await page.locator('#boom').boundingBox()).toMatchObject({ width: 92, height: 92 });
  });
}

test('the page cannot be zoomed by touch', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('meta[name="viewport"]')).toHaveAttribute('content', /user-scalable=no/);
  // Safari on iPhone ignores the meta tag for pinches, but obeys this.
  await expect(page.locator('html')).toHaveCSS('touch-action', 'pan-x pan-y');
});
