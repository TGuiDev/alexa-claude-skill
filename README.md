# alexa-claude-skill

Skill da Alexa para conversar com o **Claude** (Anthropic) em português, por voz.

> "Alexa, abrir modo claude" → "O que você quer saber?" → conversa livre, com memória enquanto a skill estiver aberta.

## Como funciona

```
Echo ──► Alexa (nuvem Amazon) ──HTTPS──► este servidor (/alexa) ──► API do Claude
```

- Servidor **Node.js + TypeScript + Express**, usando `ask-sdk-core` e o SDK oficial `@anthropic-ai/sdk`.
- Verifica a **assinatura e o timestamp** de toda requisição (exigido pela Amazon para endpoints próprios) e, opcionalmente, o ID da skill.
- Guarda as últimas trocas da conversa nos atributos da sessão da Alexa (nada fica salvo no servidor).
- A Alexa espera no máximo ~8 segundos. Enquanto o Claude pensa, a skill diz "Deixa eu pensar" (resposta progressiva). Se passar de `CLAUDE_TIMEOUT_MS`, ela avisa que ainda está pensando e você diz **"continuar"** para ouvir a resposta quando ficar pronta.
- A resposta do modelo é limpa de Markdown e escapada para SSML antes de ser falada.

## API ou assinatura do Claude

A skill funciona de dois jeitos, escolhidos por `CLAUDE_BACKEND`:

| | `api` | `cli` |
|---|---|---|
| Cobrança | Créditos da API (console.anthropic.com), por uso | Sua assinatura do Claude (Pro/Max), dentro dos limites do plano |
| Credencial | `ANTHROPIC_API_KEY` | `CLAUDE_CODE_OAUTH_TOKEN`, gerado com `claude setup-token` |
| Como chama o Claude | SDK `@anthropic-ai/sdk` | Claude Code em modo não interativo (`claude -p`), instalado na imagem |
| Tempo típico | 1–3 s | 1–3 s (sessão do Claude Code aberta por conversa) |

No modo `cli`, o Claude Code roda **isolado**: `--tools ""` (sem terminal, arquivos ou web), `--restricted` (ignora configurações, plugins e hooks), `--strict-mcp-config` (só o MCP da skill) e `--no-session-persistence`. As ferramentas do servidor chegam a ele por um servidor MCP próprio (`src/mcp-server.ts`): consultas rodam ali, e ações apenas são registradas e voltam para a skill pedir confirmação. Use o modo `cli` só para você: a assinatura é pessoal.

Para responder rápido, cada conversa da Alexa mantém **um processo do Claude Code aberto** (`--input-format stream-json`), com o MCP já carregado. Ele é iniciado em segundo plano assim que você abre a skill, guarda o contexto da conversa e fecha quando você sai, diz "nova conversa" ou fica 5 minutos parado (no máximo 3 abertos ao mesmo tempo). Quando o modelo propõe uma ação, a skill pede a confirmação na hora, sem esperar o turno dele terminar.

Para gerar o token, rode no seu terminal (não aqui no chat, porque ele aparece na tela):

```bash
claude setup-token
```

e cole o valor em `CLAUDE_CODE_OAUTH_TOKEN` no Dokploy.

## Comandos de voz

| Você diz | O que acontece |
|---|---|
| "Alexa, abrir modo claude" | Abre a skill |
| "pergunta / me explica / me conta / quero saber ..." ou qualquer frase | Envia para o Claude |
| "continuar" | Ouve uma resposta que demorou |
| "nova conversa" | Apaga o contexto da conversa |
| "ajuda" | Explica como usar |
| "parar" / "tchau" | Sai |
| "como está o servidor?" / "quais containers estão parados?" | Consulta o servidor (se as ações estiverem ativas) |
| "reinicia o app X" → "sim" | Ação com confirmação |
| "apaga o app X" → "a palavra é ..." | Exclusão com palavra de acesso |

## Ações no servidor

Com `DOKPLOY_URL`, `DOKPLOY_API_KEY` e `ALEXA_SKILL_ID` definidos, o Claude ganha ferramentas para administrar o servidor **pela API do Dokploy**. O container da skill não tem acesso ao Docker.

| Nível | Ferramentas | Como é autorizado |
|---|---|---|
| Consulta | estado do servidor (memória, CPU, carga, discos), apps, containers, sites no ar | Executa direto |
| Ação | reimplantar, parar ou iniciar um app; reiniciar um container | A skill pergunta "Confirma?" e só executa com **"sim"** |
| Exclusão | apagar app/compose (e volumes, se pedido), remover container, limpeza do Docker | Só com a **palavra de acesso** ("a palavra é ...") |

Como a segurança funciona:

- **Quem decide é o código, não o modelo.** O Claude só *propõe* uma ação. Ela fica guardada no servidor da skill e só é executada pelo handler de confirmação. O modelo não tem como executar nada sozinho.
- **O Claude nunca vê a palavra de acesso.** Enquanto uma exclusão espera a palavra, qualquer fala é tratada como tentativa e não é enviada ao modelo. Se a palavra aparecer em outra fala, ela é removida antes do envio.
- **Bloqueio:** depois de `MAX_PASSPHRASE_FAILURES` tentativas erradas (padrão 3), as exclusões ficam bloqueadas por `LOCKOUT_MINUTES` (padrão 15). O bloqueio vale para todas as sessões.
- **A confirmação expira** em `CONFIRM_TTL_SECONDS` (padrão 120 s), e mudar de assunto a descarta.
- **Só a sua conta:** com `ALLOWED_USER_IDS`, outras contas Alexa só conversam. Para descobrir o seu userId, abra a skill uma vez com a lista vazia e veja o log.
- **Containers do Swarm:** os apps do Dokploy rodam como serviços do Swarm. A skill não reinicia nem remove direto um container desses em execução (isso deixaria um container órfão) e usa reimplantar o app no lugar. Containers parados podem ser removidos.
- **Nomes ambíguos** ("sinuca" quando existem `sinuca-web` e `sinuca-server`) nunca viram ação: o Claude pergunta qual deles.
- **Auditoria:** toda ação executada, cancelada ou com falha, e toda tentativa errada de palavra de acesso, é gravada em `AUDIT_LOG` (padrão `/data/audit.log`) e no log do container. A palavra em si nunca é registrada.
- Sem `ACCESS_PHRASE` (ou com menos de 8 letras), as ferramentas de exclusão nem são oferecidas ao modelo.

> A palavra de acesso é falada em voz alta: quem estiver por perto ouve, e a Amazon guarda a transcrição. Use uma palavra que você não usa em nenhum outro lugar e troque-a de vez em quando.

## Rodando

### 1. Variáveis de ambiente

```bash
cp .env.example .env
```

| Variável | Padrão | Descrição |
|---|---|---|
| `CLAUDE_BACKEND` | `api` | `api` (créditos da API) ou `cli` (assinatura via Claude Code) |
| `ANTHROPIC_API_KEY` | — | Chave da API da Anthropic (backend `api`) |
| `CLAUDE_CODE_OAUTH_TOKEN` | — | Token da assinatura, de `claude setup-token` (backend `cli`) |
| `CLAUDE_CLI_MODEL` | `haiku` | Modelo no backend `cli`: `haiku`, `sonnet` ou `opus` |
| `CLAUDE_CLI_TIMEOUT_MS` | `60000` | Tempo máximo de uma chamada ao Claude Code |
| `ALEXA_SKILL_ID` | — | ID da skill (`amzn1.ask.skill...`). Recomendado em produção |
| `CLAUDE_MODEL` | `claude-opus-5-5` | Modelo usado. `claude-haiku-5-5` responde mais rápido e custa menos |
| `CLAUDE_EFFORT` | `low` | `low`, `medium`, `high`, `xhigh` ou `max`. Para voz, `low` é o ideal |
| `CLAUDE_TIMEOUT_MS` | `6000` | Tempo de espera antes do "ainda estou pensando" (mantenha < 7000) |
| `MAX_HISTORY_TURNS` | `6` | Trocas mantidas na memória da sessão |
| `PORT` | `3000` | Porta HTTP |
| `VERIFY_SIGNATURE` | `true` | Só desative para testes locais com `curl` |
| `DOKPLOY_URL` | — | URL do Dokploy (no próprio Dokploy: `http://dokploy:3000`). Ativa as ações |
| `DOKPLOY_API_KEY` | — | Chave da API do Dokploy (crie uma só para a skill) |
| `ALLOWED_USER_IDS` | — | userIds da Alexa que podem agir no servidor |
| `ACCESS_PHRASE` | — | Palavra de acesso das exclusões (mín. 8 letras) |
| `SITES` | — | Sites verificáveis: `blog=https://...,loja=https://...` |
| `DISK_PATHS` | — | Discos extras no status: `backup=/host/storage` (monte só leitura) |
| `AUDIT_LOG` | `/data/audit.log` | Arquivo de auditoria |
| `CONFIRM_TTL_SECONDS` | `120` | Validade de uma confirmação pendente |
| `MAX_PASSPHRASE_FAILURES` / `LOCKOUT_MINUTES` | `3` / `15` | Bloqueio por tentativas erradas |

### 2. Local

```bash
npm install
npm run dev        # recarrega ao salvar
npm test           # testes
```

### 3. Docker / Dokploy

```bash
docker compose up -d --build
```

No **Dokploy**: crie uma aplicação apontando para este repositório (build type *Dockerfile*), configure as variáveis de ambiente, exponha a porta `3000` e associe um domínio com HTTPS (ex.: `alexa.seudominio.com`). O endpoint da skill fica em `https://alexa.seudominio.com/alexa` e o health check em `/health`. Para as ações no servidor, use `DOKPLOY_URL=http://dokploy:3000` e monte um volume em `/data` para o log de auditoria.

## Criando a skill na Amazon

1. Acesse o [Alexa Developer Console](https://developer.amazon.com/alexa/console/ask) e crie uma skill **Custom**, idioma **Português (BR)**, com backend **Provision your own**.
2. Em **Interaction Model → JSON Editor**, cole o conteúdo de [`skill-package/interactionModels/custom/pt-BR.json`](skill-package/interactionModels/custom/pt-BR.json), salve e clique em **Build Model**.
3. Em **Endpoint**, escolha **HTTPS**, informe `https://SEU-DOMINIO/alexa` e selecione *"My development endpoint has a certificate from a trusted certificate authority"*.
4. Copie o **Skill ID** para a variável `ALEXA_SKILL_ID` e reinicie o servidor.
5. Na aba **Test**, ative o modo *Development* e diga "abrir modo claude". A skill também funciona nos seus dispositivos Echo logados na mesma conta.

Se preferir a [ASK CLI](https://developer.amazon.com/docs/smapi/quick-start-alexa-skills-kit-command-line-interface.html), a pasta `skill-package/` já está no formato esperado; ajuste o `uri` do endpoint em `skill.json` antes de fazer o deploy.

## Estrutura

```
src/
  index.ts      servidor Express + verificação da Alexa
  skill.ts      handlers (abrir, perguntar, continuar, nova conversa, ajuda, sair)
  claude.ts     backend api: SDK da Anthropic e loop de ferramentas
  claude-cli.ts backend cli: Claude Code isolado com a assinatura
  mcp-server.ts ferramentas do servidor expostas ao Claude Code via MCP
  prompts.ts    prompt de sistema para voz
  tools.ts      ferramentas do servidor e seus níveis de autorização
  dokploy.ts    cliente da API do Dokploy
  security.ts   palavra de acesso, bloqueio, usuários autorizados, ações pendentes
  audit.ts      log de auditoria
  pending.ts    respostas que passaram do tempo limite da Alexa
  speech.ts     limpeza de Markdown e escape de SSML
  config.ts     variáveis de ambiente
skill-package/  manifesto e modelo de interação pt-BR
test/           testes (vitest)
```

## Licença

MIT

## Backend "agent": o Claude com terminal no servidor

Com `CLAUDE_BACKEND=agent`, a skill não usa ferramentas fixas: ela repassa a conversa para um **agente que roda no host** (fora do container, como root), que mantém um Claude Code aberto por conversa com acesso ao terminal. Ele responde qualquer coisa que dê para descobrir pelo terminal (nome do computador, processador, logs, temperatura...) e pode agir no servidor.

```
Alexa ──HTTPS──> container da skill ──socket Unix──> agente no host ──> Claude Code (Bash)
```

Segurança:

- **Nada novo exposto na rede:** o agente só escuta num socket Unix (`/var/lib/alexa-claude-agent/agent.sock`, dono uid 1000, modo 600), montado no container, e exige o `AGENT_TOKEN` em toda chamada.
- **Comandos só de leitura** (que o próprio Claude Code reconhece como tal, como `df`, `free`, `cat`, `docker ps`) rodam direto.
- **Qualquer outro comando** passa pela ferramenta de permissão (`--permission-prompt-tool`): o agente nega, registra a proposta e a skill lê o comando em voz alta pedindo **"sim"**. Comandos destrutivos (`rm`, `reboot`, `kill`, `docker rm/prune`, `DROP TABLE`...) exigem a **palavra de acesso**. Só depois da confirmação aquele comando exato é liberado, uma vez.
- O Claude Code roda com `--setting-sources project --permission-mode manual`: nenhuma regra "allow" das suas configurações vale aqui.
- **Skill privada:** neste modo, contas fora de `ALLOWED_USER_IDS` não usam a skill de jeito nenhum, e a lista não pode ficar vazia.
- As memórias do servidor (`AGENT_MEMORY_DIR`) entram no prompt para ele saber onde fica cada coisa.

Instalação no host:

```sh
npm ci && npm run build
printf 'AGENT_TOKEN=%s\n' "$(openssl rand -hex 32)" > /etc/alexa-claude-agent.env && chmod 600 /etc/alexa-claude-agent.env
cp deploy/alexa-claude-agent.service /etc/systemd/system/ && systemctl daemon-reload && systemctl enable --now alexa-claude-agent
```

No container da skill: monte `/var/lib/alexa-claude-agent` no mesmo caminho e defina `CLAUDE_BACKEND=agent` e o mesmo `AGENT_TOKEN`. O Claude Code do host usa o login de root (`claude login`), ou seja, a sua assinatura.
