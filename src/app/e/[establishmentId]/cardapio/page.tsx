import { PanelPage } from '@/components/panel'
import { Sheet } from '@/components/sheet'
import { Badge, Button, Field, Notice, Select } from '@/components/ui'
import { menu, type Product } from '@/features/menu/manage'
import { MESSAGES } from '@/features/messages'
import { formatPrice, inputPrice, PRICE_INPUT } from '@/features/money'
import { pageContext } from '../page-context'
import { StaffForm } from '../staff-form'
import { change } from './actions'
import { AskDoneness } from './ask-doneness'
import { Board } from './board'
import { Switch } from './switch'

export default async function Menu({ params, searchParams }: {
  params: Promise<{ establishmentId: string }>; searchParams: Promise<{ m?: string; q?: string; categoria?: string }>
}) {
  const { user, place } = await pageContext(params, 'menu.manage')
  const categories = await menu(user.id, place.id)
  const { m, q, categoria } = await searchParams
  const form = { action: change, establishmentId: place.id }

  const card = (product: Product) => (
    <article data-testid={`product-${product.name}`} className="card card-link flex h-full flex-col gap-3">
      <p className="flex items-start justify-between gap-3">
        <span className="font-display text-xl font-bold">{product.name}</span>
        <span className="text-xl font-bold whitespace-nowrap text-price">{formatPrice(product.price_cents)}</span>
      </p>
      {product.description && <p className="text-muted">{product.description}</p>}
      <p className="flex flex-wrap gap-2">
        <Badge>{product.station === 'bar' ? 'Bar' : 'Cozinha'}</Badge>
        {product.options.length > 0 && <Badge>{product.options.length} {product.options.length === 1 ? 'adicional' : 'adicionais'}</Badge>}
        {product.asks_doneness && <Badge>Pergunta o ponto</Badge>}
      </p>
      <div className="mt-auto flex flex-wrap items-center justify-between gap-3 border-t border-line pt-3">
        <StaffForm {...form} intent="toggle-product" id={product.id}>
          <Switch name={product.name} on={product.available} />
        </StaffForm>
        <Sheet trigger="Editar e adicionais" title={product.name} keepOpen>
          <StaffForm {...form} intent="update-product" id={product.id} className="card space-y-3">
            <Field label="Nome" name="name" defaultValue={product.name} maxLength={80} required />
            <Field label="Preço" name="price" defaultValue={inputPrice(product.price_cents)} {...PRICE_INPUT} required />
            <AskDoneness on={product.asks_doneness} />
            <Button>Salvar produto</Button>
          </StaffForm>
          <div className="card space-y-3">
            {product.options.map((option) => (
              <StaffForm key={option.id} {...form} intent="delete-option" id={option.id}>
                <Button variant="secondary">Tirar {option.name} (+ {formatPrice(option.price_cents)})</Button>
              </StaffForm>
            ))}
            <StaffForm {...form} intent="add-option" id={product.id}>
              <Field label="Adicional" name="name" maxLength={60} required />
              <Field label="Preço do adicional" name="price" defaultValue="0,00" {...PRICE_INPUT} required />
              <Button variant="secondary">Criar adicional</Button>
            </StaffForm>
          </div>
          <StaffForm {...form} intent="delete-product" id={product.id} confirm={`Apagar ${product.name}?`}>
            <Button variant="danger">Apagar produto</Button>
          </StaffForm>
        </Sheet>
      </div>
    </article>
  )

  return (
    <PanelPage
      title="Cardápio" subtitle="Gerencie os itens do cardápio"
      actions={<>
        <Sheet trigger="Categorias" title="Categorias" keepOpen>
          <StaffForm {...form} intent="add-category" className="card space-y-3">
            <Field label="Nova categoria" name="name" maxLength={60} required />
            <Button>Criar categoria</Button>
          </StaffForm>
          {categories.map((category) => (
            <div key={category.id} className="card space-y-3">
              <p className="font-bold">{category.name} <span className="font-normal text-muted">({category.products.length})</span></p>
              <StaffForm {...form} intent="delete-category" id={category.id} confirm={`Apagar ${category.name} e os itens dela?`}>
                <Button variant="danger">Apagar {category.name}</Button>
              </StaffForm>
            </div>
          ))}
        </Sheet>
        {categories.length > 0 && (
          <Sheet trigger="Novo item" title="Novo item" variant="primary">
            <StaffForm {...form} intent="add-product" className="card space-y-3">
              <Select label="Categoria" name="categoryId">
                {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </Select>
              <Field label="Produto" name="name" maxLength={80} required />
              <Field label="Descrição (opcional)" name="description" maxLength={300} />
              <Field label="Preço" name="price" placeholder="12,50" {...PRICE_INPUT} required />
              <Select label="Quem prepara" name="station" defaultValue="kitchen">
                <option value="kitchen">Cozinha</option>
                <option value="bar">Bar</option>
              </Select>
              <AskDoneness />
              <Button>Criar produto</Button>
            </StaffForm>
          </Sheet>
        )}
      </>}
    >
      <Notice message={m ? MESSAGES[m] : undefined} good={m === 'ok'} />
      <Board
        categories={categories.map(({ id, name }) => ({ id, name }))}
        items={categories.flatMap((c) => c.products.map((p) => ({ id: p.id, categoryId: c.id, text: `${p.name} ${p.description}`, card: card(p) })))}
        initial={{ q: q ?? '', category: categoria ?? null }}
      />
    </PanelPage>
  )
}
