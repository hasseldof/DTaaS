// Unparsable input returns false: URL validity is reported by the caller's own check.
export function hasUrlCredentials(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.username !== '' || parsed.password !== '';
  } catch {
    return false;
  }
}
