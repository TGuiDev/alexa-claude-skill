import { describe, expect, it, vi } from "vitest";

vi.mock("../src/claude.js", () => ({ askClaude: vi.fn() }));
process.env.CLAUDE_TIMEOUT_MS = "50";

const { askClaude } = await import("../src/claude.js");
const { buildSkill } = await import("../src/skill.js");
const mockedAsk = vi.mocked(askClaude);

function intentRequest(name: string, slots: Record<string, string> = {}, attributes: object = {}) {
  return {
    version: "1.0",
    session: {
      new: false,
      sessionId: "sessao-teste",
      application: { applicationId: "amzn1.ask.skill.teste" },
      attributes,
      user: { userId: "user" },
    },
    context: {
      System: {
        application: { applicationId: "amzn1.ask.skill.teste" },
        user: { userId: "user" },
        apiEndpoint: "https://api.amazonalexa.com",
      },
    },
    request: {
      type: "IntentRequest",
      requestId: "req-1",
      timestamp: new Date().toISOString(),
      locale: "pt-BR",
      intent: {
        name,
        confirmationStatus: "NONE",
        slots: Object.fromEntries(
          Object.entries(slots).map(([k, v]) => [k, { name: k, value: v, confirmationStatus: "NONE" }]),
        ),
      },
    },
  } as any;
}

const ssml = (res: any) => res.response.outputSpeech?.ssml as string;

describe("skill", () => {

  it("responde a pergunta e guarda o histórico", async () => {
    mockedAsk.mockResolvedValue("A lua fica a **384 mil** km.");
    const res = await buildSkill().invoke(intentRequest("PerguntaIntent", { pergunta: "qual a distância da lua" }));
    expect(ssml(res)).toContain("A lua fica a 384 mil km.");
    expect(res.sessionAttributes?.history).toHaveLength(2);
    expect(res.response.shouldEndSession).toBe(false);
  });

  it("envia o histórico anterior ao Claude", async () => {
    mockedAsk.mockResolvedValue("ok");
    const history = [
      { role: "user", content: "oi" },
      { role: "assistant", content: "olá" },
    ];
    await buildSkill().invoke(intentRequest("ConversaIntent", { texto: "e aí" }, { history }));
    expect(mockedAsk).toHaveBeenCalledWith(history, "e aí");
  });

  it("pede para continuar quando o Claude demora, e entrega depois", async () => {
    let resolve!: (v: string) => void;
    mockedAsk.mockReturnValue(new Promise((r) => (resolve = r)));
    const skill = buildSkill();

    const first = await skill.invoke(intentRequest("PerguntaIntent", { pergunta: "algo difícil" }));
    expect(ssml(first)).toContain("Ainda estou pensando");

    resolve("Resposta pronta.");
    const second = await skill.invoke(intentRequest("ContinuarIntent"));
    expect(ssml(second)).toContain("Resposta pronta.");
    expect(second.sessionAttributes?.history).toHaveLength(2);
  });

  it("trata erro da API com mensagem amigável", async () => {
    mockedAsk.mockImplementation(async () => {
      throw new Error("falhou");
    });
    const res = await buildSkill().invoke(intentRequest("PerguntaIntent", { pergunta: "teste" }));
    expect(ssml(res)).toContain("Tive um problema");
  });
});
