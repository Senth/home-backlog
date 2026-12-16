import type { QueuedUpload } from "@/models/upload-queue";

let uploads: QueuedUpload[] = [];

export async function open(): Promise<void> {}

export async function requestPersistentStorage(): Promise<void> {}

export async function put(upload: QueuedUpload): Promise<void> {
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
