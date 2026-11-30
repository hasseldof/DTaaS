export type EnvBinding =
  string | { readonly env: string; readonly kind: 'boolean' };

export type SectionEnvMap<T extends Record<string, unknown>> = Partial<
  Record<keyof T, EnvBinding>
>;

export function readEnv(
  source: NodeJS.ProcessEnv,
  key: string,
): string | undefined {
  const value = source[key];
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function readBoolEnv(
  source: NodeJS.ProcessEnv,
  key: string,
): boolean | undefined {
  const raw = readEnv(source, key);
  if (raw === undefined) return undefined;
  const lower = raw.toLowerCase();
  if (lower === 'true' || lower === '1' || lower === 'yes') return true;
  if (lower === 'false' || lower === '0' || lower === 'no') return false;
  throw new Error(`Invalid boolean value for ${key}: "${raw}"`);
}

export function isPlainObject(
  value: unknown,
): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function applyEnvMap<T extends Record<string, unknown>>(
  target: Record<string, unknown>,
  envMap: SectionEnvMap<T>,
  source: NodeJS.ProcessEnv,
): boolean {
  let applied = false;
  for (const [field, binding] of Object.entries(envMap)) {
    if (binding === undefined) continue;
    const value =
      typeof binding === 'string'
        ? readEnv(source, binding)
        : readBoolEnv(source, binding.env);
    if (value !== undefined) {
      target[field] = value;
      applied = true;
    }
  }
  return applied;
}

export function trimSlashes(raw: string): string {
  return raw.trim().replace(/^\/+|\/+$/g, '');
}

export function deriveDbUrl(baseUrl: string, dbName: string): string {
  const parsed = new URL(baseUrl);
  parsed.pathname = `/${dbName}`;
  return parsed.toString();
}
