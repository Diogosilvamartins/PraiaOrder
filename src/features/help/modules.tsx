import type { ReactNode } from 'react'
import { can, sees, type Action, type MemberRole, type Viewer } from '@/auth/permissions'
import { Icon, type IconName } from '@/components/icons'
import { SwitchTrack } from '@/components/switch-track'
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
    id: 'primeiros-passos', title: 'Primeiros passos', summary: 'Perfil, aprovação, taxa, horário e pagamento pelo celular.', icon: 'place',
    targets: [{ action: 'settings.update', path: 'configuracoes', label: 'Configurações' }],
    scenes: [
      {
        title: 'Comece pelas Configurações',
        text: 'Em Identidade, escolha a logo e a capa que o cliente vê. Endereço, operação e pagamentos ficam nas outras abas.',
        visual: (
          <Screen title="Configurações" icon="settings">
            <Row icon="image" label="Identidade" value="Logo, capa e nome" at={0.3} strong />
            <Row icon="place" label="Fiscal e endereço" at={0.8} />
            <Row icon="settings" label="Operação" at={1.3} />
            <Row icon="delivery" label="Delivery" at={1.8} />
            <Row icon="money" label="Pagamentos" at={2.3} />
          </Screen>
        ),
      },
      {
        title: 'Aprovação automática',
        text: 'Fica em Operação. Se o garçom não responder no prazo, o pedido é aprovado sozinho. Você escolhe os minutos ou desliga.',
        visual: (
          <Screen title="Configurações" icon="settings">
            <Row icon="check" label="Aprovar automaticamente" value={<SwitchTrack on />} at={0.3} strong />
            <Row icon="clock" label="Prazo em minutos" value={<Typing at={1.2}>5</Typing>} at={0.9} />
            <Tap at={2.4}>Salvar</Tap>
          </Screen>
        ),
      },
      {
        title: 'Taxa de serviço',
        text: 'Ligue e digite a porcentagem que entra na conta. Se o cliente pedir, a equipe tira na comanda.',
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
        text: 'Em Pagamentos, toque em Conectar Mercado Pago e entre na sua conta. O dinheiro dos clientes cai direto nela. O cliente digita o valor, pode dividir a conta e paga o cartão na própria tela, sem login. Desligue Cliente paga pelo celular para ele só pedir a conta. Conta paga mostra um cupom não fiscal.',
        visual: (
          <Screen title="Pagamento pelo celular" icon="money">
            <Tap at={0.3}>Conectar Mercado Pago</Tap>
            <Pill at={2} tone="good">Mercado Pago conectado</Pill>
          </Screen>
        ),
      },
      {
        title: 'Quem vê o quê',
        text: 'Em Acessos, desligue o que cada função não deve ver no menu. Em Cores, um toque muda a cor das telas de toda a equipe.',
        visual: (
          <Screen title="Configurações" icon="settings">
            <Row icon="spots" label="Garçom: Mesas" value={<SwitchTrack on />} at={0.3} strong />
            <Row icon="register" label="Caixa: PDV" value={<SwitchTrack on />} at={0.9} />
            <Row icon="settings" label="Cores" value="Verde" at={1.5} />
          </Screen>
        ),
      },
      {
        title: 'Horário e pausa',
        text: 'Fora do horário o cliente vê o cardápio, mas não pede. Para parar na hora, desligue Recebendo pedidos.',
        visual: (
          <Screen title="Configurações" icon="settings">
            <Row icon="clock" label="Segunda" value="09:00 às 18:00" at={0.3} />
            <Tap at={0.9} soft>Usar o horário de segunda todos os dias</Tap>
            <Row icon="pause" label="Recebendo pedidos" value={<SwitchTrack on={false} />} at={2.2} />
          </Screen>
        ),
      },
      {
        title: 'Agora monte a casa',
        text: 'Cadastre o cardápio, crie as mesas e dê um login para cada pessoa em Usuários.',
        visual: (
          <Stage>
            <Row icon="menu" label="Cardápio" at={0.3} /><Then at={0.8} />
            <Row icon="spots" label="Mesas" at={1.2} /><Then at={1.7} />
            <Row icon="team" label="Usuários" at={2.1} />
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
        text: 'Em Cardápio, toque em Categorias e crie grupos como Bebidas e Petiscos, com um emoji. As setas mudam a ordem, e o interruptor esconde a categoria inteira.',
        visual: (
          <Screen title="Categorias" icon="menu">
            <Row icon="menu" label="Nova categoria" value={<Typing at={0.8}>Bebidas</Typing>} at={0.3} strong />
            <Tap at={2.5}>Criar categoria</Tap>
          </Screen>
        ),
      },
      {
        title: 'Novo item',
        text: 'Toque em Novo item, escolha a foto, escreva o nome e o preço. A foto e a descrição são opcionais.',
        visual: (
          <Screen title="Novo item" icon="menu">
            <Row icon="image" label="Foto do produto" value="Escolher foto" at={0.2} />
            <Row icon="menu" label="Produto" value={<Typing at={0.7}>Água de coco</Typing>} at={0.3} />
            <Row icon="money" label="Preço" value={<Typing at={2.4}>R$ 12,00</Typing>} at={2} />
          </Screen>
        ),
      },
      {
        title: 'Quem prepara',
        text: 'Escolha Cozinha ou Bar. No Bar, diga se a bebida precisa de preparo: a lata vai direto para o garçom. Em carnes, ligue o ponto da carne.',
        visual: (
          <Stage>
            <Row icon="menu" label="Isca de peixe" at={0.3} /><Then at={0.7} /><Row icon="kitchen" label="Cozinha" at={1} strong />
            <Row icon="menu" label="Caipirinha" at={1.8} /><Then at={2.2} /><Row icon="bar" label="Bar" at={2.5} strong />
          </Stage>
        ),
      },
      {
        title: 'Adicionais',
        text: 'Em Adicionais, crie extras com preço, como Queijo. O cliente marca o que quer no pedido.',
        visual: (
          <Screen title="Batata frita" icon="menu">
            <Row icon="check" label="Queijo" value="+ R$ 5,00" at={0.3} />
            <Row icon="check" label="Bacon" value="+ R$ 7,00" at={0.8} />
            <Tap at={1.5} soft>Criar adicional</Tap>
          </Screen>
        ),
      },
      {
        title: 'Lápis edita, lixeira exclui',
        text: 'Cada item tem os dois botões. A lixeira pergunta antes. Se só acabou por hoje, não exclua: marque Em falta.',
        visual: (
          <Screen title="Cardápio" icon="menu">
            <Row icon="pencil" label="Editar" value="Foto, preço, custos" at={0.3} strong />
            <Row icon="trash" label="Excluir" value="Pede confirmação" at={1.1} />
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
      {
        title: 'Eventos e promoções',
        text: 'Em Cardápio, abra Eventos e crie um com foto, dia e hora. Ele aparece no cardápio do cliente e na página do estabelecimento, e some sozinho depois.',
        visual: (
          <Screen title="Novo evento" icon="menu">
            <Row icon="pencil" label="Título" value={<Typing at={0.8}>Samba ao vivo</Typing>} at={0.3} strong />
            <Row icon="clock" label="Dia e hora" value="sáb, 16:00" at={2.4} />
            <Tap at={3}>Criar evento</Tap>
          </Screen>
        ),
      },
    ],
  },
  {
    id: 'custos', title: 'Custos e preço', summary: 'Quanto cada prato custa e quanto sobra. Só dono e gerente.', icon: 'dollar',
    targets: [{ action: 'menu.manage', path: 'cardapio', label: 'Cardápio' }],
    scenes: [
      {
        title: 'Cadastre os insumos',
        text: 'Em Estoque, toque em Novo insumo e escreva o que você compra, a unidade e quanto custa cada uma.',
        visual: (
          <Screen title="Estoque" icon="box">
            <Row icon="menu" label="Peixe" value="R$ 40,00/kg" at={0.3} />
            <Row icon="menu" label="Óleo" value="R$ 9,00/L" at={0.9} />
          </Screen>
        ),
      },
      {
        title: 'Monte o custo do prato',
        text: 'No lápis do item, some os insumos com a quantidade. Embalagem e outros gastos entram como custo avulso.',
        visual: (
          <Screen title="Isca de peixe" icon="dollar">
            <Row icon="menu" label="Peixe, 0,3 kg" value="R$ 12,00" at={0.3} />
            <Row icon="menu" label="Embalagem" value="R$ 1,50" at={0.9} />
            <Row icon="money" label="Custo total" value="R$ 13,50" at={1.6} strong />
          </Screen>
        ),
      },
      {
        title: 'Veja se o preço fecha',
        text: 'CMV é quanto do preço vai embora em insumo. Verde está na meta. Aplicar Preço Sugerido preenche o preço certo.',
        visual: (
          <Screen title="Isca de peixe" icon="dollar">
            <Row icon="check" label="CMV desejado" value="30%" at={0.3} />
            <Tap at={0.9}>Aplicar Preço Sugerido</Tap>
            <Pill at={2.2} tone="good">CMV 30%, dentro da meta</Pill>
          </Screen>
        ),
      },
      {
        title: 'O preço do insumo mudou?',
        text: 'Na Entrada, em Estoque, diga quanto pagou no total. O custo de todos os pratos que usam ele é refeito. O preço de venda, só você muda.',
        visual: (
          <Stage>
            <Row icon="menu" label="Peixe" value="R$ 48,00/kg" at={0.3} strong /><Then at={1} />
            <Pill at={1.4} tone="warn">CMV 35%</Pill>
          </Stage>
        ),
      },
    ],
  },
  {
    id: 'estoque', title: 'Estoque', summary: 'Entrada, baixa automática e aviso antes de acabar.', icon: 'box',
    targets: [{ action: 'stock.manage', path: 'estoque', label: 'Estoque' }],
    scenes: [
      {
        title: 'Diga quanto você tem',
        text: 'Em Contar, escreva a quantidade de agora. O insumo passa a ser controlado. Em Avisar com, ponha o mínimo.',
        visual: (
          <Screen title="Contar Peixe" icon="box">
            <Row icon="box" label="Quanto tem agora" value={<Typing at={0.8}>10 kg</Typing>} at={0.3} strong />
            <Tap at={2.4}>Salvar contagem</Tap>
          </Screen>
        ),
      },
      {
        title: 'A baixa é automática',
        text: 'Quando o pedido entra em preparo, os insumos do prato saem do estoque. Se o pedido for cancelado, eles voltam.',
        visual: (
          <Stage>
            <Row icon="kitchen" label="Pedido 12" value="Preparando" at={0.3} strong /><Then at={1} />
            <Row icon="box" label="Peixe" value="−0,3 kg" at={1.4} />
          </Stage>
        ),
      },
      {
        title: 'Comprou? Lance a Entrada',
        text: 'Diga quanto comprou e quanto pagou no total. O custo por unidade é calculado e os pratos são refeitos.',
        visual: (
          <Screen title="Entrada de Peixe" icon="box">
            <Row icon="box" label="Comprou" value="5 kg" at={0.3} />
            <Row icon="money" label="Pagou no total" value="R$ 210,00" at={0.9} />
            <Pill at={1.8} tone="good">Novo custo: R$ 42,00/kg</Pill>
          </Screen>
        ),
      },
      {
        title: 'O Início avisa antes de acabar',
        text: 'Quando um insumo chega ao mínimo, o aviso aparece no Início. Toque nele para abrir o Estoque.',
        visual: (
          <Screen title="Início" icon="home">
            <Pill at={0.4} tone="warn">1 insumo no estoque mínimo</Pill>
            <Row icon="box" label="Peixe" value="1,2 kg" at={1.2} strong />
          </Screen>
        ),
      },
    ],
  },
  {
    id: 'relatorios', title: 'Relatórios', summary: 'Vendas, lucro por prato e taxa de cada garçom, no Início.', icon: 'dollar',
    targets: [{ action: 'reports.view', path: '', label: 'Início' }],
    scenes: [
      {
        title: 'Vendas do período',
        text: 'No Início, desça até Relatórios e escolha Hoje, 7 dias, Este mês ou as datas. Toque em uma barra para ver o dia.',
        visual: (
          <Screen title="Vendas" icon="dollar">
            <Row icon="money" label="Receita" value="R$ 4.300,00" at={0.3} strong />
            <Row icon="box" label="Custo (CMV)" value="R$ 1.290,00" at={0.9} />
            <Pill at={1.6} tone="good">Lucro R$ 3.010,00</Pill>
          </Screen>
        ),
      },
      {
        title: 'O que dá mais lucro',
        text: 'Lucratividade mostra cada produto com custo, lucro e margem. O que passou da meta de CMV aparece marcado.',
        visual: (
          <Screen title="Lucratividade" icon="dollar">
            <Row icon="menu" label="Isca de peixe" value="R$ 940,00" at={0.3} strong />
            <Pill at={1.2} tone="good">Mais lucro</Pill>
          </Screen>
        ),
      },
      {
        title: 'Taxa de cada garçom',
        text: 'Garçons soma os atendimentos e a taxa de serviço das comandas já pagas, por pessoa. Ligue Comissão do garçom em Operação para o sistema calcular a comissão; cada garçom vê a dele no Início.',
        visual: (
          <Screen title="Garçons" icon="team">
            <Row icon="team" label="ana, 32 atendimentos" value="R$ 210,00" at={0.3} strong />
            <Row icon="team" label="rui, 27 atendimentos" value="R$ 184,00" at={0.9} />
          </Screen>
        ),
      },
    ],
  },
  {
    id: 'mesas', title: 'Mesas e QR Code', summary: 'Um QR para cada mesa, pronto para imprimir.', icon: 'spots',
    targets: [{ action: 'spots.manage', path: 'mesas/qr', label: 'Setores e QR' }],
    scenes: [
      {
        title: 'Crie um setor',
        text: 'Em Mesas, abra Setores e QR, toque em Novo setor e dê um nome, como Areia ou Deck.',
        visual: (
          <Screen title="Novo setor" icon="spots">
            <Row icon="spots" label="Nome do setor" value={<Typing at={0.8}>Areia</Typing>} at={0.3} strong />
            <Tap at={2.4}>Criar setor</Tap>
          </Screen>
        ),
      },
      {
        title: 'Adicione as mesas',
        text: 'Toque em Adicionar Mesa e em Criar mesa. O número já vem preenchido com o próximo; troque se quiser outro.',
        visual: (
          <Screen title="Areia" icon="spots">
            <Tap at={0.3}>Adicionar Mesa</Tap>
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
        text: 'Use o imprimir do navegador. Sai o número da mesa e o QR. Prenda cada um na mesa certa.',
        visual: (
          <Stage>
            <Appear at={0.3} className="card text-center font-bold"><Icon name="qr" className="mx-auto size-16" />Mesa 1</Appear>
            <Then at={1} />
            <Appear at={1.4} className="card text-center font-bold"><Icon name="spots" className="mx-auto size-16 text-brand" />Na areia</Appear>
          </Stage>
        ),
      },
      {
        title: 'QR perdido ou copiado?',
        text: 'Em Opções, toque em Gerar QR novo. O papel antigo deixa de valer, então imprima e troque.',
        visual: (
          <Screen title="Mesa 1" icon="spots">
            <Tap at={0.3} soft>Gerar QR novo</Tap>
            <Pill at={1.6} tone="warn">O QR impresso deixa de valer</Pill>
          </Screen>
        ),
      },
    ],
  },
  {
    id: 'salao', title: 'Controle das mesas e espera', summary: 'Quem está em cada mesa, e quem é o próximo da fila.', icon: 'spots',
    targets: [{ action: 'floor.work', path: 'mesas', label: 'Mesas' }],
    scenes: [
      {
        title: 'Tudo numa tela',
        text: 'Cada mesa mostra a situação com cor, ícone e nome, e o garçom que cuida dela. Toque nos filtros para ver só as livres, por exemplo.',
        visual: (
          <Screen title="Mesas" icon="spots">
            <Row icon="check" label="Mesa 1" value="Livre" at={0.3} />
            <Row icon="team" label="Mesa 2, João" value="Ocupada" at={0.8} strong />
            <Row icon="tabs" label="Mesa 3" value="Conta" at={1.3} />
          </Screen>
        ),
      },
      {
        title: 'Muda quase sempre sozinha',
        text: 'O cliente lê o QR e a mesa fica Ocupada. Ele paga e ela fica Paga. Quando ele sair, toque em Liberar.',
        visual: (
          <Stage>
            <Pill at={0.3}>Ocupada</Pill><Then at={0.8} /><Pill at={1.2} tone="warn">Paga</Pill><Then at={1.7} /><Tap at={2.1}>Liberar</Tap>
          </Stage>
        ),
      },
      {
        title: 'Casa cheia? Lista de espera',
        text: 'Toque em Adicionar cliente, ou deixe o QR da espera na entrada para a pessoa entrar sozinha na fila.',
        visual: (
          <Screen title="Lista de espera" icon="clock">
            <Row icon="team" label="Ana, 4 pessoas" value="1º da fila" at={0.3} strong />
            <Row icon="team" label="Bruno, 2 pessoas" value="2º da fila" at={0.9} />
          </Screen>
        ),
      },
      {
        title: 'A mesa chama a fila',
        text: 'Ao liberar uma mesa, o primeiro grupo que cabe nela é chamado. O celular dele toca, e a mesa fica guardada.',
        visual: (
          <Stage>
            <Tap at={0.3}>Liberar</Tap><Then at={1.1} />
            <Phone><Alert title="Sua mesa está pronta!" at={1.6}>Mesa 3</Alert></Phone>
          </Stage>
        ),
      },
      {
        title: 'Chegou ou não veio',
        text: 'Toque em Chegou e a mesa fica Ocupada. Em Não veio, ela vai para o próximo da fila.',
        visual: (
          <Screen title="Ana, 4 pessoas" icon="team">
            <Tap at={0.3}>Chegou</Tap><Tap at={1} soft>Avisar no WhatsApp</Tap><Pill at={1.6} tone="warn">Não veio</Pill>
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
        text: 'Ele aponta a câmera, diz o nome e o WhatsApp, e o cardápio abre no navegador. Sem aplicativo e sem senha.',
        visual: (
          <Stage>
            <Appear at={0.3} className="card"><Icon name="qr" className="size-16" /></Appear>
            <Then at={0.9} />
            <Phone><Pill at={1.3}>Mesa 1</Pill><Row icon="team" label="Ana" at={1.8} /><Tap at={2.4}>Ver o cardápio</Tap></Phone>
          </Stage>
        ),
      },
      {
        title: 'Escolhe e envia',
        text: 'Ele procura pelo nome ou pela categoria, adiciona os itens e abre a barra do carrinho para enviar. A aba Pedidos mostra a situação.',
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
        title: 'Quem não usa o celular',
        text: 'Em Mesas, toque na mesa e em Lançar pedido. Escolha os itens e envie: vai direto para o preparo, na conta da mesa.',
        visual: (
          <Screen title="Mesa 1" icon="spots">
            <Tap at={0.3}>Lançar pedido</Tap>
            <Row icon="menu" label="Isca" value="1x" at={1.1} />
            <Tap at={1.8}>Enviar pedido</Tap>
          </Screen>
        ),
      },
      {
        title: 'Você ouve e confirma',
        text: 'O celular apita, e o pedido entra em Aguardando confirmação. Toque em Preparar, ou no X para recusar.',
        visual: (
          <Screen title="Aguardando confirmação" icon="orders">
            <Alert title="Pedido 12, Mesa 1" at={0.3}>1x Isca, 2x Água de coco</Alert>
            <div className="flex gap-3"><Appear at={1.2} className="rounded-control border border-price px-4 py-2 text-base font-bold text-price">X</Appear><Tap at={1.2}>Preparar</Tap></div>
          </Screen>
        ),
      },
      {
        title: 'O pedido anda pelas colunas',
        text: 'Cozinha e bar tocam em Pronto quando terminam. Errou? A seta para a esquerda volta uma etapa.',
        visual: (
          <Stage>
            <Pill at={0.3}>Aguardando</Pill><Then at={0.8} /><Pill at={1.2}>Preparando</Pill><Then at={1.8} /><Pill at={2.2} tone="good">Pronto</Pill>
          </Stage>
        ),
      },
      {
        title: 'Leve e marque a entrega',
        text: 'Quando ficar pronto, o aviso chega para você. Leve até a mesa e toque em Entregue.',
        visual: (
          <Screen title="Pronto" icon="orders">
            <Row icon="orders" label="Pedido 12, Mesa 1" value="1x Isca" at={0.3} />
            <Tap at={0.9}>Entregue</Tap>
            <Pill at={2.4} tone="good">Entregue</Pill>
          </Screen>
        ),
      },
      {
        title: 'Toque no pedido para ver tudo',
        text: 'Aparecem o cliente e o WhatsApp dele, o ponto da carne, o garçom, o cozinheiro e os horários.',
        visual: (
          <Screen title="Pedido 12" icon="orders">
            <Row icon="team" label="Cliente" value="Ana" at={0.2} />
            <Row icon="menu" label="Ponto da carne" value="Ao ponto" at={0.5} />
            <Row icon="kitchen" label="Cozinheiro" value="joana" at={0.8} />
            <Row icon="clock" label="Ficou pronto" value="12:40" at={1.3} />
            <Row icon="check" label="Foi entregue" value="12:43" at={1.8} />
          </Screen>
        ),
      },
      {
        title: 'Chamar garçom',
        text: 'O cliente também pode chamar você. Depois de ir até lá, toque em Atendido. O dono pode deixar o chamado tocar só para o garçom da mesa.',
        visual: (
          <Stage>
            <Phone><Tap at={0.3} soft>Chamar garçom</Tap></Phone>
            <Then at={1.2} />
            <div className="space-y-2"><Alert title="Mesa 1 está chamando" at={1.6} /><Tap at={2.4}>Atendido</Tap></div>
          </Stage>
        ),
      },
    ],
  },
  {
    id: 'preparo', title: 'Cozinha e bar', summary: 'Do pedido novo ao pronto, com um toque por etapa.', icon: 'kitchen',
    targets: [{ action: 'kitchen.work', path: 'pedidos', label: 'Pedidos' }, { action: 'bar.work', path: 'pedidos', label: 'Pedidos' }],
    scenes: [
      {
        title: 'O pedido chega sozinho',
        text: 'Ele aparece em Pedidos com um apito, só com os itens da sua área. O mais antigo fica primeiro.',
        visual: (
          <Screen title="Aguardando confirmação" icon="kitchen">
            <Row icon="orders" label="Pedido 12, Mesa 1" value="1x Isca" at={0.3} strong />
            <Row icon="orders" label="Pedido 13, Mesa 4" value="2x Batata" at={1.1} />
          </Screen>
        ),
      },
      {
        title: 'Leia a observação e o ponto',
        text: 'O que o cliente escreveu aparece em destaque, como Sem cebola. O ponto da carne vem ao lado do item.',
        visual: (
          <Screen title="Pedido 12" icon="kitchen">
            <Row icon="menu" label="Picanha (Ao ponto)" value="1x" at={0.3} />
            <Appear at={1} className="rounded-control bg-warn-soft p-3 text-base font-semibold text-warn">Observação: Sem cebola</Appear>
          </Screen>
        ),
      },
      {
        title: 'Preparar',
        text: 'Toque em Preparar para começar. O cliente vê Preparando no celular dele.',
        visual: (
          <Stage>
            <Tap at={0.3}>Preparar</Tap><Then at={1.2} />
            <Phone><Pill at={1.6}>Preparando</Pill></Phone>
          </Stage>
        ),
      },
      {
        title: 'Pronto',
        text: 'Terminou, toque em Pronto. O garçom recebe o aviso para buscar. A seta volta, se foi engano.',
        visual: (
          <Stage>
            <Tap at={0.3}>Pronto</Tap><Then at={1.2} />
            <Alert title="Pedido 12 pronto" at={1.6}>Mesa 1</Alert>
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
        text: 'O primeiro pedido de cada mesa abre a comanda. Os próximos entram na mesma.',
        visual: (
          <Screen title="Mesa 1" icon="tabs">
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
            <Alert title="Mesa 1" at={1.6}>Pediu a conta</Alert>
          </Stage>
        ),
      },
      {
        title: 'Receba em dois toques',
        text: 'Escolha Tudo, Metade, Por pessoas ou Outro valor, e toque em como a pessoa pagou. Em dinheiro, toque na nota que ela deu e o troco aparece.',
        visual: (
          <Screen title="Receber" icon="money">
            <div className="flex flex-wrap gap-2"><Tap at={0.3} soft>Metade</Tap><Pill at={0.6}>Tudo</Pill><Pill at={0.8}>Por pessoas</Pill></div>
            <Appear at={1.4} className="text-base font-semibold">Receber R$ 50,00 em:</Appear>
            <div className="flex flex-wrap gap-2"><Tap at={1.8}>Dinheiro</Tap><Pill at={2}>Cartão</Pill><Pill at={2.2}>Pix</Pill></div>
            <Row icon="money" label="Deu R$ 100,00" value="Troco R$ 50,00" at={2.8} strong />
          </Screen>
        ),
      },
      {
        title: 'Cada um paga a sua parte',
        text: 'Com mais de uma pessoa na mesa, a conta já vem separada por quem pediu. Em Dividir por pessoa você divide tudo por igual ou item por item, até o primeiro pagamento.',
        visual: (
          <Screen title="Dividir Mesa 1" icon="tabs">
            <Row icon="team" label="Ana" value="R$ 40,00" at={0.3} />
            <Row icon="team" label="Bia" value="R$ 60,00" at={0.7} />
            <Tap at={1.5}>Dividir por igual entre 2</Tap>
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
            <Row icon="check" label="Mesa 1" value="R$ 100,00" at={0.3} strong />
            <Tap at={1.2} soft>Reabrir</Tap>
          </Screen>
        ),
      },
    ],
  },
  {
    id: 'entregas', title: 'Delivery e entregas', summary: 'Do pedido pelo link até a porta, com o entregador no mapa.', icon: 'delivery',
    targets: [{ action: 'delivery.work', path: 'entregas', label: 'Entregas' }],
    scenes: [
      {
        title: 'O pedido chega pelo link',
        text: 'O cliente abre o link do delivery, escolhe, diz onde está e como paga. O pedido entra em Pedidos com a etiqueta Delivery.',
        visual: (
          <Stage>
            <Phone><Row icon="menu" label="Isca" value="1x" at={0.3} /><Row icon="pin" label="Onde estou" at={0.9} /><Tap at={1.6}>Enviar pedido</Tap></Phone>
            <Then at={2.4} />
            <Alert title="Pedido 12" at={2.8}>Delivery</Alert>
          </Stage>
        ),
      },
      {
        title: 'Ficou pronto, alguém leva',
        text: 'O pedido pronto aparece em Entregas. Toque em Eu levo, ou no nome do entregador.',
        visual: (
          <Screen title="Prontos para entrega" icon="check">
            <Row icon="pin" label="Pedido 12" value="Rua do Porto, 12" at={0.3} strong />
            <Tap at={1.2} icon="delivery">Eu levo</Tap>
          </Screen>
        ),
      },
      {
        title: 'O mapa acompanha',
        text: 'Quem leva permite a localização e deixa a tela de Entregas aberta, com o celular desbloqueado. O cliente e a equipe veem no mapa.',
        visual: (
          <Stage>
            <Phone><Pill at={0.3} tone="good">Localização ligada</Pill><Tap at={0.9} icon="pin" soft>Rota</Tap></Phone>
            <Then at={1.6} />
            <Phone><Pill at={2}>A 350 m</Pill><Row icon="delivery" label="A caminho" at={2.5} /></Phone>
          </Stage>
        ),
      },
      {
        title: 'Entregou, registre',
        text: 'Se já está pago, toque em Entregue. Se não, toque em como recebeu: Dinheiro, Cartão ou Pix. Não achou ninguém? Não consegui entregar.',
        visual: (
          <Screen title="A caminho" icon="delivery">
            <Appear at={0.3} className="text-base font-semibold">Entregue. Recebi R$ 48,00 em:</Appear>
            <div className="flex flex-wrap gap-2"><Tap at={0.9}>Dinheiro</Tap><Pill at={1.1}>Cartão</Pill><Pill at={1.3}>Pix</Pill></div>
            <Pill at={2.4} tone="good">Entregue</Pill>
          </Screen>
        ),
      },
    ],
  },
  {
    id: 'pdv', title: 'PDV e caixa', summary: 'Troco inicial, venda no balcão e conferência da gaveta.', icon: 'register',
    targets: [{ action: 'pdv.use', path: 'pdv', label: 'PDV' }],
    scenes: [
      {
        title: 'Abra o caixa',
        text: 'Em PDV, digite quanto há de troco na gaveta e toque em Abrir Caixa. Só um caixa fica aberto por vez.',
        visual: (
          <Screen title="PDV" icon="register">
            <Row icon="money" label="Troco inicial" value={<Typing at={0.8}>R$ 100,00</Typing>} at={0.3} />
            <Tap at={2.4}>Abrir Caixa</Tap>
          </Screen>
        ),
      },
      {
        title: 'Toque nos produtos',
        text: 'Cada toque põe um na venda. Em Para quem, escolha Balcão, Viagem ou a mesa.',
        visual: (
          <Screen title="Venda" icon="register">
            <Row icon="menu" label="Água de coco" value="2x" at={0.3} />
            <Row icon="menu" label="Isca de peixe" value="1x" at={0.9} />
            <Row icon="place" label="Para quem" value="Balcão" at={1.5} strong />
          </Screen>
        ),
      },
      {
        title: 'Receba e dê o troco',
        text: 'Escolha a forma de pagamento. Em Dinheiro, toque na nota que recebeu e o troco aparece. Depois, Finalizar.',
        visual: (
          <Screen title="Venda" icon="register">
            <Row icon="money" label="Recebido" value="R$ 50,00" at={0.3} />
            <Pill at={0.9} tone="warn">Troco: R$ 8,00</Pill>
            <Tap at={1.6}>Finalizar</Tap>
          </Screen>
        ),
      },
      {
        title: 'Pix e cartão: confira antes',
        text: 'No PDV o sistema só registra. Veja o Pix no seu banco ou o pagamento na maquininha antes de finalizar.',
        visual: (
          <Stage>
            <Row icon="phone" label="Pix caiu no banco" at={0.3} /><Then at={1} /><Tap at={1.4}>Finalizar</Tap>
          </Stage>
        ),
      },
      {
        title: 'Sangria e suprimento',
        text: 'Tirou dinheiro da gaveta? Registre em Sangria. Pôs mais troco? Em Suprimento. Assim a conta fecha.',
        visual: (
          <Screen title="Caixa" icon="register">
            <Row icon="money" label="Sangria, gelo" value="− R$ 30,00" at={0.3} />
            <Row icon="money" label="Suprimento, troco" value="+ R$ 50,00" at={1} />
          </Screen>
        ),
      },
      {
        title: 'Feche o dia',
        text: 'Em Fechar Caixa, conte o dinheiro da gaveta e digite. O sistema mostra na hora se sobra ou falta.',
        visual: (
          <Screen title="Fechar Caixa" icon="register">
            <Row icon="money" label="Esperado na gaveta" value="R$ 350,00" at={0.3} />
            <Row icon="money" label="Valor Contado" value={<Typing at={1}>R$ 350,00</Typing>} at={0.9} />
            <Pill at={2.8} tone="good">Bateu certinho</Pill>
          </Screen>
        ),
      },
    ],
  },
  {
    id: 'usuarios', title: 'Usuários', summary: 'Um login para cada pessoa, com a função certa.', icon: 'team',
    targets: [{ action: 'team.manage', path: 'usuarios', label: 'Usuários' }],
    scenes: [
      {
        title: 'Crie o login',
        text: 'Em Usuários, toque em Novo usuário. Basta um usuário e uma senha de 10 caracteres ou mais, sem e-mail.',
        visual: (
          <Screen title="Novo usuário" icon="team">
            <Row icon="team" label="Usuário" value={<Typing at={0.8}>joana</Typing>} at={0.3} />
            <Row icon="key" label="Senha" value={<Typing at={2.4}>••••••••••</Typing>} at={2} />
          </Screen>
        ),
      },
      {
        title: 'Escolha a função',
        text: 'Cada função vê só o que usa. Só o dono e o gerente abrem Usuários, e o gerente não mexe no dono nem em outro gerente.',
        visual: (
          <Screen title="Função" icon="team">
            <Row icon="orders" label="Garçom" value="Pedidos" at={0.3} />
            <Row icon="tabs" label="Caixa" value="PDV e comandas" at={0.8} />
            <Row icon="kitchen" label="Cozinha" value="Pedidos da cozinha" at={1.3} />
            <Row icon="delivery" label="Entregador" value="Só as entregas" at={1.8} />
          </Screen>
        ),
      },
      {
        title: 'Saiu ou esqueceu a senha?',
        text: 'Em Gerenciar, troque a função ou a senha, ou remova a pessoa. O histórico dela continua guardado.',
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
export function helpFor(viewer: Viewer) {
  return HELP_MODULES.flatMap((module) => {
    const target = module.targets.find((t) => sees(viewer, t.action))
    return target ? [{ module, target }] : []
  })
}

/** Só quem monta a casa recebe a ajuda sozinha: abrir no meio do serviço atrapalharia garçom, caixa e cozinha. */
export const getsWelcome = (role: MemberRole | null) => can(role, 'menu.manage')
