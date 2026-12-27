# Implementation Plan

Baseado na SPEC v1.7 (`.spec/features/pagamentos-duplicados-mercado-pago/SPEC.md`), com escopo congelado. Fases 1 a 6 já registradas na branch local até `a0acfba`. Retomar na Fase 7 com simulador local. A correção da Fase 3 foi registrada manualmente. Conferir o histórico Git antes de retomar.

## Request Summary

- Objective: impedir que uma comanda seja cobrada duas vezes quando uma cobrança online fica sem resultado conhecido, e dar saída autorizada e registrada para os casos sem prova.
- Scope: in: cobranças Pix e cartão da mesa e do delivery, recebimento presencial concorrente, conciliação (tela, sob demanda, agendador, webhook), resolução manual, pendência, excedente, estorno, relatórios, legado, métricas e ativação por estabelecimento em 3 níveis. Out: emitir estorno pelo app, trocar provedor, interface completa de cortesia, regra de comissão sobre inadimplência, contratar planos.
- Tier: complete
- Architecture references: `AGENTS.md`, `docs/agents/architecture.md`, `docs/agents/domain_rules.md`, `docs/agents/data_model.md`, `docs/agents/api_contracts.md`, `docs/agents/coding_guidelines.md`
- Tamanho: 26 fases, 65 tarefas, 23 migrations, 3 fases sem migration (1, 20 e 23).

Regras de arquitetura preservadas em todas as tarefas:

- A decisão de negócio fica em função SQL. `route.ts` cuida de origem, sessão, tamanho do corpo e resposta; `src/features/` valida com Zod e fala com o Mercado Pago (`docs/agents/architecture.md`, Layer responsibilities).
- Função `SECURITY DEFINER` confere papel e estabelecimento, ou a sessão do cliente, antes de ler ou gravar; usa `set search_path = ''`, revoga `EXECUTE` de `public` e concede por nome (`AGENTS.md`).
- Tabela nova tem `ENABLE` e `FORCE ROW LEVEL SECURITY`, grants explícitos e `owner_functions`. Quando houver `establishment_id`, a FK para a comanda é composta.
- Dados da equipe só por `withUser`. Dinheiro em centavos inteiros. Log só com código, mensagem sanitizada e id interno.
- Ordem fixa das travas: pedido, entrega, comanda, sessão do cliente, parcela, cobrança, pagamento, pendência ou excedente. Nenhuma transação fica aberta durante chamada ao Mercado Pago.

### Níveis da chave

| Nível | Fase que libera | O que recusa | O que elimina |
| --- | --- | --- | --- |
| `desligada` | nasce assim | nada além das regras atuais | nada |
| `online` (proteção mínima) | 15 | nova cobrança online acima do disponível ou com outra não resolvida na parcela | H1, H2, D1, D3, D8 e D9 |
| `completa` | 24 | também recebimento presencial acima do disponível e entrega com cobrança não resolvida | D2 |

- Entregar a Fase 15 ou a 24 não protege ninguém sozinho: a proteção começa quando um responsável sobe o nível do estabelecimento (P10 e P11).
- Conciliar agora, prazos, cancelar Pix, resolver, reverter cobrança, liberar mesa e histórico funcionam em qualquer nível, desde a fase que os entrega.
- No nível `online`, a equipe ainda pode receber valor reservado. Celular e caixa juntos ainda podem cobrar duas vezes; há só o aviso. O risco termina no nível `completa`.

### Revisão da ordem

A ordem de fases proposta foi conferida no código e mantida. Cinco partes mudaram de fase ou foram acrescentadas, porque o nível `online` dependeria delas:

| Parte | Ordem proposta | Neste plano | Motivo |
| --- | --- | --- | --- |
| `cancel_order`, `decide_cancel` e `reject_order` travam a comanda | 17 (excedente) | 12 | Hoje travam só o pedido. Sem a trava, cancelamento e cobrança online calculam o disponível ao mesmo tempo (RNF-01 vale em todos os níveis) |
| Botão "Cancelar Pix" exclusivo de dono e gerente | 23 | 13 | Caixa, garçom e cliente recebem orientação para chamar um responsável (K1) |
| Botão "Liberar com pendência" e identificação em Comandas; reverter decisão de cobrança na tela | 20 (tela de pendências) | 10 | A liberação e a reversão são condições de `online` e precisam de tela |
| Marca de resolução manual com motivo, para estorno parcial e contestação | sem fase definida | 2 (coluna) e 3 (uso) | RF-15 exige a marca antes da fase de estorno, e a migration adicional da Fase 3 só fornece o meio da cobrança |
| Migration de leitura para o aviso à equipe | 13 sem migration | 13 com `staff_notice` | `list_tabs`, `pdv_view` e `delivery_board` não devolvem reservado. Uma migration própria mantém a Fase 12 menor |

Antecipar ainda mais foi descartado. Ligar o bloqueio logo após a busca (Fase 4) deixaria comandas presas sem cancelamento, decisão nem liberação, e empurraria a segunda cobrança para o caixa sem aviso.

### Resumo das fases

"Risco funcional" traz o risco com a chave `desligada` e com o nível ligado. "Execução independente": Sim, não depende de outra fase; Parcial, pode trocar de lugar com fases que não estão em Dependências; Não, precisa da posição atual. Fora da ordem, a migration ainda não aplicada precisa ser renomeada.

| Nº | Nome | Objetivo | Dependências | Complexidade | Migration | Risco funcional (desligada / ligada) | Execução independente |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Reprodução dos defeitos | Provar os defeitos em testes | nenhuma | Média | Não | Nenhum / Nenhum | Sim: só altera `tests/` |
| 2 | Estados, conta de origem e histórico | Guardar o estado detalhado de cada cobrança | 1 | Alta | Sim | Médio / Médio | Não: base de todas |
| 3 | Envio sem prova | Não encerrar cobrança sem prova | 2 | Média | Sim | Médio / Médio | Não: usa os estados da 2 |
| 4 | Busca pela referência | Encontrar cobrança sem número da ordem | 3 | Alta | Sim | Médio / Médio | Não: usa o estado incerto da 3 |
| 5 | Valores e chave | Calcular reservado e disponível; criar a chave desligada | 2 | Média | Sim | Nenhum / Nenhum | Parcial: pode vir antes da 3 ou da 4 |
| 6 | Prazo e conciliação sob demanda | Marcar casos sem prova e conciliar agora | 4, 5 | Média | Sim | Baixo / Baixo | Não: une a 4 e a 5 |
| 7 | Cancelamento de Pix e autorização da gestão | Restringir cancelamentos e estornos e encerrar Pix com confirmação | 5, 6 | Alta | Sim | Alto / Alto | Não: a 8 exige o cancelamento |
| 8 | Resolução manual e conta | Decidir caso sem prova; proteger a conta conectada | 6, 7 | Alta | Sim | Médio / Médio | Não: usa a marca e o cancelamento |
| 9 | Tela Pagamentos e aviso | Mostrar os casos a dono e gerente | 8 | Média | Sim | Baixo / Baixo | Não: a 10 e a 11 usam a tela e o aviso |
| 10 | Pendência, liberação e reversão de cobrança | Liberar a mesa e desfazer decisão | 5, 8, 9 | Alta | Sim | Médio / Médio | Parcial: pode trocar com a 11 |
| 11 | Agendamento global | Conciliar sem tela aberta | 4, 8, 9 | Média | Sim | Médio / Médio | Parcial: pode trocar com a 10, a 12 ou a 13 |
| 12 | Parcela e reserva online | Recusar nova cobrança online sobre valor reservado | 5, 7, 10 | Alta | Sim | Médio / Alto | Não: o bloqueio exige as saídas |
| 13 | Telas do cliente e aviso à equipe | Impedir a segunda tentativa na tela e avisar o caixa | 7, 12 | Alta | Sim | Médio / Alto | Não: usa os campos da 12 |
| 14 | Legado e inventário | Adotar cobranças antigas | 11, 12 | Alta | Sim | Baixo / Médio | Parcial: pode trocar com a 13 |
| 15 | Nível `online` | Liberar a proteção mínima | 4, 6 a 14 | Média | Sim | Nenhum / Alto | Não: confere todas as anteriores |
| 16 | Baixa e recuperação | Encerrar pendência como prejuízo ou cortesia | 10 | Alta | Sim | Baixo / Baixo | Parcial: pode vir logo após a 10 |
| 17 | Excedente | Registrar e resolver valor pago a mais | 10, 12, 14, 16 | Alta | Sim | Médio / Médio | Não: usa a adoção da 14 e as ações da 16 |
| 18 | Estorno e contestação | Registrar dinheiro devolvido e contestado | 10, 17 | Alta | Sim | Alto / Alto | Não: estorno abate o excedente |
| 19 | Demais reversões | Desfazer baixa e desfecho de excedente | 10, 16, 17, 18 | Média | Sim | Baixo / Baixo | Não: precisa dos efeitos a desfazer |
| 20 | Tela de pendências e excedentes | Dar tela às ações das Fases 16 a 19 | 16, 17, 18, 19 | Média | Não | Baixo / Baixo | Não: só apresenta as anteriores |
| 21 | Código entre aparelhos | Continuar a parcela em outro aparelho | 12, 13 | Alta | Sim | Nenhum / Médio | Parcial: pode vir em qualquer ponto após a 13 |
| 22 | Caixa, PDV e entrega | Recusar recebimento presencial sobre valor reservado | 10, 12, 13, 18 | Alta | Sim | Baixo / Alto | Não: a exceção usa pendência e saldo por estorno |
| 23 | Telas da equipe | Sugerir só o disponível e mostrar a exceção | 13, 22 | Média | Não | Baixo / Médio | Não: usa os campos da 22 |
| 24 | Métricas, alertas e nível `completa` | Acompanhar e liberar a proteção completa | 11, 14 a 20, 22, 23 | Alta | Sim | Baixo / Alto | Não: confere as anteriores |
| 25 | Relatórios | Separar recebido, devolvido, prejuízo e cortesia | 16, 17, 18, 19 | Média | Sim | Baixo / Baixo | Parcial: pode vir logo após a 19 |
| 26 | Webhook | Confirmar pagamento e detectar estorno por aviso | 11, 14, 18, 24 | Alta | Sim | Médio / Médio | Não: a SPEC a fixa como última |

### Classificação das fases

| Grupo | Fases |
| --- | --- |
| Indispensáveis à proteção `online` | 1 a 15 |
| Indispensáveis também à `completa` | 16, 17, 18, 19, 20, 22, 23 e 24 |
| Complementares | 21, 25 e 26 |
| Adiáveis | 21 e 25, sem afetar nenhum nível. 26, sem afetar os níveis, mas a integração não pode ser declarada pronta sem ela. 16 a 20 e 22 a 24, só enquanto o risco do nível `online` for aceito |
| Exigem validação humana | Todas, na revisão e no merge; as 23 com migration, na aplicação em produção. Validação própria: 4 e 7 (P3), 11 (P8), 14 (P9), 15 (P10), 18 (P13), 24 (P11) e 26 (P12) |
| Exigem serviço externo | 4 e 7 (ambiente de teste do Mercado Pago), 11 (Vercel Schedules), 18 (confirmação oficial de NC-12) e 26 (webhook com conta OAuth). Todas são implementadas e testadas com o servidor falso |

Risco principal: a cobrança online repetida (H1 e H2) termina com as Fases 1 a 15 e o nível `online` ligado. A repetição entre celular e equipe (D2) só termina com as Fases 16 a 20 e 22 a 24 e o nível `completa` ligado.

## AS IS — Componentes impactados

```mermaid
flowchart LR
  Mesa["src/app/mesa/pay.tsx"] --> RotaMesa["src/app/mesa/pagar/route.ts"]
  Track["src/app/delivery/.../tracking.tsx"] --> RotaDel["src/app/delivery/.../pagar/route.ts"]
  RotaMesa --> Charges["src/features/online-payment/charges.ts"]
  RotaDel --> Charges
  Charges --> MPc["src/features/online-payment/mercado-pago.ts"]
  Charges --> Acc["src/features/online-payment/account.ts"]
  Charges --> SQLc["private.start_charge, claim_charges, charge_*"]
  Estado["estado/route.ts e novidades/route.ts"] -->|"after()"| Charges
  Comandas["comandas/pay.tsx"] --> Acao["e/.../acao/route.ts"]
  Entregas["entregas/deliveries.tsx"] --> Acao
  PDV["pdv/sale.tsx"] --> AcaoPdv["e/.../pdv/acao/route.ts"]
  Acao --> Staff["src/features/service/staff.ts"]
  AcaoPdv --> PdvF["src/features/pdv/pdv.ts"]
  Staff --> SQLs["public.add_payment, delivery_step"]
  PdvF --> SQLp["public.pdv_sale"]
  SQLc --> DB[("online_charges, payments, tabs")]
  SQLs --> DB
  SQLp --> DB
```

Cliente e equipe gravam na mesma comanda por funções diferentes. As funções da equipe não consultam `online_charges`, e `claim_charges` só devolve cobrança `pending`.

## TO BE — Componentes propostos

```mermaid
flowchart LR
  Mesa["mesa/pay.tsx (alterado, T32)"] --> Pagar["pagar e vinculo (T30, T50)"]
  Pagar --> Charges["charges.ts (alterado, T07, T09, T30)"]
  Rota -->|"só dono ou gerente local"| Cancel["cancel.ts (novo, T15)"]
  Charges --> MPc["mercado-pago.ts (alterado, T06, T09)"]
  Cancel --> MPc
  Charges --> Intent["payment_intents e start_charge (novo/alterado, T29)"]
  Intent --> Money["private.tab_money (novo, T11)"]
  Aviso["Comandas, PDV e Entregas (alterado, T34, T54, T55)"] --> Staff["add_payment, pdv_sale, delivery_step (alterado, T52)"]
  Staff --> Money
  Charges --> Move["private.move_charge e charge_events (novo, T04)"]
  Tela["e/.../pagamentos (novo, T20, T24, T48)"] --> Rota["pagamentos/acao (novo, T13)"]
  Rota --> Resolve["resolve.ts (novo, T13, T18)"]
  Resolve --> Charges
  Resolve --> Manual["money_actions, tab_debts, tab_excess, payment_returns (novo, T17, T21, T42, T44)"]
  Manual --> Money
  Cron["mercado-pago/conciliar (novo, T26)"] --> Charges
  Hook["mercado-pago/avisos (novo, T63)"] --> Charges
  Cron --> Runs["reconcile_runs (novo, T25)"]
  Hook --> Notices["payment_notices e contador (novo, T62)"]
  Plat["plataforma (alterado, T38, T58, T64)"] --> Guard["payment_protection em 3 níveis (novo, T11, T37, T57)"]
  Guard --> Intent
  Guard --> Staff
```

Toda mudança de cobrança passa por `private.move_charge` (T04), e todo cálculo de saldo passa por `private.tab_money` (T11). A chave nasce desligada na T11, a T37 permite `online` e a T57 permite `completa`.

## Tasks

Os caminhos de tela usam `e/[id]` como abreviação de `src/app/e/[establishmentId]`. Em testes de banco, cada função nova tem caso de recusa por papel, por outro estabelecimento ou por sessão (RNF-05, RF-24).

### T01 — Servidor de teste com falhas, busca, cancelamento e barreira
- **Files**: `tests/fake-mercado-pago.ts`
- **Change**: acrescentar, sem mudar o comportamento padrão: perda da resposta com ordem criada e sem ordem criada, 402 no reenvio, 409, 423, 429 com `Retry-After`, atraso, `action_required` no cartão, situações da tabela de estados, busca por `external_reference` com período, busca vazia, cancelamento (`canceled_transaction` e os 409 e 404 de CT-05), estorno, contestação e barreira que segura a primeira resposta até a segunda requisição chegar.
- **Covers**: RNF-09, RNF-10, RNF-12
- **Tests**: `tests/db/online-payment.test.ts` e `tests/e2e/online-payment.spec.ts` continuam passando sem edição
- **Aceite**: nenhum arquivo fora de `tests/` muda; o servidor escuta só em `127.0.0.1`.
- **Risk**: Baixo — só testes
- **Dependencies**: none

### T02 — Falhas esperadas da cobrança online
- **Files**: `tests/db/payment-duplicates.test.ts`, `tests/db/helpers.ts`
- **Change**: criar os `it.fails` H1a, H1b, H1c, H2a, H2b, D1, D3, D4, D5, D6, D8 e D9 da tabela "Falhas esperadas", cada um com teste irmão normal que prova o cenário. Criar em `helpers.ts` a função `protectPayments(est, nível)`, vazia nesta fase, e chamá-la com `online` ou `completa` na preparação dos casos que dependem da chave.
- **Covers**: RNF-09, RNF-10
- **Tests**: o próprio arquivo; D3 usa a barreira e repete 20 vezes
- **Aceite**: cada `it.fails` contém só a asserção final do defeito; a preparação fica fora dele e deixa o teste vermelho se quebrar; o nome cita o defeito e a fase que o converte.
- **Risk**: Médio — `it.fails` genérico esconde erro de preparação
- **Dependencies**: T01

### T03 — Falhas esperadas da equipe, da conta e do agendamento
- **Files**: `tests/db/payment-duplicates.test.ts`, `tests/unit/schedule.test.ts`
- **Change**: criar os `it.fails` D2a, D2b, D2c, D7a, D7b, D10 e D12, com testes irmãos. D2c precisa de comanda com dois pedidos de R$ 25,00 e R$ 15,00, Pix de R$ 40,00 em aberto, o pedido de R$ 15,00 cancelado e venda nova de R$ 10,00 paga: sem o cancelamento, a venda cabe no disponível e não mostra o defeito. D10 lê `vercel.json` e espera 1 agendamento.
- **Covers**: RNF-09, RNF-10
- **Tests**: os próprios arquivos
- **Aceite**: 19 `it.fails` no total; `pnpm test` e `pnpm test:db` verdes; nenhum arquivo fora de `tests/` muda.
- **Risk**: Baixo
- **Dependencies**: T02

### T04 — Estados detalhados, conta de origem e histórico
- **Files**: `db/migrations/20261227000001_charge_states.sql`, `tests/db/payment-states.test.ts`
- **Change**: em `online_charges`, acrescentar `state`, `mp_user_id`, `state_at`, `confirmed_state` (última situação confirmada pelo Mercado Pago) e `review_reason` (motivo da marca de resolução manual que não depende de prazo). Criar `public.charge_events`, só de inclusão, com gatilho que recusa alterar e apagar. Criar `private.move_charge(cobrança, estado, origem, motivo, ordem, código)`, que trava comanda e depois cobrança, mantém `status` com os 4 valores atuais, aceita aprovação a partir de qualquer estado, ignora aviso antigo depois da aprovação e grava 1 evento por transição. Redefinir `start_charge`, `charge_created`, `charge_paid`, `charge_failed` e `charge_ended` com a mesma assinatura e o mesmo efeito, gravando estado e evento. `charge_ended` chamada pelo app anterior deixa `state` nulo, porque o motivo não é conhecido. Preencher as linhas existentes: `creating` como em criação, `pending` como aguardando Pix ou em análise, `paid` como aprovado, `ended` sem estado. A conta de origem das antigas sai do `audit_log` (`payment_account.connected`); sem prova, fica nula.
- **Covers**: RF-14, RF-19, RF-24, RNF-03, RNF-04, RNF-05
- **Tests**: `tests/db/payment-states.test.ts` — cada transição válida e inválida, 1 pagamento em confirmações repetidas, simultâneas e tardias, evento sem dado sensível, evento não alterável, linhas no formato antigo
- **Aceite**: `creating` com mais de 60 s é lido como incerto; aprovado não regride; consulta sem mudança não gera evento.
- **Risk**: Alto — toca a confirmação de pagamento
- **Dependencies**: T03

### T05 — Teste de compatibilidade com o app anterior
- **Files**: `tests/db/payment-compat.test.ts`
- **Change**: chamar as funções com as assinaturas e a sequência do app anterior (criar, registrar ordem, consultar, confirmar, encerrar, receber, entregar, vender) e fixar as respostas de hoje. Toda fase com migration mantém este arquivo verde sem editar asserções.
- **Covers**: RNF-03, RNF-14
- **Tests**: o próprio arquivo
- **Aceite**: nenhuma coluna removida ou renomeada; respostas iguais às atuais com a chave ausente.
- **Risk**: Baixo
- **Dependencies**: T04

### T06 — Mapa único de situações e erros do Mercado Pago
- **Files**: `src/features/online-payment/mercado-pago.ts`, `src/features/online-payment/order-state.ts`, `tests/unit/order-state.test.ts`
- **Change**: criar função pura que converte `status` e `status_detail` no estado da SPEC, com par desconhecido virando incerto. Fazer `createPixOrder`, `createCardOrder` e a consulta usarem o mesmo mapa. `MercadoPagoError` passa a levar `status` e `retryAfter`. Corpo ilegível em 200 ou 201 vira erro sem prova. `refunded` sem pagamento registrado encerra como estornado, como hoje. `partially_refunded` e `charged_back` em cobrança sem pagamento devolvem, até a T45, incerto com motivo de resolução manual.
- **Covers**: RF-09, RF-12, RF-15, RF-16
- **Tests**: `tests/unit/order-state.test.ts` — uma linha por par da tabela, inclusive `canceled_transaction` e par desconhecido
- **Aceite**: cartão em `action_required` é em análise; nenhuma mensagem de erro leva token, documento, e-mail ou código Pix.
- **Risk**: Médio — inferência sobre situações finais
- **Dependencies**: T04

### T07 — Envio sem prova vira incerto e prova libera na hora
- **Files**: `db/migrations/20261227000001_claim_charges_with_kind.sql`, `src/features/online-payment/charges.ts`, `src/app/mesa/pay.tsx`, `tests/db/payment-states.test.ts`, `tests/db/payment-duplicates.test.ts`, `tests/db/online-payment.test.ts`
- **Change**: Obter o meio via `private.claim_charges_with_kind` e repassá-lo a `orderState`. Cobrir cartão incerto que volta a `in_review` com `waiting_payment` ou `waiting_transfer`. Trocar as chamadas diretas por `private.move_charge`. Seguir a tabela "Resposta ao envio": 402 no único envio recusa; timeout, 409, 423, 429, 5xx e demais ficam incertos, para Pix e cartão; erro antes de enviar fica não enviado. Retirar o reenvio imediato do cartão. Na conciliação, prova de recusa, cancelamento ou expiração encerra na mesma consulta, sem o prazo de `charge_failed`. Estorno parcial ou contestação grava `review_reason`, sem aprovar nem liberar. Pix incerto responde `unknown`; o texto da tela deixa de falar só de cartão. Converter D4, D5 e D6 em `it`.
- **Covers**: RF-09, RF-12, RF-13, RF-14, RF-15, RF-16, RNF-06, RNF-11
- **Tests**: `tests/db/payment-states.test.ts` — uma linha por resposta ao envio, estorno parcial e contestação sem pagamento; `online-payment.test.ts:107` passa a esperar `unknown`, com nova tentativa ainda aceita porque a chave está desligada
- **Aceite**: cada resposta sem prova mantém a cobrança não resolvida; tentativa encerrada antes do envio permite nova cobrança; logs sem dado sensível.
- **Risk**: Médio — sem reenvio, mais cartões ficam incertos até a T09
- **Dependencies**: T06

### T08 — Seleção de cobranças com intervalo progressivo
- **Files**: `db/migrations/20261227000002_charge_claims.sql`, `tests/db/payment-search.test.ts`
- **Change**: acrescentar `retry_at` e `checked_ok_at`; criar `public.charge_orders` (várias ordens da mesma referência). Criar `private.claim_unresolved(estabelecimento, sessão, cobrança, sob demanda, limite)`, que devolve cobranças não resolvidas com ou sem ordem, só da conta conectada que as gerou, com intervalo igual ao maior entre 6 s, 1/50 da idade e `retry_at`. Criar `private.charge_checked` (resultado da consulta e `Retry-After`) e `private.charge_found` (ordem encontrada pela referência). Trocar o índice parcial por outro que cubra as não resolvidas, mantendo o antigo. `claim_charges` continua igual.
- **Covers**: RF-10, RF-16, RF-22, RF-24, RF-39, RNF-05, RNF-08, CT-06
- **Tests**: `tests/db/payment-search.test.ts` — intervalo por idade, `Retry-After`, conta trocada não consultada, outro estabelecimento não devolvido
- **Aceite**: a mesma cobrança não é devolvida 2 vezes em menos de 6 s, somando chamadas simultâneas.
- **Risk**: Médio
- **Dependencies**: T07

### T09 — Busca pela referência e conciliação por estabelecimento
- **Files**: `src/features/online-payment/mercado-pago.ts`, `src/features/online-payment/charges.ts`, `src/features/online-payment/account.ts`, `tests/db/payment-search.test.ts`
- **Change**: criar `searchOrders` (`GET /v1/orders` com `external_reference`, `begin_date` e `end_date`, período de até 30 dias que cobre a criação). `reconcile` consulta por id ou, sem ordem, pela referência; agrupa por estabelecimento e usa a chave de cada um, conferindo a conta de origem. Aceita só referência e valor iguais. Busca vazia não muda o estado. Duas ordens sem as duas aprovadas marcam para resolução manual; duas aprovadas registram 1 pagamento e guardam a segunda em `charge_orders`. Formato inesperado da busca conta como falha de consulta.
- **Covers**: RF-10, RF-11, RF-12, RF-14, RF-16, RF-20, RNF-02, CT-04
- **Tests**: `tests/db/payment-search.test.ts` — cartão e Pix encontrados, valor ou referência diferente, buscas vazias repetidas, 500, timeout, 429, duas ordens, dois estabelecimentos com chaves diferentes
- **Aceite**: cartão sem resposta e cobrado entra na comanda 1 vez na primeira conciliação que acha a ordem; falha de um estabelecimento não impede o outro.
- **Risk**: Alto — formato da busca ainda não conferido em ambiente de teste (passo P3)
- **Dependencies**: T08

### T10 — Conciliação do delivery incerto e fim do defeito H1a
- **Files**: `src/app/delivery/[code]/[orderId]/estado/route.ts`, `tests/db/payment-duplicates.test.ts`, `README.md`, `docs/agents/domain_rules.md`
- **Change**: disparar a conciliação do delivery mesmo sem cobrança visível na tela; o banco já espaça as consultas. Converter H1a em `it`. Atualizar o limite conhecido "cartão sem resposta não é conciliado".
- **Covers**: RF-10, RF-16, RNF-11
- **Tests**: `tests/db/payment-duplicates.test.ts` — H1a; `tests/db/delivery.test.ts` continua verde
- **Aceite**: cobrança incerta do delivery é consultada quando a tela consulta o estado.
- **Risk**: Baixo
- **Dependencies**: T09

### T11 — Cálculo único dos valores e chave desligada
- **Files**: `db/migrations/20261227000003_tab_money.sql`, `tests/db/tab-money.test.ts`, `tests/db/helpers.ts`
- **Change**: criar `private.tab_money(comanda)`, que devolve total, pago, devolvido, reservado, disponível, saldo por estorno, pendente, prejuízo, cortesia e excedente; os campos ainda sem origem valem 0. Reservado soma toda cobrança não resolvida, de qualquer sessão e idade. Criar `public.payment_protection` (nível `online` ou `completa` por estabelecimento; sem linha, `desligada`) e `private.protection_level(est)`, sem nenhuma função que permita subir. `protectPayments` passa a gravar o nível pedido, com o usuário administrador do banco de teste.
- **Covers**: RF-01, RF-07, RF-24, RF-41, RNF-05
- **Tests**: `tests/db/tab-money.test.ts` — cobranças de 11 min e 24 h somadas, disponível nunca negativo, estabelecimento novo desligado
- **Aceite**: nenhuma função atual usa a chave nesta fase; `payment-compat.test.ts` fica verde.
- **Risk**: Médio — cálculo usado por todas as fases seguintes
- **Dependencies**: T05

### T12 — Prazo de resolução manual e lista de casos
- **Files**: `db/migrations/20261227000004_charge_deadline.sql`, `tests/db/payment-deadline.test.ts`
- **Change**: criar `private.needs_decision(cobrança)`, calculada na leitura pela tabela de RF-17 ou por `review_reason` preenchido, e `public.payment_cases(est)`, só para dono e gerente, com valor, comanda, data, tentativas, estado, motivo da marca e histórico. Criar `public.claim_now(est, cobrança)`, que confere papel e ignora o intervalo progressivo, mas respeita 6 s e `Retry-After`. Gravar 1 evento quando a marca é observada pela primeira vez.
- **Covers**: RF-17, RF-19, RF-24, RF-42, RNF-05
- **Tests**: `tests/db/payment-deadline.test.ts` — os 3 prazos, consulta não reinicia prazo, incerto que passa a em análise usa 30 min, sem chave de acesso válida, contestação sem pagamento marcada na hora
- **Aceite**: nenhum prazo vencido muda estado nem libera valor.
- **Risk**: Baixo
- **Dependencies**: T10, T11

### T13 — Conciliar agora
- **Files**: `src/features/online-payment/resolve.ts`, `src/features/online-payment/charges.ts`, `src/app/e/[establishmentId]/pagamentos/acao/route.ts`, `tests/db/payment-deadline.test.ts`
- **Change**: criar a rota no formato dos handlers JSON da equipe (`isOwnJson`, `sessionUser`, tamanho, Zod por `kind`). O tipo `reconcile` consulta as pendências do estabelecimento ou a cobrança escolhida, dentro do app, e devolve consultadas, resolvidas e falhas.
- **Covers**: RF-42, RF-24, RNF-08
- **Tests**: `tests/db/payment-deadline.test.ts` — papéis recusados, cobrança de outro estabelecimento, toques repetidos, disputa com a consulta da tela
- **Aceite**: não chama a Vercel; pedido simultâneo deixa 1 pagamento e 1 evento por transição.
- **Risk**: Baixo
- **Dependencies**: T12

### T14 — Autorização de cancelamento e estorno por papel, dia e caixa
- **Files**: `db/migrations/20261227000005_pix_cancel.sql`, `tests/db/pix-cancel.test.ts`, testes de venda e anulação de pagamento afetados
- **Change**: mapear funções de venda, pedido, PDV, entrega, anulação de pagamento e devolução manual. Na migration nova, restringir toda autorização financeira a dono ou gerente ativo da barraca do recurso, inclusive caminhos legados. Rever `cancel_order`, `decide_cancel`, `reject_order` quando anula venda, `private.ask_cancel` (só solicita). Preservar assinaturas e ações operacionais sem efeito financeiro. Criar `public.charge_cancels`, `public.begin_pix_cancel` e `private.finish_pix_cancel` restrita ao servidor e à tentativa autorizada. Validar identidade autenticada, papel atual e recurso na transação. Auditar conforme RF-25 e RF-30, inclusive falhas. Nenhuma via de cliente cancela diretamente. Aplicar em todos os níveis. Implementar K2 no banco. Gerente cancela pedido apenas no dia local da venda. Para estorno ou anulação, exigir o dia local do pagamento e o caixa original aberto e comprovado. Fora desses limites, só dono. Cancelar Pix pendente independe do dia e caixa. Tratar operações combinadas pela interseção das permissões. Serializar com o fechamento e conferir data após travas. Criar `private.safe_text` já aqui conforme RF-45. Justificativa obrigatória inclusive para o dono. Proteger o histórico contra edição e exclusão.
- **Covers**: RF-25, RF-30, RF-24, RF-41, RF-45, RNF-05, K1, K2
- **Tests**: `tests/db/pix-cancel.test.ts` e testes de cada função afetada. Dono e gerente local autorizam. Negar cliente original e vinculado, garçom, caixa, entregador, bar, cozinha, papel revogado e gestores de outra barraca. Conferir acesso direto ao banco, ausência de efeito financeiro e auditoria. Cobrir meia-noite local com caixa aberto, fechamento no mesmo dia, caixa substituto ou ausente, data adulterada, fechamento concorrente, dono autorizado, gerente no prazo, Pix pendente de ontem, Pix pago, estorno parcial, motivo ausente e imutabilidade. Negar cartão e Pix sem ordem nesta via.
- **Aceite**: nenhuma chamada ao provedor ou alteração de saldo em recusa. Duas confirmações simultâneas da mesma operação geram uma única tentativa. Sem aprovação, a solicitação não cancela nada. Atualizar apenas expectativas de permissão que K1 revogou e manter cobertura de compatibilidade.
- **Risk**: Médio
- **Dependencies**: T13

### T15 — Cancelamento da ordem no Mercado Pago
- **Files**: `src/features/online-payment/mercado-pago.ts`, `src/features/online-payment/cancel.ts`, `tests/db/pix-cancel.test.ts`
- **Change**: criar `cancelOrder` (`POST /v1/orders/{id}/cancel`, com `X-Idempotency-Key` própria) e o fluxo começar, chamar fora de transação e concluir. Cancelada, expirada ou recusada libera. `order_already_canceled` leva a uma consulta. `cannot_cancel_order`, 404, timeout, 5xx e resposta desconhecida mantêm a reserva. Consulta que mostre crédito registra o pagamento e responde `paid`.
- **Covers**: RF-25, RF-14, RF-16, RNF-02, RNF-06, RNF-12, CT-05
- **Tests**: `tests/db/pix-cancel.test.ts` — cada resposta de CT-05, inclusive 409 `idempotency_key_already_used` sem liberar por suposição, Pix pago durante o cancelamento, dono e gerente simultâneos, cliente e funcionário sem permissão recusados
- **Aceite**: nenhum valor é liberado sem confirmação; o app não cancela Pix sozinho por tempo.
- **Risk**: Alto — API não cita Pix de forma expressa (passo P3)
- **Dependencies**: T14

### T16 — Ação financeira exclusiva de dono e gerente
- **Files**: `src/app/e/[establishmentId]/pagamentos/acao/route.ts`, `src/features/online-payment/resolve.ts`, rotas, ações e telas existentes de venda e estorno afetadas, `tests/db/pix-cancel.test.ts`, `tests/e2e/payments.spec.ts`, `docs/agents/domain_rules.md`
- **Change**: implementar CT-07 apenas pela ação autenticada da equipe. Não criar cancelamento de Pix para mesa ou delivery do cliente. Nas ações existentes, restringir autorização de cancelamento e estorno segundo K1. Usar a sessão real, conferir origem, papel ativo e estabelecimento no servidor e no banco, sem confiar no corpo. Ocultar os controles para outros papéis, orientar a chamar dono ou gerente e preservar solicitações sem efeito financeiro. Exigir `reason` conforme RF-45. Verificar K2 em todas as vias, inclusive chamadas diretas e confirmação em tela antiga. Documentar revisão de acessos externos. Não emitir estorno pelo app.
- **Covers**: RF-25, RF-30, CT-06, CT-07, RF-24, UI-10, K1, K2
- **Tests**: origem diferente recebe 403. Cobrir CT-07, chamadas diretas com papel inválido, troca de barraca ou papel após abrir a tela, rotas de cliente ausentes, solicitação sem efeito e autorização válida por cada gestor. Testar as telas com caixa e garçom sem ações financeiras de cancelamento ou estorno.
- **Aceite**: tentativas sem autorização não chamam o Mercado Pago. Nenhum papel pode decidir em outra barraca. Estorno externo confirmado continua conciliável.
- **Risk**: Alto — revisar todas as rotas antigas e as permissões de banco.
- **Dependencies**: T15

### T17 — Decisão manual, registro e proteção da conta conectada
- **Files**: `db/migrations/20261227000006_charge_resolution.sql`, `tests/db/payment-resolve.test.ts`
- **Change**: criar `public.money_actions`, só de inclusão, com os campos de RF-45, e reutilizar `private.safe_text` de T14 (10 a 500 caracteres, recusa sequência com formato de cartão, CPF ou CNPJ). Criar `public.resolve_charge(cobrança, decisão, motivo, evidência, estado visto)`: exige marca de resolução manual; `in_review` se a última situação confirmada for em análise; Pix aberto exige cancelamento com resultado gravado; "cobrado" registra 1 pagamento ligado à cobrança; "não cobrado" libera e continua consultável por 30 dias; não reabre comanda. Crédito posterior a "não cobrado" é registrado; crédito posterior a "cobrado" só confirma o pagamento existente. `remove_payment_account` e `save_payment_account` com outro `mp_user_id` respondem `pix_open` se houver cobrança não resolvida ou "não cobrado" em acompanhamento.
- **Covers**: RF-18, RF-19, RF-22, RF-24, RF-40, RF-45, RNF-05, CT-06
- **Tests**: `tests/db/payment-resolve.test.ts` — papéis recusados, texto vazio, curto e com número proibido, 2 decisões simultâneas, decisão contra crédito, crédito no 29º dia, reconexão da mesma conta aceita
- **Aceite**: valores antes e depois são lidos na mesma transação; o registro não pode ser alterado nem apagado.
- **Risk**: Alto — decisão humana move saldo
- **Dependencies**: T16

### T18 — Fluxo de decisão no app e fim de D7
- **Files**: `src/features/online-payment/resolve.ts`, `src/features/online-payment/account.ts`, `src/app/e/[establishmentId]/pagamentos/acao/route.ts`, `src/app/mercado-pago/retorno/route.ts`, `src/features/messages.ts`, `tests/db/payment-resolve.test.ts`, `tests/db/payment-duplicates.test.ts`
- **Change**: tipo `resolve`: confirmar autorização explícita do dono ou gerente da barraca antes de tentar cancelar Pix. Exigir o motivo também no cancelamento indireto e manter K2. Não usar resolução como atalho para cancelar. Depois consultar o Mercado Pago, tentar cancelar se for Pix aberto e só então decidir; prova nova responde `stale`. Mostrar `pix_open` ao conectar outra conta, sem prometer 30 minutos no texto. Converter D7a e D7b em `it`.
- **Covers**: RF-18, RF-22, RNF-11, RNF-12, RNF-16, CT-06
- **Tests**: `tests/db/payment-resolve.test.ts` — prova vence a decisão, consulta que falha não impede a decisão permitida, `in_review` mesmo com o Mercado Pago fora do ar
- **Aceite**: nenhuma decisão é gravada antes do resultado da consulta ou da falha dela.
- **Risk**: Médio
- **Dependencies**: T17

### T19 — Aviso de cobrança a resolver
- **Files**: `db/migrations/20261227000007_payment_alert.sql`, `src/features/push/input.ts`, `tests/db/payment-deadline.test.ts`, `tests/unit/push.test.ts`
- **Change**: redefinir `public.staff_feed` com 1 chave `resolver:<cobrança>` para dono e gerente enquanto a marca existir, e incluir o caso em `rev`. Texto do push sem nome, mesa ou valor.
- **Covers**: UI-05, RF-17, RF-24
- **Tests**: `tests/db/payment-deadline.test.ts` — aviso some ao resolver; caixa, garçom e entregador não recebem
- **Aceite**: a mesma cobrança mantém 1 chave estável.
- **Risk**: Baixo — o app anterior mostra "Há uma novidade"
- **Dependencies**: T18

### T20 — Tela Pagamentos: conciliar e decidir
- **Files**: `src/app/e/[establishmentId]/pagamentos/page.tsx`, `src/app/e/[establishmentId]/pagamentos/cases.tsx`, `src/app/e/[establishmentId]/pagamentos/use-money.ts`, `src/auth/permissions.ts`, `src/features/panel/nav.ts`, `tests/unit/permissions.test.ts`, `tests/e2e/payments.spec.ts`
- **Change**: criar a tela só para dono e gerente (ação `payments.resolve`), com casos, histórico, "Conciliar agora" e decisão. Mostrar valores atuais e como ficarão, pedir confirmação, justificativa e evidência, avisar para não digitar cartão nem documento e explicar por que "não cobrado" não aparece em análise. O prazo de espera do navegador cobre a chamada ao Mercado Pago.
- **Covers**: UI-04, UI-05, RF-18, RF-42
- **Tests**: `tests/e2e/payments.spec.ts` — dono decide; garçom não vê a área e recebe 404
- **Aceite**: a tela funciona em celular e não mostra código Pix, token ou documento.
- **Risk**: Baixo
- **Dependencies**: T19

### T21 — Pendência financeira e liberação da mesa
- **Files**: `db/migrations/20261227000008_tab_debts.sql`, `tests/db/tab-debts.test.ts`
- **Change**: criar `public.tab_debts` e `public.tab_debt_moves`, só de inclusão nos lançamentos. Criar `public.release_tab(comanda, justificativa, evidência opcional)` para dono e gerente: exige cobrança não resolvida e disponível zero, encerra a comanda, congela a taxa, encerra as sessões, cria a pendência e deixa a mesa livre, e não "Paga". Crédito posterior reduz a pendência na mesma transação do pagamento. `reopen_tab` responde `stale` com pendência. `session_paid` e `session_receipt` não tratam comanda liberada como conta paga. `list_tabs` identifica a comanda com pendência, mesmo depois de 12 h.
- **Covers**: RF-27, RF-28, RF-24, RF-45, RNF-05, UI-09
- **Tests**: `tests/db/tab-debts.test.ts` — próxima ocupação sem dados da anterior, crédito tardio na comanda original, liberação recusada com valor disponível, registro "sem evidência"
- **Aceite**: a liberação não altera itens, consumo nem estoque; pedido novo na mesa abre outra comanda.
- **Risk**: Alto — muda o encerramento da comanda
- **Dependencies**: T20

### T22 — Reversão da decisão de cobrança no banco
- **Files**: `db/migrations/20261227000008_tab_debts.sql`, `tests/db/payment-revert.test.ts`
- **Change**: na mesma migration da T21, criar `public.revert_action(ação, motivo, evidência)`, que nesta fase aceita só decisão de cobrança e responde `bad` às demais. Reverter "cobrado" anula o pagamento sem apagar e volta a reservar; crédito posterior reativa a mesma linha, porque `payments.charge_id` é único. Reverter "não cobrado" volta a reservar. A cobrança volta à conciliação com a marca de resolução manual. Comanda fechada não reabre e ganha pendência. Crédito confirmado pelo Mercado Pago não é reversível.
- **Covers**: RF-33, RF-45, RF-24, RNF-05
- **Tests**: `tests/db/payment-revert.test.ts` — "cobrado" e "não cobrado", crédito depois da reversão, reversão dupla recusada, valor já pago de outra forma deixa o disponível em zero, comanda fechada
- **Aceite**: o registro original permanece; depois de reversão e crédito há exatamente 1 pagamento válido.
- **Risk**: Alto — desfaz lançamento financeiro
- **Dependencies**: T21

### T23 — Ações de liberar mesa e reverter
- **Files**: `src/features/online-payment/resolve.ts`, `src/app/e/[establishmentId]/pagamentos/acao/route.ts`, `src/features/service/staff.ts`, `tests/db/tab-debts.test.ts`, `tests/db/payment-revert.test.ts`, `tests/db/floor.test.ts`
- **Change**: criar os tipos `release-tab` e `revert` e os tipos de leitura da pendência em `listTabs`.
- **Covers**: RF-27, RF-33, CT-06
- **Tests**: `tests/db/tab-debts.test.ts` e `tests/db/payment-revert.test.ts` — papéis recusados, justificativa vazia, liberação simultânea a crédito e a pedido novo, reversão concorrente ao crédito
- **Aceite**: responde só `ok`, `stale`, `forbidden` ou `bad`.
- **Risk**: Médio
- **Dependencies**: T22

### T24 — Telas de liberação, reversão e listas só de leitura
- **Files**: `db/migrations/20261227000008_tab_debts.sql`, `src/app/e/[establishmentId]/comandas/page.tsx`, `src/app/e/[establishmentId]/comandas/release.tsx`, `src/app/e/[establishmentId]/pagamentos/page.tsx`, `src/app/e/[establishmentId]/pagamentos/cases.tsx`, `src/app/e/[establishmentId]/pagamentos/watch.tsx`, `tests/db/tab-debts.test.ts`, `tests/e2e/payments.spec.ts`
- **Change**: na mesma migration, criar `public.money_watch(est)`, só para dono e gerente, com pendências abertas e comandas com pago acima do total, valor e idade. Mostrar as 2 listas em Pagamentos, sem ações. Oferecer "Reverter" nos casos decididos. Em Comandas, identificar comanda com pendência e oferecer "Liberar com pendência" quando o banco permitir, com justificativa obrigatória e evidência opcional.
- **Covers**: UI-04, UI-09, RF-27, RF-28, RF-33
- **Tests**: `tests/e2e/payments.spec.ts` — mesa liberada recebe nova ocupação sem dados da anterior; dono reverte; `tests/db/tab-debts.test.ts` — listas recusadas a outros papéis
- **Aceite**: as listas não têm botão de baixa nem de devolução; a tela não sugere cancelar item para dar cortesia.
- **Risk**: Médio
- **Dependencies**: T23

### T25 — Execução global com trava e rodízio
- **Files**: `db/migrations/20261227000009_reconcile_runs.sql`, `tests/db/reconcile-schedule.test.ts`
- **Change**: criar `private.reconcile_runs`, com id externo único, início, fim, resultado, contagens e frequência informada, e uma linha de trava com vencimento. Criar `private.begin_run`, `private.claim_batch` (lote limitado, rodízio por estabelecimento, começando pelas consultadas há mais tempo, inclusive suspensos) e `private.end_run`. `claim_batch` inclui "não cobrado" de até 30 dias.
- **Covers**: RF-20, RF-39, RF-40, RF-24, RF-37, RNF-05
- **Tests**: `tests/db/reconcile-schedule.test.ts` — sobreposição, trava vencida, `ce-id` repetido, 2 estabelecimentos com chaves diferentes, um com muitas pendências, frequências de 5 min, 15 min e 24 h
- **Aceite**: sem pendência elegível, nenhuma chamada ao Mercado Pago.
- **Risk**: Médio
- **Dependencies**: T24

### T26 — Rota do agendador
- **Files**: `src/app/mercado-pago/conciliar/route.ts`, `src/features/online-payment/schedule.ts`, `src/features/online-payment/charges.ts`, `src/env.ts`, `src/middleware.ts`, `.env.example`, `tests/db/reconcile-schedule.test.ts`, `tests/unit/env.test.ts`
- **Change**: criar `GET` e `POST` com Bearer em comparação de tempo constante, antes de qualquer acesso ao banco. Limitar cobranças e tempo por execução, com folga para a trava, e avisar a equipe dos estabelecimentos alterados. `CRON_SECRET` opcional no ambiente, com 16 caracteres ou mais. Nos testes, usar `vi.stubEnv` e `vi.resetModules`, porque `env()` guarda o resultado.
- **Covers**: RF-20, CT-01, RNF-02, RNF-06, RNF-12
- **Tests**: `tests/db/reconcile-schedule.test.ts` — 401 sem segredo ou com segredo errado, 200 sobreposta com zeros, 500 sem corpo, sem redirecionar para `/entrar`
- **Aceite**: a resposta traz só 3 contagens e `Cache-Control: no-store`.
- **Risk**: Médio — rota pública
- **Dependencies**: T25

### T27 — Agendamento único e fim de D10
- **Files**: `vercel.json`, `src/features/online-payment/schedule.ts`, `tests/unit/schedule.test.ts`, `README.md`, `docs/agents/architecture.md`
- **Change**: declarar 1 agendamento `*/15 * * * *` em `GET`. O app lê a frequência desse arquivo e a informa em cada execução; outro agendador pode informar a dele por configuração. Converter D10 em `it` e testar quantidade, frequência mínima do plano e teto mensal. Documentar limites do Hobby e do Neon Free, evolução e como desligar.
- **Covers**: RNF-15, RNF-16, RF-39, RNF-11, RNF-14
- **Tests**: `tests/unit/schedule.test.ts` — até 2.976 execuções em 31 dias, falha com 2 agendamentos
- **Aceite**: existe 1 agendamento e ele não depende do número de estabelecimentos.
- **Risk**: Médio — o merge ativa o agendamento em produção
- **Dependencies**: T26

### T28 — Cancelamento de pedido na ordem fixa de travas
- **Files**: `db/migrations/20261227000010_payment_intents.sql`, `tests/db/tab-locks.test.ts`
- **Change**: redefinir `cancel_order`, `decide_cancel` e `reject_order` para travar pedido e depois comanda, preservando as restrições K1 e K2 da T14 e as respostas atuais. Conferir que `set_tab_service`, `ask_cancel` e o gatilho da entrega seguem a mesma ordem.
- **Covers**: RNF-01, RF-30, RNF-03
- **Tests**: `tests/db/tab-locks.test.ts` — 100 repetições de cancelamento contra cobrança online e contra recebimento, com 0 deadlocks; manter os testes de autorização de K1 verdes, inclusive nas funções redefinidas
- **Aceite**: total, pago e reservado terminam coerentes em qualquer ordem dos eventos.
- **Risk**: Médio — altera função usada pela cozinha e pelo salão
- **Dependencies**: T27

### T29 — Parcela persistente e reserva online
- **Files**: `db/migrations/20261227000010_payment_intents.sql`, `tests/db/payment-intents.test.ts`
- **Change**: na mesma migration, criar `public.payment_intents` e `public.payment_intent_sessions`; acrescentar `intent_id`, `request_key` e a marca do nível de criação em `online_charges`. Índices únicos parciais garantem 1 cobrança não resolvida por parcela e 1 parcela não resolvida por sessão e comanda, só para as criadas em `online` ou `completa`. `start_charge` ganha `key` opcional, com valor padrão, e lê o nível depois de travar a comanda. Em `online` e `completa`: aceita só o que cabe no disponível, responde `changed` ou `waiting` antes de gravar, devolve o mesmo Pix, bloqueia sessões da parcela com cobrança não resolvida, trata Pix aberto de outro valor ou meio como `waiting` e considera cobranças sem parcela da mesma sessão. Em `desligada`, grava a parcela e segue as regras atuais. `split_locked` trava enquanto houver cobrança não resolvida, nos 2 níveis ligados. `customer_tab`, `delivery_track` e `customer_feed` ganham campos novos com a tentativa, o disponível e o aviso de outro pagamento, sem mudar os atuais.
- **Covers**: RF-01, RF-02, RF-03, RF-04, RF-05, RF-07, RF-08, RF-23, RF-26, RF-41, RF-24, RNF-01, RNF-05, CT-06
- **Tests**: `tests/db/payment-intents.test.ts` — cartão nos 3 estados com e sem marca contra 4 pedidos novos, repetição da mesma `key`, `key` em outra sessão, trocar meio mantém a parcela, trocar valor cria outra, identificador de outra comanda recusado, subir o nível com cobranças em aberto
- **Aceite**: com a chave desligada, `payment-compat.test.ts` fica verde; a parcela sobrevive ao fim da sessão.
- **Risk**: Alto — regra central do bloqueio
- **Dependencies**: T28

### T30 — Chave do pedido e resultado repetível no app
- **Files**: `src/features/online-payment/charges.ts`, `src/features/customer/session.ts`, `src/features/delivery/types.ts`, `src/features/delivery/delivery.ts`, `tests/db/payment-intents.test.ts`
- **Change**: aceitar `key` nos 2 tipos e devolver o resultado da cobrança original pelo estado dela. Tipar os campos novos do banco.
- **Covers**: RF-08, RNF-02, RNF-12, CT-03
- **Tests**: `tests/db/payment-intents.test.ts` — cartão parcial aprovado cuja resposta se perdeu; `key` com valor diferente responde `invalid`; servidor parado por 5 s não impede outra sessão de travar a comanda
- **Aceite**: pedido sem `key` continua aceito.
- **Risk**: Médio
- **Dependencies**: T29

### T31 — Corridas e conversão de H1b, H1c, H2, D1, D3, D8 e D9
- **Files**: `tests/db/payment-intents.test.ts`, `tests/db/payment-duplicates.test.ts`, `tests/db/online-payment.test.ts`
- **Change**: cobrir 10 pedidos simultâneos só Pix, só cartão e misturados, na mesma sessão e em sessões independentes. Converter os 8 `it.fails` em `it`, sem mudar as asserções, com `protectPayments(est, 'online')`. Duplicar no nível `online` os testes atuais que a SPEC lista como conflitantes.
- **Covers**: RF-02, RF-03, RF-05, RF-23, RNF-01, RNF-11, RNF-12
- **Tests**: `tests/db/payment-intents.test.ts` e `tests/db/payment-duplicates.test.ts` — corrida repetida 20 vezes; 100 repetições contra recebimento presencial sem deadlock
- **Aceite**: nenhuma cobrança online nova é aceita acima do disponível.
- **Risk**: Médio — teste instável
- **Dependencies**: T30

### T32 — Telas do cliente sem segunda cobrança
- **Files**: `src/app/mesa/pay.tsx`, `src/app/mesa/bill.tsx`, `src/app/mesa/page.tsx`, `src/app/delivery/[code]/[orderId]/tracking.tsx`, `tests/e2e/uncertain-payment.spec.ts`, `tests/e2e/online-payment.spec.ts`
- **Change**: enviar `key` por tentativa e trocá-la após recusa definitiva. Mostrar incerto, em análise e resolução manual sem opção de pagar online. Voltar do cartão em análise não reabre opções; voltar do Pix não cancela e orienta a chamar dono ou gerente. Mostrar disponível como limite e sugestão, e aviso de outro pagamento sem dizer quem, com orientação de chamar a equipe se for da própria pessoa. Motivos diferentes para recusado e expirado. Com a chave desligada, manter o caminho atual, sem cancelamento pelo cliente.
- **Covers**: UI-01, UI-02, UI-06, UI-07, UI-10, RF-04, RF-08, RF-25, RNF-16
- **Tests**: `tests/e2e/uncertain-payment.spec.ts` — recarregar mantém o aviso, nenhum botão Pix ou Cartão, cancelamento não confirmado, R$ 20,01 recusado com R$ 20,00 disponíveis
- **Aceite**: nenhum texto promete prazo de confirmação nem cita o código entre aparelhos antes da T51.
- **Risk**: Médio
- **Dependencies**: T31

### T33 — Leitura do reservado para a equipe
- **Files**: `db/migrations/20261227000011_staff_notice.sql`, `src/features/service/staff.ts`, `src/features/pdv/types.ts`, `src/features/delivery/board.ts`, `src/features/delivery/types.ts`, `tests/db/staff-notice.test.ts`
- **Change**: `list_tabs`, `pdv_view` e `delivery_board` ganham reservado, disponível e, apenas para dono ou gerente, o id e o valor do Pix cancelável, sem o código. Só leitura; nenhum recebimento muda.
- **Covers**: UI-03, UI-08, RF-24, RNF-03, RNF-05
- **Tests**: `tests/db/staff-notice.test.ts` — valores por papel, caixa, garçom e entregador sem id do Pix, outro estabelecimento recusado, campos atuais iguais
- **Aceite**: `payment-compat.test.ts` fica verde e nenhuma função de gravação é redefinida.
- **Risk**: Baixo
- **Dependencies**: T32

### T34 — Aviso e cancelamento de Pix nas telas da equipe
- **Files**: `src/app/e/[establishmentId]/comandas/page.tsx`, `src/app/e/[establishmentId]/comandas/pay.tsx`, `src/app/e/[establishmentId]/pdv/sale.tsx`, `src/app/e/[establishmentId]/entregas/deliveries.tsx`, `src/components/use-act.ts`, `tests/e2e/payments.spec.ts`, `tests/e2e/delivery.spec.ts`
- **Change**: antes de confirmar recebimento, mostrar "Pagamento online em verificação", reservado, disponível e o alerta de que receber o valor reservado pode cobrar o cliente 2 vezes. Não mudar a sugestão nem recusar. Oferecer "Cancelar Pix", com justificativa obrigatória e confirmação, somente a dono e gerente da barraca. Caixa e garçom devem chamar a gestão. O entregador vê "Pagamento online em verificação. Não cobre de novo: fale com um responsável" e "Peça a um responsável para cancelar este Pix".
- **Covers**: UI-03, UI-08, UI-10, RF-25
- **Tests**: `tests/e2e/payments.spec.ts` — caixa vê o aviso e ainda recebe em online, caixa e garçom não podem cancelar; cancelamento não confirmado mantém o aviso; `tests/e2e/delivery.spec.ts` — entregador sem opção de cancelar
- **Aceite**: o aviso aparece em qualquer nível quando há valor reservado; o código Pix não aparece para a equipe.
- **Risk**: Médio — é a única barreira contra D2 no nível `online`
- **Dependencies**: T33

### T35 — Classificação do legado
- **Files**: `db/migrations/20261227000012_legacy_charges.sql`, `tests/db/payment-legacy.test.ts`
- **Change**: gravar a data de implantação. Criar `private.adopt_legacy(est)`, repetível, que dá parcela própria a cada cobrança não resolvida sem parcela. `ended` sem ordem e sem estado, de até 30 dias, entra na busca e só muda com prova de crédito. Conta de origem trocada, desconectada ou desconhecida vai para resolução manual. Comanda paga acima do total entra só no inventário até a T42. Criar `public.payment_inventory(est)`, só de leitura, para dono e gerente. O agendador chama a adoção em lotes. RF-22 passa a considerar legado em verificação.
- **Covers**: RF-36, RF-22, RF-26, RF-24, RNF-04, RNF-05
- **Tests**: `tests/db/payment-legacy.test.ts` — cada grupo, sessão com várias legadas, execução dupla, nenhuma linha apagada ou encerrada por idade
- **Aceite**: o legado gera 1 aviso resumido por estabelecimento.
- **Risk**: Alto — dados reais antigos
- **Dependencies**: T34

### T36 — Inventário só de leitura
- **Files**: `scripts/payment-inventory.ts`, `package.json`, `src/app/e/[establishmentId]/pagamentos/page.tsx`, `tests/db/payment-legacy.test.ts`, `README.md`
- **Change**: script que abre transação somente leitura e mostra quantidade e valor por grupo e estabelecimento, sem nome, mesa ou WhatsApp. A tela Pagamentos mostra o próprio inventário.
- **Covers**: RF-36
- **Tests**: `tests/db/payment-legacy.test.ts` — script contra o banco local não altera linhas
- **Aceite**: o README diz que só responsável autorizado o executa em produção.
- **Risk**: Médio
- **Dependencies**: T35

### T37 — Função de nível, com `online` liberado
- **Files**: `db/migrations/20261227000013_payment_activation.sql`, `tests/db/payment-protection.test.ts`
- **Change**: criar `public.payment_level_status(est)`, só para admin da plataforma, com nível atual, próximo nível, última execução do agendador e condições que faltam. Criar `public.set_payment_level(est, nível, confirmações)`, só para admin da plataforma: sobe um nível por vez, desce sempre. Para `online`, o banco confere execução do agendador concluída dentro de 45 min e nenhuma cobrança não resolvida sem parcela. O que ele não confere (versão publicada, inventário revisto) exige confirmação expressa. Grava na auditoria nível anterior, novo e confirmações. `completa` é recusada até a T57.
- **Covers**: RF-41, RF-38, RF-24, RNF-05, RNF-13, RNF-14
- **Tests**: `tests/db/payment-protection.test.ts` — dono, gerente e outros recusados, cada condição ausente citada pelo nome, `completa` recusada, um estabelecimento não muda outro, descer com cobranças e parcelas abertas, subir de novo, mudança de nível durante uma cobrança
- **Aceite**: a migration não muda o nível de nenhum estabelecimento.
- **Risk**: Alto — porta de entrada do bloqueio
- **Dependencies**: T36

### T38 — Nível na tela da Plataforma
- **Files**: `src/app/plataforma/page.tsx`, `src/app/plataforma/actions.ts`, `src/features/messages.ts`, `tests/e2e/payments.spec.ts`
- **Change**: mostrar o nível, a última execução do agendador, as condições que faltam e "Avaliação controlada, ainda não pronta para produção". No nível `online`, avisar que a equipe ainda pode receber valor reservado. Subir pede as confirmações; descer pede confirmação simples.
- **Covers**: RF-41, RNF-17
- **Tests**: `tests/e2e/payments.spec.ts` — admin sobe e desce; condição não atendida mostra o motivo
- **Aceite**: nenhum texto declara a integração pronta para produção.
- **Risk**: Baixo
- **Dependencies**: T37

### T39 — Documentação da proteção mínima
- **Files**: `README.md`, `docs/agents/domain_rules.md`, `docs/agents/data_model.md`, `docs/agents/api_contracts.md`, `docs/agents/architecture.md`, `tests/unit/promises.test.ts`
- **Change**: atualizar conciliação, tabelas, rotas, níveis, limites do nível `online` e rollback por nível. Testar que telas e documentos não prometem confirmação em prazo fixo.
- **Covers**: RNF-16, RNF-14
- **Tests**: `tests/unit/promises.test.ts` — textos de tela e documentação
- **Aceite**: a documentação separa implementado, limitação e recomendação, e diz que D2 continua no nível `online`.
- **Risk**: Baixo — `/ai-context` sobrescreve `docs/agents/`
- **Dependencies**: T38

### T40 — Baixa classificada e recuperação no banco
- **Files**: `db/migrations/20261227000014_debt_outcomes.sql`, `tests/db/debt-outcomes.test.ts`
- **Change**: criar `public.write_off_debt(pendência, classificação, motivo, evidência)`, com `prejuizo` ou `cortesia` obrigatória e imutável, e `public.receive_debt(pendência, meio, valor, chave, motivo, evidência)`. Recuperação presencial só para dono e gerente, até o valor em aberto ou baixado como prejuízo; cortesia recusa. Crédito tardio reduz a classificação original e é marcado como recuperação. Acrescentar `payments.settled_at` para a data de aprovação informada pelo Mercado Pago. Preencher prejuízo e cortesia em `tab_money`.
- **Covers**: RF-43, RF-44, RF-45, RF-24, RNF-05
- **Tests**: `tests/db/debt-outcomes.test.ts` — sem classificação recusa, 2 baixas simultâneas deixam 1, recuperação parcial de R$ 15,00 em R$ 40,00, 2 recuperações simultâneas, crédito tardio em prejuízo e em cortesia, estoque, consumo, custo e comissão iguais antes e depois
- **Aceite**: a baixa não cria pagamento, não altera a comanda e não soma cortesia a prejuízo em nenhum campo.
- **Risk**: Alto — dinheiro e classificação contábil
- **Dependencies**: T39

### T41 — Ações de baixa e recuperação
- **Files**: `src/features/online-payment/resolve.ts`, `src/app/e/[establishmentId]/pagamentos/acao/route.ts`, `tests/db/debt-outcomes.test.ts`, `tests/db/online-payment.test.ts`
- **Change**: criar os tipos `write-off` e `receive-debt`, com classificação sem valor padrão no Zod.
- **Covers**: RF-43, RF-44, RNF-12, CT-06
- **Tests**: `tests/db/debt-outcomes.test.ts` — baixa concorrente ao crédito; crédito tardio informado por 2 disparos ao mesmo tempo gera 1 recuperação
- **Aceite**: classificação ausente ou diferente responde `bad`.
- **Risk**: Médio
- **Dependencies**: T40

### T42 — Excedente e destinação autorizada
- **Files**: `db/migrations/20261227000015_tab_excess.sql`, `tests/db/tab-excess.test.ts`, `tests/db/payment-legacy.test.ts`
- **Change**: criar `public.tab_excess`, `public.tab_excess_moves` e `public.payment_returns` (devolução registrada à mão). Criar `private.sync_excess(comanda)`, chamada depois de pagamento, pedido, cancelamento, taxa e devolução, com no máximo 1 excedente aberto por comanda, e um excedente próprio para cada segunda ordem aprovada. Criar `public.resolve_excess`, que aceita devolvido ou destinado com autorização, com os campos de RF-32. Em devolução manual, conferir K2 pelo pagamento original e caixa sob trava, sem confiar na data informada. Se o vínculo for ambíguo, só o dono pode registrar. Não filtrar devoluções externas confirmadas. `private.tab_totals` mantém a forma e passa a descontar o devolvido do pago. `adopt_legacy` passa a converter cada comanda já paga acima do total em 1 excedente: origem "legado" se anterior à implantação. `money_watch` deixa de listar o que virou excedente.
- **Covers**: RF-30, RF-31, RF-32, RF-36, RF-45, RF-24, UI-04, RNF-01, RNF-05
- **Tests**: `tests/db/tab-excess.test.ts` — R$ 40,00 em dinheiro e cartão tardio, cancelamento de R$ 15,00 com cartão em análise, devolução parcial, limites de K2 inclusive após fechamento e em data retroativa, destinação sem autorização recusada, consumo novo reduz o excedente; `tests/db/payment-legacy.test.ts` — conversão executada 2 vezes gera 1 excedente
- **Aceite**: nenhuma opção retém valor sem autorização; excedente não entra em gorjeta, taxa ou comissão.
- **Risk**: Alto — altera a função central de totais
- **Dependencies**: T41

### T43 — Ação de excedente e aviso antes de cancelar
- **Files**: `src/features/online-payment/resolve.ts`, `src/app/e/[establishmentId]/pagamentos/acao/route.ts`, `src/app/e/[establishmentId]/pedidos/detail.tsx`, `src/features/orders/board.ts`, `tests/db/tab-excess.test.ts`
- **Change**: criar o tipo `resolve-excess` exclusivo de dono e gerente local, com checagem no banco e no servidor e registro auditável. Aplicar K2 à devolução e indicar quando só o dono pode decidir. Antes de confirmar cancelamento de pedido em comanda com cobrança não resolvida ou paga, avisar que pode haver valor a devolver.
- **Covers**: RF-30, RF-32, CT-06
- **Tests**: `tests/db/tab-excess.test.ts` — papéis e campos recusados; 0 deadlocks em 100 repetições de cancelamento contra pagamento
- **Aceite**: nenhuma destinação vem sugerida.
- **Risk**: Médio
- **Dependencies**: T42

### T44 — Estorno, contestação e saldo por estorno
- **Files**: `db/migrations/20261227000016_payment_returns.sql`, `tests/db/payment-returns.test.ts`
- **Change**: ampliar `payment_returns` com origem Mercado Pago e criar `public.charge_disputes`, atualizada na mesma linha quando a contestação termina. Criar `private.charge_returned` e `private.charge_disputed`, idempotentes. `charge_disputed` sem pagamento registrado só aceita correspondência segura (estabelecimento, conta recebedora, valor original, número da ordem se gravado e referência): grava 1 pagamento e 1 contestação na mesma transação; senão, grava `review_reason` e não cria pagamento. Acrescentar `tabs.refund_due_cents`: aumenta só com a parte da devolução que virou dívida; cancelamento de pedido abate primeiro esse saldo; recebimento cobre primeiro o consumo não pago. `tab_people` desconta a devolução de quem pagou. Comanda encerrada não reabre e gera pendência só do que passar do excedente. `release_tab` passa a aceitar saldo por estorno sem cobrança não resolvida. `list_tabs` devolve o saldo em separado. Estorno parcial sem valor confirmado não muda saldo. Devolução registrada à mão como feita no Mercado Pago é absorvida pelo estorno confirmado.
- **Covers**: RF-15, RF-27, RF-31, RF-32, RF-35, RF-24, RNF-05
- **Tests**: `tests/db/payment-returns.test.ts` — todos os exemplos numéricos de RF-15 e RF-27, contestação com cada dado divergente ou ausente, avisos repetidos, consumo cancelado nas 2 ordens, estorno concorrente a recebimento, itens e estoque iguais
- **Aceite**: estorno nunca apaga pagamento, reabre comanda nem cria cobrança; contestação sem correspondência segura não cria receita.
- **Risk**: Alto — saldo com histórico; valor do estorno parcial depende de NC-12
- **Dependencies**: T43

### T45 — Estorno e contestação na conciliação e fim de D12
- **Files**: `src/features/online-payment/charges.ts`, `src/features/online-payment/order-state.ts`, `src/features/online-payment/mercado-pago.ts`, `tests/db/payment-returns.test.ts`, `tests/db/payment-duplicates.test.ts`, `tests/unit/order-state.test.ts`
- **Change**: ligar `refunded`, `partially_refunded` e `charged_back` às funções da T44, com a chave da conta que gerou a cobrança. Ordem já estornada sem pagamento encerra como estornada, sem criar pagamento. Estorno parcial de cobrança sem pagamento registra o valor original. Isolar a leitura do valor devolvido e da conta recebedora em funções que devolvem nulo até P13 confirmar os campos. Falha de consulta mantém o caso pendente, sem virar falta de correspondência. `settled` e `reimbursed` ficam como "concluída, resultado a conferir". Cobranças marcadas nas Fases 3 a 17 são reavaliadas na próxima consulta. Converter D12 em `it`.
- **Covers**: RF-15, RF-35, RNF-11
- **Tests**: `tests/db/payment-returns.test.ts` — cobrança pendente que aparece parcialmente estornada; cobrança de R$ 40,00 com ordem contestada de R$ 45,00; mesma contestação por 3 consultas simultâneas; conta recebedora ausente vai para resolução manual
- **Aceite**: valor ou conta ausente gera caso "a conferir" e não muda saldo.
- **Risk**: Médio — NC-12 aberta
- **Dependencies**: T44

### T46 — Reversão de baixa e de excedente no banco
- **Files**: `db/migrations/20261227000017_action_revert.sql`, `tests/db/payment-revert.test.ts`
- **Change**: ampliar `public.revert_action` para baixa, recuperação presencial e desfecho de excedente. Reverter baixa reabre o valor não recuperado; reverter desfecho reabre o excedente. Conferir o saldo por estorno na reversão de decisão de cobrança.
- **Covers**: RF-33, RF-43, RF-44, RF-45, RF-24, RNF-05
- **Tests**: `tests/db/payment-revert.test.ts` — cada tipo, reversão dupla recusada, correção de classificação com 3 ações no histórico, casos da T22 sem mudança
- **Aceite**: o registro original permanece e só o efeito daquela decisão é desfeito.
- **Risk**: Médio — desfaz lançamento financeiro
- **Dependencies**: T45

### T47 — Ação de reverter para todos os tipos
- **Files**: `src/features/online-payment/resolve.ts`, `tests/db/payment-revert.test.ts`
- **Change**: aceitar no tipo `revert` os registros novos e devolver os valores que mudaram para a tela.
- **Covers**: RF-33, CT-06
- **Tests**: `tests/db/payment-revert.test.ts` — papéis recusados; reversão de baixa concorrente ao crédito tardio
- **Aceite**: exatamente 1 pagamento válido depois de reversão e crédito.
- **Risk**: Baixo
- **Dependencies**: T46

### T48 — Tela de pendências e excedentes
- **Files**: `src/app/e/[establishmentId]/pagamentos/page.tsx`, `src/app/e/[establishmentId]/pagamentos/debts.tsx`, `src/app/e/[establishmentId]/pagamentos/excess.tsx`, `src/app/e/[establishmentId]/pagamentos/watch.tsx`, `tests/e2e/payments.spec.ts`
- **Change**: trocar as listas só de leitura da T24 por pendências, baixadas e excedentes com valor, idade, histórico e ações. A baixa pede a classificação na mesma tela, sem opção marcada, e explica a diferença. Recuperação aparece só no prejuízo. Destinação avisa que nome e WhatsApp não são autorização. Excedente ligado a pagamento em contestação mostra essa situação antes da devolução. Remover `watch.tsx`.
- **Covers**: UI-04, UI-09, RF-32, RF-33, RF-35, RF-43, RF-44
- **Tests**: `tests/e2e/payments.spec.ts` — baixa como prejuízo e como cortesia, devolução, reversão
- **Aceite**: cada ação mostra valores antes e depois e pede confirmação.
- **Risk**: Médio
- **Dependencies**: T47

### T49 — Código de vínculo com limites atômicos
- **Files**: `db/migrations/20261227000018_intent_links.sql`, `tests/db/payment-link.test.ts`
- **Change**: criar `private.intent_codes` (identificador público, hash da parte secreta, validade, erros, uso) e `private.intent_code_tries`. Criar `private.new_intent_code` (só a sessão que criou a parcela; invalida o anterior) e `private.use_intent_code`. A função conta a tentativa, valida e vincula na mesma transação e devolve o resultado sem lançar exceção; falha inesperada no vínculo é contida em bloco interno, para a contagem ficar gravada. Travar na ordem comanda, sessão, parcela e código. Limites: 5 erros por código, fixo; 10 tentativas por sessão e 15 erros por parcela em 10 min, em uma só função de parâmetros. Somente as leituras do cliente passam a aceitar a sessão vinculada. O vínculo não permite cancelar ou estornar. A leitura fica restrita à parcela da sessão. Vale em `online` e `completa`.
- **Covers**: RF-46, RF-05, RF-25, RF-24, RNF-05, RNF-12
- **Tests**: `tests/db/payment-link.test.ts` — 2 apresentações simultâneas em 100 repetições, 10 erros simultâneos contam 5, acerto contra a 5ª falha, 11 tentativas da mesma sessão, 15 erros da parcela somando códigos, 2 gerações simultâneas, prazo pelo relógio do banco, contagem mantida após recusa, 10 pedidos simultâneos de 2 sessões vinculadas
- **Aceite**: código errado, vencido, usado, invalidado e de outra comanda têm a mesma resposta; o banco guarda só o hash.
- **Risk**: Alto — acesso a dado de pagamento por outro aparelho
- **Dependencies**: T48

### T50 — Rota do código de vínculo
- **Files**: `src/app/mesa/pagar/vinculo/route.ts`, `src/features/online-payment/link.ts`, `src/middleware.ts`, `tests/db/payment-link.test.ts`
- **Change**: gerar identificador e 128 bits com `randomBytes`, enviar ao banco só o hash e responder `ok`, `invalid`, `session` ou `too_many`. A resposta não diz quantas tentativas restam. Tornar o caminho público no middleware.
- **Covers**: RF-46, CT-08, RNF-06
- **Tests**: `tests/db/payment-link.test.ts` — origem, sessão, corpo inválido e log sem código
- **Aceite**: `too_many` para quem apresenta só vem do limite da sessão; no limite da parcela, quem apresenta recebe `invalid`, e quem gera, `too_many`.
- **Risk**: Médio
- **Dependencies**: T49

### T51 — Continuar em outro aparelho
- **Files**: `src/app/mesa/link-device.tsx`, `src/app/mesa/pay.tsx`, `src/app/mesa/bill.tsx`, `tests/e2e/uncertain-payment.spec.ts`
- **Change**: mostrar o código com validade e opção de gerar outro, avisando que o anterior deixa de valer. Aceitar o código digitado no segundo aparelho. Informar código invalidado por erros e limite da parcela. O aviso de outro pagamento da T32 passa a oferecer o código.
- **Covers**: UI-11, UI-07, RF-46
- **Tests**: `tests/e2e/uncertain-payment.spec.ts` — segundo aparelho vincula, vê só a parcela e não cobra de novo
- **Aceite**: o código não aparece em endereço enviado ao servidor.
- **Risk**: Baixo
- **Dependencies**: T50

### T52 — Recebimento presencial até o disponível e exceção da entrega
- **Files**: `db/migrations/20261227000019_counter_payments.sql`, `tests/db/counter-payments.test.ts`
- **Change**: só no nível `completa`, `add_payment` responde `bad` acima do disponível; `pdv_sale` recusa a venda inteira com erro `reserved`; `delivery_step('done')` responde `pending_online` com cobrança não resolvida. O nível é lido depois de travar a comanda. Criar `public.deliver_with_debt(pedido, justificativa, evidência opcional)`, só para dono e gerente, que conclui a entrega com pendência por cobrança não resolvida ou saldo por estorno. `delivery_board` e `pdv_view` ganham o saldo por estorno e o nível. Em `desligada` e `online`, regras atuais.
- **Covers**: RF-06, RF-07, RF-29, RF-41, RF-45, RF-24, RNF-05, CT-06
- **Tests**: `tests/db/counter-payments.test.ts` — R$ 10,00 aceito e R$ 10,01 recusado para os 4 papéis em `completa`, aceito em `online`, venda recusada sem pedido gravado, entrega autorizada com registro
- **Aceite**: a exceção da entrega nasce na mesma migration que o bloqueio, que nenhum estabelecimento pode ligar antes da T57.
- **Risk**: Alto — caixa, PDV e entrega
- **Dependencies**: T51

### T53 — Resultados no app, corridas e conversão de D2
- **Files**: `src/features/service/staff.ts`, `src/features/pdv/types.ts`, `src/features/online-payment/resolve.ts`, `src/app/e/[establishmentId]/pagamentos/acao/route.ts`, `tests/db/counter-payments.test.ts`, `tests/db/payment-duplicates.test.ts`, `tests/db/online-payment.test.ts`
- **Change**: tipar `pending_online` e `reserved`; criar o tipo `deliver-with-debt`. Converter D2a, D2b e D2c em `it`, com `protectPayments(est, 'completa')`. Separar o teste `online-payment.test.ts:87` por nível.
- **Covers**: RF-06, RF-29, RNF-01, RNF-11, RNF-12
- **Tests**: `tests/db/counter-payments.test.ts` — 100 repetições de cobrança online e recebimento presencial simultâneos sobre o mesmo valor, em cada nível
- **Aceite**: 0 deadlocks em todos os níveis; em `completa`, 0 casos acima do total; restam 0 `it.fails` desta feature.
- **Risk**: Médio
- **Dependencies**: T52

### T54 — Comandas e PDV limitados ao disponível
- **Files**: `src/app/e/[establishmentId]/comandas/page.tsx`, `src/app/e/[establishmentId]/comandas/pay.tsx`, `src/app/e/[establishmentId]/pdv/sale.tsx`, `tests/e2e/payments.spec.ts`
- **Change**: no nível `completa`, trocar o aviso da T34 por limite: sugerir só o disponível e explicar a recusa. Em qualquer nível, mostrar o saldo por estorno em separado, fora da sugestão, com as opções de dono e gerente.
- **Covers**: UI-03, UI-08
- **Tests**: `tests/e2e/payments.spec.ts` — R$ 40,00 com R$ 30,00 reservados sugere R$ 10,00 em `completa` e mantém a sugestão atual em `online`
- **Aceite**: a tela não sugere cancelar item para dar cortesia.
- **Risk**: Médio
- **Dependencies**: T53

### T55 — Entregas com pagamento em confirmação
- **Files**: `src/app/e/[establishmentId]/entregas/deliveries.tsx`, `src/features/delivery/board.ts`, `src/features/delivery/types.ts`, `tests/e2e/delivery.spec.ts`
- **Change**: no nível `completa`, mostrar "Pagamento online em confirmação. Não cobre de novo", sem formas de recebimento para o valor reservado. Dono e gerente veem "Entregar com pendência". Saldo por estorno aparece em separado, com a orientação de falar com dono ou gerente antes de cobrar. O entregador continua sem opção de cancelar Pix.
- **Covers**: UI-08, UI-10, RF-29, RF-25
- **Tests**: `tests/e2e/delivery.spec.ts` — visão do entregador, do garçom e do dono, nos 2 níveis
- **Aceite**: entrega sem cobrança não resolvida e sem saldo por estorno continua recebendo na porta como hoje.
- **Risk**: Baixo
- **Dependencies**: T54

### T56 — Métricas e alertas no banco
- **Files**: `db/migrations/20261227000020_payment_metrics.sql`, `src/features/push/input.ts`, `tests/db/payment-metrics.test.ts`
- **Change**: criar `public.payment_metrics(est)` para dono e gerente e `public.platform_payment_health()` para o admin da plataforma, só com contagens, idades e situação do agendador. Prejuízo, cortesia, pendência e recuperação ficam em campos separados. `staff_feed` ganha 1 chave por condição de RF-38. O atraso é 2 vezes a frequência mais a variação, calculado na leitura.
- **Covers**: RF-37, RF-38, RF-24, RNF-05
- **Tests**: `tests/db/payment-metrics.test.ts` — cenário com números conhecidos, agendador parado, com erro e desligado, condição repetida com 1 chave
- **Aceite**: nenhum valor, nome, mesa ou WhatsApp chega à plataforma.
- **Risk**: Médio
- **Dependencies**: T55

### T57 — Nível `completa` liberado
- **Files**: `db/migrations/20261227000020_payment_metrics.sql`, `tests/db/payment-protection.test.ts`
- **Change**: na mesma migration, permitir `completa` em `set_payment_level`, só a partir de `online`. Criar `public.over_reserved_tabs(est)`: dono e gerente veem as comandas abertas em que pago + reservado passa do total; a plataforma vê só a quantidade. `payment_level_status` passa a listar as condições extras. A lista conferida e a versão publicada exigem confirmação expressa, gravada na auditoria.
- **Covers**: RF-41, RF-24, RNF-05, RNF-13
- **Tests**: `tests/db/payment-protection.test.ts` — pular de `desligada` para `completa` recusado, sem confirmação recusado, descer para `online` e `desligada` com cobranças abertas, regra de cada nível depois da mudança
- **Aceite**: a migration não muda o nível de nenhum estabelecimento.
- **Risk**: Alto — bloqueia caixa, PDV e entrega
- **Dependencies**: T56

### T58 — Métricas e nível nas telas
- **Files**: `src/app/e/[establishmentId]/pagamentos/page.tsx`, `src/app/e/[establishmentId]/pagamentos/metrics.tsx`, `src/app/plataforma/page.tsx`, `src/app/plataforma/actions.ts`, `tests/e2e/payments.spec.ts`
- **Change**: mostrar métricas e a lista da T57 ao dono e ao gerente, a saúde do agendador na Plataforma e a subida para `completa` com as confirmações.
- **Covers**: RF-37, RF-38, RF-41, RNF-17
- **Tests**: `tests/e2e/payments.spec.ts` — falha do agendador aparece na Plataforma sem execução recente; admin sobe de `online` para `completa`
- **Aceite**: cortesia nunca aparece somada a prejuízo; a tela continua dizendo que é avaliação controlada.
- **Risk**: Baixo
- **Dependencies**: T57

### T59 — Documentação da proteção completa
- **Files**: `README.md`, `docs/agents/domain_rules.md`, `docs/agents/data_model.md`, `docs/agents/api_contracts.md`
- **Change**: atualizar baixa, excedente, estorno, código entre aparelhos, regras do nível `completa` e rollback por nível.
- **Covers**: RNF-16, RNF-14
- **Tests**: `tests/unit/promises.test.ts` — continua verde
- **Aceite**: a documentação separa implementado, limitação e recomendação.
- **Risk**: Baixo
- **Dependencies**: T58

### T60 — Relatório financeiro separado
- **Files**: `db/migrations/20261227000021_money_report.sql`, `tests/db/money-report.test.ts`
- **Change**: acrescentar a `sales_report` um bloco com bruto, devolvido, líquido, em contestação, contestação a conferir, excedente, destinado, pendente, prejuízo, cortesia e recuperação por classificação de origem. Pagamento anulado por reversão não conta. Recuperação entra na data de `settled_at` ou, sem ela, na do registro. As chaves atuais não mudam.
- **Covers**: RF-34, RF-35, RF-44, RF-24
- **Tests**: `tests/db/money-report.test.ts` — R$ 100,00 bruto e R$ 60,00 líquido, R$ 30,00 de prejuízo e R$ 12,00 de cortesia em linhas separadas, baixa em março e recuperação em abril, comissão igual
- **Aceite**: nenhuma linha soma prejuízo e cortesia; o bruto de período anterior não muda por estorno.
- **Risk**: Alto — número financeiro
- **Dependencies**: T59

### T61 — Relatório na tela
- **Files**: `src/features/reports/types.ts`, `src/features/reports/reports.tsx`, `tests/e2e/payments.spec.ts`
- **Change**: mostrar o bloco financeiro com rótulos distintos e "a conferir" onde o valor faltar.
- **Covers**: RF-34, RF-35
- **Tests**: `tests/e2e/payments.spec.ts` — dono vê as linhas; garçom não vê
- **Aceite**: contestação em andamento ou a conferir não aparece como perda.
- **Risk**: Baixo
- **Dependencies**: T60

### T62 — Registro de avisos autênticos e contador de recusados
- **Files**: `db/migrations/20261227000022_payment_notices.sql`, `tests/db/payment-notices.test.ts`
- **Change**: criar `private.payment_notices`, sem o corpo bruto, e `private.save_notice`, que localiza pela referência e confere a conta de origem. Aviso autêntico sem cobrança correspondente fica gravado sem valor e sem estabelecimento, e não muda nada. `claim_unresolved` e `claim_batch` incluem cobrança com aviso pendente, inclusive aprovada ou "não cobrado" há mais de 30 dias. Falha de consulta mantém o aviso pendente. Criar `private.webhook_rejects`, com 1 linha por janela de 1 h para toda a plataforma, e a função que soma um lote e para em 60 gravações por janela, marcando a contagem como mínima. `platform_payment_health` ganha as 2 contagens.
- **Covers**: RF-21, RF-15, RF-20, RF-40, RF-44, RF-24, RF-37, RNF-05
- **Tests**: `tests/db/payment-notices.test.ts` — repetido, fora de ordem, conta de outro estabelecimento, cobrança desconhecida, falha e nova tentativa, teto de 60 gravações com chamadas simultâneas
- **Aceite**: cobrança aprovada sem aviso não entra no lote; o contador não tem coluna para id, IP, corpo nem assinatura.
- **Risk**: Alto — reabre consulta de cobrança encerrada
- **Dependencies**: T61

### T63 — Rota do webhook
- **Files**: `src/app/mercado-pago/avisos/route.ts`, `src/features/online-payment/webhook.ts`, `src/env.ts`, `src/middleware.ts`, `.env.example`, `tests/db/payment-notices.test.ts`, `tests/unit/webhook.test.ts`
- **Change**: conferir HMAC-SHA256 em tempo constante com `data.id` da query, omitindo par ausente e sem recusar por tolerância de `ts`. Autêntico: gravar, responder 200 e consultar depois da resposta. Inválido: responder 401, somar em memória e gravar em lotes no contador, com log limitado que leva só código e contagem. Corpo limitado; situação do corpo nunca usada como prova.
- **Covers**: RF-21, CT-02, RNF-06, RNF-07, RNF-08, RNF-12
- **Tests**: `tests/unit/webhook.test.ts` — assinatura ausente, errada e certa, `ts` em segundos e milissegundos; `tests/db/payment-notices.test.ts` — 1.000 avisos inválidos deixam 1 linha e até 60 gravações, 413, 500 antes de gravar, API parada, mesmo crédito e mesma contestação por webhook, agendador e tela
- **Aceite**: assinatura inválida não consulta o Mercado Pago nem deixa registro individual no banco ou no log; a resposta não distingue cobrança desconhecida.
- **Risk**: Alto — rota pública que dispara consulta
- **Dependencies**: T62

### T64 — Contagens do webhook na Plataforma
- **Files**: `src/app/plataforma/page.tsx`, `tests/e2e/payments.spec.ts`
- **Change**: mostrar avisos recusados por janela, com "ou mais" no teto, e avisos autênticos sem cobrança correspondente.
- **Covers**: RF-37, RF-21
- **Tests**: `tests/e2e/payments.spec.ts` — admin vê as contagens; dono não vê
- **Aceite**: nenhum valor, id ou estabelecimento aparece nessas contagens.
- **Risk**: Baixo
- **Dependencies**: T63

### T65 — Conferência de produção documentada
- **Files**: `README.md`, `docs/agents/api_contracts.md`, `docs/agents/architecture.md`, `docs/agents/domain_rules.md`
- **Change**: criar a seção "Portão de produção" com 3 itens de conferência (webhook com conta OAuth, estados de contestação e campos de valor e conta recebedora, saída dos planos gratuitos), cada um com espaço para data, responsável e evidência, todos marcados como pendentes. Documentar o webhook e o que fazer se NC-08 não se confirmar.
- **Covers**: RNF-17, RNF-11, RNF-13
- **Tests**: `tests/db/payment-duplicates.test.ts` — busca confirma 0 `it.fails` desta feature
- **Aceite**: o documento não declara nenhuma condição cumprida.
- **Risk**: Baixo
- **Dependencies**: T64

### Falhas esperadas da Fase 1

"Nível" é o que `protectPayments` liga na preparação; os casos sem nível são corrigidos em todos.

| Id | Asserção que falha hoje | Nível | Convertido em `it` |
| --- | --- | --- | --- |
| H1a | Cartão sem resposta e cobrado entra na comanda após a conciliação | — | Fase 4 |
| H1b | Cartão sem resposta impede Pix da mesma sessão | `online` | Fase 12 |
| H1c | Cartão sem resposta impede outro cartão depois de 11 min | `online` | Fase 12 |
| H2a | Cartão em análise impede Pix | `online` | Fase 12 |
| H2b | Cartão em análise impede cartão de outro valor | `online` | Fase 12 |
| D1 | Reserva de outra sessão vale depois de 11 min | `online` | Fase 12 |
| D2a | `add_payment` recusa valor reservado | `completa` | Fase 22 |
| D2b | Entrega não conclui com cobrança não resolvida | `completa` | Fase 22 |
| D2c | Venda do PDV em mesa recusa valor reservado | `completa` | Fase 22 |
| D3 | Dois Pix simultâneos deixam 1 cobrança | `online` | Fase 12 |
| D4 | Cartão recusado após análise libera na primeira consulta | — | Fase 3 |
| D5 | Cartão em `action_required` continua não resolvido | — | Fase 3 |
| D6 | 402 depois de envio sem resposta não encerra | — | Fase 3 |
| D7a | Desconectar é recusado com cobrança incerta vencida | — | Fase 8 |
| D7b | Conectar outra conta é recusado com cobrança em aberto | — | Fase 8 |
| D8 | Divisão continua travada depois de 11 min | `online` | Fase 12 |
| D9 | `customer_tab` devolve a tentativa incerta (campo novo `attempt`) | `online` | Fase 12 |
| D10 | Existe 1 agendamento de conciliação | — | Fase 11 |
| D12 | Pendente que aparece parcialmente estornada registra o pagamento | — | Fase 18 |

D11 não tem `it.fails`: hoje cada lote tem um estabelecimento só, e o defeito não acontece. A T09 e a T25 o cobrem com testes normais. A seta Voltar de D9 é coberta no e2e da T32.

## Execution Phases

As fases são sequenciais: quase todas redefinem as mesmas funções SQL ou `charges.ts` e `resolve.ts`. As tarefas de uma fase também são feitas em ordem. "Execução independente" no resumo mostra o que poderia trocar de lugar, não o que pode rodar ao mesmo tempo.

| Phase | Tasks | Parallel-safe? |
|-------|-------|----------------|
| 1 | T01, T02, T03 | Não |
| 2 | T04, T05 | Não |
| 3 | T06, T07 | Não |
| 4 | T08, T09, T10 | Não |
| 5 | T11 | Não |
| 6 | T12, T13 | Não |
| 7 | T14, T15, T16 | Não |
| 8 | T17, T18 | Não |
| 9 | T19, T20 | Não |
| 10 | T21, T22, T23, T24 | Não |
| 11 | T25, T26, T27 | Não |
| 12 | T28, T29, T30, T31 | Não |
| 13 | T32, T33, T34 | Não |
| 14 | T35, T36 | Não |
| 15 | T37, T38, T39 | Não |
| 16 | T40, T41 | Não |
| 17 | T42, T43 | Não |
| 18 | T44, T45 | Não |
| 19 | T46, T47 | Não |
| 20 | T48 | Não |
| 21 | T49, T50, T51 | Não |
| 22 | T52, T53 | Não |
| 23 | T54, T55 | Não |
| 24 | T56, T57, T58, T59 | Não |
| 25 | T60, T61 | Não |
| 26 | T62, T63, T64, T65 | Não |

Em cada fase, os arquivos previstos são a soma dos campos **Files** das tarefas; testes e critérios estão em **Tests** e **Aceite**. O texto abaixo traz o restante. Migration "aditiva" quer dizer: só acrescenta tabela, coluna, índice ou função, ou redefine função mantendo assinatura e respostas com a chave desligada.

Rollback: até a Fase 14, a chave está desligada em todos, e basta voltar o app. Da Fase 15 em diante, o primeiro passo é descer o nível ao que a versão de destino suporta: `online` se ela incluir a Fase 15, `desligada` se for anterior. Só depois se volta o app. Descer de `completa` para `online` devolve o risco D2; para `desligada`, também H1b, H1c, H2, D1, D3, D8 e D9.

### Fase 1 — Reprodução dos defeitos em testes
- **Depende de**: nenhuma. **Migration**: sem migration.
- **Riscos e rollback**: teste instável por corrida; reverter o commit, sem efeito no app.
- **Complexidade**: Média — 19 defeitos isolados e barreira de concorrência.

### Fase 2 — Estados, conta de origem e histórico
- **Depende de**: 1. **Migration**: `20261227000001_charge_states.sql`. Colunas novas, tabela de eventos e funções redefinidas com a mesma assinatura. O app anterior continua lendo os 4 valores de `status`.
- **Riscos e rollback**: erro na confirmação de pagamento. Voltar o app; colunas e eventos ficam e são ignorados. Se o defeito estiver na função, nova migration com a definição anterior.
- **Complexidade**: Alta — máquina de estados e preenchimento de dados existentes.

### Fase 3 — Envio sem prova e liberação por prova
- **Depende de**: 2. **Migration**: `20261227000001_claim_charges_with_kind.sql`. Preserva a função antiga. O migrador ordena pelo nome completo, inclusive quando o prefixo coincide com o da Fase 2.
- **Riscos e rollback**: Pix com erro 500 deixa de ser encerrado e aparece como em uso para outras pessoas por até 10 min, pela regra atual. Voltar o app; reaparecem D4, D5 e D6.
- **Complexidade**: Média — mapa puro e um só fluxo alterado.

### Fase 4 — Busca pela referência e intervalos
- **Depende de**: 3. **Migration**: `20261227000002_charge_claims.sql`. Colunas, tabela e funções novas; `claim_charges` intacta para o app anterior.
- **Riscos e rollback**: formato da busca diferente do esperado mantém a cobrança incerta, sem liberar valor. Voltar o app; cartão sem resposta volta a não ser conciliado.
- **Complexidade**: Alta — API externa e lote por estabelecimento.

### Fase 5 — Cálculo dos valores e chave desligada
- **Depende de**: 2 (na ordem, roda depois da 4). **Migration**: `20261227000003_tab_money.sql`. Função e tabela novas, sem uso pelas funções atuais.
- **Riscos e rollback**: cálculo errado afeta fases futuras, não o app atual. Nada a voltar no app.
- **Complexidade**: Média — fórmula única com muitos termos.

### Fase 6 — Prazo e conciliação sob demanda
- **Depende de**: 4 e 5. **Migration**: `20261227000004_charge_deadline.sql`. Só funções novas.
- **Riscos e rollback**: excesso de consultas; o intervalo mínimo fica no banco. Voltar o app remove a rota.
- **Complexidade**: Média — cálculo de prazo e rota nova.

### Fase 7 — Cancelamento de Pix e autorização da gestão
- **Depende de**: 5 e 6. **Migration**: `20261227000005_pix_cancel.sql`. Permissões mais restritas em operações existentes por decisões K1 e K2. Testar a versão anterior e tratar recusas nas telas.
- **Riscos e rollback**: preservar a restrição no banco mesmo ao voltar o app. Uma versão antiga pode exibir ações que passam a ser negadas. Se a API não confirmar o cancelamento, manter a reserva e conciliar.
- **Complexidade**: Alta — disputa entre pagamento e cancelamento.

### Fase 8 — Resolução manual e conta conectada
- **Depende de**: 6 e 7. **Migration**: `20261227000006_charge_resolution.sql`. Tabela e funções novas; `remove_payment_account` e `save_payment_account` mantêm assinatura, e a segunda ganha `pix_open`, exceção prevista em RNF-03.
- **Riscos e rollback**: decisão errada; registro, 30 dias de acompanhamento e reversão na Fase 10. Voltar o app tira a ação de decidir, mas a proteção da conta continua no banco.
- **Complexidade**: Alta — decisão humana concorrente à prova.

### Fase 9 — Tela Pagamentos e aviso
- **Depende de**: 8. **Migration**: `20261227000007_payment_alert.sql`. `staff_feed` com a mesma assinatura e 1 chave a mais; o app anterior mostra texto genérico.
- **Riscos e rollback**: aviso excessivo. Voltar o app; o aviso genérico continua até resolver a cobrança.
- **Complexidade**: Média — tela nova com confirmação e valores.

### Fase 10 — Pendência, liberação da mesa e reversão da decisão de cobrança
- **Depende de**: 5, 8 e 9. **Migration**: `20261227000008_tab_debts.sql`. Tabelas e funções novas; `tabs.status` continua `closed`; `reopen_tab` usa o código `stale`, que já existe.
- **Riscos e rollback**: comanda liberada parecer paga, ou pagamento duplicado depois da reversão; a mesma linha é reativada. Voltar o app: comandas liberadas aparecem como fechadas comuns, e a pendência fica guardada. Até a Fase 16, a pendência só pode ser consultada ou quitada por crédito.
- **Complexidade**: Alta — encerramento, sessões, próxima ocupação e reversão. Se a fase parar no Ralph, dividir em T21–T22 e T23–T24 só na execução, sem renumerar.

### Fase 11 — Agendamento global
- **Depende de**: 4, 8 e 9. **Migration**: `20261227000009_reconcile_runs.sql`. Tabelas e funções internas novas.
- **Riscos e rollback**: cota do plano, trava presa ou rota pública. `vercel schedules disable conciliar-pagamentos` desliga sem deploy. Rollback do deploy restaura os agendamentos do deploy anterior: conferir a lista na Vercel depois. Telas e "conciliar agora" continuam.
- **Complexidade**: Média — trava com vencimento e rodízio.

### Fase 12 — Parcela e reserva online
- **Depende de**: 5, 7 e 10. **Migration**: `20261227000010_payment_intents.sql`. Tabelas e colunas nulas; índices só alcançam linhas criadas em `online` ou `completa`; `start_charge` aceita a chamada antiga; o cancelamento de pedido só ganha a trava da comanda.
- **Riscos e rollback**: deadlock ou bloqueio indevido. Com a chave desligada, só as travas mudam. Voltar o app; se a trava falhar, nova migration com a definição anterior.
- **Complexidade**: Alta — regra central e corridas.

### Fase 13 — Telas do cliente e aviso à equipe
- **Depende de**: 7 e 12. **Migration**: `20261227000011_staff_notice.sql`. Só campos novos em 3 leituras; nenhuma gravação muda.
- **Riscos e rollback**: cliente sem saída na tela, ou equipe ignorar o aviso. Voltar o app; o banco continua com as regras do nível, e a tela antiga mostra mensagem genérica.
- **Complexidade**: Alta — muitos estados em 2 fluxos do cliente e 3 telas da equipe.

### Fase 14 — Legado e inventário
- **Depende de**: 11 e 12. **Migration**: `20261227000012_legacy_charges.sql`. Marca de implantação e funções novas; nada é encerrado ou apagado.
- **Riscos e rollback**: muitas cobranças antigas entrarem em consulta; lote e intervalo limitam. Desligar o agendamento interrompe a adoção.
- **Complexidade**: Alta — dados antigos sem estado conhecido.

### Fase 15 — Ativação do nível `online` (proteção mínima)
- **Depende de**: 4 e 6 a 14. **Migration**: `20261227000013_payment_activation.sql`. Funções novas; nenhum nível muda.
- **Riscos e rollback**: ligar antes da hora, ou tratar `online` como proteção total. O banco confere as condições e a tela mostra o limite. Descer para `desligada` e, se preciso, voltar o app.
- **Complexidade**: Média — pouca lógica, efeito grande.

### Fase 16 — Baixa classificada e recuperação
- **Depende de**: 10. **Migration**: `20261227000014_debt_outcomes.sql`. Coluna nula em `payments` e funções novas.
- **Riscos e rollback**: classificação trocada; corrige-se por reversão a partir da Fase 19, e a tela só aparece na 20. Voltar o app mantém baixas registradas, sem ação.
- **Complexidade**: Alta — valores, datas e concorrência.

### Fase 17 — Excedente e destinação autorizada
- **Depende de**: 10, 12, 14 e 16. **Migration**: `20261227000015_tab_excess.sql`. Tabelas novas; `tab_totals` com a mesma forma e o mesmo resultado enquanto não houver devolução registrada.
- **Riscos e rollback**: total errado ou excedente duplicado na conversão. Voltar o app; se `tab_totals` falhar, nova migration com a definição anterior.
- **Complexidade**: Alta — função usada por todas as telas de conta.

### Fase 18 — Estorno, contestação e saldo por estorno
- **Depende de**: 10 e 17. **Migration**: `20261227000016_payment_returns.sql`. Colunas com padrão zero, tabela nova e funções redefinidas com campos a mais.
- **Riscos e rollback**: cobrar de novo quem recebeu estorno por cortesia, ou registrar receita de contestação alheia. Saldo em separado e correspondência segura evitam. Voltar o app: o saldo volta a aparecer somado em "Falta".
- **Complexidade**: Alta — saldo que depende da ordem dos eventos, com NC-12 aberta.

### Fase 19 — Demais reversões
- **Depende de**: 10, 16, 17 e 18. **Migration**: `20261227000017_action_revert.sql`. Função redefinida com a mesma assinatura e mais tipos.
- **Riscos e rollback**: reabrir valor já recuperado; testes por tipo. Voltar o app remove só a ação nova.
- **Complexidade**: Média — 3 efeitos a desfazer sobre base já testada na Fase 10.

### Fase 20 — Tela de pendências e excedentes
- **Depende de**: 16, 17, 18 e 19. **Migration**: sem migration.
- **Riscos e rollback**: ação errada por engano; confirmação com valores. Voltar o app; dados preservados.
- **Complexidade**: Média — muitas ações, sem regra nova.

### Fase 21 — Código entre aparelhos
- **Depende de**: 12 e 13. **Migration**: `20261227000018_intent_links.sql`. Tabelas e funções novas.
- **Riscos e rollback**: quem conhece só o identificador pode esgotar as 5 tentativas; o aparelho original gera outro. Voltar o app; a parcela continua com a sessão original.
- **Complexidade**: Alta — 3 limites atômicos.

### Fase 22 — Recebimento presencial e entrega
- **Depende de**: 10, 12, 13 e 18. **Migration**: `20261227000019_counter_payments.sql`. Funções com a mesma assinatura; códigos novos só em `completa`.
- **Riscos e rollback**: equipe impedida de receber; exceção e resolução já existem, e nenhum estabelecimento pode estar em `completa` antes da Fase 24. Descer para `online` restaura as regras. Reaparece D2.
- **Complexidade**: Alta — 3 vias de recebimento e 100 repetições de corrida.

### Fase 23 — Telas da equipe
- **Depende de**: 13 e 22. **Migration**: sem migration.
- **Riscos e rollback**: valor sugerido errado; o banco recusa acima do disponível em `completa`. Voltar o app.
- **Complexidade**: Média — 3 telas existentes.

### Fase 24 — Métricas, alertas e nível `completa`
- **Depende de**: 11, 14 a 20, 22 e 23. **Migration**: `20261227000020_payment_metrics.sql`. Funções novas e `staff_feed` com a mesma assinatura; nenhum nível muda.
- **Riscos e rollback**: consulta pesada na leitura de 3 em 3 segundos, ou comanda bloqueada ao subir. Alertas usam índices das pendências abertas, e a lista de P11 é conferida antes. Descer para `online` e, se preciso, voltar o app.
- **Complexidade**: Alta — muitas contagens e a porta de entrada do bloqueio no caixa.

### Fase 25 — Relatórios
- **Depende de**: 16, 17, 18 e 19. **Migration**: `20261227000021_money_report.sql`. `sales_report` com a mesma assinatura e 1 chave nova no JSON.
- **Riscos e rollback**: dupla contagem; testes por período. Voltar o app esconde o bloco novo.
- **Complexidade**: Média — consulta financeira por data.

### Fase 26 — Webhook
- **Depende de**: 11, 14, 18 e 24. Nenhuma fase depende dela. **Migration**: `20261227000022_payment_notices.sql`. Tabelas internas e funções redefinidas com a mesma assinatura.
- **Riscos e rollback**: aviso não chegar para contas OAuth (NC-08), ou volume alto de avisos falsos. Remover a URL no painel do Mercado Pago ou voltar o app; o agendador continua, e o nível não precisa descer. Estorno de cobrança aprovada volta a não ser detectado.
- **Complexidade**: Alta — assinatura, avisos repetidos e consulta de cobrança encerrada.

## Contracts emitted

| Artifact | Path | RFs covered | Compatibility |
|---|---|---|---|
| OpenAPI 3.1 | `.spec/features/pagamentos-duplicados-mercado-pago/openapi.yaml` | RF-06, RF-08, RF-18, RF-20, RF-21, RF-25, RF-27, RF-29, RF-32, RF-33, RF-41, RF-42, RF-43, RF-44, RF-46 | Compatível: `key` é opcional e os resultados atuais ficam; não há contrato OpenAPI anterior no repositório |

O arquivo descreve só rotas do app. O uso da API do Mercado Pago (CT-04 e CT-05) está na SPEC. Os nomes `reserved` e `POST /e/{id}/pagamentos/acao` são escolha deste plano. Mudar o nível usa Server Action da Plataforma, como as ações atuais dessa tela, e não tem rota.

## Risks

| Risk | Blast radius | Mitigation | Rollback |
|------|-------------|------------|----------|
| No nível `online`, a equipe receber valor reservado | Cliente do estabelecimento ativado | Aviso e "Cancelar Pix" (T34), lista de pago acima do total (T24), subir para `completa` | Não há: devolver fora do app e registrar depois da Fase 17 |
| Nível `online` por muito tempo sem as Fases 16 a 20 | Pendências e valores a mais só listados | Listas de T24; conversão na T42 | Não se aplica |
| Migration aplicada antes do merge já vale com o app anterior | Todos os estabelecimentos | Chave desligada, `payment-compat.test.ts` e assinaturas mantidas | Nova migration com a definição anterior; nunca editar a aplicada |
| Nível subir com migration aplicada e app antigo no ar | Estabelecimento ativado | O banco não sabe qual app está publicado: a confirmação expressa cobre isso (T37, T57) | Descer o nível |
| Erro em `move_charge`, `tab_totals` ou `start_charge` | Pagamento e fechamento de comanda | Fases separadas e testes de corrida | Voltar o app e redefinir a função em migration nova |
| Deadlock entre cancelamento, caixa e cobrança | Comandas do estabelecimento | Ordem única de travas desde a T28 e 100 repetições | Nova migration com a definição anterior |
| Formato da busca ou do cancelamento difere da documentação | Conciliação sem ordem e cancelamento de Pix | Passo P3 antes da publicação; resposta desconhecida não libera valor | Resolução manual |
| Cobranças antigas bloquearem comandas na ativação | Estabelecimento ativado | Inventário, adoção e ativação de um por vez | Descer o nível |
| Volume alto de avisos falsos no webhook | Banco e logs | Conferência antes de qualquer consulta, contador com teto e log limitado (T62, T63) | Remover a URL |
| Verificador do Ralph aceitar tarefa incompleta | Fase | Critérios verificáveis, revisão humana e CI por fase | Reverter o commit da fase |
| Ralph rodar testes contra banco remoto | Dados reais | Passo P2 antes de cada execução | Interromper; não há desfazer automático |
| Migration corrigida depois de aplicada no banco local não roda de novo | Testes locais | Recriar o banco local quando a migration da própria fase mudar | Recriar o banco local |

## Execução com o Ralph

O script local `ralph-praia` chama o plugin bc-harness 0.3.2. A primeira entrada é o caminho de PHASES.md, seguida dos números inicial e final inclusivos. Para uma fase isolada, use o mesmo número nas duas posições.

- Lotes locais sequenciais de até cinco fases, sem paralelismo. Intervalos previstos: 7–11, 12–16, 17–21 e 22–26. Pare na primeira falha. Só inicie outro lote depois de revisar o anterior.
- Após trocar PHASES.md, o progresso em cache pode ser reiniciado. Use o histórico Git para escolher a primeira fase pendente. Não repita as fases 1–6. Em falha, confira o Git e os logs antes de retomar, pois podem restar alterações sem commit.
- Antes de iniciar, confirme a branch de desenvolvimento, árvore limpa, serviços locais e P1, P2 e P4 para desenvolvimento local. P3 antes da publicação. O Ralph pode adicionar todos os arquivos e criar um commit por fase. O Claude roda sem solicitar permissões. Não disponibilize credenciais de produção. Não faça push, merge, deploy, migração remota ou mudança de nível pelo Ralph.
- O wrapper usa `RALPH_VERIFY=auto`, que pode omitir a revisão independente. Revise manualmente os critérios por fase, incluindo as recusas de autorização e os casos concorrentes.
- Cada fase passa por `pnpm lint && pnpm typecheck && pnpm test && pnpm test:db`. A sessão aplica apenas a migration local da fase com `pnpm db:migrate --local` após confirmar a conexão local. Preserve os dados locais.
- Os lotes agrupam desenvolvimento local. Mantenha revisão, compatibilidade, autorização e publicação por fase na ordem P5–P7. Não publique o lote inteiro por padrão.
- O comando não roda `test:e2e`. Nas fases com tela (3, 7, 9, 10, 13, 14, 15, 17, 20, 21, 23, 24, 25 e 26), rode `pnpm test:e2e` na revisão, com banco local recriado e porta 3000 livre. O CI também roda.

## Condições para ativação em produção

Passos humanos, em ordem. Não são tarefas do Ralph.

**Preparação e retomada**

- P1. Revisar SPEC, PLAN, PHASES e `openapi.yaml` e versionar a pasta `.spec/` na branch, com autorização.
- P2. Subir o Postgres local, migrar e conferir que o `.env` aponta para 127.0.0.1. O comando abaixo mostra só o host:

```sh
node --env-file=.env -e "for (const k of ['DATABASE_URL','AUTH_DATABASE_URL','MP_API_URL']) console.log(k, process.env[k] ? new URL(process.env[k]).hostname : 'ausente')"
```

  Os 3 precisam mostrar `127.0.0.1` ou `localhost`. Repita antes de cada execução.
- P3. Conferir no ambiente de teste do Mercado Pago o formato da busca por `external_reference` (antes da publicação) e o cancelamento de Pix em aberto (antes da publicação). Registrar as respostas, sem dados sensíveis, em `.handoff/`. A Fase 4 já passou localmente sem confirmação externa da busca. Conferir ambos os casos antes da publicação. Uma venda recebida não valida a consulta por referência.
- P4. Rodar as 3 suítes atuais e confirmar que estão verdes.

**Em cada fase**

- P5. Revisar a diferença, rodar o e2e quando houver tela e abrir o pull request.
- P6. Se houver migration, rodar a suíte da versão anterior sobre o banco local migrado. Os únicos testes que podem mudar são os da tabela "Impacto nos testes atuais" da SPEC.
- P7. Responsável autorizado aplica a migration em produção, com aprovação explícita, antes do merge. Depois, merge autorizado.

**Fase 7**

- Antes de publicar, revisar as permissões externas de estorno no Mercado Pago. Conferir que caixa e garçom não têm acesso às credenciais ou sessões da gestão. A aplicação não controla o painel do provedor. Se ele não aplicar os limites de K2, deixar a execução externa de estornos apenas com o dono.

**Fase 11**

- P8. Definir `CRON_SECRET` em produção antes do merge. Depois do deploy, conferir que existe 1 agendamento e que a primeira execução terminou. Somar os outros projetos da equipe no limite de 5.000 execuções.

**Nível `online`, depois da Fase 15 publicada**

- P9. Executar o inventário em produção (responsável autorizado), conferir cada grupo com o dono e resolver os casos de conta desconhecida ou trocada.
- P10. Na Plataforma, conferir a última execução do agendador e subir 1 estabelecimento para `online`. Antes, explicar à equipe que o aviso "Pagamento online em verificação" não bloqueia: receber o valor reservado pode cobrar 2 vezes. Acompanhar casos, pendências e comandas pagas a mais antes de ligar em outro.

**Nível `completa`, depois da Fase 24 publicada**

- P11. Conferir com o dono a lista de comandas abertas com pago + reservado acima do total, resolver cada uma e subir o mesmo estabelecimento de `online` para `completa`, com dono ou gerente disponível no turno. Repetir em um estabelecimento por vez.

Antes de qualquer rollback do app, descer o nível ao que a versão de destino suporta.

**Portões para declarar pronta para produção**

- P12. NC-08: cadastrar a URL e o segredo do webhook no painel do Mercado Pago, definir `MP_WEBHOOK_SECRET` e validar o recebimento com conta conectada por OAuth. Conferir a unidade de `ts`. Se não chegar, a decisão volta ao desenvolvedor.
- P13. NC-12: obter confirmação oficial de `settled` e `reimbursed`, do campo do valor estornado ou contestado e do campo que identifica a conta recebedora na ordem. Sem o último, toda contestação sem pagamento vai para resolução manual. Se o formato mudar o código, abrir tarefa própria.
- P14. Sair dos planos gratuitos da Vercel e do Neon antes de operação comercial e rever a frequência.
- P15. Preencher data, responsável e evidência no "Portão de produção" do README. Só então a integração pode ser declarada pronta.

## Open Questions

- NC-08 (Fase 26 e P12): os avisos chegam para contas conectadas por OAuth? Provisório: webhook implementado e testado localmente, agendador e telas seguem conciliando, integração não declarada pronta. Se não chegarem, estorno e contestação de cobrança aprovada continuam sem detecção.
- NC-12 (Fases 18, 25, 26 e P13): significado de `settled` e `reimbursed` e campo do valor. Provisório: "concluída, resultado a conferir"; estorno parcial sem valor não muda saldo.

As demais estão resolvidas na SPEC v1.7: assinatura inválida só no contador agregado (RF-21), contestação sem pagamento com correspondência segura (RF-15), limites do código (RF-46) e entregador sem cancelamento de Pix (RF-25).

## Assumptions

- O formato da resposta da busca de ordens não consta dos fatos oficiais lidos. [UNVERIFIED] P3 confere.
- Pix em `action_required` pode ser cancelado pela API; a página não cita Pix. [UNVERIFIED] P3 confere.
- O campo com a data de aprovação na ordem não foi confirmado. Sem ele, a recuperação usa a data do registro. [UNVERIFIED]
- O campo da ordem que identifica a conta recebedora não foi confirmado. Até P13, conta como dado ausente. [UNVERIFIED]
- Estorno confirmado absorve só devolução manual declarada como feita no Mercado Pago; devolução em dinheiro é outro valor.
- Com saldo por estorno na entrega, o banco não impede o entregador de receber; a tela orienta a falar antes com dono ou gerente, como diz RF-29.
- O disponível segue a fórmula da SPEC, que não desconta valor já destinado. Consumo novo depois de uma destinação em comanda aberta pode aparecer coberto pelo pago.
- `app_user` só atualiza colunas concedidas de `establishments`; por isso a chave fica em tabela própria, sem grant de escrita (evidência: grants em `db/migrations/20261225000001_tenancy.sql:184-185`).
- Hoje `cancel_order`, `decide_cancel` e `reject_order` travam só o pedido, e `set_tab_service` já trava a comanda (evidência: leitura das migrations atuais). A T14 restringe a autorização e a T28 preserva essa restrição ao ajustar as travas.
- Os nomes das migrations supõem que nenhuma outra entre na `main` antes. Se entrar, renomear só as ainda não aplicadas.

## Tarefas futuras

- Cortesia completa, independente desta feature: abatimento no momento do consumo, com permissão, motivo, limite e histórico; preserva consumo e estoque; aparece por produto nos relatórios e no custo. Hoje fica só a classificação `cortesia` na baixa.
- Regra de comissão sobre inadimplência.
- Detecção de recebimento duplicado na maquininha fora do app.
- Agendamento da confirmação automática e da limpeza de dados pessoais.
- Frequência de 5 min com Vercel Pro e Neon pago, depois de decisão do desenvolvedor.
