import type { AskResult } from "./claude.js";

/**
 * Guarda respostas do Claude que demoraram mais do que a Alexa espera (~8s).
 * O usuário pode dizer "continuar" para ouvir a resposta quando ela ficar pronta.
 */
type Entry = {
  question: string;
  promise: Promise<AskResult>;
  result?: AskResult;
  error?: unknown;
  createdAt: number;
};

const TTL_MS = 5 * 60 * 1000;
const store = new Map<string, Entry>();

export function startPending(sessionId: string, question: string, promise: Promise<AskResult>): Entry {
  const entry: Entry = { question, promise, createdAt: Date.now() };
  promise.then(
    (r) => (entry.result = r),
    (e) => (entry.error = e),
  );
  store.set(sessionId, entry);
  return entry;
}

export function getPending(sessionId: string): Entry | undefined {
  const entry = store.get(sessionId);
  if (entry && Date.now() - entry.createdAt > TTL_MS) {
    store.delete(sessionId);
    return undefined;
  }
  return entry;
}

export function clearPending(sessionId: string): void {
  store.delete(sessionId);
}

/** Espera a resposta até `ms`; devolve `undefined` se o tempo acabar. */
export async function waitFor(entry: Entry, ms: number): Promise<AskResult | undefined> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), ms);
  });
  try {
    return await Promise.race([entry.promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

setInterval(() => {
  const now = Date.now();
  for (const [id, entry] of store) {
    if (now - entry.createdAt > TTL_MS) store.delete(id);
  }
}, 60_000).unref();
