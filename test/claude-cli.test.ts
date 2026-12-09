import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";

process.env.CLAUDE_CLI_PATH = fileURLToPath(new URL("./fixtures/fake-claude.mjs", import.meta.url));
process.env.ANTHROPIC_API_KEY = "nao-deve-ir-para-o-cli";

vi.mock("../src/dokploy.js", async (orig) => ({
  ...(await orig<typeof import("../src/dokploy.js")>()),
  listApps: vi.fn(async () => [{ id: "a1", name: "sinuca", kind: "application", status: "done", project: "jogos" }]),
  appAction: vi.fn(async () => undefined),
}));

const dokploy = await import("../src/dokploy.js");
const { askClaudeCli, buildPrompt } = await import("../src/claude-cli.js");
const opts = { serverTools: true, passphraseEnabled: false };

describe("buildPrompt", () => {
  it("inclui o histórico", () => {
    expect(buildPrompt([], "oi")).toBe("oi");
    const p = buildPrompt([{ role: "user", content: "a" }, { role: "assistant", content: "b" }], "c");
    expect(p).toContain("Usuário: a\nVocê: b");
    expect(p).toContain("Nova mensagem do usuário: c");
  });
});

describe("backend Claude Code", () => {
  it("responde isolado e sem repassar a chave da API", async () => {
    delete process.env.FAKE_CLAUDE_MODE;
    const r = await askClaudeCli([], "olá", opts);
    expect(r).toEqual({ type: "answer", text: "eco: olá | isolado=true" });
  });

  it("transforma a proposta do MCP em ação pendente, sem executar", async () => {
    process.env.FAKE_CLAUDE_MODE = "propose";
    const r = await askClaudeCli([], "para o sinuca", opts);
    expect(r.type).toBe("action");
    if (r.type === "action") expect(r.action.description).toBe("parar o app sinuca");
    expect(dokploy.appAction).not.toHaveBeenCalled();
  });

  it("propaga erro do Claude Code", async () => {
    process.env.FAKE_CLAUDE_MODE = "error";
    await expect(askClaudeCli([], "x", opts)).rejects.toThrow("error_during_execution");
  });
});
