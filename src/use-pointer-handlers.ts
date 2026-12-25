import { useCallback, useEffect, useRef, useState } from "react";

import type { CSSProperties } from "react";

import type {
  AvailabilitySlot,
  DayOfWeek,
  CreateDrag,
  MoveDrag,
  ResizeDrag,
} from "./types";

import { startPointerGesture, trackPointerGesture } from "./pointer-gesture";
import { useLatestRef } from "./use-latest-ref";
import {
  dayIndexFromClientX,
  daysBetween,
  hhmmToMinutes,
  minutesToHHmm,
  newTempAvailabilitySlotId,
} from "./utils";

/** Pointer displacement below which a slot pointerdown→up is treated as a click. */
const CLICK_MOVEMENT_THRESHOLD_PX = 4;

/** Controls a consumer might render inside a slot, which must stay usable. */
const INTERACTIVE_CONTENT =
  "button, a[href], input, select, textarea, [contenteditable]";

/**
 * Reads the theme off a slot for its drag ghost.
 *
 * The ghost is portaled to `document.body`, outside the element the theme's
 * custom properties are set on, so it would otherwise fall back to defaults.
 */
function readGhostStyle(slotEl: HTMLElement): CSSProperties {
  const computed = getComputedStyle(slotEl);
  const style: Record<string, string> = { fontFamily: computed.fontFamily };
  for (const name of [
    "--ac-accent",
    "--ac-accent-fg",
    "--ac-border",
    "--ac-slot-border",
    "--ac-shadow",
  ]) {
    const value = computed.getPropertyValue(name);
    if (value) style[name] = value;
  }
  return style as CSSProperties;
}

/** Whether the pointer has travelled too far for the press to be a click. */
function movedBeyondClick(from: { x: number; y: number }, to: PointerEvent) {
  const dx = to.clientX - from.x;
  const dy = to.clientY - from.y;
  return dx * dx + dy * dy > CLICK_MOVEMENT_THRESHOLD_PX ** 2;
}

/** Parameters for the pointer handlers hook. */
interface UseAvailabilityCalendarPointerHandlersParams {
  readOnly: boolean;
  multiDayCreate: boolean;
  /** Visible window, in minutes since midnight. */
  startMinutes: number;
  endMinutes: number;
  disabledDays: ReadonlySet<DayOfWeek>;
  minSlotMinutes: number;
  maxSlotMinutes: number;
  rowHeight: number;
  totalRows: number;
  orderedDays: DayOfWeek[];
  rowToMinutes: (rowIndex: number) => number;
  clientYToRow: (clientY: number, columnEl: HTMLElement) => number;
  /** Reports an edit, naming the slots it changed directly. */
  emitChange: (
    next: AvailabilitySlot[],
    editedIds: (number | string)[]
  ) => void;
  onSlotClick?: (
    slot: AvailabilitySlot,
    event: PointerEvent | KeyboardEvent
  ) => void;
  slotsRef: { current: AvailabilitySlot[] };
  canPlaceRef: {
    current: (
      day: number,
      startM: number,
      endM: number,
      excludeId?: number | string
    ) => boolean;
  };
}

/**
 * Hook that manages all pointer interactions: drag-to-create, resize, and move.
 * Handles pointer capture, touch scroll locking, and RAF-throttled ghost positioning.
 *
 * On touch, each of these starts after a short hold so that a swipe scrolls the
 * calendar. See `startPointerGesture`.
 */
export function useAvailabilityCalendarPointerHandlers({
  readOnly,
  multiDayCreate,
  startMinutes,
  endMinutes,
  disabledDays,
  minSlotMinutes,
  maxSlotMinutes,
  rowHeight,
  totalRows,
  orderedDays,
  rowToMinutes,
  clientYToRow,
  emitChange,
  onSlotClick,
  slotsRef,
  canPlaceRef,
}: UseAvailabilityCalendarPointerHandlersParams) {
  const [drag, setDrag] = useState<CreateDrag | ResizeDrag | MoveDrag | null>(
    null
  );

  const [movePointerWorld, setMovePointerWorld] = useState<{
    x: number;
    y: number;
  } | null>(null);

  const moveGhostRafRef = useRef<number | null>(null);
  const movePendingPointerRef = useRef<{ x: number; y: number } | null>(null);

  const daysGridRef = useRef<HTMLDivElement | null>(null);
  const calendarContainerRef = useRef<HTMLDivElement | null>(null);
  const calendarScrollRef = useRef<HTMLDivElement | null>(null);

  // Keep the latest callback in a ref so we don't need to re-bind pointer
  // handlers every time the consumer passes a new `onSlotClick` identity.
  const onSlotClickRef = useLatestRef(onSlotClick);

  /** Abandons the gesture in progress, including one still waiting on a hold. */
  const stopGestureRef = useRef(() => {});

  // Read by the touchmove listener below. A ref rather than the drag state, as
  // the first touchmove can arrive before React has rendered the new state.
  const touchScrollLockedRef = useRef(false);

  const lockCalendarTouchScroll = useCallback(() => {
    touchScrollLockedRef.current = true;
  }, []);

  const unlockCalendarTouchScroll = useCallback(() => {
    touchScrollLockedRef.current = false;
  }, []);

  const handleGridPointerDown = useCallback(
    (dayOfWeek: DayOfWeek, e: React.PointerEvent<HTMLDivElement>) => {
      if (readOnly) return;
      if (disabledDays.has(dayOfWeek)) return;
      if (e.pointerType === "mouse" && e.button !== 0) return;

      const rawTarget = e.target;
      if (!(rawTarget instanceof Element)) return;
      if (rawTarget.closest("[data-availability-block]")) return;

      e.preventDefault();

      const col = e.currentTarget;
      const pointerId = e.pointerId;
      const startRow = clientYToRow(e.clientY, col);

      const begin = () => {
        lockCalendarTouchScroll();

        try {
          col.setPointerCapture(pointerId);
        } catch {}

        setDrag({
          kind: "create",
          dayOfWeek,
          currentDayOfWeek: dayOfWeek,
          startRow,
          currentRow: startRow,
          pointerId,
          columnEl: col,
        });

        const endDrag = () => {
          unlockCalendarTouchScroll();
          try {
            col.releasePointerCapture(pointerId);
          } catch {}

          setDrag(null);
        };

        const onMove = (ev: PointerEvent) => {
          ev.preventDefault();
          const r = clientYToRow(ev.clientY, col);
          const grid = daysGridRef.current;
          const currentDay =
            multiDayCreate && grid
              ? dayIndexFromClientX(ev.clientX, grid, orderedDays)
              : dayOfWeek;
          setDrag((prev) =>
            prev &&
            prev.kind === "create" &&
            prev.pointerId === pointerId &&
            prev.dayOfWeek === dayOfWeek
              ? { ...prev, currentRow: r, currentDayOfWeek: currentDay }
              : prev
          );
        };

        const onUp = (ev: PointerEvent) => {
          const row = clientYToRow(ev.clientY, col);
          const low = Math.min(startRow, row);
          const high = Math.max(startRow, row);
          const startM = rowToMinutes(low);
          // Clamp the gesture into the allowed range instead of discarding it:
          // a flick shorter than the minimum grows, an over-long sweep trims.
          const rawEnd = Math.min(endMinutes, rowToMinutes(high + 1));
          const clamped = Math.min(
            Math.max(rawEnd - startM, minSlotMinutes),
            maxSlotMinutes
          );
          const endM = Math.min(endMinutes, startM + clamped);
          if (endM > startM) {
            const grid = daysGridRef.current;
            const endDay =
              multiDayCreate && grid
                ? dayIndexFromClientX(ev.clientX, grid, orderedDays)
                : dayOfWeek;
            // Single-day drags still resolve to exactly [dayOfWeek].
            const targetDays = daysBetween(dayOfWeek, endDay, orderedDays);

            const created: AvailabilitySlot[] = [];
            for (const day of targetDays) {
              // Skip days where the range collides; the rest still land, so a
              // multi-day sweep is not lost to one blocked column.
              if (!canPlaceRef.current(day, startM, endM)) continue;
              created.push({
                id: newTempAvailabilitySlotId(),
                dayOfWeek: day,
                startTime: minutesToHHmm(startM),
                endTime: minutesToHHmm(endM),
              });
            }

            if (created.length > 0) {
              emitChange(
                [...slotsRef.current, ...created],
                created.map((s) => s.id)
              );
            }
          }
          endDrag();
        };

        return { onMove, onEnd: onUp, onCancel: endDrag };
      };

      stopGestureRef.current = startPointerGesture(e, begin);
    },
    [
      readOnly,
      multiDayCreate,
      endMinutes,
      disabledDays,
      minSlotMinutes,
      maxSlotMinutes,
      clientYToRow,
      rowToMinutes,
      emitChange,
      lockCalendarTouchScroll,
      unlockCalendarTouchScroll,
      canPlaceRef,
      slotsRef,
      orderedDays,
      daysGridRef,
    ]
  );

  const handleResizePointerDown = useCallback(
    (slot: AvailabilitySlot, edge: "start" | "end", e: React.PointerEvent) => {
      if (readOnly || disabledDays.has(slot.dayOfWeek)) return;
      if (e.pointerType === "mouse" && e.button !== 0) return;
      e.stopPropagation();
      e.preventDefault();
      const handle = e.currentTarget as HTMLElement;
      const col = handle.closest<HTMLElement>("[data-day-column-body]");
      const slotEl = handle.closest<HTMLElement>("[data-availability-block]");
      if (!col || !slotEl) return;

      const pointerId = e.pointerId;
      const pressedAt = { x: e.clientX, y: e.clientY };
      const slotRect = slotEl.getBoundingClientRect();
      // Where the edge sits in the column, and how far from it the press was.
      // A handle can be taller than a row, so without the second the edge would
      // jump to the pointer as soon as it moved.
      const edgeTop =
        (edge === "start" ? slotRect.top : slotRect.bottom) -
        col.getBoundingClientRect().top;
      const grabOffset =
        edgeTop - (e.clientY - col.getBoundingClientRect().top);

      const originalStartM = hhmmToMinutes(slot.startTime);
      const originalEndM = hhmmToMinutes(slot.endTime);

      const begin = () => {
        lockCalendarTouchScroll();
        let didMove = false;
        // Reported on release rather than on every move, so one drag is one
        // change for the consumer and one step to undo.
        let draft = { startTime: slot.startTime, endTime: slot.endTime };

        try {
          col.setPointerCapture(pointerId);
        } catch {}

        setDrag({
          kind: "resize",
          slotId: slot.id,
          edge,
          ...draft,
          dayOfWeek: slot.dayOfWeek,
          pointerId,
          columnEl: col,
        });

        const endResize = () => {
          unlockCalendarTouchScroll();
          try {
            col.releasePointerCapture(pointerId);
          } catch {}

          setDrag(null);
        };

        const onMove = (ev: PointerEvent) => {
          ev.preventDefault();
          if (movedBeyondClick(pressedAt, ev)) didMove = true;

          const target =
            ev.clientY - col.getBoundingClientRect().top + grabOffset;
          let startM = originalStartM;
          let endM = originalEndM;
          // Under half a row leaves the edge exactly where it was, even when
          // the slot does not line up with the grid.
          if (Math.abs(target - edgeTop) >= rowHeight / 2) {
            const boundary = Math.max(
              startMinutes,
              Math.min(endMinutes, rowToMinutes(Math.round(target / rowHeight)))
            );
            if (edge === "start") {
              startM = Math.max(
                endM - maxSlotMinutes,
                Math.min(boundary, endM - minSlotMinutes)
              );
            } else {
              endM = Math.min(
                startM + maxSlotMinutes,
                Math.max(boundary, startM + minSlotMinutes)
              );
            }
            if (!canPlaceRef.current(slot.dayOfWeek, startM, endM, slot.id)) {
              return;
            }
          }

          const next = {
            startTime: minutesToHHmm(startM),
            endTime: minutesToHHmm(endM),
          };
          if (
            next.startTime === draft.startTime &&
            next.endTime === draft.endTime
          ) {
            return;
          }
          draft = next;
          setDrag((prev) =>
            prev?.kind === "resize" && prev.pointerId === pointerId
              ? { ...prev, ...next }
              : prev
          );
        };

        const onUp = (ev: PointerEvent) => {
          endResize();
          if (!didMove) {
            // The handles cover much of a short slot, so a click that lands on
            // one is still a click on the slot.
            onSlotClickRef.current?.(slot, ev);
            return;
          }
          if (
            hhmmToMinutes(draft.startTime) === originalStartM &&
            hhmmToMinutes(draft.endTime) === originalEndM
          ) {
            return;
          }
          emitChange(
            slotsRef.current.map((s) =>
              s.id === slot.id ? { ...s, ...draft } : s
            ),
            [slot.id]
          );
        };

        return { onMove, onEnd: onUp, onCancel: endResize };
      };

      stopGestureRef.current = startPointerGesture(e, begin);
    },
    [
      readOnly,
      disabledDays,
      startMinutes,
      endMinutes,
      minSlotMinutes,
      maxSlotMinutes,
      rowHeight,
      rowToMinutes,
      emitChange,
      lockCalendarTouchScroll,
      unlockCalendarTouchScroll,
      canPlaceRef,
      slotsRef,
      onSlotClickRef,
    ]
  );

  const handleSlotMovePointerDown = useCallback(
    (slot: AvailabilitySlot, e: React.PointerEvent<HTMLDivElement>) => {
      if (e.pointerType === "mouse" && e.button !== 0) return;

      if (readOnly || disabledDays.has(slot.dayOfWeek)) {
        // Slots that cannot be edited still surface clicks so consumers can open
        // detail modals or inspect the slot. We use the same
        // pointerup + movement-threshold pattern as the drag path so a
        // touch-scroll over a slot on mobile does not accidentally fire
        // the handler.
        if (!onSlotClickRef.current) return;

        const pointerId = e.pointerId;
        const pressedAt = { x: e.clientX, y: e.clientY };
        let didMove = false;

        stopGestureRef.current = trackPointerGesture(pointerId, {
          onMove: (ev) => {
            if (movedBeyondClick(pressedAt, ev)) didMove = true;
          },
          onEnd: (ev) => {
            if (!didMove && onSlotClickRef.current) {
              onSlotClickRef.current(slot, ev);
            }
          },
        });
        return;
      }

      const raw = e.target;
      if (!(raw instanceof Element)) return;
      if (raw.closest(INTERACTIVE_CONTENT)) return;
      if (raw.closest("[data-slot-resize]")) return;

      e.preventDefault();
      e.stopPropagation();

      const col = (e.currentTarget as HTMLElement).closest(
        "[data-day-column-body]"
      ) as HTMLElement | null;
      if (!col) return;

      const slotEl = e.currentTarget as HTMLElement;
      const slotRect = slotEl.getBoundingClientRect();
      const grabOffsetY = e.clientY - slotRect.top;
      const grabOffsetX = e.clientX - slotRect.left;

      const pointerId = e.pointerId;
      const initialStartM = hhmmToMinutes(slot.startTime);
      const initialEndM = hhmmToMinutes(slot.endTime);
      const pressedAt = { x: e.clientX, y: e.clientY };
      const initialTop = slotRect.top - col.getBoundingClientRect().top;

      const begin = () => {
        lockCalendarTouchScroll();
        let didMove = false;

        try {
          col.setPointerCapture(pointerId);
        } catch {}

        movePendingPointerRef.current = pressedAt;
        setMovePointerWorld(pressedAt);

        setDrag({
          kind: "move",
          slotId: slot.id,
          dayOfWeek: slot.dayOfWeek,
          pointerId,
          columnEl: col,
          initialStartM,
          initialEndM,
          grabOffsetX,
          grabOffsetY,
          widthPx: slotRect.width,
          heightPx: slotRect.height,
          ghostStyle: readGhostStyle(slotEl),
        });

        // Scoped to this calendar's own grid: a document-wide query would also
        // restyle any other <AvailabilityCalendar> mounted on the page.
        const dayColumnEls = (): HTMLElement[] =>
          Array.from(
            daysGridRef.current?.querySelectorAll<HTMLElement>(
              "[data-day-column-body]"
            ) ?? []
          );

        const cal = calendarContainerRef.current;
        if (cal) cal.style.cursor = "grabbing";
        for (const el of dayColumnEls()) {
          el.style.cursor = "grabbing";
        }

        const flushMoveGhostRaf = () => {
          if (moveGhostRafRef.current !== null) {
            cancelAnimationFrame(moveGhostRafRef.current);
            moveGhostRafRef.current = null;
          }
        };

        const endMove = () => {
          flushMoveGhostRaf();
          movePendingPointerRef.current = null;
          setMovePointerWorld(null);
          const calEl = calendarContainerRef.current;
          if (calEl) calEl.style.removeProperty("cursor");
          for (const el of dayColumnEls()) {
            el.style.removeProperty("cursor");
          }
          unlockCalendarTouchScroll();
          try {
            col.releasePointerCapture(pointerId);
          } catch {}

          setDrag(null);
        };

        const scheduleGhostPosition = (clientX: number, clientY: number) => {
          movePendingPointerRef.current = { x: clientX, y: clientY };
          if (moveGhostRafRef.current !== null) return;
          moveGhostRafRef.current = requestAnimationFrame(() => {
            moveGhostRafRef.current = null;
            const p = movePendingPointerRef.current;
            if (p) {
              setMovePointerWorld({ x: p.x, y: p.y });
            }
          });
        };

        const commitPlacement = (clientX: number, clientY: number) => {
          const grid = daysGridRef.current;
          if (!grid) return;

          const firstBody = grid.querySelector("[data-day-column-body]");
          if (!(firstBody instanceof HTMLElement)) return;

          const bodyTop = firstBody.getBoundingClientRect().top;
          const newDay = dayIndexFromClientX(clientX, grid, orderedDays);
          const dur = initialEndM - initialStartM;

          const top = clientY - grabOffsetY - bodyTop;

          const gridRange = endMinutes - startMinutes;
          const clampedDur = Math.min(dur, gridRange);

          // Under half a row keeps the exact time, so moving a slot sideways
          // does not also shift it, even one that is off the grid.
          let newStartM =
            Math.abs(top - initialTop) < rowHeight / 2
              ? initialStartM
              : rowToMinutes(
                  Math.max(
                    0,
                    Math.min(totalRows - 1, Math.round(top / rowHeight))
                  )
                );
          let newEndM = newStartM + clampedDur;

          if (newEndM > endMinutes) {
            newEndM = endMinutes;
            newStartM = newEndM - clampedDur;
          }
          if (newStartM < startMinutes) {
            newStartM = startMinutes;
            newEndM = newStartM + clampedDur;
          }

          if (!canPlaceRef.current(newDay, newStartM, newEndM, slot.id)) {
            return;
          }

          emitChange(
            slotsRef.current.map((s) =>
              s.id === slot.id
                ? {
                    ...s,
                    dayOfWeek: newDay,
                    startTime: minutesToHHmm(newStartM),
                    endTime: minutesToHHmm(newEndM),
                  }
                : s
            ),
            [slot.id]
          );
        };

        const onMove = (ev: PointerEvent) => {
          ev.preventDefault();
          if (movedBeyondClick(pressedAt, ev)) didMove = true;
          scheduleGhostPosition(ev.clientX, ev.clientY);
        };

        const onUp = (ev: PointerEvent) => {
          if (didMove) {
            const last = movePendingPointerRef.current;
            const cx = last?.x ?? ev.clientX;
            const cy = last?.y ?? ev.clientY;
            commitPlacement(cx, cy);
          } else if (onSlotClickRef.current) {
            // Pointer barely moved — treat as a click. Pass the native
            // pointerup event so consumers get the actual click coordinates
            // rather than the cached pointerdown event.
            onSlotClickRef.current(slot, ev);
          }
          endMove();
        };

        return { onMove, onEnd: onUp, onCancel: endMove };
      };

      stopGestureRef.current = startPointerGesture(e, begin);
    },
    [
      readOnly,
      disabledDays,
      startMinutes,
      endMinutes,
      emitChange,
      rowToMinutes,
      rowHeight,
      totalRows,
      orderedDays,
      lockCalendarTouchScroll,
      unlockCalendarTouchScroll,
      canPlaceRef,
      slotsRef,
      onSlotClickRef,
    ]
  );

  useEffect(() => {
    return () => {
      stopGestureRef.current();
      if (moveGhostRafRef.current !== null) {
        cancelAnimationFrame(moveGhostRafRef.current);
      }
    };
  }, []);

  // Holds the page still once a touch has become a drag. `touch-action` cannot
  // do this: browsers read it when the finger lands, before we know whether the
  // user is dragging. For the same reason the listener has to be in place
  // already, since Safari ignores one added part-way through a touch.
  useEffect(() => {
    const scroller = calendarScrollRef.current;
    if (readOnly || !scroller) return;
    const blockScroll = (e: TouchEvent) => {
      if (touchScrollLockedRef.current && e.cancelable) e.preventDefault();
    };
    scroller.addEventListener("touchmove", blockScroll, { passive: false });
    return () => scroller.removeEventListener("touchmove", blockScroll);
  }, [readOnly]);

  return {
    drag,
    movePointerWorld,
    calendarContainerRef,
    calendarScrollRef,
    daysGridRef,
    handleGridPointerDown,
    handleResizePointerDown,
    handleSlotMovePointerDown,
  };
}
