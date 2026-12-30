const trivia = /\s+|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//y;
const word = /@?(?:[_\p{L}\p{Nl}]|\\(?:u[\da-fA-F]{4}|U[\da-fA-F]{8}))(?:[_\p{L}\p{Nl}\p{Mn}\p{Mc}\p{Nd}\p{Pc}\p{Cf}]|\\(?:u[\da-fA-F]{4}|U[\da-fA-F]{8}))*/uy;
const number = /(?:0[xX](?:_*[\da-fA-F])+|0[bB](?:_*[01])+)(?:[uU][lL]?|[lL][uU]?)?|(?:\d(?:_*\d)*(?:\.\d(?:_*\d)*)?|\.\d(?:_*\d)*)(?:[Ee][+-]?\d(?:_*\d)*)?(?:[fFdDmM]|[uU][lL]?|[lL][uU]?)?/y;
// Leave right-angle brackets separate so that nested generic arguments work.
const operator = />>>=|>>=|<<=|\?\?=|=>|->|::|\.\.|\?\?|\?\.|&&|\|\||\+\+|--|[+*/%!=<>&|^-]=|[{}()[\].;,?:+*/%!=<>&|^~-]/y;
const directive = /#[ \t]*(\w+)([^\r\n]*)/y;

function match(pattern, source, index) {
  pattern.lastIndex = index;
  return pattern.exec(source)?.[0];
}

function invalid(reason, index) {
  throw new SyntaxError(reason + ' at offset ' + index);
}

function codePoint(code, index) {
  const point = parseInt(code.slice(2), 16);
  if (point > 0x10ffff) invalid('Invalid code point', index);
  return String.fromCodePoint(point);
}

function identifier(text, index) {
  if (!text.includes('\\')) return text;
  const name = text.replace(/\\(?:u[\da-fA-F]{4}|U[\da-fA-F]{8})/g, (code, offset) =>
    codePoint(code, index + offset));
  if (name.includes('\\') || match(word, name, 0) !== name) invalid('Invalid identifier', index);
  return name;
}

export function tokenize(source) {
  if (typeof source !== 'string') throw new TypeError('Expected C# source');
  if (source.length > 1_000_000) throw new SyntaxError('Source length limit exceeded');
  const tokens = [];
  const symbols = new Set(), branches = [];
  let index = 0;
  while (index < source.length) {
    const active = branches.at(-1)?.active ?? true;
    if (source[index] === '#') {
      // File-based apps can carry a shebang and SDK directives. They are
      // build metadata and never trigger package downloads or tool execution.
      if ((index === 0 && source[1] === '!') || source[index+1] === ':') {
        index += match(/#[^\r\n]*/y,source,index).length;
        continue;
      }
      directive.lastIndex = index;
      const line = directive.exec(source);
      if (!line) invalid('Invalid directive', index);
      const [, command, rest] = line;
      const arg = rest.split('//', 1)[0].trim();
      switch (command) {
        case 'if': {
          if (branches.length >= 128) invalid('Nesting limit exceeded', index);
          const enabled = active && condition(arg, symbols, index);
          branches.push({ parent: active, active: enabled, taken: enabled });
          break;
        }
        case 'elif':
        case 'else': {
          const branch = branches.at(-1);
          if (!branch || branch.last) invalid('Unexpected #' + command, index);
          branch.last = command === 'else';
          branch.active = branch.parent && !branch.taken && (branch.last || condition(arg, symbols, index));
          branch.taken ||= branch.active;
          break;
        }
        case 'endif':
          if (!branches.pop()) invalid('Unexpected #endif', index);
          break;
        case 'define': if (active) symbols.add(arg); break;
        case 'undef': if (active) symbols.delete(arg); break;
        case 'region': case 'endregion': case 'line': case 'nullable':
        case 'warning': case 'pragma': break;
        default: if (active) invalid(command === 'error' ? arg : 'Unknown directive', index);
      }
      index += line[0].length;
      continue;
    }
    if (!active) {
      index += match(/[^\S\r\n]+|\r\n?|\n|[^\r\n]+/y, source, index).length;
      continue;
    }
    const ignored = match(trivia, source, index);
    if (ignored) {
      index += ignored.length;
      continue;
    }
    const literal = scanString(source, index, 0);
    const name = !literal && match(word, source, index);
    const text = literal ? source.slice(index, literal.end)
      : name ?? match(number, source, index) ?? match(operator, source, index);
    if (!text || source.startsWith('/*', index)) invalid('Invalid token', index);
    tokens.push({ text: name ? identifier(text, index) : text, index });
    if (tokens.length > 100_000) throw new SyntaxError('Token limit exceeded');
    index += text.length;
  }
  if (branches.length) invalid('Expected #endif', index);
  tokens.push({ text: '', index });
  return tokens;
}

// Conditional compilation uses only symbols defined in this source.
function condition(source, symbols, offset) {
  const tokens = source.match(/\w+|&&|\|\||==|!=|\S/g) ?? [];
  const precedence = new Map([['||', 1], ['&&', 2], ['==', 3], ['!=', 3]]);
  let i = 0;
  function read(min, depth) {
    if (depth > 128) invalid('Nesting limit exceeded', offset);
    const token = tokens[i++];
    let value;
    if (token === '!') value = !read(4, depth + 1);
    else if (token === '(') {
      value = read(1, depth + 1);
      if (tokens[i++] !== ')') invalid('Expected )', offset);
    } else if (token && /^[a-z_]\w*$/i.test(token)) {
      value = token === 'true' || (token !== 'false' && symbols.has(token));
    } else invalid('Invalid preprocessor expression', offset);
    while (precedence.get(tokens[i]) >= min) {
      const op = tokens[i++];
      const right = read(precedence.get(op) + 1, depth + 1);
      value = op === '||' ? value || right : op === '&&' ? value && right :
        op === '==' ? value === right : value !== right;
    }
    return value;
  }
  const enabled = read(1, 0);
  if (i !== tokens.length) invalid('Unexpected preprocessor token', offset);
  return enabled;
}

const startString = /(?:\$+"{3,}|"{3,}|(?:\$@?|@\$?)?"|')/y;
const escapeSequence = /\\(?:[\\'"0abefnrtv]|x[\da-fA-F]{1,4}|u[\da-fA-F]{4}|U[\da-fA-F]{8})/y;
const escaped = { '0': '\0', a: '\x07', b: '\b', e: '\x1b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v' };

export function stringParts(text) {
  const result = scanString(text, 0, 0);
  if (result?.end !== text.length) invalid('Invalid literal', 0);
  return result.parts;
}

function scanString(source, index, depth) {
  const prefix = match(startString, source, index);
  if (!prefix) return;
  if (depth > 128) invalid('Nesting limit exceeded', index);
  const verbatim = prefix.includes('@');
  const width = verbatim ? Number(prefix.includes('$')) : prefix.lastIndexOf('$') + 1;
  const close = prefix.slice(prefix.search(/["']/));
  const raw = close.length >= 3;
  const parts = [];
  let i = index + prefix.length, value = '';
  while (i < source.length) {
    const char = source[i];
    if (verbatim && source.startsWith('""', i)) {
      value += '"';
      i += 2;
    } else if (source.startsWith(close, i)) {
      if (value || !parts.length) parts.push(value);
      if (close === "'" && value.length !== 1) invalid('Expected one character', index);
      if (raw && /^[ \t]*[\r\n]/.test(parts[0])) stripIndent(parts, index);
      return { end: i + close.length, parts };
    } else if (raw && char === '"') {
      const quotes = match(/"+/y, source, i);
      value += quotes;
      i += quotes.length;
    } else if (!verbatim && !raw && char === '\\') {
      const code = match(escapeSequence, source, i);
      if (!code) invalid('Invalid escape', i);
      if (code.length === 2) value += escaped[code[1]] ?? code[1];
      else value += codePoint(code, i);
      i += code.length;
    } else if (!raw && !verbatim && /[\r\n]/.test(char)) {
      invalid('Newline in string', i);
    } else if (width && !raw && (char === '{' || char === '}') && source[i + 1] === char) {
      value += char;
      i += 2;
    } else if (width && char === '{') {
      const count = match(/\{+/y, source, i).length;
      i += count;
      if (count < width) {
        value += '{'.repeat(count);
        continue;
      }
      if (count >= 2 * width) invalid('Ambiguous interpolation', i);
      value += '{'.repeat(count - width);
      if (value) parts.push(value);
      value = '';
      const hole = scanHole(source, i, width, depth + 1);
      parts.push(hole.part);
      i = hole.end;
    } else if (width && char === '}') {
      const braces = match(/\}+/y, source, i);
      if (braces.length >= width) invalid('Unmatched interpolation brace', i);
      value += braces;
      i += braces.length;
    } else {
      value += char;
      i++;
    }
  }
  invalid('Unterminated literal', index);
}

function stripIndent(parts, index) {
  const last = parts.length - 1;
  const indent = typeof parts[last] === 'string' && /(?:\r\n?|\n)([ \t]*)$/.exec(parts[last]);
  if (!indent) invalid('Expected raw string closing delimiter on its own line', index);
  parts[last] = parts[last].slice(0, -indent[0].length);
  parts[0] = parts[0].replace(/^[ \t]*(?:\r\n?|\n)/, '');
  for (let i = 0; i <= last; i++) {
    if (typeof parts[i] !== 'string') continue;
    parts[i] = parts[i].replace(/^[ \t]*/gm, (spaces, at) => {
      if (i && at === 0) return spaces;
      if (spaces.startsWith(indent[1])) return spaces.slice(indent[1].length);
      if (/[\r\n]/.test(parts[i][at + spaces.length])) return '';
      invalid('Mismatched raw string indentation', index);
    });
  }
}

// Skip quoted literals, comments and nested argument lists before looking for
// the optional alignment, format and closing brace of an interpolation.
function scanHole(source, start, width, depth) {
  const close = '}'.repeat(width);
  let i = start, level = 0, formatAt;
  while (i < source.length) {
    if (!level && source.startsWith(close, i)) {
      const content = source.slice(start, formatAt ?? i);
      const alignment = /,\s*([+-]?\d+)\s*$/.exec(content);
      const part = { source: content.slice(0, alignment?.index).trim() };
      if (!part.source) invalid('Empty interpolation', start);
      if (alignment) part.alignment = Number(alignment[1]);
      if (formatAt !== undefined) part.format = source.slice(formatAt + 1, i);
      return { end: i + width, part };
    }
    if (formatAt !== undefined) { i++; continue; }
    const literal = scanString(source, i, depth);
    if (literal) { i = literal.end; continue; }
    if (source[i] === '$') invalid('Invalid string prefix', i);
    const ignored = match(trivia, source, i);
    if (ignored) { i += ignored.length; continue; }
    if (source.startsWith('/*', i)) invalid('Unterminated comment', i);
    if ('([{'.includes(source[i])) {
      if (++level > 128) invalid('Nesting limit exceeded', i);
    } else if (')]}'.includes(source[i])) {
      if (--level < 0) invalid('Unmatched delimiter in interpolation', i);
    } else if (source.startsWith('::', i)) i++;
    else if (!level && source[i] === ':') formatAt = i;
    i++;
  }
  invalid('Unterminated interpolation', start);
}
