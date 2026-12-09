import Anthropic from "@anthropic-ai/sdk";
import { config } from "./config.js";
import { runTool, toolSpecs, type PreparedAction } from "./tools.js";

export type Turn = { role: "user" | "assistant"; content: string };

export type AskResult = { type: "answer"; text: string } | { type: "action"; action: PreparedAction };

export type AskOptions = { serverTools: boolean; passphraseEnabled: boolean };

const BASE_PROMPT = `Você é o Claude, respondendo por voz através de uma Alexa.
Responda sempre em português do Brasil, de forma natural e conversacional.
Seja breve: de uma a quatro frases, a menos que o usuário peça mais detalhes.
Nunca use Markdown, listas, tabelas, emojis, URLs ou blocos de código: tudo o que você escrever será lido em voz alta.
Escreva números, siglas e símbolos do jeito que devem ser falados.
Se a pergunta for ambígua, faça uma pergunta curta para esclarecer.`;

const TOOLS_PROMPT = `

Você também administra o servidor caseiro do usuário pelas ferramentas disponíveis.
Use as ferramentas de consulta sempre que a pergunta for sobre o servidor, apps, containers, discos ou sites, e resuma o resultado em poucas frases faladas, arredondando números.
Quando o usuário pedir uma ação, chame a ferramenta correspondente diretamente: a skill pede a confirmação ou a palavra de acesso ao usuário por conta própria. Não peça confirmação você mesmo e nunca peça, mencione ou tente adivinhar a palavra de acesso.
Se um nome for ambíguo, pergunte qual deles antes de agir.`;

const client = new Anthropic();

// Modelos que aceitam o fallback automático do servidor em caso de recusa.
const FALLBACK_MODELS = /^claude-(opus-5|sonnet-5-5|fable-5)/;
const MAX_TOOL_ROUNDS = 6;

function textOf(content: Anthropic.Beta.BetaContentBlock[]): string {
  return content
    .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
    .map((b) => b.text)
    .join(" ")
    .trim();
}

export async function askClaude(history: Turn[], question: string, opts: AskOptions): Promise<AskResult> {
  const messages: Anthropic.Beta.BetaMessageParam[] = [
    ...history.map((t) => ({ role: t.role, content: t.content })),
    { role: "user", content: question },
  ];
  const tools = opts.serverTools ? toolSpecs(opts.passphraseEnabled) : [];
  const useFallback = FALLBACK_MODELS.test(config.model);

  for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
    const response = await client.beta.messages.create({
      model: config.model,
      max_tokens: 4096,
      system: BASE_PROMPT + (tools.length ? TOOLS_PROMPT : ""),
      output_config: { effort: config.effort },
      messages,
      ...(tools.length ? { tools } : {}),
      ...(useFallback
        ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const }
        : {}),
    });

    if (response.stop_reason === "refusal") {
      return { type: "answer", text: "Desculpe, não posso ajudar com isso." };
    }
    if (response.stop_reason !== "tool_use") {
      return { type: "answer", text: textOf(response.content) || "Desculpe, não consegui pensar em uma resposta." };
    }

    // Histórico só cresce no fim (o conteúdo da resposta volta inteiro, inclusive o raciocínio).
    messages.push({ role: "assistant", content: response.content });

    const results: Anthropic.Beta.BetaToolResultBlockParam[] = [];
    for (const block of response.content) {
      if (block.type !== "tool_use") continue;
      try {
        const outcome = await runTool(block.name, block.input, opts.passphraseEnabled);
        if (outcome.kind === "action") {
          // Ações que mudam o servidor nunca rodam aqui: voltam para a skill pedir confirmação.
          return { type: "action", action: outcome.action };
        }
        results.push({ type: "tool_result", tool_use_id: block.id, content: outcome.content });
      } catch (err) {
        results.push({ type: "tool_result", tool_use_id: block.id, content: `Erro: ${String(err)}`, is_error: true });
      }
    }
    messages.push({ role: "user", content: results });
  }

  return { type: "answer", text: "Essa ficou complicada demais. Pode pedir de um jeito mais direto?" };
}
