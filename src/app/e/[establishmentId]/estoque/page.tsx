import { Icon } from '@/components/icons'
import { PanelPage } from '@/components/panel'
import { Sheet } from '@/components/sheet'
import { Badge, Button, Field, Notice } from '@/components/ui'
import { fullDay, today } from '@/features/day'
import { formatQuantity, formatUnitCost, UNITS } from '@/features/menu/pricing'
import { MESSAGES } from '@/features/messages'
import { AMOUNT_INPUT, isExpired, isLow, type Move, type StockItem } from '@/features/stock/level'
import { stock } from '@/features/stock/manage'
import { pageContext } from '../page-context'
import { StaffForm } from '../staff-form'
import { change } from './actions'
import { StockBoard } from './board'
import { ItemFields, PurchaseFields } from './fields'

const ICON = 'flex size-12 items-center justify-center rounded-control hover:bg-brand-soft active:scale-95'
const MOVES: Record<Move['kind'], string> = { purchase: 'Entrada', loss: 'Perda', count: 'Contagem', sale: 'Pedido', return: 'Volta do pedido' }

export default async function Stock({ params, searchParams }: { params: Promise<{ establishmentId: string }>; searchParams: Promise<{ m?: string }> }) {
  const { user, place } = await pageContext(params, 'stock.manage')
  const [{ items, key }, { m }] = [await stock(user.id, place.id), await searchParams]
  const form = { action: change, establishmentId: place.id }
  const now = today()

  const card = (item: StockItem) => {
    const unit = UNITS[item.unit], low = isLow(item), expired = isExpired(item, now)
    return (
      <article data-testid={`stock-${item.name}`} className="card flex h-full flex-col gap-3">
        <div className="flex items-start justify-between gap-3">
          <p className="min-w-0 font-display text-xl font-bold break-words">{item.name}</p>
          <span className="flex flex-wrap justify-end gap-1">
            {low && <Badge tone={item.stock! <= 0 ? 'bad' : 'warn'}>{item.stock! <= 0 ? 'Acabou' : 'Baixo'}</Badge>}
            {expired && <Badge tone="bad">Vencido</Badge>}
            {item.stock !== null && !low && !expired && <Badge tone="good">OK</Badge>}
          </span>
        </div>
        {item.stock === null
          ? <p className="text-muted">Sem controle. Lance uma entrada ou conte o que tem para começar a baixa automática.</p>
          : <p><strong className="text-3xl">{formatQuantity(item.stock)}</strong> <span className="text-xl">{unit}</span>{item.min > 0 && <span className="text-muted">, avisa com {formatQuantity(item.min)}</span>}</p>}
        {item.stock !== null && item.stock < 0 && <p className="font-semibold text-price">Saiu mais do que estava lançado. Conte o que tem agora.</p>}
        <p className="text-muted">{formatUnitCost(item.cost_cents)}/{unit}{item.expires && `, vence em ${fullDay(item.expires)}`}{!item.used && '. Não está em nenhum prato.'}</p>
        <div className="mt-auto flex items-center gap-2 border-t border-line pt-3">
          <Sheet trigger="Entrada" icon="box" title={`Entrada de ${item.name}`} label={`Entrada de ${item.name}`}>
            <StaffForm {...form} intent="purchase" id={item.id} className="card space-y-3">
              <input type="hidden" name="key" value={key} />
              <PurchaseFields item={item} />
              <Button>Registrar entrada</Button>
            </StaffForm>
          </Sheet>
          <Sheet trigger="Contar" title={`Contar ${item.name}`} label={`Contar ${item.name}`}>
            <StaffForm {...form} intent="count" id={item.id} className="card space-y-3">
              <input type="hidden" name="key" value={key} />
              <Field label={`Quanto tem agora (${unit})`} name="amount" placeholder="0" {...AMOUNT_INPUT} required />
              <Button>Salvar contagem</Button>
            </StaffForm>
            {item.stock !== null && (
              <StaffForm {...form} intent="loss" id={item.id} className="card space-y-3">
                <input type="hidden" name="key" value={key} />
                <Field label={`Ou: quanto estragou ou perdeu (${unit})`} name="amount" placeholder="0,500" {...AMOUNT_INPUT} required />
                <Button variant="secondary">Dar baixa na perda</Button>
              </StaffForm>
            )}
            <section aria-label="Últimos lançamentos" className="card space-y-2">
              <h3 className="text-lg font-bold">Últimos lançamentos</h3>
              {item.moves.length === 0 && <p className="text-muted">Nada lançado ainda.</p>}
              <ul className="divide-y divide-line">
                {item.moves.map((x, i) => (
                  <li key={i} className="flex items-center justify-between gap-3 py-2">
                    <span>{MOVES[x.kind]}{x.order !== null && ` ${x.order}`}<span className="block text-base text-muted">{[x.time, x.by].filter(Boolean).join(', ')}</span></span>
                    <strong className={x.quantity > 0 ? 'text-good' : 'text-price'}>{x.quantity > 0 ? '+' : '−'}{formatQuantity(Math.abs(x.quantity))} {unit}</strong>
                  </li>
                ))}
              </ul>
            </section>
          </Sheet>
          <span className="-mr-2 ml-auto flex">
            <Sheet trigger={<Icon name="pencil" />} look={ICON} label={`Editar ${item.name}`} title={item.name}>
              <StaffForm {...form} intent="update" id={item.id} className="card space-y-3"><ItemFields item={item} /><Button>Salvar</Button></StaffForm>
            </Sheet>
            <StaffForm {...form} intent="delete" id={item.id} className="" confirm={`Excluir ${item.name}? O histórico dele também some.`}>
              <button aria-label={`Excluir ${item.name}`} title={`Excluir ${item.name}`} className={`${ICON} text-price`}><Icon name="trash" /></button>
            </StaffForm>
          </span>
        </div>
      </article>
    )
  }

  return (
    <PanelPage
      title="Estoque" subtitle="Insumos, custos e validade. A baixa é automática quando o pedido entra em preparo."
      actions={
        <Sheet trigger="Novo insumo" title="Novo insumo" variant="primary">
          <StaffForm {...form} intent="add" className="card space-y-3">
            <input type="hidden" name="key" value={key} />
            <ItemFields />
            <Button>Cadastrar insumo</Button>
          </StaffForm>
        </Sheet>
      }
    >
      <Notice message={m ? MESSAGES[m] : undefined} good={m === 'ok'} />
      <StockBoard items={items.map((i) => ({ id: i.id, name: i.name, low: isLow(i), expired: isExpired(i, now), card: card(i) }))} />
    </PanelPage>
  )
}
