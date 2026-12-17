import AsyncStorage from "@react-native-async-storage/async-storage";
import { signOut } from "firebase/auth";
import { clearIndexedDbPersistence } from "firebase/firestore";
import { deleteAccount, resumeAccountDeletion } from "@/data/account";
import { clearDeviceData } from "@/data/device-data.web";
import { accountDeletionKeyPrefix } from "@/models/account-deletion";
import { callableError } from "@/tests/support/callable-error";

jest.mock("@/config/firebase", () => ({ auth: {}, db: {}, functions: {} }));
jest.mock("firebase/auth", () => ({ signOut: jest.fn() }));
jest.mock("firebase/firestore", () => ({
	clearIndexedDbPersistence: jest.fn(),
	terminate: jest.fn(),
}));
jest.mock("firebase/functions", () => ({
	httpsCallable: () => mockCall,
}));
jest.mock("@/data/upload-queue-store", () =>
	jest.requireActual("@/data/upload-queue-store.web"),
);
jest.mock("@react-native-async-storage/async-storage", () => ({
	getAllKeys: async () => Array.from(mockStorage.keys()),
	removeMany: async (keys: string[]) => {
		for (const key of keys) mockStorage.delete(key);
	},
}));

const mockCall = jest.fn();
const mockStorage = new Map<string, string>();
const uid = "former-user";
const deletionKey = `${accountDeletionKeyPrefix}${uid}`;
const plan = { homes: [], apiKeys: [] };
const replace = jest.fn();
const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
const originalIndexedDB = Object.getOwnPropertyDescriptor(
	globalThis,
	"indexedDB",
);

beforeEach(() => {
	mockStorage.clear();
	mockCall.mockResolvedValue({ data: plan });
	Object.defineProperty(globalThis, "window", {
		configurable: true,
		value: {
			localStorage: {
				get length() {
					return mockStorage.size;
				},
				key: (index: number) => Array.from(mockStorage.keys())[index] ?? null,
				getItem: (key: string) => mockStorage.get(key) ?? null,
				setItem: (key: string, value: string) => mockStorage.set(key, value),
				removeItem: (key: string) => mockStorage.delete(key),
			},
			location: { replace },
		},
	});
});

afterEach(() => {
	jest.restoreAllMocks();
	for (const [key, original] of [
		["window", originalWindow],
		["indexedDB", originalIndexedDB],
	] as const) {
		if (original) Object.defineProperty(globalThis, key, original);
		else Reflect.deleteProperty(globalThis, key);
	}
});

function unavailableIndexedDB() {
	throw new DOMException("IndexedDB is blocked", "SecurityError");
}

it.each([
	["missing", undefined],
	["empty", { open: unavailableIndexedDB, databases: async () => [] }],
])(
	"deletes the account without an intent when the upload store is %s",
	async (_name, indexedDB) => {
		Object.defineProperty(globalThis, "indexedDB", {
			configurable: true,
			value: indexedDB,
		});

		await expect(deleteAccount(false, uid, plan)).resolves.toEqual(plan);
		expect(mockCall).toHaveBeenCalledWith({ dryRun: false, uid, expected: [] });
		expect(mockStorage.size).toBe(0);
		await clearDeviceData("/login?deleted=1", uid);
		expect(replace).toHaveBeenCalledWith("/login?deleted=1");
	},
);

it("keeps a durable receipt across a lost response and sign-out when the queue may exist", async () => {
	Object.defineProperty(globalThis, "indexedDB", {
		configurable: true,
		value: { open: unavailableIndexedDB },
	});
	mockCall.mockImplementationOnce(async ({ deletionReceipt }) => {
		expect([...mockStorage.values()]).toContain(deletionReceipt);
		throw new Error("response lost");
	});
	await expect(deleteAccount(false, uid, plan)).rejects.toThrow(
		"response lost",
	);
	const { deletionReceipt } = mockCall.mock.calls[0][0];
	expect(deletionReceipt).toEqual(expect.any(String));

	await expect(deleteAccount(false, uid, plan)).resolves.toEqual(plan);
	expect(mockCall).toHaveBeenLastCalledWith({
		dryRun: false,
		uid,
		expected: [],
		deletionReceipt,
	});
	mockStorage.set("outbox", "some local state");
	await clearDeviceData("/login?deleted=1", uid);
	expect([...mockStorage.values()]).toEqual([deletionReceipt]);
	expect(replace).toHaveBeenCalledWith("/login?deleted=1");
});

it.each(["full", "blocked"])(
	"deletes the account and reloads sign-out when IndexedDB is blocked and localStorage is %s",
	async (storageStatus) => {
		Object.defineProperty(globalThis, "indexedDB", {
			configurable: true,
			value: { open: unavailableIndexedDB, databases: unavailableIndexedDB },
		});
		const blocked = new DOMException(
			"localStorage is blocked",
			"SecurityError",
		);
		jest.spyOn(window.localStorage, "setItem").mockImplementation(() => {
			throw storageStatus === "full"
				? new DOMException("localStorage is full", "QuotaExceededError")
				: blocked;
		});
		if (storageStatus === "blocked") {
			jest.spyOn(window.localStorage, "getItem").mockImplementation(() => {
				throw blocked;
			});
			jest.spyOn(AsyncStorage, "getAllKeys").mockRejectedValueOnce(blocked);
			jest.mocked(signOut).mockRejectedValueOnce(blocked);
		} else {
			jest.spyOn(AsyncStorage, "removeMany").mockRejectedValueOnce(blocked);
		}
		jest.mocked(clearIndexedDbPersistence).mockRejectedValueOnce(blocked);

		await expect(deleteAccount(false, uid, plan)).resolves.toEqual(plan);
		expect(mockCall).toHaveBeenCalledWith({ dryRun: false, uid, expected: [] });
		expect(mockStorage.has(deletionKey)).toBe(false);
		await expect(
			clearDeviceData("/login?deleted=1", uid),
		).resolves.toBeUndefined();
		expect(signOut).toHaveBeenCalledTimes(1);
		expect(replace).toHaveBeenCalledWith("/login?deleted=1");
	},
);

it.each(["blocked", "recent-login", "count-changed"])(
	"drops its fresh receipt when the server refuses with %s",
	async (reason) => {
		Object.defineProperty(globalThis, "indexedDB", {
			configurable: true,
			value: { open: unavailableIndexedDB },
		});
		const failure = callableError("failed-precondition", reason);
		mockCall.mockRejectedValueOnce(failure);

		await expect(deleteAccount(false, uid, plan)).rejects.toBe(failure);
		expect(mockStorage.has(deletionKey)).toBe(false);
	},
);

it("preserves the server error when cancelling a receipt fails", async () => {
	Object.defineProperty(globalThis, "indexedDB", {
		configurable: true,
		value: { open: unavailableIndexedDB },
	});
	jest.spyOn(window.localStorage, "removeItem").mockImplementation(() => {
		throw new DOMException("localStorage is blocked", "SecurityError");
	});
	const failure = callableError("failed-precondition", "recent-login");
	mockCall.mockRejectedValueOnce(failure);

	await expect(deleteAccount(false, uid, plan)).rejects.toBe(failure);
	expect(mockStorage.has(deletionKey)).toBe(true);
});

it("resumes fallback receipts when IndexedDB opens but transactions fail", async () => {
	const database = {
		close: jest.fn(),
		onversionchange: () => {},
		transaction: unavailableIndexedDB,
	};
	Object.defineProperty(globalThis, "indexedDB", {
		configurable: true,
		value: {
			open: () => {
				const request = { result: database, onsuccess: () => {} };
				queueMicrotask(() => request.onsuccess());
				return request;
			},
		},
	});
	mockStorage.set(deletionKey, "saved-receipt");
	mockStorage.set(`${accountDeletionKeyPrefix}next-user`, "next-receipt");
	mockCall
		.mockResolvedValueOnce({ data: true })
		.mockResolvedValueOnce({ data: false });

	try {
		await expect(resumeAccountDeletion()).resolves.toBeUndefined();
		expect(mockCall).toHaveBeenNthCalledWith(1, {
			uid,
			checkDeletionReceipt: "saved-receipt",
		});
		expect(mockCall).toHaveBeenNthCalledWith(2, {
			uid: "next-user",
			checkDeletionReceipt: "next-receipt",
		});
		expect(mockStorage.get(deletionKey)).toBe("saved-receipt");

		jest.spyOn(window.localStorage, "key").mockImplementation(() => {
			throw new DOMException("localStorage is blocked", "SecurityError");
		});
		mockCall.mockClear();
		await expect(resumeAccountDeletion()).resolves.toBeUndefined();
		expect(mockCall).not.toHaveBeenCalled();
	} finally {
		database.onversionchange();
	}
});
