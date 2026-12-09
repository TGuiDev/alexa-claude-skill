import { createHash, timingSafeEqual } from "node:crypto";
import { config } from "./config.js";
import type { PreparedAction } from "./tools.js";
import { normalize } from "./text.js";

const MIN_PHRASE_LENGTH = 8;

/** Exclusões só ficam disponíveis com uma palavra de acesso razoável configurada. */
export function passphraseEnabled(): boolean {
  return normalize(config.accessPhrase).length >= MIN_PHRASE_LENGTH;
}

/** Ações no servidor só para os usuários Alexa autorizados (se a lista estiver definida). */
export function userAllowed(userId: string | undefined): boolean {
  if (config.allowedUserIds.length === 0) return true;
  return Boolean(userId && config.allowedUserIds.includes(userId));
}

const digest = (s: string) => createHash("sha256").update(normalize(s)).digest();

/** Comparação em tempo constante, ignorando acentos, maiúsculas e pontuação. */
export function phraseMatches(spoken: string): boolean {
  if (!passphraseEnabled()) return false;
  return timingSafeEqual(digest(spoken), digest(config.accessPhrase));
}

/** Remove a palavra de acesso de qualquer texto antes de mandá-lo ao modelo. */
export function redact(text: string): string {
  if (!passphraseEnabled()) return text;
  const phrase = normalize(config.accessPhrase);
  return normalize(text).includes(phrase) ? "[conteúdo removido por conter a palavra de acesso]" : text;
}

// Bloqueio global (não por sessão: abrir uma sessão nova não zera as tentativas).
let failures = 0;
let lockedUntil = 0;

export function isLocked(now = Date.now()): boolean {
  return now < lockedUntil;
}

/** Registra uma tentativa errada; devolve true se isso ativou o bloqueio. */
export function registerFailure(now = Date.now()): boolean {
  failures += 1;
  if (failures >= config.maxPassphraseFailures) {
    failures = 0;
    lockedUntil = now + config.lockoutMs;
    return true;
  }
  return false;
}

export function registerSuccess(): void {
  failures = 0;
}

export function resetSecurityState(): void {
  failures = 0;
  lockedUntil = 0;
}

// Ações aguardando confirmação, guardadas só no servidor.
type Pending = { action: PreparedAction; question: string; expiresAt: number };
const pendingActions = new Map<string, Pending>();

export function setPendingAction(sessionId: string, action: PreparedAction, question: string): void {
  pendingActions.set(sessionId, { action, question, expiresAt: Date.now() + config.confirmTtlMs });
}

export function getPendingAction(sessionId: string): Pending | undefined {
  const p = pendingActions.get(sessionId);
  if (p && Date.now() > p.expiresAt) {
    pendingActions.delete(sessionId);
    return undefined;
  }
  return p;
}

export function clearPendingAction(sessionId: string): void {
  pendingActions.delete(sessionId);
}
