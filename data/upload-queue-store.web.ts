import type { QueuedUpload } from "@/models/upload-queue";

const databaseName = "hb-upload-queue";
const storeName = "uploads";
let databasePromise: Promise<IDBDatabase> | undefined;
let persistenceRequest: Promise<void> | undefined;

async function requestPersistentStorage(): Promise<void> {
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
		const request = indexedDB.open(databaseName, 1);
		request.onupgradeneeded = () => {
			const database = request.result;
			const store = database.createObjectStore(storeName, { keyPath: "id" });
			store.createIndex("uid", "uid", { unique: false });
		};
		request.onsuccess = () => {
			const database = request.result;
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
	await requestPersistentStorage();
	await openDatabase();
}

async function transact<T>(
	mode: IDBTransactionMode,
	operation: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
	await open();
	const database = await openDatabase();
	return new Promise<T>((resolve, reject) => {
		const transaction = database.transaction(storeName, mode);
		const request = operation(transaction.objectStore(storeName));
		let result: T | undefined;
		request.onsuccess = () => {
			result = request.result;
		};
		request.onerror = () => reject(request.error);
		transaction.oncomplete = () => resolve(result as T);
		transaction.onerror = () =>
			reject(
				transaction.error ??
					request.error ??
					new Error("IndexedDB transaction failed"),
			);
		transaction.onabort = () =>
			reject(
				transaction.error ??
					request.error ??
					new Error("IndexedDB transaction failed"),
			);
	});
}

export function put(upload: QueuedUpload): Promise<void> {
	return transact("readwrite", (store) => store.put(upload)).then(
		() => undefined,
	);
}

export function get(id: string): Promise<QueuedUpload | undefined> {
	return transact("readonly", (store) => store.get(id));
}

function remove(id: string): Promise<void> {
	return transact("readwrite", (store) => store.delete(id)).then(
		() => undefined,
	);
}

export { remove as delete };

export function listByUid(uid: string): Promise<QueuedUpload[]> {
	return transact("readonly", (store) => store.index("uid").getAll(uid));
}
