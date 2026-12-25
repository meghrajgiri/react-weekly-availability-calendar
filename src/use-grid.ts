import { useCallback, useMemo } from "react";

import { minutesToOffsetPx } from "./utils";

import type { SnapMinutes } from "./types";

/**
 * Hook that computes grid layout math based on the snap increment.
 * Provides row counts, row-to-minute conversions, and pointer-to-row mapping.
 * @param snapMinutes - Snap increment (10, 15, 30, or 60 minutes).
 * @param rowHeight - Height of one row in pixels.
 */
export function useCalendarGrid(
  snapMinutes: SnapMinutes,
  startMinutes: number,
  endMinutes: number,
  rowHeight: number
) {
  /** Total number of rows in the grid. */
  const totalRows = useMemo(
    () => Math.max(1, Math.ceil((endMinutes - startMinutes) / snapMinutes)),
    [snapMinutes, startMinutes, endMinutes]
  );

  /** Converts a row index to minutes since midnight. */
  const rowToMinutes = useCallback(
    (rowIndex: number) => startMinutes + rowIndex * snapMinutes,
    [snapMinutes, startMinutes]
  );

  /**
   * Converts minutes since midnight to a pixel offset from the top of the grid.
   * Proportional, so slots that do not align to `snapMinutes` still render at
   * their true position and height.
   */
  const minutesToPx = useCallback(
    (minutes: number) =>
      minutesToOffsetPx(minutes, snapMinutes, rowHeight, startMinutes),
    [snapMinutes, startMinutes, rowHeight]
  );

  /** Converts a pointer clientY position to a row index within a column element. */
  const clientYToRow = useCallback(
    (clientY: number, columnEl: HTMLElement) => {
      const rect = columnEl.getBoundingClientRect();
      const y = clientY - rect.top;
      const row = Math.floor(y / rowHeight);
      return Math.max(0, Math.min(totalRows - 1, row));
    },
    [totalRows, rowHeight]
  );

  return {
    totalRows,
    rowToMinutes,
    minutesToPx,
    clientYToRow,
  };
}
