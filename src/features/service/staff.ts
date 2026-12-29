import 'server-only'
import { sql, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import { withUser } from '@/db/with-user'

export type Feed = { rev: string; alerts: string[] }
export type WaiterCall = { id: string; spot_name: string; time: string; waiter: string | null }

const one = async <T>(userId: string, query: SQL) =>
  withUser(userId, async (tx) => (await tx.execute(query))[0].r as T)

/** Também aplica a aprovação por prazo. null para quem não é da equipe. */
export async function staffFeed(userId: string, establishmentId: string): Promise<Feed | null> {
  if (!z.uuid().safeParse(establishmentId).success) return null
  return one<Feed | null>(userId, sql`select f || jsonb_build_object('rev', (f->>'rev') || coalesce(public.sale_request_rev(${establishmentId}), '')) as r
    from public.staff_feed(${establishmentId}) as feed(f)`)
}

/** Para o garçom, só os chamados que tocam para ele. */
export async function openCalls(userId: string, establishmentId: string): Promise<WaiterCall[]> {
  return one<WaiterCall[]>(userId, sql`select public.open_calls(${establishmentId}) as r`)
}

/** Justificativa de quem autoriza. Tamanho e conteúdo são conferidos pelo banco. */
const reason = z.string().max(600).optional()

const input = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('request-sale-cancel'), est: z.uuid(), id: z.uuid(), byKey: z.boolean(), reason }),
  z.object({ kind: z.literal('resolve-sale-cancel'), id: z.uuid(), choice: z.enum(['cancel', 'keep', 'review']), reason }),
  z.object({ kind: z.literal('resolve'), id: z.uuid() }),
  z.object({ kind: z.enum(['reject', 'cancel', 'void']), id: z.uuid(), reason }),
  z.object({ kind: z.literal('decide-cancel'), id: z.uuid(), approve: z.boolean(), reason }),
  z.object({ kind: z.literal('split'), id: z.uuid(), people: z.array(z.uuid()).max(50) }),
  z.object({ kind: z.literal('split-item'), id: z.uuid(), shares: z.array(z.object({ id: z.uuid(), cents: z.number().int().min(0).max(100_000_000).nullable() })).min(1).max(50) }),
  z.object({ kind: z.literal('step'), id: z.uuid(), station: z.enum(['kitchen', 'bar']), from: z.enum(['pending', 'preparing', 'ready', 'delivered']), forward: z.boolean() }),
  z.object({ kind: z.enum(['close', 'reopen']), id: z.uuid() }),
  z.object({ kind: z.literal('hold'), id: z.uuid(), seen: z.enum(['free', 'occupied', 'reserved', 'paid']), next: z.enum(['free', 'occupied', 'reserved']) }),
  z.object({ kind: z.literal('table-waiter'), id: z.uuid(), waiter: z.uuid().nullable() }),
  z.object({ kind: z.literal('queue'), id: z.uuid(), step: z.enum(['call', 'seat', 'cancel']), spotId: z.uuid().optional() }),
  z.object({ kind: z.literal('service'), id: z.uuid(), waived: z.boolean() }),
  z.object({
    kind: z.literal('deliver'), id: z.uuid(), step: z.enum(['take', 'back', 'done']), courier: z.uuid().optional(), method: z.enum(['cash', 'card', 'pix']).optional(),
  }),
  z.object({ kind: z.literal('pay'), id: z.uuid(), method: z.enum(['cash', 'card', 'pix']), cents: z.number().int().min(1).max(100_000_000), key: z.uuid(),
    payer: z.uuid().optional(), received: z.number().int().min(1).max(100_000_000).optional() }),
])

export type ActResult = 'ok' | 'closed' | 'locked' | 'busy' | 'delivery' | 'unpaid' | 'pending_online' | 'tab_open' | 'called' | 'stale' | 'forbidden' | 'bad'

/** Uma mudança de estado. Quem confere perfil e estado atual é a função no banco. */
export async function act(userId: string, body: unknown): Promise<ActResult> {
  const parsed = input.safeParse(body)
  if (!parsed.success) return 'bad'
  return one<ActResult>(userId, call(parsed.data))
}

function call(a: z.infer<typeof input>): SQL {
  switch (a.kind) {
    case 'request-sale-cancel': return sql`select public.request_sale_cancel(${a.est}, ${a.id}, ${a.byKey}, ${a.reason ?? null}) as r`
    case 'resolve-sale-cancel': return sql`select public.resolve_sale_cancel(${a.id}, ${a.choice}, ${a.reason ?? null}) as r`
    case 'step': return sql`select public.step_order(${a.id}, ${a.station}, ${a.from}, ${a.forward}) as r`
    case 'reject': return sql`select public.reject_order(${a.id}, ${a.reason ?? null}) as r`
    case 'cancel': return sql`select public.cancel_order(${a.id}, ${a.reason ?? null}) as r`
    case 'decide-cancel': return sql`select public.decide_cancel(${a.id}, ${a.approve}, ${a.reason ?? null}) as r`
    case 'split': return sql`select public.split_tab(${a.id}, ${`{${a.people.join(',')}}`}::uuid[]) as r`
    case 'split-item': return sql`select public.split_item(${a.id}, ${JSON.stringify(a.shares)}::jsonb) as r`
    case 'resolve': return sql`select public.resolve_call(${a.id}) as r`
    case 'hold': return sql`select public.hold_spot(${a.id}, ${a.seen}, ${a.next}) as r`
    case 'table-waiter': return sql`select public.set_spot_waiter(${a.id}, ${a.waiter}) as r`
    case 'queue': return sql`select public.waitlist_step(${a.id}, ${a.step}, ${a.spotId ?? null}) as r`
    case 'deliver': return sql`select public.delivery_step(${a.id}, ${a.step}, ${a.courier ?? null}, ${a.method ?? null}) as r`
    case 'pay': return sql`select public.add_payment(${a.id}, ${a.method}, ${a.cents}, ${a.key}, ${a.payer ?? null}, ${a.received ?? null}) as r`
    case 'close': return sql`select public.close_tab(${a.id}) as r`
    case 'void': return sql`select public.void_payment(${a.id}, ${a.reason ?? null}) as r`
    case 'reopen': return sql`select public.reopen_tab(${a.id}) as r`
    case 'service': return sql`select public.set_tab_service(${a.id}, ${a.waived}) as r`
  }
}

/**
 * O que está em confirmação numa comanda. `pix`: os Pix que dá para cancelar, sem o código; nulo para quem não é
 * dono nem gerente.
 */
export type OnlineNotice = { reserved: number; available: number; pixOpen: boolean; pix: { id: string; cents: number }[] | null }

/** `cents` é o consumo da pessoa, `due` o que falta ela pagar com a taxa. `cashFor` 0 é dinheiro sem troco. */
export type TabPerson = { id: string; name: string; cents: number; service: number; paid: number; due: number; cashFor: number | null; /** Quer pagar na maquininha. */ card: boolean; /** Quanto disse que vai pagar. */ wants: number | null }
export type Tab = OnlineNotice & {
  id: string; spot: string; status: 'open' | 'closed'; waived: boolean; billRequested: boolean; opened: string
  subtotal: number; service: number; total: number; paid: number
  /** Com pagamento feito, a divisão não muda mais. */
  locked: boolean; people: TabPerson[]
  /** Valor em aberto de uma pendência financeira (a comanda está encerrada, mas não paga); 0 se já quitada; null sem pendência. */
  debt: number | null
  /** Só para dono e gerente: o banco aceita liberar a mesa com pendência. */
  releasable: boolean
  /** Parte do que falta que voltou a ser devida por estorno, só na comanda aberta. */
  refundDue: number
  /** A taxa de entrega vem sem `id` e sem `shares`. */
  items: { id?: string; name: string; quantity: number; cents: number; shares?: { id: string; cents: number; fixed: boolean }[] }[]
  payments: { id: string; method: 'cash' | 'card' | 'pix'; cents: number; by: string | null; online: boolean; payer: string | null; received: number | null }[]
}

export async function listTabs(userId: string, establishmentId: string): Promise<Tab[]> {
  return one<Tab[]>(userId, sql`select public.list_tabs(${establishmentId}) as r`)
}
