import { dateFormat } from "../dateFormat";
import { formatDuration } from "../timeline/turns";
import {
  DAY_MS,
  formatClock,
  MINUTE_MS,
  type ScheduleCadence,
  type TimeContext,
} from "./schedules";

const WEEKDAYS = [
  "Sundays",
  "Mondays",
  "Tuesdays",
  "Wednesdays",
  "Thursdays",
  "Fridays",
  "Saturdays",
] as const;

const WEEKDAY_ABBREVS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

function joinWords(words: readonly string[]): string {
  return words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;
}

function ordinal(day: number): string {
  const teen = day % 100 > 10 && day % 100 < 14;
  return `${day}${(!teen && ["th", "st", "nd", "rd"][day % 10]) || "th"}`;
}

const CRON_FIELDS = [
  { name: "minute", min: 0, max: 59 },
  { name: "hour", min: 0, max: 23 },
  { name: "day", min: 1, max: 31 },
  { name: "month", min: 1, max: 12 },
  { name: "weekday", min: 0, max: 6 },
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
    for (let value = start; value <= end; value += Number(stepMatch ?? 1)) values.add(value);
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

function formatCronDay(day: CronDaySchedule, locale?: string): { lead: string; tail: string } {
  switch (day.kind) {
    case "daily":
      return { lead: "Daily", tail: "" };
    case "weekdays":
      return { lead: "Weekdays", tail: "weekdays" };
    case "weekends":
      return { lead: "Weekends", tail: "weekends" };
    case "days_of_week": {
      const names =
        day.weekdays.length === 1
          ? (WEEKDAYS[day.weekdays[0] ?? 0] ?? "")
          : joinWords(day.weekdays.map((weekday) => WEEKDAY_ABBREVS[weekday] ?? ""));
      return { lead: names, tail: names };
    }
    case "monthly_days": {
      const dates = joinWords(day.days.map(ordinal));
      return { lead: `Monthly on the ${dates}`, tail: `on the ${dates} of each month` };
    }
    case "annual_date": {
      const date = dateFormat(locale, {
        month: "short",
        day: "numeric",
        timeZone: "UTC",
      }).format(Date.UTC(2024, day.month - 1, day.day));
      return { lead: `On ${date}`, tail: `on ${date}` };
    }
    default:
      return day satisfies never;
  }
}

function formatCronTime(time: CronTimeSchedule, locale?: string): string {
  const clock = (hour: number, minute: number) =>
    formatClock(Date.UTC(2000, 0, 1, hour, minute), "UTC", locale);
  const atMinute = (minute: number) =>
    minute > 0 ? ` at :${String(minute).padStart(2, "0")}` : "";
  switch (time.kind) {
    case "every_minute":
      return "Every minute";
    case "every_n_minutes":
      return `Every ${time.step} min`;
    case "hourly":
      return `Hourly${atMinute(time.minute)}`;
    case "minute_range": {
      const pace = time.step === 1 ? "Every minute" : `Every ${time.step} min`;
      return `${pace}, ${clock(time.startHour, time.startMinute)} to ${clock(time.endHour, time.endMinute)}`;
    }
    case "hourly_range":
      return `Hourly, ${clock(time.startHour, time.startMinute)} to ${clock(time.endHour, time.endMinute)}`;
    case "every_n_hours": {
      const start =
        time.startHour > 0
          ? ` from ${clock(time.startHour, time.startMinute)}`
          : atMinute(time.startMinute);
      return `Every ${time.step} hours${start}`;
    }
    case "times_per_day":
      return `${time.count} times a day`;
    case "at_times":
      return joinWords(time.times.map((entry) => clock(entry.hour, entry.minute)));
    default:
      return time satisfies never;
  }
}

function describeCron(
  expression: string,
  locale?: string,
): { text: string; zoneSeparator: string; isRaw: boolean } {
  const parsed = parseCronCadence(expression);
  if (parsed.kind === "unsupported") {
    return { text: parsed.raw, zoneSeparator: ", ", isRaw: true };
  }
  const dayLabel = formatCronDay(parsed.day, locale);
  const timeText = formatCronTime(parsed.time, locale);
  if (parsed.time.kind === "at_times") {
    return { text: `${dayLabel.lead} at ${timeText}`, zoneSeparator: " ", isRaw: false };
  }
  return {
    text: dayLabel.tail ? `${timeText}, ${dayLabel.tail}` : timeText,
    zoneSeparator: ", ",
    isRaw: false,
  };
}

type IntervalUnit = "day" | "hour" | "minute" | "second";

const INTERVAL_UNITS: readonly (readonly [IntervalUnit, number])[] = [
  ["day", DAY_MS],
  ["hour", 60 * MINUTE_MS],
  ["minute", MINUTE_MS],
];

function describeInterval(everyMs: number): string {
  const [unit, size] = INTERVAL_UNITS.find(([, unitMs]) => everyMs % unitMs === 0) ?? [
    "second" as const,
    1000,
  ];
  const count = Math.max(1, Math.round(everyMs / size));
  switch (unit) {
    case "day":
      return count === 1 ? "Every day" : `Every ${count} days`;
    case "hour":
      return count === 1 ? "Every hour" : `Every ${count} hours`;
    case "minute":
      return count === 1 ? "Every minute" : `Every ${count} min`;
    case "second":
      return count === 1 ? "Every second" : `Every ${count} sec`;
    default:
      return unit satisfies never;
  }
}

export function scheduleTimeZone(cadence: ScheduleCadence): string | null {
  return cadence.type === "cron" ? (cadence.timezone ?? "UTC") : null;
}

function canonicalTimeZone(timeZone: string): string {
  try {
    const zone = dateFormat("en-US", {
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

export function describeCadence(cadence: ScheduleCadence, locale?: string): string {
  return cadence.type === "every"
    ? describeInterval(cadence.everyMs)
    : describeCron(cadence.expression, locale).text;
}

export function cadenceSource(cadence: ScheduleCadence): string {
  return cadence.type === "every" ? formatDuration(cadence.everyMs) : cadence.expression;
}

export function describeRepeats(
  cadence: ScheduleCadence,
  locale?: string,
): { label: string; source: string | null; isRaw: boolean } {
  if (cadence.type === "every") {
    return { label: describeInterval(cadence.everyMs), source: null, isRaw: false };
  }
  const described = describeCron(cadence.expression, locale);
  return {
    label: described.text,
    source: cadenceSource(cadence),
    isRaw: described.isRaw,
  };
}

export function describeCadenceInZone(
  cadence: ScheduleCadence,
  context: Pick<TimeContext, "timeZone" | "locale">,
): string {
  if (cadence.type === "every") return describeInterval(cadence.everyMs);
  const { text, zoneSeparator } = describeCron(cadence.expression, context.locale);
  const foreign = foreignTimeZone(cadence, context);
  if (!foreign) return text;
  const zone = canonicalTimeZone(foreign);
  const city =
    zone.includes("/") && !zone.startsWith("Etc/") ? (zone.split("/").at(-1) ?? null) : null;
  return `${text}${zoneSeparator}${city ? `${formatTimeZone(city)} time` : zone}`;
}

export type CadencePreset = "hourly" | "daily" | "weekdays" | "custom";

export const CADENCE_PRESETS: readonly { id: CadencePreset; label: string }[] = [
  { id: "hourly", label: "Hourly" },
  { id: "daily", label: "Daily" },
  { id: "weekdays", label: "Weekdays" },
  { id: "custom", label: "Custom cron" },
];

const isRealDate = (month: number, day: number) => {
  const date = new Date(Date.UTC(2024, month - 1, day));
  return date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
};

export function validateCronExpression(expression: string): string | null {
  const fields = cronFields(expression);
  if (fields.length === 0) return "Enter when it runs.";
  if (fields.length !== 5) return "Use 5 fields: minute, hour, day, month, and weekday.";
  const parsed: number[][] = [];
  for (let i = 0; i < CRON_FIELDS.length; i++) {
    const spec = CRON_FIELDS[i];
    const field = fields[i];
    if (!spec || field === undefined) continue;
    const values = parseCronField(field, spec.min, spec.max);
    if (!values) return `Check the ${spec.name} field (${spec.min}-${spec.max}).`;
    parsed.push(values);
  }
  if (!fields[4]?.startsWith("*")) return null;
  const days = parsed[2] ?? [];
  const months = parsed[3] ?? [];
  const happens = months.some((month) => days.some((day) => isRealDate(month, day)));
  return happens ? null : "That day never comes in those months.";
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
  context: Pick<TimeContext, "timeZone" | "locale">,
): string | null {
  if (validateCronExpression(expression) !== null) return null;
  const normalized = normalizeCronExpression(expression);
  if (parseCronCadence(normalized).kind === "unsupported") return null;
  return describeCadenceInZone(
    { type: "cron", expression: normalized, timezone: timeZone },
    context,
  );
}

export function isValidTimeZone(timeZone: string): boolean {
  if (!timeZone) return false;
  try {
    dateFormat("en-US", { timeZone });
    return true;
  } catch {
    return false;
  }
}

export function listTimeZones(pinned: readonly string[]): string[] {
  const supported =
    typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [];
  return [...new Set([...pinned.filter(Boolean), "UTC", ...supported])];
}
