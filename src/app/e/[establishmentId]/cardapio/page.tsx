import { PanelPage } from '@/components/panel'
import { Button, Field, Notice, Select } from '@/components/ui'
import { menu, type Product } from '@/features/menu/manage'
import { MESSAGES } from '@/features/messages'
import { formatPrice, inputPrice } from '@/features/money'
import { pageContext } from '../page-context'
import { StaffForm } from '../staff-form'
import { change } from './actions'
import { Board } from './board'

export default async function Menu({ params, searchParams }: {
  params: Promise<{ establishmentId: string }>; searchParams: Promise<{ m?: string }>
}) {
  const { user, place } = await pageContext(params, 'menu.manage')
  const categories = await menu(user.id, place.id)
  const { m } = await searchParams
  const form = { action: change, establishmentId: place.id }

  const card = (product: Product) => (
    <article data-testid={`product-${product.name}`} className="card space-y-3">
      <p className="flex items-start justify-between gap-3">
        <span className="font-(family-name:--font-display) text-xl font-bold">{product.name}</span>
        <span className="text-xl font-bold whitespace-nowrap text-[#b8431f]">{formatPrice(product.price_cents)}</span>
      </p>
      {product.description && <p className="text-[#4b5563]">{product.description}</p>}
      <p className="text-base text-[#4b5563]">Preparo: {product.station === 'bar' ? 'bar' : 'cozinha'}</p>
      <StaffForm {...form} intent="toggle-product" id={product.id}>
        <button role="switch" aria-checked={product.available} aria-label={`${product.name} disponível`} className="flex min-h-12 items-center gap-3 font-medium">
          <span aria-hidden="true" className={`flex h-8 w-14 rounded-full p-1 ${product.available ? 'justify-end bg-(--brand)' : 'justify-start bg-[#8a8f98]'}`}>
            <span className="size-6 rounded-full bg-white" />
          </span>
          {product.available ? 'Disponível' : 'Em falta'}
        </button>
      </StaffForm>
      <details>
        <summary className="min-h-12 cursor-pointer py-2 font-semibold underline">Editar e adicionais</summary>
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
    </article>
  )

  return (
    <PanelPage
      title="Cardápio" subtitle="Gerencie os itens do cardápio"
      actions={<>
        <details className="action">
          <summary>Categorias</summary>
          <div className="card max-w-xl space-y-4">
            <StaffForm {...form} intent="add-category">
              <Field label="Nova categoria" name="name" maxLength={60} required />
              <Button>Criar categoria</Button>
            </StaffForm>
            {categories.map((category) => (
              <details key={category.id}>
                <summary className="min-h-12 cursor-pointer py-2 font-semibold underline">Apagar {category.name}</summary>
                <StaffForm {...form} intent="delete-category" id={category.id}>
                  <Button variant="secondary">Apagar {category.name} e os {category.products.length} itens dela</Button>
                </StaffForm>
              </details>
            ))}
          </div>
        </details>
        {categories.length > 0 && (
          <details className="action primary">
            <summary>Novo item</summary>
            <div className="card max-w-xl">
              <StaffForm {...form} intent="add-product">
                <Select label="Categoria" name="categoryId">
                  {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </Select>
                <Field label="Produto" name="name" maxLength={80} required />
                <Field label="Descrição (opcional)" name="description" maxLength={300} />
                <Field label="Preço" name="price" inputMode="decimal" placeholder="12,50" required />
                <Select label="Quem prepara" name="station" defaultValue="kitchen">
                  <option value="kitchen">Cozinha</option>
                  <option value="bar">Bar</option>
                </Select>
                <Button>Criar produto</Button>
              </StaffForm>
            </div>
          </details>
        )}
      </>}
    >
      <Notice message={m ? MESSAGES[m] : undefined} />
      <Board
        categories={categories.map(({ id, name }) => ({ id, name }))}
        items={categories.flatMap((c) => c.products.map((p) => ({ id: p.id, categoryId: c.id, text: `${p.name} ${p.description}`, card: card(p) })))}
      />
    </PanelPage>
  )
}
