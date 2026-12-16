import type { DocumentData, Query } from "firebase/firestore";
import {
	arrayUnion,
	doc,
	getDoc,
	increment,
	onSnapshot,
	query,
	runTransaction,
	serverTimestamp,
	Timestamp,
	updateDoc,
	where,
} from "firebase/firestore";
import { deleteObject, ref, uploadBytesResumable } from "firebase/storage";
import { db, storage } from "@/config/firebase";
import { nodeRef, nodesRef } from "@/data/nodes";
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
import { downscaleImage } from "@/utils/downscale";

/**
 * Every Storage write and the node write that records it (#298).
 *
 * Thin on purpose, like `nodes.ts`: the type and size bound lives in
 * `models/attachment.ts`, the permission in `storage.rules`. The path an
 * object is uploaded to is the exact shape `storage.rules` allows — anything
 * else matches no rule, and would also inflate the home's byte counter with
 * an object nothing can list or clean up.
 *
 * **Storage has no offline queue** — unlike Firestore, an upload does not wait
 * for the shed to find signal, it fails. The caller disables the control
 * offline rather than letting a photo die in a stalled request; a half-working
 * queue is a follow-up of its own.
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

async function preparing<T>(step: string, work: Promise<T>): Promise<T> {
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
	const home = await preparing("quota", getDoc(doc(db, "homes", homeId)));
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
	onProgress?: (progress: AttachmentUploadProgress) => void,
): Promise<PreparedAttachment> {
	const reason = attachmentRefusal(file.contentType, file.size);
	if (reason !== null) throw refused(reason);

	onProgress?.({ phase: "preparing" });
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
		original = await preparing(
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

	const thumb = await preparing(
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

function entryWriteError(reason: unknown): unknown {
	return (reason as { code?: string } | null)?.code === "not-found"
		? refused("attachment-node-gone")
		: reason;
}

export async function sendPreparedAttachment(
	homeId: string,
	nodeId: string,
	uid: string,
	prepared: PreparedAttachment,
	onProgress?: (progress: AttachmentUploadProgress) => void,
	optimisticWrite?: {
		onError?: (reason: unknown) => void;
		homeAttachmentBytes?: number;
	},
): Promise<Attachment> {
	const bytes =
		optimisticWrite?.homeAttachmentBytes ??
		(await readHomeAttachmentBytes(homeId));
	if (bytes >= homeAttachmentCeiling) {
		throw refused("attachment-quota");
	}

	const { name, contentType, size, original, thumb } = prepared;
	const id = crypto.randomUUID();
	const path = attachmentPath(homeId, nodeId, id);
	const metadata = { customMetadata: { uploadedBy: uid } };

	const objects: string[] = [];
	const rollback = () =>
		Promise.allSettled(
			objects.map((objectPath) => deleteObject(ref(storage, objectPath))),
		);
	const upload = async (objectPath: string, bytes: Blob, step: string) => {
		const task = uploadBytesResumable(ref(storage, objectPath), bytes, {
			...metadata,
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
			objects.push(objectPath);
		} finally {
			clearTimeout(timer);
			unsubscribe();
		}
	};

	// `uploadedAt` cannot be a server timestamp inside an array element, so it
	// is the device's clock — it orders a list, it does not vouch for anything.
	const entry: Attachment = {
		id,
		path,
		name,
		contentType,
		hasThumbnail: thumb !== null,
		size,
		uploadedAt: Timestamp.fromDate(new Date()),
		uploadedBy: uid,
	};
	try {
		await upload(path, original, "original upload");
		if (thumb !== null) {
			await upload(thumbnailPathFor(path), thumb, "thumbnail upload");
		}
		const reference = nodeRef(homeId, nodeId);
		const changes = {
			attachments: arrayUnion(entry),
			attachmentCount: increment(1),
			updatedAt: serverTimestamp(),
		};
		if (optimisticWrite === undefined) {
			await updateDoc(reference, changes);
			return entry;
		}

		let unsubscribe = () => {};
		const local = new Promise<void>((resolve, reject) => {
			unsubscribe = onSnapshot(
				reference,
				{ source: "cache" },
				(snapshot) => {
					const entries = snapshot.get("attachments") as
						| Attachment[]
						| undefined;
					if (entries?.some((attachment) => attachment.id === id)) resolve();
				},
				reject,
			);
		});
		try {
			const written = updateDoc(reference, changes);
			await Promise.race([local, written]);
			void written.catch(async (reason: unknown) => {
				await rollback();
				optimisticWrite.onError?.(entryWriteError(reason));
			});
		} finally {
			unsubscribe();
		}
	} catch (reason) {
		// The bytes landed but the entry did not — a card deleted under the
		// upload, most likely. Left alone they are counted bytes nothing can
		// ever list, which is the orphan the path shape exists to prevent, so
		// the upload puts them back off the counter. Best effort: the original
		// refusal is what the caller hears either way.
		void rollback();
		throw entryWriteError(reason);
	}
	return entry;
}

export async function uploadAttachment(
	homeId: string,
	nodeId: string,
	uid: string,
	file: AttachmentFile,
	onProgress?: (progress: AttachmentUploadProgress) => void,
	onError?: (reason: unknown) => void,
	homeAttachmentBytes?: number,
): Promise<Attachment> {
	const prepared = await prepareAttachment(file, onProgress);
	return sendPreparedAttachment(homeId, nodeId, uid, prepared, onProgress, {
		onError,
		homeAttachmentBytes,
	});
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

	const drop = (path: string) =>
		deleteObject(ref(storage, path)).catch((reason) => {
			if (
				(reason as { code?: string } | null)?.code !==
				"storage/object-not-found"
			)
				throw reason;
		});

	await drop(attachment.path);
	if (hasImagePreview(attachment)) {
		await drop(thumbnailPathFor(attachment.path));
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
