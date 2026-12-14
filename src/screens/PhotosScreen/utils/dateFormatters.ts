import strings from 'assets/lang/strings';

export type DateFormat = 'dayMonth' | 'dayMonthYear' | 'monthYear';

const DATE_FORMAT_OPTIONS: Record<DateFormat, Intl.DateTimeFormatOptions> = {
  dayMonth: { day: 'numeric', month: 'short' },
  dayMonthYear: { day: 'numeric', month: 'short', year: 'numeric' },
  monthYear: { month: 'short', year: 'numeric' },
};

const dateFormattersByLanguageAndFormat = new Map<string, Intl.DateTimeFormat>();

/** Returns the cached formatter of the given format for the current app language. */
export const getDateFormatter = (format: DateFormat): Intl.DateTimeFormat => {
  const language = strings.getLanguage();
  const cacheKey = `${language}-${format}`;
  let formatter = dateFormattersByLanguageAndFormat.get(cacheKey);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(language, DATE_FORMAT_OPTIONS[format]);
    dateFormattersByLanguageAndFormat.set(cacheKey, formatter);
  }
  return formatter;
};
