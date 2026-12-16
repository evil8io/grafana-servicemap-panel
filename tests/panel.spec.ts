import { test, expect } from '@grafana/plugin-e2e';

test('shows the services of the demo and opens the details', async ({
  gotoDashboardPage,
  readProvisionedDashboard,
  page,
}) => {
  const dashboard = await readProvisionedDashboard({ fileName: 'dashboard.json' });
  await gotoDashboardPage(dashboard);
  await expect(page.getByRole('button', { name: /^Close prod-eu/ })).toBeVisible({ timeout: 60_000 });
  await page.getByRole('button', { name: 'Open all' }).click();
  // The map moves to the service, because it can be outside of the visible part.
  await page.getByLabel('Find a service or group').fill('payment-service');
  await page.getByLabel('Find a service or group').press('Enter');
  await page
    .getByRole('button', { name: /^payment-service/ })
    .first()
    .click();
  await expect(page.getByRole('complementary', { name: 'Details' })).toContainText('payment-service');
});

test('asks for a data source', async ({ panelEditPage, page }) => {
  await panelEditPage.setVisualization('Service map');
  await expect(page.getByText('Select a Prometheus data source in the panel options.')).toBeVisible();
});
