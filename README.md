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

## Comandos de voz

| Você diz | O que acontece |
|---|---|
| "Alexa, abrir modo claude" | Abre a skill |
| "pergunta / me explica / me conta / quero saber ..." ou qualquer frase | Envia para o Claude |
| "continuar" | Ouve uma resposta que demorou |
| "nova conversa" | Apaga o contexto da conversa |
| "ajuda" | Explica como usar |
| "parar" / "tchau" | Sai |

## Rodando

### 1. Variáveis de ambiente

```bash
cp .env.example .env
```

| Variável | Padrão | Descrição |
|---|---|---|
| `ANTHROPIC_API_KEY` | — | Chave da API da Anthropic (obrigatória) |
| `ALEXA_SKILL_ID` | — | ID da skill (`amzn1.ask.skill...`). Recomendado em produção |
| `CLAUDE_MODEL` | `claude-opus-5-5` | Modelo usado. `claude-haiku-5-5` responde mais rápido e custa menos |
| `CLAUDE_EFFORT` | `low` | `low`, `medium`, `high`, `xhigh` ou `max`. Para voz, `low` é o ideal |
| `CLAUDE_TIMEOUT_MS` | `6000` | Tempo de espera antes do "ainda estou pensando" (mantenha < 7000) |
| `MAX_HISTORY_TURNS` | `6` | Trocas mantidas na memória da sessão |
| `PORT` | `3000` | Porta HTTP |
| `VERIFY_SIGNATURE` | `true` | Só desative para testes locais com `curl` |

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

No **Dokploy**: crie uma aplicação apontando para este repositório (build type *Dockerfile*), configure as variáveis de ambiente, exponha a porta `3000` e associe um domínio com HTTPS (ex.: `alexa.seudominio.com`). O endpoint da skill fica em `https://alexa.seudominio.com/alexa` e o health check em `/health`.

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
  claude.ts     chamada à API do Claude e prompt de sistema para voz
  pending.ts    respostas que passaram do tempo limite da Alexa
  speech.ts     limpeza de Markdown e escape de SSML
  config.ts     variáveis de ambiente
skill-package/  manifesto e modelo de interação pt-BR
test/           testes (vitest)
```

## Licença

MIT
