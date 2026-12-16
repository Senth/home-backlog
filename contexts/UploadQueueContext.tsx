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
import { prepareAttachment, sendPreparedAttachment } from "@/data/attachments";
import { withOutboxLock } from "@/data/outbox-store";
import * as store from "@/data/upload-queue-store";
import { isOnline } from "@/hooks/use-online-status";
import {
	type AttachmentUploadProgress,
	isImageType,
} from "@/models/attachment";
import { maxConcurrentUploads } from "@/models/upload-batch";
import {
	classifyUploadError,
	countForUser,
	failedFor,
	type QueuedUpload,
	retryDelay,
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
};
type QueueSnapshot = {
	items: QueuedUpload[];
	previewUrls: Record<string, string>;
};
type UploadQueueContextType = QueueActions &
	QueueSnapshot & {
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
	const [snapshot, setSnapshot] = useState<QueueSnapshot>({
		items: [],
		previewUrls: {},
	});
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
		const retryAt = new Map<string, number>();
		const previews = new Map<string, string>();
		const sent = new Set<string>();
		const drainLock = `upload-queue:${uid}`;
		const storeLock = `${drainLock}:store`;
		const web = Platform.OS === "web" && typeof window !== "undefined";

		const publish = (items: QueuedUpload[]) => {
			if (!live) return;
			const ids = new Set(items.map(({ id }) => id));
			for (const [id, url] of previews) {
				if (ids.has(id)) continue;
				URL.revokeObjectURL(url);
				previews.delete(id);
			}
			if (web && typeof URL.createObjectURL === "function") {
				for (const item of items) {
					if (previews.has(item.id) || !isImageType(item.contentType)) continue;
					try {
						previews.set(
							item.id,
							URL.createObjectURL(item.thumb ?? item.original),
						);
					} catch {}
				}
			}
			setSnapshot({ items, previewUrls: Object.fromEntries(previews) });
		};

		const refresh = async () => {
			if (!live) return;
			const items = await store.listByUid(uid).catch(() => undefined);
			if (items) publish(items);
		};
		const changeQueue = <T,>(change: () => Promise<T>) =>
			withOutboxLock(storeLock, async () => {
				const result = await change();
				await refresh();
				return result;
			});

		const send = async (item: QueuedUpload) => {
			try {
				let next: QueuedUpload | undefined = item;
				if (live && isOnline()) {
					try {
						await sendPreparedAttachment(
							item.homeId,
							item.nodeId,
							uid,
							item,
							(update) => {
								if (live)
									setProgress((current) => ({ ...current, [item.id]: update }));
							},
						);
						sent.add(item.id);
						next = undefined;
					} catch (reason) {
						const { kind, failureKey } = classifyUploadError(reason);
						if (live)
							next =
								kind === "transient"
									? { ...item, attempts: item.attempts + 1 }
									: { ...item, status: "failed", failureKey };
					}
				}
				await changeQueue(async () => {
					if (!next) {
						await store.delete(item.id);
						sent.delete(item.id);
					} else if (await store.get(item.id)) {
						if (next.attempts > item.attempts)
							retryAt.set(item.id, Date.now() + retryDelay(item.attempts));
						await store.put(next);
					}
				});
			} finally {
				if (live) {
					setProgress(({ [item.id]: _finished, ...current }) => current);
				}
			}
		};

		const claim = async (slots: number) => {
			const items = await store.listByUid(uid);
			if (!live || !isOnline()) return [];
			const now = Date.now();
			const waiting = items.filter((item) => item.status === "waiting");
			const claimed = waiting
				.filter(({ id }) => (retryAt.get(id) ?? 0) <= now)
				.sort((a, b) => a.createdAt - b.createdAt)
				.slice(0, slots);
			for (const item of claimed) {
				await store.put({ ...item, status: "uploading" });
				retryAt.delete(item.id);
			}
			if (claimed.length < slots) {
				const earliest = Math.min(
					...waiting.map(({ id }) => retryAt.get(id) ?? Infinity),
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
				await changeQueue(async () => {
					for (const item of await store.listByUid(uid)) {
						if (sent.has(item.id)) {
							await store.delete(item.id);
							sent.delete(item.id);
						} else if (item.status === "uploading") {
							await store.put({ ...item, status: "waiting" });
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
							const claimed = await changeQueue(() => claim(slots));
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
						await changeQueue(() => store.put(item));
						results.push({ status: "fulfilled", value: item });
					} catch (reason) {
						results.push({ status: "rejected", reason });
					}
				}
				drain();
				return results;
			},
			async retry(id) {
				await changeQueue(async () => {
					const item = await store.get(id);
					if (item?.uid !== uid || item.status !== "failed") return;
					await store.put({
						...item,
						status: "waiting",
						attempts: 0,
						failureKey: null,
					});
				});
				drain();
			},
			async remove(id, options) {
				await changeQueue(async () => {
					const item = await store.get(id);
					if (item?.uid !== uid) return;
					if (options?.onlyPending && item.status === "uploading")
						throw new Error("Upload already started");
					await store.delete(id);
					retryAt.delete(id);
				});
			},
		};

		void withOutboxLock(storeLock, refresh);
		drain();
		if (web) window.addEventListener("online", drain);
		return () => {
			live = false;
			wakeDrain?.();
			actions.current = null;
			clearTimeout(retryTimer);
			if (web) window.removeEventListener("online", drain);
			for (const url of previews.values()) URL.revokeObjectURL(url);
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
		};
	}, []);

	return (
		<UploadQueueContext.Provider
			value={{
				...snapshot,
				progress,
				waitingFor: (nodeId) => waitingFor(nodeId, snapshot.items),
				failedFor: (nodeId) => failedFor(nodeId, snapshot.items),
				countForUser: (userId) => countForUser(userId, snapshot.items),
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
