export const DEFAULT_CONVERSION_TIMEOUT_SECONDS = 30;

export function conversionTimeoutSeconds(value, warn = console.warn) {
  if (!value) return String(DEFAULT_CONVERSION_TIMEOUT_SECONDS);
  if (/^[1-9]\d*$/.test(value)) return value;
  warn(
    `BBB_SHARED_NOTES_CONVERSION_TIMEOUT=${value} is not a positive integer; using ${DEFAULT_CONVERSION_TIMEOUT_SECONDS}`,
  );
  return String(DEFAULT_CONVERSION_TIMEOUT_SECONDS);
}
