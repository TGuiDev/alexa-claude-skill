import type Anthropic from "@anthropic-ai/sdk";
import { statfs } from "node:fs/promises";
import os from "node:os";
import { config } from "./config.js";
import * as dokploy from "./dokploy.js";
import { normalize } from "./text.js";

/** read: executa direto · confirm: pede "sim" · passphrase: pede a palavra de acesso */
export type Level = "read" | "confirm" | "passphrase";

/** Ação que muda o servidor: só é executada pelo código da skill, depois da confirmação. */
export type PreparedAction = {
  tool: string;
  level: Exclude<Level, "read">;
  /** Frase falada, ex.: "reimplantar o app sinuca" */
  description: string;
  /** Texto falado ao concluir, ou outra ação que também precisa de confirmação. */
  run: () => Promise<string | { type: "action"; action: PreparedAction }>;
  /** Id do comando no agente do host (backend "agent"). */
  agentId?: string;
};

export type ToolOutcome = { kind: "result"; content: string } | { kind: "action"; action: PreparedAction };

type ToolDef = {
  level: Level;
  spec: Anthropic.Beta.BetaTool;
  handle: (input: any) => Promise<ToolOutcome>;
};

const result = (content: unknown): ToolOutcome => ({
  kind: "result",
  content: typeof content === "string" ? content : JSON.stringify(content),
});

const gb = (bytes: number) => Math.round((bytes / 1024 ** 3) * 10) / 10;

function schema(properties: Record<string, unknown>) {
  return {
    type: "object" as const,
    properties,
    required: Object.keys(properties),
    additionalProperties: false,
  };
}

/** Acha um único item pelo nome falado. */
export function resolveByName<T>(items: T[], spoken: string, nameOf: (t: T) => string): T | string {
  const q = normalize(spoken);
  if (!q) return "Nome vazio.";
  const exact = items.filter((i) => normalize(nameOf(i)) === q);
  if (exact.length === 1) return exact[0];
  const partial = items.filter((i) => normalize(nameOf(i)).includes(q));
  if (partial.length === 1) return partial[0];
  if (partial.length === 0 && exact.length === 0) {
    return `Nada encontrado com o nome "${spoken}". Disponíveis: ${items.map(nameOf).slice(0, 30).join(", ")}`;
  }
  const many = exact.length > 1 ? exact : partial;
  return `Mais de um resultado para "${spoken}": ${many.map(nameOf).slice(0, 10).join(", ")}. Pergunte ao usuário qual deles.`;
}

/** Containers de serviços do Swarm têm nome "<serviço>.<réplica>.<id da tarefa>". */
export function swarmService(name: string): string | undefined {
  return /^(.+)\.\d+\.[a-z0-9]{25}$/.exec(name)?.[1];
}

/** Mexer direto num container do Swarm em execução deixa um container órfão: o certo é reimplantar o app. */
function swarmGuard(c: dokploy.Container): ToolOutcome | undefined {
  const service = swarmService(c.name);
  if (!service || c.state !== "running") return undefined;
  return result(
    `O container ${c.name} pertence ao serviço ${service}, gerenciado pelo Swarm. Mexer direto nele deixa um container órfão. ` +
      `Use gerenciar_app com acao "reimplantar" no app correspondente.`,
  );
}

/** Prefere os containers em execução (o Swarm deixa os antigos parados com o mesmo nome). */
export function resolveContainer(all: dokploy.Container[], spoken: string): dokploy.Container | string {
  const running = all.filter((c) => c.state === "running");
  const fromRunning = resolveByName(running, spoken, (x) => x.name);
  return typeof fromRunning === "string" ? resolveByName(all, spoken, (x) => x.name) : fromRunning;
}

const kindLabel = (a: dokploy.App) => (a.kind === "compose" ? "o compose" : "o app");

const APP_ACTIONS = {
  reimplantar: { api: "redeploy", verb: "reimplantar", done: "foi reimplantado" },
  parar: { api: "stop", verb: "parar", done: "foi parado" },
  iniciar: { api: "start", verb: "iniciar", done: "foi iniciado" },
} as const;

const CLEANUP_LABELS: Record<dokploy.CleanupKind, string> = {
  imagens: "apagar as imagens Docker não usadas",
  containers_parados: "apagar todos os containers parados",
  volumes: "apagar os volumes Docker não usados, o que pode apagar dados",
  cache_build: "limpar o cache de build do Docker",
  tudo: "fazer a limpeza completa do Docker: imagens, containers parados, volumes e cache",
};

const TOOLS: ToolDef[] = [
  {
    level: "read",
    spec: {
      name: "status_servidor",
      description:
        "Mostra o estado do servidor caseiro: memória, CPU, carga, discos, tempo ligado e quantidade de containers.",
      input_schema: schema({}),
      strict: true,
    },
    async handle() {
      const health = await dokploy.serverHealth();
      const disks: Record<string, unknown> = {};
      for (const [name, path] of config.diskPaths) {
        try {
          const s = await statfs(path);
          const total = s.blocks * s.bsize;
          disks[name] = { totalGB: gb(total), livreGB: gb(s.bavail * s.bsize) };
        } catch {
          disks[name] = "indisponível";
        }
      }
      const r = health.resources;
      return result({
        memoria: r && { totalGB: gb(r.memTotalBytes), usadaGB: gb(r.memUsedBytes) },
        cpus: r?.cpuCount,
        carga_1_5_15min: os.loadavg().map((n) => Math.round(n * 100) / 100),
        ligado_ha_horas: Math.round(os.uptime() / 3600),
        disco_principal: health.disk && { totalGB: gb(health.disk.totalBytes), usadoGB: gb(health.disk.usedBytes) },
        outros_discos: disks,
        containers: health.containers,
      });
    },
  },
  {
    level: "read",
    spec: {
      name: "listar_apps",
      description: "Lista os apps e composes do Dokploy com projeto e status (running, idle, error, done).",
      input_schema: schema({}),
      strict: true,
    },
    async handle() {
      const apps = await dokploy.listApps();
      return result(apps.map(({ name, kind, status, project }) => ({ name, kind, status, project })));
    },
  },
  {
    level: "read",
    spec: {
      name: "listar_containers",
      description: "Lista os containers Docker do servidor com nome, imagem e estado.",
      input_schema: schema({
        apenas_parados: { type: "boolean", description: "true para listar só os que não estão rodando" },
      }),
      strict: true,
    },
    async handle(input: { apenas_parados: boolean }) {
      const all = await dokploy.listContainers();
      const list = input.apenas_parados ? all.filter((c) => c.state !== "running") : all;
      return result(list.map(({ name, image, state, status }) => ({ name, image, state, status })));
    },
  },
  {
    level: "read",
    spec: {
      name: "verificar_site",
      description: `Verifica se um site está no ar. Sites conhecidos: ${[...config.sites.keys()].join(", ") || "nenhum configurado"}.`,
      input_schema: schema({ nome: { type: "string", description: "Nome do site, da lista de sites conhecidos" } }),
      strict: true,
    },
    async handle(input: { nome: string }) {
      const sites = [...config.sites.entries()];
      const found = resolveByName(sites, input.nome, ([name]) => name);
      if (typeof found === "string") return result(found);
      const [name, url] = found;
      const started = Date.now();
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(8000), redirect: "follow" });
        return result({ site: name, no_ar: res.ok, status_http: res.status, tempo_ms: Date.now() - started });
      } catch (err) {
        return result({ site: name, no_ar: false, erro: String(err) });
      }
    },
  },
  {
    level: "confirm",
    spec: {
      name: "gerenciar_app",
      description:
        "Reimplanta (reinicia), para ou inicia um app ou compose do Dokploy. Use esta ferramenta quando o usuário pedir para reiniciar, reimplantar, parar ou ligar um app ou site. A skill pede confirmação ao usuário antes de executar.",
      input_schema: schema({
        app: { type: "string", description: "Nome do app como o usuário falou" },
        acao: { type: "string", enum: Object.keys(APP_ACTIONS) },
      }),
      strict: true,
    },
    async handle(input: { app: string; acao: keyof typeof APP_ACTIONS }) {
      const app = resolveByName(await dokploy.listApps(), input.app, (a) => a.name);
      if (typeof app === "string") return result(app);
      const act = APP_ACTIONS[input.acao];
      return {
        kind: "action",
        action: {
          tool: "gerenciar_app",
          level: "confirm",
          description: `${act.verb} ${kindLabel(app)} ${app.name}`,
          run: async () => {
            await dokploy.appAction(app, act.api);
            return `Pronto, ${app.name} ${act.done}.`;
          },
        },
      };
    },
  },
  {
    level: "confirm",
    spec: {
      name: "reiniciar_container",
      description:
        "Reinicia um container Docker específico. Use só quando o usuário falar explicitamente em container; para apps do Dokploy use gerenciar_app. A skill pede confirmação ao usuário antes de executar.",
      input_schema: schema({ container: { type: "string", description: "Nome (ou parte do nome) do container" } }),
      strict: true,
    },
    async handle(input: { container: string }) {
      const c = resolveContainer(await dokploy.listContainers(), input.container);
      if (typeof c === "string") return result(c);
      const guard = swarmGuard(c);
      if (guard) return guard;
      return {
        kind: "action",
        action: {
          tool: "reiniciar_container",
          level: "confirm",
          description: `reiniciar o container ${c.name}`,
          run: async () => {
            await dokploy.containerAction(c.containerId, "restartContainer");
            return `Pronto, o container ${c.name} foi reiniciado.`;
          },
        },
      };
    },
  },
  {
    level: "passphrase",
    spec: {
      name: "apagar_app",
      description:
        "Apaga permanentemente um app ou compose do Dokploy. Exige a palavra de acesso, que a própria skill pede ao usuário.",
      input_schema: schema({
        app: { type: "string", description: "Nome do app como o usuário falou" },
        apagar_volumes: { type: "boolean", description: "true só se o usuário pediu explicitamente para apagar os dados/volumes" },
      }),
      strict: true,
    },
    async handle(input: { app: string; apagar_volumes: boolean }) {
      const app = resolveByName(await dokploy.listApps(), input.app, (a) => a.name);
      if (typeof app === "string") return result(app);
      const volumes = input.apagar_volumes && app.kind === "compose";
      return {
        kind: "action",
        action: {
          tool: "apagar_app",
          level: "passphrase",
          description: `apagar permanentemente ${kindLabel(app)} ${app.name}${volumes ? " junto com os volumes" : ""}`,
          run: async () => {
            await dokploy.appAction(app, "delete", volumes);
            return `${app.name} foi apagado.`;
          },
        },
      };
    },
  },
  {
    level: "passphrase",
    spec: {
      name: "remover_container",
      description: "Remove um container Docker pelo nome. Exige a palavra de acesso, que a própria skill pede ao usuário.",
      input_schema: schema({ container: { type: "string", description: "Nome (ou parte do nome) do container" } }),
      strict: true,
    },
    async handle(input: { container: string }) {
      const c = resolveContainer(await dokploy.listContainers(), input.container);
      if (typeof c === "string") return result(c);
      const guard = swarmGuard(c);
      if (guard) return guard;
      return {
        kind: "action",
        action: {
          tool: "remover_container",
          level: "passphrase",
          description: `remover o container ${c.name}`,
          run: async () => {
            await dokploy.containerAction(c.containerId, "removeContainer");
            return `O container ${c.name} foi removido.`;
          },
        },
      };
    },
  },
  {
    level: "passphrase",
    spec: {
      name: "limpeza_docker",
      description: "Limpa recursos Docker não usados. Exige a palavra de acesso, que a própria skill pede ao usuário.",
      input_schema: schema({ tipo: { type: "string", enum: Object.keys(dokploy.CLEANUPS) } }),
      strict: true,
    },
    async handle(input: { tipo: dokploy.CleanupKind }) {
      if (!(input.tipo in dokploy.CLEANUPS)) return result(`Tipo inválido: ${input.tipo}`);
      return {
        kind: "action",
        action: {
          tool: "limpeza_docker",
          level: "passphrase",
          description: CLEANUP_LABELS[input.tipo],
          run: async () => {
            await dokploy.cleanup(input.tipo);
            return "Limpeza concluída.";
          },
        },
      };
    },
  },
];

const byName = new Map(TOOLS.map((t) => [t.spec.name, t]));

/** Ferramentas oferecidas ao modelo. Sem palavra de acesso válida, as de exclusão não aparecem. */
export function toolSpecs(passphraseEnabled: boolean): Anthropic.Beta.BetaTool[] {
  return TOOLS.filter((t) => t.level !== "passphrase" || passphraseEnabled).map((t) => t.spec);
}

export async function runTool(name: string, input: unknown, passphraseEnabled: boolean): Promise<ToolOutcome> {
  const tool = byName.get(name);
  if (!tool || (tool.level === "passphrase" && !passphraseEnabled)) {
    return result(`Ferramenta desconhecida: ${name}`);
  }
  return tool.handle(input ?? {});
}
