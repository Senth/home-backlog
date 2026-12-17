import { act, renderHook, waitFor } from "@testing-library/react-native";
import type { ReactNode } from "react";
import { Platform } from "react-native";
import {
	UploadQueueProvider,
	useUploadQueue,
} from "@/contexts/UploadQueueContext";
import {
	prepareAttachment,
	removeQueuedAttachment,
	sendPreparedAttachment,
} from "@/data/attachments";
import * as store from "@/data/upload-queue-store";
import type { Attachment } from "@/models/node";
import {
	maxConcurrentUploads,
	type QueuedUpload,
	retryDelay,
} from "@/models/upload-queue";

jest.mock("@/data/attachments", () => ({
	prepareAttachment: jest.fn(),
	removeQueuedAttachment: jest.fn(),
	sendPreparedAttachment: jest.fn(),
}));
jest.mock("@/config/firebase", () => ({ db: {} }));
jest.mock("@/data/upload-queue-store", () => ({
	put: jest.fn(),
	get: jest.fn(),
	delete: jest.fn(),
	listByUid: jest.fn(),
	requestPersistentStorage: jest.fn(),
}));

const uid = "marcus";
const otherUid = "anna";
const original = new Blob(["photo"]);
const thumb = new Blob(["thumbnail"]);
const file = {
	name: "drain.jpg",
	contentType: "image/jpeg",
	size: original.size,
	blob: original,
};
const prepared = {
	name: file.name,
	contentType: file.contentType,
	size: file.size,
	original,
	thumb,
};
const queued: QueuedUpload = {
	...prepared,
	id: "upload",
	uid,
	homeId: "huset",
	nodeId: "garage",
	createdAt: 1,
	attempts: 0,
	status: "waiting",
	failureKey: null,
};
const landed = {} as Attachment;
const stored = new Map<string, QueuedUpload>();
const send = jest.mocked(sendPreparedAttachment);
let online = false;
let events: EventTarget;

class QueueChannel {
	static channels = new Set<QueueChannel>();
	onmessage?: () => void;
	constructor(private name: string) {
		QueueChannel.channels.add(this);
	}
	postMessage() {
		for (const tab of QueueChannel.channels) {
			if (tab !== this && tab.name === this.name) tab.onmessage?.();
		}
	}
	close() {
		QueueChannel.channels.delete(this);
	}
}

function open(userId = uid) {
	function wrapper({ children }: { children: ReactNode }) {
		return <UploadQueueProvider uid={userId}>{children}</UploadQueueProvider>;
	}
	return renderHook(() => useUploadQueue(), { wrapper });
}

function connect() {
	online = true;
	events.dispatchEvent(new Event("online"));
}

function replaceGlobal(name: "navigator" | "window", value: object) {
	const descriptor = Object.getOwnPropertyDescriptor(globalThis, name);
	Object.defineProperty(globalThis, name, { configurable: true, value });
	return () => {
		if (descriptor) Object.defineProperty(globalThis, name, descriptor);
		else Reflect.deleteProperty(globalThis, name);
	};
}

let restoreNavigator: () => void;
let restoreWindow: () => void;

beforeEach(() => {
	jest.clearAllMocks();
	stored.clear();
	online = false;
	events = new EventTarget();
	jest.replaceProperty(Platform, "OS", "web");
	restoreWindow = replaceGlobal(
		"window",
		Object.assign(events, { BroadcastChannel: QueueChannel }),
	);
	restoreNavigator = replaceGlobal("navigator", {
		get onLine() {
			return online;
		},
	});
	jest.mocked(store.put).mockImplementation(async (item) => {
		stored.set(item.id, item);
	});
	jest.mocked(store.get).mockImplementation(async (id) => stored.get(id));
	jest.mocked(store.delete).mockImplementation(async (id) => {
		stored.delete(id);
	});
	jest
		.mocked(store.listByUid)
		.mockImplementation(async (userId) =>
			[...stored.values()].filter((item) => item.uid === userId),
		);
	jest.mocked(prepareAttachment).mockReset().mockResolvedValue(prepared);
	jest.mocked(removeQueuedAttachment).mockReset().mockResolvedValue();
	send.mockReset().mockResolvedValue(landed);
});

afterEach(() => {
	restoreNavigator();
	restoreWindow();
	jest.restoreAllMocks();
	jest.useRealTimers();
});

it("keeps prepared bytes offline, returns refusals, and sends on reconnect", async () => {
	const refusal = { code: "attachment-type" };
	const createPreview = jest
		.spyOn(URL, "createObjectURL")
		.mockReturnValue("blob:photo");
	jest.mocked(prepareAttachment).mockRejectedValueOnce(refusal);
	const { result } = await open();
	await act(async () => {
		expect(
			await result.current.enqueue(queued.homeId, queued.nodeId, [
				{ ...file, contentType: "application/zip" },
				file,
			]),
		).toEqual([
			{ status: "rejected", reason: refusal },
			{ status: "fulfilled", value: expect.objectContaining(prepared) },
		]);
		await result.current.enqueue(queued.homeId, queued.nodeId, [file]);
	});
	expect(store.requestPersistentStorage).toHaveBeenCalledTimes(1);
	expect(result.current.waitingFor(queued.nodeId)).toHaveLength(2);
	expect(result.current.countForUser(uid)).toBe(2);
	expect(createPreview).not.toHaveBeenCalled();
	expect(stored.size).toBe(2);
	expect(send).not.toHaveBeenCalled();

	await act(connect);
	await waitFor(() => expect(result.current.items).toEqual([]));
	expect(send).toHaveBeenCalledTimes(2);
	expect(send).toHaveBeenCalledWith(
		expect.objectContaining({
			...prepared,
			homeId: queued.homeId,
			nodeId: queued.nodeId,
			uid,
		}),
		expect.any(Function),
		expect.any(Function),
	);
	expect(stored.size).toBe(0);
});

it("honors the persisted backoff when a sibling tab opens", async () => {
	jest.useFakeTimers();
	online = true;
	stored.set(queued.id, queued);
	send.mockRejectedValueOnce({ code: "unavailable" });
	await open();
	await act(async () => {});
	expect(send).toHaveBeenCalledTimes(1);
	await open();
	await act(() => jest.advanceTimersByTimeAsync(retryDelay(0) - 1));
	expect(send).toHaveBeenCalledTimes(1);
	await act(() => jest.advanceTimersByTimeAsync(1));
	expect(send).toHaveBeenCalledTimes(2);
	expect(stored.size).toBe(0);
});

it("reopens a deleted card's old failed row to finish its persisted cleanup", async () => {
	online = true;
	stored.set(queued.id, {
		...queued,
		status: "failed",
		failureKey: "detail.attachmentsNodeGone",
		storageStarted: true,
		cleanupPaths: ["homes/huset/nodes/garage/upload"],
	});
	send.mockImplementation(async (_item, checkpoint) => {
		await checkpoint({ cleanupPaths: [] });
		throw { code: "attachment-node-gone" };
	});
	await open();
	await waitFor(() =>
		expect(stored.get(queued.id)).toMatchObject({
			status: "failed",
			cleanupPaths: [],
			storageStarted: false,
		}),
	);
	expect(send).toHaveBeenCalledTimes(1);
});

it("refreshes the sibling queue on enqueue and removal, scoped to the uid", async () => {
	const first = await open();
	const sibling = await open();
	const anotherUser = await open(otherUid);
	await act(async () => {
		await first.result.current.enqueue(queued.homeId, queued.nodeId, [file]);
	});
	const [item] = first.result.current.items;
	expect(sibling.result.current.waitingFor(queued.nodeId)).toEqual([item]);
	expect(anotherUser.result.current.items).toEqual([]);
	await act(() => sibling.result.current.remove(item.id));
	expect(first.result.current.items).toEqual([]);
});

it("drops only this uid's uploads for the home that was left", async () => {
	const failed = { ...queued, id: "failed", status: "failed" as const };
	const cabin = { ...queued, id: "cabin", homeId: "stugan" };
	const anna = { ...queued, id: "anna", uid: otherUid };
	for (const item of [queued, failed, cabin, anna]) stored.set(item.id, item);
	const { result } = await open();
	await waitFor(() => expect(result.current.items).toHaveLength(3));

	await act(() => result.current.removeHome(queued.homeId));

	expect([...stored.keys()]).toEqual(["cabin", "anna"]);
	expect(result.current.items).toEqual([cabin]);
	expect(removeQueuedAttachment).not.toHaveBeenCalled();
});

it("does not discard a queue row whose Storage cleanup is unfinished", async () => {
	const item = { ...queued, cleanupPaths: ["unremoved"] };
	stored.set(item.id, item);
	jest
		.mocked(removeQueuedAttachment)
		.mockRejectedValueOnce(new Error("cleanup failed"));
	const { result } = await open();
	await act(async () => {
		await expect(result.current.remove(item.id)).rejects.toThrow(
			"cleanup failed",
		);
	});
	expect(stored.get(item.id)).toEqual(item);
	await act(() => result.current.remove(item.id));
	expect(stored.size).toBe(0);
});
it("backs off a transient failure while another send is active", async () => {
	jest.useFakeTimers();
	stored.set(queued.id, queued);
	stored.set("slow", { ...queued, id: "slow" });
	online = true;
	let finish!: (value: Attachment) => void;
	send.mockRejectedValueOnce({ code: "unavailable" }).mockImplementationOnce(
		() =>
			new Promise<Attachment>((resolve) => {
				finish = resolve;
			}),
	);
	const { result } = await open();
	await act(async () => {});
	expect(send).toHaveBeenCalledTimes(2);
	expect(stored.get(queued.id)).toMatchObject({
		status: "waiting",
		attempts: 1,
		failureKey: null,
		retryAt: Date.now() + retryDelay(0),
	});
	await act(() => jest.advanceTimersByTimeAsync(retryDelay(0) - 1));
	expect(send).toHaveBeenCalledTimes(2);
	await act(() => jest.advanceTimersByTimeAsync(1));
	expect(send).toHaveBeenCalledTimes(3);
	expect(result.current.items.map(({ id }) => id)).toEqual(["slow"]);
	await act(async () => finish(landed));
	expect(result.current.items).toEqual([]);
});

it("sends a durable file while the next file is still preparing", async () => {
	online = true;
	let finish!: (value: typeof prepared) => void;
	jest
		.mocked(prepareAttachment)
		.mockResolvedValueOnce(prepared)
		.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					finish = resolve;
				}),
		);
	const { result } = await open();
	let batch!: ReturnType<typeof result.current.enqueue>;
	await act(async () => {
		batch = result.current.enqueue(queued.homeId, queued.nodeId, [file, file]);
	});
	expect(send).toHaveBeenCalledTimes(1);
	await act(async () => {
		finish(prepared);
		await batch;
	});
	expect(send).toHaveBeenCalledTimes(2);
});

it("keeps permanent failures until retry or removal", async () => {
	jest.useFakeTimers();
	stored.set(queued.id, { ...queued, attempts: 2 });
	stored.set("remove", { ...queued, id: "remove" });
	online = true;
	send
		.mockRejectedValueOnce({ code: "permission-denied" })
		.mockRejectedValueOnce({ code: "attachment-node-gone" });
	const { result } = await open();
	await act(async () => {});
	expect(result.current.failedFor(queued.nodeId)).toEqual([
		expect.objectContaining({ failureKey: "detail.attachmentsRefused" }),
		expect.objectContaining({ failureKey: "detail.attachmentsNodeGone" }),
	]);
	await act(() => jest.advanceTimersByTimeAsync(retryDelay(2)));
	expect(send).toHaveBeenCalledTimes(2);
	online = false;
	await act(() => result.current.retry(queued.id));
	expect(stored.get(queued.id)).toMatchObject({
		status: "waiting",
		attempts: 0,
		failureKey: null,
	});
	await act(() => result.current.remove("remove"));
	expect(result.current.failedFor(queued.nodeId)).toEqual([]);
	expect(stored.has("remove")).toBe(false);
	await act(connect);
	expect(stored.size).toBe(0);
});

it("recovers a stranded upload offline without loading or mutating another uid", async () => {
	stored.set(queued.id, { ...queued, status: "uploading" });
	const other = {
		...queued,
		id: "other",
		uid: otherUid,
		status: "failed",
	} as const;
	stored.set(other.id, other);

	const first = await open();
	await waitFor(() => expect(first.result.current.items).toEqual([queued]));
	expect(stored.get(queued.id)?.status).toBe("waiting");
	await act(() => first.result.current.retry(other.id));
	await act(() => first.result.current.remove(other.id));
	expect(stored.get(other.id)).toBe(other);
	await act(connect);
	expect(send).toHaveBeenCalledTimes(1);
	expect(stored.get(other.id)).toBe(other);
	expect(
		jest.mocked(store.listByUid).mock.calls.every(([userId]) => userId === uid),
	).toBe(true);

	await first.unmount();
	const second = await open(otherUid);
	await waitFor(() => expect(second.result.current.items).toEqual([other]));
	expect(second.result.current.countForUser(uid)).toBe(0);
	expect(second.result.current.countForUser(otherUid)).toBe(1);
});

it("fills free slots without exceeding the upload limit and clears progress", async () => {
	const total = maxConcurrentUploads + 1;
	for (let index = 0; index < total; index++) {
		const id = String(index);
		stored.set(id, { ...queued, id, createdAt: index });
	}
	const update = {
		phase: "uploading",
		bytesTransferred: 1,
		totalBytes: 2,
	} as const;
	const finish: Array<(value: Attachment) => void> = [];
	send.mockImplementation(async (_item, _checkpoint, progress) => {
		progress?.(update);
		return new Promise<Attachment>((resolve) => finish.push(resolve));
	});
	online = true;
	const { result } = await open();
	await waitFor(() => expect(send).toHaveBeenCalledTimes(maxConcurrentUploads));
	expect(result.current.progress["0"]).toEqual(update);
	await act(async () => finish[0]?.(landed));
	expect(send).toHaveBeenCalledTimes(total);
	expect(result.current.progress["0"]).toBeUndefined();
	await act(async () => {
		for (const resolve of finish.slice(1)) resolve(landed);
	});
	expect(result.current.items).toEqual([]);
	expect(result.current.progress).toEqual({});
});

it("does not remove a waiting copy once its upload has started", async () => {
	stored.set(queued.id, queued);
	online = true;
	let finish!: (value: Attachment) => void;
	send.mockImplementationOnce(
		() =>
			new Promise<Attachment>((resolve) => {
				finish = resolve;
			}),
	);
	const { result } = await open();
	await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
	await act(async () => {
		await expect(
			result.current.remove(queued.id, { onlyPending: true }),
		).rejects.toThrow("Upload already started");
	});
	expect(stored.get(queued.id)?.status).toBe("uploading");
	await act(async () => finish(landed));
	expect(stored.size).toBe(0);
});

it("does not recover another provider's active send or restore its removed row", async () => {
	stored.set(queued.id, queued);
	online = true;
	let rejectUpload!: (reason: unknown) => void;
	send.mockImplementationOnce(
		() =>
			new Promise<Attachment>((_resolve, reject) => {
				rejectUpload = reject;
			}),
	);

	const first = await open();
	await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
	const second = await open();
	await waitFor(() =>
		expect(second.result.current.items[0]?.status).toBe("uploading"),
	);
	await act(() => second.result.current.remove(queued.id));
	await act(async () => rejectUpload({ code: "unavailable" }));
	expect(send).toHaveBeenCalledTimes(1);
	expect(stored.size).toBe(0);
	expect(first.result.current.items).toEqual([]);
	expect(second.result.current.items).toEqual([]);
});

it("retries local cleanup without resending an acknowledged upload", async () => {
	jest.useFakeTimers();
	stored.set(queued.id, queued);
	online = true;
	jest.mocked(store.delete).mockRejectedValueOnce(new Error("Delete failed"));
	const { result } = await open();
	await act(async () => {});
	expect(stored.get(queued.id)?.status).toBe("uploading");
	await act(() => jest.advanceTimersByTimeAsync(retryDelay(0)));
	expect(send).toHaveBeenCalledTimes(1);
	expect(stored.size).toBe(0);
	expect(result.current.items).toEqual([]);
});
