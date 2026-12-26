import type { Point } from './geo'

const KEY = 'praia-endereco'
export type SavedAddress = {
  mode: 'here' | 'typed'; point: Point | null
  zip: string; street: string; number: string; district: string; city: string; reference: string
}
export const NO_ADDRESS: SavedAddress = { mode: 'here', point: null, zip: '', street: '', number: '', district: '', city: '', reference: '' }

/** Fica só neste aparelho, para o próximo pedido. O ponto do mapa não: a pessoa pode estar em outro lugar. */
export function loadAddress(): SavedAddress {
  try { return { ...NO_ADDRESS, ...(JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<SavedAddress>), point: null } } catch { return NO_ADDRESS }
}
export function saveAddress(address: SavedAddress) {
  try { localStorage.setItem(KEY, JSON.stringify({ ...address, point: null })) } catch { /* sem armazenamento, digita de novo na próxima */ }
}

/** "Rua do Porto, 12, Centro, Itacaré, BA. CEP 45530-000" */
export function addressLine({ mode, street, number, district, city, zip }: SavedAddress): string {
  if (mode === 'here') return ''
  const line = [street, number, district, city].map((part) => part.trim()).filter(Boolean).join(', ')
  return line && zip ? `${line}. CEP ${zip}` : line
}
