import { z } from 'zod'

// Só os serviços de notificação dos navegadores: o servidor nunca chama um endereço escolhido por quem se inscreve.
const HOSTS = ['fcm.googleapis.com', 'updates.push.services.mozilla.com', 'web.push.apple.com', '.notify.windows.com']

export const isPushService = (value: string) => {
  if (!URL.canParse(value)) return false
  const url = new URL(value)
  return url.protocol === 'https:' && !url.username && !url.port
    && HOSTS.some((host) => host.startsWith('.') ? url.hostname.endsWith(host) : url.hostname === host)
}

export const subscriptionInput = z.object({
  endpoint: z.string().max(600).refine(isPushService),
  keys: z.object({ p256dh: z.string().regex(/^[\w-]{20,200}$/), auth: z.string().regex(/^[\w-]{10,100}$/) }),
})

const TEXTS: Record<string, string> = {
  novo: 'Novo pedido', chamada: 'Chamando o garçom', conta: 'Uma mesa pediu a conta', dinheiro: 'Pagamento em dinheiro na mesa',
  maquininha: 'Levar a maquininha', cancelar: 'Pedido de cancelamento', espera: 'Alguém entrou na fila', pronto: 'Pedido pronto',
  preparar: 'Pedido para preparar', levar: 'Entrega esperando', entrega: 'Sua entrega mudou',
  estorno: 'Estorno no Mercado Pago', contestacao: 'Pagamento contestado', conferir: 'Pagamento online para conferir',
  resolver: 'Cobrança para resolver', legado: 'Cobranças antigas para conferir',
  excedente: 'Valor pago a mais para conferir',
  duplicidade: 'Suspeita de pagamento em dobro', pendencia: 'Conta em aberto para resolver',
  credito: 'Chegou um pagamento depois da decisão', chave: 'O Mercado Pago recusou a chave da barraca',
  atraso: 'Pagamento online sem consulta há muito tempo',
}

/** O texto do aviso não leva nome, mesa nem valor: aparece na tela bloqueada. */
export function alertText(keys: string[]): string {
  const first = TEXTS[keys[0]?.split(':')[0] ?? ''] ?? 'Há uma novidade'
  return keys.length > 1 ? `${first} e mais ${keys.length - 1}` : first
}
