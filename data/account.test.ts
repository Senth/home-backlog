import { deleteAccount } from "@/data/account";
import { clearDeviceData } from "@/data/device-data.web";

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
				getItem: (key: string) => mockStorage.get(key) ?? null,
				setItem: (key: string, value: string) => mockStorage.set(key, value),
				removeItem: (key: string) => mockStorage.delete(key),
			},
			location: { replace },
		},
	});
});

afterEach(() => {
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

		await expect(deleteAccount(false, uid)).resolves.toEqual(plan);
		expect(mockCall).toHaveBeenCalledWith({ dryRun: false, uid });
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
	await expect(deleteAccount(false, uid)).rejects.toThrow("response lost");
	const { deletionReceipt } = mockCall.mock.calls[0][0];
	expect(deletionReceipt).toEqual(expect.any(String));

	await expect(deleteAccount(false, uid)).resolves.toEqual(plan);
	expect(mockCall).toHaveBeenLastCalledWith({
		dryRun: false,
		uid,
		deletionReceipt,
	});
	mockStorage.set("outbox", "some local state");
	await clearDeviceData("/login?deleted=1", uid);
	expect([...mockStorage.values()]).toEqual([deletionReceipt]);
	expect(replace).toHaveBeenCalledWith("/login?deleted=1");
});
