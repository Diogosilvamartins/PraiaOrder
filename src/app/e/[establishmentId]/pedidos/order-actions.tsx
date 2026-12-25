import { ActionButton } from '@/components/action-button'
import { can, type MemberRole } from '@/auth/permissions'
import type { StaffOrder } from '@/features/orders/list'

const STATIONS = { kitchen: 'da cozinha', bar: 'do bar' } as const

/** O que este perfil pode fazer agora com o pedido. O banco confere de novo. */
export function OrderActions({ establishmentId, role, order, inList }: {
  establishmentId: string; role: MemberRole | null; order: StaffOrder; inList?: boolean
}) {
  const act = { establishmentId }
  const id = order.id
  const open = !['pending', 'delivered', 'cancelled'].includes(order.status)
  const ready = (['bar', 'kitchen'] as const).filter((s) => order.items.some((i) => i.station === s && i.progress === 'ready'))
  const decide = order.status === 'pending' && can(role, 'orders.decide')
  const deliver = open && can(role, 'orders.decide') ? ready : []
  // Cancelar fica só no detalhe: na lista ficaria fácil demais de tocar.
  const cancel = !inList && open && can(role, 'orders.cancel')
  if (!decide && !deliver.length && !cancel) return null
  return (
    <div className="space-y-2">
      {decide && (
        <div className="grid grid-cols-2 gap-2">
          <ActionButton {...act} body={{ kind: 'approve', id }} label={`Aprovar o pedido ${order.number}`}>Aprovar</ActionButton>
          <ActionButton {...act} variant="danger" body={{ kind: 'reject', id }} label={`Recusar o pedido ${order.number}`} confirm={`Recusar o pedido ${order.number}?`}>Recusar</ActionButton>
        </div>
      )}
      {deliver.map((station) => (
        <ActionButton key={station} {...act} body={{ kind: 'deliver', id, station }}>{`Entreguei os itens ${STATIONS[station]}`}</ActionButton>
      ))}
      {cancel && <ActionButton {...act} variant="danger" body={{ kind: 'cancel', id }} confirm={`Cancelar o pedido ${order.number}?`}>Cancelar pedido</ActionButton>}
    </div>
  )
}
