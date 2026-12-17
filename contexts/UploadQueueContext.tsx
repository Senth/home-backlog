import {
	createContext,
	type ReactNode,
	useContext,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { Platform } from "react-native";
import {
	prepareAttachment,
	removeQueuedAttachment,
	sendPreparedAttachment,
} from "@/data/attachments";
import { withOutboxLock } from "@/data/outbox-store";
import * as store from "@/data/upload-queue-store";
import { isOnline } from "@/hooks/use-online-status";
import type { AttachmentUploadProgress } from "@/models/attachment";
import {
	classifyUploadError,
	countForUser,
	failedFor,
	maxConcurrentUploads,
	type QueuedUpload,
	retryDelay,
	uploadQueueKey,
	waitingFor,
} from "@/models/upload-queue";

type AttachmentFile = Parameters<typeof prepareAttachment>[0];
type QueueActions = {
	enqueue: (
		homeId: string,
		nodeId: string,
		files: readonly AttachmentFile[],
	) => Promise<PromiseSettledResult<QueuedUpload>[]>;
	retry: (id: string) => Promise<void>;
	remove: (id: string, options?: { onlyPending: boolean }) => Promise<void>;
	removeHome: (homeId: string) => Promise<void>;
};
type UploadQueueContextType = QueueActions & {
	items: QueuedUpload[];
	progress: Record<string, AttachmentUploadProgress>;
	waitingFor: (nodeId: string) => QueuedUpload[];
	failedFor: (nodeId: string) => QueuedUpload[];
	countForUser: (uid: string) => number;
};

const UploadQueueContext = createContext<UploadQueueContextType | undefined>(
	undefined,
);

export function UploadQueueProvider({
	uid,
	children,
}: {
	uid: string;
	children: ReactNode;
}) {
	const [items, setItems] = useState<QueuedUpload[]>([]);
	const [progress, setProgress] = useState<
		Record<string, AttachmentUploadProgress>
	>({});
	const actions = useRef<QueueActions | null>(null);

	useEffect(() => {
		let live = true;
		let draining = false;
		let drainRequested = false;
		let persistenceRequested = false;
		let wakeDrain: (() => void) | undefined;
		let retryTimer: ReturnType<typeof setTimeout> | undefined;
		const sent = new Set<string>();
		const drainLock = uploadQueueKey(uid);
		const storeLock = `${drainLock}:store`;
		const web = Platform.OS === "web" && typeof window !== "undefined";
		const channel =
			web && typeof window.BroadcastChannel === "function"
				? new window.BroadcastChannel(drainLock)
				: undefined;

		const refresh = async () => {
			if (!live) return;
			const items = await store.listByUid(uid).catch(() => undefined);
			if (live && items) setItems(items);
			return items;
		};
		const changeQueue = <T,>(
			change: (
				put: typeof store.put,
				remove: typeof store.delete,
			) => Promise<T>,
		) =>
			withOutboxLock(storeLock, async () => {
				let changed = false;
				try {
					return await change(
						async (item) => {
							await store.put(item);
							changed = true;
						},
						async (id) => {
							await store.delete(id);
							changed = true;
						},
					);
				} finally {
					if (changed) {
						if (channel) {
							const sender = live
								? channel
								: new window.BroadcastChannel(drainLock);
							sender.postMessage(null);
							if (!live) sender.close();
						}
						await refresh();
					}
				}
			});

		const send = async (item: QueuedUpload) => {
			try {
				let uploaded = false;
				let failure: ReturnType<typeof classifyUploadError> | undefined;
				if (live && isOnline()) {
					try {
						await sendPreparedAttachment(
							item,
							(changes) =>
								changeQueue(async (put) => {
									const current = await store.get(item.id);
									if (!current) throw new Error("Upload was removed");
									await put({ ...current, ...changes });
								}),
							(update) => {
								if (live)
									setProgress((current) => ({ ...current, [item.id]: update }));
							},
						);
						sent.add(item.id);
						uploaded = true;
					} catch (reason) {
						failure = classifyUploadError(reason);
					}
				}
				await changeQueue(async (put, remove) => {
					if (uploaded) {
						await remove(item.id);
						sent.delete(item.id);
					} else {
						const current = await store.get(item.id);
						if (!current) return;
						if (failure?.kind === "permanent" && live) {
							await put({
								...current,
								status: "failed",
								failureKey: failure.failureKey,
							});
						} else {
							await put({
								...current,
								status: "waiting",
								attempts: current.attempts + (failure ? 1 : 0),
								retryAt: failure
									? Date.now() + retryDelay(current.attempts)
									: current.retryAt,
							});
						}
					}
				});
			} finally {
				if (live) {
					setProgress(({ [item.id]: _finished, ...current }) => current);
				}
			}
		};

		const claim = async (slots: number, put: typeof store.put) => {
			const items = await store.listByUid(uid);
			if (!live || !isOnline()) return [];
			const now = Date.now();
			const waiting = items.filter((item) => item.status === "waiting");
			const claimed = waiting
				.filter(({ retryAt }) => (retryAt ?? 0) <= now)
				.sort((a, b) => a.createdAt - b.createdAt)
				.slice(0, slots);
			for (const item of claimed) {
				await put({ ...item, status: "uploading", retryAt: undefined });
			}
			if (claimed.length < slots) {
				const earliest = waiting.reduce(
					(soonest, { retryAt = 0 }) =>
						retryAt > now ? Math.min(soonest, retryAt) : soonest,
					Infinity,
				);
				if (earliest !== Infinity)
					retryTimer = setTimeout(drain, Math.max(0, earliest - Date.now()));
			}
			return claimed;
		};

		const drain = () => {
			if (!live) return;
			if (draining) {
				drainRequested = true;
				wakeDrain?.();
				return;
			}
			draining = true;
			clearTimeout(retryTimer);
			void withOutboxLock(drainLock, async () => {
				if (!live) return;
				await changeQueue(async (put, remove) => {
					for (const item of await store.listByUid(uid)) {
						if (sent.has(item.id)) {
							await remove(item.id);
							sent.delete(item.id);
						} else if (item.status === "uploading") {
							await put({ ...item, status: "waiting" });
						} else if (
							item.status === "failed" &&
							item.failureKey === "detail.attachmentsNodeGone" &&
							item.cleanupPaths?.length
						) {
							await put({
								...item,
								status: "waiting",
								storageStarted: false,
								commitPending: false,
							});
						}
					}
				});
				const active = new Set<Promise<void>>();
				let saveFailed = false;
				try {
					while (live && !saveFailed) {
						drainRequested = false;
						clearTimeout(retryTimer);
						const wake = new Promise<void>((resolve) => {
							wakeDrain = resolve;
						});
						const slots = maxConcurrentUploads - active.size;
						if (slots > 0 && isOnline()) {
							const claimed = await changeQueue((put) => claim(slots, put));
							for (const item of claimed) {
								const upload = send(item)
									.catch(() => {
										saveFailed = true;
									})
									.finally(() => {
										active.delete(upload);
										wakeDrain?.();
									});
								active.add(upload);
							}
						}
						if (active.size === 0) break;
						await wake;
					}
				} finally {
					wakeDrain = undefined;
					await Promise.all(active);
				}
				if (saveFailed)
					throw new Error("Could not save an upload queue change");
			})
				.catch(() => {
					clearTimeout(retryTimer);
					if (live && isOnline()) retryTimer = setTimeout(drain, retryDelay(0));
				})
				.finally(() => {
					draining = false;
					if (drainRequested) {
						drainRequested = false;
						drain();
					}
				});
		};

		actions.current = {
			async enqueue(homeId, nodeId, files) {
				if (files.length === 0) return [];
				if (!persistenceRequested) {
					persistenceRequested = true;
					void store.requestPersistentStorage();
				}
				const results: PromiseSettledResult<QueuedUpload>[] = [];
				for (const file of files) {
					try {
						const prepared = await prepareAttachment(file);
						const item: QueuedUpload = {
							...prepared,
							id: crypto.randomUUID(),
							uid,
							homeId,
							nodeId,
							createdAt: Date.now(),
							attempts: 0,
							status: "waiting",
							failureKey: null,
						};
						await changeQueue(async (put) => {
							if (!live) throw new Error("Upload queue is not mounted");
							await put(item);
						});
						results.push({ status: "fulfilled", value: item });
						drain();
					} catch (reason) {
						results.push({ status: "rejected", reason });
					}
				}
				return results;
			},
			async retry(id) {
				await changeQueue(async (put) => {
					const item = await store.get(id);
					if (item?.uid !== uid || item.status !== "failed") return;
					await put({
						...item,
						status: "waiting",
						attempts: 0,
						failureKey: null,
						retryAt: undefined,
					});
				});
				drain();
			},
			async remove(id, options) {
				await changeQueue(async (put, remove) => {
					const item = await store.get(id);
					if (item?.uid !== uid) return;
					if (options?.onlyPending && item.status === "uploading")
						throw new Error("Upload already started");
					let current = item;
					await removeQueuedAttachment(item, async (changes) => {
						current = { ...current, ...changes };
						await put(current);
					});
					await remove(id);
				});
			},
			async removeHome(homeId) {
				await changeQueue(async (_put, remove) => {
					for (const item of await store.listByUid(uid)) {
						if (item.homeId === homeId) await remove(item.id);
					}
				});
			},
		};

		void withOutboxLock(storeLock, refresh);
		drain();
		if (channel) {
			channel.onmessage = () => {
				void withOutboxLock(storeLock, refresh).then((items) => {
					if (items?.some(({ status }) => status === "waiting")) drain();
				});
			};
		}
		if (web) window.addEventListener("online", drain);
		return () => {
			live = false;
			wakeDrain?.();
			actions.current = null;
			clearTimeout(retryTimer);
			if (web) window.removeEventListener("online", drain);
			channel?.close();
		};
	}, [uid]);

	const queueActions = useMemo<QueueActions>(() => {
		const currentActions = () => {
			if (!actions.current) throw new Error("Upload queue is not mounted");
			return actions.current;
		};
		return {
			enqueue: async (...args) => currentActions().enqueue(...args),
			retry: async (id) => currentActions().retry(id),
			remove: async (...args) => currentActions().remove(...args),
			removeHome: async (homeId) => currentActions().removeHome(homeId),
		};
	}, []);

	return (
		<UploadQueueContext.Provider
			value={{
				items,
				progress,
				waitingFor: (nodeId) => waitingFor(nodeId, items),
				failedFor: (nodeId) => failedFor(nodeId, items),
				countForUser: (userId) => countForUser(userId, items),
				...queueActions,
			}}
		>
			{children}
		</UploadQueueContext.Provider>
	);
}

export function useUploadQueue() {
	const context = useContext(UploadQueueContext);
	if (context === undefined)
		throw new Error(
			"useUploadQueue must be used within an UploadQueueProvider",
		);
	return context;
}
