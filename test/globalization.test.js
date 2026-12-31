import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';

async function example(t, members) {
  const script = await new CSharpInterpreter().createAsync(
    'using System; using System.Globalization; class CalendarExample {' + members + '}');
  t.after(() => script.dispose());
  return script;
}

test('invariant calendar names and date parsing flags are stable', async t => {
  const script = await example(t, `
    string Name(int month, int day) {
      var calendar = CultureInfo.InvariantCulture.DateTimeFormat;
      return calendar.GetMonthName(month) + "/" + calendar.GetDayName(day);
    }
    int Flags(bool roundtrip) => roundtrip ? DateTimeStyles.RoundtripKind : DateTimeStyles.None;
  `);
  assert.equal(script.invoke('Name', 1, 0), 'January/Sunday');
  assert.equal(script.invoke('Name', 12, 6), 'December/Saturday');
  assert.equal(script.invoke('Name', 13, 1), '/Monday');
  assert.equal(script.invoke('Flags', false), 0);
  assert.equal(script.invoke('Flags', true), 128);
});

test('CurrentCulture uses the host locale for Gregorian month and weekday names', async t => {
  const script = await example(t, `
    string Run() {
      var calendar = CultureInfo.CurrentCulture.DateTimeFormat;
      var date = new DateTime(2024, 2, 29);
      return calendar.GetMonthName(date.Month) + "/" + calendar.GetDayName(date.DayOfWeek);
    }
  `);
  const label = field => new Intl.DateTimeFormat(undefined,
    {calendar:'gregory', timeZone:'UTC', [field]:'long'}).format(Date.UTC(2024,1,29));
  assert.equal(script.invoke('Run'), label('month') + '/' + label('weekday'));
});

test('named cultures expose their language, parent chain and localized names',async t=>{
  const script = await example(t,`
    string Name(string input) {
      var c = new CultureInfo(input);
      return c.IetfLanguageTag + "/" + c.TwoLetterISOLanguageName + "/" + c.EnglishName + "/" + c.NativeName;
    }
    bool Parent() {
      var c = CultureInfo.GetCultureInfo("de-DE");
      var root = CultureInfo.InvariantCulture;
      return !c.IsNeutralCulture && c.Parent.IsNeutralCulture && c.Parent.Name == "de"
        && c.Parent.Parent == root && root.Parent == root && !root.IsNeutralCulture
        && root.TwoLetterISOLanguageName == "iv" && CultureInfo.CurrentUICulture.Name == CultureInfo.CurrentCulture.Name
        && CultureInfo.GetCultureInfo("zh-Hant-TW").Parent.Name == "zh-Hant"
        && CultureInfo.GetCultureInfo("zh-CN").Parent.Name == "zh-Hans";
    }
  `);
  assert.equal(script.invoke('Name','de-de'),'de-DE/de/German (Germany)/Deutsch (Deutschland)');
  assert.equal(script.invoke('Parent'),true);
});

test('number format metadata distinguishes invariant, grouped and localized percent formats',async t=>{
  const script = await example(t,`
    string Patterns(string locale) {
      var n = NumberFormatInfo.GetInstance(CultureInfo.GetCultureInfo(locale));
      var groups = n.PercentGroupSizes;
      groups[0] = 9;
      var digits = n.NativeDigits;
      digits[0] = "changed";
      return n.PercentSymbol + n.PerMilleSymbol + "/" + n.PercentPositivePattern + n.PercentNegativePattern
        + "/" + n.NumberDecimalDigits + n.PercentDecimalDigits + "/" + n.PercentDecimalSeparator + n.PercentGroupSeparator
        + "/" + n.PercentGroupSizes[0] + n.NativeDigits[0];
    }
    bool Groups() {
      var info = CultureInfo.GetCultureInfo("hi-IN").NumberFormat;
      return info.NumberGroupSizes[0] == 3 && info.NumberGroupSizes[1] == 2 && info.PercentGroupSizes[1] == 2;
    }
  `);
  assert.equal(script.invoke('Patterns',''),'%‰/00/22/.,/30');
  assert.equal(script.invoke('Patterns','de-DE'),'%‰/00/33/,./30');
  assert.equal(script.invoke('Patterns','en-US'),'%‰/11/33/.,/30');
  assert.equal(script.invoke('Groups'),true);
});

test('GetInstance resolves only local immutable providers and skips host accessors',async t=>{
  const script = await example(t,`
    bool Check(object other) {
      var culture = CultureInfo.GetCultureInfo("de-DE");
      var numbers = culture.NumberFormat;
      var calendar = culture.DateTimeFormat;
      return culture.IsReadOnly && CultureInfo.ReadOnly(culture) == culture
        && numbers.IsReadOnly && NumberFormatInfo.ReadOnly(numbers) == numbers
        && calendar.IsReadOnly && DateTimeFormatInfo.ReadOnly(calendar) == calendar
        && NumberFormatInfo.GetInstance(numbers) == numbers && DateTimeFormatInfo.GetInstance(culture) == calendar
        && DateTimeFormatInfo.GetInstance(null) == DateTimeFormatInfo.CurrentInfo
        && NumberFormatInfo.GetInstance(other) == NumberFormatInfo.CurrentInfo;
    }
    bool Null() {
      try { NumberFormatInfo.ReadOnly(null); return false; }
      catch (ArgumentNullException) { return true; }
    }
  `);
  const host = { get NumberFormat(){ throw new Error('host property'); },get GetFormat(){ throw new Error('host method'); } };
  assert.equal(script.invoke('Check',host),true);
  assert.equal(script.invoke('Null'),true);
});

test('numeric Convert, Parse and TryParse use explicit culture and number format providers',async t=>{
  const script = await example(t,`
    string ConvertValues(string input) {
      var c = CultureInfo.GetCultureInfo("de-DE");
      object boxed = input;
      var d = Convert.ToDouble(boxed,c);
      var f = Convert.ToSingle(input,c.NumberFormat);
      if ((double)Convert.ChangeType(boxed,typeof(double),c) != d) return "change type";
      if (d != double.Parse(input,c.NumberFormat) || f != float.Parse(input,c)) return "parse";
      if (!double.TryParse(input,c,out var parsed) || parsed != d) return "try";
      return Convert.ToString(d,c) + "/" + Convert.ToString(f,c.NumberFormat)
        + "/" + Convert.ToString(d,CultureInfo.InvariantCulture);
    }
    string DecimalValue(string input) {
      var c = new CultureInfo("de-DE");
      var d = Convert.ToDecimal(input,c);
      if (!decimal.TryParse(input,c.NumberFormat,out var parsed) || d != parsed) return "try";
      return Convert.ToString(decimal.Parse(input,c),c.NumberFormat);
    }
    bool French() {
      var fr = CultureInfo.GetCultureInfo("fr-FR");
      return Convert.ToDouble("1 234,5",fr) == 1234.5 && !double.TryParse("Infinity",fr,out var infinity)
        && !double.TryParse("1.234,5",fr,out var invalid) && invalid == 0;
    }
    string Special() {
      var de = CultureInfo.GetCultureInfo("de-DE");
      var n = Convert.ToDouble(de.NumberFormat.NegativeInfinitySymbol,de);
      return Convert.ToString(n,de) + "/" + Convert.ToString("3.4",de);
    }
  `);
  assert.equal(script.invoke('ConvertValues','-1.234,5'),'-1234,5/-1234,5/-1234.5');
  assert.equal(script.invoke('ConvertValues','1,25E+2'),'125/125/125');
  assert.equal(script.invoke('DecimalValue','9.007.199.254.740.993,2500'),'9007199254740993,2500');
  assert.equal(script.invoke('French'),true);
  assert.equal(script.invoke('Special'),'-∞/3.4');
});

test('numeric providers never invoke host accessors or conversions',async t=>{
  let touched = false;
  const host = {
    get NumberFormat(){ touched=true; return null; },
    get NumberDecimalSeparator(){ touched=true; return ','; },
    GetFormat(){ touched=true; },
    toString(){ touched=true; return '1'; }
  };
  const script = await example(t,`
    string Run(object provider) => Convert.ToString(Convert.ToDouble("42.5",provider),provider);
  `);
  assert.equal(script.invoke('Run',host),'42.5');
  assert.equal(touched,false);
});

test('invalid calendar indices raise script exceptions', async t => {
  const script = await example(t, `
    string Run(int month, int day) {
      var calendar = CultureInfo.InvariantCulture.DateTimeFormat;
      try { return calendar.GetMonthName(month) + calendar.GetDayName(day); }
      catch (ArgumentOutOfRangeException e) { return e.Name; }
    }
  `);
  for (const [month,day] of [[0,0],[14,0],[1,-1],[1,7]])
    assert.equal(script.invoke('Run', month, day), 'ArgumentOutOfRangeException');
});

test('named Gregorian providers support month labels and exact parsing through DateTimeFormatInfo',async t=>{
  const script = await example(t,`
    string Label(string locale) {
      CultureInfo culture = CultureInfo.GetCultureInfo(locale);
      DateTimeFormatInfo info = culture.DateTimeFormat;
      var date = new DateTime(2026, 3, 10);
      var text = date.ToString("MMMM yyyy", info);
      var parsed = DateTime.ParseExact(text, "MMMM yyyy", culture, DateTimeStyles.None);
      return culture.Name + "/" + text + "/" + parsed.Month;
    }
    bool Types() {
      object culture = new CultureInfo("de-DE");
      if (!(culture is CultureInfo c)) return false;
      return c.DateTimeFormat is DateTimeFormatInfo && c.NumberFormat is NumberFormatInfo
        && c is IFormatProvider && c.GetFormat(typeof(DateTimeFormatInfo)) == c.DateTimeFormat
        && c.GetFormat(typeof(System.Globalization.NumberFormatInfo)) == c.NumberFormat
        && c.GetFormat(typeof(int)) == null;
    }
    string Read(string locale) {
      try { return CultureInfo.GetCultureInfo(locale).Name; }
      catch (CultureNotFoundException) { return "unsupported"; }
    }
  `);
  assert.equal(script.invoke('Label','de-de'),'de-DE/März 2026/3');
  assert.equal(script.invoke('Label',''),'/March 2026/3');
  assert.equal(script.invoke('Types'),true);
  assert.equal(script.invoke('Read','not a tag'),'unsupported');
});

test('invariant provider conventions remain independent of current language and caller array edits',async t=>{
  const script = await example(t,`
    string Labels() {
      var names = DateTimeFormatInfo.InvariantInfo;
      var months = names.MonthNames;
      months[0] = "changed";
      return names.MonthNames[0] + "/" + names.AbbreviatedMonthNames[0] + "/" +
        names.GetAbbreviatedDayName(0) + "/" + names.MonthNames.Length;
    }
    string Separators() {
      var n = NumberFormatInfo.InvariantInfo;
      var de = new CultureInfo("de-DE").NumberFormat;
      return n.NumberDecimalSeparator + n.NumberGroupSeparator + n.NumberGroupSizes[0]
        + "/" + de.NumberDecimalSeparator + de.NumberGroupSeparator;
    }
    string ConvertValue(string text) {
      var culture = CultureInfo.InvariantCulture;
      var number = Convert.ToDouble(text,culture);
      return number.ToString("0.###",culture) + "/" + String.Format(culture,"{0:G9}",number);
    }
  `);
  assert.equal(script.invoke('Labels'),'January/Jan/Sun/13');
  assert.equal(script.invoke('Separators'),'.,3/,.');
  assert.equal(script.invoke('ConvertValue','12.5000'),'12.5/12.5');
});
