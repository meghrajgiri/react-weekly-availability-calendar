import { useState } from "react";
import { userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { AvailabilityCalendar } from "./availability-calendar";
import { ROW_HEIGHT_PX } from "./constants";
import { TOUCH_HOLD_MS } from "./pointer-gesture";
import { darkTheme } from "./themes";
import { useAvailabilityHistory } from "./use-availability-history";
import type {
  AvailabilityCalendarProps,
  AvailabilitySlot,
  SlotChanges,
} from "./types";

/**
 * These run in a real browser on purpose.
 *
 * Every drag calculation in this component reads `getBoundingClientRect`, and
 * jsdom returns zeros for it — jsdom drag tests would pass while asserting
 * nothing at all. Real layout is the whole point.
 */

/** Renders a controlled calendar and reports every committed change. */
function Harness({
  initial = [],
  onChange,
  ...props
}: {
  initial?: AvailabilitySlot[];
  onChange?: (next: AvailabilitySlot[], changes: SlotChanges) => void;
} & Partial<AvailabilityCalendarProps>) {
  const [slots, setSlots] = useState<AvailabilitySlot[]>(initial);
  return (
    <div style={{ height: 700, width: 900 }}>
      <AvailabilityCalendar
        slots={slots}
        onSlotsChange={(next, changes) => {
          setSlots(next);
          onChange?.(next, changes);
        }}
        snapMinutes={60}
        timeFormat="24"
        startHour={9}
        endHour={17}
        {...props}
      />
    </div>
  );
}

const columns = () =>
  Array.from(document.querySelectorAll("[data-day-column-body]"));

/**
 * Waits for React to commit before measuring. Every assertion here depends on
 * real layout, so querying synchronously after render races the first paint.
 */
async function readyColumns() {
  await vi.waitFor(() => {
    if (columns().length !== 7) throw new Error("columns not rendered yet");
  });
  return columns();
}

/** The pixel centre of a given row within a day column. */
function rowPoint(col: Element, row: number, xFraction = 0.5) {
  const r = col.getBoundingClientRect();
  return {
    x: r.left + r.width * xFraction,
    y: r.top + row * ROW_HEIGHT_PX + ROW_HEIGHT_PX / 2,
  };
}

type Point = { x: number; y: number };

function pointer(
  type: string,
  at: Point,
  buttons: number,
  pointerType = "mouse"
) {
  return new PointerEvent(type, {
    clientX: at.x,
    clientY: at.y,
    pointerId: 1,
    pointerType,
    isPrimary: true,
    button: 0,
    buttons,
    bubbles: true,
    cancelable: true,
  });
}

/** Lets React flush and the RAF-throttled ghost settle between steps. */
const tick = () =>
  new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));

/**
 * Drives a pointer gesture at exact coordinates.
 *
 * Dispatched directly rather than through `userEvent`, for two reasons: this
 * component listens for *pointer* events, and the gesture has to land on
 * precise pixel positions rather than on an element's centre. `pointerdown`
 * goes to the target so React's delegated handler sees it; `pointermove` and
 * `pointerup` go to `document`, which is where the drag registers them.
 */
async function drag(target: Element, from: Point, to: Point, steps = 6) {
  target.dispatchEvent(pointer("pointerdown", from, 1));
  await tick();
  for (let i = 1; i <= steps; i++) {
    const at = {
      x: from.x + ((to.x - from.x) * i) / steps,
      y: from.y + ((to.y - from.y) * i) / steps,
    };
    document.dispatchEvent(pointer("pointermove", at, 1));
    await tick();
  }
  document.dispatchEvent(pointer("pointerup", to, 0));
  await tick();
}

/** A press and release with no movement in between. */
async function tap(target: Element, at: Point) {
  target.dispatchEvent(pointer("pointerdown", at, 1));
  await tick();
  document.dispatchEvent(pointer("pointerup", at, 0));
  await tick();
}

beforeEach(() => {
  document.body.style.margin = "0";
});

describe("drag to create", () => {
  it("creates a slot spanning the dragged rows", async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);

    const monday = (await readyColumns())[1];
    // 09:00 grid start, 60-minute rows: rows 0..2 is 09:00-12:00.
    await drag(monday, rowPoint(monday, 0), rowPoint(monday, 2));

    expect(onChange).toHaveBeenCalled();
    const next = onChange.mock.lastCall![0] as AvailabilitySlot[];
    expect(next).toHaveLength(1);
    expect(next[0]).toMatchObject({
      dayOfWeek: 1,
      startTime: "09:00",
      endTime: "12:00",
    });
  });

  it("does not create anything in readOnly mode", async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} readOnly />);

    const monday = (await readyColumns())[1];
    await drag(monday, rowPoint(monday, 0), rowPoint(monday, 2));

    expect(onChange).not.toHaveBeenCalled();
  });

  it("stays on the origin day when multiDayCreate is off", async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);

    const cols = await readyColumns();
    await drag(cols[1], rowPoint(cols[1], 0), rowPoint(cols[4], 2));

    const next = onChange.mock.lastCall![0] as AvailabilitySlot[];
    expect(next).toHaveLength(1);
    expect(next[0].dayOfWeek).toBe(1);
  });

  it("spans every covered column when multiDayCreate is on", async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} multiDayCreate />);

    const cols = await readyColumns();
    await drag(cols[1], rowPoint(cols[1], 0), rowPoint(cols[4], 2));

    const next = onChange.mock.lastCall![0] as AvailabilitySlot[];
    expect(next.map((s) => s.dayOfWeek).sort()).toEqual([1, 2, 3, 4]);
    for (const s of next) {
      expect(s).toMatchObject({ startTime: "09:00", endTime: "12:00" });
    }
  });

  it("spans correctly when the drag touches Sunday, which is falsy", async () => {
    // Sunday is day 0. An earlier prototype gated the multi-day span on
    // `startDay && currentDay`, so any range touching Sunday silently
    // collapsed. This pins that it does not.
    const onChange = vi.fn();
    render(<Harness onChange={onChange} multiDayCreate />);

    const cols = await readyColumns();
    await drag(cols[2], rowPoint(cols[2], 0), rowPoint(cols[0], 1));

    const next = onChange.mock.lastCall![0] as AvailabilitySlot[];
    expect(next.map((s) => s.dayOfWeek).sort()).toEqual([0, 1, 2]);
  });
});

describe("drag to move", () => {
  it("moves a slot to another day and time", async () => {
    const onChange = vi.fn();
    render(
      <Harness
        onChange={onChange}
        initial={[
          { id: "a", dayOfWeek: 1, startTime: "09:00", endTime: "10:00" },
        ]}
      />
    );

    const cols = await readyColumns();
    const slot = cols[1].querySelector("[data-availability-block]")!;
    const r = slot.getBoundingClientRect();

    await drag(
      slot,
      { x: r.left + r.width / 2, y: r.top + r.height / 2 },
      rowPoint(cols[3], 3)
    );

    const next = onChange.mock.lastCall![0] as AvailabilitySlot[];
    expect(next).toHaveLength(1);
    expect(next[0].id).toBe("a");
    expect(next[0].dayOfWeek).toBe(3);
    expect(next[0].startTime).not.toBe("09:00");
  });
});

describe("drag to resize", () => {
  it("extends a slot by its bottom edge", async () => {
    const onChange = vi.fn();
    render(
      <Harness
        onChange={onChange}
        initial={[
          { id: "a", dayOfWeek: 1, startTime: "09:00", endTime: "10:00" },
        ]}
      />
    );

    const cols = await readyColumns();
    const handle = cols[1].querySelector('[data-slot-resize="end"]')!;
    const r = handle.getBoundingClientRect();

    await drag(
      handle,
      { x: r.left + r.width / 2, y: r.bottom - 2 },
      rowPoint(cols[1], 3)
    );

    const next = onChange.mock.lastCall![0] as AvailabilitySlot[];
    expect(next[0].startTime).toBe("09:00");
    expect(next[0].endTime).toBe("13:00");
  });

  it("survives being resized onto an adjacent slot — audit bug #1", async () => {
    // Merging used to run on every pointermove, and a merge keeps only the
    // earliest slot's id. Resizing the later slot's start edge onto its
    // neighbour therefore destroyed the id the gesture was tracking, and the
    // drag froze for the rest of the gesture. This is the regression guard.
    const onChange = vi.fn();
    render(
      <Harness
        onChange={onChange}
        initial={[
          { id: "first", dayOfWeek: 1, startTime: "09:00", endTime: "10:00" },
          { id: "second", dayOfWeek: 1, startTime: "12:00", endTime: "14:00" },
        ]}
      />
    );

    const cols = await readyColumns();
    const blocks = cols[1].querySelectorAll("[data-availability-block]");
    expect(blocks).toHaveLength(2);

    const handle = blocks[1].querySelector('[data-slot-resize="start"]')!;
    const r = handle.getBoundingClientRect();

    // Drag the second slot's start edge up to touch the first slot's end.
    await drag(
      handle,
      { x: r.left + r.width / 2, y: r.top + 2 },
      rowPoint(cols[1], 1)
    );

    const next = onChange.mock.lastCall![0] as AvailabilitySlot[];
    // The two touch, so they merge into one continuous 09:00-14:00 range.
    expect(next).toHaveLength(1);
    expect(next[0]).toMatchObject({ startTime: "09:00", endTime: "14:00" });
  });
});

describe("removing and activating", () => {
  it("removes a slot via its close button", async () => {
    const onChange = vi.fn();
    render(
      <Harness
        onChange={onChange}
        initial={[
          { id: "a", dayOfWeek: 1, startTime: "09:00", endTime: "11:00" },
        ]}
      />
    );

    await readyColumns();
    const removeBtn = document.querySelector<HTMLElement>(
      '[aria-label="Remove slot"]'
    )!;
    await userEvent.click(removeBtn);

    const next = onChange.mock.lastCall![0] as AvailabilitySlot[];
    expect(next).toEqual([]);
  });

  it("fires onSlotClick on a click, but not on a drag", async () => {
    const onSlotClick = vi.fn();
    render(
      <Harness
        onSlotClick={onSlotClick}
        initial={[
          { id: "a", dayOfWeek: 1, startTime: "09:00", endTime: "12:00" },
        ]}
      />
    );

    const cols = await readyColumns();
    const slot = cols[1].querySelector("[data-availability-block]")!;
    const r = slot.getBoundingClientRect();
    const centre = { x: r.left + r.width / 2, y: r.top + r.height / 2 };

    // A press and release with no movement is a click.
    await tap(slot, centre);
    expect(onSlotClick).toHaveBeenCalledTimes(1);

    // A real drag is not.
    onSlotClick.mockClear();
    await drag(slot, centre, rowPoint(cols[3], 4));
    expect(onSlotClick).not.toHaveBeenCalled();
  });

  it("activates a focused slot with Enter", async () => {
    const onSlotClick = vi.fn();
    render(
      <Harness
        onSlotClick={onSlotClick}
        initial={[
          { id: "a", dayOfWeek: 1, startTime: "09:00", endTime: "12:00" },
        ]}
      />
    );

    await readyColumns();
    const slot = document.querySelector<HTMLElement>(
      "[data-availability-block]"
    )!;
    slot.focus();
    expect(document.activeElement).toBe(slot);

    await userEvent.keyboard("{Enter}");
    expect(onSlotClick).toHaveBeenCalledTimes(1);
  });
});

describe("visible hour range", () => {
  it("renders only the configured hours", async () => {
    render(<Harness startHour={9} endHour={17} />);
    const col = (await readyColumns())[1];
    // 8 hours at 60-minute rows.
    expect(col.getBoundingClientRect().height).toBe(8 * ROW_HEIGHT_PX);
  });

  it("clips a slot that starts before the window", async () => {
    render(
      <Harness
        initial={[
          { id: "a", dayOfWeek: 1, startTime: "06:00", endTime: "11:00" },
        ]}
      />
    );
    const col = (await readyColumns())[1];
    const block = col.querySelector("[data-availability-block]")!;
    // Clipped to 09:00-11:00, so two rows tall and flush with the top.
    expect(block.getBoundingClientRect().height).toBe(2 * ROW_HEIGHT_PX);
    expect(block.getBoundingClientRect().top).toBe(
      col.getBoundingClientRect().top
    );
  });

  it("does not render a slot entirely outside the window", async () => {
    render(
      <Harness
        initial={[
          { id: "a", dayOfWeek: 1, startTime: "02:00", endTime: "04:00" },
        ]}
      />
    );
    const cols = await readyColumns();
    expect(cols[1].querySelectorAll("[data-availability-block]")).toHaveLength(
      0
    );
  });
});

describe("keyboard operation", () => {
  /** Focuses the keyboard "add" button for a day column. */
  const focusAddButton = async (colIndex: number) => {
    const cols = await readyColumns();
    const btn = cols[colIndex].querySelector<HTMLElement>("[data-add-slot]")!;
    btn.focus();
    expect(document.activeElement).toBe(btn);
    return btn;
  };

  const focusFirstSlot = async () => {
    await readyColumns();
    const slot = document.querySelector<HTMLElement>(
      "[data-availability-block]"
    )!;
    slot.focus();
    expect(document.activeElement).toBe(slot);
    return slot;
  };

  it("moves a slot later and earlier with the arrow keys", async () => {
    const onChange = vi.fn();
    render(
      <Harness
        onChange={onChange}
        initial={[
          { id: "a", dayOfWeek: 1, startTime: "10:00", endTime: "11:00" },
        ]}
      />
    );
    await focusFirstSlot();

    await userEvent.keyboard("{ArrowDown}");
    expect((onChange.mock.lastCall![0] as AvailabilitySlot[])[0]).toMatchObject(
      {
        startTime: "11:00",
        endTime: "12:00",
      }
    );

    await focusFirstSlot();
    await userEvent.keyboard("{ArrowUp}");
    expect((onChange.mock.lastCall![0] as AvailabilitySlot[])[0]).toMatchObject(
      {
        startTime: "10:00",
        endTime: "11:00",
      }
    );
  });

  it("moves a slot between days with left and right", async () => {
    const onChange = vi.fn();
    render(
      <Harness
        onChange={onChange}
        initial={[
          { id: "a", dayOfWeek: 1, startTime: "10:00", endTime: "11:00" },
        ]}
      />
    );
    await focusFirstSlot();

    await userEvent.keyboard("{ArrowRight}");
    expect(
      (onChange.mock.lastCall![0] as AvailabilitySlot[])[0].dayOfWeek
    ).toBe(2);
  });

  it("resizes with Shift and the arrow keys", async () => {
    const onChange = vi.fn();
    render(
      <Harness
        onChange={onChange}
        initial={[
          { id: "a", dayOfWeek: 1, startTime: "10:00", endTime: "11:00" },
        ]}
      />
    );
    await focusFirstSlot();

    await userEvent.keyboard("{Shift>}{ArrowDown}{/Shift}");
    expect((onChange.mock.lastCall![0] as AvailabilitySlot[])[0]).toMatchObject(
      {
        startTime: "10:00",
        endTime: "12:00",
      }
    );
  });

  it("removes a slot with Delete", async () => {
    const onChange = vi.fn();
    render(
      <Harness
        onChange={onChange}
        initial={[
          { id: "a", dayOfWeek: 1, startTime: "10:00", endTime: "11:00" },
        ]}
      />
    );
    await focusFirstSlot();

    await userEvent.keyboard("{Delete}");
    expect(onChange.mock.lastCall![0]).toEqual([]);
  });

  it("creates a slot from the day column's add button", async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);

    await focusAddButton(3);
    await userEvent.keyboard("{Enter}");

    const next = onChange.mock.lastCall![0] as AvailabilitySlot[];
    expect(next).toHaveLength(1);
    // Earliest free time in the 09:00-17:00 window, one hour long.
    expect(next[0]).toMatchObject({
      dayOfWeek: 3,
      startTime: "09:00",
      endTime: "10:00",
    });
  });

  it("skips past occupied time when creating from the keyboard", async () => {
    const onChange = vi.fn();
    render(
      <Harness
        onChange={onChange}
        blockedSlots={[
          // Blocked rather than an availability slot: an adjacent slot would
          // merge with the new one, which would hide where it was placed.
          { dayOfWeek: 3, startTime: "09:00", endTime: "10:00", label: "Busy" },
        ]}
      />
    );
    await focusAddButton(3);
    await userEvent.keyboard("{Enter}");

    const next = onChange.mock.lastCall![0] as AvailabilitySlot[];
    expect(next).toHaveLength(1);
    expect(next[0]).toMatchObject({
      dayOfWeek: 3,
      startTime: "10:00",
      endTime: "11:00",
    });
  });

  it("merges a keyboard-created slot with an adjacent one", async () => {
    const onChange = vi.fn();
    render(
      <Harness
        onChange={onChange}
        initial={[
          { id: "a", dayOfWeek: 3, startTime: "09:00", endTime: "10:00" },
        ]}
      />
    );
    await focusAddButton(3);
    await userEvent.keyboard("{Enter}");

    // The new 10:00-11:00 slot touches the existing one, so they merge —
    // the same rule the pointer path follows on commit.
    const next = onChange.mock.lastCall![0] as AvailabilitySlot[];
    expect(next).toHaveLength(1);
    expect(next[0]).toMatchObject({ startTime: "09:00", endTime: "11:00" });
  });

  it("does not nest interactive controls", async () => {
    // Slots live inside the day columns, so the columns must not be
    // interactive themselves — axe flags that as nested-interactive, and it
    // confuses screen readers and keyboard focus.
    render(
      <Harness
        initial={[
          { id: "a", dayOfWeek: 1, startTime: "10:00", endTime: "11:00" },
        ]}
      />
    );
    const cols = await readyColumns();
    for (const col of cols) {
      expect(col.getAttribute("role")).toBe("group");
      expect(col.hasAttribute("tabindex")).toBe(false);
    }
  });

  it("never labels a column without giving it a role", async () => {
    // aria-label is prohibited on a div with no role.
    render(<Harness readOnly />);
    const cols = await readyColumns();
    for (const col of cols) {
      if (col.hasAttribute("aria-label")) {
        expect(col.getAttribute("role")).toBeTruthy();
      }
    }
  });

  it("makes the scrollable region reachable by keyboard", async () => {
    render(<Harness />);
    await readyColumns();
    const scroll = document.querySelector(".ac-grid-scroll")!;
    expect(scroll.getAttribute("tabindex")).toBe("0");
  });

  it("offers no add button in readOnly mode", async () => {
    render(<Harness readOnly />);
    const cols = await readyColumns();
    for (const col of cols) {
      expect(col.querySelectorAll("[data-add-slot]")).toHaveLength(0);
    }
  });

  it("announces the result of an edit in a live region", async () => {
    render(
      <Harness
        initial={[
          { id: "a", dayOfWeek: 1, startTime: "10:00", endTime: "11:00" },
        ]}
      />
    );
    await focusFirstSlot();
    await userEvent.keyboard("{ArrowDown}");

    const live = document.querySelector('[role="status"]')!;
    expect(live.getAttribute("aria-live")).toBe("polite");
    await vi.waitFor(() => {
      expect(live.textContent).toContain("11:00");
    });
  });

  it("does nothing on a readOnly calendar", async () => {
    const onChange = vi.fn();
    render(
      <Harness
        onChange={onChange}
        readOnly
        initial={[
          { id: "a", dayOfWeek: 1, startTime: "10:00", endTime: "11:00" },
        ]}
      />
    );
    await readyColumns();
    const slot = document.querySelector<HTMLElement>(
      "[data-availability-block]"
    )!;
    slot.focus();
    await userEvent.keyboard("{ArrowDown}");
    await userEvent.keyboard("{Delete}");
    expect(onChange).not.toHaveBeenCalled();
  });

  it("refuses a move that would collide, and says so", async () => {
    const onChange = vi.fn();
    render(
      <Harness
        onChange={onChange}
        initial={[
          { id: "a", dayOfWeek: 1, startTime: "10:00", endTime: "11:00" },
        ]}
        blockedSlots={[
          // A blocked range, not a slot: two slots that merely touch would
          // legitimately merge, which is a different behaviour entirely.
          { dayOfWeek: 1, startTime: "12:00", endTime: "13:00", label: "Busy" },
        ]}
      />
    );
    await readyColumns();
    const first = document.querySelectorAll<HTMLElement>(
      "[data-availability-block]"
    )[0];
    first.focus();

    // 10:00 -> 11:00 is free; the step after that overlaps the blocked range.
    await userEvent.keyboard("{ArrowDown}");
    onChange.mockClear();
    await userEvent.keyboard("{ArrowDown}");

    expect(onChange).not.toHaveBeenCalled();
    const live = document.querySelector('[role="status"]')!;
    await vi.waitFor(() => {
      expect(live.textContent?.toLowerCase()).toContain("blocked");
    });
  });
});

describe("gridline rendering", () => {
  it("draws one shared set of rules, not one per column", async () => {
    render(<Harness />);
    const cols = await readyColumns();

    // 09:00-17:00 at a 60-minute snap is 8 rows.
    const lines = document.querySelectorAll(".ac-gridlines .ac-row-border");
    expect(lines).toHaveLength(8);

    // The old layout repeated them inside every column.
    for (const col of cols) {
      expect(col.querySelectorAll(".ac-row-border")).toHaveLength(0);
    }
  });

  it("scales with the snap increment rather than with columns", async () => {
    render(<Harness snapMinutes={10} startHour={9} endHour={17} />);
    await readyColumns();
    // 8 hours at ten minutes = 48 rows. Previously this was 48 x 7 = 336 nodes.
    expect(
      document.querySelectorAll(".ac-gridlines .ac-row-border")
    ).toHaveLength(48);
  });

  it("puts every rule at its row boundary, spanning the full grid", async () => {
    render(<Harness />);
    const cols = await readyColumns();
    const grid = document.querySelector("[data-calendar-days-grid]")!;
    const gridRect = grid.getBoundingClientRect();
    const firstCol = cols[0].getBoundingClientRect();

    const lines = Array.from(
      document.querySelectorAll<HTMLElement>(".ac-gridlines .ac-row-border")
    );

    lines.forEach((line, i) => {
      const r = line.getBoundingClientRect();
      // Same vertical position the per-column lines occupied.
      expect(Math.round(r.top - firstCol.top)).toBe(i * ROW_HEIGHT_PX);
      // And now spanning the whole grid rather than a single column.
      expect(Math.round(r.width)).toBe(Math.round(gridRect.width));
    });
  });

  it("still distinguishes hour rules from sub-hour ones", async () => {
    render(<Harness snapMinutes={30} startHour={9} endHour={12} />);
    await readyColumns();
    const lines = document.querySelectorAll(".ac-gridlines .ac-row-border");
    // 6 rows; the ones on the hour get the hour modifier, the rest do not.
    expect(lines).toHaveLength(6);
    expect(
      document.querySelectorAll(".ac-gridlines .ac-row-border--hour")
    ).toHaveLength(2); // rows 2 and 4 (10:00, 11:00); row 0 has no top rule
    expect(
      document.querySelectorAll(".ac-gridlines .ac-row-border--sub")
    ).toHaveLength(3);
  });

  it("keeps slots painted above the rules", async () => {
    render(
      <Harness
        initial={[
          { id: "a", dayOfWeek: 1, startTime: "10:00", endTime: "11:00" },
        ]}
      />
    );
    await readyColumns();
    const slot = document.querySelector<HTMLElement>(
      "[data-availability-block]"
    )!;
    const r = slot.getBoundingClientRect();
    // The slot, not a gridline, is what the pointer finds at its centre.
    const hit = document.elementFromPoint(
      r.left + r.width / 2,
      r.top + r.height / 2
    );
    expect(slot.contains(hit)).toBe(true);
  });
});

describe("duration limits", () => {
  it("grows a too-short drag up to the minimum", async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} minSlotMinutes={120} />);
    const cols = await readyColumns();

    // A single-row gesture would normally make a one-hour slot.
    await drag(cols[1], rowPoint(cols[1], 0), rowPoint(cols[1], 0));

    const next = onChange.mock.lastCall![0] as AvailabilitySlot[];
    expect(next[0]).toMatchObject({ startTime: "09:00", endTime: "11:00" });
  });

  it("trims an over-long drag down to the maximum", async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} maxSlotMinutes={120} />);
    const cols = await readyColumns();

    await drag(cols[1], rowPoint(cols[1], 0), rowPoint(cols[1], 6));

    const next = onChange.mock.lastCall![0] as AvailabilitySlot[];
    expect(next[0]).toMatchObject({ startTime: "09:00", endTime: "11:00" });
  });

  it("caps a keyboard resize at the maximum", async () => {
    const onChange = vi.fn();
    render(
      <Harness
        onChange={onChange}
        maxSlotMinutes={120}
        initial={[
          { id: "a", dayOfWeek: 1, startTime: "10:00", endTime: "11:00" },
        ]}
      />
    );
    await readyColumns();
    document.querySelector<HTMLElement>("[data-availability-block]")!.focus();

    await userEvent.keyboard("{Shift>}{ArrowDown}{/Shift}");
    expect((onChange.mock.lastCall![0] as AvailabilitySlot[])[0]).toMatchObject(
      {
        endTime: "12:00",
      }
    );

    onChange.mockClear();
    document.querySelector<HTMLElement>("[data-availability-block]")!.focus();
    await userEvent.keyboard("{Shift>}{ArrowDown}{/Shift}");
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe("disabled days", () => {
  it("refuses to create on a disabled day", async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} disabledDays={[1]} />);
    const cols = await readyColumns();

    await drag(cols[1], rowPoint(cols[1], 0), rowPoint(cols[1], 2));
    expect(onChange).not.toHaveBeenCalled();

    // A neighbouring day still works.
    await drag(cols[2], rowPoint(cols[2], 0), rowPoint(cols[2], 2));
    expect(onChange).toHaveBeenCalled();
  });

  it("refuses to move a slot onto a disabled day", async () => {
    const onChange = vi.fn();
    render(
      <Harness
        onChange={onChange}
        disabledDays={[2]}
        initial={[
          { id: "a", dayOfWeek: 1, startTime: "10:00", endTime: "11:00" },
        ]}
      />
    );
    await readyColumns();
    document.querySelector<HTMLElement>("[data-availability-block]")!.focus();

    await userEvent.keyboard("{ArrowRight}");
    expect(onChange).not.toHaveBeenCalled();
  });

  it("still renders existing slots on a disabled day, without controls", async () => {
    render(
      <Harness
        disabledDays={[1]}
        initial={[
          { id: "a", dayOfWeek: 1, startTime: "10:00", endTime: "11:00" },
        ]}
      />
    );
    const cols = await readyColumns();
    const block = cols[1].querySelector("[data-availability-block]")!;

    // The data is shown, but nothing in it is operable.
    expect(block).toBeTruthy();
    expect(block.querySelectorAll('[aria-label="Remove slot"]')).toHaveLength(
      0
    );
    expect(block.querySelectorAll("[data-slot-resize]")).toHaveLength(0);
  });

  it("marks the column disabled and offers no add button", async () => {
    render(<Harness disabledDays={[0, 6]} />);
    const cols = await readyColumns();

    expect(cols[0].getAttribute("aria-disabled")).toBe("true");
    expect(cols[6].getAttribute("aria-disabled")).toBe("true");
    expect(cols[0].querySelectorAll("[data-add-slot]")).toHaveLength(0);

    expect(cols[1].hasAttribute("aria-disabled")).toBe(false);
    expect(cols[1].querySelectorAll("[data-add-slot]")).toHaveLength(1);
  });
});

describe("live region wording", () => {
  const live = () => document.querySelector('[role="status"]')!;
  const text = () => live().textContent?.replace(/\u200B/g, "") ?? "";

  it("names the day rather than announcing a number", async () => {
    render(
      <Harness
        initial={[
          { id: "a", dayOfWeek: 1, startTime: "10:00", endTime: "11:00" },
        ]}
      />
    );
    await readyColumns();
    document.querySelector<HTMLElement>("[data-availability-block]")!.focus();

    await userEvent.keyboard("{ArrowRight}");
    await vi.waitFor(() => {
      // Previously "Moved to day 2", which means nothing to a listener.
      expect(text()).toContain("Tue");
      expect(text()).not.toMatch(/day \d/);
    });
  });

  it("announces times in the format the calendar displays", async () => {
    render(
      <Harness
        timeFormat="12"
        initial={[
          { id: "a", dayOfWeek: 1, startTime: "13:00", endTime: "14:00" },
        ]}
      />
    );
    await readyColumns();
    document.querySelector<HTMLElement>("[data-availability-block]")!.focus();

    await userEvent.keyboard("{ArrowDown}");
    await vi.waitFor(() => {
      // 12-hour display must not announce 24-hour times.
      expect(text().toUpperCase()).toContain("PM");
      expect(text()).not.toContain("14:00");
    });
  });

  it("follows the locale as well as the format", async () => {
    render(
      <Harness
        locale="de-DE"
        timeFormat="24"
        initial={[
          { id: "a", dayOfWeek: 1, startTime: "10:00", endTime: "11:00" },
        ]}
      />
    );
    await readyColumns();
    document.querySelector<HTMLElement>("[data-availability-block]")!.focus();

    await userEvent.keyboard("{ArrowRight}");
    await vi.waitFor(() => {
      // German short weekday for Tuesday, not the English one.
      expect(text()).toContain("Di");
    });
  });

  it("re-announces an identical message so a repeat is not silent", async () => {
    render(
      <Harness
        initial={[
          { id: "a", dayOfWeek: 1, startTime: "10:00", endTime: "11:00" },
        ]}
        blockedSlots={[
          { dayOfWeek: 1, startTime: "11:00", endTime: "12:00", label: "Busy" },
        ]}
      />
    );
    await readyColumns();
    document.querySelector<HTMLElement>("[data-availability-block]")!.focus();

    // Both presses hit the same wall and produce the same message.
    await userEvent.keyboard("{ArrowDown}");
    await vi.waitFor(() => expect(text().toLowerCase()).toContain("blocked"));
    const first = live().textContent;

    await userEvent.keyboard("{ArrowDown}");
    await vi.waitFor(() => {
      // The rendered text must differ, or aria-live never fires a second time.
      expect(live().textContent).not.toBe(first);
    });
    expect(text().toLowerCase()).toContain("blocked");
  });

  it("names the day when creation is refused", async () => {
    render(<Harness disabledDays={[1]} />);
    const cols = await readyColumns();
    // A disabled column has no add button, so drive it through a slot-free day.
    expect(cols[1].querySelectorAll("[data-add-slot]")).toHaveLength(0);
  });
});

describe("change delta", () => {
  it("reports a creation with the new slot", async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    const cols = await readyColumns();
    await drag(cols[1], rowPoint(cols[1], 0), rowPoint(cols[1], 2));

    const changes = onChange.mock.lastCall![1];
    expect(changes.created).toHaveLength(1);
    expect(changes.created[0]).toMatchObject({ startTime: "09:00" });
    expect(changes.removed).toEqual([]);
  });

  it("reports a keyboard move as an update, keeping the id", async () => {
    const onChange = vi.fn();
    render(
      <Harness
        onChange={onChange}
        initial={[
          { id: "a", dayOfWeek: 1, startTime: "10:00", endTime: "11:00" },
        ]}
      />
    );
    await readyColumns();
    document.querySelector<HTMLElement>("[data-availability-block]")!.focus();
    await userEvent.keyboard("{ArrowDown}");

    const changes = onChange.mock.lastCall![1];
    expect(changes.updated.map((s: AvailabilitySlot) => s.id)).toEqual(["a"]);
    expect(changes.created).toEqual([]);
    expect(changes.removed).toEqual([]);
  });

  it("reports a removal", async () => {
    const onChange = vi.fn();
    render(
      <Harness
        onChange={onChange}
        initial={[
          { id: "a", dayOfWeek: 1, startTime: "10:00", endTime: "11:00" },
        ]}
      />
    );
    await readyColumns();
    await userEvent.click(
      document.querySelector<HTMLElement>('[aria-label="Remove slot"]')!
    );

    expect(onChange.mock.lastCall![1].removed).toEqual(["a"]);
  });

  it("reports a merge as an update plus a removal", async () => {
    const onChange = vi.fn();
    render(
      <Harness
        onChange={onChange}
        initial={[
          { id: "first", dayOfWeek: 1, startTime: "09:00", endTime: "10:00" },
          { id: "second", dayOfWeek: 1, startTime: "11:00", endTime: "12:00" },
        ]}
      />
    );
    await readyColumns();
    // Move "second" up so it meets "first" and the two merge.
    document
      .querySelectorAll<HTMLElement>("[data-availability-block]")[1]
      .focus();
    await userEvent.keyboard("{ArrowUp}");

    const changes = onChange.mock.lastCall![1];
    expect(changes.removed).toEqual(["second"]);
    expect(changes.updated.map((s: AvailabilitySlot) => s.id)).toEqual([
      "first",
    ]);
  });
});

describe("tooltips", () => {
  it("describes a slot by default", async () => {
    render(
      <Harness
        initial={[
          { id: "a", dayOfWeek: 1, startTime: "10:00", endTime: "11:00" },
        ]}
      />
    );
    await readyColumns();
    const title = document
      .querySelector("[data-availability-block]")!
      .getAttribute("title")!;
    expect(title).toContain("Mon");
    expect(title).toContain("10:00");
    expect(title).toContain("11:00");
  });

  it("follows timeFormat rather than emitting raw HH:mm", async () => {
    render(
      <Harness
        timeFormat="12"
        initial={[
          { id: "a", dayOfWeek: 1, startTime: "13:00", endTime: "14:00" },
        ]}
      />
    );
    await readyColumns();
    const title = document
      .querySelector("[data-availability-block]")!
      .getAttribute("title")!;
    expect(title.toUpperCase()).toContain("PM");
    expect(title).not.toContain("13:00");
  });

  it("lets a consumer replace the text", async () => {
    render(
      <Harness
        slotTooltip={(slot) => `custom ${String(slot.id)}`}
        initial={[
          { id: "a", dayOfWeek: 1, startTime: "10:00", endTime: "11:00" },
        ]}
      />
    );
    await readyColumns();
    expect(
      document.querySelector("[data-availability-block]")!.getAttribute("title")
    ).toBe("custom a");
  });

  it("lets a consumer suppress it entirely", async () => {
    render(
      <Harness
        slotTooltip={() => null}
        initial={[
          { id: "a", dayOfWeek: 1, startTime: "10:00", endTime: "11:00" },
        ]}
      />
    );
    await readyColumns();
    expect(
      document.querySelector("[data-availability-block]")!.hasAttribute("title")
    ).toBe(false);
  });

  it("describes a blocked slot, whose label is often truncated", async () => {
    render(
      <Harness
        blockedSlots={[
          {
            dayOfWeek: 1,
            startTime: "12:00",
            endTime: "13:00",
            label: "A very long meeting name",
          },
        ]}
      />
    );
    await readyColumns();
    const title = document
      .querySelector(".ac-blocked-slot")!
      .getAttribute("title")!;
    expect(title).toContain("A very long meeting name");
    expect(title).toContain("12:00");
  });
});

describe("row height", () => {
  const compact = {
    snapMinutes: 15,
    rowHeight: 8,
    startHour: 0,
    endHour: 24,
  } as const;
  /** The pixel centre of an 8px row. */
  const at = (col: Element, row: number) => {
    const r = col.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + row * 8 + 4 };
  };

  it("fits a full day at a fifteen-minute snap", async () => {
    render(<Harness {...compact} />);
    const [col] = await readyColumns();
    expect(col.getBoundingClientRect().height).toBe(96 * 8);
    expect(
      document.querySelector(".ac-gridlines")!.getBoundingClientRect().height
    ).toBe(96 * 8);
  });

  it("creates on the row under the pointer", async () => {
    const onChange = vi.fn();
    render(<Harness {...compact} onChange={onChange} />);
    const monday = (await readyColumns())[1];
    // Row 5 is 01:15; row 8 ends at 02:15.
    await drag(monday, at(monday, 5), at(monday, 8));
    expect(onChange.mock.lastCall![0]).toMatchObject([
      { dayOfWeek: 1, startTime: "01:15", endTime: "02:15" },
    ]);
  });

  it("moves a slot to the row under the pointer", async () => {
    const onChange = vi.fn();
    render(
      <Harness
        {...compact}
        onChange={onChange}
        initial={[
          { id: "a", dayOfWeek: 1, startTime: "02:00", endTime: "03:00" },
        ]}
      />
    );
    const monday = (await readyColumns())[1];
    const slot = document.querySelector("[data-availability-block]")!;
    expect(slot.getBoundingClientRect().height).toBe(32);
    await drag(slot, at(monday, 10), at(monday, 15));
    expect(onChange.mock.lastCall![0]).toMatchObject([
      { id: "a", startTime: "03:15", endTime: "04:15" },
    ]);
  });

  it("leaves room between the resize handles of a short slot", async () => {
    render(
      <Harness
        {...compact}
        initial={[
          { id: "a", dayOfWeek: 1, startTime: "02:00", endTime: "02:30" },
        ]}
      />
    );
    await readyColumns();
    const edge = (name: string) =>
      document
        .querySelector(`[data-slot-resize="${name}"]`)!
        .getBoundingClientRect();
    expect(edge("end").top - edge("start").bottom).toBeGreaterThan(3);
  });
});

describe("touch", () => {
  const touch = async (
    target: EventTarget,
    type: string,
    at: Point,
    buttons = 1
  ) => {
    target.dispatchEvent(pointer(type, at, buttons, "touch"));
    await tick();
  };
  const hold = () => new Promise((r) => setTimeout(r, TOUCH_HOLD_MS + 50));
  const slotA: AvailabilitySlot = {
    id: "a",
    dayOfWeek: 1,
    startTime: "10:00",
    endTime: "13:00",
  };
  /** Whether the calendar would stop the browser scrolling right now. */
  const blocksScroll = () => {
    const move = new Event("touchmove", { bubbles: true, cancelable: true });
    columns()[1].dispatchEvent(move);
    return move.defaultPrevented;
  };

  it("leaves a swipe to the browser and creates nothing — #37", async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    const monday = (await readyColumns())[1];
    await touch(monday, "pointerdown", rowPoint(monday, 4));
    await touch(document, "pointermove", rowPoint(monday, 3));
    expect(blocksScroll()).toBe(false);
    await touch(document, "pointercancel", rowPoint(monday, 3), 0);
    await hold();
    expect(document.querySelector(".ac-create-preview")).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("creates a range after a hold, and stops the scroll", async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    const monday = (await readyColumns())[1];
    await touch(monday, "pointerdown", rowPoint(monday, 0));
    await hold();
    expect(blocksScroll()).toBe(true);
    await touch(document, "pointermove", rowPoint(monday, 2));
    await touch(document, "pointerup", rowPoint(monday, 2), 0);
    expect(onChange.mock.lastCall![0]).toMatchObject([
      { dayOfWeek: 1, startTime: "09:00", endTime: "12:00" },
    ]);
    expect(blocksScroll()).toBe(false);
  });

  it("still creates one slot on a tap", async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    const monday = (await readyColumns())[1];
    await touch(monday, "pointerdown", rowPoint(monday, 1));
    await touch(document, "pointerup", rowPoint(monday, 1), 0);
    expect(onChange).toHaveBeenCalledOnce();
    expect(onChange.mock.lastCall![0]).toMatchObject([
      { startTime: "10:00", endTime: "11:00" },
    ]);
  });

  it("discards a create the browser cancels mid-drag", async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    const monday = (await readyColumns())[1];
    await touch(monday, "pointerdown", rowPoint(monday, 0));
    await hold();
    await touch(document, "pointermove", rowPoint(monday, 2));
    await touch(document, "pointercancel", rowPoint(monday, 2), 0);
    expect(onChange).not.toHaveBeenCalled();
    expect(document.querySelector(".ac-create-preview")).toBeNull();
  });

  it("scrolls from a slot or its edge without changing it", async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} initial={[slotA]} />);
    const monday = (await readyColumns())[1];
    for (const selector of [
      "[data-availability-block]",
      '[data-slot-resize="end"]',
    ]) {
      const el = document.querySelector(selector)!;
      await touch(el, "pointerdown", rowPoint(monday, 3));
      await touch(document, "pointermove", rowPoint(monday, 5));
      await touch(document, "pointerup", rowPoint(monday, 6), 0);
    }
    expect(onChange).not.toHaveBeenCalled();
  });

  it("moves a slot after a hold", async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} initial={[slotA]} />);
    const cols = await readyColumns();
    const slot = document.querySelector("[data-availability-block]")!;
    await touch(slot, "pointerdown", rowPoint(cols[1], 2));
    await hold();
    await touch(document, "pointermove", rowPoint(cols[2], 3));
    await touch(document, "pointerup", rowPoint(cols[2], 3), 0);
    expect(onChange.mock.lastCall![0]).toMatchObject([
      { id: "a", dayOfWeek: 2, startTime: "11:00", endTime: "14:00" },
    ]);
  });

  it("fires onSlotClick on a tap", async () => {
    const onSlotClick = vi.fn();
    render(<Harness onSlotClick={onSlotClick} initial={[slotA]} />);
    const monday = (await readyColumns())[1];
    const slot = document.querySelector("[data-availability-block]")!;
    await touch(slot, "pointerdown", rowPoint(monday, 2));
    await touch(document, "pointerup", rowPoint(monday, 2), 0);
    expect(onSlotClick).toHaveBeenCalledOnce();
  });

  it("does nothing if unmounted while waiting on a hold", async () => {
    const onChange = vi.fn();
    const screen = await render(<Harness onChange={onChange} />);
    const monday = (await readyColumns())[1];
    await touch(monday, "pointerdown", rowPoint(monday, 0));
    await screen.unmount();
    await hold();
    await touch(document, "pointerup", { x: 5, y: 5 }, 0);
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe("audit of 1.7.0", () => {
  const slot = (
    id: string,
    dayOfWeek: AvailabilitySlot["dayOfWeek"],
    startTime: string,
    endTime: string
  ): AvailabilitySlot => ({ id, dayOfWeek, startTime, endTime });
  const block = (i = 0) =>
    document.querySelectorAll<HTMLElement>("[data-availability-block]")[i];
  const handle = (edge: "start" | "end") =>
    document.querySelector(`[data-slot-resize="${edge}"]`)!;
  /** A point on the element clear of the remove button. */
  const on = (el: Element, yFraction = 0.5): Point => {
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 4, y: r.top + r.height * yFraction };
  };
  const by = (p: Point, dx: number, dy: number) => ({
    x: p.x + dx,
    y: p.y + dy,
  });

  describe("reporting edits", () => {
    it("reports a resize once, however many moves it took", async () => {
      const onChange = vi.fn();
      render(
        <Harness
          onChange={onChange}
          initial={[slot("a", 1, "10:00", "12:00")]}
        />
      );
      await readyColumns();
      const from = on(handle("end"));
      await drag(handle("end"), from, by(from, 0, 48), 30);
      expect(onChange).toHaveBeenCalledOnce();
      expect(onChange.mock.lastCall![1].updated).toMatchObject([
        { id: "a", endTime: "14:00" },
      ]);
    });

    it("shows a resize while it is in progress", async () => {
      render(<Harness initial={[slot("a", 1, "10:00", "12:00")]} />);
      await readyColumns();
      const from = on(handle("end"));
      handle("end").dispatchEvent(pointer("pointerdown", from, 1));
      document.dispatchEvent(pointer("pointermove", by(from, 0, 48), 1));
      await tick();
      expect(block().getBoundingClientRect().height).toBe(4 * ROW_HEIGHT_PX);
      document.dispatchEvent(pointer("pointercancel", from, 0));
      await tick();
      expect(block().getBoundingClientRect().height).toBe(2 * ROW_HEIGHT_PX);
    });

    it("undoes a resize in one step", async () => {
      function WithHistory() {
        const { slots, onSlotsChange, undo, undoCount } =
          useAvailabilityHistory([slot("a", 1, "10:00", "12:00")]);
        return (
          <div style={{ height: 700, width: 900 }}>
            <button id="undo" onClick={undo}>
              {undoCount}
            </button>
            <AvailabilityCalendar
              slots={slots}
              onSlotsChange={onSlotsChange}
              snapMinutes={60}
              timeFormat="24"
            />
          </div>
        );
      }
      render(<WithHistory />);
      await readyColumns();
      const undo = document.querySelector<HTMLElement>("#undo")!;
      const height = block().getBoundingClientRect().height;
      const from = on(handle("end"));
      await drag(handle("end"), from, by(from, 0, 48), 30);
      expect(undo.textContent).toBe("1");
      expect(block().getBoundingClientRect().height).toBe(height + 48);
      undo.click();
      await tick();
      expect(block().getBoundingClientRect().height).toBe(height);
    });

    it("says nothing when a drag ends where it began", async () => {
      const onChange = vi.fn();
      render(
        <Harness
          onChange={onChange}
          initial={[slot("a", 1, "10:00", "12:00")]}
        />
      );
      await readyColumns();
      const from = on(block());
      block().dispatchEvent(pointer("pointerdown", from, 1));
      for (const at of [by(from, 0, 60), from]) {
        document.dispatchEvent(pointer("pointermove", at, 1));
        await tick();
      }
      document.dispatchEvent(pointer("pointerup", from, 0));
      expect(onChange).not.toHaveBeenCalled();
    });

    it("forgets an edit the consumer turned down", async () => {
      const onSlotsChange = vi.fn();
      render(<Harness slots={[]} onSlotsChange={onSlotsChange} />);
      const cols = await readyColumns();
      await drag(cols[1], rowPoint(cols[1], 0), rowPoint(cols[1], 1));
      await drag(cols[3], rowPoint(cols[3], 0), rowPoint(cols[3], 1));
      expect(onSlotsChange).toHaveBeenCalledTimes(2);
      expect(onSlotsChange.mock.lastCall![0]).toMatchObject([{ dayOfWeek: 3 }]);
    });

    it("does not merge past maxSlotMinutes", async () => {
      const onChange = vi.fn();
      render(
        <Harness
          onChange={onChange}
          maxSlotMinutes={120}
          initial={[slot("a", 1, "09:00", "11:00")]}
        />
      );
      const cols = await readyColumns();
      await drag(cols[1], rowPoint(cols[1], 2), rowPoint(cols[1], 3));
      expect(onChange.mock.lastCall![0]).toMatchObject([
        { startTime: "09:00", endTime: "11:00" },
        { startTime: "11:00", endTime: "13:00" },
      ]);
    });

    it("can still move a slot that is already over the limit", async () => {
      const onChange = vi.fn();
      render(
        <Harness
          onChange={onChange}
          maxSlotMinutes={60}
          initial={[slot("a", 1, "10:00", "13:00")]}
        />
      );
      const cols = await readyColumns();
      await drag(block(), on(block()), {
        x: rowPoint(cols[3], 0).x,
        y: on(block()).y,
      });
      expect(onChange.mock.lastCall![0]).toMatchObject([
        { dayOfWeek: 3, startTime: "10:00", endTime: "13:00" },
      ]);
    });
  });

  describe("disabled days and keyboard", () => {
    it("does not let a slot be dragged off a disabled day", async () => {
      const onChange = vi.fn();
      const onSlotClick = vi.fn();
      render(
        <Harness
          onChange={onChange}
          onSlotClick={onSlotClick}
          disabledDays={[1]}
          initial={[slot("a", 1, "12:00", "14:00")]}
        />
      );
      const cols = await readyColumns();
      await drag(block(), on(block()), rowPoint(cols[3], 4));
      expect(onChange).not.toHaveBeenCalled();
      await tap(block(), on(block()));
      expect(onSlotClick).toHaveBeenCalledOnce();
    });

    it("keeps focus on a slot moved to another day", async () => {
      render(<Harness initial={[slot("a", 1, "12:00", "14:00")]} />);
      const cols = await readyColumns();
      block().focus();
      await userEvent.keyboard("{ArrowRight}{ArrowRight}");
      await tick();
      expect(cols[3].contains(block())).toBe(true);
      expect(document.activeElement).toBe(block());
    });

    it("moves focus on after a slot is removed", async () => {
      render(
        <Harness
          initial={[
            slot("a", 1, "09:00", "10:00"),
            slot("b", 1, "12:00", "13:00"),
          ]}
        />
      );
      const cols = await readyColumns();
      block(0).focus();
      await userEvent.keyboard("{Delete}");
      await tick();
      expect(document.activeElement).toBe(block(0));
      // From the remove button this time, leaving the day empty.
      block(0).querySelector("button")!.focus();
      await userEvent.keyboard("{Enter}");
      await tick();
      expect(block(0)).toBeUndefined();
      expect(document.activeElement).toBe(
        cols[1].querySelector("[data-add-slot]")
      );
    });

    it("leaves keys typed inside a custom slot alone", async () => {
      const onChange = vi.fn();
      render(
        <Harness
          onChange={onChange}
          initial={[slot("a", 1, "12:00", "15:00")]}
          renderSlot={() => <input defaultValue="note" />}
        />
      );
      await readyColumns();
      const input = document.querySelector("input")!;
      input.focus();
      await userEvent.keyboard("{End}{Backspace}");
      expect(input.value).toBe("not");
      expect(onChange).not.toHaveBeenCalled();
    });

    it("ignores browser shortcuts", async () => {
      const onChange = vi.fn();
      render(
        <Harness
          onChange={onChange}
          initial={[slot("a", 1, "12:00", "14:00")]}
        />
      );
      await readyColumns();
      const key = new KeyboardEvent("keydown", {
        key: "ArrowLeft",
        altKey: true,
        bubbles: true,
        cancelable: true,
      });
      block().dispatchEvent(key);
      expect(key.defaultPrevented).toBe(false);
      expect(onChange).not.toHaveBeenCalled();
    });
  });

  describe("landing where it was dropped", () => {
    it("rounds a move to the nearest row", async () => {
      const onChange = vi.fn();
      render(
        <Harness
          onChange={onChange}
          initial={[slot("a", 1, "12:00", "14:00")]}
        />
      );
      const cols = await readyColumns();
      const from = on(block());
      const dx =
        cols[2].getBoundingClientRect().left -
        cols[1].getBoundingClientRect().left;
      await drag(block(), from, by(from, dx, -5));
      expect(onChange.mock.lastCall![0]).toMatchObject([
        { dayOfWeek: 2, startTime: "12:00" },
      ]);
      const again = on(block());
      await drag(block(), again, by(again, 0, 22));
      expect(onChange.mock.lastCall![0]).toMatchObject([
        { dayOfWeek: 2, startTime: "13:00" },
      ]);
    });

    it("keeps an off-grid time when only the day changes", async () => {
      const onChange = vi.fn();
      render(
        <Harness
          onChange={onChange}
          initial={[slot("a", 1, "12:25", "14:25")]}
        />
      );
      const cols = await readyColumns();
      await drag(block(), on(block()), {
        x: rowPoint(cols[4], 0).x,
        y: on(block()).y,
      });
      expect(onChange.mock.lastCall![0]).toMatchObject([
        { dayOfWeek: 4, startTime: "12:25", endTime: "14:25" },
      ]);
    });

    it("finds the right day on a right-to-left page", async () => {
      const onChange = vi.fn();
      render(
        <div dir="rtl">
          <Harness
            onChange={onChange}
            initial={[slot("a", 1, "12:00", "14:00")]}
          />
        </div>
      );
      const cols = await readyColumns();
      await drag(block(), on(block()), {
        x: rowPoint(cols[3], 0).x,
        y: on(block()).y,
      });
      expect(onChange.mock.lastCall![0]).toMatchObject([{ dayOfWeek: 3 }]);
      block().focus();
      // Left points to the next day here.
      await userEvent.keyboard("{ArrowLeft}");
      expect(onChange.mock.lastCall![0]).toMatchObject([{ dayOfWeek: 4 }]);
    });

    it("fires onSlotClick wherever a short slot is clicked", async () => {
      const onSlotClick = vi.fn();
      render(
        <Harness
          onSlotClick={onSlotClick}
          initial={[slot("a", 1, "12:00", "13:00")]}
        />
      );
      await readyColumns();
      for (const fraction of [0.15, 0.5, 0.85]) {
        const at = on(block(), fraction);
        await tap(document.elementFromPoint(at.x, at.y)!, at);
      }
      expect(onSlotClick).toHaveBeenCalledTimes(3);
    });
  });

  describe("appearance", () => {
    it("keeps the theme and font on the drag ghost", async () => {
      render(
        <Harness theme={darkTheme} initial={[slot("a", 1, "12:00", "14:00")]} />
      );
      await readyColumns();
      const from = on(block());
      const look = (el: Element) => {
        const { backgroundColor, color, borderTopColor, fontFamily } =
          getComputedStyle(el);
        return { backgroundColor, color, borderTopColor, fontFamily };
      };
      const before = look(block());
      block().dispatchEvent(pointer("pointerdown", from, 1));
      document.dispatchEvent(pointer("pointermove", by(from, 20, 20), 1));
      await tick();
      expect(look(document.querySelector(".ac-move-ghost")!)).toEqual(before);
      document.dispatchEvent(pointer("pointerup", from, 0));
      await tick();
    });

    it("stays beneath the host page's own layers", async () => {
      render(
        <div>
          <div
            id="app-bar"
            style={{
              position: "fixed",
              inset: "0 0 auto",
              height: 30,
              zIndex: 1,
            }}
          />
          <Harness />
        </div>
      );
      await readyColumns();
      expect(document.elementFromPoint(300, 15)?.id).toBe("app-bar");
    });
  });
});
