import { Thrown } from '../runtime/errors.js';
import { withArgumentTypes } from '../runtime/host.js';
import { text, isStringBuilder } from './text.js';
import { typedComposite, registerFormatter } from './system/strings.js';

const owners = new WeakMap();
export const isStringWriter = (value,context) => owners.has(value) && owners.get(value) === context;

export function stringWriter(context) {
  const { classes, globals } = text(context);
  const defaultLine = context.environment?.newLine ?? '\n';
  return (builder = classes.StringBuilder()) => {
    if (builder == null) throw new Thrown({Name:'ArgumentNullException',Message:'Missing string builder'});
    if (!isStringBuilder(builder,context)) throw new TypeError('Expected a local StringBuilder');
    let closed = false, line = defaultLine;
    const close = () => { closed = true; };
    function output(appendLine) {
      function write(types,value,...args) {
        if (closed) throw new Thrown({Name:'ObjectDisposedException', Message:'Cannot write to a closed TextWriter.'});
        if (Array.isArray(value) && args.length === 2) builder.Append(value,...args);
        else if (args.length) builder.Append(typedComposite(types,value,...args));
        else builder.Append(value);
        if (appendLine) builder.Append(line);
      }
      return withArgumentTypes((...args) => write([], ...args),write);
    }
    const writer = Object.freeze({
      Encoding:globals.Encoding.Unicode,
      get NewLine() { return line; },
      set NewLine(value) {
        if (value != null && typeof value !== 'string') throw new TypeError('Expected a newline string');
        if (value?.length > 1048576) throw new RangeError('String limit');
        line = value ?? defaultLine;
      },
      Write:output(false), WriteLine:output(true), Flush() {},
      Dispose:close, Close:close,
      GetStringBuilder:() => builder,
      ToString:() => builder.ToString()
    });
    owners.set(writer,context);
    registerFormatter(writer,writer.ToString);
    return writer;
  };
}
