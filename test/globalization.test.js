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
