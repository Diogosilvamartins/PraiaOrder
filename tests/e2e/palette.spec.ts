import { expect, test } from '@playwright/test'

test('sem estabelecimento a tela é cinza, e o login e o cliente não escolhem cor', async ({ page }) => {
  for (const path of ['/entrar', '/mesa']) {
    await page.goto(path)
    expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe('rgb(238, 239, 239)')
    await expect(page.getByRole('group', { name: 'Cores da tela' })).toHaveCount(0)
  }
})
