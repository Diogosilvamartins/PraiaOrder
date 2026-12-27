import { expect, test } from '@playwright/test'

test('sem sinal, abrir uma tela mostra o aviso e ela volta sozinha', async ({ page, context }) => {
  await page.goto('/privacidade')
  await page.evaluate(async () => {
    await navigator.serviceWorker.register('/sw.js')
    await navigator.serviceWorker.ready
  })
  await page.reload()
  await context.setOffline(true)
  await page.goto('/entrar')
  await expect(page.getByRole('heading', { name: 'Sem internet' })).toBeVisible()
  await context.setOffline(false)
  await expect(page.getByRole('button', { name: 'Entrar' })).toBeVisible({ timeout: 15_000 })
})
