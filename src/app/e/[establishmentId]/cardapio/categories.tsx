import type { ReactNode } from 'react'
import { CategoryName } from '@/components/category-name'
import { Icon } from '@/components/icons'
import { Button, Field, Select } from '@/components/ui'
import { EMOJI } from '@/features/menu/emoji'
import type { Category } from '@/features/menu/manage'
import { StaffForm } from '../staff-form'
import { change } from './actions'
import { Switch } from './switch'

const ICON = 'flex size-12 items-center justify-center rounded-control hover:bg-brand-soft active:scale-95 disabled:opacity-30'

function Fields({ category }: { category?: Category }) {
  return (
    <>
      <Field label={category ? 'Nome' : 'Nova categoria'} name="name" maxLength={60} required defaultValue={category?.name} />
      <fieldset>
        <legend className="font-semibold">Emoji</legend>
        <div className="mt-1.5 flex max-h-40 flex-wrap gap-1 overflow-y-auto rounded-control border border-line p-2">
          {EMOJI.map((emoji) => (
            <label key={emoji} className="flex size-12 cursor-pointer items-center justify-center rounded-control text-2xl has-checked:bg-brand has-focus-visible:outline-3 has-focus-visible:outline-brand-deep">
              <input type="radio" name="emoji" value={emoji} defaultChecked={emoji === (category?.emoji ?? '')} aria-label={emoji || 'Sem emoji'} className="sr-only" />
              {emoji || <Icon name="close" className="size-5 text-muted" />}
            </label>
          ))}
        </div>
      </fieldset>
      <Select label="Quem costuma preparar" name="station" defaultValue={category?.station ?? 'kitchen'}>
        <option value="kitchen">Cozinha</option>
        <option value="bar">Bar</option>
      </Select>
    </>
  )
}

/** Ordem, emoji e liga/desliga. Desligada, a categoria some da venda, mas os itens continuam aqui. */
export function Categories({ establishmentId, categories }: { establishmentId: string; categories: Category[] }) {
  const form = { action: change, establishmentId }
  const move = (category: Category, direction: 'up' | 'down', disabled: boolean): ReactNode => (
    <StaffForm {...form} intent={`category-${direction}`} id={category.id} className="">
      <button disabled={disabled} aria-label={`${direction === 'up' ? 'Subir' : 'Descer'} ${category.name}`} className={ICON}>
        <Icon name="back" className={direction === 'up' ? 'rotate-90' : '-rotate-90'} />
      </button>
    </StaffForm>
  )
  return (
    <>
      <ul className="space-y-3">
        {categories.map((category, i) => (
          <li key={category.id} data-testid={`category-${category.name}`} className="card space-y-2 p-4!">
            <p className={`text-xl font-bold break-words ${category.active ? '' : 'text-muted'}`}>
              <CategoryName category={category} /> <span className="text-base font-normal text-muted">({category.products.length})</span>
            </p>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <StaffForm {...form} intent="toggle-category" id={category.id} className="">
                <Switch label={`Mostrar ${category.name} no cardápio`} on={category.active} words={['À venda', 'Desligada']} />
              </StaffForm>
              <div className="-mr-2 flex">
                {move(category, 'up', i === 0)}
                {move(category, 'down', i === categories.length - 1)}
                <StaffForm {...form} intent="delete-category" id={category.id} className="" confirm={`Excluir ${category.name} e os itens dela? Isso não pode ser desfeito.`}>
                  <button aria-label={`Excluir ${category.name}`} className={`${ICON} text-price`}><Icon name="trash" /></button>
                </StaffForm>
              </div>
            </div>
            <details>
              <summary className="flex min-h-12 cursor-pointer items-center gap-2 font-bold text-brand"><Icon name="pencil" className="size-5" />Editar {category.name}</summary>
              <StaffForm {...form} intent="update-category" id={category.id}>
                <Fields category={category} />
                <Button>Salvar {category.name}</Button>
              </StaffForm>
            </details>
          </li>
        ))}
      </ul>
      <StaffForm {...form} intent="add-category" className="card space-y-3">
        <Fields />
        <Button>Criar categoria</Button>
      </StaffForm>
    </>
  )
}
