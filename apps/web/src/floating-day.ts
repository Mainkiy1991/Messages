export function shouldShowFloatingDay(
  previousTop: number,
  currentTop: number,
): boolean {
  return currentTop < previousTop;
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
