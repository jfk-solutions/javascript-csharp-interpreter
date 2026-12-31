// One map per source file. The lexer reports only active directives, so text
// inside strings, comments and inactive preprocessor branches stays inert.
// Diagnostics keep physical positions. Only caller attributes consult this map.
export function lineMap(position) {
  const entries = [];
  function directive(offset,{line,path},span = false) {
    const previous = entries.at(-1);
    // An enhanced span expires at the next directive. An ordinary numeric
    // mapping instead keeps its file until a new path or default appears.
    const inherited = previous?.span ? undefined : previous?.sourcePath;
    // Hidden suppresses debugger sequence points, not caller information.
    // Numeric directives beyond Roslyn's mapping range have no effect.
    if (line === 'hidden' || line > 16707565) {
      if (!previous?.span) return;
      line = 'default';
    }
    const first = position(offset).line + 1;
    if (line === 'default') entries.push({first,delta:0,sourcePath:undefined});
    else entries.push({first,delta:line-first,sourcePath:path ?? inherited,span});
  }
  function caller(offset) {
    const {line} = position(offset);
    // Speculative parsing and interpolation can revisit earlier positions.
    let lo = 0, hi = entries.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (entries[mid].first <= line) lo = mid + 1;
      else hi = mid;
    }
    const entry = entries[lo-1];
    // A mapped path is opaque script data. Leave it untouched, and let the
    // caller supply its input path when no directive specified one.
    return {line:line+(entry?.delta ?? 0),sourcePath:entry?.sourcePath};
  }
  return {directive,caller};
}
