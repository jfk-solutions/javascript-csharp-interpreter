const trivia = /[\s\u001a\u0085]+|\/\/[^\r\n\u0085\u2028\u2029]*|\/\*[\s\S]*?\*\//y;
const newline = /[\r\n\u0085\u2028\u2029]/;
const horizontal = /[\p{Zs}\t\v\f\u001a\ufeff]/u;
const plainString = /"(?!"")[^"\\\r\n\u0085\u2028\u2029]*"(?:[uU]8)?/y;
const word = /@?(?:[_\p{L}\p{Nl}]|\\(?:u[\da-fA-F]{4}|U[\da-fA-F]{8}))(?:[_\p{L}\p{Nl}\p{Mn}\p{Mc}\p{Nd}\p{Pc}\p{Cf}]|\\(?:u[\da-fA-F]{4}|U[\da-fA-F]{8}))*/uy;
const number = /(?:0[xX](?:_*[\da-fA-F])+|0[bB](?:_*[01])+)(?:[uU][lL]?|[lL][uU]?)?|(?:\d(?:_*\d)*\.\d(?:_*\d)*|\.\d(?:_*\d)*)(?:[Ee][+-]?\d(?:_*\d)*)?[fFdDmM]?|\d(?:_*\d)*(?:[Ee][+-]?\d(?:_*\d)*[fFdDmM]?|[fFdDmM]|[uU][lL]?|[lL][uU]?)?/y;
// Leave right-angle brackets separate so that nested generic arguments work.
// In flag?.5:0 and flag?..end:other, the dot begins the next operand.
const operator = />>>=|>>=|<<=|\?\?=|=>|->|::|\.\.|\?\?|\?\.(?![.\d])|&&|\|\||\+\+|--|[+*/%!=<>&|^-]=|[{}()[\].;,?:+*/%!=<>&|^~-]/y;
const directive = /#[\p{Zs}\t\v\f\u001a\ufeff]*([a-z]+)([^\r\n\u0085\u2028\u2029]*)/uy;
const identifierStart = /[_\p{L}\p{Nl}]/u;
const identifierPart = /[_\p{L}\p{Nl}\p{Mn}\p{Mc}\p{Nd}\p{Pc}\p{Cf}]/u;
// In directive arguments Roslyn gives these words their own tokens. Check
// the source spelling before decoding escapes or dropping format characters.
const directiveKeywords = new Set([
  'default', 'hidden', 'checksum', 'enable', 'disable', 'restore', 'annotations', 'warnings',
]);

function match(pattern, source, index) {
  pattern.lastIndex = index;
  return pattern.exec(source)?.[0];
}

function numericLiteral(source, index) {
  const text = match(number, source, index);
  const next = source[index + text.length];
  if (text === '0' && (next === 'x' || next === 'X' || next === 'b' || next === 'B'))
    invalid('Expected digits after base prefix', index);
  // The number pattern matches complete digit groups. A trailing separator
  // or incomplete exponent belongs to that literal, not a new identifier.
  // After a suffix (or a previous exponent for E), a new token can begin.
  if (next === '_') {
    const radix = /^0[xXbB]/.test(text);
    if (radix ? !/[uUlL]$/.test(text) : /\d$/.test(text))
      invalid('Invalid digit separator', index);
  } else if ((next === 'e' || next === 'E') && /\d$/.test(text) &&
      !/^0[xXbB]|[eE]/.test(text)) {
    invalid('Expected exponent digits', index);
  }
  return text;
}

// Most source characters are ASCII. Leave non-ASCII and ambiguous tokens
// to the Unicode, literal and operator scanners below.
const SPACE = 1, LETTER = 2, DIGIT = 3, SINGLE = 4;
const ascii = new Uint8Array(128);
for (const c of ' \t\r\n\v\f\u001a') ascii[c.charCodeAt(0)] = SPACE;
for (const c of '_abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ') ascii[c.charCodeAt(0)] = LETTER;
for (const c of '0123456789') ascii[c.charCodeAt(0)] = DIGIT;
for (const c of '{}()[],;~') ascii[c.charCodeAt(0)] = SINGLE;

function invalid(reason, index) {
  throw new SyntaxError(reason + ' at offset ' + index);
}

function codePoint(code, index) {
  const point = parseInt(code.slice(2), 16);
  if (point > 0x10ffff) invalid('Invalid code point', index);
  return String.fromCodePoint(point);
}

function identifier(text, index) {
  let name = text;
  if (/[\\\ud800-\udfff]/.test(text)) {
    // Validate escapes at their original offsets, before decoding earlier
    // escapes or deleting format characters shifts the error position.
    const first = text.startsWith('@') ? 1 : 0;
    name = text.replace(/\\(?:u[\da-fA-F]{4}|U[\da-fA-F]{8})|[\ud800-\udfff]/g, (code, offset) => {
      const at = offset === first ? index : index + offset;
      const char = code[0] === '\\' ? codePoint(code, at) : code;
      // Roslyn classifies identifiers by UTF-16 code unit. Supplementary
      // characters remain valid in strings and comments, but not names.
      const allowed = offset === first ? identifierStart : identifierPart;
      if (char.length !== 1 || !allowed.test(char)) invalid('Invalid identifier', at);
      return char;
    });
  }
  return name.replace(/\p{Cf}/gu, '');
}

// U+FEFF is whitespace between tokens but a format character inside a C#
// identifier. JavaScript trimEnd() would turn e.g. "class\uFEFF" into a
// reserved keyword before the fragment reaches the identifier scanner.
function trimCodeEnd(text) {
  const trimmed = text.trimEnd();
  let end = trimmed.length;
  while (text[end] === '\ufeff') end++;
  return end === trimmed.length ? trimmed : text.slice(0, end);
}

// Roslyn validates the full directive token, but when the spelling exceeds
// 128 UTF-16 units its value is the raw prefix, even for escaped names.
// Ordinary C# identifiers and externally supplied symbols have no such cap.
function directiveIdentifier(text, index) {
  const name = identifier(text, index);
  return text.length > 128 ? text.slice(0, 128) : name;
}

function symbol(name, index, fromDirective = false) {
  const token = typeof name === 'string' && match(word, name, 0);
  if (!token || token.startsWith('@'))
    invalid('Expected preprocessor symbol', index);
  if (token !== name) invalid('Expected end of directive', index + name.length - name.slice(token.length).trimStart().length);
  if (name === 'true' || name === 'false') invalid('Invalid preprocessor symbol', index);
  return fromDirective ? directiveIdentifier(name, index) : identifier(name, index);
}

// Validate #line's two grammars. Paths are metadata, so keep slashes inside
// the quoted path intact and never resolve it against the host file system.
function lineDirective(rest, index, directiveStart, onLine) {
  let at = 0, mappedLine, mappedPath;
  function space(required = false) {
    const from = at;
    while (at < rest.length && horizontal.test(rest[at])) at++;
    // Missing arguments are diagnosed at the end of the directive, even
    // if a trailing comment occupies the rest of the line.
    if (rest.startsWith('//', at)) at = rest.length;
    if (required && at === from && at < rest.length) invalid('Expected whitespace in #line', index + at);
  }
  function expect(char) {
    space();
    if (rest[at] !== char) invalid('Expected ' + char + ' in #line span', index + at);
    at++;
  }
  function positive(max) {
    space();
    const digits = match(/\d+/y, rest, at);
    if (!digits || +digits < 1 || +digits > max) invalid('Invalid #line number', index + at);
    at += digits.length;
    return +digits;
  }
  function point() {
    expect('(');
    const start = index + at - 1;
    const line = positive(16707565);
    expect(',');
    const column = positive(65536);
    expect(')');
    return {start,line,column};
  }
  function path() {
    const end = rest[at] === '"' ? rest.indexOf('"', at + 1) : -1;
    if (end === -1) invalid('Expected quoted path in #line', index + at);
    if (onLine) mappedPath = rest.slice(at + 1, end);
    at = end + 1;
  }

  space(true);
  const isSpan = rest[at] === '(';
  if (isSpan) {
    const first = point();
    mappedLine = first.line;
    expect('-');
    const last = point();
    if (last.line < first.line || (last.line === first.line && last.column < first.column))
      invalid('Invalid #line span', last.start);
    space(true);
    if (/\d/.test(rest[at])) {
      positive(65536);
      space(true);
    }
    path();
  } else if (/\d/.test(rest[at])) {
    mappedLine = positive(2147483647);
    if (at !== rest.length) {
      space(true);
      if (at !== rest.length) path();
    }
  } else {
    const name = match(word, rest, at);
    if (name !== 'default' && name !== 'hidden') invalid('Invalid #line directive', index + at);
    mappedLine = name;
    at += name.length;
  }
  space();
  if (at < rest.length) invalid('Unexpected #line argument', index + at);
  onLine?.(directiveStart, {line:mappedLine, path:mappedPath}, isSpan);
}

// Most malformed pragmas produce only warnings. Roslyn still diagnoses
// token errors in the recognized fields, even in disabled #if branches.
function pragmaDirective(rest, index) {
  let at = 0;
  function space() {
    while (at < rest.length && horizontal.test(rest[at])) at++;
  }
  function name() {
    space();
    const text = match(word, rest, at);
    if (text) at += text.length;
    return text;
  }
  const command = name();
  if (command === 'checksum') {
    // Path, algorithm GUID and checksum use directive quotes. Backslashes
    // and // are literal within a field, and never trigger a file lookup.
    for (let field = 0; field < 3; field++) {
      space();
      if (rest[at] !== '"') return;
      if (rest.startsWith('"""', at)) invalid('Raw string in #pragma checksum', index + at);
      const end = rest.indexOf('"', at + 1);
      if (end < 0) invalid('Unterminated #pragma checksum string', index + at);
      at = end + 1;
    }
  } else if (command === 'warning' && ['disable','restore'].includes(name())) {
    // Only numeric warning IDs have an Int32 limit. Analyzer IDs such as
    // CS1234 remain identifiers. Stop at unrecognized trailing material.
    do {
      space();
      const digits = match(/\d+/y, rest, at);
      if (digits) {
        if (+digits > 2147483647) invalid('Warning number too large', index + at);
        at += digits.length;
      } else {
        const id = name();
        if (id?.startsWith('@') || id === 'true' || id === 'false' || directiveKeywords.has(id)) return;
      }
      space();
    } while (rest[at++] === ',');
  }
}

// Optional token spans are half-open UTF-16 offsets into the original input.
// Normalizing escapes and format characters can change an identifier's length.
export function tokenize(source, predefined = [], includeEnds = false, onLine, onSymbols) {
  if (typeof source !== 'string') throw new TypeError('Expected C# source');
  if (source.length > 1_000_000) throw new SyntaxError('Source length limit exceeded');
  const tokens = [];
  if (typeof predefined === 'string') throw new TypeError('Expected a collection of preprocessor symbols');
  const symbols = new Set(), branches = [], regions = [];
  for (const name of predefined) symbols.add(symbol(name, 0));
  let index = 0, sawConditional = false;
  while (index < source.length) {
    while (index < source.length && ascii[source.charCodeAt(index)] === SPACE) index++;
    if (index === source.length) break;
    const active = !branches.length || branches[branches.length - 1].active;
    const char = source[index];
    if (char === '#') {
      let before = index - 1;
      while (before >= 0 && horizontal.test(source[before])) before--;
      if (before >= 0 && !newline.test(source[before])) invalid('Directive must start a line', index);
      // File-based apps can carry a shebang and SDK directives. They are
      // build metadata and never trigger package downloads or tool execution.
      if ((index === (source[0] === '\ufeff' ? 1 : 0) && source[index+1] === '!') || source[index+1] === ':') {
        // The SDK scans build metadata before evaluating any conditionals.
        // Even a completed #if block ends the permitted preamble.
        if (active && (tokens.length || sawConditional))
          invalid('Expected #: directive before code and #if', index);
        index += match(/#[^\r\n\u0085\u2028\u2029]*/y,source,index).length;
        continue;
      }
      directive.lastIndex = index;
      const line = directive.exec(source);
      // Check one UTF-16 code unit as Roslyn does. A supplementary letter
      // after #region starts its title, whereas a BMP letter extends the name.
      if (!line || identifierPart.test(line[2].charAt(0)) || /^\\[uU]/.test(line[2])) {
        let at = index + 1;
        while (at < source.length && horizontal.test(source[at])) at++;
        const name = match(word, source, at);
        invalid('Invalid directive', name && !/^[@\ud800-\udfff]/.test(name) ? at : index);
      }
      const command = line[1], rest = line[2].replaceAll('\u001a', ' ');
      const arg = trimCodeEnd(rest.split('//', 1)[0].trimStart());
      const end = index + line[0].length;
      const commandAt = end - rest.length - command.length;
      const argAt = arg ? end - rest.trimStart().length : end;
      if (['elif', 'else', 'endif'].includes(command) && regions.at(-1) === branches.length)
        invalid('Expected #endregion', index);
      if (arg && (command === 'else' || command === 'endif')) invalid('Expected end of directive', argAt);
      switch (command) {
        case 'if': {
          sawConditional = true;
          if (branches.length >= 128) invalid('Nesting limit exceeded', index);
          const enabled = condition(arg, symbols, argAt, end) && active;
          branches.push({ parent: active, active: enabled, taken: enabled });
          break;
        }
        case 'elif':
        case 'else': {
          const branch = branches.at(-1);
          if (!branch || branch.last) invalid('Unexpected #' + command, index);
          branch.last = command === 'else';
          const enabled = branch.last || condition(arg, symbols, argAt, end);
          branch.active = branch.parent && !branch.taken && enabled;
          branch.taken ||= branch.active;
          break;
        }
        case 'endif':
          if (!branches.pop()) invalid('Unexpected #endif', index);
          break;
        case 'define':
        case 'undef': {
          if (directiveKeywords.has(arg)) invalid('Invalid preprocessor symbol', argAt);
          const name = symbol(arg, argAt, true);
          if (active) {
            if (tokens.length) invalid('Symbols must be declared before code', commandAt);
            if (command === 'define') symbols.add(name);
            else symbols.delete(name);
          }
          break;
        }
        case 'region':
          if (regions.length >= 128) invalid('Nesting limit exceeded', index);
          regions.push(branches.length);
          break;
        case 'endregion':
          if (regions.pop() !== branches.length) invalid('Unexpected #endregion', index);
          break;
        case 'load': case 'r':
          // Script references are syntax only. Never open a file or resolve a package.
          if (active && (tokens.length || !/^\s*"[^"]*"\s*(?:\/\/.*)?$/.test(rest)))
            invalid('Expected a quoted script reference before code',index);
          break;
        case 'line':
          // Use the original payload, including any U+001A inside the path.
          if (active) lineDirective(line[2], end - rest.length, index, onLine);
          break;
        case 'nullable': {
          if (!active) break;
          const valid = /^(?:enable|disable|restore)(?!\ufeff)(?=\s|$)(?:\s+(?:warnings|annotations)(?!\ufeff)(?=\s|$))?/.exec(arg);
          if (!valid) invalid('Invalid #nullable directive', argAt);
          const extra = arg.slice(valid[0].length).trimStart();
          if (extra) invalid('Unexpected #nullable argument', argAt + arg.length - extra.length);
          break;
        }
        case 'pragma': pragmaDirective(line[2], end - rest.length); break;
        case 'warning': break;
        case 'error': if (active) invalid(rest.trim() || '#error', end - rest.trimStart().length); break;
        default: {
          const keyword = directiveKeywords.has(command) || command === 'true' || command === 'false';
          invalid('Unknown directive', keyword ? index : commandAt);
        }
      }
      index += line[0].length;
      continue;
    }
    if (!active) {
      index += match(/[\s\u001a\u0085]+|[^\r\n\u0085\u2028\u2029]+/y, source, index).length;
      continue;
    }
    const code = source.charCodeAt(index);
    const kind = ascii[code];
    if (char === '/' || code >= 128) {
      const ignored = match(trivia, source, index);
      if (ignored) {
        index += ignored.length;
        continue;
      }
      if (source.startsWith('/*', index)) invalid('Invalid token', index);
    }

    const start = index;
    let text;
    if (kind === LETTER) {
      // Only commit the fast path if an escape or Unicode character
      // cannot continue this identifier. Both may change its spelling.
      let end = index + 1;
      while (end < source.length) {
        const next = ascii[source.charCodeAt(end)];
        if (next !== LETTER && next !== DIGIT) break;
        end++;
      }
      if (end === source.length || (source.charCodeAt(end) < 128 && source[end] !== '\\'))
        text = source.slice(index, end);
    } else if (kind === SINGLE || (char === '=' && source[index + 1] !== '=' && source[index + 1] !== '>')) {
      text = char;
    } else if (char === '.') {
      // Only a leading fractional digit requires the full number scanner.
      if (index + 1 < source.length && ascii[source.charCodeAt(index + 1)] === DIGIT)
        text = numericLiteral(source, index);
      else text = source[index + 1] === '.' ? '..' : '.';
    } else if (char === '"' || char === "'" || char === '$' || char === '@') {
      if (char === '"') text = match(plainString, source, index);
      if (!text) {
        const literal = scanString(source, index, 0);
        if (literal) text = source.slice(index, literal.end);
      }
    } else if (kind === DIGIT) {
      text = numericLiteral(source, index);
    }
    if (text) index += text.length;
    else if (kind === LETTER || code >= 128 || char === '\\' || char === '@') {
      const name = match(word, source, index);
      if (!name) invalid('Invalid token', index);
      // Escaped keyword spellings are identifiers, exactly like @if.
      text = identifier(name, index);
      if (!name.startsWith('@') && name !== text) text = '@' + text;
      index += name.length;
    } else {
      text = match(operator, source, index);
      if (!text) invalid('Invalid token', index);
      index += text.length;
    }
    tokens.push(includeEnds ? { text, index:start, end:index } : { text, index:start });
    if (tokens.length > 100_000) throw new SyntaxError('Token limit exceeded');
  }
  if (branches.length) invalid('Expected #endif', index);
  if (regions.length) invalid('Expected #endregion', index);
  tokens.push(includeEnds ? { text:'', index, end:index } : { text:'', index });
  // Active definitions must precede the first code token. The final set
  // therefore applies to every call in this file, including interpolations.
  onSymbols?.(symbols);
  return tokens;
}

// Directives affect the local copy of the caller's symbols, never subsequent files.
function condition(source, symbols, offset, end) {
  const tokens = [], positions = [];
  for (let at = 0; at < source.length;) {
    const name = match(word, source, at);
    const text = name ?? match(/\s+|&&|\|\||==|!=|[!()]/y, source, at);
    if (!text || text.startsWith('@') || directiveKeywords.has(text))
      invalid('Invalid preprocessor expression', offset + at);
    if (!/^\s/.test(text)) {
      tokens.push(name ? directiveIdentifier(text, offset + at) : text);
      positions.push(offset + at);
    }
    at += text.length;
  }
  positions.push(end);
  const precedence = new Map([['||', 1], ['&&', 2], ['==', 3], ['!=', 3]]);
  let i = 0;
  function read(min, depth) {
    if (depth > 128) invalid('Nesting limit exceeded', positions[i]);
    const token = tokens[i++];
    let value;
    if (token === '!') value = !read(4, depth + 1);
    else if (token === '(') {
      value = read(1, depth + 1);
      if (tokens[i++] !== ')') invalid('Expected )', positions[i - 1]);
    } else if (token && match(word, token, 0)) {
      // Roslyn evaluates boolean spellings ignoring ASCII case even when
      // the spelling is a legal #define name. Other symbols are case-sensitive.
      value = /^true$/i.test(token) || (!/^false$/i.test(token) && symbols.has(token));
    } else invalid('Invalid preprocessor expression', positions[i - 1]);
    while (precedence.get(tokens[i]) >= min) {
      const op = tokens[i++];
      const right = read(precedence.get(op) + 1, depth + 1);
      value = op === '||' ? value || right : op === '&&' ? value && right :
        op === '==' ? value === right : value !== right;
    }
    return value;
  }
  const enabled = read(1, 0);
  if (i !== tokens.length) invalid('Unexpected preprocessor token', positions[i]);
  return enabled;
}

const startString = /(?:\$+"{3,}|"{3,}|(?:\$@?|@\$?)?"|')/y;
// Scan literal text and interpolation code in runs. Each delimiter that
// can change the scanner state is handled individually in its own mode.
const literalRun = /[^"'\\{}\r\n\u0085\u2028\u2029]+/y;
const expressionRun = /[^"'@$\/#()[\]{},:]+/y;
const escapeSequence = /\\(?:[\\'"0abefnrtv]|x[\da-fA-F]{1,4}|u[\da-fA-F]{4}|U[\da-fA-F]{8})/y;
const escaped = { '0': '\0', a: '\x07', b: '\b', e: '\x1b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v' };
const openingLine = /^[\p{Zs}\t\v\f\u001a\ufeff]*(?:\r\n|[\r\n\u0085\u2028\u2029])/u;

function readEscape(source, index, interpolated) {
  const code = match(escapeSequence, source, index);
  if (!code) invalid('Invalid escape', index);
  const value = code.length === 2 ? escaped[code[1]] ?? code[1] : codePoint(code, index);
  if (interpolated && (value === '{' || value === '}'))
    invalid('Use doubled braces in interpolated strings', index);
  return { value, end: index + code.length };
}

export function stringParts(text) {
  const result = scanString(text, 0, 0, true);
  if (result?.end !== text.length) invalid('Invalid literal', 0);
  return result.parts;
}

function scanString(source, index, depth, captureSpans = false) {
  const prefix = match(startString, source, index);
  if (!prefix) return;
  if (depth > 128) invalid('Nesting limit exceeded', index);
  const verbatim = prefix.includes('@');
  const width = verbatim ? Number(prefix.includes('$')) : prefix.lastIndexOf('$') + 1;
  const close = prefix.slice(prefix.search(/["']/));
  const raw = close.length >= 3;
  const parts = [];
  let i = index + prefix.length, value = '';
  const multiline = raw && openingLine.test(source.slice(i));
  // Raw content is verbatim. Save each fragment's start before indentation
  // removal, including text that resumes after a multiline expression.
  const starts = multiline ? [] : null;
  function pushText(end) {
    if (starts) starts[parts.length] = end - value.length;
    parts.push(value);
    value = '';
  }
  while (i < source.length) {
    const char = source[i];
    if (verbatim && source.startsWith('""', i)) {
      value += '"';
      i += 2;
    } else if (char === close[0] && source.startsWith(close, i)) {
      if (close === "'" && value.length !== 1) invalid('Expected one character', index);
      if (value || !parts.length) pushText(i);
      if (raw && source[i + close.length] === '"') invalid('Too many closing quotes', i + close.length);
      if (multiline) stripIndent(parts, starts, i);
      let end = i + close.length;
      if (!width && close !== "'" && match(/[uU]8/y, source, end)) end += 2;
      return { end, parts };
    } else if (raw && char === '"') {
      const quotes = match(/"+/y, source, i);
      value += quotes;
      i += quotes.length;
    } else if (!verbatim && !raw && char === '\\') {
      const escape = readEscape(source, i, width);
      value += escape.value;
      i = escape.end;
    } else if (!multiline && !verbatim && newline.test(char)) {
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
      if (count >= 2 * width) invalid('Ambiguous interpolation', i - count);
      value += '{'.repeat(count - width);
      if (value) pushText(i - width);
      const hole = scanHole(source, i, width, depth + 1, raw, verbatim, captureSpans, i - count);
      parts.push(hole.part);
      i = hole.end;
    } else if (width && char === '}') {
      const braces = match(/\}+/y, source, i);
      if (braces.length >= width) invalid('Unmatched interpolation brace', i);
      value += braces;
      i += braces.length;
    } else {
      const run = match(literalRun, source, i) ?? char;
      value += run;
      i += run.length;
    }
  }
  invalid('Unterminated literal', raw ? i : index);
}

function stripIndent(parts, starts, closing) {
  const last = parts.length - 1;
  // Remove the opening line first. An immediate closing delimiter would
  // otherwise consume the same line break twice and accept a missing body.
  const opening = openingLine.exec(parts[0])[0].length;
  parts[0] = parts[0].slice(opening);
  starts[0] += opening;
  const indent = typeof parts[last] === 'string' &&
    /(?:\r\n|[\r\n\u0085\u2028\u2029])([\p{Zs}\t\v\f\u001a\ufeff]*)$/u.exec(parts[last]);
  if (!indent) invalid('Expected raw string closing delimiter on its own line', closing);
  parts[last] = parts[last].slice(0, -indent[0].length);
  const margin = indent[1];
  if (!margin) return;
  for (let i = 0; i <= last; i++) {
    if (typeof parts[i] !== 'string') continue;
    // Interpolation boundaries may divide a line, so the first fragment
    // after a hole has already had its leading indentation removed.
    const lines = parts[i].split(/(\r\n|[\r\n\u0085\u2028\u2029])/);
    let at = starts[i];
    for (let j = 0; j < lines.length; j += 2) {
      const line = lines[j];
      if (i === 0 || j !== 0) {
        const blank = j + 1 < lines.length || i === last;
        if (line.startsWith(margin)) lines[j] = line.slice(margin.length);
        else if (blank && margin.startsWith(line)) lines[j] = '';
        else invalid('Mismatched raw string indentation', at);
      }
      at += line.length + (lines[j + 1]?.length ?? 0);
    }
    parts[i] = lines.join('');
  }
}

// Skip quoted literals, comments and nested argument lists before looking for
// the optional alignment, format and closing brace of an interpolation.
function scanHole(source, start, width, depth, raw, verbatim, captureSpans, opening) {
  const close = '}'.repeat(width);
  const stack = [];
  let i = start, commaAt, formatAt, format = '';
  while (i < source.length) {
    if (!stack.length && source.startsWith(close, i)) {
      // Only a comma encountered outside comments and nested expressions
      // can start an alignment. Leave non-literal widths for the parser.
      const end = formatAt ?? i;
      const literalWidth = commaAt === undefined ? null : /^\s*([+-]?\d+)\s*$/.exec(source.slice(commaAt + 1, end));
      // Decimal widths that cannot be represented exactly by Number must
      // go through the ordinary integer parser, including overflow checks.
      const alignment = literalWidth ? Number(literalWidth[1]) : undefined;
      const boundary = Number.isSafeInteger(alignment) ? commaAt : end;
      const fragment = source.slice(start, boundary).trimStart();
      const part = { source: trimCodeEnd(fragment) };
      if (!part.source) invalid('Empty interpolation', boundary);
      // Keep diagnostic metadata separate from the decoded literal data.
      if (captureSpans) Object.defineProperty(part, 'span', {
        value: { start: boundary - fragment.length, end: boundary },
      });
      if (boundary === commaAt) part.alignment = alignment;
      if (formatAt !== undefined) part.format = format;
      return { end: i + width, part };
    }
    // At the outer level a shorter closing run cannot be part of the
    // expression or format. Report the brace run that opened this hole.
    if (!stack.length && source[i] === '}') invalid('Too few closing interpolation braces', opening);
    if (formatAt !== undefined) {
      if (!raw && !verbatim && source[i] === '\\') {
        const escape = readEscape(source, i, true);
        format += escape.value;
        i = escape.end;
      } else if (verbatim && source.startsWith('""', i)) {
        format += '"';
        i += 2;
      } else {
        if (raw && source[i] === '"') invalid('Unterminated interpolation', opening);
        if (source[i] === '{' || source[i] === '"') invalid('Invalid format', i);
        if (!raw && !verbatim && newline.test(source[i])) invalid('Newline in format', formatAt);
        format += source[i++];
      }
      continue;
    }
    expressionRun.lastIndex = i;
    if (expressionRun.test(source)) { i = expressionRun.lastIndex; continue; }
    const literal = scanString(source, i, depth);
    if (literal) { i = literal.end; continue; }
    if (source[i] === '$') invalid('Invalid string prefix', i);
    const ignored = match(trivia, source, i);
    if (ignored) { i += ignored.length; continue; }
    if (source.startsWith('/*', i)) invalid('Unterminated comment', i);
    if (source[i] === '#') invalid('Directive inside interpolation', i);
    if ('([{'.includes(source[i])) {
      stack.push(')]}'['([{'.indexOf(source[i])]);
      if (stack.length > 128) invalid('Nesting limit exceeded', i);
    } else if (')]}'.includes(source[i])) {
      if (stack.pop() !== source[i]) invalid('Unmatched delimiter in interpolation', i);
    } else if (!stack.length && source[i] === ',') commaAt = i;
    // At the top level even "::" starts the format; alias-qualified
    // expressions in an interpolation must be parenthesized in C#.
    else if (!stack.length && source[i] === ':') formatAt = i;
    i++;
  }
  invalid('Unterminated interpolation', start);
}
