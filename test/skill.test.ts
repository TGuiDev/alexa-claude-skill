import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { intentRequest, ssml } from "./helpers.js";

process.env.CLAUDE_TIMEOUT_MS = "50";
process.env.ALEXA_SKILL_ID = "amzn1.ask.skill.teste";
process.env.DOKPLOY_URL = "http://dokploy.test";
process.env.DOKPLOY_API_KEY = "chave";
process.env.ACCESS_PHRASE = "Abacaxi Azul";
process.env.ALLOWED_USER_IDS = "user-ok";
process.env.AUDIT_LOG = join(tmpdir(), `alexa-claude-audit-${process.pid}.log`);

vi.mock("../src/claude.js", () => ({ askClaude: vi.fn() }));

const { askClaude } = await import("../src/claude.js");
const { buildSkill } = await import("../src/skill.js");
const { resetSecurityState } = await import("../src/security.js");
const mockedAsk = vi.mocked(askClaude);

function action(level: "confirm" | "passphrase", run = vi.fn(async () => "Feito.")) {
  return { type: "action" as const, action: { tool: "t", level, description: "fazer algo no servidor", run } };
}

describe("conversa", () => {
  it("responde a pergunta e guarda o histórico", async () => {
    mockedAsk.mockImplementation(async () => ({ type: "answer", text: "A lua fica a **384 mil** km." }));
    const res = await buildSkill().invoke(intentRequest("PerguntaIntent", { pergunta: "qual a distância da lua" }));
    expect(ssml(res)).toContain("A lua fica a 384 mil km.");
    expect(res.sessionAttributes?.history).toHaveLength(2);
    expect(res.response.shouldEndSession).toBe(false);
  });

  it("envia o histórico e libera ferramentas para usuário autorizado", async () => {
    mockedAsk.mockImplementation(async () => ({ type: "answer", text: "ok" }));
    const history = [
      { role: "user", content: "oi" },
      { role: "assistant", content: "olá" },
    ];
    await buildSkill().invoke(intentRequest("ConversaIntent", { texto: "e aí" }, { history }));
    expect(mockedAsk).toHaveBeenLastCalledWith(history, "e aí", { serverTools: true, passphraseEnabled: true, sessionId: "sessao-teste" });
  });

  it("não libera ferramentas para usuário fora da lista", async () => {
    mockedAsk.mockImplementation(async () => ({ type: "answer", text: "ok" }));
    await buildSkill().invoke(intentRequest("ConversaIntent", { texto: "oi" }, {}, "intruso"));
    expect(mockedAsk).toHaveBeenLastCalledWith([], "oi", { serverTools: false, passphraseEnabled: true, sessionId: "sessao-teste" });
  });

  it("nunca manda a palavra de acesso ao modelo", async () => {
    mockedAsk.mockImplementation(async () => ({ type: "answer", text: "ok" }));
    await buildSkill().invoke(intentRequest("ConversaIntent", { texto: "a senha é abacaxi azul" }));
    const sent = mockedAsk.mock.lastCall?.[1] ?? "";
    expect(sent.toLowerCase()).not.toContain("abacaxi");
  });

  it("fala resposta longa em partes e continua com sim", async () => {
    const long = Array.from({ length: 30 }, (_, i) => `Item ${i + 1} do relatório está ok.`).join(" ");
    mockedAsk.mockImplementation(async () => ({ type: "answer", text: long }));
    const skill = buildSkill();
    const first = await skill.invoke(intentRequest("PerguntaIntent", { pergunta: "como está tudo" }));
    expect(ssml(first)).toContain("Quer que eu continue?");
    expect(ssml(first)).not.toContain("Item 30");
    const rest = first.sessionAttributes?.rest as string;
    expect(rest).toContain("Item 30");
    expect(first.sessionAttributes?.history?.[1]?.content).toBe(long);

    mockedAsk.mockClear();
    const second = await skill.invoke(intentRequest("AMAZON.YesIntent", {}, first.sessionAttributes));
    expect(mockedAsk).not.toHaveBeenCalled();
    expect(ssml(second)).toContain("Item 30");
    expect(second.sessionAttributes?.rest).toBeUndefined();
  });

  it("não com resto pendente encerra a leitura sem chamar o Claude", async () => {
    mockedAsk.mockClear();
    const res = await buildSkill().invoke(intentRequest("AMAZON.NoIntent", {}, { rest: "mais coisa." }));
    expect(mockedAsk).not.toHaveBeenCalled();
    expect(ssml(res)).toContain("Tudo bem.");
    expect(res.sessionAttributes?.rest).toBeUndefined();
  });

  it("pede para continuar quando o Claude demora, e entrega depois", async () => {
    let resolve!: (v: any) => void;
    mockedAsk.mockImplementation(() => new Promise((r) => (resolve = r)));
    const skill = buildSkill();

    const first = await skill.invoke(intentRequest("PerguntaIntent", { pergunta: "algo difícil" }));
    expect(ssml(first)).toContain("Ainda estou pensando");

    resolve({ type: "answer", text: "Resposta pronta." });
    const second = await skill.invoke(intentRequest("ContinuarIntent"));
    expect(ssml(second)).toContain("Resposta pronta.");
  });

  it("trata erro da API com mensagem amigável", async () => {
    mockedAsk.mockImplementation(async () => {
      throw new Error("falhou");
    });
    const res = await buildSkill().invoke(intentRequest("PerguntaIntent", { pergunta: "teste" }));
    expect(ssml(res)).toContain("Tive um problema");
  });
});

describe("ações com confirmação", () => {
  it("só executa depois do sim", async () => {
    const run = vi.fn(async () => "Pronto, reiniciado.");
    mockedAsk.mockImplementation(async () => action("confirm", run));
    const skill = buildSkill();

    const ask = await skill.invoke(intentRequest("PerguntaIntent", { pergunta: "reinicia o sinuca" }));
    expect(ssml(ask)).toContain("Vou fazer algo no servidor. Confirma?");
    expect(run).not.toHaveBeenCalled();

    const yes = await skill.invoke(intentRequest("AMAZON.YesIntent"));
    expect(run).toHaveBeenCalledOnce();
    expect(ssml(yes)).toContain("Pronto, reiniciado.");
  });

  it("não executa quando o usuário diz não", async () => {
    const run = vi.fn(async () => "x");
    mockedAsk.mockImplementation(async () => action("confirm", run));
    const skill = buildSkill();
    await skill.invoke(intentRequest("PerguntaIntent", { pergunta: "para o app" }));
    const no = await skill.invoke(intentRequest("AMAZON.NoIntent"));
    expect(ssml(no)).toContain("cancelei");
    mockedAsk.mockImplementation(async () => ({ type: "answer", text: "ok" }));
    await skill.invoke(intentRequest("AMAZON.YesIntent"));
    expect(run).not.toHaveBeenCalled();
  });

  it("descarta a confirmação se o usuário mudar de assunto", async () => {
    const run = vi.fn(async () => "x");
    mockedAsk.mockImplementation(async () => action("confirm", run));
    const skill = buildSkill();
    await skill.invoke(intentRequest("PerguntaIntent", { pergunta: "reinicia" }));
    mockedAsk.mockImplementation(async () => ({ type: "answer", text: "Outra coisa." }));
    await skill.invoke(intentRequest("ConversaIntent", { texto: "deixa pra lá, que horas são" }));
    mockedAsk.mockImplementation(async () => ({ type: "answer", text: "Sim o quê?" }));
    const yes = await skill.invoke(intentRequest("AMAZON.YesIntent"));
    expect(run).not.toHaveBeenCalled();
    expect(ssml(yes)).toContain("Sim o quê?");
  });
});

describe("exclusões com palavra de acesso", () => {
  it("sim não basta, a palavra certa executa", async () => {
    resetSecurityState();
    const run = vi.fn(async () => "Apagado.");
    mockedAsk.mockImplementation(async () => action("passphrase", run));
    const skill = buildSkill();

    const ask = await skill.invoke(intentRequest("PerguntaIntent", { pergunta: "apaga o app teste" }));
    expect(ssml(ask)).toContain("palavra de acesso");

    const yes = await skill.invoke(intentRequest("AMAZON.YesIntent"));
    expect(ssml(yes)).toContain("precisa da palavra de acesso");
    expect(run).not.toHaveBeenCalled();

    const ok = await skill.invoke(intentRequest("PalavraAcessoIntent", { senha: "abacaxi azul" }));
    expect(run).toHaveBeenCalledOnce();
    expect(ssml(ok)).toContain("Apagado.");
  });

  it("fala livre durante a espera é tratada como palavra, sem ir ao modelo", async () => {
    resetSecurityState();
    const run = vi.fn(async () => "Apagado.");
    mockedAsk.mockImplementation(async () => action("passphrase", run));
    const skill = buildSkill();
    await skill.invoke(intentRequest("PerguntaIntent", { pergunta: "apaga o app teste" }));
    const callsBefore = mockedAsk.mock.calls.length;

    const res = await skill.invoke(intentRequest("ConversaIntent", { texto: "Abacaxi, azul!" }));
    expect(mockedAsk.mock.calls.length).toBe(callsBefore);
    expect(run).toHaveBeenCalledOnce();
    expect(ssml(res)).toContain("Apagado.");
  });

  it("palavra errada não executa e três erros bloqueiam", async () => {
    resetSecurityState();
    const run = vi.fn(async () => "Apagado.");
    mockedAsk.mockImplementation(async () => action("passphrase", run));
    const skill = buildSkill();
    await skill.invoke(intentRequest("PerguntaIntent", { pergunta: "apaga tudo" }));

    const e1 = await skill.invoke(intentRequest("PalavraAcessoIntent", { senha: "banana" }));
    expect(ssml(e1)).toContain("Palavra incorreta");
    await skill.invoke(intentRequest("PalavraAcessoIntent", { senha: "laranja" }));
    const e3 = await skill.invoke(intentRequest("PalavraAcessoIntent", { senha: "uva" }));
    expect(ssml(e3)).toContain("bloqueadas");

    // Mesmo com a palavra certa, fica bloqueado
    await skill.invoke(intentRequest("PerguntaIntent", { pergunta: "apaga tudo" }));
    const blocked = await skill.invoke(intentRequest("PalavraAcessoIntent", { senha: "abacaxi azul" }));
    expect(ssml(blocked)).not.toContain("Apagado.");
    expect(run).not.toHaveBeenCalled();
    resetSecurityState();
  });

  it("palavra sem ação pendente não faz nada", async () => {
    const res = await buildSkill().invoke(intentRequest("PalavraAcessoIntent", { senha: "abacaxi azul" }));
    expect(ssml(res)).toContain("Não há nenhuma ação");
  });

  it("usuário fora da lista não executa nem com a palavra certa", async () => {
    resetSecurityState();
    const run = vi.fn(async () => "Apagado.");
    mockedAsk.mockImplementation(async () => action("passphrase", run));
    const skill = buildSkill();
    await skill.invoke(intentRequest("PerguntaIntent", { pergunta: "apaga" }, {}, "intruso"));
    await skill.invoke(intentRequest("PalavraAcessoIntent", { senha: "abacaxi azul" }, {}, "intruso"));
    expect(run).not.toHaveBeenCalled();
  });
});
