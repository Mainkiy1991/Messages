export function nextProfileFields(input: {
  dirty: boolean;
  ownProfile: { name: string; about: string } | null;
  current: { name: string; about: string };
}): { name: string; about: string } {
  if (input.dirty) return input.current;
  return input.ownProfile ?? { name: "", about: "" };
}
