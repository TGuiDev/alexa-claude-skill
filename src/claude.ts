import Anthropic from "@anthropic-ai/sdk";
import { config } from "./config.js";

export type Turn = { role: "user" | "assistant"; content: string };

const SYSTEM_PROMPT = `Você é o Claude, respondendo por voz através de uma Alexa.
Responda sempre em português do Brasil, de forma natural e conversacional.
Seja breve: de uma a quatro frases, a menos que o usuário peça mais detalhes.
Nunca use Markdown, listas, tabelas, emojis, URLs ou blocos de código: tudo o que você escrever será lido em voz alta.
Escreva números, siglas e símbolos do jeito que devem ser falados.
Se a pergunta for ambígua, faça uma pergunta curta para esclarecer.`;

const client = new Anthropic();

// Modelos que aceitam o fallback automático do servidor em caso de recusa.
const FALLBACK_MODELS = /^claude-(opus-5|sonnet-5-5|fable-5)/;

export async function askClaude(history: Turn[], question: string): Promise<string> {
  const messages: Anthropic.Beta.BetaMessageParam[] = [
    ...history.map((t) => ({ role: t.role, content: t.content })),
    { role: "user", content: question },
  ];

  const useFallback = FALLBACK_MODELS.test(config.model);

  const response = await client.beta.messages.create({
    model: config.model,
    max_tokens: 4096,
    system: SYSTEM_PROMPT,
    output_config: { effort: config.effort },
    messages,
    ...(useFallback
      ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const }
      : {}),
  });

  if (response.stop_reason === "refusal") {
    return "Desculpe, não posso ajudar com isso.";
  }

  const text = response.content
    .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
    .map((b) => b.text)
    .join(" ")
    .trim();

  return text || "Desculpe, não consegui pensar em uma resposta.";
}
