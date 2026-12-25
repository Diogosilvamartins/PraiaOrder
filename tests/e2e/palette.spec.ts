import { expect, test } from '@playwright/test'

const canvas = () => getComputedStyle(document.body).backgroundColor

test('cinza é o padrão e a cor escolhida fica no aparelho', async ({ page, context }) => {
  const errors: string[] = []
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
  await page.goto('/entrar')
  await expect(page.locator('html')).toHaveAttribute('data-paleta', 'cinza')
  await expect(page.getByRole('button', { name: 'Cinza' })).toHaveAttribute('aria-pressed', 'true')
  expect(await page.evaluate(canvas)).toBe('rgb(238, 239, 239)')
  await page.getByRole('button', { name: 'Âmbar' }).click()
  expect(await page.evaluate(canvas)).toBe('rgb(244, 239, 230)')
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-paleta', 'ambar')
  // A tela do cliente não tem a escolha e ignora a cor guardada no aparelho.
  await page.goto('/mesa')
  expect(await page.evaluate(canvas)).toBe('rgb(238, 239, 239)')
  await expect(page.getByRole('group', { name: 'Cores da tela' })).toHaveCount(0)
  await page.goto('/entrar')
  // Um valor inventado no cookie não chega à página.
  await context.addCookies([{ name: 'praia_paleta', value: '"><script>', url: 'http://localhost:3000' }])
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-paleta', 'cinza')
  expect(errors.filter((e) => !e.includes('WebGL'))).toEqual([])
})
