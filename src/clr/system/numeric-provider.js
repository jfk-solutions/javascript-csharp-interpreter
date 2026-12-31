// Read the immutable scalar properties shared by CultureInfo.NumberFormat
// and NumberFormatInfo. Never dispatch GetFormat or host property accessors.
function data(value,key) {
  if (value && typeof value === 'object') return Object.getOwnPropertyDescriptor(value,key)?.value;
}

function providerInfo(provider) {
  if (!provider || typeof provider !== 'object') return;
  const info = data(provider,'NumberFormat') ?? provider;
  const decimal = data(info,'NumberDecimalSeparator');
  if (typeof decimal !== 'string' || decimal.length !== 1) return;
  const symbol = (key,fallback)=>{
    const text = data(info,key);
    return typeof text === 'string' && text.length > 0 && text.length <= 64 ? text : fallback;
  };
  return {
    decimal,group:symbol('NumberGroupSeparator',','),
    negative:symbol('NegativeSign','-'),positive:symbol('PositiveSign','+'),
    nan:symbol('NaNSymbol','NaN'),infinity:symbol('PositiveInfinitySymbol','Infinity'),
    negativeInfinity:symbol('NegativeInfinitySymbol','-Infinity')
  };
}

// Normalize separators without converting through Number. The caller still
// checks placement, allowed styles, precision and the target type's range.
export function invariantNumber(text,provider) {
  if (typeof text !== 'string') return text;
  const info = providerInfo(provider);
  if (!info) return text;
  if (text.length > 1048576) throw new RangeError('Numeric input limit');
  const source = text.trim();
  if (source === info.nan) return 'NaN';
  if (source === info.infinity || source === info.positive + info.infinity) return 'Infinity';
  if (source === info.negativeInfinity) return '-Infinity';
  if (info.infinity !== 'Infinity' && /^[+-]?infinity$/i.test(source)) return '?';
  if (info.decimal === '.' && info.group === ',' && info.negative === '-' && info.positive === '+')
    return source;
  if (info.decimal === ',' && info.group === '.' && info.negative === '-' && info.positive === '+')
    return source.replace(/[.,]/g,ch=>ch === '.' ? ',' : '.');
  const spaceGroup = info.group === '\u00a0' || info.group === '\u202f';
  let result = '';
  for (let i=0;i<source.length;) {
    const ch = source[i];
    if (ch === info.decimal) { result += '.'; i++; }
    else if (spaceGroup && ch === ' ') { result += ','; i++; }
    else if (source.startsWith(info.group,i)) { result += ','; i += info.group.length; }
    else if (source.startsWith(info.negative,i)) { result += '-'; i += info.negative.length; }
    else if (source.startsWith(info.positive,i)) { result += '+'; i += info.positive.length; }
    else {
      // Do not accidentally accept an invariant separator from a different locale.
      result += ch === '.' || ch === ',' ? '?' : ch;
      i++;
    }
  }
  return result;
}

export function localNumber(text,value,provider) {
  const info = providerInfo(provider);
  if (!info) return text;
  if (value === Infinity) return info.infinity;
  if (value === -Infinity) return info.negativeInfinity;
  if (Number.isNaN(value)) return info.nan;
  return text.replace(/[.+-]/g,ch=>ch === '.' ? info.decimal : ch === '-' ? info.negative : info.positive);
}
