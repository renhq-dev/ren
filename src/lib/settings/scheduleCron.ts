import { dateFormat, GREGORIAN_LATIN_LOCALE } from "../dateFormat";
import type { Translator } from "../i18n/messages.ts";
import { i18n } from "../i18n/runtime";
import { formatDuration } from "../timeline/turns";
import {
  DAY_MS,
  formatClock,
  MINUTE_MS,
  type ScheduleCadence,
  type TimeContext,
} from "./schedules";

const RECURRING_WEEKDAY_KEYS = [
  "schedules.weekday.recurring.sunday",
  "schedules.weekday.recurring.monday",
  "schedules.weekday.recurring.tuesday",
  "schedules.weekday.recurring.wednesday",
  "schedules.weekday.recurring.thursday",
  "schedules.weekday.recurring.friday",
  "schedules.weekday.recurring.saturday",
] as const;

const UTC_TIME_ZONE = "UTC";

function formatWeekdayAbbrev(weekday: number, formatLocale: string): string {
  return dateFormat(formatLocale, { weekday: "short", timeZone: UTC_TIME_ZONE }).format(
    Date.UTC(2024, 0, 7 + weekday),
  );
}

function formatOrdinal(day: number, translator: Translator): string {
  const category = translator.format.plural(day, { type: "ordinal" });
  const formattedDay = translator.format.number(day);
  switch (category) {
    case "one":
      return translator.t("schedules.ordinal.one", { day: formattedDay });
    case "two":
      return translator.t("schedules.ordinal.two", { day: formattedDay });
    case "few":
      return translator.t("schedules.ordinal.few", { day: formattedDay });
    default:
      return translator.t("schedules.ordinal.other", { day: formattedDay });
  }
}

const CRON_FIELDS = [
  { key: "schedules.validation.field.minute", min: 0, max: 59 },
  { key: "schedules.validation.field.hour", min: 0, max: 23 },
  { key: "schedules.validation.field.day", min: 1, max: 31 },
  { key: "schedules.validation.field.month", min: 1, max: 12 },
  { key: "schedules.validation.field.weekday", min: 0, max: 6 },
] as const;

const cronFields = (expression: string) => expression.trim().split(/\s+/).filter(Boolean);

export function normalizeCronExpression(expression: string): string {
  return cronFields(expression).join(" ");
}

function parseCronField(source: string, min: number, max: number): number[] | null {
  const values = new Set<number>();
  for (const part of source.split(",")) {
    const match = /^(?:(\*)|(\d+)(?:-(\d+))?)(?:\/([1-9]\d*))?$/.exec(part);
    if (!match) return null;
    const isWildcard = Boolean(match[1]);
    const endMatch = match.at(3);
    const stepMatch = match.at(4);
    if (!isWildcard && stepMatch !== undefined && endMatch === undefined) return null;
    const start = isWildcard ? min : Number(match[2]);
    const end = isWildcard ? max : Number(endMatch ?? match[2]);
    if (start < min || end > max || start > end) return null;
    const step = stepMatch === undefined ? 1 : Number.parseInt(stepMatch, 10);
    if (
      !Number.isInteger(step) ||
      step <= 0 ||
      (stepMatch !== undefined && String(step) !== stepMatch)
    ) {
      return null;
    }
    for (let value = start; value <= end; value += step) values.add(value);
  }
  return [...values].sort((a, b) => a - b);
}

function evenStep(values: readonly number[], size: number): number | null {
  const first = values[0];
  if (first === undefined) return null;
  const step = size / values.length;
  return values.every((value, i) => value === first + i * step) ? step : null;
}

type CronDaySchedule =
  | { kind: "daily" }
  | { kind: "weekdays" }
  | { kind: "weekends" }
  | { kind: "days_of_week"; weekdays: readonly number[] }
  | { kind: "monthly_days"; days: readonly number[] }
  | { kind: "annual_date"; month: number; day: number };

type CronTimeSchedule =
  | { kind: "every_minute" }
  | { kind: "every_n_minutes"; step: number }
  | { kind: "hourly"; minute: number }
  | {
      kind: "minute_range";
      step: number;
      startHour: number;
      startMinute: number;
      endHour: number;
      endMinute: number;
    }
  | {
      kind: "hourly_range";
      startHour: number;
      startMinute: number;
      endHour: number;
      endMinute: number;
    }
  | { kind: "every_n_hours"; step: number; startHour: number; startMinute: number }
  | { kind: "times_per_day"; count: number }
  | { kind: "at_times"; times: readonly { hour: number; minute: number }[] };

export type ParsedCronCadence =
  | { kind: "parsed"; day: CronDaySchedule; time: CronTimeSchedule }
  | { kind: "unsupported"; raw: string };

function parseCronDay(
  days: readonly number[],
  months: readonly number[],
  weekdays: readonly number[],
): CronDaySchedule | null {
  const everyDay = days.length === 31;
  const everyMonth = months.length === 12;
  const everyWeekday = weekdays.length === 7;
  if (everyDay && everyMonth && everyWeekday) return { kind: "daily" };
  if (everyDay && everyMonth) {
    const key = weekdays.join();
    if (key === "1,2,3,4,5") return { kind: "weekdays" };
    if (key === "0,6") return { kind: "weekends" };
    return { kind: "days_of_week", weekdays };
  }
  if (!everyWeekday || days.length > 3) return null;
  if (everyMonth) return { kind: "monthly_days", days };
  if (months.length > 1 || days.length > 1) return null;
  const firstMonth = months[0];
  const firstDay = days[0];
  if (firstMonth === undefined || firstDay === undefined) return null;
  if (!isRealDate(firstMonth, firstDay)) return null;
  return { kind: "annual_date", month: firstMonth, day: firstDay };
}

function parseCronTime(
  minutes: readonly number[],
  hours: readonly number[],
  hourSource: string,
): CronTimeSchedule {
  const firstMinute = minutes[0] ?? 0;
  const firstHour = hours[0] ?? 0;
  const lastHour = hours[hours.length - 1] ?? firstHour;
  const lastMinute = minutes[minutes.length - 1] ?? firstMinute;
  const minuteStep = firstMinute === 0 && minutes.length > 1 ? evenStep(minutes, 60) : null;
  const isHourRange = hours.length > 2 && hours.every((hour, i) => hour === firstHour + i);

  if (hours.length === 24) {
    if (minuteStep !== null) {
      return minuteStep === 1
        ? { kind: "every_minute" }
        : { kind: "every_n_minutes", step: minuteStep };
    }
    if (minutes.length === 1) return { kind: "hourly", minute: firstMinute };
  } else if (isHourRange && (minuteStep !== null || minutes.length === 1)) {
    if (minuteStep !== null) {
      return {
        kind: "minute_range",
        step: minuteStep,
        startHour: firstHour,
        startMinute: firstMinute,
        endHour: lastHour,
        endMinute: lastMinute,
      };
    }
    return {
      kind: "hourly_range",
      startHour: firstHour,
      startMinute: firstMinute,
      endHour: lastHour,
      endMinute: lastMinute,
    };
  } else if (minutes.length === 1) {
    const hourStep =
      hours.length > 2 || (hours.length === 2 && hourSource.startsWith("*/"))
        ? evenStep(hours, 24)
        : null;
    if (hourStep !== null) {
      return {
        kind: "every_n_hours",
        step: hourStep,
        startHour: firstHour,
        startMinute: firstMinute,
      };
    }
  }
  const count = minutes.length * hours.length;
  if (count > 3) return { kind: "times_per_day", count };
  return {
    kind: "at_times",
    times: hours.flatMap((hour) => minutes.map((minute) => ({ hour, minute }))),
  };
}

export function parseCronCadence(expression: string): ParsedCronCadence {
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 5) return { kind: "unsupported", raw: expression };
  const [minuteField = "", hourField = "", dayField = "", monthField = "", weekdayField = ""] =
    fields;
  const matchesEitherDay = !dayField.startsWith("*") && !weekdayField.startsWith("*");
  if (matchesEitherDay) return { kind: "unsupported", raw: expression };
  const minutes = parseCronField(minuteField, 0, 59);
  const hours = parseCronField(hourField, 0, 23);
  const days = parseCronField(dayField, 1, 31);
  const months = parseCronField(monthField, 1, 12);
  const weekdays = parseCronField(weekdayField, 0, 6);
  if (!minutes || !hours || !days || !months || !weekdays) {
    return { kind: "unsupported", raw: expression };
  }
  const day = parseCronDay(days, months, weekdays);
  if (!day) return { kind: "unsupported", raw: expression };
  return { kind: "parsed", day, time: parseCronTime(minutes, hours, hourField) };
}

function formatCronMonthDay(month: number, day: number, formatLocale: string): string {
  return dateFormat(formatLocale, {
    month: "short",
    day: "numeric",
    timeZone: UTC_TIME_ZONE,
  }).format(Date.UTC(2024, month - 1, day));
}

function formatCronDaysOfWeek(
  weekdays: readonly number[],
  formatLocale: string,
  translator: Translator,
): { single: boolean; text: string } {
  if (weekdays.length === 1) {
    const key = RECURRING_WEEKDAY_KEYS[weekdays[0] ?? 0] ?? RECURRING_WEEKDAY_KEYS[0];
    return { single: true, text: translator.t(key) };
  }
  const abbrevs = weekdays.map((weekday) => formatWeekdayAbbrev(weekday, formatLocale));
  return {
    single: false,
    text: translator.format.list(abbrevs, { style: "long", type: "conjunction" }),
  };
}

function formatCronPace(
  time: Exclude<CronTimeSchedule, { kind: "at_times" }>,
  formatLocale: string,
  translator: Translator,
): string {
  const clock = (hour: number, minute: number) =>
    formatClock(Date.UTC(2000, 0, 1, hour, minute), "UTC", formatLocale);
  const padMinute = (minute: number) => String(minute).padStart(2, "0");
  switch (time.kind) {
    case "every_minute":
      return translator.t("schedules.cron.pace.everyMinute");
    case "every_n_minutes":
      return translator.t("schedules.cron.pace.everyNMinutes", { count: time.step });
    case "hourly":
      return time.minute > 0
        ? translator.t("schedules.cron.pace.hourlyAtMinute", { minute: padMinute(time.minute) })
        : translator.t("schedules.cron.pace.hourly");
    case "minute_range": {
      const start = clock(time.startHour, time.startMinute);
      const end = clock(time.endHour, time.endMinute);
      return time.step === 1
        ? translator.t("schedules.cron.pace.everyMinuteRange", { start, end })
        : translator.t("schedules.cron.pace.everyNMinutesRange", {
            count: time.step,
            start,
            end,
          });
    }
    case "hourly_range":
      return translator.t("schedules.cron.pace.hourlyRange", {
        start: clock(time.startHour, time.startMinute),
        end: clock(time.endHour, time.endMinute),
      });
    case "every_n_hours": {
      if (time.startHour > 0) {
        return translator.t("schedules.cron.pace.everyNHoursFrom", {
          count: time.step,
          start: clock(time.startHour, time.startMinute),
        });
      }
      if (time.startMinute > 0) {
        return translator.t("schedules.cron.pace.everyNHoursAtMinute", {
          count: time.step,
          minute: padMinute(time.startMinute),
        });
      }
      return translator.t("schedules.cron.pace.everyNHours", { count: time.step });
    }
    case "times_per_day":
      return translator.t("schedules.cron.pace.timesPerDay", { count: time.count });
    default:
      return time satisfies never;
  }
}

function describeCron(
  expression: string,
  locale: string | undefined,
  translator: Translator,
): { text: string; inlineZone: boolean; isRaw: boolean } {
  const parsed = parseCronCadence(expression);
  if (parsed.kind === "unsupported") {
    return { text: parsed.raw, inlineZone: false, isRaw: true };
  }
  const formatLocale = locale ?? translator.formatLocale;
  const { day, time } = parsed;
  if (time.kind === "at_times") {
    const times = translator.format.list(
      time.times.map((entry) =>
        formatClock(Date.UTC(2000, 0, 1, entry.hour, entry.minute), "UTC", formatLocale),
      ),
      { style: "long", type: "conjunction" },
    );
    switch (day.kind) {
      case "daily":
        return {
          text: translator.t("schedules.cron.atTimes.daily", { times }),
          inlineZone: true,
          isRaw: false,
        };
      case "weekdays":
        return {
          text: translator.t("schedules.cron.atTimes.weekdays", { times }),
          inlineZone: true,
          isRaw: false,
        };
      case "weekends":
        return {
          text: translator.t("schedules.cron.atTimes.weekends", { times }),
          inlineZone: true,
          isRaw: false,
        };
      case "days_of_week": {
        const formatted = formatCronDaysOfWeek(day.weekdays, formatLocale, translator);
        return {
          text: formatted.single
            ? translator.t("schedules.cron.atTimes.weekday", { weekday: formatted.text, times })
            : translator.t("schedules.cron.atTimes.weekdaysList", { days: formatted.text, times }),
          inlineZone: true,
          isRaw: false,
        };
      }
      case "monthly_days": {
        const dates = translator.format.list(
          day.days.map((entry) => formatOrdinal(entry, translator)),
          { style: "long", type: "conjunction" },
        );
        return {
          text: translator.t("schedules.cron.atTimes.monthly", { dates, times }),
          inlineZone: true,
          isRaw: false,
        };
      }
      case "annual_date": {
        const date = formatCronMonthDay(day.month, day.day, formatLocale);
        return {
          text: translator.t("schedules.cron.atTimes.annual", { date, times }),
          inlineZone: true,
          isRaw: false,
        };
      }
      default:
        return day satisfies never;
    }
  }

  const pace = formatCronPace(time, formatLocale, translator);
  switch (day.kind) {
    case "daily":
      return { text: pace, inlineZone: false, isRaw: false };
    case "weekdays":
      return {
        text: translator.t("schedules.cron.repeating.weekdays", { pace }),
        inlineZone: false,
        isRaw: false,
      };
    case "weekends":
      return {
        text: translator.t("schedules.cron.repeating.weekends", { pace }),
        inlineZone: false,
        isRaw: false,
      };
    case "days_of_week": {
      const formatted = formatCronDaysOfWeek(day.weekdays, formatLocale, translator);
      return {
        text: translator.t("schedules.cron.repeating.daysOfWeek", { pace, days: formatted.text }),
        inlineZone: false,
        isRaw: false,
      };
    }
    case "monthly_days": {
      const dates = translator.format.list(
        day.days.map((entry) => formatOrdinal(entry, translator)),
        { style: "long", type: "conjunction" },
      );
      return {
        text: translator.t("schedules.cron.repeating.monthly", { pace, dates }),
        inlineZone: false,
        isRaw: false,
      };
    }
    case "annual_date": {
      const date = formatCronMonthDay(day.month, day.day, formatLocale);
      return {
        text: translator.t("schedules.cron.repeating.annual", { pace, date }),
        inlineZone: false,
        isRaw: false,
      };
    }
    default:
      return day satisfies never;
  }
}

type IntervalUnit = "day" | "hour" | "minute" | "second";

const INTERVAL_UNITS: readonly (readonly [IntervalUnit, number])[] = [
  ["day", DAY_MS],
  ["hour", 60 * MINUTE_MS],
  ["minute", MINUTE_MS],
];

function describeInterval(everyMs: number, translator: Translator): string {
  const [unit, size] = INTERVAL_UNITS.find(([, unitMs]) => everyMs % unitMs === 0) ?? [
    "second" as const,
    1000,
  ];
  const count = Math.max(1, Math.round(everyMs / size));
  switch (unit) {
    case "day":
      return translator.t("schedules.interval.days", { count });
    case "hour":
      return translator.t("schedules.interval.hours", { count });
    case "minute":
      return translator.t("schedules.interval.minutes", { count });
    case "second":
      return translator.t("schedules.interval.seconds", { count });
    default:
      return unit satisfies never;
  }
}

export function scheduleTimeZone(cadence: ScheduleCadence): string | null {
  return cadence.type === "cron" ? (cadence.timezone ?? "UTC") : null;
}

function canonicalTimeZone(timeZone: string): string {
  try {
    const zone = dateFormat(GREGORIAN_LATIN_LOCALE, {
      timeZone,
    }).resolvedOptions().timeZone;
    return /^(?:Etc\/)?(?:UTC|GMT|UCT|Zulu|Universal)$/.test(zone) ? "UTC" : zone;
  } catch {
    return timeZone;
  }
}

export function foreignTimeZone(
  cadence: ScheduleCadence,
  context: Pick<TimeContext, "timeZone">,
): string | null {
  const zone = scheduleTimeZone(cadence);
  return zone && canonicalTimeZone(zone) !== canonicalTimeZone(context.timeZone) ? zone : null;
}

export function formatTimeZone(timeZone: string): string {
  return timeZone.replaceAll("_", " ");
}

export function describeCadence(
  cadence: ScheduleCadence,
  locale?: string,
  translator: Translator = i18n(),
): string {
  return cadence.type === "every"
    ? describeInterval(cadence.everyMs, translator)
    : describeCron(cadence.expression, locale, translator).text;
}

export function cadenceSource(cadence: ScheduleCadence, translator: Translator = i18n()): string {
  return cadence.type === "every"
    ? formatDuration(cadence.everyMs, translator)
    : cadence.expression;
}

export function describeRepeats(
  cadence: ScheduleCadence,
  locale?: string,
  translator: Translator = i18n(),
): { label: string; source: string | null; isRaw: boolean } {
  if (cadence.type === "every") {
    return { label: describeInterval(cadence.everyMs, translator), source: null, isRaw: false };
  }
  const described = describeCron(cadence.expression, locale, translator);
  return {
    label: described.text,
    source: cadenceSource(cadence, translator),
    isRaw: described.isRaw,
  };
}

export function describeCadenceInZone(
  cadence: ScheduleCadence,
  context: Pick<TimeContext, "timeZone" | "locale" | "translator">,
): string {
  const active = context.translator ?? i18n();
  if (cadence.type === "every") return describeInterval(cadence.everyMs, active);
  const { text, inlineZone } = describeCron(cadence.expression, context.locale, active);
  const foreign = foreignTimeZone(cadence, context);
  if (!foreign) return text;
  const zone = canonicalTimeZone(foreign);
  const city =
    zone.includes("/") && !zone.startsWith("Etc/") ? (zone.split("/").at(-1) ?? null) : null;
  const zoneLabel = city
    ? active.t("schedules.zone.cityTime", { city: formatTimeZone(city) })
    : zone;
  return active.t(
    inlineZone ? "schedules.cadence.withZoneInline" : "schedules.cadence.withZoneComma",
    { cadence: text, zone: zoneLabel },
  );
}

export type CadencePreset = "hourly" | "daily" | "weekdays" | "custom";

export function cadencePresets(
  translator: Translator = i18n(),
): readonly { id: CadencePreset; label: string }[] {
  return [
    { id: "hourly", label: translator.t("schedules.preset.hourly") },
    { id: "daily", label: translator.t("schedules.preset.daily") },
    { id: "weekdays", label: translator.t("schedules.preset.weekdays") },
    { id: "custom", label: translator.t("schedules.preset.custom") },
  ];
}

const isRealDate = (month: number, day: number) => {
  const date = new Date(Date.UTC(2024, month - 1, day));
  return date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
};

export function validateCronExpression(
  expression: string,
  translator: Translator = i18n(),
): string | null {
  const fields = cronFields(expression);
  if (fields.length === 0) return translator.t("schedules.validation.enterWhen");
  if (fields.length !== 5) return translator.t("schedules.validation.fiveFields");
  const parsed: number[][] = [];
  for (let i = 0; i < CRON_FIELDS.length; i++) {
    const spec = CRON_FIELDS[i];
    const field = fields[i];
    if (!spec || field === undefined) continue;
    const values = parseCronField(field, spec.min, spec.max);
    if (!values) return translator.t(spec.key, { min: spec.min, max: spec.max });
    parsed.push(values);
  }
  if (!fields[4]?.startsWith("*")) return null;
  const days = parsed[2] ?? [];
  const months = parsed[3] ?? [];
  const happens = months.some((month) => days.some((day) => isRealDate(month, day)));
  return happens ? null : translator.t("schedules.validation.impossibleDate");
}

const plainNumber = (source: string | undefined, min: number, max: number) => {
  if (!source || !/^\d+$/.test(source)) return null;
  const value = Number(source);
  return value >= min && value <= max ? value : null;
};

export function detectCadencePreset(expression: string): CadencePreset {
  const fields = cronFields(expression);
  if (fields.length !== 5 || plainNumber(fields[0], 0, 59) === null) return "custom";
  const [, hour, day, month, weekday] = fields;
  if (day !== "*" || month !== "*") return "custom";
  if (hour === "*") return weekday === "*" ? "hourly" : "custom";
  if (plainNumber(hour, 0, 23) === null) return "custom";
  if (weekday === "*") return "daily";
  return weekday === "1-5" ? "weekdays" : "custom";
}

export function applyCadencePreset(expression: string, preset: CadencePreset): string {
  if (preset === "custom") return expression;
  const fields = cronFields(expression);
  const minute = plainNumber(fields[0], 0, 59) ?? 0;
  const hour = plainNumber(fields[1], 0, 23) ?? 9;
  if (preset === "hourly") return `${minute} * * * *`;
  return `${minute} ${hour} * * ${preset === "weekdays" ? "1-5" : "*"}`;
}

export function describeCronPreview(
  expression: string,
  timeZone: string,
  context: Pick<TimeContext, "timeZone" | "locale" | "translator">,
): string | null {
  const active = context.translator ?? i18n();
  if (validateCronExpression(expression, active) !== null) return null;
  const normalized = normalizeCronExpression(expression);
  if (parseCronCadence(normalized).kind === "unsupported") return null;
  return describeCadenceInZone(
    { type: "cron", expression: normalized, timezone: timeZone },
    context,
  );
}

export function isValidTimeZone(timeZone: string): boolean {
  if (!timeZone || /^[+-]/.test(timeZone)) return false;
  try {
    const resolved = dateFormat(GREGORIAN_LATIN_LOCALE, { timeZone }).resolvedOptions().timeZone;
    return !/^[+-]/.test(resolved);
  } catch {
    return false;
  }
}

export function listTimeZones(pinned: readonly string[]): string[] {
  const supported =
    typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [];
  return [...new Set([...pinned.filter(Boolean), "UTC", ...supported])];
}
