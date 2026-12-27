# SPEC: pagamentos-duplicados-mercado-pago

## Metadata

- Source: developer description via /plan; requisitos confirmados em `.spec/features/pagamentos-duplicados-mercado-pago/.handoff/requisitos-confirmados.md`; respostas (prevalecem) em `.handoff/clarifier-answers.md`; agendador em `.handoff/agendador-decisao.md`; fatos oficiais em `.handoff/fatos-oficiais-2.md`; decisões finais F1 a F8 em `.handoff/decisoes-finais.md`; refinamentos G1 a G5 em `.handoff/refinamentos-v1.3.md`; refinamentos H1 e H2 (escopo congelado) em `.handoff/refinamentos-v1.4.md`; refinamentos J1 a J4 (anteriores a K1) em `.handoff/refinamentos-v1.5.md`
- Service: PraiaOrder (repositório único)
- Tier: complete
- Version: 1.7
- K1 (prevalece sobre as decisões anteriores). Só dono ou gerente ativo da própria barraca pode autorizar e efetivar cancelamentos de venda, pedido, item ou Pix e estornos voluntários, totais ou parciais. Vale em mesa, PDV e entrega, com a chave em qualquer nível. Solicitar não concede autorização.
- Architecture references: `AGENTS.md`, `docs/agents/architecture.md`, `docs/agents/domain_rules.md`, `docs/agents/data_model.md`, `docs/agents/api_contracts.md`
- Init chain: inexistente
- Situação: NC-01 a NC-07, NC-09 a NC-11, NC-13 e NC-14 resolvidas; NC-08 e NC-12 são verificações técnicas e condições para produção. Ver "Decisões em aberto"

### K2 — Limites de autorização por data e caixa

K2 restringe K1 em todos os níveis e canais. O dono ativo da barraca pode autorizar fora dos limites internos do gerente, respeitando sempre a situação da operação, o saldo e as regras do provedor.

| Operação | Gerente da barraca | Quando exigir o dono |
| --- | --- | --- |
| Cancelar pedido, venda ou item | Só na data local da venda original | A partir do dia seguinte |
| Cancelar Pix pendente | Enquanto elegível em RF-25, mesmo após a virada do dia | Sem restrição extra de data para o Pix pendente |
| Autorizar ou registrar estorno voluntário, total ou parcial, inclusive anulação de recebimento | Só na data local do pagamento original e enquanto o caixa original estiver aberto | Outra data, caixa original fechado ou sem vínculo comprovado |

- Cancelar pedido não devolve dinheiro. Se a ação também desfizer um pagamento, exigir ambas as permissões. Pix pago segue a regra de estorno. Outro caixa aberto não substitui o original.
- Usar a data civil da barraca e o relógio do banco no momento da decisão, após adquirir as travas. Usar o fuso do estabelecimento, com América/São Paulo (`America/Sao_Paulo`) como padrão se não houver configuração. Nunca aceitar a data do navegador como prova. Se não houver prova do instante original necessário, restringir ao dono.
- Recusar ao gerente após fechamento mesmo se a tela foi aberta antes. Serializar com o fechamento do caixa e revalidar na confirmação. Sem permissão, nenhum efeito financeiro ou chamada externa de cancelamento.
- Toda autorização exige justificativa de 10 a 500 caracteres conforme RF-45, inclusive para o dono. Registrar identidade autenticada, papel, motivo, data e hora, barraca, operação, valor, caixa quando aplicável e resultado. Proibir alteração ou exclusão pelo app. Preservar exigências de evidência para devolução manual.
- Esta regra não impede conciliação de eventos externos confirmados nem transforma cancelamento em reembolso. O app não emite estorno no Mercado Pago. Se os limites não puderem ser aplicados no painel externo, reservar a execução externa ao dono.

Regras de arquitetura que esta SPEC segue:

- A decisão de negócio fica no banco. `route.ts` cuida de origem, sessão e resposta, e não decide regra de negócio (`docs/agents/architecture.md`, Layer responsibilities).
- Função `SECURITY DEFINER` confere papel e estabelecimento, ou a sessão do cliente, antes de ler ou gravar (`AGENTS.md`, Banco e acesso).
- Mudança de banco vai em migração nova, e a versão anterior do app continua funcionando (`AGENTS.md`, Banco e acesso).
- Função SQL redefinida vale pela última definição, por nome de arquivo (`docs/agents/domain_rules.md`, Overview).

## Context

O cliente paga a comanda pelo celular, por Pix ou cartão, na conta do Mercado Pago do próprio estabelecimento. O banco calcula o valor, o app cria a ordem no Mercado Pago e uma consulta posterior confirma o pagamento. Hoje algumas cobranças ficam sem resultado conhecido e deixam de proteger a comanda.

As evidências abaixo vêm da leitura do código. Nenhum teste foi executado; a Fase 1 faz a reprodução.

| Hipótese | Situação | Evidência |
| --- | --- | --- |
| H1. Cartão sem resposta fica sem conciliação e permite segunda cobrança | Confirmada por leitura | O resultado `unknown` deixa a cobrança em `creating`, sem número da ordem (`src/features/online-payment/charges.ts:69`). A conciliação só busca `pending` (`db/migrations/20261226000012_delivery.sql:496-505`). A trava vale só para outro cartão, da mesma sessão, por 10 min (`db/migrations/20261226000021_customer_pays.sql:105-108`) |
| H2. Cartão em análise permite Pix ou cartão de outro valor | Confirmada por leitura | Só há reaproveitamento com mesmo meio, mesmo valor e `pending` (`db/migrations/20261226000021_customer_pays.sql:119-121`). O valor em aberto da própria sessão não é descontado (linhas 112-114) |

Outros defeitos ligados ao mesmo problema:

| # | Defeito | Evidência |
| --- | --- | --- |
| D1 | A reserva de outra sessão deixa de contar após 10 min, mesmo sem resultado | `20261226000021_customer_pays.sql:112-114` |
| D2 | O recebimento pela equipe ignora cobranças online em aberto, em Comandas, na entrega concluída e na venda do PDV em mesa | `20261226000021_customer_pays.sql:67-68`; `20261226000012_delivery.sql:260-266`; `20261226000015_waiter_order_menu.sql:79-87` |
| D3 | Dois Pix simultâneos da mesma sessão geram duas cobranças: a primeira ainda está em `creating`, e o reaproveitamento só vê `pending` | `20261226000021_customer_pays.sql:119-127` |
| D4 | Cartão recusado após a análise só é encerrado 45 min depois de criado (30 do prazo + 15) | `20261225000006_card.sql:53-56` |
| D5 | Cartão com resposta `action_required` é tratado como recusa e deixa de ser consultado | `src/features/online-payment/mercado-pago.ts:104` |
| D6 | A recusa no reenvio encerra a cobrança, embora o primeiro envio tenha ficado sem resposta | `src/features/online-payment/charges.ts:53-55, 66-71` |
| D7 | A conta pode ser desconectada com cobrança incerta vencida. Reconectar com outra conta não confere cobranças em aberto | `20261225000006_card.sql:92`; `20261226000021_customer_pays.sql:14-30` |
| D8 | A divisão da conta destrava após 10 min com cobrança ainda sem resultado | `20261226000014_split_cancel_categories.sql:147-151` |
| D9 | A tela não mostra cobrança `creating` nem vencida, e a seta Voltar do cartão em análise reabre as opções | `20261226000021_customer_pays.sql:150-152`; `src/app/mesa/pay.tsx:103-109` |
| D10 | A conciliação depende de tela aberta. Não há cron nem webhook | `src/app/mesa/estado/route.ts`; `src/app/e/[establishmentId]/novidades/route.ts:15`; `vercel.json` |
| D11 | A conciliação usa a chave da primeira cobrança para todo o lote. Hoje o lote é de um estabelecimento só; um lote com vários misturaria chaves | `src/features/online-payment/charges.ts:84` |
| D12 | Estorno parcial e contestação são lidos como cobrança ainda aberta | `src/features/online-payment/mercado-pago.ts:119-121` |

Proteções que já existem e devem ser preservadas:

- A criação de cobrança trava a comanda (`20261226000021_customer_pays.sql:103`).
- A confirmação trava a comanda, registra uma vez só e aceita comanda fechada (`20261226000014_split_cancel_categories.sql:229-242`). `payments.charge_id` é único (`20261225000005_pix.sql:44`).
- Só vale como pago o que tem o mesmo id, a mesma referência e o mesmo valor (`src/features/online-payment/mercado-pago.ts:116-119`).

### Termos

- **Cobrança**: tentativa de pagamento online. **Pagamento**: valor registrado na comanda.
- **Não resolvida**: cobrança em criação, aguardando Pix, em análise ou incerta, com ou sem a marca de resolução manual.
- **Marca de resolução manual**: aviso de que o prazo de RF-17 venceu sem prova. Não é um estado: a cobrança continua "aguardando Pix", "em análise" ou "incerta".
- **Valor reservado**: soma das cobranças não resolvidas da comanda, de qualquer sessão, sem limite de idade.
- **Devolvido**: estornos confirmados pelo Mercado Pago e devoluções registradas à mão, sem contar a mesma devolução 2 vezes. **Pago líquido**: pago - devolvido.
- **Valor disponível**: o maior entre zero e total da comanda - pago líquido - reservado.
- **Prova de não cobrança**: uma destas evidências. Fim de prazo, busca vazia, HTTP 5xx, timeout e ausência de QR Code na tela não são prova.
  - A ordem foi encontrada no Mercado Pago, com id, referência e valor conferidos, em situação recusada, cancelada ou expirada.
  - O Mercado Pago respondeu 402 ao único envio feito.
  - O app registrou que encerrou a tentativa antes de enviar (valor mudou, conta desconectada ou erro anterior ao envio).
- **Parcela** (intenção de pagamento): registro persistente no banco de um valor que alguém quer pagar numa comanda. Tem identificador único, ligado ao estabelecimento e à comanda, e reúne todas as tentativas (cobranças) daquele valor. Não é a divisão da conta (`item_shares`), que continua como está.
- **Sessão vinculada**: a sessão que criou a parcela e as que se ligaram a ela por RF-46. Nome e WhatsApp não vinculam, não identificam e não autorizam nada.
- **Pendência financeira**: registro, ligado à comanda original, de valor não resolvido quando a mesa foi liberada, a entrega foi concluída por exceção, uma decisão foi revertida ou um estorno atingiu comanda encerrada.
- **Saldo por estorno**: parte do valor disponível que voltou a ser devida por causa de devolução. Não inclui a devolução que só reduziu excedente. Cancelamento de item abate primeiro este saldo.
- **Estorno, cancelamento de item e cortesia**: estorno devolve dinheiro e não muda consumo nem estoque. Cancelamento de item, que hoje o app faz pelo pedido inteiro, retira o consumo, devolve o estoque e não se aplica ao que já foi entregue (`docs/agents/domain_rules.md`). Cortesia é não cobrar por produto já consumido, mantendo consumo e estoque. Nesta feature ela existe só como classificação da baixa (RF-43); o abatimento no consumo fica fora (ver Scope Out).
- **Baixa**: encerramento, por dono ou gerente, de pendência que não será cobrada. Não é receita. Tem uma classificação: **prejuízo** (inadimplência ou perda) ou **cortesia** (decisão comercial de não cobrar). **Recuperação**: valor recebido depois da baixa.
- **Excedente**: pago líquido - valor já destinado com autorização do cliente - total da comanda, quando maior que zero.

## AS IS — Estado atual

```mermaid
flowchart LR
  Cliente["Cliente (mesa ou delivery)"] -->|"POST pagar"| Pagar["startPayment"]
  Equipe["Equipe"] -->|"recebe no local"| AddPay["add_payment"]
  Pagar --> Start["start_charge"]
  Start -->|"trava a comanda"| DB[("online_charges")]
  Pagar -->|"POST /v1/orders"| MP["Mercado Pago"]
  Pagar -->|"cartão sem resposta"| Creating["creating, sem mp_order_id"]
  Creating -.->|"nunca consultada"| Rec
  Telas["Telas abertas"] -->|"a cada consulta"| Rec["reconcile"]
  Rec -->|"claim_charges: só pending"| DB
  Rec -->|"GET /v1/orders/{id}"| MP
  Rec -->|"charge_paid"| Pay[("payments")]
  AddPay -->|"total menos pago"| Pay
  AddPay -.->|"ignora"| DB
```

As linhas tracejadas são as falhas: o cartão sem resposta fica em `creating` e nunca é consultado, e o recebimento pela equipe não vê as cobranças online. A conciliação só anda com alguma tela aberta.

## TO BE — Estado proposto

```mermaid
flowchart LR
  Cliente["Cliente (mesa ou delivery)"] -->|"POST pagar + key"| Pagar["startPayment (alterado)"]
  Equipe["Equipe"] -->|"recebe no local"| AddPay["add_payment (alterado)"]
  Pagar --> Start["start_charge (alterado)"]
  Cliente -->|"pede ajuda, sem efeito financeiro"| Gestao["Dono ou gerente da barraca"]
  Gestao -->|"autoriza cancelamento de Pix após validação no banco"| MP
  Start --> Parcela["Parcela persistente (nova)"]
  Parcela --> Reserva["Valor reservado (novo)"]
  AddPay --> Reserva
  Reserva -->|"trava a comanda"| DB[("online_charges (alterado)")]
  Pagar -->|"POST /v1/orders"| MP["Mercado Pago"]
  Telas["Telas abertas"] --> Rec["reconcile (alterado)"]
  Agendador["Agendamento global único (Vercel Schedules, 15 min)"] -->|"Bearer"| Cron["/mercado-pago/conciliar (novo)"]
  Cron -->|"complementar"| Rec
  Webhook["POST /mercado-pago/avisos (novo, última fase)"] -->|"principal"| Rec
  MP -->|"notificação assinada"| Webhook
  Autorizado -->|"conciliar agora"| Rec
  Rec -->|"só pendências elegíveis"| DB
  Rec -->|"por id ou por referência"| MP
  Rec -->|"charge_paid"| Pay[("payments")]
  AddPay --> Pay
  DB -->|"cada transição"| Hist[("Histórico (novo)")]
  DB -->|"prazo vencido sem prova"| Manual["Resolução manual (novo)"]
  Autorizado["Dono ou gerente"] --> Manual
  Autorizado --> Pend["Pendência financeira e excedente (novo)"]
  Manual --> DB
  Pay -->|"pago acima do total"| Pend
  Pend -->|"comanda original"| Hist
  DB --> Metricas["Métricas e alertas (novo)"]
  Pend --> Metricas
```

- `startPayment`, `start_charge`, a Parcela, `add_payment` e o Valor reservado realizam RF-01 a RF-08, RF-25, RF-26, RF-46 e CT-03.
- `reconcile` e `online_charges` realizam RF-09 a RF-16, RF-22, RF-36, RF-39, RF-40 e RF-42; o Histórico realiza RF-19.
- Resolução manual realiza RF-17, RF-18, RF-33, UI-04 e UI-05. Pendência financeira e excedente realizam RF-27 a RF-32, RF-43, RF-44 e UI-09. Todas as ações manuais gravam o registro de RF-45.
- A rota do agendador realiza RF-20 e CT-01; a do webhook realiza RF-21, RF-15, RF-35 e CT-02. Métricas e alertas realizam RF-37 e RF-38.

### Estado intermediário e ativação

O webhook é o mecanismo principal da arquitetura final, mas é a última fase. Até lá:

| Momento | Como as cobranças são conciliadas | Limitação |
| --- | --- | --- |
| Antes do agendador | Telas abertas e conciliação sob demanda | Sem ninguém usando o app, nada é consultado nem avisado |
| Com agendador, sem webhook | O anterior e o agendamento global | Sem tela aberta, o intervalo real pode chegar perto de 30 min no Hobby. Estorno e contestação de cobrança já aprovada não são detectados |
| Com webhook | Webhook; os demais cobrem falhas | Vale para contas conectadas por OAuth só se NC-08 for confirmada |

O bloqueio novo é controlado por uma chave no banco, por estabelecimento, com 3 níveis (condições em RF-41):

| Nível | O que passa a valer | O que ainda não protege |
| --- | --- | --- |
| `desligada` (inicial) | Regras atuais | Defeitos H1, H2, D1 a D3, D8 e D9 continuam |
| `online` (proteção mínima) | RF-01 a RF-05, RF-23, RF-25 e RF-26: nenhuma cobrança online nova sobre valor reservado | A equipe ainda pode receber valor reservado (D2). A decisão Q1 A não vale por inteiro; há só o aviso de UI-03 e UI-08 |
| `completa` | O anterior, RF-06 e RF-29: caixa, PDV e entrega também respeitam a reserva | Ver "Limites que esta feature não elimina" |

- No nível `online`, quem fica impedido de pagar pelo celular pode pagar à equipe pela regra atual. Por isso não há bloqueio permanente, mas esse pagamento pode repetir uma cobrança ainda não confirmada.
- As saídas não dependem do nível: conciliação, prazos, cancelamento de Pix, resolução manual, reversão, liberação de mesa e histórico funcionam em qualquer um, conforme cada fase é entregue.
- O código entre aparelhos (RF-46) é conveniência e não é condição de nenhum nível. Quando entregue, vale em `online` e `completa`.

## Estados do pagamento

### Estados e efeitos (R13)

| Estado | Significado | Reserva o valor | Consultado de novo | Saída |
| --- | --- | --- | --- | --- |
| Em criação | Registrada no banco, resultado do envio ainda não gravado | sim | sim | qualquer outro estado, por prova; incerto, se o envio terminar sem prova; não enviado |
| Aguardando Pix | Código gerado e ainda não pago | sim | sim | aprovado, recusado, cancelado, expirado, estornado, incerto ou decisão manual |
| Em análise | O Mercado Pago confirma que a ordem existe e está em processamento | sim | sim | aprovado, recusado, cancelado, expirado, estornado, incerto ou decisão manual "cobrado" |
| Incerto | Não se sabe se houve cobrança: sem resposta, erro sem prova ou situação desconhecida | sim | sim | qualquer outro estado, por prova; ou decisão manual |
| Aprovado | Crédito confirmado e pagamento registrado, ou "cobrado" por decisão manual | não (já conta como pago) | só com aviso pendente do webhook (RF-15) | estornado ou contestado; decisão manual pode ser revertida (RF-33) |
| Recusado | O Mercado Pago recusou | não | não | aprovado, se houver prova posterior |
| Cancelado | Ordem cancelada sem cobrança | não | não | aprovado, se houver prova posterior |
| Expirado | O Mercado Pago informa que a ordem expirou sem pagamento | não | não | aprovado, se houver prova posterior |
| Não enviado | O app encerrou a tentativa antes de enviar | não | não | nenhuma |
| Não cobrado (manual) | Decisão de dono ou gerente, com evidência | não | sim, por 30 dias (RF-40) | aprovado, por prova; ou reversão (RF-33) |
| Estornado, total ou parcial | Valor devolvido no Mercado Pago | não | só com aviso pendente | estorno maior ou contestado |
| Contestado: em andamento | O pagador contestou e não há resultado | não | só com aviso pendente | contestação concluída |
| Contestado: concluído | Resultado final, com perda definitiva ou valor mantido | não | só com aviso pendente | nenhuma |

- Aguardando Pix, em análise e incerto podem receber a marca de resolução manual (RF-17). Ela sai quando a cobrança é resolvida por prova ou por decisão, e não impede nenhuma das saídas da tabela. Cobrança já encerrada também a recebe no caso de contestação sem correspondência segura (RF-15); nesse caso, o estado não muda e nada volta a ser reservado.
- Queda do servidor entre gravar e enviar deixa a cobrança em criação. Após 60 s sem resultado gravado, ela é tratada como incerta.
- O prazo local do app nunca muda uma cobrança para expirado. Só o Mercado Pago informa expiração.

### Estados da pendência financeira e do excedente

| Registro | Estado | Saída |
| --- | --- | --- |
| Pendência | Aberta | recebida, por crédito ou recebimento (RF-27, RF-44); baixada como prejuízo ou como cortesia (RF-43) |
| Pendência | Recebida | aberta, só por reversão de decisão manual (RF-33) |
| Pendência | Baixada como prejuízo | recuperada, total ou parcial (RF-44); aberta, por reversão (RF-33) |
| Pendência | Baixada como cortesia | recuperada, só por crédito do Mercado Pago (RF-44); aberta, por reversão (RF-33) |
| Excedente | Aberto | devolvido; destinado com autorização do cliente (RF-32); extinto por consumo novo na comanda aberta (RF-31) |
| Excedente | Devolvido ou destinado | aberto, por reversão (RF-33) |

### Situação no Mercado Pago -> estado no app

Fonte das situações: [order-status](https://www.mercadopago.com.br/developers/pt/docs/checkout-api-orders/payment-management/status/order-status). A página não diz quais são finais: a coluna "Estado" é inferência desta SPEC.

| `status` | `status_detail` | Estado |
| --- | --- | --- |
| `created` | qualquer | Incerto |
| `processing` | `in_process` | Em análise |
| `action_required` | `waiting_payment`, `waiting_transfer` | Aguardando Pix, se for Pix; em análise, se for cartão |
| `action_required` | `waiting_capture`, `waiting_retry` | Em análise |
| `processed` | `accredited` | Aprovado |
| `processed` | `partially_refunded` | Estornado parcial. Se o pagamento ainda não existia, é registrado pelo valor original, e a parte devolvida entra como estorno (RF-15) |
| `failed` | `failed` | Recusado |
| `failed` | `expired` | Expirado |
| `canceled` | `canceled`, `canceled_transaction` | Cancelado. O segundo é a resposta da [API de cancelamento](https://www.mercadopago.com.br/developers/en/reference/online-payments/checkout-api/cancel-order/post) |
| `canceled` | `expired` | Expirado |
| `refunded` | qualquer | Estornado total |
| `charged_back` | `in_process` | Contestado: em andamento |
| `charged_back` | `settled`, `reimbursed` | Contestado: concluído. Qual deles é perda definitiva está em NC-12 |
| qualquer outro par | qualquer | Incerto, se a cobrança não estava resolvida. Se já estava aprovada, só registra no histórico e alerta |

### Resposta ao envio -> estado no app

| Resposta | Estado |
| --- | --- |
| 200 ou 201 com corpo válido | Pelo mapa acima |
| 200 ou 201 com corpo ilegível, timeout ou queda de conexão | Incerto |
| 402 no único envio | Recusado |
| 402 após outro envio sem resposta | Incerto (RF-13) |
| 409, 423, 429, 5xx | Incerto |
| 400, 401, 403, 404 e outros | Incerto. Só passa a recusado se a fase de transições confirmar na documentação oficial que aquele código prova que a ordem não foi criada |

## Scope

- **In**:
  - Cobranças Pix e cartão da mesa e do delivery.
  - Recebimento presencial em Comandas, na entrega concluída e na venda do PDV em mesa, quando concorre com cobrança online.
  - Conciliação por tela, periódica e por webhook.
  - Resolução manual, conciliação sob demanda, histórico e telas ligadas a esses fluxos.
  - Cancelamento de Pix em aberto pela API de Orders.
  - Pendência financeira de mesa e de entrega, excedente e registro da devolução feita fora do app.
  - Registro de estorno e contestação, com efeito nos relatórios financeiros.
  - Tratamento de cobranças legadas, métricas e alertas.
  - Testes e servidor de teste que imita o Mercado Pago.
- **Out**:
  - Emitir estorno pelo app. A devolução continua no Mercado Pago (`README.md`, Pagamentos e conciliação).
  - Trocar o provedor de pagamento, o OAuth ou o formulário de cartão.
  - Agendar a confirmação automática de pedidos e a limpeza de dados pessoais.
  - Detectar dois recebimentos presenciais feitos na maquininha fora do app.
  - Devolver automaticamente valores de comandas antigas cobradas em duplicidade. Elas são identificadas e seguem o fluxo de excedente (RF-36).
  - Guardar arquivos de comprovante. A referência da evidência é texto (RF-45).
  - Regra de comissão sobre inadimplência e verificação de WhatsApp.
  - Função completa de cortesia: abatimento no momento do consumo, permissões e limites próprios e relatório por produto ou custo. É tarefa futura independente, fora das fases desta feature. Aqui entra só a classificação "cortesia" na baixa de pendência (RF-43) e nos relatórios (RF-34).
  - Contratar planos da Vercel, do Neon ou de outro agendador.

## RIGID (Non-Negotiable)

### Functional Requirements

#### Reserva e bloqueio

- RF-01 [Ubiquitous]: O sistema deve somar no valor reservado toda cobrança não resolvida da comanda, de qualquer sessão e idade.
  - AC: com uma cobrança incerta criada há 11 min e outra há 24 h, as duas entram no valor reservado.
- RF-02 [Event-Driven]: Quando uma nova cobrança online for pedida, o sistema deve aceitá-la só se o valor couber no disponível, seja qual for a sessão, o aparelho ou o cliente.
  - AC: comanda de R$ 40,00 com R$ 40,00 incertos; outra sessão da mesma mesa pede Pix de R$ 0,01; nenhuma ordem é criada.
  - AC: a mesma pessoa lê o QR em outro navegador, recebe outra sessão e não consegue cobrar o valor já reservado.
  - AC: com total de R$ 40,00 e R$ 20,00 reservados, um pedido de R$ 40,00 responde `changed`, e a tela recebe o disponível de R$ 20,00 (UI-07).
- RF-03 [State-Driven]: Enquanto uma parcela tiver cobrança em criação, em análise ou incerta, com ou sem marca de resolução manual, o sistema deve recusar nova cobrança online de qualquer sessão vinculada a ela, na mesma comanda, por qualquer meio e valor.
  - AC: para cartão nos 3 estados, com e sem a marca, Pix de mesmo valor, Pix de outro valor, cartão de mesmo valor e cartão de outro valor não criam ordem.
  - AC: Pix incerto por timeout ou HTTP 500 no envio também não permite nova cobrança antes da conciliação.
- RF-04 [State-Driven]: Enquanto a sessão tiver Pix aguardando pagamento, o sistema deve devolver o mesmo código para novo pedido de Pix de mesmo valor.
  - AC: dois pedidos seguidos de Pix de mesmo valor deixam 1 ordem no Mercado Pago.
  - AC: pedido de cartão ou de Pix de outro valor segue RF-25 e não cria ordem antes de o Pix anterior estar encerrado por prova.
- RF-05 [Event-Driven]: Quando chegarem pedidos de pagamento simultâneos da mesma sessão ou de sessões vinculadas à mesma parcela, o sistema deve manter no máximo 1 cobrança não resolvida delas na comanda.
  - AC: 10 pedidos simultâneos (só Pix, só cartão e misturados) deixam no máximo 1 cobrança não resolvida e no máximo 1 ordem não encerrada no servidor de teste.
  - AC: o mesmo resultado vale com 2 sessões vinculadas à mesma parcela (RF-46).
  - AC: 10 pedidos online simultâneos de sessões não vinculadas, sem recebimento presencial no meio, nunca deixam pago líquido + reservado acima do total.
- RF-06 [Event-Driven]: Quando a equipe registrar um recebimento presencial, o sistema deve aceitar só até o valor disponível, sem exceção por papel. Isso vale para `add_payment` (verified at `db/migrations/20261226000021_customer_pays.sql:56`), para a entrega concluída (verified at `db/migrations/20261226000012_delivery.sql:232`) e para a venda do PDV em mesa (verified at `db/migrations/20261226000015_waiter_order_menu.sql:22`).
  - AC: este requisito vale só no nível `completa` (RF-41). No nível `online`, o recebimento segue a regra atual, com o aviso de UI-03 e UI-08.
  - AC: comanda de R$ 40,00 com R$ 30,00 reservados; recebimento presencial de R$ 10,00 é aceito nas vias aplicáveis.
  - AC: na mesma comanda, R$ 10,01 é recusado para dono, gerente, caixa e garçom, e nenhum pagamento é gravado. `add_payment` responde `bad`.
  - AC: venda do PDV em mesa com pagamento maior que o disponível é recusada inteira, com resposta própria; o app nunca registra menos do que o caixa informou.
  - AC: entrega com cobrança online não resolvida não registra pagamento presencial do valor reservado e segue RF-29.
- RF-07 [State-Driven]: Enquanto houver valor disponível, o sistema deve aceitar pagamentos de outras pessoas, online e presenciais, até esse valor.
  - AC: comanda de R$ 40,00 dividida em duas partes; uma parte está incerta; a outra pessoa paga R$ 20,00 e a comanda segue aberta com R$ 20,00 reservados.
  - AC: no nível `online`, o limite pelo disponível vale para pagamento online; o presencial continua aceito até total - pago.
  - Consequência no nível `completa`: se a cobrança incerta cobrir a comanda inteira, não há valor disponível até a prova, o cancelamento do Pix ou a resolução manual. A mesa pode ser liberada por RF-27.
- RF-08 [Event-Driven]: Quando o mesmo pedido de pagamento for repetido com a mesma `key`, na mesma sessão e comanda, o sistema deve devolver o resultado da cobrança original, sem criar outra.
  - AC: a mesma `key` com meio ou valor diferente responde `invalid`.
  - AC: depois de uma recusa definitiva, a tela usa `key` nova, e outro cartão pode ser tentado.
  - AC: cartão parcial aprovado cuja resposta não chegou ao navegador; a repetição com a mesma `key` devolve `ok` e deixa 1 ordem e 1 pagamento.
  - AC: a mesma `key` em outra sessão não devolve dados da cobrança original.
- RF-25 [Event-Driven]: Só dono ou gerente da barraca da cobrança pode confirmar o cancelamento de Pix em aberto. A permissão de receber não concede essa autoridade. A aplicação envia o cancelamento ao Mercado Pago apenas depois da autorização e só libera o valor após confirmação de cancelamento, expiração ou falha.
  - AC: validar sessão autenticada, papel ativo e vínculo do recurso à barraca no servidor e no banco antes de iniciar a operação. A identidade vem da sessão. Revalidar ao confirmar, inclusive após revogação de papel. Uma permissão vale para uma operação específica, sem aprovação reutilizável.
  - AC: cartão ou Pix de outro valor, pedido com Pix da mesma parcela em aberto, só cria ordem depois dessa confirmação.
  - AC: resposta `canceled` encerra o Pix e libera o valor para nova cobrança ou recebimento presencial.
  - AC: registrar em histórico protegido a barraca, operação, venda ou cobrança, solicitante quando conhecido, autorizador, horário, valor, situação anterior e posterior e resultado, inclusive falhas, sem credenciais ou dados do Pix.
  - AC: cliente (inclusive outro aparelho), garçom, caixa, entregador, cozinha, bar, sessão revogada e gestores de outra barraca não podem cancelar. A recusa não altera a venda, o saldo, o estoque ou a reserva e não aciona o provedor.
  - AC: cartão, em qualquer estado, não é cancelado por esta via. Pix incerto sem número da ordem só pode ser cancelado depois de encontrado.
  - AC: o app não cancela Pix sozinho por decurso de tempo.
  - AC: 409 `order_already_canceled` leva a uma consulta da ordem, e a liberação depende do resultado dela.
  - AC: 409 `cannot_cancel_order`, 404, timeout, 5xx ou resposta desconhecida mantêm a reserva, não criam ordem e deixam o Pix na conciliação.
  - AC: Pix pago durante o cancelamento entra na comanda 1 vez, e a nova cobrança não é criada.
  - AC: o cancelamento usa chave de idempotência própria, diferente da chave da criação.
- RF-26 [Ubiquitous]: O sistema deve ligar toda cobrança online a uma parcela persistente, com identificador único gerado pelo banco e vinculado ao estabelecimento e à comanda.
  - AC: a parcela e a reserva continuam existindo depois de recarregar a página, fechar o navegador, encerrar a sessão ou reiniciar o app.
  - AC: cada parcela tem no máximo 1 cobrança não resolvida, e cada sessão tem no máximo 1 parcela não resolvida por comanda, salvo as legadas de RF-36 e as criadas com a chave `desligada`; o banco garante os dois limites para cobrança criada nos níveis `online` e `completa`.
  - AC: com a chave `desligada`, a parcela é gravada, mas não recusa cobrança que a regra atual aceita. Ao subir o nível, as cobranças não resolvidas são mantidas e reservam valor; nova cobrança da sessão espera todas serem resolvidas.
  - AC: trocar só o meio de pagamento mantém a parcela; mudar o valor encerra a anterior, sem cobrança em aberto, e cria outra.
  - AC: 2 sessões não vinculadas têm parcelas diferentes e pagam ao mesmo tempo, até o disponível, mesmo com nome ou WhatsApp iguais.
  - AC: resolvida a parcela, a mesma sessão pode criar outra, para pagar mais uma parte ou a de outra pessoa.
  - AC: criar, pagar ou encerrar parcela não altera a divisão da conta, e o pagamento continua no nome da sessão que a criou.
  - AC: identificador de parcela de outra comanda ou estabelecimento é recusado, sem dizer se existe. Conhecer o identificador não dá acesso à parcela.
- RF-46 [Event-Driven]: Quando a sessão que criou a parcela pedir para continuar em outro aparelho, o sistema deve gerar um código de vínculo e ligar à parcela a sessão da mesma comanda que o apresentar.
  - AC: o código vem de gerador criptograficamente seguro, com 128 bits ou mais, vale 10 min e 1 uso; o banco guarda só o hash. O prazo é conferido pelo relógio do banco.
  - AC: o código tem um identificador, não secreto, e uma parte secreta com esses 128 bits. O identificador sozinho não vincula nem revela nada.
  - AC: usar o código, invalidá-lo e vincular a sessão ocorrem em 1 transação; se o vínculo falhar, só a contagem de tentativa é gravada.
  - AC: tentativa incorreta é a de sessão da mesma comanda, com identificador de código válido e parte secreta errada. A 5ª invalida o código; a parte correta apresentada depois recebe `invalid` e não vincula.
  - AC (concorrência): 10 tentativas incorretas simultâneas, de sessões diferentes, deixam exatamente 5 contadas e o código inválido. A tentativa correta que disputa com a 5ª incorreta vincula ou recebe `invalid`, nunca as duas coisas.
  - AC: cada parcela tem até 15 tentativas incorretas em 10 min, somando todos os seus códigos. No limite, o código em vigor é invalidado, e a geração de outro responde `too_many` até a janela passar.
  - AC: tentativa com identificador desconhecido, vencido, usado ou de outra comanda conta só no limite da sessão.
  - AC: só a sessão que criou a parcela gera código. O novo começa com 0 erros, mas não zera os limites da sessão nem da parcela.
  - AC (concorrência): 2 sessões que apresentam o mesmo código ao mesmo tempo deixam exatamente 1 vínculo; a outra recebe `invalid`. O resultado se repete em 100 execuções.
  - AC: gerar outro código invalida o anterior; 2 gerações simultâneas deixam 1 código válido.
  - AC: cada sessão tem até 10 tentativas em 10 min; com 11 simultâneas, no máximo 10 são avaliadas, e a excedente recebe `too_many`, mesmo com código correto.
  - AC: os limites por sessão e por parcela são parâmetros alteráveis em um só lugar; o de 5 por código é fixo.
  - AC: código errado, vencido, usado, invalidado por erros, de outra comanda ou de outro estabelecimento recebe a mesma resposta genérica.
  - AC: a sessão vinculada vê só valor, meio, situação e código Pix daquela parcela; não vê nome, WhatsApp, pedidos ou outras parcelas de quem a criou.
  - AC: nome e WhatsApp iguais não vinculam sessões.
  - AC: sessão que já tem parcela própria não resolvida na comanda não pode se vincular a outra.
  - AC: sem o código, o segundo aparelho é tratado como outra pessoa e só paga até o disponível.

#### Conciliação e transições

- RF-09 [Event-Driven]: Quando o envio de uma cobrança terminar sem prova do resultado, o sistema deve marcá-la como incerta e incluí-la na conciliação, mesmo sem número da ordem. Vale para Pix e cartão, conforme "Resposta ao envio -> estado no app".
  - AC: para cada linha da tabela que resulta em incerto, a cobrança reserva o valor e é buscada na conciliação seguinte.
  - AC: tentativa encerrada antes do envio fica "não enviada" e permite nova cobrança na hora.
- RF-10 [Conditional]: Se a cobrança não tiver número da ordem, o sistema deve buscá-la no Mercado Pago pela referência externa e aceitar só ordem com referência e valor iguais.
  - AC: cartão sem resposta e cobrado entra na comanda 1 vez na primeira conciliação que encontra a ordem, com o valor original.
  - AC: ordem com referência ou valor diferente não altera a cobrança.
  - AC: duas ordens com a mesma referência, sem as duas aprovadas, marcam a cobrança para resolução manual, e as duas ficam no histórico.
  - AC: se as duas estiverem aprovadas, 1 pagamento é registrado, e a segunda gera excedente pelo valor dela (RF-31) e alerta de duplicidade (RF-38).
  - AC: Pix encontrado em aberto passa a aguardando Pix. Se a resposta não trouxer o código, a tela informa isso, e o cliente é orientado a chamar o dono ou gerente (RF-25).
- RF-11 [Unwanted]: Se a busca não trouxer resultado, o sistema não deve concluir que não houve cobrança.
  - AC: após várias buscas vazias, antes e depois do prazo de RF-17, a cobrança segue incerta e reservada; só a marca de resolução manual muda.
- RF-12 [Event-Driven]: Quando houver prova de não cobrança, o sistema deve encerrar a cobrança e liberar o valor na mesma conciliação.
  - AC: cartão em análise que passa a `failed` libera nova tentativa na primeira conciliação, sem esperar os 45 min atuais.
  - AC: ordem encontrada como `canceled` ou expirada também libera, inclusive com a marca de resolução manual.
- RF-13 [Unwanted]: Se o cartão tiver sido reenviado após um envio sem resposta, o sistema não deve tratar a recusa do reenvio como prova de não cobrança.
  - AC: primeiro envio sem resposta e cobrado, segundo envio com 402: a cobrança fica incerta e depois entra na comanda 1 vez.
- RF-14 [Event-Driven]: Quando o Mercado Pago confirmar o crédito, o sistema deve registrar exatamente 1 pagamento, em qualquer estado anterior da cobrança e mesmo com a comanda fechada.
  - AC: confirmações repetidas, simultâneas e tardias, inclusive após recusado, expirado ou "não cobrado" manual, deixam 1 pagamento.
  - AC: aviso antigo de recusa, análise ou cancelamento recebido após a aprovação não altera a cobrança nem o pagamento.
  - AC: crédito que leva o pago acima do total é registrado inteiro e gera excedente (RF-31).
- RF-15 [Event-Driven]: Quando o Mercado Pago informar estorno total, estorno parcial ou contestação, o sistema deve registrar tipo, valor e data ligados ao pagamento original, sem apagá-lo, e avisar dono e gerente.
  - AC: `refunded` e `processed`/`partially_refunded` geram 1 registro cada, mesmo com aviso repetido, e o pagamento original continua existindo.
  - AC (estorno total, comanda aberta): total de R$ 40,00 e R$ 20,00 pagos; estorno de R$ 20,00 deixa R$ 40,00 a pagar.
  - AC (estorno parcial, comanda aberta): no mesmo caso, estorno de R$ 5,00 deixa R$ 25,00 a pagar, e a parte devida de quem pagou aumenta R$ 5,00.
  - AC (consumo cancelado, comanda aberta): total de R$ 40,00 com R$ 30,00 pagos; cancelar R$ 20,00 e estornar R$ 10,00 deixa R$ 0,00 a pagar, em qualquer ordem dos dois eventos.
  - AC: o valor que volta a ser devido aparece como saldo por estorno, em separado do consumo não pago. O app não cria cobrança nem envia pedido de pagamento por causa dele.
  - AC: estorno não altera itens, consumo nem estoque da comanda.
  - AC: dono ou gerente encerra sem cobrar o saldo por estorno por RF-27 e RF-43, sem cancelar item.
  - AC (estorno total, comanda encerrada): a comanda não reabre, e o valor do consumo que ficou sem pagamento vira pendência financeira.
  - AC (estorno parcial, comanda encerrada): a comanda não reabre; só a parte que passar do excedente vira pendência.
  - AC: contestação em andamento não muda o saldo nem cria pendência. Estorno parcial sem valor confirmado também não, até o valor ser conferido (NC-12), e gera alerta.
  - AC: ordem encontrada já `refunded` sem pagamento registrado encerra a cobrança como estornada, libera o valor e não cria pagamento.
  - AC (contestação sem pagamento registrado): o app consulta a ordem no Mercado Pago com a chave da conta que gerou a cobrança. A correspondência só é segura se todos conferirem: estabelecimento, conta recebedora, valor original, número da ordem (se já gravado) e referência externa igual à da cobrança. Dado ausente conta como não conferido.
  - AC (correspondência segura): 1 pagamento, com o valor original e a data de aprovação, e 1 contestação ligada a ele são gravados na mesma transação. O pagamento segue RF-14, sem reabrir comanda, e pode gerar excedente.
  - AC (valor divergente): cobrança de R$ 40,00 e ordem contestada de R$ 45,00 não geram pagamento.
  - AC (conta divergente): ordem de outra conta recebedora, ou cobrança de outro estabelecimento, não gera pagamento nem revela dados do outro.
  - AC (aviso repetido): o mesmo aviso 3 vezes, ou ao mesmo tempo que o agendador e uma tela, deixa 1 pagamento e 1 contestação.
  - AC (sem correspondência): divergência ou dado ausente em cobrança conhecida não cria pagamento nem receita. A cobrança recebe a marca de resolução manual com o motivo, e dono e gerente são avisados. Se não estava resolvida, continua reservada. A saída é prova posterior ou RF-18.
  - AC (cobrança desconhecida): aviso autêntico sem cobrança correspondente não muda nada em nenhum estabelecimento; fica gravado e entra na contagem do painel da plataforma, sem valor.
  - AC: falha de consulta (RF-16) não é falta de correspondência: tenta-se de novo.
  - AC: antes da fase que implementa este requisito, a conciliação que encontrar estorno parcial ou contestação mantém a cobrança não resolvida e reservada, com a marca de resolução manual. Ela não aprova nem libera.
  - AC: aviso de cobrança aprovada que falhar na consulta fica pendente e é consultado de novo; as demais cobranças aprovadas não entram no lote.
  - Limitação: antes da fase do webhook, estorno e contestação de cobrança aprovada não são detectados.
- RF-16 [Unwanted]: Se o Mercado Pago estiver indisponível, o sistema deve manter o estado e a reserva e tentar de novo depois, respeitando `Retry-After` quando houver.
  - AC: 500, timeout e 429 durante a consulta não encerram, não aprovam e não liberam cobrança; a consulta seguinte ao retorno do serviço resolve.
  - AC: com `Retry-After: N`, a mesma cobrança não é consultada antes de N segundos.

#### Prazo e resolução manual

- RF-17 [Event-Driven]: Quando o prazo de escalonamento de uma cobrança sem prova vencer, o sistema deve marcá-la para resolução manual e manter a reserva.

  | Cobrança | Prazo |
  | --- | --- |
  | Pix, aguardando ou incerto | 5 min após o vencimento do Pix |
  | Cartão incerto ou em criação | 5 min após a criação da cobrança |
  | Cartão em análise | 30 min após a criação da cobrança |

  - AC: nenhum vencimento de prazo, sozinho, libera valor ou muda a cobrança para recusado, cancelado, expirado ou não cobrado.
  - AC: o prazo é calculado no banco a cada leitura; vale sem agendador, sem resposta do Mercado Pago e sem chave de acesso válida.
  - AC: nova consulta não reinicia o prazo; cartão incerto que passa a em análise usa o limite de 30 min.
  - Limitação: a opção de resolver aparece na leitura seguinte ao prazo. Aviso ativo, sem tela aberta, depende do agendador ou do webhook e pode atrasar conforme a frequência deles.
- RF-18 [Event-Driven]: Quando dono ou gerente resolver uma cobrança marcada, o sistema deve exigir decisão ("cobrado" ou "não cobrado"), justificativa e referência da evidência, e gravar o registro de RF-45.
  - AC: antes de decidir, o app consulta o Mercado Pago; se vier prova, vale a prova e a decisão responde `stale`.
  - AC: "não cobrado" é recusado pelo banco enquanto a última situação confirmada pelo Mercado Pago for em análise, mesmo que a consulta atual falhe.
  - AC: "não cobrado" para Pix ainda aberto só é aceito depois de uma tentativa de cancelamento da ordem com resultado gravado.
  - AC: a decisão funciona com a comanda aberta ou fechada e não a reabre.
  - AC: "não cobrado" libera o valor; "cobrado" registra 1 pagamento ligado à cobrança.
  - AC: caixa, garçom, cozinha, bar, entregador, usuário de outro estabelecimento, justificativa vazia e evidência vazia são recusados pelo banco.
  - AC: duas decisões simultâneas deixam 1 decisão válida; a segunda recebe `stale`.
  - AC: crédito confirmado depois de "não cobrado" é registrado (RF-14) e avisado à equipe.
- RF-45 [Ubiquitous]: O sistema deve gravar, em toda resolução manual, responsável, motivo, referência da evidência, data, horário e valores anteriores e posteriores. Vale para decisão de cobrança (RF-18), reversão (RF-33), baixa (RF-43), recuperação presencial (RF-44) e desfecho de excedente (RF-32). Liberar mesa, autorizar entrega e cancelar Pix pendente dispensam evidência. A justificativa é obrigatória.
  - AC: os valores anteriores e posteriores incluem total, pago, devolvido, reservado, disponível, pendente, prejuízo, cortesia e excedente da comanda, lidos na mesma transação da ação.
  - AC: motivo e referência da evidência são textos de 10 a 500 caracteres; sequência com formato de número de cartão, CPF ou CNPJ é recusada.
  - AC: sem qualquer um dos campos, a ação é recusada inteira pelo banco; o registro não pode ser alterado nem apagado pelo app.
  - AC: liberar mesa (RF-27), autorizar entrega (RF-29) e cancelar Pix (RF-25) gravam os mesmos valores, responsável e horário; nas três, a justificativa é obrigatória, e a evidência é opcional: sem ela a ação é aceita, e o registro mostra "sem evidência"; se informada, segue o mesmo formato.
- RF-33 [Event-Driven]: Quando dono ou gerente reverter uma decisão manual, o sistema deve exigir motivo e referência da evidência e desfazer só o efeito daquela decisão. Se for decisão de cobrança, deve devolvê-la à conciliação, com a marca de resolução manual.
  - AC: reverter baixa reabre a pendência pelo valor ainda não recuperado; reverter desfecho de excedente reabre o excedente. O registro original permanece.
  - AC: reverter "cobrado" anula o pagamento criado pela decisão, sem apagá-lo, e volta a reservar o valor.
  - AC: reverter "não cobrado" volta a reservar o valor. Se ele já tiver sido pago de outra forma, o disponível fica em zero e nada é cobrado de novo.
  - AC: crédito já confirmado pelo Mercado Pago não pode ser revertido.
  - AC: crédito confirmado depois da reversão de "cobrado" deixa exatamente 1 pagamento válido.
  - AC: em comanda fechada, a reversão não a reabre e cria pendência financeira.
- RF-40 [State-Driven]: Enquanto não passarem 30 dias de uma decisão "não cobrado", o sistema deve continuar consultando a cobrança, com intervalos progressivos.
  - AC: crédito encontrado no 29º dia é registrado 1 vez e avisado a dono e gerente.
  - AC: depois dos 30 dias, a cobrança sai do lote, mas um aviso autêntico do webhook ainda é aceito e registrado.
- RF-42 [Event-Driven]: Quando dono ou gerente pedir "conciliar agora", o sistema deve consultar as pendências elegíveis do próprio estabelecimento, ou só a cobrança escolhida, sem esperar o agendador.
  - AC: papel e estabelecimento são conferidos no banco; outro papel recebe `forbidden`, e cobrança de outro estabelecimento não é consultada nem revelada.
  - AC: o pedido ignora o intervalo progressivo, mas respeita os 6 s mínimos por cobrança e o `Retry-After`; toques repetidos não geram consultas extras.
  - AC: a consulta roda no próprio app e nunca dispara o agendamento da Vercel, cujas execuções manuais contam no limite mensal.
  - AC: pedido simultâneo ao agendador, a uma tela ou ao webhook deixa no máximo 1 pagamento e 1 registro por transição.
  - AC: o resultado informa quantas foram consultadas, resolvidas e quantas falharam; falha não muda estado nem reserva.

#### Pendência financeira e excedente

- RF-27 [Event-Driven]: Quando dono ou gerente liberar uma mesa cuja comanda tem cobrança não resolvida ou saldo por estorno, e nenhum outro valor disponível, o sistema deve exigir justificativa, encerrar a comanda com pendência financeira e liberar a mesa.
  - AC: a comanda original guarda valor pendente, cobranças, responsável, data, horário e justificativa.
  - AC: a cobrança segue não resolvida e em conciliação; crédito posterior entra na comanda original, sem reabri-la, e encerra a pendência.
  - AC: outros papéis e justificativa vazia são recusados pelo banco.
  - AC: com valor disponível além do saldo por estorno, a liberação é recusada; esse valor é recebido normalmente.
  - AC: comanda de R$ 40,00 paga e estornada em R$ 10,00 pode ser liberada com pendência de R$ 10,00, mesmo sem cobrança não resolvida; itens, consumo e estoque não mudam.
  - AC: se for provado que ninguém pagou, a pendência continua aberta até recebimento (RF-44) ou baixa (RF-43).
- RF-28 [Unwanted]: Se a mesa tiver sido liberada com pendência, o sistema não deve levar pedido, sessão, cobrança, reserva ou pendência da comanda anterior para a próxima ocupação.
  - AC: o próximo pedido na mesa abre outra comanda, com total, pago e reservado sem nada da anterior.
  - AC: as sessões da ocupação anterior não veem nem pagam a comanda nova; a sessão nova não vê a anterior.
  - AC: crédito tardio da comanda anterior não altera a comanda nova.
- RF-29 [State-Driven]: Enquanto o pagamento online de uma entrega não estiver resolvido, o sistema não deve concluí-la, salvo autorização de dono ou gerente com justificativa.
  - AC: este requisito vale só no nível `completa` (RF-41). No nível `online`, `done` segue a regra atual, e Entregas mostra o aviso de UI-08; a saída é cancelar o Pix, conciliar agora ou resolver a cobrança.
  - AC: `delivery_step('done')` com cobrança não resolvida responde `pending_online` e não grava pagamento nem entrega.
  - AC: a tela do entregador mostra "Pagamento online em confirmação. Não cobre de novo", sem formas de recebimento para o valor reservado e sem opção de cancelar o Pix. Ela orienta a pedir ajuda a dono ou gerente.
  - AC: com saldo por estorno na entrega, a tela mostra o valor em separado e orienta o entregador a falar com dono ou gerente antes de cobrar; eles podem autorizar a entrega com pendência nesse valor.
  - AC: com autorização, a entrega é concluída com pendência financeira na comanda original, e autor, data, horário e justificativa ficam registrados.
  - AC: entrega sem cobrança online não resolvida e sem saldo por estorno continua recebendo na porta como hoje.
- RF-30 [Event-Driven]: Só dono ou gerente da própria barraca pode efetivar cancelamento de venda, pedido ou item e autorizar estorno voluntário. Recalcular total e disponível após cancelamento ou retirada da taxa de serviço, mantendo as permissões da taxa. Registrar excedente quando o pago superar o total.
  - AC: todos os caminhos que anulam venda ou pagamento passam pela mesma autorização de RF-25, incluindo aprovação de solicitação, rejeição que anula venda e anulação de recebimento. Solicitações sem aprovação não mudam consumo, estoque, pagamento nem reserva. Cada decisão financeira tem auditoria conforme RF-25.
  - AC: estorno voluntário no Mercado Pago continua externo. O responsável restringe os acessos externos antes de operar. Registrar devolução manual no app exige dono ou gerente elegível por K2. Conciliar uma devolução já confirmada ou uma contestação externa independe de aprovação e não inicia outra devolução.
  - AC: comanda de R$ 40,00 com cartão de R$ 40,00 em análise; cancelar R$ 15,00 é aceito, o disponível fica em zero, e a aprovação posterior gera excedente de R$ 15,00.
  - AC: antes de confirmar o cancelamento, o dono ou gerente vê que pode haver valor a devolver.
  - AC: cancelamento simultâneo a nova cobrança ou recebimento termina com total, pago e reservado coerentes.
  - AC: retirar a taxa quando o pago já passaria do novo total continua recusado, como hoje.
- RF-31 [Event-Driven]: Quando o pago, menos o devolvido e o já destinado, passar do total da comanda, ou houver uma segunda ordem aprovada para a mesma cobrança, o sistema deve registrar o excedente em separado do pagamento e do faturamento, com pendência, e alertar dono e gerente.
  - AC: comanda de R$ 40,00 recebida em dinheiro após "não cobrado"; o cartão de R$ 40,00 é confirmado depois; o app mostra excedente de R$ 40,00 e 1 pendência.
  - AC: o app nunca converte excedente em gorjeta, taxa de serviço, comissão ou crédito por conta própria.
  - AC: confirmação repetida não cria segunda pendência; consumo novo na comanda aberta reduz o excedente, com registro no histórico.
- RF-32 [Event-Driven]: Quando dono ou gerente resolver um excedente, respeitando K2 para devolução, o sistema deve aceitar só "devolvido" ou "destinado com autorização expressa do cliente", gravar o registro de RF-45 e manter aberto o valor que restar.
  - AC: "devolvido" exige valor, meio, data e referência da evidência; devolução parcial mantém a pendência do restante.
  - AC: "destinado" exige destinação, valor, como o cliente autorizou, data da autorização e referência da evidência. Sem qualquer um deles, o banco recusa.
  - AC: a autorização vale só para o valor e a destinação descritos; o restante continua pendente.
  - AC: nome ou WhatsApp cadastrado na sessão não conta como autorização, e a tela diz isso.
  - AC: nenhuma destinação, inclusive gorjeta, vem sugerida ou marcada. O valor destinado aparece em separado no relatório e não entra na comissão.
  - AC: não existe opção de reter o valor sem autorização, para nenhum papel.
  - AC: estorno confirmado pelo Mercado Pago reduz o excedente automaticamente, sem contar 2 vezes a devolução já registrada à mão.
- RF-43 [Event-Driven]: Quando dono ou gerente baixar uma pendência, o sistema deve exigir classificação ("prejuízo" ou "cortesia"), motivo e referência da evidência, gravar o registro de RF-45 e encerrar a pendência sem registrar pagamento.
  - AC: a baixa só é aceita sem cobrança não resolvida na comanda; cobrança incerta precisa antes da decisão de RF-18.
  - AC: a comanda continua encerrada, o pago não muda, e o valor aparece na classificação escolhida, nunca como recebido.
  - AC: sem classificação, ou com outra, o banco recusa. O app não sugere nem deduz a classificação.
  - AC: a classificação gravada não pode ser alterada. Para corrigi-la, reverte-se a baixa (RF-33) e faz-se outra; as 3 ações ficam no histórico.
  - AC: outro papel, outro estabelecimento e pendência já encerrada são recusados pelo banco; 2 baixas simultâneas deixam 1.
  - AC: a baixa não vale para comanda aberta nem para saldo que nunca virou pendência. Saldo por estorno em comanda aberta vira pendência primeiro, por RF-27 ou RF-29.
  - AC: a baixa não altera itens, consumo, estoque nem custo.
  - AC: a comissão é calculada como hoje, antes e depois da baixa: a comanda encerrada conta igual (verified at `db/migrations/20261226000022_commission_billing.sql:33`).
- RF-44 [Event-Driven]: Quando entrar dinheiro de uma pendência aberta ou baixada, o sistema deve registrar 1 pagamento na comanda original, sem reabri-la, e reduzir a pendência ou o valor baixado, na classificação original, no mesmo valor.
  - AC: crédito tardio do Mercado Pago após a baixa entra 1 vez, é marcado como recuperação e avisa dono e gerente. Isso vale nos 30 dias de RF-40 e, depois deles, por aviso autêntico do webhook.
  - AC: recebimento presencial de pendência é registrado só por dono ou gerente, até o valor em aberto ou baixado como prejuízo, e só sem cobrança não resolvida na comanda.
  - AC: valor baixado como cortesia não aceita recebimento presencial, a menos que a baixa seja revertida antes. Crédito tardio do Mercado Pago é registrado mesmo assim e reduz a cortesia, não o prejuízo.
  - AC: prejuízo de R$ 40,00 com recuperação de R$ 15,00 mostra R$ 25,00 de prejuízo líquido.
  - AC: crédito tardio depois de recuperação presencial do mesmo valor vira excedente (RF-31).
  - AC: a recuperação entra como recebida na data do recebimento, sem data retroativa. No crédito do Mercado Pago, é a data de aprovação informada por ele. A baixa original não é alterada nem apagada.
  - AC (sem duplicidade): baixa de R$ 40,00 em março e recuperação de R$ 40,00 em abril mostram, em março, prejuízo de R$ 40,00 e recebido de R$ 0,00; em abril, recebido de R$ 40,00, identificado como recuperação. Nos 2 meses juntos, recebido de R$ 40,00, prejuízo líquido de R$ 0,00 e a venda contada 1 vez.
  - AC (sem duplicidade): o mesmo crédito informado ao mesmo tempo por webhook, agendador e tela gera 1 pagamento e 1 recuperação.
  - AC (sem duplicidade): 2 recuperações presenciais simultâneas nunca somam mais que o valor em aberto; a que passar é recusada.

#### Histórico, disparo e isolamento

- RF-19 [Event-Driven]: Quando uma cobrança mudar de estado, o sistema deve gravar no histórico estado anterior, novo estado, origem (envio, tela, agendador, webhook, sob demanda, manual ou legado), motivo, data, horário e autor, se houver. Marca de resolução manual, pendência, excedente e reversão também são registrados.
  - AC: cada transição gera 1 registro; consulta que não muda o estado não gera registro.
  - AC: o app não altera nem apaga registros do histórico.
  - AC: o histórico não contém token de cartão, documento do pagador, chave de acesso, código Pix nem o corpo bruto da resposta.
- RF-20 [Event-Driven]: Quando a conciliação periódica rodar, o sistema deve tratar em lotes só as pendências elegíveis de todos os estabelecimentos, inclusive suspensos, sem tela aberta, usando para cada uma a chave do próprio estabelecimento. São elegíveis: não resolvidas, "não cobrado" há até 30 dias, avisos pendentes do webhook e legadas de RF-36, com intervalo de RF-39 vencido.
  - AC: existe 1 único agendamento global; criar um estabelecimento não cria agendamento.
  - AC: uma execução que começa com outra em andamento termina sem consultar o Mercado Pago; se a anterior cair, a trava vence sozinha e a execução seguinte trabalha.
  - AC: execução repetida com o mesmo `ce-id` não refaz o lote; sem esse cabeçalho, a trava e a idempotência bastam.
  - AC: cobranças de 2 estabelecimentos no mesmo lote são consultadas cada uma com a sua chave.
  - AC: a falha de um estabelecimento não impede os outros; execuções sobrepostas não duplicam pagamento; uma execução perdida é compensada pela seguinte.
  - AC: a execução tem limite explícito de cobranças e de tempo; o restante fica para a próxima, começando pelas consultadas há mais tempo, e um estabelecimento com muitas pendências não impede os outros de serem atendidos.
  - AC: sem pendência elegível, a execução não chama o Mercado Pago.
- RF-39 [Ubiquitous]: O sistema deve espaçar as consultas automáticas de cada cobrança com intervalos progressivos, e a frequência do agendador deve mudar por configuração, sem mudar a lógica de conciliação.
  - AC: o intervalo mínimo é o maior entre 6 s, 1/50 da idade da cobrança e o `Retry-After` recebido; sem `Retry-After`, ele nunca diminui com a idade.
  - AC: execuções a cada 5 min, 15 min ou 24 h processam as mesmas pendências sem duplicar efeito.
  - AC: trocar de agendador exige só apontá-lo para CT-01 com o segredo.
- RF-21 [Event-Driven]: Quando chegar uma notificação do Mercado Pago, o sistema deve conferir a autenticidade, localizar a cobrança, consultar a ordem na API e só então mudar o estado.
  - AC: assinatura ausente ou inválida não gera consulta ao Mercado Pago nem registro individual: evento, corpo, identificadores, IP e assinatura não são gravados no banco nem em log.
  - AC: a única gravação permitida nesse caso é um contador agregado por janela de 1 h, para toda a plataforma, com no máximo 60 gravações por janela. Atingido o teto, a contagem aparece como mínima ("ou mais").
  - AC: 1.000 avisos inválidos na mesma janela respondem 401 e deixam 1 linha de contador e até 60 gravações. O log também tem volume limitado e leva só código e contagem.
  - AC: notificação repetida ou fora de ordem produz o mesmo resultado de uma única consulta atual.
  - AC: o estado informado no corpo nunca é usado como prova.
  - AC: a notificação autêntica é gravada antes da resposta 200; se a consulta falhar, ela fica pendente e entra no lote (RF-20).
  - AC: cobrança e conta do Mercado Pago de estabelecimentos diferentes não produzem efeito.
- RF-22 [Unwanted]: Se houver cobrança não resolvida, "não cobrado" em acompanhamento (RF-40) ou legada em verificação (RF-36), o sistema não deve permitir desconectar a conta nem conectar outra conta do Mercado Pago sem garantia de que a conciliação continua com a conta que gerou a cobrança.
  - AC: a desconexão responde `pix_open` (verified at `db/migrations/20261225000006_card.sql:93`), inclusive com cobrança vencida.
  - AC: a conexão de conta com outro `mp_user_id` também responde `pix_open`, e a conta atual permanece.
  - AC: cada cobrança guarda a conta que a gerou e nunca é consultada com a chave de outra.
  - AC: se a chave deixar de ser aceita, a cobrança continua reservada, segue RF-17 e gera alerta (RF-38).
  - AC: reconectar a mesma conta continua permitido.
- RF-23 [State-Driven]: Enquanto houver cobrança não resolvida na comanda, o sistema deve manter a divisão da conta travada.
  - AC: com cobrança incerta há 11 min, dividir por igual ou por item responde `locked`.
- RF-24 [Unwanted]: Se uma consulta, confirmação ou resolução envolver cobrança de outro estabelecimento, o sistema não deve ler, alterar nem revelar dados dela.
  - AC: testes com 2 estabelecimentos cobrem tela, agendador, conciliação sob demanda, webhook, parcela, código de vínculo, cancelamento de Pix, resolução manual, baixa, recuperação, pendência, excedente, relatório, métricas e histórico, sem efeito cruzado.

#### Relatórios, legado, observabilidade e ativação

- RF-34 [Event-Driven]: Quando houver estorno, contestação, excedente, pendência financeira, prejuízo, cortesia ou recuperação no período, o relatório financeiro deve mostrar cada um em separado do recebido.
  - AC: recebido de R$ 100,00, estorno total de R$ 30,00 e parcial de R$ 10,00 mostram bruto de R$ 100,00, devolvido de R$ 40,00 e líquido de R$ 60,00.
  - AC: o estorno entra na data em que ocorreu e não altera o valor bruto de períodos anteriores.
  - AC: baixas de R$ 30,00 como prejuízo e de R$ 12,00 como cortesia aparecem em 2 linhas, R$ 30,00 e R$ 12,00. Nenhuma linha soma as duas, e o recebido não muda.
  - AC: cortesia não entra em prejuízo, inadimplência nem pendência, inclusive nas métricas de RF-37; a recuperação mostra a classificação da baixa de origem.
  - AC: pendência não resolvida, prejuízo e cortesia não entram como recebidos; excedente, devolvido ou destinado, não entra como venda.
  - AC: a comissão dos garçons dá o mesmo resultado que hoje para os mesmos pedidos e comandas.
  - AC: só dono e gerente do estabelecimento veem os valores.
- RF-35 [Event-Driven]: Quando uma contestação for informada, o sistema deve diferenciar contestação em andamento de perda definitiva.
  - AC: contestação sem pagamento registrado segue a conferência de RF-15; sem correspondência segura, aparece como "contestação a conferir", fora do recebido, do devolvido e da perda.
  - AC: excedente ligado a pagamento em contestação mostra essa situação antes de a equipe registrar devolução.
  - AC: `charged_back`/`in_process` aparece como "em contestação", separado do devolvido e da perda.
  - AC: a contestação concluída muda o registro existente, sem criar outro, e mantém as datas anteriores.
  - AC: enquanto NC-12 estiver aberta, `settled` e `reimbursed` aparecem como "concluída, resultado a conferir" e não entram como perda.
  - [NEEDS CLARIFICATION] NC-12: significado de `settled` e `reimbursed` e campo com o valor estornado ou contestado.
- RF-36 [Event-Driven]: Quando a correção for implantada, o sistema deve classificar as cobranças legadas e tratá-las sem supor o resultado.

  | Grupo legado | Tratamento |
  | --- | --- |
  | `creating` ou `pending`, comanda aberta | Entra na conciliação e, nos níveis `online` e `completa`, reserva o valor. Prazo já vencido: marca de resolução manual |
  | `creating` ou `pending`, comanda fechada | Entra na conciliação. Crédito é registrado na comanda original e pode gerar excedente |
  | `ended` sem número da ordem, de até 30 dias antes da implantação | Buscada pela referência. Só muda se houver prova de crédito |
  | `ended` sem número da ordem, mais antiga | Só aparece no inventário, para conferência do dono |
  | Conta de origem desconectada ou trocada | Não é consultada com a chave atual. Vai para resolução manual |
  | Pago acima do total | Entra como excedente a conferir, com origem "legado" |

  - AC: cada cobrança legada não resolvida ganha 1 parcela própria, ligada à sessão original se ela ainda existir; se uma sessão tiver várias, todas reservam o valor, e nova cobrança dela espera todas serem resolvidas.
  - AC: um inventário só de leitura mostra quantidade e valor de cada grupo, por estabelecimento, antes da ativação.
  - AC: executar o tratamento 2 vezes produz o mesmo resultado; nenhuma linha é apagada nem encerrada por idade.
  - AC: o legado gera 1 aviso resumido por estabelecimento, e não 1 por cobrança.
  - AC: o inventário em produção é executado só por responsável autorizado.
- RF-37 [Ubiquitous]: O sistema deve calcular, por estabelecimento, as métricas abaixo a partir do banco.
  - Quantidade, valor e idade da mais antiga das cobranças não resolvidas, por estado.
  - Quantidade marcada para resolução manual e tempo até a resolução.
  - Suspeitas de duplicidade: mais de 1 ordem aprovada na mesma referência, ou mais de 1 crédito na mesma parcela.
  - Pendências financeiras e excedentes abertos, prejuízo, cortesia e recuperação, em separado e com valor.
  - Pix cancelados por dono ou gerente e cancelamentos sem confirmação.
  - Última conciliação com sucesso e falhas de consulta.
  - Do webhook, só para a plataforma, sem separar por estabelecimento: avisos recusados por janela (contador agregado de RF-21) e avisos autênticos sem cobrança correspondente.
  - Do agendamento global, sem separar por estabelecimento: início, fim, duração e resultado da última execução, última com sucesso, falhas e pendências que ficaram para a próxima.
  - AC: um cenário de teste com valores conhecidos produz exatamente os números esperados.
  - AC: dono e gerente veem só o próprio estabelecimento; o painel da plataforma vê só contagens, idades e a situação do agendador, sem valor, nome, mesa ou WhatsApp.
  - AC: os dados do agendador ficam no banco do app, porque o Hobby guarda os logs de execução por 1 hora.
- RF-38 [Event-Driven]: Quando ocorrer uma das condições abaixo, o sistema deve gerar 1 alerta para dono e gerente e mantê-lo até a condição terminar.
  - Cobrança marcada para resolução manual.
  - Suspeita de duplicidade, excedente, pendência financeira aberta ou crédito após "não cobrado" ou baixa.
  - Estorno ou contestação.
  - Chave do Mercado Pago recusada.
  - Pendência elegível sem consulta bem-sucedida por mais de 2 vezes a frequência configurada mais a variação do agendador (45 min na configuração inicial), contados do vencimento do intervalo de RF-39.
  - AC: a mesma condição não gera alerta repetido; caixa, garçom e entregador não recebem alerta com valores. O aviso de UI-03 e UI-08, dentro da comanda ou entrega que a pessoa já vê, não é alerta.
  - AC: sem execução concluída do agendador nesse mesmo limite, o painel da plataforma mostra falha do agendador. A falha é calculada na leitura, sem depender do próprio agendador, e cobre erro, agendamento desligado e execução pulada por limite.
  - Limitação: sem tela aberta, o envio depende do agendador ou do webhook. Se o agendador parar e ninguém abrir o app, não há aviso ativo.
- RF-41 [State-Driven]: Enquanto a chave de ativação do estabelecimento estiver em um nível, o sistema deve aplicar só as regras dele: `desligada`, as atuais; `online`, RF-01 a RF-05, RF-23, RF-25 e RF-26; `completa`, essas mais RF-06 e RF-29. RF-46, quando entregue, vale em `online` e `completa`.
  - AC: a ativação é por estabelecimento; mudar o nível de um não muda nenhum outro, e estabelecimento novo nasce com ela desligada.
  - AC: a subida é de um nível por vez; descer é sempre permitido, inclusive com cobrança não resolvida.
  - AC: o banco lê o nível dentro da transação de cada cobrança ou recebimento, depois de travar a comanda. Cobrança iniciada antes da mudança continua na conciliação e conta na reserva do novo nível.
  - AC: em qualquer nível, conciliar agora, cancelar Pix, resolver e reverter cobrança e liberar mesa continuam disponíveis depois de entregues. O nível só decide se nova cobrança ou recebimento é recusado.
  - AC: ligar antes de cumprir RNF-17 é avaliação controlada: a tela da plataforma mostra isso, e a integração não é declarada pronta para produção.
  - AC: a chave nasce desligada; aplicar a migração com o app anterior não muda nenhuma resposta de cobrança ou recebimento.
  - AC (condições de `online`): estão em produção a busca por referência, os prazos, o cancelamento de Pix, a resolução manual com reversão da decisão de cobrança, a tela Pagamentos com o aviso de UI-05 e as listas de UI-04, a pendência com liberação de mesa, as telas do cliente e os avisos de UI-03 e UI-08. Além disso, o agendamento global concluiu uma execução dentro do limite de RF-38, o legado não resolvido foi adotado e o inventário de RF-36 foi conferido.
  - AC (condições extras de `completa`): estão em produção a exceção de entrega, a baixa, o excedente, o estorno, as demais reversões e as telas da equipe, e foi conferida a lista de comandas abertas em que pago + reservado passa do total.
  - AC: sem uma das condições, a subida é recusada e a tela diz qual falta. O que o banco não consegue conferir exige confirmação de quem ativa, gravada na auditoria.
  - AC: só responsável autorizado da plataforma muda a chave, e a mudança fica na auditoria, com nível anterior e novo.
  - AC: voltar um ou mais níveis retoma as regras daquele nível sem apagar cobranças, pendências, excedentes ou histórico.

### UI Requirements

- UI-01 [State-Driven]: Enquanto a sessão tiver cobrança incerta ou marcada para resolução manual, a tela da mesa e a do delivery devem mostrar valor, situação e com quem falar, sem opção de pagar online.
  - AC: após recarregar a página, o aviso continua e não há botão de Pix nem de Cartão.
- UI-02 [State-Driven]: Enquanto a sessão tiver cartão em análise, a tela não deve oferecer caminho para nova cobrança online.
  - AC: nenhum controle, inclusive Voltar, exibe Pix ou Cartão.
- UI-03 [State-Driven]: Enquanto houver valor reservado, Comandas deve mostrar total, pago, reservado e disponível, e sugerir para receber só o disponível.
  - AC (aviso, condição do nível `online`): em Comandas, quem pode receber vê, antes de confirmar, "Pagamento online em verificação", o valor reservado, o disponível e o alerta de que receber o valor reservado pode cobrar o cliente 2 vezes. É só leitura: não muda o valor sugerido nem recusa o recebimento.
  - AC: a sugestão limitada ao disponível e o bloqueio valem no nível `completa`.
  - AC: comanda de R$ 40,00 com R$ 30,00 reservados mostra os 4 valores e, no nível `completa`, sugere R$ 10,00.
  - AC: havendo saldo por estorno, com ou sem reserva, a tela o mostra em separado e não o soma ao valor sugerido. Dono e gerente veem as opções de receber ou liberar com pendência.
  - AC: a tela não sugere cancelar item para dar cortesia.
- UI-04 [Optional]: Onde o usuário for dono ou gerente, a tela deve mostrar as cobranças marcadas para resolução manual com valor, comanda, data, tentativas e histórico, e permitir "conciliar agora", decidir e reverter, com confirmação, justificativa e referência da evidência. Antes de confirmar, a tela deve mostrar os valores atuais e como ficarão.
  - AC: até UI-09 ser entregue, a mesma tela lista, só para leitura, as pendências financeiras abertas e as comandas com pago acima do total, com valor e idade. É condição do nível `online`. Quando RF-31 for entregue, esses casos viram excedente 1 vez, sem duplicar.
  - AC: outro papel não vê as ações, e o banco também as recusa.
  - AC: com cartão em análise confirmado, "não cobrado" não aparece, e a tela diz o motivo.
  - AC: a tela avisa para não digitar número de cartão nem documento na justificativa e na evidência.
- UI-05 [Event-Driven]: Quando uma cobrança for marcada para resolução manual, dono e gerente devem ver um aviso na tela da equipe.
  - AC: o aviso aparece na leitura seguinte e some quando a cobrança é resolvida; se houver push, o texto não leva nome, mesa ou valor.
- UI-06 [Event-Driven]: Quando uma cobrança for recusada, cancelada ou expirada, a tela do cliente deve dizer o motivo geral e liberar nova tentativa.
  - AC: recusado e expirado têm textos diferentes, em português brasileiro.
- UI-07 [State-Driven]: Enquanto houver valor reservado por outra pessoa, a tela da mesa deve mostrar o disponível e usá-lo como limite e sugestão, inclusive na divisão e em "Só a minha parte".
  - AC: total de R$ 40,00 com R$ 20,00 reservados sugere R$ 20,00 e não aceita R$ 20,01; a tela não diz quem reservou.
  - AC: antes de cobrar, a tela avisa que há outro pagamento em confirmação na mesa e pergunta se é da própria pessoa. Se for, orienta a chamar a equipe ou, depois que RF-46 for entregue, a usar o código de vínculo. A resposta não dá acesso a nenhum dado e não substitui o limite do banco.
  - AC: com disponível zero, a tela explica que há um pagamento em confirmação e com quem falar.
- UI-08 [State-Driven]: Enquanto houver valor reservado, o PDV em mesa e Entregas devem mostrar o disponível e impedir receber acima dele.
  - AC (aviso, condição do nível `online`): PDV em mesa e Entregas mostram o mesmo aviso só leitura de UI-03. Para o entregador, o texto é "Pagamento online em verificação. Não cobre de novo: fale com um responsável".
  - AC: o impedimento de receber acima do disponível vale no nível `completa`.
  - AC: Entregas mostra o aviso de RF-29; só dono e gerente veem "Entregar com pendência".
  - AC: o entregador não vê "Cancelar Pix"; vê "Peça a um responsável para cancelar este Pix", sem o código do Pix.
- UI-09 [Optional]: Onde o usuário for dono ou gerente, a tela deve listar pendências financeiras e excedentes abertos, com comanda original, valor, idade, histórico e as ações permitidas: receber, dar baixa (como prejuízo ou cortesia), registrar devolução, registrar destinação autorizada e reverter.
  - AC: cada ação mostra os valores antes e depois e pede confirmação; a baixa diz que o valor não conta como recebido.
  - AC: a baixa pede a classificação na mesma tela, sem opção marcada, e explica a diferença: prejuízo é valor que o cliente deixou de pagar; cortesia é decisão da casa de não cobrar.
  - AC: pendências baixadas continuam consultáveis, com a classificação visível; a opção de registrar recuperação aparece só no prejuízo.
  - AC: a comanda encerrada com pendência aparece identificada em Comandas, mesmo depois das 12 h em que as fechadas são listadas.
- UI-11 [State-Driven]: Enquanto a sessão da mesa tiver parcela não resolvida, a tela do cliente deve oferecer "Continuar em outro aparelho", com o código de vínculo e sua validade.
  - AC: a tela avisa para mostrar o código só no próprio aparelho; o código não aparece em endereço de página enviado ao servidor, log ou histórico.
  - AC: o aparelho original pode gerar novo código, e a tela avisa que o anterior deixa de valer. Se o código foi invalidado por erros, a tela informa isso; no limite da parcela, informa quando tentar de novo.
- UI-10 [Event-Driven]: Só dono ou gerente da barraca vê e confirma “Cancelar Pix”. Mostrar o resultado ao responsável. Ao cliente e aos demais papéis, orientar que solicitem a intervenção do dono ou gerente.
  - AC: na confirmação exigir justificativa e mostrar a venda e o valor do Pix, sem o código. Ocultar ações de autorização de cancelamento ou estorno para todos os demais papéis.
  - AC: a tela só libera o recebimento depois da confirmação do Mercado Pago; sem ela, mostra "Cancelamento não confirmado. O valor continua reservado".
  - AC: enquanto o cancelamento não for confirmado, Pix e Cartão ficam indisponíveis, e a tela diz para não pagar o código antigo.
  - AC: voltar da tela ou trocar o meio de pagamento não cancela Pix nem constitui autorização.

### Contracts

As rotas e variáveis marcadas "(novo)" não existem no repositório; a busca em `src`, `docs`, `README.md`, `.env.example` e `vercel.json` não encontrou nenhuma. As rotas novas sem login (CT-01, CT-02, CT-07 e CT-08) precisam entrar nos caminhos públicos do middleware. Sem isso, a chamada sem cookie é redirecionada para `/entrar` (verified at `src/middleware.ts:6` e `src/middleware.ts:25`).

- CT-01: `GET` e `POST /mercado-pago/conciliar` (novo), rota neutra ao fornecedor, chamada pelo agendador. Os dois métodos têm o mesmo efeito.
  - Autenticação: `Authorization: Bearer <CRON_SECRET>`, em comparação de tempo constante. `CRON_SECRET` (novo) é variável de ambiente do servidor, com 16 caracteres ou mais. A rota é pública na internet; quem protege é a conferência do segredo, antes de qualquer acesso ao banco.
  - Entrada opcional: cabeçalho `ce-id`, id da execução na Vercel, usado para não repetir o lote.

  | Resposta | Quando |
  | --- | --- |
  | 200 `{"checked": <int>, "changed": <int>, "failed": <int>}` | Execução concluída, mesmo com falhas isoladas |
  | 200 com os três valores em 0 | Outra execução em andamento, `ce-id` repetido ou nenhuma pendência elegível |
  | 401 sem corpo | Cabeçalho ausente ou errado, ou `CRON_SECRET` não definida |
  | 500 sem corpo | Falha geral; a Vercel não repete, e a execução seguinte retoma |

  - Repetir a chamada é seguro. A resposta não traz ids, valores nem estabelecimentos, e leva `Cache-Control: no-store`.
- CT-02: `POST /mercado-pago/avisos` (novo), chamada pelo Mercado Pago.
  - Entrada: tópico `order`; corpo com `action`, `application_id`, `data.id`, `data.external_reference`, `user_id`, `type` e `live_mode`; cabeçalhos `x-signature` (`ts=...,v1=...`) e `x-request-id`.
  - Autenticação: HMAC-SHA256 em hexadecimal, com `MP_WEBHOOK_SECRET` (novo), do texto `id:<data.id>;request-id:<x-request-id>;ts:<ts>;`, em comparação de tempo constante. `data.id` vem da query string, e par ausente é omitido. Fonte: [SDK oficial](https://github.com/mercadopago/sdk-nodejs/blob/master/src/utils/webhook/index.ts).
  - O SDK trata `ts` em segundos, e o exemplo da documentação está em milissegundos. A rota não recusa por tolerância de tempo até isso ser conferido em ambiente de teste.

  | Resposta | Quando |
  | --- | --- |
  | 200 | Aceita, repetida, de tópico ignorado ou de cobrança desconhecida; os casos não se distinguem na resposta |
  | 401 | Assinatura ausente ou inválida, ou segredo não definido. Só o contador agregado de RF-21 pode ser gravado |
  | 413 | Corpo acima do limite da rota |
  | 500 | Falha antes de registrar a notificação, para o Mercado Pago reenviar |

  - [NEEDS CLARIFICATION] NC-08: entrega das notificações para contas conectadas por OAuth.
- CT-03: `POST /mesa/pagar` (verified at `src/app/mesa/pagar/route.ts:7`) e `POST /delivery/[code]/[orderId]/pagar` (alterados).
  - Novo campo opcional `key` (uuid), nos dois tipos. Sem `key`, valem as demais proteções, para não quebrar tela já aberta.
  - Os resultados existentes mantêm nome e sentido. `unknown` passa a significar "incerto e em conciliação".
- CT-04: `GET /v1/orders` do Mercado Pago (novo uso), para buscar por `external_reference` com `begin_date` e `end_date` em intervalo de até 30 dias, que cobre a data de criação da cobrança.
- CT-05: `POST /v1/orders/{id}/cancel` do Mercado Pago (novo uso), com `X-Idempotency-Key` própria. Só aceita ordem em `action_required` ou `created`. Erros tratados em RF-25: 404 `order_not_found`; 409 `cannot_cancel_order`, `order_already_canceled` e `idempotency_key_already_used`.
- CT-06: respostas de funções do banco usadas pelo app atual.

  | Função | Mudança |
  | --- | --- |
  | `add_payment` | Nenhum código novo. Acima do disponível responde `bad` |
  | `delivery_step` | Novo código `pending_online`. O app anterior não mostra mensagem, mas nada é gravado |
  | `pdv_sale` | Novo erro para pagamento acima do disponível |
  | `save_payment_account` | Novo código `pix_open` |
  | `claim_charges` | Continua devolvendo só cobrança com número da ordem. A busca nova usa outra função |
  | `start_charge` | Códigos atuais; novo parâmetro opcional para `key` |

  Resolver, reverter, conciliar agora, liberar mesa, autorizar entrega, baixar, receber pendência, resolver excedente e cancelar Pix pela equipe são ações novas e respondem `ok`, `stale`, `forbidden` ou `bad`. A decisão manual também responde `in_review` quando o Mercado Pago confirma a análise. Falta de motivo, ou baixa sem classificação válida, responde `bad`; falta de referência da evidência também, salvo em liberar mesa, autorizar entrega e cancelar Pix pendente (RF-45). Cancelar Pix exige confirmação do dono ou gerente da barraca e justificativa. Recusar com `forbidden` as autorizações fora dos limites de K2. O cancelamento pela equipe também usa os resultados de CT-07.
- CT-07: somente a ação autenticada `cancel-pix` em `POST /e/{establishmentId}/pagamentos/acao` recebe o identificador da cobrança e a justificativa obrigatória `reason`. Não existem rotas de cancelamento de Pix pelo cliente. Validar origem, sessão, papel e estabelecimento. Não aceitar valor nem identidade do autorizador fornecidos no corpo.

  | `result` | Quando |
  | --- | --- |
  | `ok` | Cancelamento, expiração ou falha confirmados; valor liberado |
  | `paid` | O Pix foi pago antes do cancelamento |
  | `waiting` | Sem confirmação; valor continua reservado |
  | `stale` | Não há Pix em aberto elegível para a ação |
  | `forbidden` | Papel ou estabelecimento não autorizado |
  | `bad` | Entrada inválida |

- CT-08: `POST /mesa/pagar/vinculo` (novo), só na mesa. Sem código, gera um para a parcela da sessão; com `code`, vincula a sessão. Responde `ok`, `invalid` (código errado, vencido, usado, invalidado, desconhecido ou de outra comanda), `session` ou `too_many`. Limites: 5 tentativas incorretas por código, que o invalidam; 10 tentativas por sessão em 10 min, com `too_many` acima disso; 15 incorretas por parcela em 10 min, com `invalid` para quem apresenta e `too_many` para quem gera. A resposta a quem apresenta não diz quantas tentativas restam.

### Non-Functional Requirements

- RNF-01 (atomicidade): conferir o disponível e gravar a cobrança ou o pagamento ocorre em 1 transação, com a comanda travada antes da cobrança. Em 100 repetições de cobrança online e recebimento presencial simultâneos sobre o mesmo valor, há 0 deadlocks em todos os níveis de RF-41 e, no nível `completa`, 0 casos com pago + reservado acima do total. No nível `online`, a garantia é que nenhuma cobrança online nova é aceita acima do disponível; o recebimento presencial pode passar dele. As funções que cancelam pedido ou retiram a taxa também travam a comanda. A redução do total por RF-30 e a reversão por RF-33 podem deixar pago + reservado acima do total; têm teste próprio.
- RNF-02 (transações curtas): nenhuma transação do banco fica aberta durante chamada ao Mercado Pago. AC: com o servidor de teste parado por 5 s, outra sessão consegue travar a mesma comanda.
- RNF-03 (compatibilidade): as migrações só acrescentam estruturas ou redefinem funções. AC: 0 colunas removidas ou renomeadas e 0 linhas apagadas; as funções usadas pela versão anterior mantêm nome, parâmetros e códigos de resposta, salvo os códigos novos de CT-06, que só aparecem no nível `completa` de RF-41, exceto o de `save_payment_account`. O nível `online` usa só os códigos atuais de `start_charge`; a suíte anterior passa sobre o banco migrado, salvo os testes listados em "Impacto nos testes atuais".
- RNF-04 (dados existentes): cobranças `creating` e `pending` gravadas antes da migração entram na conciliação e nunca são encerradas em massa por idade. AC: teste parte de linhas no formato antigo.
- RNF-05 (segurança do banco): toda tabela nova tem RLS `ENABLE` e `FORCE`, e toda função nova tem `EXECUTE` revogado de `public` e grant explícito. AC: `tests/db/catalog.test.ts` passa, e há teste de recusa para cada função nova.
- RNF-06 (logs): logs levam só código, mensagem sanitizada e id interno da cobrança. AC: teste confere a ausência de token, documento, e-mail, código Pix, código de vínculo, assinatura, IP e chaves, e o volume limitado de RF-21.
- RNF-07 (prazo do webhook): a resposta sai em até 22 s, limite documentado pelo Mercado Pago. AC: com a API parada, a rota responde dentro do limite e a cobrança segue na conciliação.
- RNF-08 (consultas): o intervalo mínimo entre consultas da mesma cobrança continua em 6 s ou mais, somando telas, agendador, webhook e conciliação sob demanda (verified at `db/migrations/20261226000012_delivery.sql:502`).
- RNF-09 (Fase 1): a primeira fase altera só arquivos em `tests/` e reproduz H1 e H2 com a suíte verde. AC: a diferença da fase não tem arquivo fora de `tests/`.
- RNF-10 (qualidade das falhas esperadas): cada `it.fails` cobre 1 defeito e falha só na asserção final desse defeito. AC: se a preparação do cenário quebrar, o teste fica vermelho; um teste normal irmão confirma o cenário; a mensagem ou o valor observado identifica o defeito. Teste de corrida usa barreira no servidor local, que segura a primeira resposta até a segunda requisição chegar, e dá o mesmo resultado em 20 execuções seguidas.
- RNF-11 (conversão): a fase que corrige um defeito troca o `it.fails` correspondente por `it`, sem afrouxar a asserção. AC: ao fim da última fase aplicável, restam 0 `it.fails` desta feature.
- RNF-12 (cobertura): há testes automatizados de timeout, resposta tardia, indisponibilidade do gateway, requisições simultâneas entre sessões, cancelamento de Pix concorrente ao pagamento, cancelamento simultâneo por dono e gerente, recusa ao cliente e ao caixa, uso simultâneo do código de vínculo, decisão manual ou baixa concorrente ao crédito, estorno concorrente a recebimento e execuções sobrepostas do agendador, todos contra o servidor local. AC: nenhum teste acessa o Mercado Pago real ou banco remoto.
- RNF-13 (fases): cada fase pode ser entregue sozinha e tem testes, riscos e rollback próprios. O webhook é a última fase, e nenhuma outra depende dele. Nenhuma migração ativa bloqueio novo antes de a saída manual estar em produção; quem ativa é a mudança de nível de RF-41. O nível `online` é liberado antes das fases que só servem ao nível `completa`. AC: com o webhook desligado, todos os requisitos continuam atendidos, menos RF-21 e a detecção de estorno e contestação de cobrança aprovada (RF-15, RF-35).
- RNF-14 (rollback): voltar o app à versão anterior não exige desfazer migração nem apagar cobranças ou histórico. AC: cada fase descreve o passo de volta e o risco que reaparece. O primeiro passo é descer a chave de RF-41 ao nível que a versão de destino suporta: `online`, se ela tiver todas as condições desse nível; `desligada`, nos demais casos. O rollback na Vercel restaura os agendamentos do deploy anterior e apaga o que ele não declara; a fase do agendador diz como conferir isso.
- RNF-15 (agendador): há 1 agendamento, declarado em um só lugar e alterável por configuração. AC: a configuração inicial gera até 2.976 execuções por mês, abaixo de 5.000; o teste da configuração falha se houver mais de 1 agendamento de conciliação ou frequência acima do limite do plano escolhido.
- RNF-16 (promessas de prazo): telas e documentos não prometem prazo de confirmação menor que o da infraestrutura em uso. AC: nenhum texto promete confirmação em 5 ou 15 min.
- RNF-17 (portão de produção): a integração só é declarada pronta para produção com três condições cumpridas: recebimento de webhook para conta conectada por OAuth validado oficialmente (NC-08); estados de contestação e campo de valor validados oficialmente (NC-12); operação comercial fora dos planos gratuitos. AC: a última fase tem um item de conferência para cada condição, com evidência.

## Decisões em aberto

As opções abaixo são apresentadas sem escolha. Enquanto não houver resposta, vale o comportamento provisório.

| ID | Pergunta | Opções ou impacto | Comportamento provisório | Afeta |
| --- | --- | --- | --- | --- |
| NC-08 | [NEEDS CLARIFICATION] As notificações chegam para contas conectadas por OAuth? É verificação técnica da última fase | Se não chegarem, o webhook não pode ser o mecanismo principal (S1), a conciliação periódica passa a sê-lo, e estorno de cobrança aprovada continua sem detecção. A decisão volta ao desenvolvedor | A integração não é declarada pronta para produção | RF-21, RF-15, CT-02, RNF-17 |
| NC-12 | [NEEDS CLARIFICATION] Em `charged_back`, `settled` e `reimbursed` significam perda ou valor mantido, e em que campo vem o valor estornado ou contestado? É verificação técnica | Interpretar errado mostra perda onde não houve, ou o contrário | "Concluída, resultado a conferir", fora da perda; valor ausente aparece como "a conferir" e não muda o saldo. A integração não é declarada pronta para produção | RF-35, RF-34, RF-15, RNF-17 |

Decisões já tomadas: NC-01 em RF-17 e RF-40; NC-02 em RF-18; NC-03 em RF-06; NC-04 em RF-25; NC-05 em RF-15, RF-34 e RF-35; NC-06 em RF-31 e RF-32; NC-07 em "Agendamento da conciliação"; NC-09 em RF-25; NC-10 em RF-43 e RF-44; NC-11 em RF-32; NC-13 em RF-15; NC-14 em RF-25 e RF-29.

AC8 pede prazo máximo, e R3 proíbe concluir "não cobrado" por prazo. Esta SPEC atende os dois assim: o prazo limita a espera automática e abre a saída manual. A reserva só acaba com prova ou decisão autorizada, como diz AC6.

## Agendamento da conciliação

Decisão (S1 a S12): Vercel Schedules, 1 agendamento global a cada 15 min, como estratégia inicial de desenvolvimento e avaliação. O webhook é o principal, e o agendador, o complementar.

Limites da estratégia inicial, no Hobby ([limites](https://vercel.com/docs/schedules/limits), [configuração](https://vercel.com/docs/schedules/configuration), [execuções](https://vercel.com/docs/schedules/handle-runs)):

- O recurso está em beta, e os limites podem mudar.
- A variação é de até 15 min; o intervalo real pode chegar perto de 30 min.
- O limite é de 5.000 execuções por período para a equipe inteira, somando outros projetos e execuções manuais. Passado o limite, a Vercel pula execuções. `*/15` usa até 2.976 em 31 dias; um segundo agendamento igual passaria do limite.
- Erro ou timeout não é repetido. Execuções podem duplicar ou se sobrepor.
- O agendamento fica ativo em produção e inativo em preview por padrão. Rollback restaura os agendamentos do deploy anterior e apaga o que ele não declara.
- Os logs de execução duram 1 hora, e alerta de falha não está documentado. Por isso o app guarda a última execução (RF-37) e alerta sozinho (RF-38).
- O Neon Free dá 100 CU-horas por projeto por mês e suspende após 5 min ocioso; cota esgotada suspende o banco ([planos](https://neon.com/docs/introduction/plans)). Inferência: a cada 15 min, só o agendador usaria cerca de 60 CU-horas; a cada 5 min, cerca de 180, acima da cota.
- Planos gratuitos servem só para desenvolvimento e avaliação, não para operação comercial.

Caminho de evolução. A rota CT-01 é a mesma em todos os casos:

| Alternativa | Frequência mínima | Limitação principal |
| --- | --- | --- |
| [Vercel Cron, Hobby](https://vercel.com/docs/cron-jobs/usage-and-pricing) | 1 vez por dia | Não repete falha; legado |
| Vercel Schedules, Hobby (escolhida) | 15 min | As listadas acima |
| Vercel Schedules ou Cron, Pro | 1 min | Custo; Schedules em beta; exige Neon pago para frequência alta |
| [GitHub Actions](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule) | 5 min | Pode atrasar ou descartar execuções; consome cota em repositório privado |
| [Upstash QStash](https://upstash.com/docs/qstash/features/schedules), grátis | Não informada | 1.000 mensagens por dia, contando tentativas; fornecedor novo |
| [Neon Function Triggers](https://neon.com/docs/compute/functions/triggers/overview.md) | Não informada; exemplo de 15 min | Situação beta ou estável não informada |
| [Neon pg_cron](https://neon.com/docs/extensions/pg_cron) | 1 min | Só roda com o banco ativo; não atende sozinho |

Recomendação para a operação comercial: Vercel Pro e Neon pago, com frequência de 5 min. A mudança depende de decisão do desenvolvedor.

## Limitações da API do Mercado Pago

Consulta em 27/12/2026, registrada nos requisitos confirmados. Base das páginas: <https://www.mercadopago.com.br/developers>.

| Tema | Documentado | Não documentado ou não confirmado | Inferência e efeito nesta SPEC |
| --- | --- | --- | --- |
| [Busca de ordens](https://www.mercadopago.com.br/developers/en/reference/online-payments/checkout-api/search-order/get) | `begin_date` e `end_date` obrigatórios, até 30 dias; filtro `external_reference` de até 64 caracteres (letras, dígitos, `-`, `_`) | Atraso até a ordem aparecer na busca | Busca vazia não é prova (RF-11). O id da cobrança, um uuid, cabe no filtro |
| Idempotência: [criar ordem](https://www.mercadopago.com.br/developers/en/reference/online-payments/checkout-api/create-order/post) e [erros](https://www.mercadopago.com.br/developers/pt/docs/checkout-api-orders/payment-management/integration-errors) | Chave de 1 a 128 caracteres; chave já usada responde 409 `idempotency_key_already_used`; 423 `resource_locked` é temporário | Prazo de retenção da chave; resposta a mesma chave com mesmo corpo | O reenvio não é garantia contra cobrança dupla. O comentário em `charges.ts:51` não tem confirmação (RF-13) |
| [Erros na criação](https://www.mercadopago.com.br/developers/pt/docs/checkout-api-orders/payment-management/integration-errors) | Recuperação por busca de período + `external_reference`; 429 traz `Retry-After` | 402: as fontes divergem sobre a ordem ter sido criada. 500: não diz se a ordem existe | 402 em envio único encerra como recusado; 500 fica incerto (RF-09) |
| [Situações da ordem](https://www.mercadopago.com.br/developers/pt/docs/checkout-api-orders/payment-management/status/order-status) | Lista de `status` e `status_detail` | Quais são finais; duração da análise do cartão | O mapa de estados é inferência; par desconhecido vira incerto |
| [Cancelamento](https://www.mercadopago.com.br/developers/en/reference/online-payments/checkout-api/cancel-order/post) | Só ordem em `action_required` ou `created`; chave de idempotência obrigatória; erros 404 e 409 de CT-05 | Menção expressa a Pix | Pix em aberto fica em `action_required`, portanto seria cancelável; cartão em `processing` não é. Conferir em ambiente de teste (RF-25) |
| [Pix](https://www.mercadopago.com.br/developers/pt/docs/checkout-api-orders/payment-integration/pix) | Validade de 30 min a 30 dias; o app usa o mínimo | Situação exata da ordem após vencer | Pix vencido segue reservado até o Mercado Pago confirmar (RF-17) |
| Estorno: `POST /v1/orders/{id}/refund` | Até 180 dias após a aprovação | Campo com o valor devolvido na consulta | O app não emite estorno, só registra (RF-15, NC-12) |
| [Webhook](https://www.mercadopago.com.br/developers/pt/docs/checkout-api-orders/notifications) | Tópico `order`; `x-signature`; resposta 200 ou 201 em até 22 s; reenvio a cada 15 min, prosseguindo após a terceira tentativa. O SDK oficial informa o texto assinado e diz que a entrega pode repetir ou chegar fora de ordem | Entrega via OAuth; unidade de `ts` | O aviso só dispara consulta; a conciliação periódica cobre falhas (RF-21, NC-08) |

As limitações da Vercel e do Neon estão em "Agendamento da conciliação".

Limites que esta feature não elimina:

- No nível `online`, a cobrança dupla entre celular e caixa, entregador ou PDV continua possível: o app avisa, mas não impede. Só o nível `completa` impede.
- O app não identifica pessoas. Quem usar outro navegador ou aparelho sem o código de vínculo é tratado como outra pessoa e pode pagar também o saldo disponível, que seria de outro cliente. A garantia firme é o total: pago líquido + reservado não passa do total por causa de nova cobrança ou recebimento.
- Quem perder o aparelho ou os dados do navegador antes de gerar o código não se liga mais à parcela. A reserva continua, e só o dono ou gerente pode cancelar o Pix ou resolver o caso.
- O app registra a autorização do cliente sobre o excedente, mas não verifica a identidade de quem autorizou. A responsabilidade fica com quem registrou.
- Sem telas, sem agendador e sem webhook, nada é consultado nem avisado.

## Impacto nos testes atuais

| Teste | O que fixa hoje | Efeito esperado |
| --- | --- | --- |
| Casos que autorizavam cancelamento ou estorno por outros papéis | Permissão anterior a K1 ou K2 | Listar os casos afetados na revisão. Trocar apenas a expectativa revogada por recusa ou solicitação sem efeito e conservar o cenário positivo com dono e gerente |
| `tests/db/online-payment.test.ts:87` | Equipe recebe R$ 40,01 em dinheiro com Pix aberto do mesmo valor | Conflita com RF-06: o recebimento passa a ser recusado no nível `completa`; nos outros níveis, o teste continua válido. O crédito tardio em comanda fechada passa a ser testado após "não cobrado" manual (RF-14, RF-31) |
| `tests/db/online-payment.test.ts:107` | Pix com HTTP 500 responde `failed` e a nova tentativa imediata cria cobrança | Conflita com RF-03 e RF-09: 500 não prova que a ordem não foi criada. A nova tentativa espera a conciliação |
| `tests/db/online-payment.test.ts:78` | Terceira pessoa recebe `waiting` com o total reservado | Continua válido, agora sem limite de 10 min |
| `tests/e2e/online-payment.spec.ts:16` | Pix pago e depois cartão, na mesma sessão | Continua válido: o Pix já está aprovado, e o cartão cria outra parcela |
| `tests/db/online-payment.test.ts:164` | Dono não desfaz Pix creditado | Continua válido: só decisão manual é reversível |
| Testes de comissão e relatório | Comanda encerrada conta na comissão | Continuam válidos sem mudança; acrescentar pendência, baixa e recuperação |
| `tests/db/online-payment.test.ts:192` | Cartão em análise responde `review` para o mesmo valor | Continua válido |
| `tests/db/online-payment.test.ts:204` | Cartão sem resposta gera 1 ordem e a nova tentativa responde `waiting` | Continua válido; ganha a conciliação |
| `tests/db/online-payment.test.ts:133` | Desconexão libera quando a cobrança é encerrada | Continua válido |
| `tests/fake-mercado-pago.ts` | Reenvio com a mesma chave devolve a mesma ordem; não há busca nem 409 | Estender com busca, 409, 423, 429, 402 no reenvio, atraso, busca vazia, cancelamento, estorno, contestação e barreira para corridas |

## Riscos

| Risco | Efeito | Mitigação |
| --- | --- | --- |
| Nível `online`: cliente impedido no celular procura a equipe, que ainda pode receber o valor reservado | Cobrança dupla entre celular e caixa | Aviso obrigatório em Comandas, PDV e Entregas antes de ativar; "conciliar agora"; lista de pago acima do total (UI-04); subir para `completa` |
| Nível `online` usado por muito tempo | Pendências e valores pagos a mais ficam só listados, sem baixa nem devolução registrada no app | Listas de UI-04; os casos são adotados quando RF-31, RF-43 e RF-44 forem entregues |
| Entrega com cobrança não resolvida no nível `online` | `done` ainda exige registrar o que falta como recebido; o entregador pode cobrar de novo ou não conseguir concluir | Aviso de UI-08; o responsável cancela o Pix, concilia ou resolve; RF-29 no nível `completa` |
| Devolver excedente de um pagamento em contestação | O estabelecimento perde o valor 2 vezes | O excedente mostra que o pagamento está em contestação (RF-35) |
| Volume alto de avisos falsos no webhook | Custo de banco e de logs | Conferência antes de qualquer consulta ao Mercado Pago, contador agregado com teto e log limitado (RF-21) |
| Cobrança incerta cobre a comanda inteira, no nível `completa` | Ninguém paga até resolver | Conciliar agora, prazo de RF-17, resolução manual e liberação da mesa (RF-27) |
| Cliente gera Pix da conta toda e desiste | Equipe não recebe em dinheiro até o Pix ser encerrado; alguém com o QR da mesa pode repetir isso de propósito | Cancelamento por dono ou gerente da barraca, com auditoria (RF-25), e métrica de cancelamentos (RF-37) |
| Pix pago enquanto a equipe cancela | Cliente paga online e em dinheiro | O valor só é liberado com confirmação do Mercado Pago; crédito posterior vira excedente |
| Cliente usa outro aparelho sem vínculo | Paga também o saldo de outra pessoa | Aviso na tela (UI-07), código de vínculo e limite pelo total |
| Código de vínculo mostrado a outra pessoa | Ela vê o Pix daquela parcela sem poder cancelá-lo | Uso único, 10 min, só na mesma comanda e só dados da parcela |
| Estorno por cortesia em comanda aberta | O saldo volta a ser devido, e a equipe pode cobrar o cliente de novo | Saldo por estorno em separado, sem cobrança automática; dono ou gerente libera com pendência e baixa, sem mexer em consumo nem estoque |
| Alguém da mesma comanda conhece o identificador do código e esgota as tentativas | O dono da parcela não consegue usar o segundo aparelho por até 10 min | Gerar outro código; reserva, pagamento no aparelho original e atendimento pela equipe não são afetados |
| Classificação errada na baixa (prejuízo ou cortesia) | Relatório mostra o motivo comercial errado | Escolha sem opção marcada, texto explicativo e correção por reversão, com histórico |
| Baixa indevida | Dívida some da rotina | Só dono ou gerente, registro de RF-45, reversão e relatório próprio |
| Comissão paga sobre prejuízo ou cortesia | Custo para o estabelecimento | Política atual preservada por decisão; cada um aparece no relatório para decisão futura |
| Dono e gerente ausentes | Casos marcados ficam parados | Alerta (RF-38); o saldo disponível continua sendo recebido |
| Cobranças `creating` antigas passam a reservar valor em comanda aberta | Bloqueio inesperado na ativação | Inventário antes de subir para o nível `online` (RF-36, RF-41) e resolução manual |
| Decisão manual errada | Segunda cobrança ou pagamento registrado sem crédito | Evidência, histórico, 30 dias de acompanhamento e reversão (RF-33) |
| Entrega concluída com pendência e pagamento não confirmado | Venda sem recebimento | Só dono ou gerente autoriza; a pendência fica aberta e visível |
| Mais travas na comanda | Espera ou deadlock entre cancelamento, caixa e cobrança | Ordem fixa das travas e testes de concorrência (RNF-01) |
| Trava do agendador presa | Conciliação periódica parada | Trava com vencimento e alerta de falha (RF-20, RF-38) |
| Limite de execuções ou de CU-horas esgotado | Execuções puladas ou banco suspenso | 1 agendamento, lote só com elegíveis, métricas e mudança para plano pago |
| Situação final inferida de forma errada | Liberação antes da hora | Par desconhecido vira incerto; crédito posterior ainda é registrado |
| Rollback do app após a reserva entrar no banco | A tela antiga mostra mensagem genérica | Manter os códigos de resposta atuais (RNF-03) |
| Agendador indisponível ou atrasado | Resolução mais lenta sem tela aberta | Telas e "conciliar agora" continuam; o webhook acelera na última fase |
| Webhook não chega para contas OAuth | O mecanismo principal não funciona | Verificação antes da última fase (NC-08) e portão de produção (RNF-17) |

## FLEXIBLE (Implementation Suggestions)

- Ordem sugerida das 26 fases, a conferir no PLAN:
  - Base: (1) reprodução em testes; (2) estados, conta de origem e histórico; (3) envio sem prova; (4) busca pela referência; (5) cálculo dos valores e chave desligada.
  - Saídas: (6) prazos e conciliação sob demanda; (7) cancelamento de Pix; (8) resolução manual e conta conectada; (9) tela Pagamentos, avisos e listas só leitura; (10) pendência, liberação de mesa e reversão da decisão de cobrança; (11) agendamento global.
  - Proteção mínima: (12) parcela e reserva online; (13) telas do cliente e aviso só leitura à equipe; (14) legado e inventário; (15) ativação do nível `online`.
  - Proteção completa: (16) baixa e recuperação; (17) excedente, inclusive o legado; (18) estorno e contestação; (19) demais reversões; (20) tela de pendências; (21) código entre aparelhos; (22) caixa, PDV e entrega; (23) telas da equipe; (24) métricas, alertas e nível `completa`.
  - Fim: (25) relatórios; (26) webhook.
- Contar avisos recusados em memória e gravar de tempos em tempos, para o teto de RF-21 também limitar as idas ao banco.
- A migração é aplicada antes do merge (`README.md`), portanto a função nova já vale com o app anterior. Por isso a chave de RF-41 fica no banco.
- Guardar o "cobrado" revertido e o crédito posterior sem violar `payments.charge_id` único: reativar o mesmo registro de pagamento, com histórico.
- Guardar devolução, baixa e destinação em lançamentos próprios, sem alterar `payments`, e fazer `private.tab_totals` descontar o devolvido.
- Mostrar o código de vínculo como QR, lido pela própria tela da mesa, com o código no fragmento do endereço ou digitado, para não chegar a logs.
- Para RF-22, bloquear é o caminho mais simples; guardar a credencial antiga cifrada até o fim da conciliação é a alternativa.
- Agendamento em `vercel.json`: `{"schedules":{"conciliar-pagamentos":{"schedule":"*/15 * * * *","path":"/mercado-pago/conciliar","requestMethod":"GET"}}}`. Para desligar sem deploy: `vercel schedules disable conciliar-pagamentos`.
- Usar uma linha de trava com vencimento para o agendador, em vez de trava de sessão, por causa da conexão em pool do Neon.
- Na liberação da mesa, manter `tabs.status` como `closed` e guardar a pendência em tabela própria, para o app anterior continuar funcionando.
- Centralizar o cálculo do reservado em uma função do schema `private`, usada por `start_charge`, `add_payment`, `delivery_step`, `pdv_sale` e `split_locked`.
- Manter `online_charges.status` com os valores atuais e acrescentar coluna para o estado detalhado, para reduzir o risco com a versão anterior.
- Guardar o histórico em tabela própria, com `establishment_id`, e gravar a decisão manual também em `audit_log`.
- Trocar o reenvio imediato do cartão por busca pela referência, já que o reenvio não tem garantia documentada.
- Unificar as transições em uma função que trave comanda e depois cobrança, e rejeite transição inválida.
- Agrupar o lote do agendador por estabelecimento antes de obter a chave de acesso. Hoje o lote usa a chave da primeira cobrança (`charges.ts:84`).
- Reutilizar `reconcile()` nos quatro disparos (tela, sob demanda, agendador e webhook), mudando só a forma de selecionar cobranças.
- `payment_accounts.mp_user_id` não é único: a mesma conta pode atender dois estabelecimentos. No webhook, partir de `external_reference` e depois conferir `user_id`.
- Rever o índice `online_charges_open`, que cobre só `status = 'pending'`.
- Para `it.fails`, preparar o cenário em `beforeAll` ou em teste irmão e deixar só a asserção do defeito dentro do bloco.
- Atualizar `README.md`, `.env.example` e a documentação de `docs/agents/` nas fases que mudarem o comportamento.

## Acceptance Criteria Summary

| ID | Criterion | Testable? |
| --- | --- | --- |
| RF-01 | Reserva soma toda cobrança não resolvida, sem limite de idade | Sim, `test:db` |
| RF-02 | Nova cobrança só dentro do disponível, em qualquer sessão | Sim, `test:db` |
| RF-03 | Cobrança não resolvida bloqueia qualquer cobrança online das sessões vinculadas à parcela | Sim, `test:db` |
| RF-04 | Mesmo Pix devolve o mesmo código | Sim, `test:db` |
| RF-05 | 10 pedidos simultâneos, no máximo 1 cobrança não resolvida | Sim, `test:db` |
| RF-06 | Recebimento presencial só até o disponível, nas 3 vias e em todos os papéis, no nível `completa` | Sim, `test:db` |
| RF-07 | Outras pessoas pagam até o disponível | Sim, `test:db` |
| RF-08 | Mesma `key`, mesma cobrança | Sim, `test:db` |
| RF-09 | Envio sem prova vira incerto e é conciliado | Sim, `test:db` |
| RF-10 | Busca pela referência registra 1 vez | Sim, `test:db` |
| RF-11 | Busca vazia não encerra | Sim, `test:db` |
| RF-12 | Prova de não cobrança libera na mesma conciliação | Sim, `test:db` |
| RF-13 | Recusa no reenvio não é prova | Sim, `test:db` |
| RF-14 | Crédito gera exatamente 1 pagamento e não é desfeito | Sim, `test:db` |
| RF-15 | Estorno recalcula comanda aberta, em saldo separado, e nunca reabre a encerrada; contestação sem pagamento só gera receita com correspondência segura | Sim, `test:db`; campo da conta recebedora a conferir na resposta real |
| RF-16 | Indisponibilidade mantém estado e reserva | Sim, `test:db` |
| RF-17 | Prazo marca para resolução manual e nunca libera valor | Sim, `test:db` |
| RF-18 | Decisão manual de dono ou gerente, com justificativa e evidência | Sim, `test:db` |
| RF-19 | 1 registro por transição, sem dado sensível | Sim, `test:db` |
| RF-20 | 1 agendamento global, em lotes, sem sobreposição e com a chave certa por estabelecimento | Sim, `test:db` |
| RF-21 | Webhook autêntico, repetível e em qualquer ordem; aviso inválido só entra em contador com teto | Sim, `test:db`; entrega real depende de NC-08 |
| RF-22 | Conta não muda com cobrança não resolvida | Sim, `test:db` |
| RF-23 | Divisão travada enquanto houver cobrança não resolvida | Sim, `test:db` |
| RF-24 | Nenhum efeito entre estabelecimentos | Sim, `test:db` |
| RF-25 | Só dono ou gerente local cancela Pix. Liberar só com confirmação | Sim, `test:db` e `test:e2e` |
| RF-26 | Parcela persistente e única por estabelecimento e comanda | Sim, `test:db` |
| RF-27 | Mesa liberada com pendência na comanda original | Sim, `test:db` |
| RF-28 | Próxima ocupação sem dados da anterior | Sim, `test:db` |
| RF-29 | Entrega não conclui sem confirmação, salvo autorização, no nível `completa` | Sim, `test:db` e `test:e2e` |
| RF-30 | Só a gestão local autoriza cancelamento de venda e estorno. Recalcular e apontar excedente | Sim, `test:db` e `test:e2e` |
| RF-31 | Excedente separado, com pendência e alerta | Sim, `test:db` |
| RF-32 | Excedente só encerra com devolução ou autorização do cliente | Sim, `test:db` |
| RF-33 | Decisão manual reversível | Sim, `test:db` |
| RF-34 | Relatório separa bruto, devolvido, contestado, pendente, prejuízo e cortesia | Sim, `test:db` |
| RF-35 | Contestação em andamento diferente de perda | Sim; resultado final depende de NC-12 |
| RF-36 | Legado classificado sem supor resultado | Sim, `test:db` |
| RF-37 | Métricas corretas e isoladas | Sim, `test:db` |
| RF-38 | 1 alerta por condição, inclusive falha do agendador | Sim, `test:db` |
| RF-39 | Intervalo progressivo e frequência configurável | Sim, `test:db` |
| RF-40 | 30 dias de acompanhamento após "não cobrado" | Sim, `test:db` |
| RF-41 | Cada nível (`desligada`, `online`, `completa`) aplica só as suas regras e só sobe com as condições cumpridas | Sim, `test:db` |
| RF-42 | Conciliação sob demanda por dono e gerente | Sim, `test:db` |
| RF-43 | Baixa classificada como prejuízo ou cortesia, sem receita e sem mudar comissão | Sim, `test:db` |
| RF-44 | Recuperação na data do recebimento, 1 vez, na comanda original | Sim, `test:db` |
| RF-45 | Resolução manual com valores antes e depois; evidência opcional só em mesa e entrega | Sim, `test:db` |
| RF-46 | Segundo aparelho só se liga com código de uso único, invalidado na 5ª tentativa incorreta, mesmo em corrida | Sim, `test:db` e `test:e2e` |
| UI-01 a UI-11 | Telas mostram o estado e só oferecem ação permitida | Sim, `test:e2e` |
| CT-01 a CT-08 | Métodos, autenticação e respostas descritos | Sim, `test:db` |
| RNF-01 a RNF-17 | Limites e restrições de entrega descritos acima | Sim, por teste ou revisão da diferença da fase |

## Rastreabilidade

| Origem | Requisitos |
| --- | --- |
| AC1 | RNF-09, RNF-10 |
| AC2 | RF-09, RF-10, RF-14 |
| AC3 | RF-11, RF-12, RF-13 |
| AC4 | RF-03, RF-04, UI-01, UI-02 |
| AC5 | RF-05, RF-08, RNF-01 |
| AC6 | RF-01, RF-07, RF-23, UI-03 |
| AC7 | RF-12, UI-06 |
| AC8 | RF-14, RF-17, RF-18, RF-22, UI-05 |
| AC9 | RF-14, RF-21 |
| AC10 | RF-20, RF-24, RNF-05 |
| AC11 | RNF-03, RNF-04, RNF-14 |
| AC12 | RNF-13, RNF-14 |
| R1 | RF-02, RF-05, RF-06, RF-08 |
| R2 | RF-06, UI-03 |
| R3 | RF-17 |
| R4 | RF-11 |
| R5 | RF-18, UI-04, UI-05 |
| R6 | RF-07 |
| R7 | RF-05, RF-06, RNF-01, RNF-02 |
| R8 | RF-19, RNF-06 |
| R9 | RF-21, CT-02, RNF-07, RNF-13 |
| R10 | RF-20, CT-01, RNF-08 |
| R11 | RNF-12, RF-09, RF-14, RF-16 |
| R12 | Seção "Limitações da API do Mercado Pago", RF-11, RF-13, CT-04 |
| R13 | Seção "Estados do pagamento", RF-12, RF-15, RF-17, UI-06 |
| R14 | RNF-10, RNF-11 |
| Q1 | RF-06, UI-03, UI-08; por inteiro só no nível `completa` |
| Q2 | RF-27, RF-28, UI-09 |
| Q3 | RF-17, RF-40, UI-05 |
| Q4 | RF-18, RF-33, UI-04 |
| Q5 | RF-04, RF-25, UI-10, CT-05 |
| Q6 | RF-29, UI-08 |
| Q7 | RF-30 |
| Q8 | RF-31, RF-32, UI-09 |
| Q9 | RF-03, RF-09, "Prova de não cobrança", "Resposta ao envio -> estado no app" |
| Q10 | RF-15, RF-34, RF-35 |
| Q11 | RF-20, RF-39, RNF-16, "Agendamento da conciliação" |
| A1 | RF-02, RF-05, RNF-01 |
| A2 | RF-26, RF-46, RF-08 |
| A3 | RF-07, RF-26, UI-07 |
| A4 | RF-22 |
| A5 | RF-06, RF-29, RF-30, UI-03, UI-08 |
| A6 | RNF-01, RNF-10, RNF-12 |
| A7 | RF-24, RNF-05 |
| A8 (T-01 a T-20) | T-01: RNF-13, RF-41. T-02 e T-03: "Estados e efeitos". T-04: RF-09. T-05: UI-07. T-06: RF-17. T-07 a T-10: CT-06, RF-06. T-11: RF-08. T-12: "Resposta ao envio". T-13: RF-10. T-14: RF-15. T-15: RF-18, RF-27. T-16: RNF-01. T-17: abaixo. T-18: RF-45, UI-04. T-19: "Impacto nos testes atuais", RNF-10. T-20: "Limites que esta feature não elimina" |
| A9 | RF-36, RNF-04 |
| A10 | RF-37, RF-38 |
| S1, S2 | "Estado intermediário e ativação", RF-20, RF-21 |
| S3 | RF-17 |
| S4 | RF-42, UI-04 |
| S5, S6 | RF-20, RF-24, RNF-15 |
| S7 | RF-20, RF-39, CT-01 |
| S8 | RF-39, RNF-15, CT-01 |
| S9 | RNF-15, "Agendamento da conciliação" |
| S10 | RF-37, RF-38 |
| S11 | RNF-17, NC-08 |
| S12 | RNF-17, "Agendamento da conciliação" |
| F1 | RF-25, UI-10, CT-05, CT-07 |
| F2 | RF-43, RF-44, RF-34, RF-40, UI-09 |
| F3 | RF-32, RF-31, UI-09 |
| F4 | RF-15, RF-30, RF-34 |
| F5 | RF-26, RF-46, RF-03, RF-05, RF-32, UI-07, UI-11, CT-08, "Limites que esta feature não elimina" |
| F6 | RF-45, RF-18, RF-32, RF-33, RF-43, RF-44, UI-04, UI-09 |
| F7 | RF-41 |
| F8 | RNF-17, NC-08, NC-12 |
| G1 | RF-25, RF-29, UI-08, UI-10 |
| G2 | RF-15, RF-27, RF-29, RF-43, UI-03, Scope Out (cortesia) |
| G3 | RF-45, RF-27, RF-29, CT-06 |
| G4 | RF-44, RF-34 |
| G5 | RF-46, CT-08, UI-11 |
| Refinamento v1.4 H1 (não é a hipótese H1 do AS IS) | RF-46, CT-08, UI-11 |
| Refinamento v1.4 H2 (não é a hipótese H2 do AS IS) | RF-43, RF-34, RF-44, RF-45, RF-37, UI-09, CT-06, Scope Out (cortesia) |
| J1 | RF-21, RF-37, CT-02, RNF-06 |
| J2 | RF-15, RF-35 |
| J3 | RF-46, CT-08 (limites 5, 10 e 15 aprovados) |
| J4 | RF-41, RF-05, RF-06, RF-07, RF-26, RF-29, RF-36, RF-38, UI-03, UI-04, UI-07, UI-08, RNF-01, RNF-03, RNF-13, RNF-14, "Estado intermediário e ativação", ordem sugerida das fases |
| K2 | RF-25, RF-30, RF-32, RF-45, CT-06 e CT-07. Data da operação original, fechamento do caixa e justificativa |
| K1 | RF-25, RF-30, RF-45, UI-10, CT-06 e CT-07. Revoga permissões conflitantes das decisões anteriores |

T-17: `private.ask_cancel` pode registrar solicitação, sem cancelar o pedido diretamente. A autorização é exclusiva de dono ou gerente da barraca, independentemente de `private.split_locked`.

## Distribution by Repo (if multi-repo)

Repositório único: todos os requisitos e contratos ficam em PraiaOrder.
