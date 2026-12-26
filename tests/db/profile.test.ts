import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'
import { readImage } from '@/features/image'
import { pixKey, profile, saveImage, updateProfile } from '@/features/profile/profile'
import { openingHours, updateDelivery, updateSettings, updateAreas, updatePalette } from '@/features/settings/update'
import { getDb } from '@/db/client'
import { asUser, errorCode, member, newEstablishment, root } from './helpers'

const JPEG = Buffer.concat([Buffer.from('ffd8ffe0', 'hex'), Buffer.alloc(200, 7)])
let est: string, owner: string, manager: string, waiter: string, stranger: string
beforeAll(async () => {
  est = await newEstablishment('Barraca do Sol')
  ;[owner, manager, waiter] = [await member(est, 'owner'), await member(est, 'manager'), await member(est, 'waiter')]
  stranger = await member(await newEstablishment(), 'owner')
})

describe('perfil do estabelecimento', () => {
  it('cada aba salva só a parte dela, já sem pontuação', async () => {
    const at = { establishmentId: est }
    expect(await updateProfile(owner, { ...at, section: 'identidade', name: ' Sol e Mar ', description: 'Peixe na brasa' })).toBe('ok')
    expect(await updateProfile(owner, {
      ...at, section: 'endereco', legalName: 'Sol Ltda', document: '11.222.333/0001-81', whatsapp: '(73) 3231-0000', zip: '45600-000', address: 'Rua 1', landmark: '',
    })).toBe('ok')
    expect(await updateProfile(owner, { ...at, section: 'pagamentos', pixKey: 'sol@pix.test' })).toBe('ok')
    expect(await profile(owner, est)).toMatchObject({
      description: 'Peixe na brasa', legal_name: 'Sol Ltda', document: '11222333000181', whatsapp: '557332310000', zip: '45600000', pix_key: 'sol@pix.test',
    })
    expect((await root`select name from public.establishments where id = ${est}`)[0].name).toBe('Sol e Mar')
  })
  it('número errado é recusado e nada muda; vazio apaga', async () => {
    const base = { establishmentId: est, section: 'endereco', legalName: '', document: '', whatsapp: '', zip: '', address: '', landmark: '' }
    for (const wrong of [{ document: '11.222.333/0001-80' }, { whatsapp: '9999' }, { zip: '123' }]) expect(await updateProfile(owner, { ...base, ...wrong })).toBe('bad')
    expect((await profile(owner, est)).document).toBe('11222333000181')
    expect(await updateProfile(owner, base)).toBe('ok')
    expect((await profile(owner, est)).document).toBeNull()
  })
  it('só o dono muda e lê; a equipe do caixa vê só a chave Pix', async () => {
    for (const user of [manager, waiter, stranger]) {
      expect(await updateProfile(user, { establishmentId: est, section: 'pagamentos', pixKey: 'golpe@pix.test' })).toBe('forbidden')
      expect(await errorCode(asUser(user, sql`insert into public.establishment_profiles (establishment_id, pix_key) values (${est}, 'golpe')
        on conflict (establishment_id) do update set pix_key = excluded.pix_key`))).toBe('42501')
      expect(await asUser(user, sql`select * from public.establishment_profiles where establishment_id = ${est}`)).toEqual([])
    }
    expect(await pixKey(waiter, est)).toBe('sol@pix.test')
    expect(await pixKey(stranger, est)).toBeNull()
    expect(await pixKey(await member(est, 'kitchen'), est)).toBeNull()
  })
  it('a troca da chave Pix fica na auditoria, sem a chave', async () => {
    const rows = await root`select details from public.audit_log where establishment_id = ${est} and action = 'profile.update'`
    expect(rows.some((r) => r.details.pix_key_changed)).toBe(true)
    expect(JSON.stringify(rows)).not.toContain('sol@pix')
  })
  it('a parte pública não leva documento nem chave Pix', async () => {
    const [{ r }] = await root`select private.about(${est}) as r`
    expect(Object.keys(r).sort()).toEqual(['address', 'banner', 'description', 'events', 'landmark', 'logo', 'name', 'prepMinutes', 'whatsapp'])
  })
})

describe('o que o gerente muda', () => {
  const operation = { establishmentId: '', enabled: true, minutes: 7, servicePercent: 12, acceptingOrders: true, callsToWaiter: false, prepMinutes: 15,
    hoursEnabled: true, hours: [{ weekday: 1, opens: '08:00', closes: '18:00' }] }
  const delivery = { establishmentId: '', enabled: true, fee: '5,00', point: '-14.277,-38.996', radius: 3 }
  it('Operação, horários e Delivery sim; o garçom e quem é de fora não', async () => {
    expect(await updateSettings(manager, { ...operation, establishmentId: est })).toBe('ok')
    expect(await openingHours(manager, est)).toEqual(operation.hours)
    expect(await updateDelivery(manager, { ...delivery, establishmentId: est })).toBe('ok')
    for (const user of [waiter, stranger]) {
      expect(await updateSettings(user, { ...operation, establishmentId: est, minutes: 9 })).toBe('forbidden')
      expect(await updateDelivery(user, { ...delivery, establishmentId: est, fee: '1,00' })).toBe('forbidden')
    }
  })
  it('o nome o banco não deixa, nem direto', async () => {
    expect(await errorCode(asUser(manager, sql`update public.establishments set name = 'Outro' where id = ${est}`))).toBe('42501')
    expect(await errorCode(asUser(manager, sql`update public.establishments set name = 'Outro', accepting_orders = false where id = ${est}`))).toBe('42501')
    expect(await errorCode(asUser(owner, sql`update public.establishments set name = 'Sol e Mar' where id = ${est}`))).toBe('ok')
  })
})

describe('cor da equipe e áreas do menu', () => {
  const stored = async () => (await root`select palette, hidden_areas from public.establishments where id = ${est}`)[0]
  it('o dono esconde áreas por função; o que o perfil não tem nem é guardado', async () => {
    const shown = new Set(['manager:pdv', 'manager:pedidos', 'manager:entregas', 'manager:mesas', 'manager:comandas', 'manager:cardapio', 'manager:estoque', 'manager:usuarios',
      'cashier:pdv', 'cashier:pedidos', 'cashier:entregas', 'cashier:comandas', 'waiter:pedidos', 'waiter:entregas', 'waiter:mesas', 'waiter:comandas', 'kitchen:pedidos', 'bar:pedidos', 'courier:entregas', 'kitchen:pdv'])
    expect(await updateAreas(owner, est, shown)).toBe('ok')
    expect((await stored()).hidden_areas).toEqual({ cashier: ['mesas'] })
  })
  it('só o dono muda as áreas; a cor o gerente também', async () => {
    for (const user of [manager, waiter, stranger]) expect(await updateAreas(user, est, new Set())).toBe('forbidden')
    expect((await stored()).hidden_areas).toEqual({ cashier: ['mesas'] })
    expect(await updatePalette(manager, { establishmentId: est, palette: 'verde' })).toBe('ok')
    expect(await updatePalette(waiter, { establishmentId: est, palette: 'ambar' })).toBe('forbidden')
    expect(await updatePalette(owner, { establishmentId: est, palette: 'azul' })).toBe('bad')
    expect((await stored()).palette).toBe('verde')
  })
})

describe('logo e capa', () => {
  it('guarda, troca com endereço novo e remove', async () => {
    expect(await saveImage(owner, est, 'logo', JPEG)).toBe('ok')
    const first = (await profile(owner, est)).logo!
    expect((await readImage(first))!.equals(JPEG)).toBe(true)
    expect(await saveImage(owner, est, 'logo', Buffer.concat([JPEG, JPEG]))).toBe('ok')
    expect(await readImage(first)).toBeNull()
    expect(await saveImage(owner, est, 'logo', null)).toBe('ok')
    expect((await profile(owner, est)).logo).toBeNull()
    expect(await readImage(randomUUID())).toBeNull()
  })
  it('recusa o que não é JPEG, o que é grande demais e quem não é dono', async () => {
    expect(await saveImage(owner, est, 'logo', Buffer.from('<svg onload="alert(1)">'))).toBe('bad')
    expect(await saveImage(owner, est, 'banner', Buffer.concat([JPEG, Buffer.alloc(600_000)]))).toBe('bad')
    expect(await saveImage(owner, est, 'outra', JPEG)).toBe('bad')
    for (const user of [manager, stranger]) expect(await saveImage(user, est, 'logo', JPEG)).toBe('forbidden')
    expect(await errorCode(asUser(owner, sql`insert into public.establishment_images (establishment_id, kind, data) values (${est}, 'logo', '\\x3c737667')`))).toBe('23514')
  })
  it('a conexão do servidor só lê imagem pela função', async () => {
    expect(await errorCode(getDb().execute(sql`select * from public.establishment_images`))).toBe('42501')
  })
})
