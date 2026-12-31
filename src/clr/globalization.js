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
  const percent = new Intl.NumberFormat(locale,{style:'percent'});
  const percentParts = percent.formatToParts(-1);
  const digits = name ? formatter.resolvedOptions().maximumFractionDigits : 2;
  const nonNumeric = parts=>parts.filter(p=>p.type==='literal' || p.type.endsWith('Sign'))
    .map(p=>p.value).join('').replace(/\s/g,'');
  const negative = nonNumeric(parts);
  const symbol = nonNumeric(percent.formatToParts(1));
  const prefix = percentParts.findIndex(p=>p.type==='percentSign') < percentParts.findIndex(p=>p.type==='integer');
  const space = percentParts.some(p=>p.type==='literal' && /\s/.test(p.value));
  // NumberFormatInfo indexes: n %, n%, %n, % n. The invariant culture
  // includes a space even though its Gregorian labels use en-US.
  const pattern = !name ? 0 : prefix ? (space ? 3 : 2) : (space ? 0 : 1);
  const nativeDigits = Array.from({length:10},(_,i)=>formatter.format(i));
  return {
    NumberDecimalDigits:digits,
    NumberNegativePattern:1,
    NumberDecimalSeparator:part('decimal'),
    NumberGroupSeparator:part('group') ?? '',
    get NumberGroupSizes() { return sizes.slice(); },
    get NativeDigits() { return nativeDigits.slice(); },
    PercentDecimalDigits:digits,
    PercentDecimalSeparator:part('decimal'),
    PercentGroupSeparator:part('group') ?? '',
    get PercentGroupSizes() { return sizes.slice(); },
    PercentSymbol:symbol,
    PerMilleSymbol:symbol.includes('٪') ? '؉' : '‰',
    PercentPositivePattern:pattern,
    PercentNegativePattern:pattern === 3 ? 7 : pattern,
    NegativeSign:negative,
    PositiveSign:negative.replace(part('minusSign'),'+'),
    NaNSymbol:name ? formatter.format(NaN) : 'NaN',
    PositiveInfinitySymbol:name ? formatter.format(Infinity) : 'Infinity',
    NegativeInfinitySymbol:name ? formatter.format(-Infinity) : '-Infinity',
  };
}

const locale = new Intl.DateTimeFormat().resolvedOptions().locale;
const DateTimeStyles = Object.freeze({None: 0, RoundtripKind: 128});
const TimeSpanStyles = Object.freeze({None:0,AssumeNegative:1});

export function globalization({tag,descriptorType} = {}) {
  const cache = new Map(), cultures = new WeakSet(), providers = new WeakMap();
  function mark(value,type) {
    tag?.(value,type,'System.Globalization.' + type,'IFormatProvider','System.IFormatProvider');
  }
  function formatType(descriptor) {
    const type = descriptorType?.(descriptor);
    return typeof type === 'string' ? type.replace(/^System\.Globalization\./,'') : undefined;
  }
  function provider(value,type) {
    value.GetFormat = descriptor=>formatType(descriptor) === type ? value : null;
    value.IsReadOnly = true;
    providers.set(value,type);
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
    const identity = new Intl.Locale(selected);
    // Chinese regional cultures pass through their script-specific neutral
    // parent even when the input didn't spell out Hans or Hant.
    const script = identity.language === 'zh' && identity.region ? identity.maximize().script : identity.script;
    const parent = identity.region ? [identity.language,script].filter(Boolean).join('-') :
      script ? identity.language : '';
    const display = language=>name ?
      new Intl.DisplayNames([language],{type:'language',languageDisplay:'standard'}).of(identity.baseName) :
      'Invariant Language (Invariant Country)';
    const result = Object.freeze({
      Name:name, DateTimeFormat, NumberFormat, IetfLanguageTag:name, IsReadOnly:true,
      DisplayName:display(locale), EnglishName:display('en'), NativeName:display(selected),
      TwoLetterISOLanguageName:name ? identity.language : 'iv',
      IsNeutralCulture:!!name && !identity.region,
      get Parent() { return culture(name ? parent : ''); },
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
    const result = Object.freeze(Object.defineProperties({},Object.getOwnPropertyDescriptors(culture(input))));
    mark(result,'CultureInfo');
    cultures.add(result);
    return result;
  }
  const InvariantCulture = culture(''), CurrentCulture = culture(locale);
  function readOnly(value,type) {
    if (value == null) throw new Thrown({Name:'ArgumentNullException',Message:'Missing '+type});
    if (type === 'CultureInfo' ? cultures.has(value) : providers.get(value) === type) return value;
    throw new TypeError('Expected '+type);
  }
  const CultureInfo = Object.freeze({
    InvariantCulture,CurrentCulture,CurrentUICulture:CurrentCulture,GetCultureInfo:culture,
    ReadOnly:value=>readOnly(value,'CultureInfo'),
  });
  function formatInfo(key) {
    const type = key+'Info';
    return Object.freeze({
      CurrentInfo:CurrentCulture[key],InvariantInfo:InvariantCulture[key],
      ReadOnly:value=>readOnly(value,type),
      GetInstance(value) {
        // A provider supplied by the host must not dispatch arbitrary getters.
        if (cultures.has(value)) return value[key];
        return providers.get(value) === type ? value : CurrentCulture[key];
      },
    });
  }
  const DateTimeFormatInfo = formatInfo('DateTimeFormat');
  const NumberFormatInfo = formatInfo('NumberFormat');
  return {globals:{CultureInfo,DateTimeFormatInfo,NumberFormatInfo,DateTimeStyles,TimeSpanStyles},classes:{CultureInfo:createCulture}};
}
