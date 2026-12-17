import type { DocumentReference } from "firebase-admin/firestore";
import { HttpsError, onCall } from "firebase-functions/v2/https";
import { deletedOnLeave } from "./account-plan.js";
import { db, homesCollection, nodesCollection } from "./firestore.js";
import {
	claimActive,
	deletionClaim,
	releaseDeletionClaim,
} from "./home-cascade.js";
import { leaveHome, readLeavePlan } from "./leave-home.js";
import { region } from "./options.js";

function authorize(
	members: Record<string, unknown>,
	caller: string,
	uid: string,
): void {
	if (!Object.hasOwn(members, caller) || !Object.hasOwn(members, uid))
		throw new HttpsError("permission-denied", "Not a member of this home.");
	if (uid !== caller && members[caller] !== "owner")
		throw new HttpsError(
			"permission-denied",
			"Only an admin can remove someone else.",
		);
	if (
		members[uid] === "owner" &&
		!Object.keys(members).some(
			(other) => other !== uid && members[other] === "owner",
		)
	)
		throw new HttpsError("failed-precondition", "last-admin");
}

async function countPrivateCards(
	home: DocumentReference,
	uid: string,
	members: Record<string, unknown>,
): Promise<number> {
	const nodes = await home
		.collection(nodesCollection)
		.where("participantIds", "array-contains", uid)
		.get();
	return nodes.docs.filter((node) =>
		deletedOnLeave(
			{
				visibility: node.get("visibility"),
				participantIds: node.get("participantIds"),
			},
			new Set([uid]),
			members,
		),
	).length;
}

export const removeMember = onCall(
	{ region, timeoutSeconds: 540 },
	async (request) => {
		const caller = request.auth?.uid;
		if (!caller)
			throw new HttpsError(
				"unauthenticated",
				"Only a signed-in user can remove a member.",
			);
		const input = request.data as {
			homeId?: unknown;
			uid?: unknown;
			dryRun?: unknown;
			expectedPrivateCards?: unknown;
		} | null;
		const homeId = input?.homeId;
		const uid = input?.uid;
		const dryRun = input?.dryRun;
		const expected = input?.expectedPrivateCards;
		if (
			typeof homeId !== "string" ||
			!homeId ||
			homeId.includes("/") ||
			typeof uid !== "string" ||
			!uid ||
			uid.length > 128 ||
			uid.includes("/") ||
			typeof dryRun !== "boolean" ||
			(!dryRun && (!Number.isSafeInteger(expected) || (expected as number) < 0))
		)
			throw new HttpsError("invalid-argument", "Invalid member removal.");

		const ref = db.collection(homesCollection).doc(homeId);
		if (dryRun) {
			const members = (await ref.get()).get("members") ?? {};
			authorize(members, caller, uid);
			return { privateCards: await countPrivateCards(ref, uid, members) };
		}

		const claim = deletionClaim();
		const members = await db.runTransaction(async (transaction) => {
			const home = await transaction.get(ref);
			const current: Record<string, unknown> = home.get("members") ?? {};
			authorize(current, caller, uid);
			if (claimActive(home.get("deletionClaim")))
				throw new HttpsError("failed-precondition", "blocked");
			transaction.update(ref, { deletionClaim: claim });
			return current;
		});
		try {
			const plan = await readLeavePlan(ref, uid, members);
			const privateCards = plan.deleted.length;
			if (privateCards !== expected)
				throw new HttpsError("failed-precondition", "count-changed", {
					privateCards,
				});
			await leaveHome(ref, claim.id, plan);
			return { privateCards };
		} finally {
			await releaseDeletionClaim(ref, claim.id);
		}
	},
);
