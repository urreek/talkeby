export function parseAntigravityModels(output) {
  let payload;
  try { payload = JSON.parse(String(output || "")); } catch { payload = null; }
  const rows = payload?.command?.data?.models || payload?.models || (Array.isArray(payload) ? payload : null);
  const candidates = Array.isArray(rows) ? rows : String(payload?.response || output || "").split(/\r?\n/).map((line) => {
    const match = /^\s*([a-z0-9][a-z0-9._:/-]+)\s+(.+?)\s*$/i.exec(line);
    return match ? { id: match[1], label: match[2] } : null;
  });
  const models = new Map();
  for (const row of candidates) {
    const value = row?.id || row?.slug || row?.value;
    if (typeof value !== "string" || !/^[a-z0-9][a-z0-9._:/-]{0,199}$/i.test(value)) continue;
    models.set(value, { value, label: typeof row.label === "string" ? row.label : value });
  }
  return [...models.values()];
}

export async function discoverAntigravityModels(config, capture) {
  const binary = config.runner?.binaries?.antigravity || "agy";
  // Global flags must precede the subcommand on older Antigravity releases.
  const output = await capture(binary, ["--output-format", "json", "models"]);
  const models = parseAntigravityModels(output);
  return models.length ? models : parseAntigravityModels(await capture(binary, ["models"]));
}
