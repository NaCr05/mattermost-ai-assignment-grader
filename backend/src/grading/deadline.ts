// Check the written calendar date before applying any time-zone offset.
// The built-in parser accepts February 30 and silently rolls it into March.
export function parseAssignmentDeadline(input: string): Date {
  const value = input.trim();
  const fields = /^(\d{4}-\d{2}-\d{2})(?:[T ]([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d)(\.\d{1,9})?)?(Z|[+-](?:[01]\d|2[0-3]):?[0-5]\d)?)?$/i.exec(value);
  if (!fields) return new Date(NaN);
  const [, day, hour, minute, second, fraction, zone] = fields;
  const midnight = new Date(`${day}T00:00:00Z`);
  if (!Number.isFinite(midnight.getTime()) || !midnight.toISOString().startsWith(day)) return new Date(NaN);
  if (!hour) return midnight;
  // Unzoned classroom times follow the timezone used in the teacher command.
  return new Date(`${day}T${hour}:${minute}:${second ?? "00"}${fraction ?? ""}${zone ?? "+08:00"}`);
}
