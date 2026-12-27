import type { Metadata } from 'next'

export const metadata: Metadata = { title: 'Aviso de privacidade' }

const SECTIONS = [
  ['O que é guardado', 'Nome e WhatsApp de quem faz um pedido ou entra na fila. No delivery, também o endereço, o ponto de referência e a localização, quando você envia.'],
  ['Para quê', 'Para chamar você, falar sobre o pedido e fazer a entrega. Os dados não são vendidos nem usados em propaganda.'],
  ['Quem vê', 'A equipe do estabelecimento onde você pediu. O pagamento pelo celular é processado pelo Mercado Pago.'],
  ['Por quanto tempo', 'Nome, WhatsApp e endereço são apagados depois de 90 dias. Os itens e os valores dos pedidos continuam, para as contas do estabelecimento.'],
  ['No seu aparelho', 'Seu nome, WhatsApp, endereço e carrinho ficam salvos no navegador para você não digitar de novo. Limpar os dados do navegador apaga tudo isso.'],
  ['Seus direitos', 'Para ver, corrigir ou apagar seus dados antes do prazo, peça ao estabelecimento onde você fez o pedido.'],
] as const

export default function Privacy() {
  return (
    <main className="mx-auto max-w-2xl space-y-6 p-6">
      <h1 className="text-3xl font-bold">Aviso de privacidade</h1>
      {SECTIONS.map(([title, text]) => (
        <section key={title} className="card space-y-2">
          <h2 className="text-xl font-bold">{title}</h2>
          <p className="text-lg">{text}</p>
        </section>
      ))}
    </main>
  )
}
