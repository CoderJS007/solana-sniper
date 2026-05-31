// Must be the first import in every entry point.
// Intercepts console.warn before @coral-xyz/anchor loads bigint-buffer,
// silencing the "Failed to load bindings" message when native addons aren't available.
const _warn = console.warn.bind(console);
console.warn = (...args: unknown[]) => {
  if (typeof args[0] === 'string' && args[0].startsWith('bigint:')) return;
  _warn(...args);
};
