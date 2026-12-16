import type { Attachment, Node } from "@/models/node";
import { newNodeData } from "@/models/node";
import type { QueuedUpload } from "@/models/upload-queue";

jest.mock("@/config/firebase", () => ({
	db: {},
	storage: {},
}));

jest.mock("firebase/firestore", () => {
	const getQuota = jest.fn(async () => ({ get: () => 0 }));
	const getCard = jest.fn();
	return {
		arrayRemove: jest.fn((value: unknown) => ({ __op: "arrayRemove", value })),
		arrayUnion: jest.fn((value: unknown) => ({ __op: "arrayUnion", value })),
		collection: jest.fn(() => ({})),
		doc: jest.fn((_root, ...segments) => ({ id: "ref", segments })),
		getQuota,
		getCard,
		getDocFromCache: jest.fn(),
		getDocFromServer: (ref: { segments: string[] }) =>
			ref.segments.length === 2 ? getQuota() : getCard(),
		query: jest.fn((value: unknown) => value),
		runTransaction: jest.fn(),
		serverTimestamp: jest.fn(() => "server-timestamp"),
		Timestamp: { fromDate: jest.fn(() => "timestamp") },
		where: jest.fn(),
	};
});

jest.mock("firebase/storage", () => ({
	deleteObject: jest.fn(async () => undefined),
	getMetadata: jest.fn(),
	ref: jest.fn((_storage: unknown, path: string) => ({ path })),
	uploadBytesResumable: jest.fn(() =>
		Object.assign(Promise.resolve(), {
			on: jest.fn(() => jest.fn()),
			cancel: jest.fn(),
		}),
	),
}));

jest.mock("@/utils/downscale", () => ({
	downscaleImage: jest.fn(async () => new Blob([new ArrayBuffer(400)])),
}));

import {
	deleteAttachment,
	prepareAttachment,
	readHomeAttachmentBytes,
	removeQueuedAttachment,
	sendPreparedAttachment as sendQueued,
} from "@/data/attachments";
import { attachmentErrorKey, homeAttachmentCeiling } from "@/models/attachment";

const {
	arrayUnion,
	getQuota: getDoc,
	getDocFromCache,
	getCard: getDocFromServer,
	runTransaction,
} = jest.requireMock("firebase/firestore") as {
	arrayUnion: jest.Mock;
	getQuota: jest.Mock;
	getDocFromCache: jest.Mock;
	getCard: jest.Mock;
	runTransaction: jest.Mock;
};
const { uploadBytesResumable, deleteObject, getMetadata } = jest.requireMock(
	"firebase/storage",
) as {
	uploadBytesResumable: jest.Mock;
	deleteObject: jest.Mock;
	getMetadata: jest.Mock;
};
const { downscaleImage } = jest.requireMock("@/utils/downscale") as {
	downscaleImage: jest.Mock;
};

const oneMb = 1024 * 1024;
const photoBytes = 3 * oneMb;
const ceiling = 20 * oneMb;
const documentBytes = 123;

function aFile(over: Record<string, unknown> = {}) {
	return {
		name: "badrum.jpg",
		contentType: "image/jpeg",
		size: photoBytes,
		blob: { size: photoBytes } as unknown as Blob,
		...over,
	};
}

function anAttachment(over: Partial<Attachment> = {}): Attachment {
	return {
		id: "att-1",
		path: "homes/home/nodes/node/att-1",
		name: "badrum.jpg",
		contentType: "image/jpeg",
		size: oneMb,
		uploadedAt: null,
		uploadedBy: "me",
		...over,
	};
}

function snapshot(attachments: Attachment[] = []) {
	return { exists: () => true, id: "node", data: () => ({ attachments }) };
}

function queued(
	prepared: Awaited<ReturnType<typeof prepareAttachment>>,
	id = "queued",
): QueuedUpload {
	return {
		...prepared,
		id,
		homeId: "home",
		nodeId: "node",
		uid: "me",
		createdAt: 0,
		status: "waiting",
		attempts: 0,
		failureKey: null,
	};
}

const updateEntry = jest.fn();
const checkpoint = jest.fn(async () => {});

function sendPreparedAttachment(
	prepared: Awaited<ReturnType<typeof prepareAttachment>>,
	onProgress?: Parameters<typeof sendQueued>[2],
) {
	return sendQueued(queued(prepared), checkpoint, onProgress);
}

beforeEach(() => {
	getDoc.mockReset().mockResolvedValue({ get: () => 0 });
	runTransaction.mockReset();
	getDocFromCache.mockRejectedValue({ code: "unavailable" });
	getDocFromServer.mockResolvedValue(snapshot());
	getMetadata.mockRejectedValue({ code: "storage/object-not-found" });
	runTransaction.mockImplementation(async (_db, work) =>
		work({ get: async () => snapshot(), update: updateEntry }),
	);
});

describe("attachment quota", () => {
	it("reserves space for both prepared objects before uploading either", async () => {
		const prepared = await prepareAttachment(aFile());
		getDoc.mockResolvedValueOnce({
			get: () => homeAttachmentCeiling - prepared.original.size,
		});
		await expect(sendPreparedAttachment(prepared)).rejects.toMatchObject({
			code: "attachment-quota",
		});
		expect(uploadBytesResumable).not.toHaveBeenCalled();
	});

	it("reads the home quota", async () => {
		getDoc.mockResolvedValueOnce({ get: () => documentBytes });
		await expect(readHomeAttachmentBytes("home")).resolves.toBe(documentBytes);
		expect(getDoc).toHaveBeenCalledTimes(1);
	});

	it("refuses even a zero-byte upload at the home's byte ceiling", async () => {
		const blob = new Blob();
		const prepared = await prepareAttachment(
			aFile({
				contentType: "text/plain",
				size: blob.size,
				blob,
			}),
		);
		getDoc.mockResolvedValueOnce({
			get: (field: string) =>
				field === "attachmentBytes" ? homeAttachmentCeiling : 0,
		});

		await expect(sendPreparedAttachment(prepared)).rejects.toMatchObject({
			code: "attachment-quota",
		});
		expect(getDoc).toHaveBeenCalledTimes(1);
		expect(uploadBytesResumable).not.toHaveBeenCalled();
		expect(updateEntry).not.toHaveBeenCalled();
	});

	it("reserves remaining home bytes while another send is active", async () => {
		const prepared = await prepareAttachment(aFile());
		getDoc.mockResolvedValue({ get: () => homeAttachmentCeiling - 800 });
		let finish!: () => void;
		try {
			uploadBytesResumable.mockReturnValueOnce(
				Object.assign(
					new Promise<void>((resolve) => {
						finish = resolve;
					}),
					{
						on: jest.fn(() => jest.fn()),
						cancel: jest.fn(),
					},
				),
			);
			const first = sendPreparedAttachment(prepared);
			await expect(
				sendQueued(queued(prepared, "second"), checkpoint),
			).rejects.toMatchObject({ code: "attachment-stalled" });
			expect(uploadBytesResumable).toHaveBeenCalledTimes(1);
			finish();
			await first;
			await expect(
				sendQueued(queued(prepared, "second"), checkpoint),
			).rejects.toMatchObject({ code: "attachment-stalled" });
			getDoc.mockResolvedValue({ get: () => homeAttachmentCeiling });
			await expect(
				sendQueued(queued(prepared, "second"), checkpoint),
			).rejects.toMatchObject({ code: "attachment-quota" });
			expect(uploadBytesResumable).toHaveBeenCalledTimes(2);
		} finally {
			getDoc.mockResolvedValue({ get: () => 0 });
		}
	});

	it("rechecks quota and releases landed bytes when a deletion masks their counter increase", async () => {
		const item = async (id: string, size: number) => ({
			...queued(
				await prepareAttachment(
					aFile({
						contentType: "text/plain",
						blob: new Blob([new ArrayBuffer(size)]),
					}),
				),
				id,
			),
			homeId: "offset-counter",
		});
		const first = await item("first", 80);
		const second = await item("second", 50);
		const now = jest.spyOn(Date, "now").mockReturnValue(0);
		try {
			getDoc.mockResolvedValue({ get: () => homeAttachmentCeiling - 100 });
			await sendQueued(first, checkpoint);

			getDoc.mockResolvedValue({ get: () => homeAttachmentCeiling - 90 });
			await expect(sendQueued(second, checkpoint)).rejects.toMatchObject({
				code: "attachment-stalled",
			});
			expect(uploadBytesResumable).toHaveBeenCalledTimes(1);

			now.mockReturnValue(30_000);
			await expect(sendQueued(second, checkpoint)).resolves.toMatchObject({
				id: second.id,
			});
			expect(getDoc).toHaveBeenCalledTimes(3);
		} finally {
			now.mockRestore();
		}
	});
});

describe("prepareAttachment refusals", () => {
	it("refuses an unknown type before anything is sent", async () => {
		await expect(
			prepareAttachment(aFile({ contentType: "application/zip" })),
		).rejects.toMatchObject({ code: "attachment-type" });
		expect(downscaleImage).not.toHaveBeenCalled();
	});

	it("refuses at the ceiling before anything is sent", async () => {
		await expect(
			prepareAttachment(aFile({ size: ceiling })),
		).rejects.toMatchObject({ code: "attachment-too-large" });
		expect(downscaleImage).not.toHaveBeenCalled();
	});
});

describe("preparing and sending an image", () => {
	it("uploads the stored object, then its thumbnail, then the entry", async () => {
		const file = aFile();
		const prepared = await prepareAttachment(file);
		expect(downscaleImage.mock.calls).toEqual([
			[file.blob, 2048],
			[file.blob, 512],
		]);
		expect(getDoc).not.toHaveBeenCalled();
		expect(uploadBytesResumable).not.toHaveBeenCalled();
		expect(updateEntry).not.toHaveBeenCalled();

		await sendPreparedAttachment(prepared);
		expect(downscaleImage).toHaveBeenCalledTimes(2);

		// The stored object goes first: a failure halfway leaves a missing
		// preview, never an orphaned thumbnail the counter has counted.
		expect(uploadBytesResumable).toHaveBeenCalledTimes(2);
		const [mainRef, mainBlob, mainMeta] = uploadBytesResumable.mock.calls[0];
		const [thumbRef, thumbBlob, thumbMeta] = uploadBytesResumable.mock.calls[1];
		const mainPath = (mainRef as { path: string }).path;
		expect(mainPath).toBe("homes/home/nodes/node/queued");
		expect((thumbRef as { path: string }).path).toBe(`${mainPath}_thumb.jpg`);
		expect(mainBlob).toBe(prepared.original);
		expect(thumbBlob).toBe(prepared.thumb);
		expect(mainMeta).toMatchObject({
			contentType: "image/jpeg",
			customMetadata: { uploadedBy: "me" },
		});
		expect(thumbMeta).toMatchObject({ contentType: "image/jpeg" });
		expect(thumbBlob.size).toBe(400);

		const changes = updateEntry.mock.calls[0][1] as Record<string, unknown>;
		const entry = arrayUnion.mock.calls[0][0] as Attachment;
		expect(changes.attachmentCount).toBe(1);
		expect(changes.updatedAt).toBe("server-timestamp");
		expect(entry.contentType).toBe("image/jpeg");
		expect(entry.hasThumbnail).toBe(true);
		expect(entry.size).toBe(400);
		expect(entry.uploadedBy).toBe("me");
		expect(entry.name).toBe("badrum.jpg");
	});
});

describe("preparing and sending a document", () => {
	it("uploads the bytes as they are, once", async () => {
		const prepared = await prepareAttachment(
			aFile({
				name: "pannor.txt",
				contentType: "text/plain",
				blob: { size: documentBytes } as unknown as Blob,
			}),
		);
		await sendPreparedAttachment(prepared);

		expect(uploadBytesResumable).toHaveBeenCalledTimes(1);
		const entry = arrayUnion.mock.calls[0][0] as Attachment;
		expect(entry.contentType).toBe("text/plain");
		expect(entry.size).toBe(documentBytes);
	});
});

const heicBytes = 2 * oneMb;

describe("prepareAttachment, a browser that cannot decode the photo", () => {
	it.each(["image/heic", "image/jpeg"])(
		"keeps undecodable %s bytes without claiming a thumbnail",
		async (contentType) => {
			downscaleImage.mockRejectedValueOnce(
				Object.assign(new Error("no such codec"), { code: "image-decode" }),
			);

			const slice = jest.fn(() => ({
				arrayBuffer: jest.fn(async () => new ArrayBuffer(1)),
			}));
			const original = { size: heicBytes, slice } as unknown as Blob;
			const prepared = await prepareAttachment(
				aFile({ contentType, blob: original }),
			);
			await sendPreparedAttachment(prepared);

			expect(slice).toHaveBeenCalledWith(0, 1);
			expect(uploadBytesResumable).toHaveBeenCalledTimes(1);
			const [reference, blob, meta] = uploadBytesResumable.mock.calls[0];
			expect((reference as { path: string }).path).toBe(
				"homes/home/nodes/node/queued",
			);
			expect(meta).toMatchObject({ contentType });
			const entry = arrayUnion.mock.calls[0][0] as Attachment;
			expect(entry.hasThumbnail).toBe(false);
			expect(entry.size).toBe(heicBytes);
			expect(blob).toBe(original);
		},
	);

	it("refuses an undecodable photo when its original bytes cannot be read", async () => {
		downscaleImage.mockRejectedValueOnce(
			Object.assign(new Error("no such codec"), { code: "image-decode" }),
		);
		const read = jest.fn().mockRejectedValue(new Error("read failed"));
		const slice = jest.fn(() => ({ arrayBuffer: read }));

		await expect(
			prepareAttachment(
				aFile({ blob: { size: heicBytes, slice } as unknown as Blob }),
			),
		).rejects.toMatchObject({ code: "attachment-unreadable" });

		expect(slice).toHaveBeenCalledWith(0, 1);
		expect(read).toHaveBeenCalledTimes(1);
		expect(uploadBytesResumable).not.toHaveBeenCalled();
	});

	it("sends no bytes when thumbnail preparation fails", async () => {
		downscaleImage
			.mockResolvedValueOnce(new Blob(["jpeg"]))
			.mockRejectedValueOnce(new Error("thumbnail failed"));
		await expect(prepareAttachment(aFile())).rejects.toThrow(
			"thumbnail failed",
		);
		expect(uploadBytesResumable).not.toHaveBeenCalled();
	});
});

describe("sendPreparedAttachment failures", () => {
	it("rolls back both objects and reports that the card is gone", async () => {
		const prepared = await prepareAttachment(aFile());
		runTransaction.mockImplementationOnce(async (_db, work) =>
			work({ get: async () => ({ exists: () => false }), update: updateEntry }),
		);

		await expect(sendPreparedAttachment(prepared)).rejects.toMatchObject({
			code: "attachment-node-gone",
		});
		expect(deleteObject).toHaveBeenCalledTimes(2);
		expect(deleteObject.mock.calls).toEqual(
			uploadBytesResumable.mock.calls.map(([reference]) => [reference]),
		);
		expect(attachmentErrorKey({ code: "attachment-node-gone" })).toBe(
			"detail.attachmentsNodeGone",
		);
	});

	it("rolls the bytes back off the counter, then rethrows", async () => {
		const prepared = await prepareAttachment(aFile());
		runTransaction.mockRejectedValueOnce({ code: "permission-denied" });

		await expect(sendPreparedAttachment(prepared)).rejects.toMatchObject({
			code: "permission-denied",
		});

		const paths = deleteObject.mock.calls.map(
			([reference]) => (reference as { path: string }).path,
		);
		expect(paths).toHaveLength(2);
		expect(paths[0]).not.toMatch(/_thumb\.jpg$/);
		expect(paths[1]).toMatch(/_thumb\.jpg$/);
	});

	it("retries only unfinished rollback before resending or removing", async () => {
		const item = queued(await prepareAttachment(aFile()));
		let row = item;
		const save = jest.fn(async (changes) => {
			row = { ...row, ...changes };
		});
		const path = "homes/home/nodes/node/queued";
		const thumb = `${path}_thumb.jpg`;
		runTransaction.mockRejectedValueOnce({ code: "not-found" });
		deleteObject.mockRejectedValueOnce({
			code: "storage/retry-limit-exceeded",
		});
		await expect(sendQueued(item, save)).rejects.toMatchObject({
			code: "attachment-stalled",
		});
		expect(save).toHaveBeenCalledWith(
			expect.objectContaining({ cleanupPaths: [path, thumb] }),
		);
		expect(row.cleanupPaths).toEqual([path]);
		deleteObject.mockRejectedValueOnce({
			code: "storage/retry-limit-exceeded",
		});
		await expect(removeQueuedAttachment(row, save)).rejects.toMatchObject({
			code: "attachment-stalled",
		});
		expect(row.cleanupPaths).toEqual([path]);
		expect(deleteObject).toHaveBeenLastCalledWith({ path });
		deleteObject.mockRejectedValueOnce({ code: "storage/object-not-found" });
		getDocFromServer.mockResolvedValueOnce({ exists: () => false });
		await expect(sendQueued(row, save)).rejects.toMatchObject({
			code: "attachment-node-gone",
		});
		expect(row.cleanupPaths).toEqual([]);
		expect(deleteObject).toHaveBeenLastCalledWith({ path });
	});

	it.each(["original", "thumbnail"])(
		"rolls back only completed objects when the %s upload fails",
		async (step) => {
			const prepared = await prepareAttachment(aFile());
			if (step === "thumbnail")
				uploadBytesResumable.mockReturnValueOnce(
					Object.assign(Promise.resolve(), {
						on: jest.fn(() => jest.fn()),
						cancel: jest.fn(),
					}),
				);
			uploadBytesResumable.mockReturnValueOnce(
				Object.assign(Promise.reject({ code: "storage/unauthorized" }), {
					on: jest.fn(() => jest.fn()),
					cancel: jest.fn(),
				}),
			);
			await expect(sendPreparedAttachment(prepared)).rejects.toMatchObject({
				code: "storage/unauthorized",
			});
			expect(updateEntry).not.toHaveBeenCalled();
			expect(deleteObject).toHaveBeenCalledTimes(step === "thumbnail" ? 1 : 0);
			if (step === "thumbnail")
				expect(deleteObject).toHaveBeenCalledWith(
					uploadBytesResumable.mock.calls[0][0],
				);
		},
	);
});

describe("resuming a queued attachment", () => {
	it("removes a fully rolled back row without Firestore or Storage", async () => {
		let item = queued(await prepareAttachment(aFile()));
		const save = async (changes: Partial<QueuedUpload>) => {
			item = { ...item, ...changes };
		};
		runTransaction.mockRejectedValueOnce({ code: "permission-denied" });
		await expect(sendQueued(item, save)).rejects.toMatchObject({
			code: "permission-denied",
		});
		getDocFromServer.mockReset().mockRejectedValue({ code: "unavailable" });
		deleteObject.mockClear();
		await removeQueuedAttachment(item, save);
		expect(getDocFromServer).not.toHaveBeenCalled();
		expect(deleteObject).not.toHaveBeenCalled();
	});

	it("fences an unacknowledged append on the card before deleting any object", async () => {
		let item = queued(await prepareAttachment(aFile()));
		const save = async (changes: Partial<QueuedUpload>) => {
			item = { ...item, ...changes };
		};
		await sendQueued(item, save);
		expect(item).toMatchObject({ commitPending: true });
		expect(runTransaction).toHaveBeenCalledWith(
			expect.anything(),
			expect.any(Function),
			{ maxAttempts: 1 },
		);
		updateEntry.mockClear();
		let finishFence!: () => void;
		let fenceStarted!: () => void;
		const started = new Promise<void>((resolve) => {
			fenceStarted = resolve;
		});
		runTransaction.mockImplementationOnce(async (_db, work) => {
			const result = await work({
				get: async () => snapshot(),
				update: updateEntry,
			});
			await new Promise<void>((resolve) => {
				finishFence = resolve;
				fenceStarted();
			});
			return result;
		});
		const removing = removeQueuedAttachment(item, save);
		await Promise.race([started, removing]);
		expect(updateEntry).toHaveBeenCalledWith(expect.anything(), {
			updatedAt: "server-timestamp",
		});
		expect(deleteObject).not.toHaveBeenCalled();
		finishFence();
		await removing;
		expect(deleteObject).toHaveBeenCalledTimes(2);
	});

	it("waits while a locally created card has no server copy yet", async () => {
		const item = queued(await prepareAttachment(aFile()));
		getDocFromCache.mockResolvedValueOnce({
			...snapshot(),
			metadata: { hasPendingWrites: true },
			get: () => null,
		});
		await expect(sendQueued(item, checkpoint)).rejects.toMatchObject({
			code: "attachment-stalled",
		});
		expect(uploadBytesResumable).not.toHaveBeenCalled();
		await expect(sendQueued(item, checkpoint)).resolves.toMatchObject({
			id: item.id,
		});
	});

	it("returns the already committed ID before checking quota or Storage", async () => {
		const entry = anAttachment({ id: "queued" });
		getDocFromServer.mockResolvedValueOnce(snapshot([entry]));
		await expect(
			sendPreparedAttachment(await prepareAttachment(aFile())),
		).resolves.toEqual(entry);
		expect(getDoc).not.toHaveBeenCalled();
		expect(getMetadata).not.toHaveBeenCalled();
		expect(runTransaction).not.toHaveBeenCalled();
	});

	it("reuses existing bytes and checks the ID again in the append transaction", async () => {
		const prepared = await prepareAttachment(aFile());
		const entry = anAttachment({ id: "queued" });
		getMetadata.mockResolvedValueOnce({});
		getDoc.mockResolvedValueOnce({
			get: () => homeAttachmentCeiling - (prepared.thumb?.size ?? 0),
		});
		runTransaction.mockImplementationOnce(async (_db, work) =>
			work({ get: async () => snapshot([entry]), update: updateEntry }),
		);
		await expect(
			sendQueued(
				{
					...queued(prepared),
					storageStarted: true,
					commitPending: false,
					homeId: "resumed",
				},
				checkpoint,
			),
		).resolves.toEqual(entry);
		expect(uploadBytesResumable).toHaveBeenCalledTimes(1);
		expect(uploadBytesResumable).toHaveBeenCalledWith(
			{ path: "homes/resumed/nodes/node/queued_thumb.jpg" },
			prepared.thumb,
			expect.anything(),
		);
		expect(updateEntry).not.toHaveBeenCalled();
	});
});

describe("attachment stalls", () => {
	let log: jest.SpyInstance;
	beforeEach(() => {
		jest.useFakeTimers();
		log = jest.spyOn(console, "info").mockImplementation();
	});
	afterEach(() => {
		expect(jest.getTimerCount()).toBe(0);
		jest.useRealTimers();
		log.mockRestore();
	});

	it("bounds a stalled quota read to 15 seconds", async () => {
		const prepared = await prepareAttachment(aFile());
		getDoc.mockReturnValueOnce(new Promise(() => {}));
		const result = expect(
			sendPreparedAttachment(prepared),
		).rejects.toMatchObject({ code: "attachment-stalled" });
		await jest.advanceTimersByTimeAsync(15_000);
		await result;
		expect(log).toHaveBeenCalledWith("[upload] stalled at quota");
		expect(uploadBytesResumable).not.toHaveBeenCalled();
	});

	it("reconciles an unacknowledged commit before resending or deleting its bytes", async () => {
		const prepared = await prepareAttachment(aFile());
		const item = queued(prepared);
		let acknowledge!: () => void;
		runTransaction.mockImplementationOnce(async (_db, work) => {
			const entry = await work({
				get: async () => snapshot(),
				update: updateEntry,
			});
			await new Promise<void>((resolve) => {
				acknowledge = resolve;
			});
			return entry;
		});
		const result = expect(sendQueued(item, checkpoint)).rejects.toMatchObject({
			code: "attachment-stalled",
		});
		await jest.advanceTimersByTimeAsync(15_000);
		await result;
		expect(deleteObject).not.toHaveBeenCalled();
		expect(updateEntry).toHaveBeenCalledTimes(1);
		const entry = arrayUnion.mock.calls[0][0];
		getDocFromServer.mockResolvedValueOnce(snapshot([entry]));
		await expect(
			sendQueued(
				{ ...item, storageStarted: true, commitPending: true },
				checkpoint,
			),
		).resolves.toEqual(entry);
		expect(uploadBytesResumable).toHaveBeenCalledTimes(2);
		acknowledge();
		getDocFromServer.mockResolvedValueOnce(snapshot([entry]));
		await removeQueuedAttachment({ ...item, storageStarted: true }, checkpoint);
		expect(deleteObject).not.toHaveBeenCalled();
	});

	it("retries after a stalled transaction read and prevents its late write", async () => {
		const item = queued(await prepareAttachment(aFile()));
		let finishRead!: (value: ReturnType<typeof snapshot>) => void;
		runTransaction.mockImplementationOnce(async (_db, work) =>
			work({
				get: () =>
					new Promise((resolve) => {
						finishRead = resolve;
					}),
				update: updateEntry,
			}),
		);
		const result = expect(sendQueued(item, checkpoint)).rejects.toMatchObject({
			code: "attachment-stalled",
		});
		await jest.advanceTimersByTimeAsync(15_000);
		await result;
		getMetadata.mockResolvedValueOnce({}).mockResolvedValueOnce({});
		await expect(
			sendQueued(
				{ ...item, storageStarted: true, commitPending: false },
				checkpoint,
			),
		).resolves.toMatchObject({ id: item.id });
		finishRead(snapshot());
		await jest.advanceTimersByTimeAsync(0);
		expect(updateEntry).toHaveBeenCalledTimes(1);
		expect(uploadBytesResumable).toHaveBeenCalledTimes(2);
		expect(deleteObject).not.toHaveBeenCalled();
	});

	it.each(["original", "thumbnail"])(
		"bounds a stalled %s preparation step to 15 seconds",
		async (step) => {
			if (step === "thumbnail")
				downscaleImage.mockResolvedValueOnce(new Blob(["jpeg"]));
			downscaleImage.mockReturnValueOnce(new Promise(() => {}));
			const result = expect(prepareAttachment(aFile())).rejects.toMatchObject({
				code: "attachment-stalled",
			});
			await jest.advanceTimersByTimeAsync(15_000);
			await result;
			expect(log).toHaveBeenCalledWith(`[upload] stalled at ${step}`);
			expect(uploadBytesResumable).not.toHaveBeenCalled();
		},
	);

	it.each(["original", "thumbnail"])(
		"cancels %s upload after 30 seconds without bytes moving, even with duplicate snapshots",
		async (step) => {
			if (step === "thumbnail")
				downscaleImage.mockResolvedValueOnce(new Blob(["jpeg"]));
			downscaleImage.mockResolvedValueOnce(new Blob([new ArrayBuffer(oneMb)]));
			const prepared = await prepareAttachment(aFile());
			let next!: (snapshot: {
				bytesTransferred: number;
				totalBytes: number;
			}) => void;
			let reject!: (reason: unknown) => void;
			const completion = new Promise((_resolve, fail) => {
				reject = fail;
			});
			const cancel = jest.fn(() => reject({ code: "storage/canceled" }));
			const unsubscribe = jest.fn();
			if (step === "thumbnail")
				uploadBytesResumable.mockReturnValueOnce(
					Object.assign(Promise.resolve(), {
						on: jest.fn(() => jest.fn()),
						cancel: jest.fn(),
					}),
				);
			uploadBytesResumable.mockReturnValueOnce(
				Object.assign(completion, {
					on: jest.fn((_event, callback) => {
						next = callback;
						return unsubscribe;
					}),
					cancel,
				}),
			);
			const result = expect(
				sendPreparedAttachment(prepared),
			).rejects.toMatchObject({ code: "attachment-stalled" });
			await jest.advanceTimersByTimeAsync(29_000);
			next({ bytesTransferred: 0, totalBytes: 400 });
			await jest.advanceTimersByTimeAsync(1_000);
			await result;
			expect(cancel).toHaveBeenCalledTimes(1);
			expect(unsubscribe).toHaveBeenCalledTimes(1);
			expect(log).toHaveBeenCalledWith(`[upload] stalled at ${step} upload`);
			expect(deleteObject).toHaveBeenCalledTimes(step === "thumbnail" ? 1 : 0);
			if (step === "thumbnail") {
				expect(deleteObject).toHaveBeenCalledWith(
					uploadBytesResumable.mock.calls[0][0],
				);
			}
		},
	);

	it("keeps uploading while bytes move and reports byte progress", async () => {
		const prepared = await prepareAttachment(
			aFile({ contentType: "text/plain" }),
		);
		let next!: (snapshot: {
			bytesTransferred: number;
			totalBytes: number;
		}) => void;
		let finish!: () => void;
		const completion = new Promise<void>((resolve) => {
			finish = resolve;
		});
		const cancel = jest.fn();
		uploadBytesResumable.mockReturnValueOnce(
			Object.assign(completion, {
				on: jest.fn((_event, callback) => {
					next = callback;
					return jest.fn();
				}),
				cancel,
			}),
		);
		const onProgress = jest.fn();
		const upload = sendPreparedAttachment(prepared, onProgress);
		for (const bytesTransferred of [100, 200, 300, 400]) {
			await jest.advanceTimersByTimeAsync(29_000);
			next({ bytesTransferred, totalBytes: 400 });
		}
		finish();
		await upload;
		expect(cancel).not.toHaveBeenCalled();
		expect(log).not.toHaveBeenCalled();
		expect(onProgress).toHaveBeenCalledWith({
			phase: "uploading",
			bytesTransferred: 300,
			totalBytes: 400,
		});
	});

	it("resets inactivity when retry bytes increase below the previous peak", async () => {
		const prepared = await prepareAttachment(
			aFile({ contentType: "text/plain" }),
		);
		let next!: (snapshot: {
			bytesTransferred: number;
			totalBytes: number;
		}) => void;
		let finish!: () => void;
		const completion = new Promise<void>((resolve) => {
			finish = resolve;
		});
		const cancel = jest.fn();
		uploadBytesResumable.mockReturnValueOnce(
			Object.assign(completion, {
				on: jest.fn((_event, callback) => {
					next = callback;
					return jest.fn();
				}),
				cancel,
			}),
		);
		const landed = jest.fn();
		const failed = jest.fn();
		const upload = sendPreparedAttachment(prepared).then(landed, failed);
		await jest.advanceTimersByTimeAsync(10_000);
		next({ bytesTransferred: 300, totalBytes: 400 });
		await jest.advanceTimersByTimeAsync(10_000);
		next({ bytesTransferred: 0, totalBytes: 400 });
		await jest.advanceTimersByTimeAsync(10_000);
		next({ bytesTransferred: 100, totalBytes: 400 });
		await jest.advanceTimersByTimeAsync(20_000);
		finish();
		await upload;
		expect(failed).not.toHaveBeenCalled();
		expect(landed).toHaveBeenCalledTimes(1);
		expect(cancel).not.toHaveBeenCalled();
	});

	it.each(["pending", "late rejection"])(
		"records unfinished rollback after a stalled upload: %s",
		async (cleanup) => {
			const prepared = await prepareAttachment(aFile());
			let rejectCleanup!: (reason: unknown) => void;
			deleteObject.mockReturnValueOnce(
				new Promise((_resolve, reject) => {
					rejectCleanup = reject;
				}),
			);
			uploadBytesResumable.mockReturnValueOnce(
				Object.assign(Promise.resolve(), {
					on: jest.fn(() => jest.fn()),
					cancel: jest.fn(),
				}),
			);
			uploadBytesResumable.mockReturnValueOnce(
				Object.assign(new Promise(() => {}), {
					on: jest.fn(() => jest.fn()),
					cancel: jest.fn(),
				}),
			);
			const failed = jest.fn();
			const upload = sendPreparedAttachment(prepared).catch(failed);
			await jest.advanceTimersByTimeAsync(30_000);
			expect(failed).not.toHaveBeenCalled();
			expect(checkpoint).toHaveBeenLastCalledWith({
				cleanupPaths: ["homes/home/nodes/node/queued"],
			});
			if (cleanup === "late rejection")
				rejectCleanup(new Error("cleanup failed"));
			else await jest.advanceTimersByTimeAsync(15_000);
			await upload;
			expect(failed).toHaveBeenCalledWith(
				expect.objectContaining({ code: "attachment-stalled" }),
			);
			expect(checkpoint).toHaveBeenLastCalledWith({
				cleanupPaths: ["homes/home/nodes/node/queued"],
			});
			expect(deleteObject).toHaveBeenCalledTimes(1);
			if (cleanup === "pending") {
				rejectCleanup(new Error("cleanup failed"));
				await jest.advanceTimersByTimeAsync(0);
			}
		},
	);

	it.each(
		[400, 128 * 1024, 256 * 1024, 256 * 1024 + 1].flatMap((byteCount) =>
			["moving", "stalled", "stops"].map((behavior) => ({
				byteCount,
				behavior,
			})),
		),
	)(
		"bounds a $byteCount-byte upload by inactivity using the actual Firebase SDK ($behavior)",
		async ({ byteCount, behavior }) => {
			const sdk =
				jest.requireActual<typeof import("firebase/storage")>(
					"firebase/storage",
				);
			const { initializeApp, deleteApp } =
				jest.requireActual<typeof import("firebase/app")>("firebase/app");
			const app = initializeApp(
				{ storageBucket: "demo-uploads.appspot.com" },
				crypto.randomUUID(),
			);
			const sdkStorage = sdk.getStorage(app);
			let finish = () => {};
			let finishing = false;
			let progress!: (loaded: number, total: number) => void;
			const cancel = jest.fn();
			const request = jest
				.spyOn(
					sdkStorage as typeof sdkStorage & { _makeRequest: () => unknown },
					"_makeRequest",
				)
				.mockImplementation((...args: unknown[]) => {
					const info = args[0] as {
						headers: Record<string, string>;
						body: Uint8Array;
						progressCallback: typeof progress;
					};
					if (info.headers["X-Goog-Upload-Command"] === "start")
						return {
							getPromise: () => Promise.resolve("https://uploads.test/session"),
							cancel,
						};
					progress = info.progressCallback;
					const current =
						Number(info.headers["X-Goog-Upload-Offset"]) + info.body.byteLength;
					const completion = new Promise((resolve, reject) => {
						finish = () =>
							resolve({
								current,
								total: byteCount,
								finalized: current === byteCount,
								metadata: { fullPath: "file.txt" },
							});
						cancel.mockImplementation(() =>
							reject(
								new sdk.StorageError(sdk.StorageErrorCode.CANCELED, "canceled"),
							),
						);
					});
					if (finishing) finish();
					return { getPromise: () => completion, cancel };
				});
			uploadBytesResumable.mockImplementationOnce(
				(_reference, _bytes, metadata) =>
					sdk.uploadBytesResumable(
						sdk.ref(sdkStorage, "file.txt"),
						new Uint8Array(byteCount),
						metadata,
					),
			);
			const failed = jest.fn();
			const landed = jest.fn();
			const onProgress = jest.fn();
			const prepared = await prepareAttachment(
				aFile({
					contentType: "text/plain",
					size: byteCount,
					blob: { size: byteCount },
				}),
			);
			const upload = sendPreparedAttachment(prepared, onProgress).then(
				landed,
				failed,
			);
			try {
				await jest.advanceTimersByTimeAsync(1);
				expect(request).toHaveBeenCalledWith(
					expect.objectContaining({
						headers: expect.objectContaining({
							"X-Goog-Upload-Protocol": "resumable",
							"X-Goog-Upload-Command": "start",
						}),
					}),
					expect.any(Function),
					null,
					null,
				);
				expect(progress).toEqual(expect.any(Function));
				if (behavior !== "stalled") {
					for (const bytesTransferred of [100, 200, 300]) {
						await jest.advanceTimersByTimeAsync(29_000);
						progress(bytesTransferred, byteCount);
						await jest.advanceTimersByTimeAsync(0);
						expect(onProgress).toHaveBeenLastCalledWith({
							phase: "uploading",
							bytesTransferred,
							totalBytes: byteCount,
						});
					}
					await jest.advanceTimersByTimeAsync(29_999);
				} else {
					await jest.advanceTimersByTimeAsync(29_998);
				}
				expect(failed).not.toHaveBeenCalled();
				expect(landed).not.toHaveBeenCalled();
				expect(cancel).not.toHaveBeenCalled();
				if (behavior === "moving") {
					finishing = true;
					finish();
					await jest.advanceTimersByTimeAsync(0);
					await upload;
					expect(failed).not.toHaveBeenCalled();
					expect(landed).toHaveBeenCalledTimes(1);
					expect(cancel).not.toHaveBeenCalled();
				} else {
					await jest.advanceTimersByTimeAsync(1);
					await upload;
					expect(failed).toHaveBeenCalledWith(
						expect.objectContaining({ code: "attachment-stalled" }),
					);
					expect(landed).not.toHaveBeenCalled();
					expect(cancel).toHaveBeenCalledTimes(1);
					expect(log).toHaveBeenCalledWith(
						"[upload] stalled at original upload",
					);
				}
			} finally {
				finishing = true;
				finish();
				await jest.advanceTimersByTimeAsync(0);
				await upload;
				request.mockRestore();
				await deleteApp(app);
			}
		},
	);
});

describe("deleteAttachment", () => {
	function aNodeWith(attachments: Attachment[]): Node {
		return {
			...newNodeData({ title: "Kort", rank: "a0", participantIds: ["me"] }),
			id: "node",
			completedAt: null,
			createdAt: null,
			createdBy: "me",
			updatedAt: null,
			attachments,
			attachmentCount: attachments.length,
		};
	}

	/** A transaction over one stored node; returns the update it was asked to write. */
	function txFor(node: Node | null): jest.Mock {
		const update = jest.fn();
		(
			jest.requireMock("firebase/firestore") as { runTransaction: jest.Mock }
		).runTransaction.mockImplementation(
			async (_db: unknown, fn: (transaction: unknown) => Promise<void>) =>
				fn({
					get: jest.fn(
						async (): Promise<{
							exists: () => boolean;
							id?: string;
							data?: () => Record<string, unknown>;
						}> =>
							node === null
								? { exists: () => false }
								: {
										exists: () => true,
										id: node.id,
										data: () => ({ ...node }),
									},
					),
					update,
				}),
		);
		return update;
	}

	it("removes the entry and recomputes the count from the array", async () => {
		const other = anAttachment({
			id: "att-2",
			path: "homes/home/nodes/node/att-2",
		});
		const update = txFor(aNodeWith([anAttachment(), other]));
		await deleteAttachment("home", "node", anAttachment());

		expect(update).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({
				attachments: [other],
				attachmentCount: 1,
			}),
		);

		const paths = deleteObject.mock.calls.map(
			([reference]) => (reference as { path: string }).path,
		);
		expect(paths).toEqual([
			"homes/home/nodes/node/att-1",
			"homes/home/nodes/node/att-1_thumb.jpg",
		]);
	});

	it("a second delete of the same entry writes nothing", async () => {
		const update = txFor(aNodeWith([]));
		await deleteAttachment("home", "node", anAttachment());

		expect(update).not.toHaveBeenCalled();
		expect(deleteObject).toHaveBeenCalledTimes(2);
	});

	it("a card already gone counts nothing to remove, and its bytes still drop", async () => {
		const update = txFor(null);
		await deleteAttachment("home", "node", anAttachment());

		expect(update).not.toHaveBeenCalled();
		expect(deleteObject).toHaveBeenCalledTimes(2);
	});

	it("takes a document's bytes in one delete", async () => {
		txFor(
			aNodeWith([
				anAttachment({ name: "pannor.txt", contentType: "text/plain" }),
			]),
		);
		await deleteAttachment(
			"home",
			"node",
			anAttachment({ name: "pannor.txt", contentType: "text/plain" }),
		);

		expect(deleteObject).toHaveBeenCalledTimes(1);
	});

	it("does not delete a thumbnail that was never written", async () => {
		const attachment = anAttachment({ hasThumbnail: false });
		txFor(aNodeWith([attachment]));
		await deleteAttachment("home", "node", attachment);
		expect(deleteObject).toHaveBeenCalledTimes(1);
		expect(deleteObject).toHaveBeenCalledWith({ path: attachment.path });
	});

	it("treats an object already gone as the outcome it wanted", async () => {
		deleteObject.mockRejectedValueOnce({ code: "storage/object-not-found" });
		await expect(
			deleteAttachment("home", "node", anAttachment()),
		).resolves.toBeUndefined();

		deleteObject.mockRejectedValueOnce({ code: "storage/unauthorized" });
		await expect(
			deleteAttachment("home", "node", anAttachment()),
		).rejects.toMatchObject({ code: "storage/unauthorized" });
	});
});
