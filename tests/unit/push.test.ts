import { describe, expect, it } from 'vitest'
import { alertText, isPushService } from '@/features/push/input'

describe('aviso no celular', () => {
  it('só aceita endereço dos serviços de notificação', () => {
    expect(isPushService('https://fcm.googleapis.com/fcm/send/abc')).toBe(true)
    expect(isPushService('https://web.push.apple.com/abc')).toBe(true)
    expect(isPushService('https://db5p.notify.windows.com/w/?token=1')).toBe(true)
    for (const bad of ['http://fcm.googleapis.com/x', 'https://evil.com/x', 'https://fcm.googleapis.com.evil.com/x',
      'https://127.0.0.1/x', 'https://fcm.googleapis.com:8443/x', 'https://a@fcm.googleapis.com/x', 'x']) {
      expect(isPushService(bad), bad).toBe(false)
    }
  })
  it('o texto não leva dados de ninguém', () => {
    expect(alertText(['novo:123'])).toBe('Novo pedido')
    expect(alertText(['dinheiro:abc:5000', 'conta:x'])).toBe('Pagamento em dinheiro na mesa e mais 1')
    expect(alertText(['xyz:1'])).toBe('Há uma novidade')
    expect(alertText(['resolver:123'])).toBe('Cobrança para resolver')
    expect(alertText(['legado:123'])).toBe('Cobranças antigas para conferir')
  })
})
