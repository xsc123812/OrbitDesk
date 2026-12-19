// Only the caller decides which ACP event types may produce assistant text.
const fields = ["text","textDelta","delta","content","message","assistantMessage",
  "answer","response","output","result","body","value","data"] as const;

export function extractText(value: unknown, depth = 0): string {
  if (depth > 16 || !value) return "";
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(part => extractText(part,depth+1)).join("");
  if (typeof value !== "object") return "";
  const record = value as Record<string,unknown>;
  if (["image","audio","resource","resource_link","thinking","reasoning","tool_call"].includes(String(record.type))) return "";
  for (const field of fields) {
    const text = extractText(record[field],depth+1);
    if (text) return text;
  }
  return "";
}
