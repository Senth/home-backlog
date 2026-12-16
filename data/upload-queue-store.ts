import type { QueuedUpload } from "@/models/upload-queue";

let uploads: QueuedUpload[] = [];
const deletions = new Map<string, string | null>();

export async function open(): Promise<void> {}

export async function requestPersistentStorage(): Promise<void> {}

export async function put(upload: QueuedUpload): Promise<void> {
	if (deletions.get(upload.uid) === null)
		throw new Error("Account was deleted");
	uploads = [...uploads.filter((item) => item.id !== upload.id), upload];
}

export async function get(id: string): Promise<QueuedUpload | undefined> {
	return uploads.find((item) => item.id === id);
}

async function remove(id: string): Promise<void> {
	uploads = uploads.filter((item) => item.id !== id);
}

export { remove as delete };

export async function listByUid(uid: string): Promise<QueuedUpload[]> {
	return uploads.filter((item) => item.uid === uid);
}

export async function beginAccountDeletion(uid: string) {
	const receipt = deletions.get(uid);
	if (receipt === null) throw new Error("Account was deleted");
	if (receipt) return { receipt, fresh: false };
	const next = crypto.randomUUID();
	deletions.set(uid, next);
	return { receipt: next, fresh: true };
}

export async function cancelAccountDeletion(
	uid: string,
	receipt: string,
): Promise<void> {
	if (deletions.get(uid) === receipt) deletions.delete(uid);
}

export async function pendingAccountDeletions() {
	return Array.from(deletions).flatMap(([uid, receipt]) =>
		receipt ? [{ uid, receipt }] : [],
	);
}

export async function purgeDeletedUploads(uid: string): Promise<void> {
	deletions.set(uid, null);
	uploads = uploads.filter((upload) => upload.uid !== uid);
}
