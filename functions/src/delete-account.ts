import { createHash } from "node:crypto";
import { getAuth } from "firebase-admin/auth";
import { type DocumentReference, FieldPath } from "firebase-admin/firestore";
import { HttpsError, onCall } from "firebase-functions/v2/https";
import { planAccountDeletion } from "./account-plan.js";
import {
	apiKeysCollection,
	db,
	homesCollection,
	nodesCollection,
	usersCollection,
} from "./firestore.js";
import {
	claimActive,
	deleteHomeTree,
	deletionClaim,
	releaseDeletionClaim,
} from "./home-cascade.js";
import { type LeavePlan, leaveHome, readLeavePlan } from "./leave-home.js";
import { region } from "./options.js";

function receiptRef(uid: string, receipt: unknown) {
	if (
		typeof receipt !== "string" ||
		!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(receipt)
	)
		throw new HttpsError("invalid-argument", "Invalid deletion receipt.");
	const id = createHash("sha256")
		.update(JSON.stringify([uid, receipt]))
		.digest("hex");
	return db.collection("accountDeletionReceipts").doc(id);
}

export const deleteAccount = onCall(
	{ region, timeoutSeconds: 540 },
	async (request) => {
		const input = request.data as {
			dryRun?: unknown;
			uid?: unknown;
			deletionReceipt?: unknown;
			checkDeletionReceipt?: unknown;
			expected?: unknown;
		} | null;
		if (input?.checkDeletionReceipt !== undefined) {
			if (typeof input.uid !== "string" || !input.uid || input.uid.length > 128)
				throw new HttpsError("invalid-argument", "Invalid account ID.");
			const receipt = await receiptRef(
				input.uid,
				input.checkDeletionReceipt,
			).get();
			if (!receipt.exists) return false;
			try {
				await getAuth().getUser(input.uid);
				return false;
			} catch (error) {
				if ((error as { code?: string }).code === "auth/user-not-found")
					return true;
				throw error;
			}
		}
		const uid = request.auth?.uid;
		if (!uid) {
			throw new HttpsError(
				"unauthenticated",
				"Only a signed-in user can delete their account.",
			);
		}
		const dryRun = input?.dryRun;
		if (typeof dryRun !== "boolean") {
			throw new HttpsError("invalid-argument", "dryRun must be a boolean.");
		}
		const expected = input?.expected;
		if (
			!dryRun &&
			!(
				Array.isArray(expected) &&
				expected.every(
					(home) =>
						typeof home?.homeId === "string" &&
						["delete", "leave"].includes(home.outcome) &&
						Number.isSafeInteger(home.privateCardsDeleted) &&
						home.privateCardsDeleted >= 0,
				)
			)
		)
			throw new HttpsError("invalid-argument", "Invalid deletion plan.");
		if (input?.uid !== undefined && input.uid !== uid)
			throw new HttpsError(
				"permission-denied",
				"The signed-in account changed.",
			);
		const receipt =
			!dryRun && input?.deletionReceipt !== undefined
				? receiptRef(uid, input.deletionReceipt)
				: undefined;

		const userRef = db.collection(usersCollection).doc(uid);
		const membershipQuery = db
			.collection(homesCollection)
			.where(new FieldPath("members", uid), "in", ["owner", "member"]);
		const [membership, keys] = await Promise.all([
			membershipQuery.get(),
			userRef.collection(apiKeysCollection).get(),
		]);
		const homes = await Promise.all(
			membership.docs.map(async (home) => {
				const participants = await home.ref
					.collection(nodesCollection)
					.where("participantIds", "array-contains", uid)
					.get();
				return {
					homeId: home.id,
					name: home.get("name") as string,
					members: home.get("members") as Record<string, string>,
					memberProfiles: home.get("memberProfiles") ?? {},
					nodes: participants.docs.map((node) => ({
						visibility: node.get("visibility") as string,
						participantIds: node.get("participantIds") as string[],
					})),
				};
			}),
		);
		let plan = planAccountDeletion({
			uid,
			homes,
			apiKeys: keys.docs.map((key) => ({ name: key.get("name") as string })),
		});
		if (dryRun) return plan;
		if (plan.homes.some((home) => home.outcome === "blocked")) {
			throw new HttpsError("failed-precondition", "blocked");
		}
		const authTime = request.auth?.token.auth_time;
		if (
			typeof authTime !== "number" ||
			!Number.isFinite(authTime) ||
			Date.now() / 1000 - authTime > 300
		) {
			throw new HttpsError("failed-precondition", "recent-login");
		}

		const claim = deletionClaim();
		const claimed = await db.runTransaction(async (transaction) => {
			const current = await transaction.get(membershipQuery);
			const currentHomes = current.docs.map((home) => ({
				homeId: home.id,
				name: home.get("name") as string,
				members: home.get("members") as Record<string, string>,
				memberProfiles: home.get("memberProfiles") ?? {},
				nodes:
					homes.find((previous) => previous.homeId === home.id)?.nodes ?? [],
				ref: home.ref,
			}));
			const currentPlan = planAccountDeletion({
				uid,
				homes: currentHomes,
				apiKeys: plan.apiKeys,
			});
			if (
				currentPlan.homes.some((home) => home.outcome === "blocked") ||
				current.docs.some((home) => claimActive(home.get("deletionClaim")))
			) {
				throw new HttpsError("failed-precondition", "blocked");
			}
			for (const home of current.docs)
				transaction.update(home.ref, { deletionClaim: claim });
			return { homes: currentHomes, plan: currentPlan };
		});
		plan = claimed.plan;
		try {
			const leaves: [DocumentReference, LeavePlan][] = [];
			for (const entry of plan.homes) {
				const home = claimed.homes.find(
					({ homeId }) => homeId === entry.homeId,
				);
				if (entry.outcome !== "leave" || !home) continue;
				const leave = await readLeavePlan(home.ref, uid, home.members);
				leaves.push([home.ref, leave]);
				entry.privateCardsDeleted = leave.deleted.length;
			}
			const shown = new Map(
				(expected as typeof plan.homes).map((home) => [home.homeId, home]),
			);
			if (
				shown.size !== plan.homes.length ||
				plan.homes.some((home) => {
					const seen = shown.get(home.homeId);
					return (
						seen?.outcome !== home.outcome ||
						(home.outcome === "leave" &&
							seen.privateCardsDeleted !== home.privateCardsDeleted)
					);
				})
			)
				throw new HttpsError("failed-precondition", "count-changed", plan);
			for (const [ref, leave] of leaves) await leaveHome(ref, claim.id, leave);
			for (const home of plan.homes.filter(
				(home) => home.outcome === "delete",
			)) {
				await deleteHomeTree(home.homeId, claim.id);
			}
			const email = request.auth?.token.email;
			if (typeof email === "string" && email.trim()) {
				const hash = createHash("sha256")
					.update(
						email.trim().replace(/[A-Z]/g, (letter) => letter.toLowerCase()),
					)
					.digest("hex");
				const invites = await db
					.collectionGroup("invites")
					.where("emailHash", "==", hash)
					.get();
				for (const invite of invites.docs) await invite.ref.delete();
			}
			await db.recursiveDelete(userRef);
			if (receipt) await receipt.set({});
			try {
				await getAuth().deleteUser(uid);
			} catch (error) {
				if ((error as { code?: string }).code !== "auth/user-not-found")
					throw error;
			}
			return plan;
		} finally {
			for (const home of claimed.homes)
				await releaseDeletionClaim(home.ref, claim.id);
		}
	},
);
