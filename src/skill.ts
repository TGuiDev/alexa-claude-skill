import * as Alexa from "ask-sdk-core";
import type { HandlerInput, RequestHandler, ErrorHandler } from "ask-sdk-core";
import type { Response } from "ask-sdk-model";
import { audit } from "./audit.js";
import { askClaude, type AskResult, type Turn } from "./claude.js";
import { config, isPrivateSkill, serverToolsEnabled } from "./config.js";
import { clearPending, getPending, startPending, waitFor } from "./pending.js";
import {
  clearPendingAction,
  getPendingAction,
  isLocked,
  passphraseEnabled,
  phraseMatches,
  redact,
  registerFailure,
  registerSuccess,
  setPendingAction,
  userAllowed,
} from "./security.js";
import { escapeSsml, splitSpeech, toPlain, truncateForAlexa } from "./speech.js";
import type { PreparedAction } from "./tools.js";

/** Funções de sessão do backend em uso (Claude Code no container ou agente do host). */
type BackendHooks = {
  warmUp: (sessionId: string, opts: ReturnType<typeof askOptions>) => void;
  noteForSession: (sessionId: string, note: string) => void;
  closeSession: (sessionId: string) => void;
  cancelAction?: (sessionId: string, action: PreparedAction) => void;
};
async function cli(): Promise<BackendHooks | undefined> {
  if (config.backend === "cli") return import("./claude-cli.js");
  if (config.backend === "agent") return import("./agent-client.js");
  return undefined;
}

function askOptions(input: HandlerInput) {
  return {
    serverTools: serverToolsEnabled() && userAllowed(userId(input)),
    passphraseEnabled: passphraseEnabled(),
    sessionId: sessionId(input),
  };
}

const REPROMPT = "Quer perguntar mais alguma coisa?";
const STILL_THINKING =
  "Ainda estou pensando nessa. Diga continuar daqui a pouco para ouvir a resposta.";
const ASK_PASSPHRASE = "Para confirmar, diga: a palavra é, seguida da palavra de acesso.";

// ---------- utilidades ----------

function getHistory(input: HandlerInput): Turn[] {
  const attrs = input.attributesManager.getSessionAttributes();
  return Array.isArray(attrs.history) ? (attrs.history as Turn[]) : [];
}

function pushHistory(input: HandlerInput, question: string, answer: string): void {
  const attrs = input.attributesManager.getSessionAttributes();
  const history: Turn[] = [
    ...getHistory(input),
    { role: "user", content: question },
    { role: "assistant", content: answer },
  ];
  attrs.history = history.slice(-config.maxHistoryTurns * 2);
  input.attributesManager.setSessionAttributes(attrs);
}

const sessionId = (input: HandlerInput) => input.requestEnvelope.session?.sessionId ?? "sem-sessao";
const userId = (input: HandlerInput) => input.requestEnvelope.context?.System?.user?.userId;
const isIntent = (input: HandlerInput, ...names: string[]) =>
  Alexa.getRequestType(input.requestEnvelope) === "IntentRequest" &&
  names.includes(Alexa.getIntentName(input.requestEnvelope));

function say(input: HandlerInput, speech: string, reprompt = REPROMPT): Response {
  return input.responseBuilder.speak(speech).reprompt(reprompt).getResponse();
}

const ASK_MORE = "Quer que eu continue?";

/** Fala a resposta; se for longa, fala só o começo e guarda o resto para "continuar". */
function speakAnswer(input: HandlerInput, answer: string): Response {
  return speakPart(input, toPlain(answer));
}

function speakPart(input: HandlerInput, plain: string): Response {
  const { head, rest } = splitSpeech(plain, config.speechMaxChars);
  setRest(input, rest);
  const speech = truncateForAlexa(escapeSsml(head));
  return rest ? say(input, `${speech} ${ASK_MORE}`, "Diga sim para eu continuar.") : say(input, speech);
}

function getRest(input: HandlerInput): string {
  const rest = input.attributesManager.getSessionAttributes().rest;
  return typeof rest === "string" ? rest : "";
}

function setRest(input: HandlerInput, rest: string): void {
  const attrs = input.attributesManager.getSessionAttributes();
  if (rest) attrs.rest = rest;
  else delete attrs.rest;
  input.attributesManager.setSessionAttributes(attrs);
}

/** Fala "deixa eu pensar" enquanto o Claude responde (não bloqueia). */
function sendProgressive(input: HandlerInput): void {
  try {
    const client = input.serviceClientFactory?.getDirectiveServiceClient();
    const requestId = input.requestEnvelope.request.requestId;
    client
      ?.enqueue({
        header: { requestId },
        directive: { type: "VoicePlayer.Speak", speech: "Deixa eu pensar." },
      })
      .catch(() => undefined);
  } catch {
    // Resposta progressiva é opcional
  }
}

function slot(input: HandlerInput, name: string): string | undefined {
  return Alexa.getSlotValue(input.requestEnvelope, name)?.trim() || undefined;
}

// ---------- fluxo principal ----------

/** Entrega o resultado do Claude: uma resposta falada ou um pedido de confirmação. */
function deliver(input: HandlerInput, question: string, result: AskResult): Response {
  if (result.type === "answer") {
    pushHistory(input, question, result.text);
    return speakAnswer(input, result.text);
  }

  const { action } = result;
  const desc = escapeSsml(action.description);
  if (action.level === "passphrase" && isLocked()) {
    return say(input, "As ações de exclusão estão bloqueadas por alguns minutos depois de tentativas erradas.");
  }
  setPendingAction(sessionId(input), action, question);
  if (action.level === "passphrase") {
    return say(input, `Vou ${desc}. ${ASK_PASSPHRASE}`, ASK_PASSPHRASE);
  }
  return say(input, `Vou ${desc}. Confirma?`, "Diga sim para confirmar ou não para cancelar.");
}

async function ask(input: HandlerInput, rawQuestion: string): Promise<Response> {
  const id = sessionId(input);
  setRest(input, ""); // pergunta nova descarta o resto da resposta anterior
  const question = redact(rawQuestion);

  sendProgressive(input);
  const entry = startPending(
    id,
    question,
    askClaude(getHistory(input), question, askOptions(input)),
  );
  const result = await waitFor(entry, config.timeoutMs);

  if (result === undefined) {
    if (entry.error) {
      clearPending(id);
      throw entry.error;
    }
    return say(input, STILL_THINKING, "Diga continuar.");
  }

  clearPending(id);
  return deliver(input, question, result);
}

async function execute(input: HandlerInput, auth: "confirmacao" | "palavra_de_acesso"): Promise<Response> {
  const id = sessionId(input);
  const pending = getPendingAction(id);
  clearPendingAction(id);
  if (!pending) return say(input, "Não há nenhuma ação esperando confirmação.");

  const { action, question } = pending;
  if (!userAllowed(userId(input))) {
    return say(input, "Sua conta não tem permissão para fazer ações no servidor.");
  }

  try {
    const outcome = await action.run();
    await audit({ event: "action_executed", userId: userId(input), action: action.description, auth });
    if (typeof outcome !== "string") return deliver(input, question, outcome);
    const message = outcome;
    (await cli())?.noteForSession(id, `o usuário confirmou e a ação foi executada: ${message}`);
    pushHistory(input, question, message);
    return speakAnswer(input, message);
  } catch (err) {
    await audit({ event: "action_failed", userId: userId(input), action: action.description, auth, detail: String(err) });
    (await cli())?.noteForSession(id, `a ação "${action.description}" foi confirmada mas falhou: ${String(err).slice(0, 200)}`);
    pushHistory(input, question, `Tentei ${action.description}, mas deu erro.`);
    return say(input, `Não consegui ${escapeSsml(action.description)}. O Dokploy devolveu um erro.`);
  }
}

async function tryPassphrase(input: HandlerInput, spoken: string): Promise<Response> {
  const id = sessionId(input);
  const pending = getPendingAction(id);
  if (!pending || pending.action.level !== "passphrase") {
    return say(input, "Não há nenhuma ação esperando a palavra de acesso.");
  }
  if (isLocked()) {
    clearPendingAction(id);
    return say(input, "As ações de exclusão estão bloqueadas por alguns minutos.");
  }
  if (phraseMatches(spoken)) {
    registerSuccess();
    return execute(input, "palavra_de_acesso");
  }

  const locked = registerFailure();
  await audit({ event: "passphrase_failed", userId: userId(input), action: pending.action.description });
  if (locked) {
    clearPendingAction(id);
    await audit({ event: "lockout", userId: userId(input), detail: `${config.lockoutMs / 60000} minutos` });
    return say(
      input,
      `Palavra incorreta. As exclusões ficaram bloqueadas por ${Math.round(config.lockoutMs / 60000)} minutos.`,
    );
  }
  return say(input, "Palavra incorreta. Tente de novo ou diga cancelar.", ASK_PASSPHRASE);
}

async function cancelPendingAction(input: HandlerInput): Promise<Response | undefined> {
  const id = sessionId(input);
  const pending = getPendingAction(id);
  if (!pending) return undefined;
  clearPendingAction(id);
  await audit({ event: "action_cancelled", userId: userId(input), action: pending.action.description });
  const hooks = await cli();
  hooks?.noteForSession(id, `o usuário cancelou a ação "${pending.action.description}".`);
  hooks?.cancelAction?.(id, pending.action);
  pushHistory(input, pending.question, `Ação cancelada: ${pending.action.description}.`);
  return say(input, "Tudo bem, cancelei.");
}

// ---------- handlers ----------

/** Modo agent: contas fora da lista não usam a skill de jeito nenhum (o Claude tem terminal de root). */
const PrivateSkillHandler: RequestHandler = {
  canHandle: (input) =>
    isPrivateSkill() &&
    Alexa.getRequestType(input.requestEnvelope) !== "SessionEndedRequest" &&
    (config.allowedUserIds.length === 0 || !userAllowed(userId(input))),
  handle(input) {
    console.log(`Acesso negado (skill privada) para: ${userId(input)}`);
    return input.responseBuilder.speak("Desculpe, esta skill é privada.").withShouldEndSession(true).getResponse();
  },
};

const LaunchHandler: RequestHandler = {
  canHandle: (input) => Alexa.getRequestType(input.requestEnvelope) === "LaunchRequest",
  handle(input) {
    if (serverToolsEnabled() && !userAllowed(userId(input))) {
      console.log(`Usuário sem permissão para ações no servidor: ${userId(input)}`);
    } else if (serverToolsEnabled() && config.allowedUserIds.length === 0) {
      console.log(`ALLOWED_USER_IDS vazio. Seu userId da Alexa é: ${userId(input)}`);
    }
    void cli().then((c) => c?.warmUp(sessionId(input), askOptions(input)));
    return say(input, "Modo Claude ativado. O que você quer saber?", "Pode perguntar o que quiser.");
  },
};

const AskHandler: RequestHandler = {
  canHandle: (input) => isIntent(input, "PerguntaIntent", "ConversaIntent"),
  async handle(input) {
    const question = slot(input, "pergunta") ?? slot(input, "texto");
    if (!question) return say(input, "Não entendi a pergunta. Pode repetir?", "Pode repetir a pergunta?");

    const pending = getPendingAction(sessionId(input));
    // Se uma exclusão espera a palavra de acesso, qualquer fala livre é tratada como tentativa
    // (assim a palavra nunca vai para o modelo, mesmo dita sem "a palavra é").
    if (pending?.action.level === "passphrase") return tryPassphrase(input, question);
    // Mudou de assunto: a confirmação pendente é descartada.
    if (pending) clearPendingAction(sessionId(input));

    return ask(input, question);
  },
};

const ContinueHandler: RequestHandler = {
  canHandle: (input) => isIntent(input, "ContinuarIntent"),
  async handle(input) {
    const id = sessionId(input);
    const entry = getPending(id);
    if (!entry && getRest(input)) return speakPart(input, getRest(input));
    if (!entry) return say(input, "Não tenho nenhuma resposta pendente. O que você quer saber?");

    const result = entry.result ?? (await waitFor(entry, config.timeoutMs));
    if (result === undefined) {
      if (entry.error) {
        clearPending(id);
        throw entry.error;
      }
      return say(input, STILL_THINKING, "Diga continuar.");
    }
    clearPending(id);
    return deliver(input, entry.question, result);
  },
};

const YesHandler: RequestHandler = {
  canHandle: (input) => isIntent(input, "AMAZON.YesIntent"),
  async handle(input) {
    const pending = getPendingAction(sessionId(input));
    if (!pending && getRest(input)) return speakPart(input, getRest(input));
    if (!pending) return ask(input, "sim");
    if (pending.action.level === "passphrase") {
      return say(input, `Essa ação precisa da palavra de acesso. ${ASK_PASSPHRASE}`, ASK_PASSPHRASE);
    }
    return execute(input, "confirmacao");
  },
};

const NoHandler: RequestHandler = {
  canHandle: (input) => isIntent(input, "AMAZON.NoIntent"),
  async handle(input) {
    const cancelled = await cancelPendingAction(input);
    if (cancelled) return cancelled;
    if (getRest(input)) {
      setRest(input, "");
      return say(input, "Tudo bem.");
    }
    return ask(input, "não");
  },
};

const PassphraseHandler: RequestHandler = {
  canHandle: (input) => isIntent(input, "PalavraAcessoIntent"),
  handle(input) {
    return tryPassphrase(input, slot(input, "senha") ?? "");
  },
};

const NewConversationHandler: RequestHandler = {
  canHandle: (input) => isIntent(input, "NovaConversaIntent"),
  async handle(input) {
    clearPending(sessionId(input));
    clearPendingAction(sessionId(input));
    (await cli())?.closeSession(sessionId(input));
    input.attributesManager.setSessionAttributes({ history: [] });
    return say(input, "Pronto, comecei uma conversa nova. O que você quer saber?");
  },
};

const HelpHandler: RequestHandler = {
  canHandle: (input) => isIntent(input, "AMAZON.HelpIntent"),
  handle(input) {
    const server = serverToolsEnabled()
      ? " Também posso ver o estado do servidor, dos apps e dos sites, e reiniciar ou apagar coisas com sua confirmação."
      : "";
    return say(
      input,
      "Você pode me perguntar qualquer coisa, por exemplo: pergunta qual a distância até a lua." +
        server +
        " Diga nova conversa para recomeçar, ou parar para sair.",
      "O que você quer saber?",
    );
  },
};

const StopHandler: RequestHandler = {
  canHandle: (input) => isIntent(input, "AMAZON.CancelIntent", "AMAZON.StopIntent", "AMAZON.NavigateHomeIntent"),
  async handle(input) {
    const cancelled = await cancelPendingAction(input);
    if (cancelled) return cancelled;
    clearPending(sessionId(input));
    (await cli())?.closeSession(sessionId(input));
    return input.responseBuilder.speak("Até mais!").withShouldEndSession(true).getResponse();
  },
};

const FallbackHandler: RequestHandler = {
  canHandle: (input) => isIntent(input, "AMAZON.FallbackIntent"),
  handle: (input) =>
    say(
      input,
      "Não peguei. Tente começar com pergunta, por exemplo: pergunta o que é um buraco negro.",
      "O que você quer saber?",
    ),
};

const SessionEndedHandler: RequestHandler = {
  canHandle: (input) => Alexa.getRequestType(input.requestEnvelope) === "SessionEndedRequest",
  async handle(input) {
    clearPending(sessionId(input));
    clearPendingAction(sessionId(input));
    (await cli())?.closeSession(sessionId(input));
    return input.responseBuilder.getResponse();
  },
};

const ErrorHandlerImpl: ErrorHandler = {
  canHandle: () => true,
  handle(input, error) {
    console.error("Erro na skill:", error);
    return say(input, "Tive um problema para falar com o Claude agora. Tente de novo em instantes.");
  },
};

/** Registra o tipo de pedido e o intent (sem valores de slots, que podem conter a palavra de acesso). */
const LogInterceptor = {
  process(input: HandlerInput) {
    const req = input.requestEnvelope.request;
    const intent = req.type === "IntentRequest" ? ` ${req.intent.name}` : "";
    const reason = req.type === "SessionEndedRequest" ? ` motivo=${req.reason}${req.error ? ` erro=${req.error.type}: ${req.error.message}` : ""}` : "";
    console.log(`alexa: ${req.type}${intent}${reason}`);
  },
};

export function buildSkill() {
  const builder = Alexa.SkillBuilders.custom()
    .addRequestInterceptors(LogInterceptor)
    .addRequestHandlers(
      PrivateSkillHandler,
      LaunchHandler,
      AskHandler,
      ContinueHandler,
      YesHandler,
      NoHandler,
      PassphraseHandler,
      NewConversationHandler,
      HelpHandler,
      StopHandler,
      FallbackHandler,
      SessionEndedHandler,
    )
    .addErrorHandlers(ErrorHandlerImpl)
    .withApiClient(new Alexa.DefaultApiClient());

  if (config.skillId) builder.withSkillId(config.skillId);
  return builder.create();
}
