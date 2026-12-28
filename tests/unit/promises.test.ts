/**
 * O que telas e documentos prometem (T39; RNF-16 e RNF-14 da SPEC pagamentos-duplicados-mercado-pago).
 * O agendador atual não garante confirmação em prazo fixo, e o nível `online` é uma proteção parcial.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (path: string) => readFileSync(path, 'utf8')

const under = (dir: string, types: RegExp) => readdirSync(dir, { recursive: true, encoding: 'utf8' })
  .filter((name) => types.test(name)).map((name) => `${dir}/${name}`)

const SCREENS = under('src', /\.tsx?$/)
const DOCS = ['README.md', ...under('docs/agents', /\.md$/)]

const sentences = (text: string) => text.split(/(?<=[.!?;|])\s+|\n/)

const PAYMENT = /\b(pix|pagamentos?|cart[aã]o|cobranças?|concilia\w*)\b/i
const CONFIRMED = /confirm|concilia|\bcai(r|u)?\b|aprovad|reconhecid|\baparece/i
const SOON = /\b(em|em até|dentro de|no máximo|até)\s+(\d+|um|poucos)\s*(s|segundos?|min|minutos?)(?![\p{L}])|\bna hora\b|\bimediat|\binstant(ân|an|e\b)/iu

const promises = (text: string) => sentences(text).filter((s) => PAYMENT.test(s) && CONFIRMED.test(s) && SOON.test(s))

describe('prazo de confirmação', () => {
  it.each([
    'O Pix é confirmado em 5 minutos.',
    'O pagamento cai na hora.',
    'Em até 15 min a cobrança é conciliada.',
    'Confirmação imediata do pagamento.',
    'O cartão aparece aprovado em poucos segundos.',
  ])('a busca acha a promessa "%s"', (text) => {
    expect(promises(text)).toEqual([text])
  })

  it.each([...SCREENS, ...DOCS])('%s não promete prazo de confirmação', (file) => {
    expect(promises(read(file))).toEqual([])
  })

  it('nada declara a integração pronta para produção', () => {
    for (const file of [...SCREENS, ...DOCS]) {
      const claims = sentences(read(file)).filter((s) => /pronta? para (a )?produção/i.test(s) && !/\bnão\b/i.test(s))
      expect(claims, file).toEqual([])
    }
  })
})

describe('nível `online` documentado', () => {
  it.each(['README.md', 'docs/agents/domain_rules.md'])('%s diz que D2 continua e como voltar atrás', (file) => {
    const text = read(file)
    expect(text).toMatch(/equipe ainda pode receber valor reservado \(D2\)/i)
    expect(text).toMatch(/descer o nível/i)
    expect(text).toContain('`desligada`')
    expect(text).toContain('`completa`')
  })

  it('o README separa o implementado, a limitação e a recomendação', () => {
    const [, section = ''] = read('README.md').split('\n## Proteção contra cobrança duplicada\n')
    const own = section.split('\n## ')[0]
    expect(own).toContain('### Implementado')
    expect(own).toContain('### Limitações do nível `online`')
    expect(own).toContain('### Voltar atrás')
    const [, future] = read('README.md').split('\n## Recomendações futuras (não implementadas)\n')
    expect(future).toContain('`completa`')
  })

  it.each([
    ['docs/agents/data_model.md', ['payment_protection', 'payment_intents', 'charge_events', 'reconcile_runs']],
    ['docs/agents/api_contracts.md', ['setPaymentLevel', 'set_payment_level', 'payment_level_status', 'release-tab', '/mercado-pago/conciliar']],
    ['docs/agents/architecture.md', ['payment_protection']],
  ])('%s cita o que existe', (file, names) => {
    const text = read(file)
    for (const name of names) expect(text).toContain(name)
  })
})
