import type { DocumentData, DocumentSnapshot, Query } from "firebase/firestore";
import {
	arrayUnion,
	doc,
	getDocFromCache,
	getDocFromServer,
	query,
	runTransaction,
	serverTimestamp,
	Timestamp,
	where,
} from "firebase/firestore";
import {
	deleteObject,
	getMetadata,
	ref,
	uploadBytesResumable,
} from "firebase/storage";
import { db, storage } from "@/config/firebase";
import { nodeRef, nodesRef } from "@/data/nodes";
import { withOutboxLock } from "@/data/outbox-store";
import type { AttachmentUploadProgress } from "@/models/attachment";
import {
	attachmentPath,
	attachmentRefusal,
	hasImagePreview,
	homeAttachmentCeiling,
	isImageType,
	maxImageEdge,
	thumbnailEdge,
	thumbnailPathFor,
} from "@/models/attachment";
import type { Attachment } from "@/models/node";
import { toNode } from "@/models/node";
import { classifyUploadError, type QueuedUpload } from "@/models/upload-queue";
import { downscaleImage } from "@/utils/downscale";

/**
 * Every Storage write and the node write that records it (#298).
 *
 * Thin on purpose, like `nodes.ts`: the type and size bound lives in
 * `models/attachment.ts`, the permission in `storage.rules`. The path an
 * object is uploaded to is the exact shape `storage.rules` allows — anything
 * else matches no rule, and would also inflate the home's byte counter with
 * an object nothing can list or clean up.
 */

/** The one reason a refused upload carries, mapped to a sentence by the screen. */
function refused(code: string): Error {
	const error = new Error(`The attachment was refused: ${code}.`);
	(error as { code?: string }).code = code;
	return error;
}

function stalled(step: string): Error {
	console.info(`[upload] stalled at ${step}`);
	return refused("attachment-stalled");
}

async function bounded<T>(step: string, work: Promise<T>): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([
			work,
			new Promise<never>((_resolve, reject) => {
				timer = setTimeout(() => reject(stalled(step)), 15_000);
			}),
		]);
	} finally {
		clearTimeout(timer);
	}
}

export async function readHomeAttachmentBytes(homeId: string): Promise<number> {
	const home = await bounded(
		"quota",
		getDocFromServer(doc(db, "homes", homeId)),
	);
	const bytes = home.get("attachmentBytes");
	return typeof bytes === "number" ? bytes : 0;
}

type AttachmentFile = {
	name: string;
	contentType: string;
	size: number;
	blob: Blob;
};

export type PreparedAttachment = {
	name: string;
	contentType: string;
	size: number;
	original: Blob;
	thumb: Blob | null;
};

export async function prepareAttachment(
	file: AttachmentFile,
): Promise<PreparedAttachment> {
	const reason = attachmentRefusal(file.contentType, file.size);
	if (reason !== null) throw refused(reason);

	const unchanged = {
		name: file.name,
		contentType: file.contentType,
		size: file.blob.size,
		original: file.blob,
		thumb: null,
	};
	if (!isImageType(file.contentType)) return unchanged;

	let original: Blob;
	try {
		original = await bounded(
			"original",
			downscaleImage(file.blob, maxImageEdge),
		);
	} catch (reason) {
		// A desktop browser handed an iPhone's HEIC cannot decode it to
		// re-encode — refusing the upload would lose the photo outright,
		// where keeping the original keeps it for every browser that can.
		if ((reason as { code?: string } | null)?.code !== "image-decode") {
			throw reason;
		}
		try {
			await file.blob.slice(0, 1).arrayBuffer();
		} catch {
			throw refused("attachment-unreadable");
		}
		return unchanged;
	}

	const thumb = await bounded(
		"thumbnail",
		downscaleImage(file.blob, thumbnailEdge),
	);
	return {
		name: file.name,
		contentType: "image/jpeg",
		size: original.size,
		original,
		thumb,
	};
}

function errorCode(reason: unknown): string | undefined {
	return (reason as { code?: string } | null)?.code;
}

async function dropObject(homeId: string, path: string): Promise<void> {
	try {
		await deleteObject(ref(storage, path));
	} catch (reason) {
		if (errorCode(reason) !== "storage/object-not-found") throw reason;
	}
	homeReservations.get(homeId)?.landed.delete(path);
}

type Checkpoint = (
	changes: Pick<
		QueuedUpload,
		"storageStarted" | "commitPending" | "cleanupPaths"
	>,
) => Promise<void>;

async function rollback(
	homeId: string,
	paths: readonly string[],
	checkpoint: Checkpoint,
	onlyThesePaths = false,
): Promise<void> {
	if (!paths.length && !onlyThesePaths) return;
	const settled = onlyThesePaths
		? { storageStarted: false, commitPending: false }
		: {};
	await checkpoint({ ...settled, cleanupPaths: paths });
	const outcomes = await Promise.allSettled(
		paths.map((path) =>
			bounded(
				"cleanup",
				withOutboxLock(
					`upload-cleanup:${path}`,
					() => dropObject(homeId, path),
					async () => {
						throw refused("attachment-stalled");
					},
				),
			),
		),
	);
	const remaining = paths.filter(
		(_, index) => outcomes[index].status === "rejected",
	);
	await checkpoint({ cleanupPaths: remaining });
	if (remaining.length) throw refused("attachment-stalled");
}

function objectsFor(item: QueuedUpload) {
	const path = attachmentPath(item.homeId, item.nodeId, item.id);
	const original = { path, blob: item.original, step: "original upload" };
	return item.thumb
		? [
				original,
				{
					path: thumbnailPathFor(path),
					blob: item.thumb,
					step: "thumbnail upload",
				},
			]
		: [original];
}

const landedReservationMs = 30_000;
type LandedReservation = { size: number; expiresAt: number };

const homeReservations = new Map<
	string,
	{
		baseline: number;
		reserved: number;
		landed: Map<string, LandedReservation>;
	}
>();

function reserveBytes(
	homeId: string,
	bytes: number,
	needed: number,
	readStartedAt: number,
) {
	const reservation = homeReservations.get(homeId) ?? {
		baseline: bytes,
		reserved: 0,
		landed: new Map<string, LandedReservation>(),
	};
	reservation.baseline = Math.min(reservation.baseline, bytes);
	let landed = 0;
	for (const [path, { size, expiresAt }] of reservation.landed) {
		if (expiresAt <= readStartedAt) reservation.landed.delete(path);
		else landed += size;
	}
	if (!reservation.reserved && bytes >= reservation.baseline + landed) {
		reservation.landed.clear();
		reservation.baseline = bytes;
	}
	const allocated = reservation.landed.size
		? Math.max(bytes, reservation.baseline + landed)
		: bytes;
	if (bytes >= homeAttachmentCeiling || bytes + needed > homeAttachmentCeiling)
		throw refused("attachment-quota");
	if (allocated + reservation.reserved + needed > homeAttachmentCeiling)
		throw refused("attachment-stalled");
	reservation.reserved += needed;
	homeReservations.set(homeId, reservation);
	return reservation;
}

function commitKey(item: QueuedUpload): string {
	return `upload-commit:${item.id}`;
}

function commitUncertain(item: QueuedUpload) {
	return (
		item.commitPending ?? (item.storageStarted && !item.cleanupPaths?.length)
	);
}

function inspectCard(item: QueuedUpload, snapshot: DocumentSnapshot) {
	return snapshot.exists()
		? {
				exists: true,
				entry: toNode(snapshot).attachments.find(({ id }) => id === item.id),
			}
		: { exists: false };
}

async function reconcile(item: QueuedUpload) {
	const reference = nodeRef(item.homeId, item.nodeId);
	const read = async () => {
		const snapshot = await bounded("card read", getDocFromServer(reference));
		return inspectCard(item, snapshot);
	};
	if (!commitUncertain(item)) return read();
	return withOutboxLock(
		commitKey(item),
		async () => {
			const result = await read();
			if (result.entry) return result;
			return bounded(
				"commit fence",
				runTransaction(db, async (transaction) => {
					const current = inspectCard(item, await transaction.get(reference));
					if (current.exists && !current.entry) {
						transaction.update(reference, { updatedAt: serverTimestamp() });
					}
					return current;
				}),
			);
		},
		async () => {
			const result = await read();
			if (!result.entry) throw refused("attachment-stalled");
			return result;
		},
	);
}

export async function removeQueuedAttachment(
	item: QueuedUpload,
	checkpoint: Checkpoint,
): Promise<void> {
	if (commitUncertain(item) && (await reconcile(item)).entry) return;
	const paths = item.storageStarted
		? objectsFor(item).map(({ path }) => path)
		: (item.cleanupPaths ?? []);
	await rollback(item.homeId, paths, checkpoint, paths.length > 0);
}

async function waitForPendingCard(reference: ReturnType<typeof nodeRef>) {
	const cached = await bounded("card cache", getDocFromCache(reference)).catch(
		(reason) => {
			if (errorCode(reason) !== "unavailable") throw reason;
			return undefined;
		},
	);
	if (
		cached?.exists() &&
		cached.metadata.hasPendingWrites &&
		cached.get("createdAt") == null
	)
		throw refused("attachment-stalled");
}

export async function sendPreparedAttachment(
	item: QueuedUpload,
	checkpoint: Checkpoint,
	onProgress?: (progress: AttachmentUploadProgress) => void,
): Promise<Attachment> {
	const { homeId, nodeId, uid, id, name, contentType, size, thumb } = item;
	const reference = nodeRef(homeId, nodeId);
	await waitForPendingCard(reference);
	const { exists, entry: committed } = await reconcile(item);
	if (committed) return committed;

	const objects = objectsFor(item);
	if (!exists) {
		await rollback(
			homeId,
			item.storageStarted
				? objects.map(({ path }) => path)
				: (item.cleanupPaths ?? []),
			checkpoint,
			true,
		);
		throw refused("attachment-node-gone");
	}
	await rollback(homeId, item.cleanupPaths ?? [], checkpoint);

	const missing = [];
	const uploaded: string[] = [];
	for (const object of objects) {
		if (item.storageStarted) {
			try {
				await bounded("object read", getMetadata(ref(storage, object.path)));
				uploaded.push(object.path);
				continue;
			} catch (reason) {
				if (errorCode(reason) !== "storage/object-not-found") throw reason;
			}
		}
		missing.push(object);
	}

	const needed = missing.reduce((bytes, { blob }) => bytes + blob.size, 0);
	let reservation: ReturnType<typeof reserveBytes> | undefined;
	if (missing.length > 0) {
		const readStartedAt = Date.now();
		const bytes = await readHomeAttachmentBytes(homeId);
		try {
			reservation = reserveBytes(homeId, bytes, needed, readStartedAt);
		} catch (reason) {
			if (errorCode(reason) === "attachment-quota")
				await rollback(homeId, uploaded, checkpoint, true);
			throw reason;
		}
	}

	let reserved = needed;
	const upload = async ({ path, blob, step }: (typeof objects)[number]) => {
		const task = uploadBytesResumable(ref(storage, path), blob, {
			customMetadata: { uploadedBy: uid },
			contentType,
		});
		let timer: ReturnType<typeof setTimeout> | undefined;
		let transferred = 0;
		let unsubscribe = () => {};
		try {
			await Promise.race([
				Promise.resolve(task),
				new Promise<never>((_resolve, reject) => {
					const reset = () => {
						clearTimeout(timer);
						timer = setTimeout(() => {
							reject(stalled(step));
							task.cancel();
						}, 30_000);
					};
					reset();
					unsubscribe = task.on("state_changed", (snapshot) => {
						if (snapshot.bytesTransferred > transferred) {
							reset();
						}
						transferred = snapshot.bytesTransferred;
						onProgress?.({
							phase: "uploading",
							bytesTransferred: snapshot.bytesTransferred,
							totalBytes: snapshot.totalBytes,
						});
					});
				}),
			]);
			uploaded.push(path);
			if (reservation && blob.size) {
				reservation.landed.set(path, {
					size: blob.size,
					expiresAt: Date.now() + landedReservationMs,
				});
				reservation.reserved -= blob.size;
				reserved -= blob.size;
			}
		} finally {
			clearTimeout(timer);
			unsubscribe();
		}
	};

	const entry: Attachment = {
		id,
		path: objects[0].path,
		name,
		contentType,
		hasThumbnail: thumb !== null,
		size,
		uploadedAt: Timestamp.fromDate(new Date()),
		uploadedBy: uid,
	};
	let expired = false;
	let committing = false;
	let writeStarted = false;
	let expireUnwritten: (() => void) | undefined;
	try {
		if (missing.length && !item.storageStarted) {
			await checkpoint({ storageStarted: true, commitPending: false });
		}
		for (const object of missing) await upload(object);
		committing = true;
		const commit = withOutboxLock(
			commitKey(item),
			async () => {
				if (expired) throw refused("attachment-stalled");
				const unwritten = new Promise<never>((_resolve, reject) => {
					expireUnwritten = () => {
						if (!writeStarted) reject(refused("attachment-stalled"));
					};
				});
				const writing = Promise.resolve().then(() =>
					runTransaction(
						db,
						async (transaction) => {
							const snapshot = await transaction.get(reference);
							if (expired) throw refused("attachment-stalled");
							if (!snapshot.exists()) {
								await waitForPendingCard(reference);
								throw refused("attachment-node-gone");
							}
							const { attachments } = toNode(snapshot);
							const existing = attachments.find(
								(attachment) => attachment.id === id,
							);
							if (existing) return existing;
							await checkpoint({ commitPending: true });
							if (expired) throw refused("attachment-stalled");
							writeStarted = true;
							transaction.update(reference, {
								attachments: arrayUnion(entry),
								attachmentCount: attachments.length + 1,
								updatedAt: serverTimestamp(),
							});
							return entry;
						},
						{ maxAttempts: 1 },
					),
				);
				return Promise.race([writing, unwritten]);
			},
			async () => {
				throw refused("attachment-stalled");
			},
		);
		return await bounded("entry write", commit);
	} catch (reason) {
		const code = errorCode(reason);
		if (committing && code === "failed-precondition")
			throw refused("attachment-stalled");
		const permanent = classifyUploadError(reason).kind === "permanent";
		if (
			!committing ||
			code === "not-found" ||
			code === "attachment-node-gone" ||
			code === "permission-denied"
		) {
			await rollback(homeId, uploaded, checkpoint, permanent);
		}
		throw code === "not-found" ? refused("attachment-node-gone") : reason;
	} finally {
		expired = true;
		expireUnwritten?.();
		if (reservation) reservation.reserved -= reserved;
	}
}

/**
 * One attachment, out: the node entry first — the count and the list are what
 * every other surface reads — then both objects. The entry write is a
 * transaction that recomputes `attachmentCount` from the array it just read,
 * so deleting the same attachment twice, or from two devices, decrements
 * nothing — a counter that had drifted is repaired to the array's truth
 * rather than marched one further from it, and the `attachmentCount > 0`
 * inventory queries cannot lose a card to that drift. A card already gone
 * counts nothing to remove; its bytes still drop, and the not-found is the
 * outcome wanted. Any other Storage failure is rethrown, because an entry
 * removed but bytes left behind is a quota leak the next reader should hear
 * about.
 */
export async function deleteAttachment(
	homeId: string,
	nodeId: string,
	attachment: Attachment,
): Promise<void> {
	await runTransaction(db, async (transaction) => {
		const snapshot = await transaction.get(nodeRef(homeId, nodeId));
		if (!snapshot.exists()) return;
		const node = toNode(snapshot);
		const remaining = node.attachments.filter(
			(entry) => entry.id !== attachment.id,
		);
		if (remaining.length === node.attachments.length) return;
		transaction.update(nodeRef(homeId, nodeId), {
			attachments: remaining,
			attachmentCount: remaining.length,
			updatedAt: serverTimestamp(),
		});
	});

	await dropObject(homeId, attachment.path);
	if (hasImagePreview(attachment)) {
		await dropObject(homeId, thumbnailPathFor(attachment.path));
	}
}

/*
 * ---------------------------------------------------------------------------
 * The inventory's query pair (#298)
 * ---------------------------------------------------------------------------
 *
 * One question, two listeners, the same shape every board is read with: the
 * read rule's two disjuncts, one query each. `attachmentCount > 0` is the
 * only way to ask for cards that carry attachments — Firestore cannot ask
 * whether an array is non-empty — and it is what keeps a household of a few
 * thousand cards from being read whole to find its handful of attached ones.
 *
 * No `orderBy`: the screen sorts client-side (largest, or newest), which
 * keeps the composite indexes to the two the pair needs. The home's true
 * total is the counter on the home document, which includes the private
 * cards neither query can see — the gap is stated on the screen rather than
 * hidden.
 */

/** Q-1 — every shared card that carries attachments. */
export function sharedInventoryQuery(homeId: string): Query<DocumentData> {
	return query(
		nodesRef(homeId),
		where("attachmentCount", ">", 0),
		where("visibility", "==", "shared"),
	);
}

/** Q-2 — the same, through the read rule's second disjunct. */
export function participatingInventoryQuery(
	homeId: string,
	uid: string,
): Query<DocumentData> {
	return query(
		nodesRef(homeId),
		where("attachmentCount", ">", 0),
		where("participantIds", "array-contains", uid),
	);
}
