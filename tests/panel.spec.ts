import { test, expect } from '@grafana/plugin-e2e';

test.describe('demo shop', () => {
  test.beforeEach(async ({ gotoDashboardPage, readProvisionedDashboard, page }) => {
    const dashboard = await readProvisionedDashboard({ fileName: 'dashboard.json' });
    await gotoDashboardPage(dashboard);
    // The generator and Tempo need some time after the start before the metrics exist.
    await expect(page.getByRole('button', { name: /^Close prod-eu/ })).toBeVisible({ timeout: 120_000 });
  });

  test('opens the groups and the details of a service', async ({ page }) => {
    await page.getByRole('button', { name: 'View', exact: true }).click();
    await page.getByRole('button', { name: 'Open all' }).click();
    await page.keyboard.press('Escape');
    // The map moves to the service, because it can be outside of the visible part.
    await page.getByLabel('Find a service or group').fill('payment-service');
    await expect(page.getByText(/^[12] match/)).toBeVisible();
    await page.getByLabel('Find a service or group').press('Enter');
    await page
      .getByRole('button', { name: /^payment-service/ })
      .first()
      .click();
    const details = page.getByRole('complementary', { name: 'Details' });
    await expect(details).toContainText('payment-service');
    await expect(details).toContainText('Callees');
  });

  test('keeps the keyboard focus on a group that opens and closes', async ({ page }) => {
    const closed = page.getByRole('button', { name: /^Open checkout/ }).first();
    await closed.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('button', { name: /^Close checkout/ }).first()).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(closed).toBeFocused();
  });

  test('keeps the lines after a refresh in the background', async ({ page }) => {
    const lines = page.locator('.react-flow__edge path');
    await expect(lines.first()).toBeAttached();
    const count = await lines.count();
    // In a tab in the background, the browser does not measure the elements of the page.
    await page.evaluate(() => {
      const original = Element.prototype.querySelectorAll;
      Element.prototype.querySelectorAll = function (selector: string) {
        return selector === '.source' || selector === '.target' ? [] : original.call(this, selector);
      } as typeof original;
    });
    const loaded = page.waitForResponse((r) => r.url().includes('/api/ds/query'));
    await page.getByRole('button', { name: 'Refresh', exact: true }).click();
    await loaded;
    await page.waitForTimeout(3000);
    expect(await lines.count()).toBeGreaterThanOrEqual(count * 0.8);
  });

  test('shows the code of the web pages as a client outside of the groups', async ({ page }) => {
    const browser = page.getByRole('button', { name: /^shop-pages, Browser, prod-eu \/ storefront/ });
    await expect(browser).toBeAttached();
    await page
      .getByRole('button', { name: /^Open storefront/ })
      .first()
      .click();
    await expect(page.getByRole('button', { name: /^Close storefront/ }).first()).toBeAttached();
    await expect(browser).toBeAttached();
  });

  test('shows the services as a list', async ({ page }) => {
    await page.getByRole('radio', { name: 'List' }).check({ force: true });
    await page
      .getByRole('button', { name: /checkout-service/ })
      .first()
      .click();
    await expect(page.getByRole('complementary', { name: 'Details' })).toContainText('checkout-service');
  });

  test('moves the focus to another service', async ({ page }) => {
    await page.getByRole('radio', { name: 'List' }).check({ force: true });
    await page
      .getByRole('button', { name: /checkout-service/ })
      .first()
      .click();
    await page.getByRole('button', { name: 'Focus service' }).click();
    const focus = page.getByRole('combobox', { name: 'Focus', exact: true });
    await expect(focus).toHaveValue('checkout-service');
    await focus.click();
    await focus.fill('payment-service');
    await page
      .getByRole('option', { name: /payment-service/ })
      .first()
      .click();
    await expect(focus).toHaveValue('payment-service');
  });

  test('starts a focus on a namespace from the list', async ({ page }) => {
    const focus = page.getByRole('combobox', { name: 'Focus', exact: true });
    await focus.click();
    await focus.fill('payments');
    await page
      .getByRole('option', { name: /payments/ })
      .first()
      .click();
    await expect(focus).toHaveValue('payments');
    await expect(page.getByRole('combobox', { name: 'Steps around the focus' })).toHaveValue('All steps');
    await page.getByRole('button', { name: 'Show all services' }).click();
    await expect(focus).toHaveValue('');
  });

  test('searches the traces of a healthy service when the user opens a section', async ({ page }) => {
    await page.getByRole('radio', { name: 'List' }).check({ force: true });
    await page
      .getByRole('button', { name: /search-service/ })
      .first()
      .click();
    const details = page.getByRole('complementary', { name: 'Details' });
    const section = details.getByRole('button', { name: /^Slowest operations/ });
    await expect(section).toHaveAttribute('aria-expanded', 'false');
    await section.click();
    await expect(details).toContainText(/in the latest traces of/);
    await expect(details).not.toContainText('Searching');
  });

  test('shows a message broker one time, and an unnamed database for each namespace', async ({ page }) => {
    test.setTimeout(150_000);
    await page.getByRole('radio', { name: 'List' }).check({ force: true });
    const groupsOf = (name: string) =>
      page.locator('tbody tr').evaluateAll(
        (rows, wanted) =>
          (rows as HTMLTableRowElement[])
            .filter((r) => r.cells[1].innerText.trim() === wanted)
            .map((r) => r.cells[2].textContent)
            .sort(),
        name
      );
    await expect(async () => {
      // The panel keeps the namespaces of the hosts for some minutes, also when the metrics did not exist yet.
      await page.reload();
      await expect(page.getByRole('button', { name: 'checkout-service' }).first()).toBeVisible();
      expect(await groupsOf('nats')).toEqual(['prod-eu / platform', 'prod-us / platform']);
      expect(await groupsOf('memcached')).toEqual([
        'prod-eu / catalog',
        'prod-eu / storefront',
        'prod-us / catalog',
        'prod-us / storefront',
      ]);
    }).toPass({ timeout: 120_000 });
  });

  test('offers to remove the filters of an empty map', async ({ page }) => {
    await page.getByLabel('Find a service or group').fill('does-not-exist');
    await page.getByRole('button', { name: 'Only matches' }).click();
    await page.getByRole('button', { name: 'Remove filters' }).click();
    await expect(page.getByRole('button', { name: /^Close prod-eu/ })).toBeVisible();
  });
});

test('asks for a data source', async ({ panelEditPage, page }) => {
  await panelEditPage.setVisualization('Service map');
  await expect(page.getByText('Select a Prometheus data source in the panel options.')).toBeVisible();
});
