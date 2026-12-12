export function createFloatingDayHideTimer(onHide: () => void) {
  let timer: ReturnType<typeof setTimeout> | null = null;

  return {
    schedule() {
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        onHide();
      }, 1000);
    },
    dispose() {
      if (timer === null) return;
      clearTimeout(timer);
      timer = null;
    },
  };
}
