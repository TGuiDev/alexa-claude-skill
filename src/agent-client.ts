/**
 * Cliente do agente do host (backend "agent"): fala com ele pelo socket Unix montado no container.
 */
import http from "node:http";
import type { AskOptions, AskResult, Turn } from "./claude.js";
import { config } from "./config.js";
import type { PreparedAction } from "./tools.js";

type AgentAnswer =
  | { type: "answer"; text: string }
  | { type: "action"; id: string; level: "confirm" | "passphrase"; command: string; description: string };

function call<T>(path: string, body: object): Promise<T> {
  const data = JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        socketPath: config.agentSocket,
        path,
        method: "POST",
        headers: {
          authorization: `Bearer ${config.agentToken}`,
          "content-type": "application/json",
          "content-length": Buffer.byteLength(data),
        },
        timeout: config.cliTimeoutMs + 10_000,
      },
      (res) => {
        let raw = "";
        res.on("data", (c) => (raw += c));
        res.on("end", () => {
          let parsed: any;
          try {
            parsed = raw ? JSON.parse(raw) : {};
          } catch {
            return reject(new Error(`Resposta inválida do agente: ${raw.slice(0, 200)}`));
          }
          if ((res.statusCode ?? 500) >= 400) return reject(new Error(`Agente ${path}: ${parsed.error ?? res.statusCode}`));
          resolve(parsed as T);
        });
      },
    );
    req.on("timeout", () => req.destroy(new Error("Agente não respondeu a tempo")));
    req.on("error", reject);
    req.end(data);
  });
}

/** Comandos longos são cortados na fala. */
export function spokenCommand(command: string, max = 120): string {
  const oneLine = command.replace(/\s+/g, " ").trim();
  return oneLine.length > max ? `${oneLine.slice(0, max - 3)}...` : oneLine;
}

function toResult(sessionId: string, answer: AgentAnswer): AskResult {
  if (answer.type === "answer") return answer;
  const what = answer.description || "rodar um comando no servidor";
  const action: PreparedAction = {
    tool: "bash",
    level: answer.level,
    agentId: answer.id,
    description: `${what}. O comando é: ${spokenCommand(answer.command)}`,
    run: async () => {
      const next = toResult(sessionId, await call<AgentAnswer>("/confirm", { sessionId, id: answer.id }));
      return next.type === "answer" ? next.text : next;
    },
  };
  return { type: "action", action };
}

export async function askAgent(history: Turn[], question: string, opts: AskOptions): Promise<AskResult> {
  const sessionId = opts.sessionId ?? "sem-sessao";
  return toResult(sessionId, await call<AgentAnswer>("/ask", { sessionId, question, history }));
}

export function warmUp(sessionId: string): void {
  call("/warmup", { sessionId }).catch(() => undefined);
}

export function cancelAction(sessionId: string, action: PreparedAction): void {
  if (action.agentId) call("/cancel", { sessionId, id: action.agentId }).catch(() => undefined);
}

/** O agente já sabe o resultado dos comandos que ele mesmo rodou. */
export function noteForSession(_sessionId: string, _note: string): void {}

export function closeSession(sessionId: string): void {
  call("/close", { sessionId }).catch(() => undefined);
}

export function closeAllSessions(): void {}
