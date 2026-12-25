import type { AvailabilitySlot, DayOfWeek, SlotChanges } from "./types";
import { DAY_END_MINUTES, DAY_START_MINUTES } from "./constants";

/** Generates a unique temporary ID for a newly created availability slot. */
export function newTempAvailabilitySlotId(): string {
  const c = globalThis.crypto;
  if (c !== undefined && typeof c.randomUUID === "function") {
    return `temp-${c.randomUUID()}`;
  }
  if (c !== undefined && typeof c.getRandomValues === "function") {
    const bytes = new Uint8Array(16);
    c.getRandomValues(bytes);
    return `temp-${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
  }
  return `temp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

/**
 * Determines which day-of-week column a pointer X position falls on.
 * @param clientX - Pointer clientX coordinate.
 * @param daysGridEl - The days grid DOM element.
 * @param orderedDays - Days array ordered by `startDay` setting.
 * @returns The `DayOfWeek` corresponding to the column under the pointer.
 */
export function dayIndexFromClientX(
  clientX: number,
  daysGridEl: HTMLElement,
  orderedDays: DayOfWeek[]
): DayOfWeek {
  // Hit-test the real columns rather than dividing the grid width by seven.
  // Below the 768px breakpoint the columns are pinned to a fixed width while
  // the grid element still stretches to fill its parent, so the two disagree
  // and uniform arithmetic maps a pointer to the wrong day.
  const cols = daysGridEl.querySelectorAll<HTMLElement>(
    "[data-day-column-body]"
  );
  if (cols.length === orderedDays.length) {
    const rects = Array.from(cols, (col) => col.getBoundingClientRect());
    // Right-to-left pages lay the columns out in reverse.
    const reversed = rects[0].left > rects[rects.length - 1].left;
    for (let i = 0; i < rects.length; i++) {
      // The last column absorbs anything past its far edge, and the first
      // absorbs anything before it, so the pointer always resolves to a day.
      if (reversed ? clientX >= rects[i].left : clientX < rects[i].right)
        return orderedDays[i];
    }
    return orderedDays[orderedDays.length - 1];
  }

  // Fallback for when the columns are not mounted (e.g. mid-teardown).
  const r = daysGridEl.getBoundingClientRect();
  const x = Math.max(0, Math.min(r.width - Number.EPSILON, clientX - r.left));
  return orderedDays[Math.min(6, Math.floor(x / (r.width / 7)))];
}

/**
 * Clamps the move-ghost position so it stays within the visible grid area.
 * @returns Clamped `{ left, top }` in viewport coordinates.
 */
export function clampGhostToGridArea(
  clientX: number,
  clientY: number,
  grabOffsetX: number,
  grabOffsetY: number,
  widthPx: number,
  heightPx: number,
  container: DOMRectReadOnly,
  daysGrid: DOMRectReadOnly,
  headerRowPx: number
): { left: number; top: number } {
  const left = clientX - grabOffsetX;
  const top = clientY - grabOffsetY;
  const stickyHeaderBottom = container.top + headerRowPx;
  const minL = Math.max(container.left, daysGrid.left);
  const maxL = Math.min(container.right - widthPx, daysGrid.right - widthPx);
  const minT = Math.max(container.top, daysGrid.top, stickyHeaderBottom);
  const maxT = Math.min(
    container.bottom - heightPx,
    daysGrid.bottom - heightPx
  );
  return {
    left: Math.max(minL, Math.min(maxL, left)),
    top: Math.max(minT, Math.min(maxT, top)),
  };
}

/**
 * Converts a time string in "HH:mm" format to total minutes since midnight.
 *
 * Malformed input yields `0` rather than `NaN`, and the result is clamped to
 * the grid range, so a bad value from a consumer can never propagate into
 * layout math as `NaN` or an out-of-range pixel offset.
 *
 * @param hhmm - Time string, e.g. "09:30".
 */
export function hhmmToMinutes(hhmm: string): number {
  const [rawH, rawM] = hhmm.trim().slice(0, 5).split(":");
  // Destructuring defaults only fire on `undefined`, so parse defensively:
  // Number("abc") is NaN, which would otherwise flow straight into CSS.
  const h = Number(rawH);
  const m = Number(rawM);
  const total =
    (Number.isFinite(h) ? h : 0) * 60 + (Number.isFinite(m) ? m : 0);
  if (!Number.isFinite(total)) return 0;
  return Math.max(DAY_START_MINUTES, Math.min(DAY_END_MINUTES, total));
}

/**
 * Converts total minutes since midnight to an "HH:mm" string.
 * Capped at 24:00 (1440 minutes).
 * @param total - Minutes since midnight.
 */
export function minutesToHHmm(total: number): string {
  const capped = Math.min(total, 24 * 60);
  const h = Math.floor(capped / 60);
  const m = capped % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

/**
 * Snaps a minute value down to the nearest snap increment.
 * @param m - Minutes since midnight.
 * @param snap - Snap increment in minutes (e.g. 10, 30, 60).
 */
export function snapMinutesDown(
  m: number,
  snap: number,
  originMinutes: number = DAY_START_MINUTES
): number {
  const rel = m - originMinutes;
  const snapped = Math.floor(rel / snap) * snap;
  return originMinutes + snapped;
}

/**
 * Converts minutes since midnight into a vertical pixel offset from the top of
 * the grid.
 *
 * Deliberately proportional rather than snapped to a row index: slots supplied
 * by a consumer need not align to `snapMinutes` (a 09:15 start with a 30-minute
 * snap is perfectly ordinary), and rounding to the nearest row would render
 * them at the wrong time and the wrong height.
 *
 * @param minutes - Minutes since midnight.
 * @param snapMinutes - Snap increment, i.e. the number of minutes one row spans.
 * @param rowHeightPx - Height of a single row in pixels.
 */
export function minutesToOffsetPx(
  minutes: number,
  snapMinutes: number,
  rowHeightPx: number,
  gridStartMinutes: number = DAY_START_MINUTES
): number {
  return ((minutes - gridStartMinutes) / snapMinutes) * rowHeightPx;
}

/**
 * Formats minutes since midnight into a display string.
 * Note: 1440 (24*60) is rendered as "24:00" in 24h format to represent
 * end-of-day, since slots can span until midnight.
 * @param minutes - Minutes since midnight.
 * @param timeFormat - Display format: "12" for 12-hour, "24" for 24-hour.
 */
export function formatClock(
  minutes: number,
  timeFormat: "12" | "24"
): { primary: string } {
  if (minutes >= 24 * 60) {
    if (timeFormat === "24") {
      return { primary: "24:00" };
    }
    return { primary: "12:00 AM" };
  }
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (timeFormat === "24") {
    return {
      primary: `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`,
    };
  }
  const period = h >= 12 ? "PM" : "AM";
  const hour12 = h % 12 || 12;
  return {
    primary: `${hour12}:${String(m).padStart(2, "0")} ${period}`,
  };
}

/**
 * A Sunday, used as the anchor for weekday-name lookups.
 * Constructed from local date parts so day arithmetic stays calendar-based.
 */
const WEEKDAY_ANCHOR_SUNDAY = { year: 2024, month: 0, day: 7 } as const;

/** Cache of Intl formatters — constructing one per call is measurably slow. */
const dayNameFormatters = new Map<string, Intl.DateTimeFormat>();
const clockFormatters = new Map<string, Intl.DateTimeFormat>();

/**
 * Returns a locale-aware weekday name.
 *
 * The date is built by adding to the *day component* rather than by adding
 * milliseconds: a raw 24h offset crosses DST boundaries incorrectly in zones
 * that shift during the anchor week, which would yield the wrong weekday.
 *
 * @param dayOfWeek - Day of week (0 = Sunday).
 * @param locale - BCP 47 language tag, e.g. "de-DE".
 * @param format - "short" (e.g. "Sun") or "long" (e.g. "Sunday").
 */
export function getIntlDayName(
  dayOfWeek: DayOfWeek,
  locale: string,
  format: "short" | "long" = "short"
): string {
  const key = `${locale}\u0000${format}`;
  let fmt = dayNameFormatters.get(key);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat(locale, { weekday: format });
    dayNameFormatters.set(key, fmt);
  }
  const { year, month, day } = WEEKDAY_ANCHOR_SUNDAY;
  return fmt.format(new Date(year, month, day + dayOfWeek));
}

/**
 * Locale-aware variant of {@link formatClock}.
 *
 * For 24-hour display it pins `hourCycle: "h23"` rather than `hour12: false`,
 * because some locales render midnight as "24:00" under the latter.
 *
 * @param minutes - Minutes since midnight.
 * @param timeFormat - "12" or "24".
 * @param locale - BCP 47 language tag.
 */
export function formatClockIntl(
  minutes: number,
  timeFormat: "12" | "24",
  locale: string
): { primary: string } {
  // End-of-day is a grid convention, not a clock reading — keep it verbatim so
  // it matches the non-Intl path.
  if (minutes >= DAY_END_MINUTES) {
    return formatClock(minutes, timeFormat);
  }

  const key = `${locale}\u0000${timeFormat}`;
  let fmt = clockFormatters.get(key);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat(
      locale,
      timeFormat === "12"
        ? { hour: "numeric", minute: "2-digit", hour12: true }
        : { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }
    );
    clockFormatters.set(key, fmt);
  }

  const { year, month, day } = WEEKDAY_ANCHOR_SUNDAY;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return { primary: fmt.format(new Date(year, month, day, h, m)) };
}

/**
 * Formats a duration for display: "45m", "1.5h", "1h 15m".
 *
 * Decimals are used for half hours only. Rounding anything else to a tenth of
 * an hour misstates it, showing 15 minutes as "0.3h".
 * @param durationMinutes - Duration in minutes.
 */
export function formatDurationLabel(durationMinutes: number): string {
  if (durationMinutes % 30 === 0) return `${durationMinutes / 60}h`;
  const hours = Math.floor(durationMinutes / 60);
  const minutes = Math.round(durationMinutes % 60);
  return hours > 0 ? `${hours}h ${minutes}m` : `${minutes}m`;
}

/**
 * Returns every day in the inclusive span between two days, in display order.
 *
 * Works in `orderedDays` index space rather than raw day numbers, so a week
 * starting on Monday spans Fri->Sun as three columns rather than wrapping.
 * Handles dragging in either direction.
 *
 * @param startDay - Day the gesture began on.
 * @param endDay - Day the pointer is currently over.
 * @param orderedDays - Days in display order.
 */
export function daysBetween(
  startDay: DayOfWeek,
  endDay: DayOfWeek,
  orderedDays: DayOfWeek[]
): DayOfWeek[] {
  const a = orderedDays.indexOf(startDay);
  const b = orderedDays.indexOf(endDay);
  // A day outside the ordered set would otherwise slice from -1.
  if (a === -1 || b === -1) return a === -1 ? [] : [startDay];
  return orderedDays.slice(Math.min(a, b), Math.max(a, b) + 1);
}

/**
 * Checks whether two time ranges overlap.
 * @param a - First range with `start` and `end` in minutes.
 * @param b - Second range with `start` and `end` in minutes.
 */
export function overlaps(
  a: { start: number; end: number },
  b: { start: number; end: number }
): boolean {
  return a.start < b.end && b.start < a.end;
}

/**
 * Describes what one edit did, so a consumer does not have to diff the array.
 *
 * A merge shows up as an update plus a removal: the surviving slot's range
 * grows, and the id it absorbed disappears.
 */
export function diffSlots(
  previous: AvailabilitySlot[],
  next: AvailabilitySlot[]
): SlotChanges {
  const before = new Map(previous.map((s) => [s.id, s]));
  const after = new Map(next.map((s) => [s.id, s]));

  const created: AvailabilitySlot[] = [];
  const updated: AvailabilitySlot[] = [];
  for (const slot of next) {
    const prior = before.get(slot.id);
    if (!prior) {
      created.push(slot);
    } else if (!sameSlot(prior, slot)) {
      updated.push(slot);
    }
  }

  const removed: (number | string)[] = [];
  for (const slot of previous) {
    if (!after.has(slot.id)) removed.push(slot.id);
  }

  return { created, updated, removed };
}

/** Shallow equality over every own key, so custom fields count as changes. */
function sameSlot(a: AvailabilitySlot, b: AvailabilitySlot): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const key of keys) {
    if (a[key as keyof AvailabilitySlot] !== b[key as keyof AvailabilitySlot]) {
      return false;
    }
  }
  return true;
}

/**
 * Merges each edited slot with the slots it now touches or overlaps on its day.
 *
 * Only edited slots are considered, so an edit never rewrites slots elsewhere,
 * including ones the user cannot see or change. A merge that would exceed
 * `maxMinutes` is skipped and the slots stay side by side.
 *
 * The merged slot keeps the fields and id of whichever started earliest.
 * Untouched slots keep their identity and order.
 */
export function mergeAdjacentSlots(
  slots: AvailabilitySlot[],
  editedIds: Iterable<number | string>,
  maxMinutes: number = Number.POSITIVE_INFINITY
): AvailabilitySlot[] {
  let result = slots;

  for (const id of editedIds) {
    // Absent if an earlier edited slot has already absorbed this one.
    let current = result.find((s) => s.id === id);
    while (current) {
      const slot: AvailabilitySlot = current;
      const start = hhmmToMinutes(slot.startTime);
      const end = hhmmToMinutes(slot.endTime);

      const neighbour = result.find((s) => {
        if (s === slot || s.dayOfWeek !== slot.dayOfWeek) return false;
        const sStart = hhmmToMinutes(s.startTime);
        const sEnd = hhmmToMinutes(s.endTime);
        if (sStart > end || start > sEnd) return false;
        return Math.max(end, sEnd) - Math.min(start, sStart) <= maxMinutes;
      });
      if (!neighbour) break;

      const nStart = hhmmToMinutes(neighbour.startTime);
      const nEnd = hhmmToMinutes(neighbour.endTime);
      const [first, second] =
        nStart < start ? [neighbour, slot] : [slot, neighbour];
      const merged: AvailabilitySlot = {
        ...first,
        startTime: minutesToHHmm(Math.min(start, nStart)),
        endTime: minutesToHHmm(Math.max(end, nEnd)),
      };
      result = result
        .filter((s) => s !== second)
        .map((s) => (s === first ? merged : s));
      current = merged;
    }
  }
  return result;
}
