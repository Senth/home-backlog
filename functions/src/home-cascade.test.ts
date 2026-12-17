import { jest } from "@jest/globals";
import { Timestamp } from "firebase-admin/firestore";

let members: Record<string, string> | undefined;
const nodeAttachments: unknown[] = [
	[{ id: "a" }, { id: "b" }],
	[null, { id: "c" }, { name: "no id" }],
	"junk",
	undefined,
	null,
	[],
	[7],
];
let claim: unknown;
const remove = jest.fn();
const homeRef = {
	get: async () => ({
		get: (field: string) =>
			(
				({
					members,
					name: members && "Sjöstugan",
					deletionClaim: claim,
				}) as Record<string, unknown>
			)[field],
	}),
	listCollections: async () => [childCollection],
	collection: () => ({
		count: () => ({ get: async () => ({ data: () => ({ count: 4 }) }) }),
		select: () => ({
			get: async () => ({
				size: nodeAttachments.length,
				docs: nodeAttachments.map((attachments) => ({
					get: () => attachments,
				})),
			}),
		}),
	}),
};
function child(
	id: string,
	payload: string | number[] = "",
	collectionId = "nodes",
) {
	return {
		id,
		path: `homes/home-1/${collectionId}/${id}`,
		listCollections: async () => [],
		data: (): Record<string, string | number[]> =>
			Array.isArray(payload) ? { values: payload } : { payload },
	};
}
function deletionBytes(ref: ReturnType<typeof child>) {
	const stringBytes = (value: string) => Buffer.byteLength(value) + 1;
	const segments = ref.path.split("/");
	const nameBytes =
		16 + segments.reduce((sum, part) => sum + stringBytes(part), 0);
	const parentBytes =
		16 +
		segments.slice(0, -2).reduce((sum, part) => sum + stringBytes(part), 0);
	let bytes = nameBytes + 32;
	for (const [field, value] of Object.entries(ref.data())) {
		const fieldBytes = stringBytes(field);
		const values = Array.isArray(value) ? value : [value, value];
		bytes +=
			fieldBytes +
			(Array.isArray(value) ? value.length * 8 : stringBytes(value));
		for (const entry of values)
			bytes +=
				nameBytes +
				parentBytes +
				fieldBytes +
				(typeof entry === "number" ? 8 : Math.min(stringBytes(entry), 1500)) +
				32;
	}
	return bytes;
}

function indexedChildren(length = 30_000) {
	return Array.from({ length: 3 }, (_, i) =>
		child(
			String(i).padStart(20, "0"),
			Array.from({ length }, (_, value) => value),
			"recurring",
		),
	);
}
const childRef = child("child");
let children = [childRef];
let committed: unknown[][];
let attempted: unknown[][];
const readClaim = jest.fn(() => homeRef.get());
const childCollection = { id: "nodes", listDocuments: async () => children };
const doc = jest.fn(() => homeRef);
const collection = jest.fn(() => ({ doc }));

jest.unstable_mockModule("./firestore.js", () => ({
	db: {
		collection,
		getAll: async (...refs: typeof children) =>
			refs.map((ref) => ({ ref, data: ref.data })),
		runTransaction: async (run: (transaction: unknown) => unknown) => {
			const deleted: unknown[] = [];
			const result = await run({
				get: readClaim,
				update: (_ref: unknown, data: { deletionClaim?: unknown }) => {
					if (data.deletionClaim) claim = data.deletionClaim;
				},
				delete: (ref: unknown) => {
					remove(ref);
					deleted.push(ref);
				},
			});
			attempted.push(deleted);
			const bytes = children
				.filter((ref) => deleted.includes(ref))
				.reduce((total, ref) => total + deletionBytes(ref), 0);
			if (bytes > 10 * 1024 * 1024)
				throw Object.assign(
					new Error(
						"3 INVALID_ARGUMENT: Transaction too big. Decrease transaction size.",
					),
					{ code: 3 },
				);
			if (deleted.length > 500) throw new Error("transaction limit exceeded");
			committed.push(deleted);
			children = children.filter((ref) => !deleted.includes(ref));
			return result;
		},
	},
	homesCollection: "homes",
	nodesCollection: "nodes",
	locationsCollection: "locations",
	maxBatchWrites: 500,
}));

const { deleteHomeTree } = await import("./home-cascade.js");
const { deleteHome } = await import("./delete-home.js");

beforeEach(() => {
	members = { owner: "owner" };
	claim = {
		id: "claim",
		expiresAt: Timestamp.fromMillis(Date.now() + 600_000),
	};
	remove.mockReset();
	children = [childRef];
	committed = [];
	attempted = [];
});

describe("deleteHomeTree", () => {
	it("bisects indexed-array chunks exceeding the transaction size limit and checks each claim", async () => {
		const documents = indexedChildren();
		children = [...documents];
		expect(documents.map(deletionBytes)).toEqual([
			4_320_099, 4_320_099, 4_320_099,
		]);

		await deleteHomeTree("home-1", "claim");

		expect(attempted.map((chunk) => chunk.length)).toEqual([3, 1, 2, 1]);
		expect(committed).toEqual([[documents[0]], documents.slice(1), [homeRef]]);
		expect(readClaim).toHaveBeenCalledTimes(attempted.length);
	});

	it("bisects oversized indexed-array pairs down to single-document transactions", async () => {
		const documents = indexedChildren(39_000);
		children = [...documents];

		await deleteHomeTree("home-1", "claim");

		expect(attempted.map((chunk) => chunk.length)).toEqual([2, 1, 1, 1, 1]);
		expect(committed).toEqual([...documents.map((ref) => [ref]), [homeRef]]);
		expect(readClaim).toHaveBeenCalledTimes(attempted.length);
	});

	it("stops split retries after claim replacement and resumes without duplicate deletions", async () => {
		const documents = indexedChildren();
		children = [...documents];
		readClaim.mockImplementationOnce(() => homeRef.get());
		readClaim.mockImplementationOnce(async () => {
			const current = claim;
			claim = { id: "replacement", expiresAt: Timestamp.fromMillis(0) };
			return { data: () => ({ members: members ?? {} }), get: () => current };
		});

		await expect(deleteHomeTree("home-1", "claim")).rejects.toThrow("blocked");
		expect(committed).toEqual([[documents[0]]]);
		expect(readClaim).toHaveBeenCalledTimes(3);
		expect(remove).not.toHaveBeenCalledWith(homeRef);

		claim = {
			id: "retry",
			expiresAt: Timestamp.fromMillis(Date.now() + 600_000),
		};
		await deleteHomeTree("home-1", "retry");
		expect(committed.flat()).toEqual([...documents, homeRef]);
	});

	it("surfaces a transaction size error for a single document without retrying", async () => {
		const error = Object.assign(new Error("Transaction too big"), { code: 3 });
		remove.mockImplementationOnce(() => {
			throw error;
		});

		await expect(deleteHomeTree("home-1", "claim")).rejects.toBe(error);
		expect(readClaim).toHaveBeenCalledTimes(1);
		expect(committed).toEqual([]);
	});

	it("does not bisect unrelated INVALID_ARGUMENT failures", async () => {
		children = indexedChildren();
		const error = Object.assign(new Error("Invalid field path"), { code: 3 });
		remove.mockImplementationOnce(() => {
			throw error;
		});

		await expect(deleteHomeTree("home-1", "claim")).rejects.toBe(error);
		expect(readClaim).toHaveBeenCalledTimes(1);
		expect(committed).toEqual([]);
	});

	it("bounds small-document chunks by document count", async () => {
		children = Array.from({ length: 501 }, (_, i) => child(String(i)));
		await deleteHomeTree("home-1", "claim");

		expect(committed.map((chunk) => chunk.length)).toEqual([500, 1, 1]);
		expect(readClaim).toHaveBeenCalledTimes(3);
	});

	it("bounds deletion chunks by bytes as well as document count", async () => {
		const documents = Array.from({ length: 501 }, (_, i) =>
			child(String(i), "å".repeat(15_000)),
		);
		children = [...documents];
		await deleteHomeTree("home-1", "claim");

		expect(committed.length).toBeGreaterThan(3);
		expect(committed.flat()).toEqual([...documents, homeRef]);
		expect(readClaim).toHaveBeenCalledTimes(committed.length);
	});

	it("deletes a document above the estimated byte budget alone", async () => {
		const large = child("large", "x".repeat(600_000));
		children = [childRef, large, child("last")];
		await deleteHomeTree("home-1", "claim");

		expect(committed).toContainEqual([large]);
		expect(committed.flat()).toHaveLength(4);
	});

	it("revalidates the claim between byte-bounded chunks and retries remaining documents", async () => {
		const documents = Array.from({ length: 100 }, (_, i) =>
			child(String(i), "x".repeat(30_000)),
		);
		children = [...documents];
		readClaim.mockImplementationOnce(async () => {
			const current = claim;
			claim = { id: "replacement", expiresAt: Timestamp.fromMillis(0) };
			return { data: () => ({ members: members ?? {} }), get: () => current };
		});

		await expect(deleteHomeTree("home-1", "claim")).rejects.toThrow("blocked");
		expect(committed).toHaveLength(1);
		expect(committed[0].length).toBeLessThan(documents.length);
		expect(remove).not.toHaveBeenCalledWith(homeRef);
		claim = {
			id: "retry",
			expiresAt: Timestamp.fromMillis(Date.now() + 600_000),
		};
		await deleteHomeTree("home-1", "retry");
		expect(committed.flat()).toEqual([...documents, homeRef]);
	});

	it("awaits recursive deletion of the entire home document tree", async () => {
		await deleteHomeTree("home-1", "claim");

		expect(collection).toHaveBeenCalledWith("homes");
		expect(doc).toHaveBeenCalledWith("home-1");
		expect(remove).toHaveBeenNthCalledWith(1, childRef);
		expect(remove).toHaveBeenLastCalledWith(homeRef);
	});

	it("propagates deletion failures", async () => {
		remove.mockImplementationOnce(() => {
			throw new Error("deletion failed");
		});

		await expect(deleteHomeTree("home-1", "claim")).rejects.toThrow(
			"deletion failed",
		);
	});

	it("keeps the home until child deletion succeeds, so a failed callable can retry", async () => {
		claim = undefined;
		remove.mockImplementationOnce(() => {
			throw new Error("descendant failed");
		});
		await expect(
			deleteHome.run({
				data: {
					homeId: "home-1",
					dryRun: false,
					name: "Sjöstugan",
					expected: { cards: 7, places: 4, files: 3 },
				},
				auth: { uid: "owner", token: {} },
			} as Parameters<typeof deleteHome.run>[0]),
		).rejects.toThrow("descendant failed");
		expect(remove).not.toHaveBeenCalledWith(homeRef);
		await deleteHomeTree("home-1", (claim as { id: string }).id);
		expect(remove).toHaveBeenLastCalledWith(homeRef);
	});
});

describe("deleteHome callable", () => {
	beforeEach(() => {
		claim = undefined;
	});
	function call(data: unknown, uid: string | null = "owner") {
		return deleteHome.run({
			data,
			auth: uid ? { uid, token: {} } : undefined,
		} as Parameters<typeof deleteHome.run>[0]);
	}
	const contents = { cards: 7, places: 4, files: 3 };
	const real = (name = "Sjöstugan", expected: unknown = contents) => ({
		homeId: "home-1",
		dryRun: false,
		name,
		expected,
	});

	it("requires authentication before reading or deleting anything", async () => {
		await expect(call(real(), null)).rejects.toMatchObject({
			code: "unauthenticated",
		});
		expect(collection).not.toHaveBeenCalled();
		expect(remove).not.toHaveBeenCalled();
	});

	it.each([
		null,
		{},
		{ homeId: 1, dryRun: true },
		{ homeId: "", dryRun: true },
		{ homeId: "a/b/c", dryRun: true },
		{ homeId: "home-1" },
		{ homeId: "home-1", dryRun: "false", name: "Sjöstugan" },
		{ homeId: "home-1", dryRun: false },
		{ homeId: "home-1", dryRun: false, name: 1 },
		{ homeId: "home-1", dryRun: false, name: "Sjöstugan" },
		{ ...real(), expected: { cards: 7, places: 4 } },
		{ ...real(), expected: { cards: 7, places: -1, files: 3 } },
		{ ...real(), expected: { cards: "7", places: 4, files: 3 } },
	])("rejects invalid input %j without accessing Firestore", async (data) => {
		await expect(call(data)).rejects.toMatchObject({
			code: "invalid-argument",
		});
		expect(collection).not.toHaveBeenCalled();
		expect(remove).not.toHaveBeenCalled();
	});

	it("counts every card, place and listed file for an admin, skipping null and malformed entries", async () => {
		members = { owner: "owner", member: "member" };

		await expect(call({ homeId: "home-1", dryRun: true })).resolves.toEqual({
			cards: 7,
			places: 4,
			files: 3,
		});
		expect(claim).toBeUndefined();
		expect(remove).not.toHaveBeenCalled();
	});

	it.each([
		["member", true],
		["member", false],
		["outsider", true],
		["outsider", false],
	])("refuses %s with dryRun %s", async (uid, dryRun) => {
		members = { owner: "owner", member: "member" };

		await expect(call({ ...real(), dryRun }, uid)).rejects.toMatchObject({
			code: "permission-denied",
		});
		expect(claim).toBeUndefined();
		expect(remove).not.toHaveBeenCalled();
	});

	it("does not delete a missing home", async () => {
		members = undefined;

		await expect(call(real())).rejects.toMatchObject({
			code: "permission-denied",
		});
		expect(remove).not.toHaveBeenCalled();
	});

	it.each([
		{ owner: "owner" },
		{ owner: "owner", anna: "member", bo: "member" },
		{ owner: "owner", anna: "owner" },
	])("lets an admin delete the home tree with members %j", async (current) => {
		members = current;

		await call(real());

		expect(doc).toHaveBeenCalledWith("home-1");
		expect(remove).toHaveBeenCalledTimes(2);
		expect(remove).toHaveBeenCalledWith(homeRef);
	});

	it("matches the name ignoring capitals and outer spaces", async () => {
		await call(real("  sJÖSTUGAN \t"));

		expect(remove).toHaveBeenCalledWith(homeRef);
	});

	it("matches a name typed in another Unicode form", async () => {
		members = { owner: "owner" };
		await call(real("Sjöstugan".normalize("NFD")));

		expect(remove).toHaveBeenCalledWith(homeRef);
	});

	it.each(["Sjöstuga", "Sjö stugan", "Sjostugan", ""])(
		"refuses the mismatched name %j and keeps the home",
		async (name) => {
			await expect(call(real(name))).rejects.toMatchObject({
				code: "failed-precondition",
				message: "name-mismatch",
			});
			expect(claim).toBeUndefined();
			expect(remove).not.toHaveBeenCalled();
		},
	);

	it("refuses while another claim is active and leaves it in place", async () => {
		const active = {
			id: "other",
			expiresAt: Timestamp.fromMillis(Date.now() + 600_000),
		};
		claim = active;

		await expect(call(real())).rejects.toMatchObject({
			code: "failed-precondition",
			message: "blocked",
		});
		expect(claim).toBe(active);
		expect(remove).not.toHaveBeenCalled();
	});

	it.each([
		{ cards: 6, places: 4, files: 3 },
		{ cards: 7, places: 5, files: 3 },
		{ cards: 7, places: 4, files: 2 },
	])("deletes nothing when the counts moved since %j", async (expected) => {
		await expect(call(real("Sjöstugan", expected))).rejects.toMatchObject({
			code: "failed-precondition",
			message: "count-changed",
			details: contents,
		});
		expect(claim).toMatchObject({ id: expect.any(String) });
		expect(remove).not.toHaveBeenCalled();
	});
});
