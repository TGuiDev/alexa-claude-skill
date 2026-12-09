import * as Alexa from "ask-sdk-core";
import type { HandlerInput, RequestHandler, ErrorHandler } from "ask-sdk-core";
import type { Response } from "ask-sdk-model";
import { askClaude, type Turn } from "./claude.js";
import { config } from "./config.js";
import { clearPending, getPending, startPending, waitFor } from "./pending.js";
import { toSpeech, truncateForAlexa } from "./speech.js";

const REPROMPT = "Quer perguntar mais alguma coisa?";
const STILL_THINKING =
  "Ainda estou pensando nessa. Diga continuar daqui a pouco para ouvir a resposta.";

function getHistory(input: HandlerInput): Turn[] {
  const attrs = input.attributesManager.getSessionAttributes();
  return Array.isArray(attrs.history) ? (attrs.history as Turn[]) : [];
}

function pushHistory(input: HandlerInput, question: string, answer: string): void {
  const attrs = input.attributesManager.getSessionAttributes();
  const history = [...getHistory(input), { role: "user", content: question }, { role: "assistant", content: answer }];
  attrs.history = history.slice(-config.maxHistoryTurns * 2);
  input.attributesManager.setSessionAttributes(attrs);
}

function sessionId(input: HandlerInput): string {
  return input.requestEnvelope.session?.sessionId ?? "sem-sessao";
}

function speakAnswer(input: HandlerInput, answer: string): Response {
  return input.responseBuilder
    .speak(truncateForAlexa(toSpeech(answer)))
    .reprompt(REPROMPT)
    .getResponse();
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

function questionFromSlots(input: HandlerInput): string | undefined {
  const req = input.requestEnvelope;
  const value =
    Alexa.getSlotValue(req, "pergunta") ?? Alexa.getSlotValue(req, "texto");
  return value?.trim() || undefined;
}

const LaunchHandler: RequestHandler = {
  canHandle: (input) => Alexa.getRequestType(input.requestEnvelope) === "LaunchRequest",
  handle: (input) =>
    input.responseBuilder
      .speak("Modo Claude ativado. O que você quer saber?")
      .reprompt("Pode perguntar o que quiser.")
      .getResponse(),
};

const AskHandler: RequestHandler = {
  canHandle: (input) =>
    Alexa.getRequestType(input.requestEnvelope) === "IntentRequest" &&
    ["PerguntaIntent", "ConversaIntent"].includes(Alexa.getIntentName(input.requestEnvelope)),
  async handle(input) {
    const question = questionFromSlots(input);
    if (!question) {
      return input.responseBuilder
        .speak("Não entendi a pergunta. Pode repetir?")
        .reprompt("Pode repetir a pergunta?")
        .getResponse();
    }

    sendProgressive(input);
    const id = sessionId(input);
    const entry = startPending(id, question, askClaude(getHistory(input), question));
    const answer = await waitFor(entry, config.timeoutMs);

    if (answer === undefined) {
      if (entry.error) throw entry.error;
      return input.responseBuilder.speak(STILL_THINKING).reprompt("Diga continuar.").getResponse();
    }

    clearPending(id);
    pushHistory(input, question, answer);
    return speakAnswer(input, answer);
  },
};

const ContinueHandler: RequestHandler = {
  canHandle: (input) =>
    Alexa.getRequestType(input.requestEnvelope) === "IntentRequest" &&
    Alexa.getIntentName(input.requestEnvelope) === "ContinuarIntent",
  async handle(input) {
    const id = sessionId(input);
    const entry = getPending(id);
    if (!entry) {
      return input.responseBuilder
        .speak("Não tenho nenhuma resposta pendente. O que você quer saber?")
        .reprompt(REPROMPT)
        .getResponse();
    }

    const answer = entry.result ?? (await waitFor(entry, config.timeoutMs));
    if (answer === undefined) {
      if (entry.error) {
        clearPending(id);
        throw entry.error;
      }
      return input.responseBuilder.speak(STILL_THINKING).reprompt("Diga continuar.").getResponse();
    }

    clearPending(id);
    pushHistory(input, entry.question, answer);
    return speakAnswer(input, answer);
  },
};

const NewConversationHandler: RequestHandler = {
  canHandle: (input) =>
    Alexa.getRequestType(input.requestEnvelope) === "IntentRequest" &&
    Alexa.getIntentName(input.requestEnvelope) === "NovaConversaIntent",
  handle(input) {
    clearPending(sessionId(input));
    input.attributesManager.setSessionAttributes({ history: [] });
    return input.responseBuilder
      .speak("Pronto, comecei uma conversa nova. O que você quer saber?")
      .reprompt(REPROMPT)
      .getResponse();
  },
};

const HelpHandler: RequestHandler = {
  canHandle: (input) =>
    Alexa.getRequestType(input.requestEnvelope) === "IntentRequest" &&
    Alexa.getIntentName(input.requestEnvelope) === "AMAZON.HelpIntent",
  handle: (input) =>
    input.responseBuilder
      .speak(
        "Você pode me perguntar qualquer coisa, por exemplo: pergunta quanto é a distância até a lua. " +
          "Eu lembro da conversa enquanto a skill estiver aberta. Diga nova conversa para recomeçar, ou parar para sair.",
      )
      .reprompt("O que você quer saber?")
      .getResponse(),
};

const StopHandler: RequestHandler = {
  canHandle: (input) =>
    Alexa.getRequestType(input.requestEnvelope) === "IntentRequest" &&
    ["AMAZON.CancelIntent", "AMAZON.StopIntent", "AMAZON.NavigateHomeIntent"].includes(
      Alexa.getIntentName(input.requestEnvelope),
    ),
  handle(input) {
    clearPending(sessionId(input));
    return input.responseBuilder.speak("Até mais!").withShouldEndSession(true).getResponse();
  },
};

const FallbackHandler: RequestHandler = {
  canHandle: (input) =>
    Alexa.getRequestType(input.requestEnvelope) === "IntentRequest" &&
    Alexa.getIntentName(input.requestEnvelope) === "AMAZON.FallbackIntent",
  handle: (input) =>
    input.responseBuilder
      .speak("Não peguei. Tente começar com pergunta, por exemplo: pergunta o que é um buraco negro.")
      .reprompt("O que você quer saber?")
      .getResponse(),
};

const SessionEndedHandler: RequestHandler = {
  canHandle: (input) => Alexa.getRequestType(input.requestEnvelope) === "SessionEndedRequest",
  handle(input) {
    clearPending(sessionId(input));
    return input.responseBuilder.getResponse();
  },
};

const ErrorHandlerImpl: ErrorHandler = {
  canHandle: () => true,
  handle(input, error) {
    console.error("Erro na skill:", error);
    return input.responseBuilder
      .speak("Tive um problema para falar com o Claude agora. Tente de novo em instantes.")
      .reprompt(REPROMPT)
      .getResponse();
  },
};

export function buildSkill() {
  const builder = Alexa.SkillBuilders.custom()
    .addRequestHandlers(
      LaunchHandler,
      AskHandler,
      ContinueHandler,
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
