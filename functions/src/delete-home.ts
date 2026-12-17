import {
	AggregateField,
	type DocumentReference,
} from "firebase-admin/firestore";
import { HttpsError, onCall } from "firebase-functions/v2/https";
import {
	db,
	homesCollection,
	locationsCollection,
	nodesCollection,
} from "./firestore.js";
import {
	claimActive,
	deleteHomeTree,
	deletionClaim,
	releaseDeletionClaim,
} from "./home-cascade.js";
import { region } from "./options.js";

function sameHomeName(typed: string, name: string): boolean {
	const fold = (value: string) => value.normalize("NFC").trim().toLowerCase();
	return fold(typed) === fold(name);
}

async function countContents(home: DocumentReference) {
	const nodes = home.collection(nodesCollection);
	const [cards, places, files] = await Promise.all([
		nodes.count().get(),
		home.collection(locationsCollection).count().get(),
		nodes.aggregate({ sum: AggregateField.sum("attachmentCount") }).get(),
	]);
	return {
		cards: cards.data().count,
		places: places.data().count,
		files: files.data().sum,
	};
}

function authorize(members: Record<string, unknown> | undefined, uid: string) {
	if (members?.[uid] !== "owner")
		throw new HttpsError(
			"permission-denied",
			"Only an admin can delete a home.",
		);
}

export const deleteHome = onCall(
	{ region, timeoutSeconds: 540 },
	async (request) => {
		const uid = request.auth?.uid;
		if (!uid) {
			throw new HttpsError(
				"unauthenticated",
				"Only a signed-in user can delete a home.",
			);
		}

		const input = request.data as {
			homeId?: unknown;
			dryRun?: unknown;
			name?: unknown;
			expected?: Record<string, unknown> | null;
		} | null;
		const homeId = input?.homeId;
		const dryRun = input?.dryRun;
		const name = input?.name;
		const expected = input?.expected;
		if (
			typeof homeId !== "string" ||
			!homeId ||
			homeId.includes("/") ||
			typeof dryRun !== "boolean" ||
			(!dryRun &&
				(typeof name !== "string" ||
					!["cards", "places", "files"].every((key) => {
						const count = expected?.[key];
						return Number.isSafeInteger(count) && (count as number) >= 0;
					})))
		) {
			throw new HttpsError("invalid-argument", "Invalid home deletion.");
		}

		const ref = db.collection(homesCollection).doc(homeId);
		if (dryRun) {
			authorize((await ref.get()).get("members"), uid);
			return countContents(ref);
		}

		const claim = deletionClaim();
		await db.runTransaction(async (transaction) => {
			const home = await transaction.get(ref);
			authorize(home.get("members"), uid);
			if (claimActive(home.get("deletionClaim")))
				throw new HttpsError("failed-precondition", "blocked");
			if (!sameHomeName(name as string, home.get("name") ?? ""))
				throw new HttpsError("failed-precondition", "name-mismatch");
			transaction.update(ref, { deletionClaim: claim });
		});

		try {
			const contents = await countContents(ref);
			if (
				contents.cards !== expected?.cards ||
				contents.places !== expected.places ||
				contents.files !== expected.files
			)
				throw new HttpsError("failed-precondition", "count-changed", contents);
			await deleteHomeTree(homeId, claim.id);
		} finally {
			await releaseDeletionClaim(ref, claim.id);
		}
	},
);
