/**
 * Which home the app opens into.
 *
 * The ladder, in order:
 *
 * ```
 * persisted home id, and I am still a member of it  → that home
 * exactly one home                                   → that home
 * no homes                                           → null, so /homes onboards
 * several homes, no valid persisted id               → null, so /homes asks
 * ```
 *
 * Falling back to "the first home" for the last case was rejected: with two
 * homes and no answer, picking one silently is how Ingrid records cabin work on
 * the house board. Returning null sends her one level up to a screen that names
 * both, which is a question rather than a guess.
 *
 * Losing the active home while the app runs — removed, or the home deleted —
 * drops back to /homes even with one home left, so nobody lands on a board they
 * did not choose without seeing why. `seenIds` is every home this session has
 * shown; a persisted id among them that is gone now is that loss.
 */
export function resolveActiveHomeId(
	homeIds: readonly string[],
	persistedId: string | null,
	seenIds: ReadonlySet<string>,
): string | null {
	if (persistedId !== null && homeIds.includes(persistedId)) return persistedId;
	if (persistedId !== null && seenIds.has(persistedId)) return null;
	if (homeIds.length === 1) return homeIds[0];
	return null;
}
