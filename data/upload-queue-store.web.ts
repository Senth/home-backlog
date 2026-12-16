import { accountDeletionKeyPrefix } from "@/models/account-deletion";
import type { QueuedUpload } from "@/models/upload-queue";

const databaseName = "hb-upload-queue";
const storeName = "uploads";
const deletionStore = "accountDeletions";
let databasePromise: Promise<IDBDatabase> | undefined;
let persistenceRequest: Promise<void> | undefined;

type Deletion = { uid: string; receipt?: string };

export async function requestPersistentStorage(): Promise<void> {
	if (
		!persistenceRequest &&
		typeof navigator !== "undefined" &&
		navigator.storage?.persist
	) {
		persistenceRequest = Promise.resolve()
			.then(() => navigator.storage.persist())
			.then(() => undefined)
			.catch(() => undefined);
	}
	await persistenceRequest;
}

function openDatabase(): Promise<IDBDatabase> {
	if (databasePromise) return databasePromise;
	const opening = new Promise<IDBDatabase>((resolve, reject) => {
		const request = indexedDB.open(databaseName, 2);
		let blocked = false;
		request.onblocked = () => {
			blocked = true;
			reject(new Error("IndexedDB upload store is blocked"));
		};
		request.onupgradeneeded = () => {
			const database = request.result;
			if (!database.objectStoreNames.contains(storeName)) {
				const store = database.createObjectStore(storeName, { keyPath: "id" });
				store.createIndex("uid", "uid", { unique: false });
			}
			database.createObjectStore(deletionStore, { keyPath: "uid" });
		};
		request.onsuccess = () => {
			const database = request.result;
			if (blocked) {
				database.close();
				return;
			}
			database.onversionchange = () => {
				database.close();
				databasePromise = undefined;
			};
			resolve(database);
		};
		request.onerror = () => reject(request.error);
	});
	const cached = opening.catch((error: unknown) => {
		databasePromise = undefined;
		throw error;
	});
	databasePromise = cached;
	return cached;
}

export async function open(): Promise<void> {
	await openDatabase();
}

async function transact<T>(
	stores: string | string[],
	mode: IDBTransactionMode,
	operation: (transaction: IDBTransaction) => Promise<T>,
): Promise<T> {
	const database = await openDatabase();
	const transaction = database.transaction(stores, mode);
	const finished = new Promise<void>((resolve, reject) => {
		transaction.oncomplete = () => resolve();
		transaction.onabort = () =>
			reject(transaction.error ?? new Error("IndexedDB transaction failed"));
	});
	const [result] = await Promise.all([operation(transaction), finished]);
	return result;
}

function resultOf<T>(request: IDBRequest<T>): Promise<T> {
	return new Promise<T>((resolve, reject) => {
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
	});
}

export function put(upload: QueuedUpload): Promise<void> {
	return transact(
		[storeName, deletionStore],
		"readwrite",
		async (transaction) => {
			const deletion: Deletion | undefined = await resultOf(
				transaction.objectStore(deletionStore).get(upload.uid),
			);
			if (deletion && !deletion.receipt) throw new Error("Account was deleted");
			await resultOf(transaction.objectStore(storeName).put(upload));
		},
	);
}

export function get(id: string): Promise<QueuedUpload | undefined> {
	return transact(storeName, "readonly", (transaction) =>
		resultOf(transaction.objectStore(storeName).get(id)),
	);
}

function remove(id: string): Promise<void> {
	return transact(storeName, "readwrite", (transaction) =>
		resultOf(transaction.objectStore(storeName).delete(id)),
	);
}

export { remove as delete };

export function listByUid(uid: string): Promise<QueuedUpload[]> {
	return transact(storeName, "readonly", (transaction) =>
		resultOf(transaction.objectStore(storeName).index("uid").getAll(uid)),
	);
}

function deletionStorage(): Storage | undefined {
	try {
		return window.localStorage;
	} catch {
		return undefined;
	}
}

async function deletionDatabaseStatus() {
	try {
		if (typeof indexedDB === "undefined") return "absent";
		await openDatabase();
		return "ready";
	} catch {
		const databases = await Promise.resolve()
			.then(() => indexedDB.databases?.())
			.catch(() => undefined);
		return databases?.every(({ name }) => name !== databaseName)
			? "absent"
			: "unavailable";
	}
}

export async function beginAccountDeletion(
	uid: string,
): Promise<{ receipt: string; fresh: boolean } | undefined> {
	const key = `${accountDeletionKeyPrefix}${uid}`;
	const fallback = deletionStorage();
	const saved = fallback?.getItem(key);
	if (saved) return { receipt: saved, fresh: false };
	const status = await deletionDatabaseStatus();
	if (status === "absent") return;
	if (status === "unavailable") {
		if (!fallback) throw new Error("Could not save an account deletion intent");
		const receipt = crypto.randomUUID();
		fallback.setItem(key, receipt);
		return { receipt, fresh: true };
	}
	return transact(deletionStore, "readwrite", async (transaction) => {
		const store = transaction.objectStore(deletionStore);
		const deletion: Deletion | undefined = await resultOf(store.get(uid));
		if (deletion) {
			if (!deletion.receipt) throw new Error("Account was deleted");
			return { receipt: deletion.receipt, fresh: false };
		}
		const receipt = crypto.randomUUID();
		await resultOf(store.add({ uid, receipt }));
		return { receipt, fresh: true };
	});
}

export async function cancelAccountDeletion(
	uid: string,
	receipt: string,
): Promise<void> {
	const key = `${accountDeletionKeyPrefix}${uid}`;
	const fallback = deletionStorage();
	if (fallback?.getItem(key) === receipt) {
		fallback.removeItem(key);
		return;
	}
	return transact(deletionStore, "readwrite", async (transaction) => {
		const store = transaction.objectStore(deletionStore);
		const deletion: Deletion | undefined = await resultOf(store.get(uid));
		if (deletion?.receipt === receipt) await resultOf(store.delete(uid));
	});
}

export async function pendingAccountDeletions(): Promise<
	{ uid: string; receipt: string }[]
> {
	if ((await deletionDatabaseStatus()) !== "ready") return [];
	const deletions: Deletion[] = await transact(
		deletionStore,
		"readonly",
		(transaction) => resultOf(transaction.objectStore(deletionStore).getAll()),
	);
	const fallback = deletionStorage();
	if (fallback) {
		for (let index = 0; index < fallback.length; index += 1) {
			const key = fallback.key(index);
			if (!key?.startsWith(accountDeletionKeyPrefix)) continue;
			const receipt = fallback.getItem(key);
			if (receipt) {
				deletions.push({
					uid: key.slice(accountDeletionKeyPrefix.length),
					receipt,
				});
			}
		}
	}
	return deletions.flatMap(({ uid, receipt }) =>
		receipt ? [{ uid, receipt }] : [],
	);
}

export async function purgeDeletedUploads(uid: string): Promise<void> {
	const key = `${accountDeletionKeyPrefix}${uid}`;
	const fallback = deletionStorage();
	const status = await deletionDatabaseStatus();
	if (status === "absent") return;
	if (status === "unavailable") {
		if (fallback?.getItem(key)) return;
		throw new Error("Could not purge the account's upload queue");
	}
	await transact(
		[storeName, deletionStore],
		"readwrite",
		async (transaction) => {
			const store = transaction.objectStore(storeName);
			const ids = await resultOf(store.index("uid").getAllKeys(uid));
			await Promise.all([
				resultOf(transaction.objectStore(deletionStore).put({ uid })),
				...ids.map((id) => resultOf(store.delete(id))),
			]);
		},
	);
	fallback?.removeItem(key);
}
