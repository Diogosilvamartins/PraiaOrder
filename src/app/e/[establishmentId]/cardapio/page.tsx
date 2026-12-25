import Link from 'next/link'
import { Button, Field, Notice, Page, Select } from '@/components/ui'
import { menu } from '@/features/menu/manage'
import { MESSAGES } from '@/features/messages'
import { formatPrice, inputPrice } from '@/features/money'
import { pageContext } from '../page-context'
import { StaffForm } from '../staff-form'
import { change } from './actions'

export default async function Menu({ params, searchParams }: {
  params: Promise<{ establishmentId: string }>; searchParams: Promise<{ m?: string }>
}) {
  const { user, place } = await pageContext(params, 'menu.manage')
  const categories = await menu(user.id, place.id)
  const { m } = await searchParams
  const form = { action: change, establishmentId: place.id }
  const summary = 'min-h-12 cursor-pointer py-2 font-semibold underline'

  return (
    <Page title="Cardápio">
      <Notice message={m ? MESSAGES[m] : undefined} />
      <StaffForm {...form} intent="add-category">
        <Field label="Nova categoria" name="name" maxLength={60} required />
        <Button>Criar categoria</Button>
      </StaffForm>

      {categories.map((category) => (
        <section key={category.id} data-testid={`category-${category.name}`} className="space-y-3 border-t-4 border-black pt-4">
          <h2 className="text-xl font-bold">{category.name}</h2>
          <ul className="space-y-3">
            {category.products.map((product) => (
              <li key={product.id} data-testid={`product-${product.name}`} className="space-y-2 rounded-lg border-2 border-black p-3">
                <p className="font-bold">{product.name}: {formatPrice(product.price_cents)}</p>
                <p>{product.station === 'bar' ? 'Bar' : 'Cozinha'}{product.available ? '' : '. Fora do cardápio'}</p>
                <StaffForm {...form} intent="toggle-product" id={product.id}>
                  <Button variant="secondary">{product.available ? 'Marcar em falta' : 'Voltar ao cardápio'}</Button>
                </StaffForm>
                <details>
                  <summary className={summary}>Editar e adicionais</summary>
                  <StaffForm {...form} intent="update-product" id={product.id}>
                    <Field label="Nome" name="name" defaultValue={product.name} maxLength={80} required />
                    <Field label="Preço" name="price" defaultValue={inputPrice(product.price_cents)} inputMode="decimal" required />
                    <Button variant="secondary">Salvar produto</Button>
                  </StaffForm>
                  <ul className="mt-4 space-y-2">
                    {product.options.map((option) => (
                      <li key={option.id}>
                        <StaffForm {...form} intent="delete-option" id={option.id}>
                          <Button variant="secondary">Tirar {option.name} (+ {formatPrice(option.price_cents)})</Button>
                        </StaffForm>
                      </li>
                    ))}
                  </ul>
                  <StaffForm {...form} intent="add-option" id={product.id} className="mt-4 space-y-3">
                    <Field label="Adicional" name="name" maxLength={60} required />
                    <Field label="Preço do adicional" name="price" inputMode="decimal" defaultValue="0,00" required />
                    <Button variant="secondary">Criar adicional</Button>
                  </StaffForm>
                  <StaffForm {...form} intent="delete-product" id={product.id} className="mt-4">
                    <Button variant="secondary">Apagar produto</Button>
                  </StaffForm>
                </details>
              </li>
            ))}
          </ul>
          <details>
            <summary className={summary}>Novo produto em {category.name}</summary>
            <StaffForm {...form} intent="add-product">
              <input type="hidden" name="categoryId" value={category.id} />
              <Field label="Produto" name="name" maxLength={80} required />
              <Field label="Descrição (opcional)" name="description" maxLength={300} />
              <Field label="Preço" name="price" inputMode="decimal" placeholder="12,50" required />
              <Select label="Quem prepara" name="station" defaultValue="kitchen">
                <option value="kitchen">Cozinha</option>
                <option value="bar">Bar</option>
              </Select>
              <Button>Criar produto</Button>
            </StaffForm>
          </details>
          <details>
            <summary className={summary}>Apagar categoria</summary>
            <StaffForm {...form} intent="delete-category" id={category.id}>
              <Button variant="secondary">Apagar {category.name} e os produtos dela</Button>
            </StaffForm>
          </details>
        </section>
      ))}
      <Link className="underline" href={`/e/${place.id}`}>Voltar</Link>
    </Page>
  )
}
