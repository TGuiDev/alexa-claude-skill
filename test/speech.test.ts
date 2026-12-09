import { describe, expect, it } from "vitest";
import { escapeSsml, toSpeech, truncateForAlexa } from "../src/speech.js";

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
