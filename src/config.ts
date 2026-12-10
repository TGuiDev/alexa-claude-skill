function intEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  const n = raw ? Number.parseInt(raw, 10) : NaN;
  return Number.isFinite(n) ? n : fallback;
}

function listEnv(name: string): string[] {
  return (process.env[name] ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

/** "nome=valor,nome2=valor2" → Map */
function mapEnv(name: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const pair of listEnv(name)) {
    const i = pair.indexOf("=");
    if (i > 0) map.set(pair.slice(0, i).trim(), pair.slice(i + 1).trim());
  }
  return map;
}

const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export type Effort = (typeof EFFORTS)[number];

function effortEnv(): Effort {
  const raw = process.env.CLAUDE_EFFORT as Effort | undefined;
  return raw && EFFORTS.includes(raw) ? raw : "low";
}

export const config = {
  port: intEnv("PORT", 3000),
  skillId: process.env.ALEXA_SKILL_ID || undefined,
  model: process.env.CLAUDE_MODEL || "claude-opus-5-5",
  // "api": API da Anthropic (ANTHROPIC_API_KEY) · "cli": Claude Code com a assinatura (CLAUDE_CODE_OAUTH_TOKEN)
  // "agent": Claude Code no host, com terminal, via socket (AGENT_SOCKET + AGENT_TOKEN)
  backend: (["cli", "agent"].includes(process.env.CLAUDE_BACKEND ?? "") ? process.env.CLAUDE_BACKEND : "api") as
    | "api"
    | "cli"
    | "agent",
  agentSocket: process.env.AGENT_SOCKET || "/var/lib/alexa-claude-agent/agent.sock",
  agentToken: process.env.AGENT_TOKEN ?? "",
  cliPath: process.env.CLAUDE_CLI_PATH || "claude",
  cliModel: process.env.CLAUDE_CLI_MODEL || "haiku",
  cliTimeoutMs: intEnv("CLAUDE_CLI_TIMEOUT_MS", 60000),
  effort: effortEnv(),
  timeoutMs: intEnv("CLAUDE_TIMEOUT_MS", 7000),
  maxHistoryTurns: intEnv("MAX_HISTORY_TURNS", 6),
  /** Respostas maiores que isso são faladas em partes ("Quer que eu continue?"). ~30 s de fala. */
  speechMaxChars: intEnv("SPEECH_MAX_CHARS", 450),
  verifySignature: process.env.VERIFY_SIGNATURE !== "false",

  // Ações no servidor
  dokployUrl: (process.env.DOKPLOY_URL ?? "").replace(/\/+$/, ""),
  dokployApiKey: process.env.DOKPLOY_API_KEY ?? "",
  allowedUserIds: listEnv("ALLOWED_USER_IDS"),
  accessPhrase: process.env.ACCESS_PHRASE ?? "",
  sites: mapEnv("SITES"),
  diskPaths: mapEnv("DISK_PATHS"),
  auditLog: process.env.AUDIT_LOG || "/data/audit.log",
  confirmTtlMs: intEnv("CONFIRM_TTL_SECONDS", 120) * 1000,
  maxPassphraseFailures: intEnv("MAX_PASSPHRASE_FAILURES", 3),
  lockoutMs: intEnv("LOCKOUT_MINUTES", 15) * 60 * 1000,
};

// Exige o ID da skill: sem ele, qualquer skill da Amazon apontada para este endpoint poderia pedir ações.
/** No modo agent o Claude tem terminal de root: só contas da lista, e a lista não pode estar vazia. */
export const isPrivateSkill = () => config.backend === "agent";

export const serverToolsEnabled = () => Boolean(config.dokployUrl && config.dokployApiKey && config.skillId);
