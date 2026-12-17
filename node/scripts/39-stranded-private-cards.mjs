#!/usr/bin/env node

process.env.GCLOUD_PROJECT ??= "home-backlog";

const apply = process.argv.includes("--apply");
const lib = new URL("../../functions/lib/", import.meta.url);
const { db, homesCollection, nodesCollection, maxBatchWrites } = await import(
	new URL("firestore.js", lib)
);
const { claimActive, deletionClaim, releaseDeletionClaim, withDeletionClaim } =
	await import(new URL("home-cascade.js", lib));
const { planLeaveHome } = await import(new URL("leave-home.js", lib));

const totals = { homes: 0, stranded: 0, reparented: 0, updated: 0 };

async function plan(home, members) {
	const nodes = (await home.collection(nodesCollection).get()).docs.map(
		(node) => ({
			id: node.id,
			visibility: node.get("visibility"),
			status: node.get("status"),
			parentId: node.get("parentId") ?? null,
			ancestorIds: node.get("ancestorIds") ?? [],
			participantIds: node.get("participantIds") ?? [],
			assigneeIds: node.get("assigneeIds") ?? [],
			childCount: node.get("childCount") ?? 0,
			doneCount: node.get("doneCount") ?? 0,
		}),
	);
	const departing = new Set(
		nodes
			.flatMap((node) => [...node.participantIds, ...node.assigneeIds])
			.filter((uid) => !Object.hasOwn(members, uid)),
	);
	if (departing.size === 0) return null;
	const result = planLeaveHome(departing, members, nodes);
	const parents = new Map(nodes.map((node) => [node.id, node.parentId]));
	return {
		...result,
		exMembers: departing.size,
		reparented: result.updates.filter(
			({ id, fields }) => fields.parentId !== parents.get(id),
		).length,
	};
}

function report(home, result) {
	totals.homes += 1;
	totals.stranded += result.deleted.length;
	totals.reparented += result.reparented;
	totals.updated += result.updates.length;
	console.log(
		`${home.id}: ${result.exMembers} ex-members, ${result.deleted.length} stranded cards, ${result.reparented} children to re-parent, ${result.updates.length} cards to update`,
	);
}

async function applyPlan(home) {
	const claim = deletionClaim();
	const members = await db.runTransaction(async (transaction) => {
		const snapshot = await transaction.get(home);
		if (claimActive(snapshot.get("deletionClaim")))
			throw new Error(`${home.id}: another cleanup holds the claim`);
		transaction.update(home, { deletionClaim: claim });
		return snapshot.get("members") ?? {};
	});
	try {
		const result = await plan(home, members);
		if (!result) return;
		report(home, result);
		const nodes = home.collection(nodesCollection);
		const writes = [
			...result.updates.map(
				({ id, fields }) =>
					(transaction) =>
						transaction.update(nodes.doc(id), fields),
			),
			...result.deleted.map(
				(id) => (transaction) => transaction.delete(nodes.doc(id)),
			),
		];
		for (let start = 0; start < writes.length; start += maxBatchWrites)
			await withDeletionClaim(home, claim.id, (transaction) => {
				for (const write of writes.slice(start, start + maxBatchWrites))
					write(transaction);
			});
	} finally {
		await releaseDeletionClaim(home, claim.id);
	}
}

for (const home of (await db.collection(homesCollection).get()).docs) {
	const result = await plan(home.ref, home.get("members") ?? {});
	if (!result || (result.deleted.length === 0 && result.updates.length === 0))
		continue;
	if (apply) await applyPlan(home.ref);
	else report(home.ref, result);
}

console.log(
	`${totals.homes} homes, ${totals.stranded} stranded cards, ${totals.reparented} children to re-parent, ${totals.updated} cards to update. ${apply ? "Written." : "Dry run, nothing written."}`,
);

await db.terminate();
