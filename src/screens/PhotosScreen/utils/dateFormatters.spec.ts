import strings from 'assets/lang/strings';
import { getDateFormatter } from './dateFormatters';

describe('formatting dates in the app language', () => {
  afterEach(() => {
    strings.setLanguage('en');
  });

  test('when the app language changes, then dates are formatted in the new language', () => {
    const date = new Date(2026, 11, 20);

    strings.setLanguage('en');
    const englishLabel = getDateFormatter('monthYear').format(date);
    strings.setLanguage('es');
    const spanishLabel = getDateFormatter('monthYear').format(date);

    expect(englishLabel).toBe(new Intl.DateTimeFormat('en', { month: 'short', year: 'numeric' }).format(date));
    expect(spanishLabel).toBe(new Intl.DateTimeFormat('es', { month: 'short', year: 'numeric' }).format(date));
    expect(spanishLabel).not.toBe(englishLabel);
  });
});
