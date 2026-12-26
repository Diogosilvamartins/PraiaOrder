'use client'
import { useState } from 'react'
import { Toggle } from '@/components/toggle'
import { Field } from '@/components/ui'

/** O prazo só aparece ligado; desligado, o último prazo continua salvo. */
export function AutoApprove({ enabled, minutes }: { enabled: boolean; minutes: number }) {
  const [on, setOn] = useState(enabled)
  return (
    <>
      <Toggle label="Aprovar automaticamente" name="enabled" on={on} onChange={setOn} />
      {on
        ? <Field label="Prazo em minutos" name="minutes" type="number" inputMode="numeric" min={1} max={60} defaultValue={minutes} required />
        : <input type="hidden" name="minutes" value={minutes} />}
    </>
  )
}

/** Desligada é 0%. Ligada, o dono digita a própria porcentagem, sem valor sugerido. */
export function ServiceFee({ percent }: { percent: number }) {
  const [on, setOn] = useState(percent > 0)
  return (
    <>
      <Toggle label="Taxa de serviço" on={on} onChange={setOn} />
      {on
        ? <Field label="Porcentagem da taxa (de 1 a 100)" name="servicePercent" type="number" inputMode="numeric" min={1} max={100} defaultValue={percent || undefined} required />
        : <input type="hidden" name="servicePercent" value={0} />}
    </>
  )
}

/** Sobre o que o garçom atendeu, em comandas pagas. Desligada é 0%. */
export function Commission({ percent }: { percent: number }) {
  const [on, setOn] = useState(percent > 0)
  return (
    <>
      <Toggle label="Comissão do garçom" on={on} onChange={setOn} />
      {on
        ? (
          <>
            <Field label="Porcentagem da comissão" name="commissionPercent" type="number" inputMode="decimal" min={0.1} max={100} step={0.1} defaultValue={percent || undefined} required />
            <p className="text-base text-muted">Calculada sobre o que cada garçom atendeu, em comandas já pagas. É separada da taxa de serviço. O sistema só calcula, quem paga o garçom é você.</p>
          </>
        )
        : <input type="hidden" name="commissionPercent" value={0} />}
    </>
  )
}

/** Fecha os pedidos na hora, sem mexer nos horários. */
export function AcceptingOrders({ on: saved }: { on: boolean }) {
  const [on, setOn] = useState(saved)
  return (
    <>
      <Toggle label="Recebendo pedidos" name="acceptingOrders" on={on} onChange={setOn} />
      {!on && <p className="font-semibold text-warn">O cliente vê o cardápio, mas não consegue pedir até você ligar de novo.</p>}
    </>
  )
}

/** Ligado, o chamado toca só para quem cuida da mesa. Sem resposta, toca para todos. */
export function CallsToWaiter({ on: saved }: { on: boolean }) {
  const [on, setOn] = useState(saved)
  return (
    <>
      <Toggle label="Chamado só para o garçom da mesa" name="callsToWaiter" on={on} onChange={setOn} />
      {on && <p className="text-base text-muted">O primeiro garçom que atende a mesa fica com ela até liberar. Em Mesas dá para trocar. Se ninguém atender em 2 minutos, o chamado toca para todos.</p>}
    </>
  )
}

/** Desligado é 0: o cliente não vê tempo nenhum. */
export function PrepTime({ minutes }: { minutes: number }) {
  const [on, setOn] = useState(minutes > 0)
  return (
    <>
      <Toggle label="Mostrar tempo de preparo" on={on} onChange={setOn} />
      {on
        ? <Field label="Tempo médio em minutos" name="prepMinutes" type="number" inputMode="numeric" min={1} max={600} defaultValue={minutes || undefined} required />
        : <input type="hidden" name="prepMinutes" value={0} />}
    </>
  )
}

/** Desligado, o cliente só pede a conta, e o garçom cuida do pagamento. */
export function CustomerPays({ on: initial }: { on: boolean }) {
  const [on, setOn] = useState(initial)
  return (
    <div className="space-y-3">
      <Toggle label="Cliente paga pelo celular" name="customerPays" on={on} onChange={setOn} />
      <p className="text-base text-muted">{on ? 'Na mesa, o cliente escolhe Pix, cartão ou dinheiro. Cartão na maquininha e dinheiro chamam o garçom.' : 'Na mesa, o cliente só pede a conta, e o garçom cuida do pagamento.'} No delivery nada muda.</p>
    </div>
  )
}
