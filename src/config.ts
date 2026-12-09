function intEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  const n = raw ? Number.parseInt(raw, 10) : NaN;
  return Number.isFinite(n) ? n : fallback;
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
  effort: effortEnv(),
  timeoutMs: intEnv("CLAUDE_TIMEOUT_MS", 6000),
  maxHistoryTurns: intEnv("MAX_HISTORY_TURNS", 6),
  verifySignature: process.env.VERIFY_SIGNATURE !== "false",
};
