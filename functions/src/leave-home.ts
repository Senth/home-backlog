import type { DocumentReference, Transaction } from "firebase-admin/firestore";
import { FieldPath, FieldValue } from "firebase-admin/firestore";
import { deletedOnLeave } from "./account-plan.js";
import {
	apiClientsCollection,
	dashboardsCollection,
	maxBatchWrites,
	nodesCollection,
} from "./firestore.js";
import { withDeletionClaim } from "./home-cascade.js";

export interface LeaveNode {
	id: string;
	visibility: string;
	status: string;
	parentId: string | null;
	ancestorIds: readonly string[];
	participantIds: readonly string[];
	assigneeIds: readonly string[];
	childCount: number;
	doneCount: number;
}

export function planLeaveHome(
	departing: ReadonlySet<string>,
	members: Readonly<Record<string, unknown>>,
	nodes: readonly LeaveNode[],
) {
	const deleted = new Set(
		nodes
			.filter((node) => deletedOnLeave(node, departing, members))
			.map((node) => node.id),
	);
	const remaining = Object.keys(members).filter((uid) => !departing.has(uid));
	const retained = nodes
		.filter((node) => !deleted.has(node.id))
		.map((node) => {
			const ancestorIds = node.ancestorIds.filter((id) => !deleted.has(id));
			return { node, ancestorIds, parentId: ancestorIds.at(-1) ?? null };
		});
	const counts = new Map<string, { childCount: number; doneCount: number }>();
	for (const { node, parentId } of retained) {
		if (parentId === null) continue;
		const count = counts.get(parentId) ?? { childCount: 0, doneCount: 0 };
		count.childCount += 1;
		if (node.status === "done") count.doneCount += 1;
		counts.set(parentId, count);
	}
	const updates = retained.flatMap(({ node, ancestorIds, parentId }) => {
		const participantIds = node.participantIds.filter(
			(uid) => !departing.has(uid),
		);
		const fields = {
			parentId,
			ancestorIds,
			...(counts.get(node.id) ?? { childCount: 0, doneCount: 0 }),
			participantIds:
				parentId === null &&
				node.visibility === "shared" &&
				participantIds.length === 0
					? remaining
					: participantIds,
			assigneeIds: node.assigneeIds.filter((uid) => !departing.has(uid)),
		};
		const changed = (Object.keys(fields) as (keyof typeof fields)[]).some(
			(key) => JSON.stringify(fields[key]) !== JSON.stringify(node[key]),
		);
		return changed ? [{ id: node.id, fields }] : [];
	});
	return { deleted: [...deleted], updates };
}

export async function leaveHome(
	home: DocumentReference,
	claimId: string,
	uid: string,
	members: Readonly<Record<string, unknown>>,
): Promise<void> {
	const nodes = home.collection(nodesCollection);
	const plan = planLeaveHome(
		new Set([uid]),
		members,
		(await nodes.get()).docs.map((node) => ({
			id: node.id,
			visibility: node.get("visibility"),
			status: node.get("status"),
			parentId: node.get("parentId") ?? null,
			ancestorIds: node.get("ancestorIds") ?? [],
			participantIds: node.get("participantIds") ?? [],
			assigneeIds: node.get("assigneeIds") ?? [],
			childCount: node.get("childCount") ?? 0,
			doneCount: node.get("doneCount") ?? 0,
		})),
	);
	const writes = [
		...plan.updates.map(
			({ id, fields }) =>
				(transaction: Transaction) =>
					transaction.update(nodes.doc(id), fields),
		),
		...plan.deleted.map(
			(id) => (transaction: Transaction) => transaction.delete(nodes.doc(id)),
		),
	];
	for (let start = 0; start < writes.length; start += maxBatchWrites)
		await withDeletionClaim(home, claimId, (transaction) => {
			for (const write of writes.slice(start, start + maxBatchWrites))
				write(transaction);
		});
	const clients = await home
		.collection(apiClientsCollection)
		.where("ownerUid", "==", uid)
		.get();
	await withDeletionClaim(home, claimId, (transaction) => {
		transaction.delete(home.collection(dashboardsCollection).doc(uid));
		for (const client of clients.docs) transaction.delete(client.ref);
	});
	await withDeletionClaim(home, claimId, (transaction) =>
		transaction.update(
			home,
			new FieldPath("members", uid),
			FieldValue.delete(),
			new FieldPath("memberProfiles", uid),
			FieldValue.delete(),
			new FieldPath("memberEmailHashes", uid),
			FieldValue.delete(),
		),
	);
}
