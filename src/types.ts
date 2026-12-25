import type { CSSProperties, ReactNode } from "react";

/** Days of the week: 0 = Sunday, 1 = Monday, ..., 6 = Saturday */
export type DayOfWeek = 0 | 1 | 2 | 3 | 4 | 5 | 6;

/** Supported grid increments, in minutes. */
export type SnapMinutes = 10 | 15 | 30 | 60;

export interface AvailabilitySlot {
  id: number | string;
  dayOfWeek: DayOfWeek;
  /** Start time in "HH:mm" format (24-hour) */
  startTime: string;
  /** End time in "HH:mm" format (24-hour) */
  endTime: string;
  /**
   * Optional per-slot background colour (any CSS colour value). Overrides
   * `theme.slotBackground` for this slot only, and follows the slot into the
   * drag ghost.
   */
  color?: string;
}

export interface BlockedSlot {
  dayOfWeek: DayOfWeek;
  /** Start time in "HH:mm" format (24-hour) */
  startTime: string;
  /** End time in "HH:mm" format (24-hour) */
  endTime: string;
  label: string;
}

/**
 * What a single edit did, handed to `onSlotsChange` alongside the new array.
 *
 * Lets a consumer issue targeted writes instead of re-saving the week. Note
 * that a merge appears as an update plus a removal, because the surviving slot
 * grows and the absorbed id ceases to exist.
 */
export interface SlotChanges {
  /** Slots present now that were not there before. */
  created: AvailabilitySlot[];
  /** Slots whose id existed before but whose fields changed. */
  updated: AvailabilitySlot[];
  /** Ids that no longer exist, whether removed outright or merged away. */
  removed: (number | string)[];
}

/** Info passed to custom slot renderers */
export interface SlotRenderInfo {
  startLabel: string;
  endLabel: string;
  durationLabel: string;
  isCompact: boolean;
}

/** Theme object for visual customization */
export interface CalendarTheme {
  /** Background of the calendar body/grid */
  calendarBackground?: string;
  /** Border color for grid, cells, slots */
  borderColor?: string;

  /** Weekday header row background */
  headerBackground?: string;
  /** Weekday header text color */
  headerTextColor?: string;

  /** Time label text color (left column) */
  timeLabelColor?: string;

  /** Grid line color */
  gridLineColor?: string;

  /** Availability slot background */
  slotBackground?: string;
  /** Availability slot text color */
  slotTextColor?: string;
  /** Availability slot border color */
  slotBorderColor?: string;

  /** Blocked slot background (behind stripes) */
  blockedBackground?: string;
  /** Blocked slot text color */
  blockedTextColor?: string;
  /** Blocked slot border color */
  blockedBorderColor?: string;
  /** Blocked slot stripe color */
  blockedStripeColor?: string;

  /** Stripe colour for disabled days */
  disabledStripeColor?: string;

  /** Create-preview (drag-to-create) background */
  previewBackground?: string;
  /** Create-preview border color */
  previewBorderColor?: string;
}

/** Class name overrides for individual calendar parts */
export interface CalendarClassNames {
  /** Root wrapper */
  root?: string;
  /** Outer grid container (border, rounded) */
  gridContainer?: string;
  /** Weekday header row */
  header?: string;
  /** Individual weekday header cell */
  headerCell?: string;
  /** Time label text (left column) */
  timeLabel?: string;
  /** Individual day column */
  dayColumn?: string;
  /** Availability slot block */
  slot?: string;
  /** Slot remove (X) button */
  slotRemoveButton?: string;
  /** Blocked slot block */
  blockedSlot?: string;
  /** Drag-to-create preview */
  createPreview?: string;
  /** Move ghost (floating slot while dragging) */
  moveGhost?: string;
  /** Hour grid line */
  hourLine?: string;
  /** Sub-hour (snap) grid line */
  subHourLine?: string;
}

export interface AvailabilityCalendarProps {
  /**
   * The availability to display. The calendar is fully controlled: it renders
   * exactly what it is given and never holds its own copy, so this must be
   * updated from {@link AvailabilityCalendarProps.onSlotsChange} for edits to
   * appear.
   */
  slots: AvailabilitySlot[];
  /**
   * Called with the complete next set of slots whenever one is created, moved,
   * resized or removed. Store the value and pass it back as `slots`. A drag
   * reports once, when it is released.
   *
   * **An edited slot is merged with any it touches or overlaps**, unless that
   * would exceed `maxSlotMinutes`, and a merge keeps the fields —
   * including the `id` — of the slot that starts earliest. So dragging a slot
   * until it meets its neighbour returns *one* slot where there were two, and
   * the later slot's id is gone. If you key database rows off these ids, treat
   * the array as a fresh statement of availability rather than a diff.
   *
   * A slot running to midnight ends at `"24:00"`. See `toStorageSlots` if your
   * storage rejects hour 24.
   *
   * The second argument describes what the edit did, so you can issue targeted
   * writes instead of re-saving the week. Ignore it and the callback behaves
   * exactly as before.
   *
   * @example
   * onSlotsChange={(next, { created, updated, removed }) => {
   *   setSlots(next);
   *   created.forEach((s) => api.post("/slots", s));
   *   updated.forEach((s) => api.patch(`/slots/${s.id}`, s));
   *   removed.forEach((id) => api.delete(`/slots/${id}`));
   * }}
   */
  onSlotsChange: (next: AvailabilitySlot[], changes: SlotChanges) => void;
  /** Non-interactive busy ranges, drawn behind the slots with a striped fill. */
  blockedSlots?: BlockedSlot[];
  /**
   * Size of one grid row in minutes, and therefore the increment every drag,
   * resize and keyboard step snaps to. Also the shortest slot the grid can
   * represent.
   */
  snapMinutes: SnapMinutes;
  /**
   * Height of one grid row in pixels (default: 24). A row spans `snapMinutes`,
   * so an hour is `rowHeight * 60 / snapMinutes` pixels tall.
   *
   * Lower it to fit a long day into less space without giving up a fine snap:
   * `snapMinutes={15} rowHeight={8}` shows 24 hours in 768px. Time labels need
   * about 16px per hour to stay clear of each other, and very short rows are
   * harder to hit precisely with a finger.
   *
   * Must be a positive number; anything else falls back to the default.
   */
  rowHeight?: number;
  /**
   * Clock format for the time gutter, slot labels and screen-reader
   * announcements. Combine with `locale` for locale-aware formatting.
   */
  timeFormat: "12" | "24";
  readOnly?: boolean;

  /** Which day starts the week (default: 0 = Sunday) */
  startDay?: DayOfWeek;
  /** Day label format: "short" = Sun, "long" = Sunday, or a custom function */
  dayLabelFormat?: "short" | "long" | ((day: DayOfWeek) => string);
  /** Style for snap-increment grid lines (default: "dashed") */
  gridLineStyle?: "solid" | "dashed" | "dotted";
  /**
   * First hour shown on the grid, 0-23 (default: 0).
   *
   * Narrowing the range only changes what is rendered and where slots may be
   * dragged; slots outside it stay in your data untouched, and are clipped
   * rather than moved.
   */
  startHour?: number;
  /**
   * Last hour shown on the grid, 1-24 and greater than `startHour`
   * (default: 24). `24` means end of day.
   */
  endHour?: number;
  /**
   * Days that cannot be edited, e.g. `[0, 6]` for weekends.
   *
   * Presentational and behavioural, not destructive: existing slots on a
   * disabled day still render, they simply cannot be created, moved, resized
   * or removed. Your data is never rewritten.
   */
  disabledDays?: DayOfWeek[];
  /**
   * Shortest slot that may be created or resized to, in minutes.
   * Defaults to `snapMinutes`, the smallest the grid can represent.
   *
   * A drag shorter than this is grown to meet it where there is room, rather
   * than being discarded.
   */
  minSlotMinutes?: number;
  /**
   * Longest slot that may be created or resized to, in minutes.
   * Unlimited by default.
   *
   * A drag longer than this is trimmed to it, so an over-long gesture still
   * produces a slot instead of nothing.
   */
  maxSlotMinutes?: number;

  /**
   * Allow a single drag-to-create gesture to span several day columns,
   * creating the same time range on each day it covers.
   *
   * Opt-in (default `false`): with it enabled a diagonal drag creates slots on
   * multiple days, which would otherwise be a surprising change for existing
   * users, since horizontal movement during a create is currently ignored.
   */
  multiDayCreate?: boolean;
  /**
   * BCP 47 locale tag (e.g. "de-DE") for day names and time labels.
   * When omitted, built-in English labels and formatting are used.
   * A custom `dayLabelFormat` function still takes precedence.
   */
  locale?: string;

  /** Theme overrides for colors */
  theme?: CalendarTheme;
  /** Class name overrides for individual parts (great for Tailwind) */
  classNames?: CalendarClassNames;

  /**
   * Tooltip text for an availability slot.
   *
   * A slot at a small snap increment can be only a couple of rows tall, where
   * its own labels are unreadable, so one is shown by default: the day, the
   * time range and the duration. Return your own string to replace it, or
   * `null` to suppress it.
   *
   * Rendered as a native `title`, so there is no positioning logic, no extra
   * dependency, and it works the way users already expect.
   *
   * @example
   * slotTooltip={(slot, info) => `${info.startLabel}–${info.endLabel} (${slot.id})`}
   */
  slotTooltip?: (slot: AvailabilitySlot, info: SlotRenderInfo) => string | null;
  /**
   * Tooltip text for a blocked slot. Defaults to its label and time range,
   * which matters because long labels are truncated. Return `null` to suppress.
   */
  blockedSlotTooltip?: (slot: BlockedSlot) => string | null;

  /** Custom render for availability slot content. Return ReactNode to replace default UI. */
  renderSlot?: (slot: AvailabilitySlot, info: SlotRenderInfo) => ReactNode;
  /** Custom render for blocked slot content. Return ReactNode to replace default UI. */
  renderBlockedSlot?: (slot: BlockedSlot) => ReactNode;

  /**
   * Fired when a slot is activated without being dragged.
   *
   * - For pointer interactions: the slot pointerdown→pointerup with under
   *   4px of movement; `event` is the native pointerup `PointerEvent`.
   * - For keyboard interactions: Enter or Space on a focused slot;
   *   `event` is the native `KeyboardEvent`.
   *
   * Useful for opening detail modals or secondary actions. Also fires
   * in `readOnly` mode so consumers can still respond to activation.
   */
  onSlotClick?: (
    slot: AvailabilitySlot,
    event: PointerEvent | KeyboardEvent
  ) => void;

  /** Additional CSS class name(s) for the root element */
  className?: string;
  /** Inline styles for the root element */
  style?: CSSProperties;
}

export type CreateDrag = {
  kind: "create";
  /** The day the gesture started on. */
  dayOfWeek: DayOfWeek;
  /**
   * The day the pointer is currently over. Equals `dayOfWeek` unless
   * `multiDayCreate` is enabled and the pointer has moved across columns.
   */
  currentDayOfWeek: DayOfWeek;
  startRow: number;
  currentRow: number;
  pointerId: number;
  columnEl: HTMLElement;
};

export type ResizeDrag = {
  kind: "resize";
  slotId: number | string;
  edge: "start" | "end";
  /** The range the slot would take if released now. */
  startTime: string;
  endTime: string;
  dayOfWeek: DayOfWeek;
  pointerId: number;
  columnEl: HTMLElement;
};

export type MoveDrag = {
  kind: "move";
  slotId: number | string;
  dayOfWeek: DayOfWeek;
  pointerId: number;
  columnEl: HTMLElement;
  initialStartM: number;
  initialEndM: number;
  grabOffsetX: number;
  grabOffsetY: number;
  widthPx: number;
  heightPx: number;
  /** Theme values read from the slot, for the ghost rendered outside the root. */
  ghostStyle: CSSProperties;
};
