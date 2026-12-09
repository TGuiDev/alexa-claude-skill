import { describe, expect, it, vi } from "vitest";

process.env.DOKPLOY_URL = "http://dokploy.test";
process.env.DOKPLOY_API_KEY = "chave";

vi.mock("../src/dokploy.js", async (orig) => ({
  ...(await orig<typeof import("../src/dokploy.js")>()),
  listApps: vi.fn(async () => [
    { id: "a1", name: "sinuca", kind: "application", status: "done", project: "jogos" },
    { id: "c1", name: "beszel-hub", kind: "compose", status: "done", project: "infra" },
    { id: "c2", name: "beszel-agent", kind: "compose", status: "done", project: "infra" },
  ]),
  appAction: vi.fn(async () => undefined),
  cleanup: vi.fn(async () => undefined),
  listContainers: vi.fn(async () => []),
}));

const dokploy = await import("../src/dokploy.js");
const { runTool, toolSpecs, resolveByName } = await import("../src/tools.js");

describe("resolveByName", () => {
  const items = ["sinuca", "beszel-hub", "beszel-agent"];
  it("acha por nome exato ou parcial, sem acento", () => {
    expect(resolveByName(items, "Sinúca", (x) => x)).toBe("sinuca");
    expect(resolveByName(items, "hub", (x) => x)).toBe("beszel-hub");
  });
  it("avisa quando é ambíguo ou não existe", () => {
    expect(resolveByName(items, "beszel", (x) => x)).toContain("Mais de um");
    expect(resolveByName(items, "grafana", (x) => x)).toContain("Nada encontrado");
  });
});

describe("ferramentas", () => {
  it("esconde as de exclusão sem palavra de acesso", () => {
    const names = (on: boolean) => toolSpecs(on).map((t) => t.name);
    expect(names(false)).not.toContain("apagar_app");
    expect(names(true)).toContain("apagar_app");
  });

  it("recusa ferramenta de exclusão quando desativada", async () => {
    const out = await runTool("apagar_app", { app: "sinuca", apagar_volumes: false }, false);
    expect(out.kind).toBe("result");
  });

  it("ações não executam ao serem chamadas, só ao rodar run()", async () => {
    const out = await runTool("gerenciar_app", { app: "sinuca", acao: "reimplantar" }, true);
    expect(out.kind).toBe("action");
    expect(dokploy.appAction).not.toHaveBeenCalled();
    if (out.kind !== "action") return;
    expect(out.action.level).toBe("confirm");
    expect(out.action.description).toBe("reimplantar o app sinuca");
    await out.action.run();
    expect(dokploy.appAction).toHaveBeenCalledWith(expect.objectContaining({ id: "a1" }), "redeploy");
  });

  it("apagar exige palavra de acesso", async () => {
    const out = await runTool("apagar_app", { app: "hub", apagar_volumes: true }, true);
    expect(out.kind === "action" && out.action.level).toBe("passphrase");
    if (out.kind === "action") expect(out.action.description).toContain("beszel-hub junto com os volumes");
  });

  it("nome ambíguo volta como resultado para o modelo perguntar", async () => {
    const out = await runTool("gerenciar_app", { app: "beszel", acao: "parar" }, true);
    expect(out.kind).toBe("result");
  });
});

describe("resolveContainer", async () => {
  const { resolveContainer } = await import("../src/tools.js");
  const c = (name: string, state: string) => ({ containerId: name, name, image: "x", state, status: "" });
  it("prefere o container em execução quando há antigos parados com o mesmo nome", () => {
    const all = [c("sinuca-web.1.aaa", "exited"), c("sinuca-web.1.bbb", "running"), c("sinuca-web.1.ccc", "exited")];
    const r = resolveContainer(all, "sinuca web");
    expect(typeof r !== "string" && r.name).toBe("sinuca-web.1.bbb");
  });
  it("cai para todos se nenhum em execução bater", () => {
    const r = resolveContainer([c("velho.1.x", "exited")], "velho");
    expect(typeof r !== "string" && r.name).toBe("velho.1.x");
  });
});

describe("containers do Swarm", async () => {
  const { swarmService } = await import("../src/tools.js");
  it("reconhece o nome de tarefa do Swarm", () => {
    expect(swarmService("sinuca-web-zakhup.1.2s0k4dc2icjen1uibyy4j5omm")).toBe("sinuca-web-zakhup");
    expect(swarmService("gallant_babbage")).toBeUndefined();
  });

  it("recusa reiniciar ou remover container do Swarm em execução", async () => {
    vi.mocked(dokploy.listContainers).mockImplementation(async () => [
      { containerId: "1", name: "app-x.1.aaaaaaaaaaaaaaaaaaaaaaaaa", image: "i", state: "running", status: "" },
    ]);
    for (const tool of ["reiniciar_container", "remover_container"]) {
      const out = await runTool(tool, { container: "app x" }, true);
      expect(out.kind).toBe("result");
      if (out.kind === "result") expect(out.content).toContain("gerenciar_app");
    }
  });

  it("permite remover container parado do Swarm (limpeza)", async () => {
    vi.mocked(dokploy.listContainers).mockImplementation(async () => [
      { containerId: "1", name: "app-x.1.aaaaaaaaaaaaaaaaaaaaaaaaa", image: "i", state: "exited", status: "" },
    ]);
    const out = await runTool("remover_container", { container: "app x" }, true);
    expect(out.kind).toBe("action");
  });
});
