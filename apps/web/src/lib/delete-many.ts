export type DeleteManyResult =
  | { status: "done"; remainingIds: string[] }
  | { status: "failed"; remainingIds: string[] }
  | { status: "cancelled"; remainingIds: string[] };

export type DeleteManyItemResult = { ok: boolean; error?: string };

export type DeleteManyOptions = {
  deleteMessage: (id: string) => Promise<DeleteManyItemResult>;
  isCancelled?: () => boolean;
};

/**
 * Deletes own rows one by one in the given feed order. Rows that are already
 * gone (`unknown_message`, `not_deletable`) are skipped. Any other failure
 * stops the run and returns the failed row with everything after it, so a
 * repeat can continue from there. The cancel check runs before every request.
 */
export async function deleteManyInOrder(
  ids: readonly string[],
  options: DeleteManyOptions,
): Promise<DeleteManyResult> {
  const isCancelled = options.isCancelled ?? (() => false);
  for (let index = 0; index < ids.length; index++) {
    if (isCancelled()) {
      return { status: "cancelled", remainingIds: ids.slice(index) };
    }
    const result = await options.deleteMessage(ids[index]!);
    if (result.ok) continue;
    if (result.error === "unknown_message" || result.error === "not_deletable")
      continue;
    return { status: "failed", remainingIds: ids.slice(index) };
  }
  return { status: "done", remainingIds: [] };
}
