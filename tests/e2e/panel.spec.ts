import { expect, test } from '@playwright/test'
import { newPlace, root, signIn } from './helpers'

test.describe('no computador', () => {
  test.use({ viewport: { width: 1440, height: 900 }, isMobile: false, hasTouch: false })

  test('a lateral fica fixa, marca a página atual e mostra só o que o perfil pode', async ({ page }) => {
    const errors: string[] = []
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
    const owner = await newPlace()
    await signIn(page, owner.user.username)
    await page.goto(`/e/${owner.id}`)
    const nav = page.getByRole('navigation', { name: 'Menu do painel' })
    for (const name of ['Início', 'Pedidos', 'Cardápio', 'Mesas', 'Usuários', 'Configurações']) {
      await expect(nav.getByRole('link', { name })).toBeVisible()
    }
    await nav.getByRole('link', { name: 'Cardápio' }).click()
    await expect(nav.getByRole('link', { name: 'Cardápio' })).toHaveAttribute('aria-current', 'page')
    await expect(page.getByRole('heading', { level: 1, name: 'Cardápio' })).toBeVisible()
    expect(errors).toEqual([])

    await page.context().clearCookies()
    const waiter = await newPlace('waiter')
    await signIn(page, waiter.user.username)
    await page.goto(`/e/${waiter.id}`)
    for (const name of ['Pedidos', 'Mesas']) await expect(nav.getByRole('link', { name })).toBeVisible()
    for (const name of ['Cardápio', 'Usuários', 'Configurações']) {
      await expect(nav.getByRole('link', { name })).toHaveCount(0)
    }
  })

  test('o cardápio filtra por busca e categoria e liga a disponibilidade', async ({ page }) => {
    const place = await newPlace()
    for (const [category, product] of [['Bebidas', 'Água de coco'], ['Petiscos', 'Batata frita']]) {
      const [c] = await root`insert into public.categories (establishment_id, name) values (${place.id}, ${category}) returning id`
      await root`insert into public.products (establishment_id, category_id, name, price_cents) values (${place.id}, ${c.id}, ${product}, 800)`
    }
    await signIn(page, place.user.username)
    await page.goto(`/e/${place.id}/cardapio`)
    const coco = page.getByTestId('product-Água de coco'), batata = page.getByTestId('product-Batata frita')
    await page.getByRole('button', { name: 'Petiscos' }).click()
    await expect(coco).toBeHidden()
    await expect(batata).toBeVisible()
    await page.getByRole('button', { name: 'Todos' }).click()
    await page.getByLabel('Buscar item').fill('agua')
    await expect(coco).toBeVisible()
    await expect(batata).toBeHidden()
    const toggle = coco.getByRole('switch')
    await expect(toggle).toBeChecked()
    await toggle.click()
    await expect(toggle).not.toBeChecked()
    await expect(coco).toContainText('Em falta')
    await expect(page).toHaveURL(/m=ok/)
    await expect(page.getByLabel('Buscar item')).toHaveValue('agua')
    await expect(batata).toBeHidden()
  })
})

test('a gaveta e as configurações avisam antes de perder o que foi digitado', async ({ page }) => {
  const place = await newPlace()
  await signIn(page, place.user.username)
  await page.goto(`/e/${place.id}/mesas/qr`)
  await page.getByRole('button', { name: 'Novo setor' }).click()
  await page.getByRole('button', { name: 'Criar setor' }).click()
  await expect(page.getByText('Preencha este campo.')).toBeVisible()
  await page.getByLabel('Nome do setor').fill('Deck')
  page.once('dialog', (d) => void d.dismiss())
  await page.getByRole('button', { name: 'Fechar' }).click()
  await expect(page.getByLabel('Nome do setor')).toHaveValue('Deck')
  page.once('dialog', (d) => void d.accept())
  await page.getByRole('button', { name: 'Fechar' }).click()
  await expect(page.getByLabel('Nome do setor')).toHaveCount(0)

  await page.goto(`/e/${place.id}/configuracoes?aba=operacao`)
  await page.getByLabel('Prazo em minutos').fill('9')
  page.once('dialog', (d) => void d.dismiss())
  await page.getByRole('navigation', { name: 'Atalhos' }).getByRole('link', { name: 'Pedidos' }).click()
  await expect(page).toHaveURL(/configuracoes/)
})

test('a próxima mesa sai com um toque e o número certo', async ({ page }) => {
  const place = await newPlace()
  await root`insert into public.sectors (establishment_id, name) values (${place.id}, 'Areia')`
  await signIn(page, place.user.username)
  await page.goto(`/e/${place.id}/mesas/qr`)
  await expect(page.getByRole('button', { name: /Mais uma mesa/ })).toHaveCount(0)
  await page.getByRole('button', { name: 'Adicionar Mesa' }).click()
  // A gaveta fica aberta e o número seguinte já vem preenchido.
  await expect(page.getByLabel('Número')).toHaveValue('1')
  await page.getByRole('button', { name: 'Criar mesa' }).click()
  await expect(page.getByAltText('QR de Mesa 1')).toBeVisible()
  await expect(page.getByLabel('Número')).toHaveValue('2')
  await page.getByRole('button', { name: 'Criar mesa' }).click()
  await expect(page.getByAltText('QR de Mesa 2')).toBeVisible()
  await expect(page.getByText(/guarda-s/i)).toHaveCount(0)
})

test('no celular o menu abre, navega e fecha', async ({ page }) => {
  const place = await newPlace()
  await signIn(page, place.user.username)
  await page.goto(`/e/${place.id}`)
  const nav = page.getByRole('navigation', { name: 'Menu do painel' })
  await expect(nav).toBeHidden()
  await page.getByRole('button', { name: 'Abrir menu' }).click()
  await nav.getByRole('link', { name: 'Pedidos' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Pedidos' })).toBeVisible()
  await expect(nav).toBeHidden()
})
