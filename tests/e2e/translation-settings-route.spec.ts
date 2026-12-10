import { expect, test } from './fixtures.js';
import { rpc } from './helpers/reader.js';
import { defaultTranslationConnection } from '../../src/shared/translation-connection.js';

test('editing and restoring the translation route does not translate a page', async ({
  page,
  dshHost
}) => {
  await page.goto(dshHost.authenticatedUrl);
  const customModel = 'qa-custom';
  await rpc(page.request, dshHost.origin, 'settings.save', {
    baseUrl: 'http://127.0.0.1:1',
    model: customModel
  });
  let translations = 0;
  page.on('request', request => {
    if (
      request.method() === 'POST' &&
      request.url().endsWith('/paper-reader/action') &&
      request.postDataJSON()?.op === 'translation.page'
    ) {
      translations++;
    }
  });
  await page.goto(dshHost.origin + '/api/paper-reader/app/index.html?doc=pagedattention&page=6');
  await expect(page.locator('#loading')).toBeHidden();
  await page.locator('#more').click();
  const settingsButton = page.getByRole('button', { name: 'Connections', exact: true });
  await settingsButton.click();
  const dialog = page.locator('#dialog');
  await expect(dialog.getByText('Displayed translation', { exact: false }).first()).toBeVisible();
  await expect(dialog.locator('[name=model]')).toHaveValue(customModel);
  await dialog.getByRole('button', { name: 'Restore automatic route on save' }).click();
  await expect(dialog.locator('[name=baseUrl]')).toHaveValue(defaultTranslationConnection.baseUrl);
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.locator('#more').click();
  await settingsButton.click();
  await expect(dialog.locator('[name=model]')).toHaveValue(customModel);
  await dialog.getByRole('button', { name: 'Restore automatic route on save' }).click();
  await dialog.getByRole('button', { name: 'Save connections' }).click();
  await expect(dialog).toBeHidden();
  expect(translations).toBe(0);
});
