import { getLanguageLocale, type Language } from "./i18n.js";

export function formatDayLabel(
  timestamp: string | number | Date,
  language: Language,
  now: Date,
): string {
  const date = new Date(timestamp);
  const options: Intl.DateTimeFormatOptions = {
    day: "numeric",
    month: "long",
  };
  if (date.getFullYear() !== now.getFullYear()) options.year = "numeric";
  return new Intl.DateTimeFormat(getLanguageLocale(language), options).format(
    date,
  );
}

export function needsDaySeparator(
  timestamp: string | number | Date,
  previousTimestamp: string | number | Date | undefined,
): boolean {
  if (previousTimestamp === undefined) return true;
  const date = new Date(timestamp);
  const previous = new Date(previousTimestamp);
  return (
    date.getFullYear() !== previous.getFullYear() ||
    date.getMonth() !== previous.getMonth() ||
    date.getDate() !== previous.getDate()
  );
}
