import type { DocumentReference, Transaction } from "firebase-admin/firestore";
import { FieldPath, FieldValue } from "firebase-admin/firestore";
import { getStorage } from "firebase-admin/storage";
import { deletedOnLeave } from "./account-plan.js";
import {
	apiClientsCollection,
	dashboardsCollection,
	nodesCollection,
} from "./firestore.js";
import {
	withDeletionClaim,
	writeBytes,
	writeUnderClaim,
} from "./home-cascade.js";
import { bucket } from "./options.js";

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

export async function readLeavePlan(
	home: DocumentReference,
	uid: string,
	members: Readonly<Record<string, unknown>>,
) {
	const snapshots = (await home.collection(nodesCollection).get()).docs;
	return {
		uid,
		snapshots,
		...planLeaveHome(
			new Set([uid]),
			members,
			snapshots.map((node) => ({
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
		),
	};
}

export type LeavePlan = Awaited<ReturnType<typeof readLeavePlan>>;

async function deleteStrandedUploads(home: DocumentReference, plan: LeavePlan) {
	const deleted = new Set(plan.deleted);
	const kept = new Set(
		plan.snapshots
			.filter((node) => !deleted.has(node.id))
			.flatMap((node) =>
				((node.get("attachments") ?? []) as { id: string }[]).map(
					({ id }) => id,
				),
			),
	);
	const [files] = await getStorage()
		.bucket(bucket)
		.getFiles({ prefix: `${home.path}/${nodesCollection}/` });
	await Promise.all(
		files
			.filter(
				(file) =>
					file.metadata.metadata?.uploadedBy === plan.uid &&
					!kept.has(
						(file.name.split("/")[4] ?? "").replace(/_thumb\.jpg$/, ""),
					),
			)
			.map((file) => file.delete({ ignoreNotFound: true })),
	);
}

export async function leaveHome(
	home: DocumentReference,
	claimId: string,
	plan: LeavePlan,
): Promise<void> {
	const nodes = home.collection(nodesCollection);
	const stored = new Map(
		plan.snapshots.map((node) => [node.id, node.data()] as const),
	);
	const [dashboard, clients] = await Promise.all([
		home.collection(dashboardsCollection).doc(plan.uid).get(),
		home
			.collection(apiClientsCollection)
			.where("ownerUid", "==", plan.uid)
			.get(),
	]);
	await writeUnderClaim(home, claimId, [
		...plan.updates.map(({ id, fields }) => ({
			bytes: writeBytes(nodes.doc(id).path, stored.get(id)),
			write: (transaction: Transaction) =>
				transaction.update(nodes.doc(id), fields),
		})),
		...plan.deleted.map((id) => ({
			bytes: writeBytes(nodes.doc(id).path, stored.get(id)),
			write: (transaction: Transaction) => transaction.delete(nodes.doc(id)),
		})),
		...[dashboard, ...clients.docs].map((snapshot) => ({
			bytes: writeBytes(snapshot.ref.path, snapshot.data()),
			write: (transaction: Transaction) => transaction.delete(snapshot.ref),
		})),
	]);
	await deleteStrandedUploads(home, plan);
	await withDeletionClaim(home, claimId, (transaction) =>
		transaction.update(
			home,
			new FieldPath("members", plan.uid),
			FieldValue.delete(),
			new FieldPath("memberProfiles", plan.uid),
			FieldValue.delete(),
			new FieldPath("memberEmailHashes", plan.uid),
			FieldValue.delete(),
		),
	);
}
