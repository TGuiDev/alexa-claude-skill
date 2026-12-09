import { config } from "./config.js";

export type AppKind = "application" | "compose";
export type App = { id: string; name: string; kind: AppKind; status: string; project: string };
export type Container = { containerId: string; name: string; image: string; state: string; status: string };

export class DokployError extends Error {}

async function call<T>(method: "GET" | "POST", path: string, body?: object): Promise<T> {
  const res = await fetch(`${config.dokployUrl}/api/${path}`, {
    method,
    headers: { "x-api-key": config.dokployApiKey, "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new DokployError(`Dokploy ${path} respondeu ${res.status}: ${text.slice(0, 200)}`);
  }
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

type RawProject = {
  name: string;
  environments?: Array<{
    applications?: Array<{ applicationId: string; name: string; applicationStatus: string }>;
    compose?: Array<{ composeId: string; name: string; composeStatus: string }>;
  }>;
};

export async function listApps(): Promise<App[]> {
  const projects = await call<RawProject[]>("GET", "project.all");
  const apps: App[] = [];
  for (const p of projects) {
    for (const env of p.environments ?? []) {
      for (const a of env.applications ?? []) {
        apps.push({ id: a.applicationId, name: a.name, kind: "application", status: a.applicationStatus, project: p.name });
      }
      for (const c of env.compose ?? []) {
        apps.push({ id: c.composeId, name: c.name, kind: "compose", status: c.composeStatus, project: p.name });
      }
    }
  }
  return apps;
}

export const listContainers = () => call<Container[]>("GET", "docker.getContainers");

export type ServerHealth = {
  containers?: { containerCount: number; serviceCount: number };
  resources?: { memTotalBytes: number; memUsedBytes: number; cpuCount: number };
  disk?: { totalBytes: number; usedBytes: number };
};
export const serverHealth = () => call<ServerHealth>("GET", "docker.getServerHealth");

export type AppAction = "redeploy" | "start" | "stop" | "delete";

export function appAction(app: Pick<App, "id" | "kind">, action: AppAction, deleteVolumes = false) {
  if (app.kind === "application") {
    return call("POST", `application.${action}`, { applicationId: app.id });
  }
  const body: Record<string, unknown> = { composeId: app.id };
  if (action === "delete") body.deleteVolumes = deleteVolumes;
  return call("POST", `compose.${action}`, body);
}

export type ContainerAction = "restartContainer" | "removeContainer";
export const containerAction = (containerId: string, action: ContainerAction) =>
  call("POST", `docker.${action}`, { containerId });

export const CLEANUPS = {
  imagens: "cleanUnusedImages",
  containers_parados: "cleanStoppedContainers",
  volumes: "cleanUnusedVolumes",
  cache_build: "cleanDockerBuilder",
  tudo: "cleanAll",
} as const;
export type CleanupKind = keyof typeof CLEANUPS;
export const cleanup = (kind: CleanupKind) => call("POST", `settings.${CLEANUPS[kind]}`, {});
