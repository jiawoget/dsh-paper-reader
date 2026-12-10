import { expect, test } from './fixtures.js';
import { openReader } from './host.js';

test('explains the PDF page linked from a portable Obsidian export', async ({ page, dshHost }) => {
  const reader = await openReader(page, dshHost.authenticatedUrl);
  await reader.getByRole('button', { name: 'Show notes', exact: true }).click();
  await expect(reader.getByRole('button', { name: /Export location modes/ })).toHaveAccessibleName(
    /Obsidian vault: PDF links open the cited page in the exported copy/
  );
});
