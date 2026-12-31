import { Thrown } from '../runtime/errors.js';

function checkRange(value, min, max, parameter) {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Thrown({
      Name: 'ArgumentOutOfRangeException',
      ParamName: parameter,
      Message: parameter + ' must be between ' + min + ' and ' + max + '.',
    });
  }
}

function dateTimeFormat(name, locale) {
  // 2023-01-01 was a Sunday, the first value of System.DayOfWeek.
  // UTC prevents the machine's time zone from shifting the reference dates.
  const options = { calendar: 'gregory', timeZone: 'UTC' };
  function names(width) {
    const weekday = new Intl.DateTimeFormat(locale, {...options, weekday:width});
    const month = new Intl.DateTimeFormat(locale, {...options, month:width});
    const days = Array.from({length:7}, (_,i) => weekday.format(Date.UTC(2023, 0, i + 1)));
    const months = Array.from({length:12}, (_,i) => month.format(Date.UTC(2023, i, 1)));
    months.push(''); // Reserved for calendars with a leap month.
    return {days,months};
  }
  const full = names('long'), short = names('short');
  const day = (set,index) => {
    checkRange(index,0,6,'dayofweek');
    return set.days[index];
  };
  const month = (set,index) => {
    checkRange(index,1,13,'month');
    return set.months[index-1];
  };
  const result = {
    get DayNames() { return full.days.slice(); },
    get MonthNames() { return full.months.slice(); },
    get AbbreviatedDayNames() { return short.days.slice(); },
    get AbbreviatedMonthNames() { return short.months.slice(); },
    GetDayName:index=>day(full,index),
    GetMonthName:index=>month(full,index),
    GetAbbreviatedDayName:index=>day(short,index),
    GetAbbreviatedMonthName:index=>month(short,index),
  };
  // The date formatter recognizes providers by their locale name.
  Object.defineProperty(result,'Name',{value:name});
  return result;
}

function numberFormat(name,locale) {
  const formatter = new Intl.NumberFormat(locale,{useGrouping:true});
  const parts = formatter.formatToParts(-123456789.5);
  const part = type=>parts.find(p=>p.type===type)?.value;
  const groups = parts.filter(p=>p.type==='integer').slice(1).reverse().map(p=>p.value.length);
  const sizes = groups.filter((size,index)=>size!==groups[index-1]);
  return {
    NumberDecimalSeparator:part('decimal'),
    NumberGroupSeparator:part('group') ?? '',
    get NumberGroupSizes() { return sizes.slice(); },
    NegativeSign:part('minusSign'),
    PositiveSign:'+',
    NaNSymbol:name ? formatter.format(NaN) : 'NaN',
    PositiveInfinitySymbol:name ? formatter.format(Infinity) : 'Infinity',
    NegativeInfinitySymbol:name ? formatter.format(-Infinity) : '-Infinity',
  };
}

const locale = new Intl.DateTimeFormat().resolvedOptions().locale;
const DateTimeStyles = Object.freeze({None: 0, RoundtripKind: 128});
const TimeSpanStyles = Object.freeze({None:0,AssumeNegative:1});

export function globalization({tag,descriptorType} = {}) {
  const cache = new Map(), cultures = new WeakSet();
  function mark(value,type) {
    tag?.(value,type,'System.Globalization.' + type,'IFormatProvider','System.IFormatProvider');
  }
  function formatType(descriptor) {
    const type = descriptorType?.(descriptor);
    return typeof type === 'string' ? type.replace(/^System\.Globalization\./,'') : undefined;
  }
  function provider(value,type) {
    value.GetFormat = descriptor=>formatType(descriptor) === type ? value : null;
    mark(value,type);
    return Object.freeze(value);
  }
  function culture(input) {
    if (input == null) throw new Thrown({Name:'ArgumentNullException',Message:'Missing culture name'});
    if (typeof input !== 'string') throw new TypeError('Expected a culture name');
    if (cache.has(input)) return cache.get(input);
    let name = '';
    if (input !== '') {
      try {
        if (input.length <= 64) name = Intl.DateTimeFormat.supportedLocalesOf([input])[0];
      } catch (error) {
        if (!(error instanceof RangeError)) throw error;
      }
      if (!name) throw new Thrown({Name:'CultureNotFoundException',Message:'Unsupported culture name'});
    }
    if (cache.has(name)) return cache.get(name);
    // Bound the number of locale snapshots an individual script can retain.
    if (cache.size >= 64) throw new RangeError('Culture limit exceeded');
    const selected = name || 'en-US';
    const DateTimeFormat = provider(dateTimeFormat(name,selected),'DateTimeFormatInfo');
    const NumberFormat = provider(numberFormat(name,selected),'NumberFormatInfo');
    const result = Object.freeze({
      Name:name, DateTimeFormat, NumberFormat,
      DisplayName:name ? new Intl.DisplayNames([locale],{type:'language'}).of(new Intl.Locale(name).baseName) :
        'Invariant Language (Invariant Country)',
      Equals:other=>cultures.has(other) && other.Name === name,
      ToString:()=>name,
      GetFormat:descriptor=>DateTimeFormat.GetFormat(descriptor) ?? NumberFormat.GetFormat(descriptor),
    });
    mark(result,'CultureInfo');
    cultures.add(result);
    cache.set(name,result);
    return result;
  }
  function createCulture(input) {
    // New instances have separate identities but share immutable locale data.
    const result = Object.freeze({...culture(input)});
    mark(result,'CultureInfo');
    cultures.add(result);
    return result;
  }
  const InvariantCulture = culture(''), CurrentCulture = culture(locale);
  const CultureInfo = Object.freeze({InvariantCulture,CurrentCulture,GetCultureInfo:culture});
  const DateTimeFormatInfo = Object.freeze({
    CurrentInfo:CurrentCulture.DateTimeFormat,InvariantInfo:InvariantCulture.DateTimeFormat,
  });
  const NumberFormatInfo = Object.freeze({
    CurrentInfo:CurrentCulture.NumberFormat,InvariantInfo:InvariantCulture.NumberFormat,
  });
  return {globals:{CultureInfo,DateTimeFormatInfo,NumberFormatInfo,DateTimeStyles,TimeSpanStyles},classes:{CultureInfo:createCulture}};
}
