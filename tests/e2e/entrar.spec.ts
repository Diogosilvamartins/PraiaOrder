import { expect, test } from '@playwright/test'

test('a tela de login abre o guarda-sol em 3D sem erros e sem atrapalhar o formulário', async ({ page }) => {
  const errors: string[] = []
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
  await page.goto('/entrar')
  await expect(page.getByLabel('Usuário')).toBeInViewport()
  await expect(page.getByRole('button', { name: 'Entrar' })).toBeInViewport()
  await expect(page.locator('canvas[data-ready]')).toBeVisible()
  expect(errors).toEqual([])
})

test('com redução de movimento fica o guarda-sol parado, sem 3D', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/entrar')
  await page.waitForLoadState('networkidle')
  await expect(page.getByTestId('guarda-sol-fixo')).toBeVisible()
  await expect(page.locator('canvas')).toHaveCount(0)
})
