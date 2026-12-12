export function shouldShowFloatingDay(
  previousTop: number,
  currentTop: number,
): boolean {
  return currentTop < previousTop;
}

export function computeFloatingDay(
  separators: { top: number; label: string }[],
  floatTop: number,
  floatHeight: number,
  gap = 4,
): { index: number; label: string; offset: number } | null {
  let currentIndex = -1;
  for (let index = 0; index < separators.length; index += 1) {
    if (separators[index]!.top <= floatTop - 1) {
      currentIndex = index;
    } else {
      break;
    }
  }
  if (currentIndex === -1) return null;

  const next = separators[currentIndex + 1];
  const offset = next
    ? Math.min(0, next.top - (floatTop + floatHeight + gap))
    : 0;
  return {
    index: currentIndex,
    label: separators[currentIndex]!.label,
    offset,
  };
}

export function createFloatingDayHideTimer(onHide: () => void) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const cancel = () => {
    if (timer === null) return;
    clearTimeout(timer);
    timer = null;
  };

  return {
    schedule() {
      cancel();
      timer = setTimeout(() => {
        timer = null;
        onHide();
      }, 1000);
    },
    cancel,
    dispose: cancel,
  };
}
