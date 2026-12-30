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

function dateTimeFormat(locale) {
  // 2023-01-01 was a Sunday, the first value of System.DayOfWeek.
  // UTC prevents the machine's time zone from shifting the reference dates.
  const options = { calendar: 'gregory', timeZone: 'UTC' };
  const weekday = new Intl.DateTimeFormat(locale, {...options, weekday: 'long'});
  const month = new Intl.DateTimeFormat(locale, {...options, month: 'long'});
  const days = Array.from({length:7}, (_,i) => weekday.format(Date.UTC(2023, 0, i + 1)));
  const months = Array.from({length:12}, (_,i) => month.format(Date.UTC(2023, i, 1)));
  return Object.freeze({
    GetDayName(dayOfWeek) {
      checkRange(dayOfWeek, 0, 6, 'dayofweek');
      return days[dayOfWeek];
    },
    GetMonthName(number) {
      checkRange(number, 1, 13, 'month');
      // Gregorian calendars reserve slot 13 for calendars with a leap month.
      return number === 13 ? '' : months[number - 1];
    },
  });
}

const locale = new Intl.DateTimeFormat().resolvedOptions().locale;
const CultureInfo = Object.freeze({
  InvariantCulture: Object.freeze({
    Name: '',
    DisplayName: 'Invariant Language (Invariant Country)',
    DateTimeFormat: dateTimeFormat('en-US'),
  }),
  CurrentCulture: Object.freeze({Name: locale, DateTimeFormat: dateTimeFormat(locale)}),
});
const DateTimeStyles = Object.freeze({None: 0, RoundtripKind: 128});

export function globalization() {
  return {globals: {CultureInfo, DateTimeStyles}};
}
