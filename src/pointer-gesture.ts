/** Callbacks for a tracked pointer gesture. */
export interface PointerGestureHandlers {
  /** Fired for each move belonging to this pointer. */
  onMove?: (event: PointerEvent) => void;
  /** Fired once on pointerup, after the listeners are removed. */
  onEnd: (event: PointerEvent) => void;
  /**
   * Fired once on pointercancel, after the listeners are removed. The browser
   * cancels a pointer when it takes the touch over, to scroll for instance, so
   * this must never be treated as the user finishing the gesture.
   */
  onCancel?: () => void;
}

/** How long a finger must rest before a touch becomes a drag. */
export const TOUCH_HOLD_MS = 250;

/** Movement within that time that means the user is scrolling instead. */
const TOUCH_HOLD_TOLERANCE_PX = 8;

/**
 * Tracks one pointer from press to release on `document`.
 *
 * Every drag in the calendar needs the same three listeners, registered in the
 * capture phase with a non-passive `pointermove` so it can be prevented, all
 * filtered to a single `pointerId`, and all torn down together. Repeating that
 * per gesture invites the one bug that matters here: forgetting to abort, which
 * leaves a drag live after the pointer is gone.
 *
 * Listeners go on `document` rather than the element because a drag routinely
 * travels outside the column it began in.
 *
 * @param pointerId - Only events from this pointer are delivered.
 * @returns A function that removes every listener. Safe to call more than once.
 */
export function trackPointerGesture(
  pointerId: number,
  { onMove, onEnd, onCancel }: PointerGestureHandlers
): () => void {
  const controller = new AbortController();
  const { signal } = controller;

  const moveOptions: AddEventListenerOptions = {
    signal,
    capture: true,
    passive: false,
  };
  const endOptions: AddEventListenerOptions = { signal, capture: true };

  const handleMove = (event: PointerEvent) => {
    if (event.pointerId !== pointerId) return;
    onMove?.(event);
  };
  const handleEnd = (event: PointerEvent) => {
    if (event.pointerId !== pointerId) return;
    controller.abort();
    onEnd(event);
  };
  const handleCancel = (event: PointerEvent) => {
    if (event.pointerId !== pointerId) return;
    controller.abort();
    onCancel?.();
  };

  document.addEventListener("pointermove", handleMove, moveOptions);
  document.addEventListener("pointerup", handleEnd, endOptions);
  document.addEventListener("pointercancel", handleCancel, endOptions);

  return () => controller.abort();
}

/**
 * Starts a drag from a pointerdown, waiting for a hold when it came from touch.
 *
 * A mouse press can only mean a drag, so it begins at once. A finger on the
 * grid is more often scrolling, so the drag begins only after it has rested
 * for {@link TOUCH_HOLD_MS}. Moving sooner leaves the touch to the browser, and
 * lifting sooner is a tap, which runs the gesture start to finish in place.
 *
 * @param begin - Sets up the drag and returns its handlers. Not called at all
 *   if the touch turns out to be a scroll.
 * @returns A function that abandons the gesture. Safe to call more than once.
 */
export function startPointerGesture(
  down: {
    pointerId: number;
    pointerType: string;
    clientX: number;
    clientY: number;
  },
  begin: () => PointerGestureHandlers
): () => void {
  const { pointerId, clientX, clientY } = down;
  if (down.pointerType === "mouse") {
    return trackPointerGesture(pointerId, begin());
  }

  // A long press also opens the context menu on some platforms, which would
  // cancel the pointer just as the drag begins.
  const menu = new AbortController();
  document.addEventListener("contextmenu", (e) => e.preventDefault(), {
    signal: menu.signal,
    capture: true,
  });

  const stopWaiting = trackPointerGesture(pointerId, {
    onMove: (event) => {
      const dx = event.clientX - clientX;
      const dy = event.clientY - clientY;
      if (dx * dx + dy * dy > TOUCH_HOLD_TOLERANCE_PX ** 2) stop();
    },
    onEnd: (event) => {
      stop();
      begin().onEnd(event);
    },
    onCancel: () => stop(),
  });
  let stopDragging = () => {};

  const timer = setTimeout(() => {
    stopWaiting();
    const { onMove, onEnd, onCancel } = begin();
    stopDragging = trackPointerGesture(pointerId, {
      onMove,
      onEnd: (event) => {
        menu.abort();
        onEnd(event);
      },
      onCancel: () => {
        menu.abort();
        onCancel?.();
      },
    });
  }, TOUCH_HOLD_MS);

  function stop() {
    clearTimeout(timer);
    menu.abort();
    stopWaiting();
    stopDragging();
  }
  return stop;
}
