export { parseAssignmentDeadline as parseMattermostDeadline } from "../grading/deadline";

export function parseMattermostCommand(value: unknown) {
  const text = String(value ?? "");
  const command = text.split("|", 1)[0].trim().toLowerCase();
  // Split only the command headers. A submitted program can contain ||, |= or literal bars.
  const limit = command === "submit" ? 2 : command === "publish" ? 4 : 1;
  const parts: string[] = [];
  let offset = 0;
  while (parts.length < limit) {
    const separator = text.indexOf("|", offset);
    if (separator < 0) break;
    parts.push(text.slice(offset, separator).trim());
    offset = separator + 1;
  }
  parts.push(text.slice(offset).trim());
  return { parts, command };
}
