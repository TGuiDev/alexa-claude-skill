import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

process.env.CLAUDE_CLI_PATH = fileURLToPath(new URL("./fixtures/fake-claude.mjs", import.meta.url));
process.env.ANTHROPIC_API_KEY = "nao-deve-ir-para-o-cli";

vi.mock("../src/dokploy.js", async (orig) => ({
  ...(await orig<typeof import("../src/dokploy.js")>()),
  listApps: vi.fn(async () => [{ id: "a1", name: "sinuca", kind: "application", status: "done", project: "jogos" }]),
  appAction: vi.fn(async () => undefined),
}));

const dokploy = await import("../src/dokploy.js");
const cli = await import("../src/claude-cli.js");
const opts = (sessionId: string) => ({ serverTools: true, passphraseEnabled: false, sessionId });

afterEach(() => {
  cli.closeAllSessions();
  delete process.env.FAKE_CLAUDE_MODE;
});

describe("buildPrompt", () => {
  it("inclui o histórico", () => {
    expect(cli.buildPrompt([], "oi")).toBe("oi");
    const p = cli.buildPrompt([{ role: "user", content: "a" }, { role: "assistant", content: "b" }], "c");
    expect(p).toContain("Usuário: a\nVocê: b");
    expect(p).toContain("Nova mensagem do usuário: c");
  });
});

describe("backend Claude Code", () => {
  it("responde isolado e sem repassar a chave da API", async () => {
    const r = await cli.askClaudeCli([], "olá", opts("s1"));
    expect(r.type === "answer" && r.text).toMatch(/^eco\(1\): olá \| isolado=true/);
  });

  it("reaproveita o mesmo processo na mesma conversa e manda o histórico só na primeira vez", async () => {
    const history = [{ role: "user" as const, content: "antes" }, { role: "assistant" as const, content: "ok" }];
    const a = await cli.askClaudeCli(history, "um", opts("s2"));
    const b = await cli.askClaudeCli(history, "dois", opts("s2"));
    const pid = (r: typeof a) => (r.type === "answer" ? r.text.split("pid=")[1] : "");
    expect(pid(a)).toBe(pid(b));
    expect(a.type === "answer" && a.text).toContain("Conversa até agora");
    expect(b.type === "answer" && b.text).toMatch(/^eco\(2\): dois/);
  });

  it("conversas diferentes usam processos diferentes", async () => {
    const a = await cli.askClaudeCli([], "x", opts("s3"));
    const b = await cli.askClaudeCli([], "x", opts("s4"));
    expect(a.type === "answer" && a.text.split("pid=")[1]).not.toBe(b.type === "answer" && b.text.split("pid=")[1]);
  });

  it("aquecimento conta como primeira mensagem", async () => {
    cli.warmUp("s5", opts("s5"));
    const r = await cli.askClaudeCli([{ role: "user", content: "h" }], "pergunta", opts("s5"));
    expect(r.type === "answer" && r.text).toMatch(/^eco\(2\): pergunta/);
  });

  it("repassa o que aconteceu fora da sessão na próxima mensagem", async () => {
    await cli.askClaudeCli([], "a", opts("s6"));
    cli.noteForSession("s6", "a ação foi executada.");
    const r = await cli.askClaudeCli([], "b", opts("s6"));
    expect(r.type === "answer" && r.text).toContain("[Aconteceu desde a última mensagem: a ação foi executada.]");
  });

  it("devolve a ação assim que é proposta, sem esperar o turno acabar e sem executar", async () => {
    process.env.FAKE_CLAUDE_MODE = "propose";
    const started = Date.now();
    const r = await cli.askClaudeCli([], "para o sinuca", opts("s7"));
    expect(Date.now() - started).toBeLessThan(2000);
    expect(r.type).toBe("action");
    if (r.type === "action") expect(r.action.description).toBe("parar o app sinuca");
    expect(dokploy.appAction).not.toHaveBeenCalled();
  });

  it("propaga erro do Claude Code", async () => {
    process.env.FAKE_CLAUDE_MODE = "error";
    await expect(cli.askClaudeCli([], "x", opts("s8"))).rejects.toThrow("error_during_execution");
  });
});
