import type { QueuedUpload } from "@/models/upload-queue";
import {
	classifyUploadError,
	countForUser,
	failedFor,
	retryDelay,
	waitingFor,
} from "@/models/upload-queue";

const oneByte = 1;

function upload(overrides: Partial<QueuedUpload> = {}): QueuedUpload {
	return {
		id: "upload",
		uid: "user",
		homeId: "home",
		nodeId: "node",
		name: "photo.jpg",
		contentType: "image/jpeg",
		size: oneByte,
		original: new Blob(),
		thumb: null,
		createdAt: 0,
		attempts: 0,
		status: "waiting",
		failureKey: null,
		...overrides,
	};
}

describe("upload queue model", () => {
	it("backs off by attempt and caps delay at thirty seconds", () => {
		expect([0, 1, 2, 3, 10].map(retryDelay)).toEqual([
			1000, 5000, 15000, 30000, 30000,
		]);
		expect(retryDelay(-1)).toBe(1000);
	});

	it.each([
		[{ code: "attachment-stalled" }, "transient", "detail.attachmentsStalled"],
		[
			{ code: "storage/retry-limit-exceeded" },
			"transient",
			"detail.attachmentsFailed",
		],
		[{ code: "unavailable" }, "transient", "detail.attachmentsFailed"],
		[{ code: "deadline-exceeded" }, "transient", "detail.attachmentsFailed"],
		[{ code: "internal" }, "transient", "detail.attachmentsFailed"],
		[{ code: "storage/unavailable" }, "transient", "detail.attachmentsFailed"],
		[new TypeError("Failed to fetch"), "transient", "detail.attachmentsFailed"],
		[{ code: "attachment-quota" }, "permanent", "detail.attachmentsQuota"],
		[
			{ code: "storage/unauthorized" },
			"permanent",
			"detail.attachmentsRefused",
		],
		[{ code: "permission-denied" }, "permanent", "detail.attachmentsRefused"],
		[
			{ code: "attachment-unreadable" },
			"permanent",
			"detail.attachmentsUnreadable",
		],
		[{ code: "node-not-found" }, "permanent", "detail.attachmentsFailed"],
		[
			new TypeError("Programming error"),
			"permanent",
			"detail.attachmentsFailed",
		],
	])("classifies %p", (error, kind, failureKey) => {
		expect(classifyUploadError(error)).toEqual({ kind, failureKey });
	});

	it("returns active and failed uploads for a node separately", () => {
		const items = [
			upload({ id: "waiting" }),
			upload({ id: "uploading", status: "uploading" }),
			upload({ id: "failed", status: "failed" }),
			upload({ id: "other-node", nodeId: "other" }),
		];

		expect(waitingFor("node", items).map((item) => item.id)).toEqual([
			"waiting",
			"uploading",
		]);
		expect(failedFor("node", items).map((item) => item.id)).toEqual(["failed"]);
	});

	it("counts every queue status for one user only", () => {
		expect(
			countForUser("user", [
				upload(),
				upload({ id: "failed", status: "failed" }),
				upload({ id: "other-user", uid: "other" }),
			]),
		).toBe(2);
	});
});
