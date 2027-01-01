// Structured single-line logs. Callers pass only named fields they chose; errors are reduced to
// name + code because viem error messages embed the RPC URL, calldata and signed transactions.
export function createLogger(write = (line) => process.stderr.write(line + '\n')) {
  const emit = (level) => (event, fields = {}) => {
    const out = { t: new Date().toISOString(), level, event };
    for (const [k, v] of Object.entries(fields)) out[k] = safe(v);
    write(JSON.stringify(out));
  };
  return { info: emit('info'), warn: emit('warn'), error: emit('error') };
}

function safe(v) {
  if (v instanceof Error) return { name: v.name, code: typeof v.code === 'object' ? undefined : v.code };
  if (typeof v === 'bigint') return v.toString();
  return v;
}

export const silentLogger = { info() {}, warn() {}, error() {} };
