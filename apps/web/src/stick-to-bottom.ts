export function computeStickScrollTop({
  distanceFromBottom,
  scrollHeight,
  clientHeight,
}: {
  distanceFromBottom: number;
  scrollHeight: number;
  clientHeight: number;
}): number {
  return Math.max(0, scrollHeight - clientHeight - distanceFromBottom);
}
