export function getLogger() {
  return {
    error: (msg: string, meta?: unknown) => console.error(msg, meta ?? ''),
    warn: (msg: string, meta?: unknown) => console.warn(msg, meta ?? ''),
    info: (msg: string, meta?: unknown) => console.info(msg, meta ?? ''),
    debug: (msg: string, meta?: unknown) => console.debug(msg, meta ?? ''),
  };
}
