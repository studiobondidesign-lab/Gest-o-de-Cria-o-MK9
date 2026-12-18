# MK9 Tarefas

Gestão de tarefas da Criação MK9, no estilo ClickUp, seguindo o design system da MK9.

## O que tem

- **Contas**: cada pessoa cria a própria conta (nome, e-mail e senha). A primeira conta vira administradora.
- **Espaços e listas**: um espaço por cliente, área ou campanha, com quantas listas precisar.
- **Três visões**: Lista (agrupada por status), Quadro (kanban com arrastar e soltar) e Calendário (arraste para mudar o prazo).
- **Tarefas completas**: status, responsáveis, datas de início e prazo, prioridade, etiquetas, descrição, subtarefas, checklist e anexos (até 25 MB, com prévia de imagens).
- **Comentários e atividade**: histórico de tudo que mudou e comentários com @menções.
- **Caixa de entrada**: avisos de atribuição, menção, comentário e mudança de status.
- **Minhas tarefas** e **Início** com atrasadas, de hoje e da semana.
- **Status editáveis por lista** (ex.: A fazer → Em produção → Em revisão → Aprovação cliente → Concluído).
- **Busca** com Ctrl+K, filtros por responsável e prioridade, ordenação e favoritos.
- **Tempo real**: o que uma pessoa muda aparece na tela das outras sem recarregar.
- **Equipe**: administradores podem promover pessoas ou desativar acessos.

Tudo fica salvo no banco de dados do servidor (SQLite) e os anexos numa pasta ao lado.

## Rodar no computador

Precisa do [Node.js 22.5 ou mais novo](https://nodejs.org). Não há dependências para instalar.

```bash
npm start
# abra http://localhost:3000
```

## Configuração

| Variável | Para que serve | Padrão |
|---|---|---|
| `PORT` | Porta do servidor | `3000` |
| `DATA_DIR` | Pasta do banco e dos anexos. **Precisa ser um disco persistente em produção.** | `./data` |
| `COOKIE_SECURE` | `true` quando o site roda em HTTPS | `false` |
| `REGISTRATION_CODE` | Se definido, só cria conta quem souber esse código | vazio |
| `ALLOWED_EMAIL_DOMAIN` | Se definido (ex.: `mk9.com.br`), só aceita e-mails desse domínio | vazio |
| `TRUST_PROXY` | `true` atrás de um proxy (Render, Fly): usa o IP real do visitante no limite de tentativas | `false` |
| `PUBLIC_URL` | Endereço público do app, usado nos links dos eventos e no retorno do login Google | detectado pela requisição |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | Liga o botão "Conectar Google Agenda" no perfil (veja abaixo) | vazio (desligado) |

## Google Agenda

Cada pessoa conecta a própria conta em **Meu perfil › Google Agenda**. Depois disso:

- todas as agendas da conta (principal, compartilhadas, feriados) aparecem no calendário da plataforma, cada uma com sua cor; a pessoa escolhe quais mostrar;
- tarefas com prazo atribuídas a ela viram eventos de dia inteiro na agenda que ela escolher (e somem se a tarefa for arquivada, excluída ou trocar de responsável);
- os compromissos têm **Criar tarefa** a partir do evento;
- mudou a data ou o nome do evento no Google, a tarefa muda junto.

Velocidade: o que muda na plataforma vai para o Google em cerca de 1 segundo. O Google avisa o app a cada mudança (webhook em `/api/google/webhook`, só com endereço `https`), e o app ainda confere tudo a cada minuto caso um aviso se perca. O calendário lê uma cópia local dos eventos, então abre na hora.

Para ligar, crie um ID do cliente OAuth no Google Cloud (tipo **Aplicativo da Web**), com o URI de redirecionamento `https://SEU-ENDERECO/api/google/callback`, ative a **Google Calendar API** e preencha `GOOGLE_CLIENT_ID` e `GOOGLE_CLIENT_SECRET`. Escopos: `calendar.events` e `calendar.calendarlist.readonly`.

Sem essas variáveis, o perfil mostra só o link de agenda (iCal), que funciona em qualquer app de agenda mas é somente leitura.

## Agentes de IA (Muse da Meta, ChatGPT, Claude)

Cada pessoa gera um **token pessoal** em **Meu perfil › Agentes** e conecta o assistente que usa. O agente age em nome dela, com o mesmo acesso, e tudo que ele faz aparece na atividade e gera os avisos normais.

- **MCP** (o jeito mais fácil para Muse, Claude e ChatGPT): `https://SEU-ENDERECO/api/mcp`, com o cabeçalho `Authorization: Bearer mk9_…`.
- **REST**: rotas em `/api/v1`, descritas em `/api/v1/openapi.json` (pública).

Ferramentas: `resumo_do_dia`, `listar_tarefas`, `ver_tarefa`, `criar_tarefa`, `alterar_tarefa` (status, prazo, prioridade, lista, responsáveis), `comentar` (com @menções), `listar_pessoas`, `listar_listas`, `ver_avisos`, `marcar_avisos_lidos`. Aceitam nomes no lugar de ids (lista "Projetos", status "em revisão", pessoa "Giovanna", prioridade "alta") e datas como `2026-12-16`, `16/12`, `hoje` ou `amanhã`.

No Muse: use o **app do Muse** (pelo WhatsApp não abre o campo seguro). Cole a mensagem pronta do perfil no chat, toque em **Conectar** no cartão que ele mostra e cole o token no campo **Chave da API**. Token colado no chat não funciona: o Muse descarta segredos escritos na conversa. Depois de conectado, o Muse do WhatsApp também usa o MK9. O token pode ser revogado a qualquer momento no mesmo lugar.

## Esteira de demandas MK9 360

Área "MK9 360" do menu. Fase 1 da proposta de sistema (Produção), no arquivo `esteira.js` e em `public/js/esteira.js`.

- **Demanda**: código único `AAMMDD` + sequência do dia (ex.: `261217001`), cliente, UF, prazo do cliente, data da execução e responsável. Demandas que já estavam em andamento entram com o código que já têm.
- **Etapas por setor**: Produção (10), Ações (5) e Manutenção (5). Cada etapa tem prazo próprio. Voltar de etapa exige motivo. Fora da UF da agência a visita técnica é obrigatória.
- **Não aprovados**: orçamento recusado sai do quadro com o motivo e pode ser reaberto.
- **Avisos**: N dias antes (padrão 2), no dia e no atraso, na Caixa de entrada do responsável.
- **Mural de andamentos**: por cliente, com "Copiar resumo" no formato do WhatsApp e recados do time.
- **Visão do dia**: o que acontece e vence hoje, por UF, com "Copiar pauta".
- **Modelos de pedido**: textos para o cliente preencher. O texto preenchido pode ser colado em Nova demanda ou enviado ao Muse.
- **Muse**: ferramentas `criar_demanda`, `listar_demandas`, `ver_demanda`, `mover_demanda`, `anotar_demanda`, `pauta_do_dia` e `listar_clientes` (MCP e `/api/v1`).

Ainda não entram nesta fase: orçamento e aceite digital, Drive e planilhas, fornecedores, pagamentos e logística.

## Publicar

### Render (recomendado)

1. Em [render.com](https://render.com), escolha **New > Blueprint** e conecte este repositório. O arquivo `render.yaml` já configura tudo, inclusive um disco de 5 GB em `/var/data`.
2. Preencha `REGISTRATION_CODE` e/ou `ALLOWED_EMAIL_DOMAIN` para que só a equipe consiga se cadastrar.
3. O plano precisa ser pago (0.5c-512mb ou acima) para ter disco persistente. Sem disco, os dados somem a cada deploy.

### Railway, Fly.io ou servidor próprio

Use o `Dockerfile` e monte um volume em `/data`.

## Design system

As cores, fontes, espaçamentos e raios estão em `public/css/tokens.css`. Para ajustar a marca, troque os valores ali; o resto do app só usa essas variáveis. A fonte da marca (arcadia) cai para Inter quando não está instalada.

## Backup

Copie a pasta `DATA_DIR` (arquivo `mk9.db` e pasta `uploads/`).

## Orçamento e aceite (MK9 360, fase 2)

Na ficha da demanda, a seção **Orçamento** guarda os itens, as cotações de cada fornecedor e a cotação vencedora.

- Preço do item = custo do fornecedor ÷ (1 − taxa do cliente) × (1 + gordura). Frete e deslocamento são linhas à parte, repassadas só com a taxa.
- O combinado é ter três cotações por item. Com menos, o sistema pede a justificativa.
- O orçamento vai para aprovação interna. Acima do limite, ou marcado como dúvida, só um administrador aprova.
- Aprovado, a demanda segue para Aprovação do cliente e o time gera o **link de aceite** (`/aceite/TOKEN`). O cliente vê itens, valores, escopo e os arquivos do tipo Mockup, e pode aceitar, pedir ajuste ou recusar. Ele nunca vê custo, fornecedor, taxa ou gordura.
- O aceite registra nome, cargo, e-mail, data e hora, endereço de rede, navegador e a impressão digital (SHA-256) do conteúdo aceito. O comprovante abre pela ficha e pode ser salvo em PDF.
- Cada revisão é uma versão nova. As anteriores ficam guardadas.
- Regras (taxa padrão, gordura, limite, validade, quem aprova, quem vê margem) ficam em **Modelos e clientes**, só para administradores.

Para confirmar o e-mail do cliente com um código de 6 dígitos, configure um serviço de envio com as variáveis `RESEND_API_KEY` e `MAIL_FROM`. Sem elas o aceite funciona, mas o e-mail fica apenas informado.

O site inteiro responde com `X-Robots-Tag: noindex, nofollow` e `robots.txt` bloqueando buscadores.

## Itens, fornecedores, pagamentos e logística (MK9 360, fase 4)

- **Itens da demanda** (o que hoje fica na Programação de Eventos): descrição, fornecedor, quantidade, custo, prazo combinado e situação. Nascem sozinhos do orçamento aceito e podem ser ajustados na ficha. A demanda só sai de Produção com todos os itens concluídos ou cancelados. A ficha mostra custo, logística, valor vendido e, para quem aprova, a margem.
- **Fornecedores** (`#/fornecedores`): cadastro da empresa com o que faz, UFs, contato, dados de pagamento e histórico. Entram sozinhos quando aparecem em um orçamento aceito ou item. Não são apagados; só um administrador desativa.
- **Pagamentos** (`#/pagamentos`): cada pedido de pagamento feito na ficha (valor, vencimento, forma, boleto anexado) entra em uma fila única por vencimento, com dias de atraso, reajuste e resumo por fornecedor. Administradores e as pessoas marcadas em "Quem paga" marcam como pago e anexam o comprovante.
- **Logística** (`#/logistica`): entregas e recolhas com rota (equipe, parceiro, transportadora), data, responsável, diária, quilometragem (valor por km configurável) e rastreio. Entrega de material que volta abre a recolha sozinha; recolha sem data aparece em "Em campo".
- Avisos na Caixa de entrada: pedido de pagamento novo, pagamento que vence hoje, pagamento feito, entrega ou recolha do dia e atrasada.
- Muse: `listar_fornecedores`, `fila_de_pagamentos`, `logistica_pendente`.

## Ações 360 (MK9 360, fase 5)

Demandas do setor Ações ganham na ficha:

- **Briefing da ação**: tipo (degustação, abordagem, troca de brinde, recepção, diversas), datas, horário, promotoras por dia, materiais e insumos. A data inicial vira a data de execução da demanda.
- **Direcionamento**: subtarefas para Eventos e Logística com responsável e prazo, e os **protocolos de vaga e de materiais** prontos para copiar.
- **Escala e diárias**: promotoras por dia, situação (escalada, confirmada, realizada, faltou), valor, data de pagamento e pagamento. Lembrete de confirmação um dia antes e no dia.
- **Evidências** por tipo de ação (foto no PDV e localização sempre; nota de venda na troca de brinde; interação na degustação). A ação só fecha com o checklist completo.
- **Caixa da ação**: compras pequenas como adiantamento ou reembolso, com comprovante.
- Em Ações o aceite do cliente acontece ainda na etapa Orçamento; aceito, a demanda segue para o direcionamento.

A tela **Promotoras e diárias** (`#/promotoras`) reúne o controle de diárias de todas as ações e o cadastro de promotoras. Telefone, valores e cadastro aparecem só para administradores e para o time de Ações definido ali; os demais veem apenas o primeiro nome na escala. Muse: `escala_de_acoes`.


## Painel da operação (MK9 360, fase 6)

A tela **Painel da operação** (`#/painel`) resume a esteira:

- **Farol por setor**: quantas demandas estão em andamento, no prazo, vencendo em breve e atrasadas.
- **Indicadores do mês** (com seletor de mês): pedidos, entregas, entregas no prazo, tempo médio do pedido à entrega e orçamentos aceitos.
- **Onde as demandas estão**: quantas em cada etapa e há quantos dias, em média, estão paradas nela.
- **Atrasadas**, com atalho para a ficha, e os últimos seis meses de pedidos e entregas.
- **Clientes e pessoas**: demandas por cliente e por responsável, mais pagamentos, logística e diárias pendentes.
- **Vendido, impostos, custos e margem** aparecem só para quem pode ver margem (administradores e aprovadores).

## Drive e planilhas (MK9 360, fase 3)

Ligação de mão única: o sistema é a fonte e alimenta o Google sozinho (`gsync.js`, tela em **Modelos e clientes › Google Drive e planilhas**, só para administradores).

- **Conta da empresa**: um administrador clica em *Conectar conta Google da empresa* e autoriza com a conta dona das planilhas (Drive e Planilhas). Usa as mesmas chaves do Google Agenda (`GOOGLE_CLIENT_ID` e `GOOGLE_CLIENT_SECRET`); no cliente OAuth do Google Cloud inclua também o endereço de retorno `https://360.mk9trade.com/api/gsync/callback` e ative as APIs **Google Drive** e **Google Sheets**. O app no Google Cloud precisa estar "Em produção" (no modo de teste o Google desconecta a cada 7 dias).
- **Pastas**: raiz escolhida pelo link > Ano > Mês do pedido > Cliente > UF > `NN - Título (código)` com as subpastas configuráveis (padrão 01 Orçamento, 02 Material de produção, 03 Mobiliário, 04 Pagamentos, 05 Evidências). Cada arquivo anexado na ficha sobe para a subpasta do seu tipo (mockup, briefing, visita e cotação em Orçamento; arte em Material de produção; boletos e comprovantes em Pagamentos; evidências em Evidências).
- **Comprovante do aceite**: quando o cliente aceita, o sistema gera o PDF (itens, total, escopo, nome, cargo, e-mail, data, IP, navegador e a impressão digital SHA-256 conferida) e guarda em 01 Orçamento.
- **Planilhas** (colunas achadas pelo nome do cabeçalho; células com fórmula nunca são sobrescritas; menus suspensos só recebem valores da lista):
  - CONTROLE 360° › Cronograma: uma linha por demanda no cadastro (ID = código da demanda), atualizada a cada mudança de etapa, prazo ou status, com o link da pasta.
  - PRODUÇÃO 360º › DEMANDAS EM ANDAMENTO {ano}: uma linha por pedido, status atualizado.
  - PRODUÇÃO 360º › ORÇAMENTOS: uma linha quando o orçamento vai para o cliente, status atualizado no aceite ou na recusa.
  - PRODUÇÃO 360º › 💰PRODUÇÃO💰 (ou 💰AÇÕES AMBEV💰 / 💰AÇÕES DIVERSAS💰): uma linha no aceite com o número seguinte (`NNN_producao`, guardado na demanda), valor, taxa, link do comprovante e da pasta. Faturamento, P.O e valor faturado continuam com o financeiro.
- **Fila**: tudo passa por `gsync_jobs`. Se o Google falhar, tenta de novo com espera crescente (até 6 h) e os erros aparecem na tela. *Enviar demandas abertas* coloca na fila as demandas que já existiam antes da ligação.
  - PRODUÇÃO 360º › Solicitações (cabeçalho na linha 2): uma linha por pedido de pagamento, com recebedor, dados de pagamento, material, status (pendente/pago) e link do boleto. Pedido apagado no sistema fica marcado como cancelado. A marca `MK9 360 #id` vai na coluna PEDIDO.
  - Prioridade de pagamentos › aba do mês do pedido (Abril, Maio... Dezembro): data, prazo, fornecedor, LINHA (= linha da Solicitações), valor, serviço, status, dados de pagamento e comprovante. Várias colunas não têm nome no cabeçalho, então a posição é fixa (A, C, D, E, F, G, H, L, N, O). STATUS DO PEDIDO (urgente, só faz se pagar) fica para a direção. A linha entra antes dos totais do fim da aba.
  - LOGÍSTICA MK9 › aba do ano (se não existir, a última aba): uma linha por entrega ou recolha, com valor (diária + km). CPF não é preenchido.
  - PROGRAMAÇÃO EVENTOS › aba `MÊS ANO` do aceite: um bloco por demanda (título `ORC_TÍTULO - UF/NNN_producao`, local, data, valor vendido, itens com fornecedor, custo e situação do pagamento, entregas e recolhas e TOTAL GASTO com soma). O bloco novo copia o formato do último bloco; se a aba do mês não existir, é criada duplicando a do mês mais recente e limpando os blocos.
- PROGRAMAÇÃO EVENTOS, prioridade de pagamentos e LOGÍSTICA MK9 hoje são .xlsx, que a API de planilhas não edita: é preciso convertê-las para Planilhas Google (Arquivo › Salvar como Planilhas Google) e passar a usar a convertida.
- Não ligado: Controle de diárias (o cabeçalho da aba tem dados digitados no lugar dos nomes das colunas; arrumado o cabeçalho, dá para ligar).
- Teste local sem Google: as URLs da API podem ser trocadas por `GDRIVE_API_URL`, `GDRIVE_UPLOAD_URL`, `GSHEETS_API_URL`, `GOOGLE_AUTH_URL` e `GOOGLE_TOKEN_URL` (aponte para um servidor simulado); `GSYNC_TICK_MS` muda o intervalo da fila (padrão 20 s).
