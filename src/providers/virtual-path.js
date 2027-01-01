// Provider keys use one unambiguous virtual spelling. Only directory
// entries (including the root) may end in a slash, never change paths.
export function virtualPath(raw,allowDirectory = false) {
  if (typeof raw !== 'string' || !raw.startsWith('/') || /[\\\0]/.test(raw) ||
      raw.includes('//') || !allowDirectory && raw.endsWith('/'))
    throw new TypeError('Expected an absolute canonical virtual path');
  if (raw === '/') return raw;
  const path = raw.endsWith('/') ? raw.slice(0,-1) : raw;
  if (path.length > 1048576) throw new RangeError('Virtual path too long');
  if (/\/(?:\.|\.\.)(?:\/|$)/.test(path)) throw new TypeError('Invalid virtual path segment');
  let depth = 0;
  for (let i=0;i<path.length;i++)
    if (path[i]==='/' && ++depth>256) throw new RangeError('Virtual directory depth limit');
  return raw;
}
