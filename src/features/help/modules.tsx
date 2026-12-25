import type { ReactNode } from 'react'
import { can, type Action, type MemberRole } from '@/auth/permissions'
import { Icon, type IconName } from '@/components/icons'
import { Alert, Appear, Phone, Pill, Row, Screen, Stage, Tap, Then, Typing } from './pieces'

type Scene = { title: string; text: string; visual: ReactNode }
type Target = { action: Action; path: string; label: string }
export type HelpModule = { id: string; title: string; summary: string; icon: IconName; targets: Target[]; scenes: Scene[] }

/**
 * Ao mudar uma tela, mude a cena dela aqui: o texto cita os botões pelo nome.
 * `targets` diz quem vê o módulo e onde a pessoa pratica: vale o primeiro que o perfil pode abrir.
 */
export const HELP_MODULES: HelpModule[] = [
  {
    id: 'primeiros-passos', title: 'Primeiros passos', summary: 'Aprovação, taxa de serviço e pagamento pelo celular.', icon: 'place',
    targets: [{ action: 'settings.update', path: 'configuracoes', label: 'Configurações' }],
    scenes: [
      {
        title: 'Comece pelas Configurações',
        text: 'Abra Configurações no menu. São poucas escolhas, e elas valem para todos os pedidos.',
        visual: (
          <Screen title="Configurações" icon="settings">
            <Row icon="check" label="Aprovação automática" at={0.3} />
            <Row icon="tabs" label="Taxa de serviço" at={0.8} />
            <Row icon="money" label="Pagamento pelo celular" at={1.3} />
          </Screen>
        ),
      },
      {
        title: 'Aprovação automática',
        text: 'Se o garçom não responder no prazo, o pedido é aprovado sozinho. Você escolhe os minutos ou desliga.',
        visual: (
          <Screen title="Configurações" icon="settings">
            <Row icon="check" label="Aprovar automaticamente" value="Ligado" at={0.3} strong />
            <Row icon="clock" label="Prazo em minutos" value={<Typing at={1.2}>5</Typing>} at={0.9} />
            <Tap at={2.4}>Salvar</Tap>
          </Screen>
        ),
      },
      {
        title: 'Taxa de serviço',
        text: 'Escolha a porcentagem que entra na conta. Ela é opcional: se o cliente pedir, a equipe tira na comanda.',
        visual: (
          <Screen title="Conta da mesa" icon="tabs">
            <Row icon="orders" label="Pedidos" value="R$ 100,00" at={0.3} />
            <Row icon="tabs" label="Taxa de serviço, 10%" value="R$ 10,00" at={0.9} strong />
            <Row icon="money" label="Total" value="R$ 110,00" at={1.5} />
          </Screen>
        ),
      },
      {
        title: 'Pagamento pelo celular',
        text: 'Toque em Conectar Mercado Pago e entre na sua conta. O dinheiro dos clientes cai direto nela.',
        visual: (
          <Screen title="Pagamento pelo celular" icon="money">
            <Tap at={0.3}>Conectar Mercado Pago</Tap>
            <Pill at={2} tone="good">Mercado Pago conectado</Pill>
          </Screen>
        ),
      },
      {
        title: 'Agora monte a casa',
        text: 'Cadastre o cardápio, crie os guarda-sóis e mesas e dê um login para cada pessoa da equipe.',
        visual: (
          <Stage>
            <Row icon="menu" label="Cardápio" at={0.3} /><Then at={0.8} />
            <Row icon="spots" label="Mesas" at={1.2} /><Then at={1.7} />
            <Row icon="team" label="Equipe" at={2.1} />
          </Stage>
        ),
      },
    ],
  },
  {
    id: 'cardapio', title: 'Cardápio', summary: 'Categorias, itens, adicionais e o que está em falta.', icon: 'menu',
    targets: [{ action: 'menu.manage', path: 'cardapio', label: 'Cardápio' }],
    scenes: [
      {
        title: 'Primeiro, as categorias',
        text: 'Em Cardápio, toque em Categorias e crie grupos como Bebidas e Petiscos.',
        visual: (
          <Screen title="Categorias" icon="menu">
            <Row icon="menu" label="Nova categoria" value={<Typing at={0.8}>Bebidas</Typing>} at={0.3} strong />
            <Tap at={2.5}>Criar categoria</Tap>
          </Screen>
        ),
      },
      {
        title: 'Novo item',
        text: 'Toque em Novo item, escreva o nome e o preço. A descrição é opcional.',
        visual: (
          <Screen title="Novo item" icon="menu">
            <Row icon="menu" label="Produto" value={<Typing at={0.7}>Água de coco</Typing>} at={0.3} />
            <Row icon="money" label="Preço" value={<Typing at={2.4}>R$ 12,00</Typing>} at={2} />
          </Screen>
        ),
      },
      {
        title: 'Quem prepara',
        text: 'Escolha Cozinha ou Bar. É isso que manda cada item para a tela certa quando o pedido é aprovado.',
        visual: (
          <Stage>
            <Row icon="menu" label="Isca de peixe" at={0.3} /><Then at={0.7} /><Row icon="kitchen" label="Cozinha" at={1} strong />
            <Row icon="menu" label="Caipirinha" at={1.8} /><Then at={2.2} /><Row icon="bar" label="Bar" at={2.5} strong />
          </Stage>
        ),
      },
      {
        title: 'Adicionais',
        text: 'Em Editar e adicionais, crie extras com preço, como Queijo. O cliente marca o que quer no pedido.',
        visual: (
          <Screen title="Batata frita" icon="menu">
            <Row icon="check" label="Queijo" value="+ R$ 5,00" at={0.3} />
            <Row icon="check" label="Bacon" value="+ R$ 7,00" at={0.8} />
            <Tap at={1.5} soft>Criar adicional</Tap>
          </Screen>
        ),
      },
      {
        title: 'Acabou? Um toque resolve',
        text: 'Desligue a chave do item. Ele fica em falta e o cliente não consegue pedir até você ligar de novo.',
        visual: (
          <Screen title="Cardápio" icon="menu">
            <Row icon="menu" label="Água de coco" value="R$ 12,00" at={0.3} />
            <Tap at={0.9} soft>Disponível</Tap>
            <Pill at={2.4} tone="warn">Em falta</Pill>
          </Screen>
        ),
      },
    ],
  },
  {
    id: 'mesas', title: 'Mesas e QR Code', summary: 'Um QR para cada guarda-sol ou mesa, pronto para imprimir.', icon: 'spots',
    targets: [{ action: 'spots.manage', path: 'mesas', label: 'Mesas' }],
    scenes: [
      {
        title: 'Crie um setor',
        text: 'Em Mesas, toque em Novo setor e dê um nome, como Areia ou Deck.',
        visual: (
          <Screen title="Novo setor" icon="spots">
            <Row icon="spots" label="Nome do setor" value={<Typing at={0.8}>Areia</Typing>} at={0.3} strong />
            <Tap at={2.4}>Criar setor</Tap>
          </Screen>
        ),
      },
      {
        title: 'Um toque, um guarda-sol',
        text: 'Toque em + Guarda-sol ou + Mesa. O número vem sozinho, e o QR já aparece pronto.',
        visual: (
          <Screen title="Areia" icon="spots">
            <Tap at={0.3} soft>+ Guarda-sol</Tap>
            <div className="grid grid-cols-3 gap-2">
              {[1, 2, 3].map((n) => (
                <Appear key={n} at={0.8 + n * 0.5} className="rounded-control border border-line bg-white p-2 text-center text-base">
                  <Icon name="qr" className="mx-auto size-9" />Nº {n}
                </Appear>
              ))}
            </div>
          </Screen>
        ),
      },
      {
        title: 'Imprima e cole no lugar',
        text: 'Use o imprimir do navegador. Sai o nome do local e o QR. Prenda cada um no guarda-sol certo.',
        visual: (
          <Stage>
            <Appear at={0.3} className="card text-center font-bold"><Icon name="qr" className="mx-auto size-16" />Guarda-sol 1</Appear>
            <Then at={1} />
            <Appear at={1.4} className="card text-center font-bold"><Icon name="spots" className="mx-auto size-16 text-brand" />Na areia</Appear>
          </Stage>
        ),
      },
      {
        title: 'QR perdido ou copiado?',
        text: 'Em Opções, toque em Gerar QR novo. O papel antigo deixa de valer, então imprima e troque.',
        visual: (
          <Screen title="Guarda-sol 1" icon="spots">
            <Tap at={0.3} soft>Gerar QR novo</Tap>
            <Pill at={1.6} tone="warn">O QR impresso deixa de valer</Pill>
          </Screen>
        ),
      },
    ],
  },
  {
    id: 'atendimento', title: 'Atendimento na areia', summary: 'Do QR à entrega: aprovar, levar e atender chamadas.', icon: 'orders',
    targets: [{ action: 'orders.decide', path: 'pedidos', label: 'Pedidos' }],
    scenes: [
      {
        title: 'O cliente lê o QR',
        text: 'Ele aponta a câmera, e o cardápio abre no navegador. Sem aplicativo e sem cadastro.',
        visual: (
          <Stage>
            <Appear at={0.3} className="card"><Icon name="qr" className="size-16" /></Appear>
            <Then at={0.9} />
            <Phone><Pill at={1.3}>Guarda-sol 1</Pill><Row icon="menu" label="Cardápio" at={1.8} /></Phone>
          </Stage>
        ),
      },
      {
        title: 'Escolhe e envia',
        text: 'Ele adiciona os itens, pode deixar uma observação e toca em Enviar pedido.',
        visual: (
          <Stage>
            <Phone>
              <Row icon="menu" label="Isca" value="1x" at={0.3} />
              <Row icon="menu" label="Coco" value="2x" at={0.8} />
              <Tap at={1.5}>Enviar pedido</Tap>
            </Phone>
          </Stage>
        ),
      },
      {
        title: 'Você ouve e aprova',
        text: 'O celular apita. Em Pedidos, toque em Aprovar ou Recusar. Deixe a tela aberta para ouvir.',
        visual: (
          <Screen title="Pedidos" icon="orders">
            <Alert title="Pedido 12, Guarda-sol 1" at={0.3}>1x Isca, 2x Água de coco</Alert>
            <div className="flex gap-3"><Tap at={1.2}>Aprovar</Tap><Appear at={1.2} className="rounded-control border border-price px-4 py-2 text-base font-bold text-price">Recusar</Appear></div>
          </Screen>
        ),
      },
      {
        title: 'O preparo começa',
        text: 'Aprovado, cada item vai para a Cozinha ou para o Bar. O cliente acompanha pelo celular dele.',
        visual: (
          <Stage>
            <Pill at={0.3}>Confirmado</Pill><Then at={0.8} /><Pill at={1.2}>Em preparo</Pill><Then at={1.8} /><Pill at={2.2} tone="good">Pronto</Pill>
          </Stage>
        ),
      },
      {
        title: 'Leve e marque a entrega',
        text: 'Quando ficar pronto, o aviso chega para você. Entregue e toque em Entreguei os itens.',
        visual: (
          <Screen title="Pedido 12" icon="orders">
            <Pill at={0.3} tone="good">Pronto</Pill>
            <Tap at={0.9}>Entreguei os itens da cozinha</Tap>
            <Pill at={2.4} tone="good">Entregue</Pill>
          </Screen>
        ),
      },
      {
        title: 'Chamar garçom',
        text: 'O cliente também pode chamar você. O aviso mostra de onde veio. Depois de ir até lá, toque em Atendido.',
        visual: (
          <Stage>
            <Phone><Tap at={0.3} soft>Chamar garçom</Tap></Phone>
            <Then at={1.2} />
            <div className="space-y-2"><Alert title="Guarda-sol 1 está chamando" at={1.6} /><Tap at={2.4}>Atendido</Tap></div>
          </Stage>
        ),
      },
    ],
  },
  {
    id: 'preparo', title: 'Cozinha e bar', summary: 'A fila de preparo, do mais antigo para o mais novo.', icon: 'kitchen',
    targets: [{ action: 'kitchen.work', path: 'cozinha', label: 'Cozinha' }, { action: 'bar.work', path: 'bar', label: 'Bar' }],
    scenes: [
      {
        title: 'A fila chega sozinha',
        text: 'Pedido aprovado aparece na tela com um apito. O mais antigo fica primeiro.',
        visual: (
          <Screen title="Fila de preparo" icon="kitchen">
            <Row icon="orders" label="Pedido 12, Guarda-sol 1" value="1x Isca" at={0.3} strong />
            <Row icon="orders" label="Pedido 13, Mesa 4" value="2x Batata" at={1.1} />
          </Screen>
        ),
      },
      {
        title: 'Leia a observação',
        text: 'O que o cliente escreveu aparece em destaque no pedido, como Sem cebola. Confira antes de começar.',
        visual: (
          <Screen title="Pedido 12" icon="kitchen">
            <Row icon="menu" label="Isca de peixe" value="1x" at={0.3} />
            <Appear at={1} className="rounded-control bg-warn-soft p-3 text-base font-semibold text-warn">Observação: Sem cebola</Appear>
          </Screen>
        ),
      },
      {
        title: 'Começar',
        text: 'Toque em Começar quando for preparar. O cliente vê Em preparo no celular dele.',
        visual: (
          <Stage>
            <Tap at={0.3} soft>Começar</Tap><Then at={1.2} />
            <Phone><Pill at={1.6}>Em preparo</Pill></Phone>
          </Stage>
        ),
      },
      {
        title: 'Pronto',
        text: 'Terminou, toque em Pronto. O pedido sai da fila, e o garçom recebe o aviso para buscar.',
        visual: (
          <Stage>
            <Tap at={0.3}>Pronto</Tap><Then at={1.2} />
            <Alert title="Pedido 12 pronto" at={1.6}>Guarda-sol 1</Alert>
          </Stage>
        ),
      },
    ],
  },
  {
    id: 'comandas', title: 'Comandas e pagamento', summary: 'Receber, dividir a conta e pagar pelo celular.', icon: 'tabs',
    targets: [{ action: 'tabs.handle', path: 'comandas', label: 'Comandas' }],
    scenes: [
      {
        title: 'A comanda abre sozinha',
        text: 'O primeiro pedido de cada mesa ou guarda-sol abre a comanda. Os próximos entram na mesma.',
        visual: (
          <Screen title="Guarda-sol 1" icon="tabs">
            <Row icon="orders" label="Pedido 12" value="R$ 66,00" at={0.3} />
            <Row icon="orders" label="Pedido 15" value="R$ 34,00" at={0.9} />
            <Row icon="money" label="Falta" value="R$ 100,00" at={1.6} strong />
          </Screen>
        ),
      },
      {
        title: 'O cliente pede a conta',
        text: 'Quando ele pede a conta, a comanda fica marcada com Pediu a conta e chega um aviso.',
        visual: (
          <Stage>
            <Phone><Tap at={0.3}>Pedir a conta</Tap></Phone><Then at={1.2} />
            <Alert title="Guarda-sol 1" at={1.6}>Pediu a conta</Alert>
          </Stage>
        ),
      },
      {
        title: 'Receba em dois toques',
        text: 'Escolha Tudo, Metade, Um terço ou Outro valor, e toque em como a pessoa pagou.',
        visual: (
          <Screen title="Receber" icon="money">
            <div className="flex flex-wrap gap-2"><Tap at={0.3} soft>Metade</Tap><Pill at={0.6}>Tudo</Pill><Pill at={0.8}>Um terço</Pill></div>
            <Appear at={1.4} className="text-base font-semibold">Receber R$ 50,00 em:</Appear>
            <div className="flex flex-wrap gap-2"><Tap at={1.8}>Dinheiro</Tap><Pill at={2}>Cartão</Pill><Pill at={2.2}>Pix</Pill></div>
          </Screen>
        ),
      },
      {
        title: 'Ou o cliente paga sozinho',
        text: 'Com o Mercado Pago conectado, ele paga com Pix ou cartão no celular. A comanda se atualiza sozinha.',
        visual: (
          <Stage>
            <Phone><Tap at={0.3}>Pix</Tap><Tap at={0.8}>Cartão</Tap></Phone><Then at={1.6} />
            <Pill at={2} tone="good">Pago pelo celular</Pill>
          </Stage>
        ),
      },
      {
        title: 'Pagou tudo, fechou',
        text: 'Quando não falta nada, a comanda fecha. Se houver engano, o dono ou o gerente pode reabrir.',
        visual: (
          <Screen title="Pagas nas últimas 12 horas" icon="tabs">
            <Row icon="check" label="Guarda-sol 1" value="R$ 100,00" at={0.3} strong />
            <Tap at={1.2} soft>Reabrir</Tap>
          </Screen>
        ),
      },
    ],
  },
  {
    id: 'equipe', title: 'Equipe', summary: 'Um login para cada pessoa, com a função certa.', icon: 'team',
    targets: [{ action: 'team.manage', path: 'equipe', label: 'Equipe' }],
    scenes: [
      {
        title: 'Crie o login',
        text: 'Em Equipe, toque em Novo login. Basta um usuário e uma senha de 10 caracteres ou mais, sem e-mail.',
        visual: (
          <Screen title="Novo login" icon="team">
            <Row icon="team" label="Usuário" value={<Typing at={0.8}>joana</Typing>} at={0.3} />
            <Row icon="key" label="Senha" value={<Typing at={2.4}>••••••••••</Typing>} at={2} />
          </Screen>
        ),
      },
      {
        title: 'Escolha a função',
        text: 'Cada função vê só o que usa. O garçom cai em Pedidos, o caixa em Comandas, a cozinha na fila dela.',
        visual: (
          <Screen title="Perfil" icon="team">
            <Row icon="orders" label="Garçom" value="Pedidos" at={0.3} />
            <Row icon="tabs" label="Caixa" value="Comandas" at={0.8} />
            <Row icon="kitchen" label="Cozinha" value="Fila de preparo" at={1.3} />
          </Screen>
        ),
      },
      {
        title: 'Saiu ou esqueceu a senha?',
        text: 'Em Senha e remoção, troque a senha ou remova a pessoa. O histórico dela continua guardado.',
        visual: (
          <Screen title="joana" icon="team">
            <Tap at={0.3} soft>Trocar senha</Tap>
            <Appear at={1.2} className="w-fit rounded-control border border-price px-4 py-2 text-base font-bold text-price">Remover da equipe</Appear>
          </Screen>
        ),
      },
    ],
  },
]

/** Módulos que o perfil pode praticar, com a tela de cada um. */
export function helpFor(role: MemberRole | null) {
  return HELP_MODULES.flatMap((module) => {
    const target = module.targets.find((t) => can(role, t.action))
    return target ? [{ module, target }] : []
  })
}

/** Só quem monta a casa recebe a ajuda sozinha: abrir no meio do serviço atrapalharia garçom, caixa e cozinha. */
export const getsWelcome = (role: MemberRole | null) => can(role, 'menu.manage')
