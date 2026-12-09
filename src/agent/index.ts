/**
 * Agente do host: roda fora do container (systemd, como root) e só escuta num socket Unix
 * montado no container da skill. Exige o token compartilhado em toda chamada.
 */
import { timingSafeEqual } from "node:crypto";
import { chmodSync, chownSync, mkdirSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { dirname } from "node:path";
import { closeAll, findSession, getSession } from "./session.js";

const SOCKET = process.env.AGENT_SOCKET || "/var/lib/alexa-claude-agent/agent.sock";
const TOKEN = process.env.AGENT_TOKEN || "";
const SOCKET_UID = Number(process.env.AGENT_SOCKET_UID ?? 1000);

if (TOKEN.length < 32) {
  console.error("AGENT_TOKEN ausente ou curto demais (mínimo 32 caracteres).");
  process.exit(1);
}

function authorized(req: IncomingMessage): boolean {
  const given = Buffer.from(req.headers.authorization?.replace(/^Bearer /, "") ?? "");
  const expected = Buffer.from(TOKEN);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

async function body(req: IncomingMessage): Promise<any> {
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 1_000_000) throw new Error("corpo grande demais");
  }
  return raw ? JSON.parse(raw) : {};
}

function send(res: ServerResponse, status: number, data: unknown): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(data));
}

const server = createServer(async (req, res) => {
  if (!authorized(req)) return send(res, 401, { error: "não autorizado" });
  try {
    const b = await body(req);
    const key = String(b.sessionId ?? "");
    if (!key) return send(res, 400, { error: "sessionId obrigatório" });
    const started = Date.now();
    let out: unknown = { ok: true };
    switch (req.url) {
      case "/ask":
        out = await getSession(key).ask(String(b.question ?? ""), Array.isArray(b.history) ? b.history : []);
        break;
      case "/warmup":
        getSession(key).warmUp();
        break;
      case "/confirm": {
        const s = findSession(key);
        if (!s) return send(res, 404, { error: "sessão não encontrada" });
        out = await s.confirm(String(b.id));
        break;
      }
      case "/cancel":
        findSession(key)?.cancel(String(b.id));
        break;
      case "/close":
        findSession(key)?.close();
        break;
      default:
        return send(res, 404, { error: "rota desconhecida" });
    }
    console.log(`${req.url} ${Date.now() - started}ms`);
    send(res, 200, out);
  } catch (err) {
    console.error(`${req.url} erro:`, err);
    send(res, 500, { error: String(err instanceof Error ? err.message : err) });
  }
});

mkdirSync(dirname(SOCKET), { recursive: true, mode: 0o755 });
rmSync(SOCKET, { force: true });
server.listen(SOCKET, () => {
  // Só o usuário do container (uid 1000) e o root conseguem conectar.
  chownSync(SOCKET, SOCKET_UID, SOCKET_UID);
  chmodSync(SOCKET, 0o600);
  console.log(`Agente Alexa + Claude ouvindo em ${SOCKET}`);
});

for (const sig of ["SIGTERM", "SIGINT"] as const) {
  process.on(sig, () => {
    closeAll();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  });
}
