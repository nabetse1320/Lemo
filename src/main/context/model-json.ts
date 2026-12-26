/** El objeto JSON que se le pidió a un modelo, aunque venga con razonamiento, comillas de código o texto alrededor. */
export function modelJson(raw: string): Record<string, unknown> | undefined {
  const text = raw.replace(/<think>[\s\S]*?(?:<\/think>|$)/gi, "");
  const body = text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1);
  try {
    const value: unknown = JSON.parse(body);
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}
