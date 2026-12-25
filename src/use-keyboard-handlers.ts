import { useCallback, useEffect, useRef, useState } from "react";

import {
  describeSlot,
  findFreeRange,
  resizeSlotEnd,
  shiftSlotDay,
  shiftSlotTime,
} from "./keyboard";
import { hhmmToMinutes, newTempAvailabilitySlotId } from "./utils";

import type { GridBounds } from "./keyboard";
import type { AvailabilitySlot, BlockedSlot, DayOfWeek } from "./types";

/** Default length of a slot created from the keyboard, in minutes. */
const DEFAULT_NEW_SLOT_MINUTES = 60;

interface UseKeyboardHandlersParams {
  readOnly: boolean;
  snapMinutes: number;
  bounds: GridBounds;
  disabledDays: ReadonlySet<DayOfWeek>;
  minSlotMinutes: number;
  maxSlotMinutes: number;
  orderedDays: DayOfWeek[];
  /** Formats a time for announcements, matching what is shown on screen. */
  formatTime: (minutes: number) => string;
  /** Resolves a day's display label, honouring `dayLabelFormat` and `locale`. */
  formatDayLabel: (day: DayOfWeek) => string;
  slots: AvailabilitySlot[];
  blockedSlots: BlockedSlot[];
  emitChange: (
    next: AvailabilitySlot[],
    editedIds: (number | string)[]
  ) => void;
  canPlaceRef: {
    current: (
      day: number,
      startM: number,
      endM: number,
      excludeId?: number | string
    ) => boolean;
  };
  daysGridRef: { current: HTMLDivElement | null };
}

/** Where focus should land once an edit has removed the focused element. */
interface FocusTarget {
  dayOfWeek: DayOfWeek;
  /** Focus the slot covering this minute, or the nearest one on the day. */
  minutes: number;
}

/**
 * Keyboard operation of the calendar.
 *
 * Deliberately *not* an ARIA grid. That role requires row/gridcell descendants
 * covering the whole surface — over a thousand cells at a ten-minute snap — and
 * would leave a screen-reader user traversing all of them to reach a handful of
 * slots. WCAG 2.1.1 asks that every function be reachable by keyboard, not that
 * this particular role be used, so slots and columns are exposed as ordinary
 * labelled controls with explicit shortcuts.
 *
 * Slots: arrows move, Shift+arrows resize, Delete/Backspace removes.
 * Day columns: Enter or Space creates a slot at the earliest free time.
 */
export function useAvailabilityCalendarKeyboard({
  readOnly,
  snapMinutes,
  bounds,
  disabledDays,
  minSlotMinutes,
  maxSlotMinutes,
  orderedDays,
  formatTime,
  formatDayLabel,
  slots,
  blockedSlots,
  emitChange,
  canPlaceRef,
  daysGridRef,
}: UseKeyboardHandlersParams) {
  // Announced politely so a screen reader reports the result of each edit;
  // without it, keyboard changes are completely silent.
  //
  // The counter matters: setting the same string twice bails out of the
  // re-render, the DOM text never changes, and aria-live stays quiet. Holding
  // an arrow key against a blocked slot would then announce once and go silent,
  // which is indistinguishable from the app hanging. A zero-width space,
  // toggled on each message, keeps the text technically different without
  // being spoken.
  const [announced, setAnnounced] = useState({ text: "", n: 0 });
  const setAnnouncement = useCallback(
    (text: string) => setAnnounced((prev) => ({ text, n: prev.n + 1 })),
    []
  );
  const announcement = announced.text + (announced.n % 2 === 0 ? "" : "\u200B");

  /** Formats a range the way the calendar displays it, not as raw HH:mm. */
  const describeRange = useCallback(
    (startTime: string, endTime: string) =>
      `${formatTime(hhmmToMinutes(startTime))} to ${formatTime(
        hhmmToMinutes(endTime)
      )}`,
    [formatTime]
  );

  const commit = useCallback(
    (
      next: AvailabilitySlot[],
      editedIds: (number | string)[],
      message: string
    ) => {
      emitChange(next, editedIds);
      setAnnouncement(message);
    },
    [emitChange, setAnnouncement]
  );

  // Changing a slot's day mounts it in another column, and removing or merging
  // it unmounts it, all of which drop focus to the body. Without this a
  // keyboard user would have to tab back in after every such edit.
  const focusTargetRef = useRef<FocusTarget | null>(null);
  useEffect(() => {
    const target = focusTargetRef.current;
    focusTargetRef.current = null;
    if (!target) return;
    const focused = document.activeElement;
    if (focused && focused !== document.body) return;

    const column = daysGridRef.current?.querySelectorAll<HTMLElement>(
      "[data-day-column-body]"
    )[orderedDays.indexOf(target.dayOfWeek)];
    if (!column) return;

    let nearest: HTMLElement | null = null;
    let nearestDistance = Number.POSITIVE_INFINITY;
    for (const el of column.querySelectorAll<HTMLElement>(
      "[data-availability-block]"
    )) {
      const start = Number(el.dataset.startMinutes);
      const end = Number(el.dataset.endMinutes);
      const distance = Math.max(
        start - target.minutes,
        target.minutes - end,
        0
      );
      if (distance < nearestDistance) {
        nearest = el;
        nearestDistance = distance;
      }
    }
    (nearest ?? column.querySelector<HTMLElement>("[data-add-slot]"))?.focus();
  }, [slots, orderedDays, daysGridRef]);

  const removeSlot = useCallback(
    (slot: AvailabilitySlot, restoreFocus: boolean) => {
      if (readOnly) return;
      if (restoreFocus) {
        focusTargetRef.current = {
          dayOfWeek: slot.dayOfWeek,
          minutes: hhmmToMinutes(slot.startTime),
        };
      }
      commit(
        slots.filter((s) => s.id !== slot.id),
        [],
        "Slot removed"
      );
    },
    [readOnly, slots, commit]
  );

  /** Applies a proposed change to one slot, if it fits. */
  const applyToSlot = useCallback(
    (
      slot: AvailabilitySlot,
      patch: Partial<AvailabilitySlot>,
      message: string
    ) => {
      const candidate = { ...slot, ...patch };
      const start = hhmmToMinutes(candidate.startTime);
      const end = hhmmToMinutes(candidate.endTime);
      if (!canPlaceRef.current(candidate.dayOfWeek, start, end, slot.id)) {
        setAnnouncement("Blocked — no room there");
        return;
      }
      focusTargetRef.current = {
        dayOfWeek: candidate.dayOfWeek,
        minutes: start,
      };
      commit(
        slots.map((s) => (s.id === slot.id ? candidate : s)),
        [slot.id],
        message
      );
    },
    [slots, canPlaceRef, commit, setAnnouncement]
  );

  /**
   * Handles a keypress on a focused slot.
   * @returns whether the key was consumed, so the caller can preventDefault.
   */
  const handleSlotKeyDown = useCallback(
    (slot: AvailabilitySlot, e: React.KeyboardEvent): boolean => {
      if (readOnly) return false;
      // Keys pressed in a control inside the slot, such as an input from
      // `renderSlot`, belong to that control.
      if (e.target !== e.currentTarget) return false;
      // Leave browser and OS shortcuts alone, such as Alt+Left to go back.
      if (e.ctrlKey || e.metaKey || e.altKey) return false;

      switch (e.key) {
        case "ArrowUp":
        case "ArrowDown": {
          const dir = e.key === "ArrowDown" ? 1 : -1;
          if (e.shiftKey) {
            const next = resizeSlotEnd(slot, dir * snapMinutes, snapMinutes, {
              ...bounds,
              minSlotMinutes,
              maxSlotMinutes,
            });
            if (!next) return true;
            applyToSlot(
              slot,
              next,
              `Resized to ${describeRange(next.startTime, next.endTime)}`
            );
          } else {
            const next = shiftSlotTime(slot, dir * snapMinutes, bounds);
            if (!next) return true;
            applyToSlot(
              slot,
              next,
              `Moved to ${describeRange(next.startTime, next.endTime)}`
            );
          }
          return true;
        }
        case "ArrowLeft":
        case "ArrowRight": {
          // The arrow should move the slot the way it points, and columns run
          // the other way on right-to-left pages.
          const rtl = getComputedStyle(e.currentTarget).direction === "rtl";
          const dir = (e.key === "ArrowRight") === rtl ? -1 : 1;
          const day = shiftSlotDay(slot, dir, orderedDays);
          if (day === null) return true;
          applyToSlot(
            slot,
            { dayOfWeek: day },
            `Moved to ${formatDayLabel(day)}`
          );
          return true;
        }
        case "Delete":
        case "Backspace": {
          removeSlot(slot, true);
          return true;
        }
        default:
          return false;
      }
    },
    [
      readOnly,
      snapMinutes,
      bounds,
      minSlotMinutes,
      maxSlotMinutes,
      orderedDays,
      applyToSlot,
      removeSlot,
      describeRange,
      formatDayLabel,
    ]
  );

  /**
   * Adds a slot at the earliest free time on a day.
   *
   * Exposed as a plain action rather than a key handler because it is now
   * driven by a real button. The column itself must not be interactive: it
   * contains the slot buttons, and nesting interactive controls confuses
   * screen readers and keyboard focus.
   */
  const addSlotToDay = useCallback(
    (dayOfWeek: DayOfWeek): void => {
      if (readOnly) return;
      if (disabledDays.has(dayOfWeek)) {
        setAnnouncement(`${formatDayLabel(dayOfWeek)} is not available`);
        return;
      }

      const occupied = [
        ...slots.filter((s) => s.dayOfWeek === dayOfWeek),
        ...blockedSlots.filter((b) => b.dayOfWeek === dayOfWeek),
      ].map((s) => ({
        start: hhmmToMinutes(s.startTime),
        end: hhmmToMinutes(s.endTime),
      }));

      const duration = Math.min(
        Math.max(DEFAULT_NEW_SLOT_MINUTES, minSlotMinutes),
        maxSlotMinutes,
        bounds.endMinutes - bounds.startMinutes
      );
      const range = findFreeRange(duration, snapMinutes, bounds, occupied);
      if (!range) {
        setAnnouncement(`No free time on ${formatDayLabel(dayOfWeek)}`);
        return;
      }

      const id = newTempAvailabilitySlotId();
      commit(
        [...slots, { id, dayOfWeek, ...range }],
        [id],
        `Slot added. ${describeSlot(
          formatDayLabel(dayOfWeek),
          formatTime(hhmmToMinutes(range.startTime)),
          formatTime(hhmmToMinutes(range.endTime))
        )}`
      );
    },
    [
      readOnly,
      slots,
      blockedSlots,
      snapMinutes,
      bounds,
      disabledDays,
      minSlotMinutes,
      maxSlotMinutes,
      commit,
      setAnnouncement,
      formatTime,
      formatDayLabel,
    ]
  );

  return { handleSlotKeyDown, addSlotToDay, removeSlot, announcement };
}
