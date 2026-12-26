import { Icon } from '@/components/icons'
import { PanelPage } from '@/components/panel'
import { Sheet } from '@/components/sheet'
import { Badge, Button, Field, Notice, Select } from '@/components/ui'
import { ingredients, menu, type Product } from '@/features/menu/manage'
import { DEFAULT_CMV, formatPercent, formatUnitCost, inputUnitCost, marginOf, totalCost, UNITS, type Ingredient } from '@/features/menu/pricing'
import { MESSAGES } from '@/features/messages'
import { formatPrice, PRICE_INPUT } from '@/features/money'
import { pageContext } from '../page-context'
import { StaffForm } from '../staff-form'
import { change } from './actions'
import { Board } from './board'
import { ProductForm } from './product-form'
import { Switch } from './switch'

const ICON = 'flex size-12 items-center justify-center rounded-control hover:bg-brand-soft active:scale-95'

function IngredientFields({ item }: { item?: Ingredient }) {
  return (
    <>
      <Field label="Insumo" name="name" maxLength={80} defaultValue={item?.name} required />
      <div className="grid grid-cols-2 gap-3">
        <Select label="Unidade" name="unit" defaultValue={item?.unit ?? 'kg'}>
          {Object.entries(UNITS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </Select>
        <Field label="Custo da unidade" name="cost" placeholder="32,00" inputMode="decimal" pattern="\s*\d{1,5}([.,]\d{1,4})?\s*" title="Digite como 32,00." defaultValue={item && inputUnitCost(item.cost_cents)} required />
      </div>
    </>
  )
}

export default async function Menu({ params, searchParams }: {
  params: Promise<{ establishmentId: string }>; searchParams: Promise<{ m?: string; q?: string; categoria?: string }>
}) {
  const { user, place } = await pageContext(params, 'menu.manage')
  const [categories, supplies] = await Promise.all([menu(user.id, place.id), ingredients(user.id, place.id)])
  const { m, q, categoria } = await searchParams
  const form = { action: change, establishmentId: place.id }

  const editor = { establishmentId: place.id, categories: categories.map(({ id, name }) => ({ id, name })), ingredients: supplies }

  const card = (product: Product) => {
    const margin = marginOf(product.price_cents, totalCost(product.costs, supplies), product.cmv ?? DEFAULT_CMV)
    return (
    <article data-testid={`product-${product.name}`} className="card card-link flex h-full flex-col gap-3">
      <div className="flex gap-4">
        <span className="flex size-24 shrink-0 items-center justify-center overflow-hidden rounded-control border border-line bg-canvas">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {product.image ? <img src={`/imagem/${product.image}`} alt={`Foto de ${product.name}`} loading="lazy" className="size-full object-cover" /> : <Icon name="image" className="size-8 text-field" />}
        </span>
        <div className="min-w-0 space-y-1">
          <p className="font-display text-xl font-bold break-words">{product.name}</p>
          <p className="text-xl font-bold text-price">{formatPrice(product.price_cents)}</p>
        </div>
      </div>
      {product.description && <p className="text-muted">{product.description}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <Badge>{product.station === 'bar' ? 'Bar' : 'Cozinha'}</Badge>
        {product.asks_doneness && <Badge>Pergunta o ponto</Badge>}
        {margin && <Badge tone={margin.level}>CMV {formatPercent(margin.cmv)}</Badge>}
        <Sheet trigger={product.options.length ? `Adicionais (${product.options.length})` : '+ Adicionais'} look="min-h-10 rounded-full border border-field px-4 text-base font-bold hover:bg-brand-soft" label={`Adicionais de ${product.name}`} title={`Adicionais de ${product.name}`} keepOpen>
          <div className="card space-y-3">
            {product.options.map((option) => (
              <StaffForm key={option.id} {...form} intent="delete-option" id={option.id}>
                <Button variant="secondary">Tirar {option.name} (+ {formatPrice(option.price_cents)})</Button>
              </StaffForm>
            ))}
            <StaffForm {...form} intent="add-option" id={product.id}>
              <Field label="Adicional" name="name" maxLength={60} required />
              <Field label="Preço do adicional" name="price" defaultValue="0,00" {...PRICE_INPUT} required />
              <Button>Criar adicional</Button>
            </StaffForm>
          </div>
        </Sheet>
      </div>
      <div className="mt-auto flex items-center justify-between gap-3 border-t border-line pt-3">
        <StaffForm {...form} intent="toggle-product" id={product.id}>
          <Switch name={product.name} on={product.available} />
        </StaffForm>
        <div className="-mr-2 flex shrink-0 items-center">
          <Sheet trigger={<Icon name="pencil" />} look={ICON} label={`Editar ${product.name}`} title={product.name}>
            <ProductForm {...editor} product={product} />
          </Sheet>
          <StaffForm {...form} intent="delete-product" id={product.id} className="" confirm={`Excluir ${product.name}? Isso não pode ser desfeito.`}>
            <button aria-label={`Excluir ${product.name}`} title={`Excluir ${product.name}`} className={`${ICON} text-price`}><Icon name="trash" /></button>
          </StaffForm>
        </div>
      </div>
    </article>
    )
  }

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
        <Sheet trigger="Insumos" title="Insumos" keepOpen>
          <p className="text-muted">Só dono e gerente veem. Ao mudar um preço, o custo dos produtos que usam o insumo é recalculado.</p>
          <StaffForm {...form} intent="add-ingredient" className="card space-y-3">
            <IngredientFields />
            <Button>Cadastrar insumo</Button>
          </StaffForm>
          {supplies.map((item) => (
            <details key={item.id} className="card">
              <summary className="flex min-h-12 items-center justify-between gap-3 font-bold"><span>{item.name}</span><span>{formatUnitCost(item.cost_cents)}/{UNITS[item.unit]}</span></summary>
              <StaffForm {...form} intent="update-ingredient" id={item.id} className="space-y-3 pt-3">
                <IngredientFields item={item} />
                <Button>Salvar {item.name}</Button>
              </StaffForm>
              <StaffForm {...form} intent="delete-ingredient" id={item.id} className="pt-3" confirm={`Excluir o insumo ${item.name}?`}>
                <Button variant="danger">Excluir {item.name}</Button>
              </StaffForm>
            </details>
          ))}
        </Sheet>
        {categories.length > 0 && (
          <Sheet trigger="Novo item" title="Novo item" variant="primary">
            <ProductForm {...editor} categoryId={categoria} />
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
