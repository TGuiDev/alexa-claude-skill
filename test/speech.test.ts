import { describe, expect, it } from "vitest";
import { escapeSsml, splitSpeech, toSpeech, truncateForAlexa } from "../src/speech.js";

describe("toSpeech", () => {
  it("remove markdown", () => {
    expect(toSpeech("# Título\n- **um** item\n- [link](https://x.com)")).toBe("Título um item link");
  });

  it("descarta blocos de código", () => {
    expect(toSpeech("Veja:\n```js\nconsole.log(1)\n```\nFim")).toBe("Veja: Fim");
  });

  it("escapa caracteres de SSML", () => {
    expect(escapeSsml(`a < b & "c"`)).toBe("a &lt; b &amp; &quot;c&quot;");
  });
});

describe("truncateForAlexa", () => {
  it("mantém textos curtos", () => {
    expect(truncateForAlexa("Olá.")).toBe("Olá.");
  });

  it("corta no fim de uma frase", () => {
    const text = "Frase longa. ".repeat(1000);
    const out = truncateForAlexa(text, 100);
    expect(out.length).toBeLessThanOrEqual(110);
    expect(out.endsWith(". ...")).toBe(true);
  });
});

describe("splitSpeech", () => {
  it("não divide respostas curtas", () => {
    expect(splitSpeech("Tudo certo. Os 23 apps estão no ar.", 450)).toEqual({ head: "Tudo certo. Os 23 apps estão no ar.", rest: "" });
  });

  it("divide no fim de uma frase e guarda o resto", () => {
    const text = Array.from({ length: 20 }, (_, i) => `Esta é a frase número ${i + 1}.`).join(" ");
    const { head, rest } = splitSpeech(text, 120);
    expect(head.length).toBeLessThanOrEqual(120);
    expect(head.endsWith(".")).toBe(true);
    expect(`${head} ${rest}`).toBe(text);
  });

  it("corta frase única enorme no último espaço", () => {
    const text = "palavra ".repeat(200).trim();
    const { head, rest } = splitSpeech(text, 100);
    expect(head.endsWith("...")).toBe(true);
    expect(head.length).toBeLessThanOrEqual(104);
    expect(rest.length).toBeGreaterThan(0);
  });
});
