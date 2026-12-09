export function intentRequest(
  name: string,
  slots: Record<string, string> = {},
  attributes: object = {},
  userId = "user-ok",
) {
  return {
    version: "1.0",
    session: {
      new: false,
      sessionId: "sessao-teste",
      application: { applicationId: "amzn1.ask.skill.teste" },
      attributes,
      user: { userId },
    },
    context: {
      System: {
        application: { applicationId: "amzn1.ask.skill.teste" },
        user: { userId },
        apiEndpoint: "https://api.amazonalexa.com",
      },
    },
    request: {
      type: "IntentRequest",
      requestId: "req-1",
      timestamp: new Date().toISOString(),
      locale: "pt-BR",
      intent: {
        name,
        confirmationStatus: "NONE",
        slots: Object.fromEntries(
          Object.entries(slots).map(([k, v]) => [k, { name: k, value: v, confirmationStatus: "NONE" }]),
        ),
      },
    },
  } as any;
}

export const ssml = (res: any) => res.response.outputSpeech?.ssml as string;
