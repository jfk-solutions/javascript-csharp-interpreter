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
