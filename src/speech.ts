/**
 * Converte a resposta do modelo em texto seguro para a Alexa falar:
 * remove marcação Markdown e escapa caracteres especiais de SSML.
 */
export function toSpeech(text: string): string {
  return escapeSsml(toPlain(text));
}

/** Remove a marcação Markdown e junta espaços (texto puro, ainda sem escapar). */
export function toPlain(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, " ") // blocos de código não fazem sentido em voz
    .replace(/`([^`]*)`/g, "$1")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/(\*\*|__)(.*?)\1/g, "$2")
    .replace(/(\*|_)(.*?)\1/g, "$2")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Divide uma resposta longa: a primeira parte (até ~max caracteres, terminando numa frase)
 * é falada agora e o resto fica guardado para quando o usuário pedir para continuar.
 */
export function splitSpeech(text: string, max: number): { head: string; rest: string } {
  if (text.length <= max * 1.25) return { head: text, rest: "" };
  const sentences = text.match(/[^.!?]+(?:[.!?]+(?=\s|$)|$)/g) ?? [text];
  let head = "";
  let i = 0;
  while (i < sentences.length && (head.length === 0 || head.length + sentences[i].length <= max)) {
    head += sentences[i];
    i++;
  }
  if (head.length > max * 2) {
    // uma frase só enorme: corta no último espaço
    const cut = head.slice(0, max);
    const at = cut.lastIndexOf(" ");
    const pos = at > max * 0.5 ? at : max;
    return { head: head.slice(0, pos).trim() + "...", rest: (head.slice(pos) + sentences.slice(i).join("")).trim() };
  }
  return { head: head.trim(), rest: sentences.slice(i).join("").trim() };
}

export function escapeSsml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** A Alexa aceita no máximo 8000 caracteres de fala por resposta. */
export function truncateForAlexa(text: string, max = 7500): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const lastStop = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("! "), cut.lastIndexOf("? "));
  return (lastStop > max * 0.5 ? cut.slice(0, lastStop + 1) : cut) + " ...";
}
