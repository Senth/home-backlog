import { randomUUID } from "node:crypto";
import type { DocumentReference, Transaction } from "firebase-admin/firestore";
import { Timestamp } from "firebase-admin/firestore";
import { HttpsError } from "firebase-functions/v2/https";
import { db, homesCollection, maxBatchWrites } from "./firestore.js";

const maxDeletionBytes = 2 * 1024 * 1024;
const indexSizeMultiplier = 4;

export function attachmentIds(attachments: unknown): string[] {
	return Array.isArray(attachments)
		? attachments.flatMap((entry) =>
				typeof entry?.id === "string" ? [entry.id] : [],
			)
		: [];
}

export function deletionClaim() {
	return {
		id: randomUUID(),
		expiresAt: Timestamp.fromMillis(Date.now() + 600_000),
	};
}

export function claimActive(claim: unknown): boolean {
	const expiresAt = (claim as { expiresAt?: Timestamp } | null)?.expiresAt;
	return expiresAt instanceof Timestamp && expiresAt.toMillis() > Date.now();
}

export async function withDeletionClaim<T>(
	home: DocumentReference,
	id: string,
	write: (transaction: Transaction) => T | Promise<T>,
): Promise<T> {
	return db.runTransaction(async (transaction) => {
		const current = (await transaction.get(home)).get("deletionClaim");
		if (current?.id !== id || !claimActive(current))
			throw new HttpsError("failed-precondition", "blocked");
		return write(transaction);
	});
}

export async function releaseDeletionClaim(
	home: DocumentReference,
	id: string,
): Promise<void> {
	await db.runTransaction(async (transaction) => {
		const snapshot = await transaction.get(home);
		if (snapshot.get("deletionClaim")?.id === id)
			transaction.update(home, {
				"deletionClaim.expiresAt": Timestamp.fromMillis(0),
			});
	});
}

export function writeBytes(path: string, data: unknown): number {
	return (
		Buffer.byteLength(JSON.stringify(data ?? {})) * indexSizeMultiplier +
		Buffer.byteLength(path) +
		1024
	);
}

export interface ClaimedWrite {
	bytes: number;
	write: (transaction: Transaction) => void;
}

export async function writeUnderClaim(
	home: DocumentReference,
	claimId: string,
	writes: readonly ClaimedWrite[],
): Promise<void> {
	async function commit(chunk: readonly ClaimedWrite[]): Promise<void> {
		try {
			await withDeletionClaim(home, claimId, (transaction) => {
				for (const { write } of chunk) write(transaction);
			});
		} catch (error) {
			if (
				chunk.length === 1 ||
				!(error instanceof Error) ||
				!("code" in error) ||
				error.code !== 3 ||
				!/transaction.*(?:size|too big|too large)|(?:size|too big|too large).*transaction/i.test(
					error.message,
				)
			)
				throw error;
			const middle = Math.floor(chunk.length / 2);
			await commit(chunk.slice(0, middle));
			await commit(chunk.slice(middle));
		}
	}
	for (let first = 0; first < writes.length; ) {
		let end = first;
		let bytes = 0;
		while (end < writes.length && end - first < maxBatchWrites) {
			if (end > first && bytes + writes[end].bytes > maxDeletionBytes) break;
			bytes += writes[end].bytes;
			end++;
		}
		await commit(writes.slice(first, end));
		first = end;
	}
}

export async function deleteHomeTree(
	homeId: string,
	claimId: string,
): Promise<void> {
	const home = db.collection(homesCollection).doc(homeId);
	async function drain(parent: DocumentReference): Promise<void> {
		for (const collection of await parent.listCollections()) {
			const documents = await collection.listDocuments();
			for (const document of documents) await drain(document);
			for (let start = 0; start < documents.length; start += maxBatchWrites) {
				const snapshots = await db.getAll(
					...documents.slice(start, start + maxBatchWrites),
				);
				await writeUnderClaim(
					home,
					claimId,
					snapshots.map((snapshot) => ({
						bytes: writeBytes(snapshot.ref.path, snapshot.data()),
						write: (transaction) => transaction.delete(snapshot.ref),
					})),
				);
			}
		}
	}
	await drain(home);
	await withDeletionClaim(home, claimId, (transaction) =>
		transaction.delete(home),
	);
}
