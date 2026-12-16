import type { AttachmentErrorKey } from "@/models/attachment";
import { attachmentErrorKey } from "@/models/attachment";

export type UploadQueueStatus = "waiting" | "uploading" | "failed";
export const maxConcurrentUploads = 3;

export function uploadQueueKey(uid: string): string {
	return `upload-queue:${uid}`;
}

export interface QueuedUpload {
	id: string;
	uid: string;
	homeId: string;
	nodeId: string;
	name: string;
	contentType: string;
	size: number;
	original: Blob;
	thumb: Blob | null;
	createdAt: number;
	attempts: number;
	status: UploadQueueStatus;
	failureKey: AttachmentErrorKey | null;
	retryAt?: number;
	storageStarted?: boolean;
	commitPending?: boolean;
	cleanupPaths?: readonly string[];
}

export type UploadErrorKind = "transient" | "permanent";

export interface UploadErrorClassification {
	kind: UploadErrorKind;
	failureKey: AttachmentErrorKey;
}

const retryDelays = [1000, 5000, 15000, 30000] as const;

export function retryDelay(attempts: number): number {
	const index = Number.isFinite(attempts)
		? Math.min(Math.max(Math.floor(attempts), 0), retryDelays.length - 1)
		: 0;
	return retryDelays[index] ?? 30000;
}

export function classifyUploadError(error: unknown): UploadErrorClassification {
	const rawCode = (error as { code?: unknown } | null)?.code;
	const code = typeof rawCode === "string" ? rawCode : undefined;
	const transient =
		code === "attachment-stalled" ||
		code === "unavailable" ||
		code === "deadline-exceeded" ||
		code === "aborted" ||
		code === "cancelled" ||
		code === "unknown" ||
		code === "internal" ||
		code === "resource-exhausted" ||
		code === "unauthenticated" ||
		code === "storage/unavailable" ||
		code === "storage/retry-limit-exceeded" ||
		code === "retry-limit-exceeded" ||
		(error instanceof TypeError &&
			["Failed to fetch", "Network request failed", "Load failed"].includes(
				error.message,
			));
	return {
		kind: transient ? "transient" : "permanent",
		failureKey:
			code === "permission-denied"
				? "detail.attachmentsRefused"
				: attachmentErrorKey(error),
	};
}

export function waitingFor(
	nodeId: string,
	items: readonly QueuedUpload[],
): QueuedUpload[] {
	return items.filter(
		(item) =>
			item.nodeId === nodeId &&
			(item.status === "waiting" || item.status === "uploading"),
	);
}

export function failedFor(
	nodeId: string,
	items: readonly QueuedUpload[],
): QueuedUpload[] {
	return items.filter(
		(item) => item.nodeId === nodeId && item.status === "failed",
	);
}

export function countForUser(
	uid: string,
	items: readonly QueuedUpload[],
): number {
	return items.filter((item) => item.uid === uid).length;
}
