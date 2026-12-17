import { jest } from "@jest/globals";
import { Timestamp } from "firebase-admin/firestore";

const claim = {
	id: "claim",
	expiresAt: Timestamp.fromMillis(Date.now() + 600_000),
};
let transactions: string[][];
let storedNodes: Record<string, Record<string, unknown>>;
let clients: string[];
let files: { name: string; uploadedBy: string }[];
let removedFiles: string[];

function snapshot(path: string, data: Record<string, unknown> | undefined) {
	return {
		id: path.split("/").at(-1),
		ref: { path, id: path.split("/").at(-1) },
		data: () => data,
		get: (field: string) => data?.[field],
	};
}
const home = {
	path: "homes/home-1",
	collection: (name: string) => ({
		doc: (id: string) => ({
			path: `homes/home-1/${name}/${id}`,
			id,
			get: async () => snapshot(`homes/home-1/${name}/${id}`, undefined),
		}),
		get: async () => ({
			docs: Object.entries(storedNodes).map(([id, data]) =>
				snapshot(`homes/home-1/nodes/${id}`, data),
			),
		}),
		where: () => ({
			get: async () => ({
				docs: clients.map((id) =>
					snapshot(`homes/home-1/apiClients/${id}`, { ownerUid: "leaving" }),
				),
			}),
		}),
	}),
};

jest.unstable_mockModule("./firestore.js", () => ({
	db: {
		runTransaction: async (run: (transaction: unknown) => Promise<unknown>) => {
			const writes: string[] = [];
			await run({
				get: async () => ({ get: () => claim }),
				update: (ref: { path: string }) => writes.push(`update ${ref.path}`),
				delete: (ref: { path: string }) => writes.push(`delete ${ref.path}`),
			});
			transactions.push(writes);
		},
	},
	homesCollection: "homes",
	nodesCollection: "nodes",
	apiClientsCollection: "apiClients",
	dashboardsCollection: "dashboards",
	maxBatchWrites: 500,
}));
jest.unstable_mockModule("firebase-admin/storage", () => ({
	getStorage: () => ({
		bucket: () => ({
			getFiles: async ({ prefix }: { prefix: string }) => [
				files
					.filter(({ name }) => name.startsWith(prefix))
					.map(({ name, uploadedBy }) => ({
						name,
						metadata: { metadata: { uploadedBy } },
						delete: async () => {
							removedFiles.push(name);
						},
					})),
			],
		}),
	}),
}));

const { leaveHome, planLeaveHome, readLeavePlan } = await import(
	"./leave-home.js"
);

const uid = "leaving";
const departing = new Set([uid]);
const members = { [uid]: "member", other: "owner" };

function node(id: string, overrides = {}) {
	return {
		id,
		visibility: "shared",
		status: "backlog",
		parentId: null,
		ancestorIds: [],
		participantIds: ["other"],
		assigneeIds: [],
		childCount: 0,
		doneCount: 0,
		...overrides,
	};
}

describe("planLeaveHome", () => {
	it("deletes the departing member's own private card", () => {
		expect(
			planLeaveHome(departing, members, [
				node("own", { visibility: "private", participantIds: [uid] }),
			]),
		).toEqual({ deleted: ["own"], updates: [] });
	});

	it("keeps a private card shared with a remaining member and drops the uid", () => {
		expect(
			planLeaveHome(departing, members, [
				node("pair", {
					visibility: "private",
					participantIds: [uid, "other"],
					assigneeIds: [uid, "other"],
				}),
			]),
		).toEqual({
			deleted: [],
			updates: [
				{
					id: "pair",
					fields: {
						parentId: null,
						ancestorIds: [],
						childCount: 0,
						doneCount: 0,
						participantIds: ["other"],
						assigneeIds: ["other"],
					},
				},
			],
		});
	});

	it("deletes a private card shared only with an ex-member", () => {
		expect(
			planLeaveHome(departing, members, [
				node("stale", {
					visibility: "private",
					participantIds: [uid, "ex-member"],
				}),
			]).deleted,
		).toEqual(["stale"]);
	});

	it("promotes a surviving child of a deleted parent and recounts", () => {
		const plan = planLeaveHome(departing, members, [
			node("parent", {
				visibility: "private",
				participantIds: [uid],
				childCount: 2,
				doneCount: 1,
			}),
			node("child", {
				visibility: "private",
				parentId: "parent",
				ancestorIds: ["parent"],
				participantIds: [uid, "other"],
				status: "done",
				childCount: 1,
			}),
			node("grandchild", {
				visibility: "private",
				parentId: "child",
				ancestorIds: ["parent", "child"],
				participantIds: ["other"],
			}),
		]);
		expect(plan.deleted).toEqual(["parent"]);
		expect(plan.updates).toEqual([
			{
				id: "child",
				fields: {
					parentId: null,
					ancestorIds: [],
					childCount: 1,
					doneCount: 0,
					participantIds: ["other"],
					assigneeIds: [],
				},
			},
			{
				id: "grandchild",
				fields: {
					parentId: "child",
					ancestorIds: ["child"],
					childCount: 0,
					doneCount: 0,
					participantIds: ["other"],
					assigneeIds: [],
				},
			},
		]);
	});

	it("hands an emptied shared root to the remaining members", () => {
		const plan = planLeaveHome(departing, { ...members, third: "member" }, [
			node("root", { participantIds: [uid] }),
		]);
		expect(plan.updates[0].fields.participantIds).toEqual(["other", "third"]);
	});

	it("writes nothing for a node the departure does not touch", () => {
		expect(
			planLeaveHome(departing, members, [
				node("root", { childCount: 1, doneCount: 1 }),
				node("child", {
					parentId: "root",
					ancestorIds: ["root"],
					status: "done",
				}),
			]),
		).toEqual({ deleted: [], updates: [] });
	});
});

describe("leaveHome", () => {
	beforeEach(() => {
		transactions = [];
		storedNodes = {};
		clients = [];
		files = [];
		removedFiles = [];
	});

	async function leave() {
		await leaveHome(
			home as never,
			"claim",
			await readLeavePlan(home as never, uid, members),
		);
	}

	it("splits automation deletions by maxBatchWrites and removes the member last", async () => {
		clients = Array.from({ length: 600 }, (_, i) => `client-${i}`);

		await leave();

		expect(transactions.map((writes) => writes.length)).toEqual([500, 101, 1]);
		expect(transactions.at(-1)).toEqual(["update homes/home-1"]);
	});

	it("splits node writes by size, not only by count", async () => {
		for (const id of ["a", "b", "c"])
			storedNodes[id] = {
				...node(id, { visibility: "private", participantIds: [uid] }),
				notes: "x".repeat(300_000),
			};

		await leave();

		expect(transactions.slice(0, 3)).toEqual([
			["delete homes/home-1/nodes/a"],
			["delete homes/home-1/nodes/b"],
			["delete homes/home-1/nodes/c", "delete homes/home-1/dashboards/leaving"],
		]);
	});

	it("deletes the leaving member's uploads that no surviving card lists", async () => {
		storedNodes.shared = node("shared", {
			participantIds: [uid, "other"],
			attachments: [{ id: "kept" }],
		});
		const under = (name: string) => `homes/home-1/nodes/shared/${name}`;
		files = [
			{ name: under("kept"), uploadedBy: uid },
			{ name: under("kept_thumb.jpg"), uploadedBy: uid },
			{ name: under("stray"), uploadedBy: uid },
			{ name: under("stray_thumb.jpg"), uploadedBy: uid },
			{ name: under("pending"), uploadedBy: "other" },
		];

		await leave();

		expect(removedFiles).toEqual([under("stray"), under("stray_thumb.jpg")]);
		expect(transactions.at(-1)).toEqual(["update homes/home-1"]);
	});

	it("reads past null and malformed attachment entries", async () => {
		storedNodes.shared = node("shared", {
			participantIds: [uid, "other"],
			attachments: [null, { id: "kept" }, { name: "no id" }],
		});
		storedNodes.loose = node("loose", {
			participantIds: [uid, "other"],
			attachments: "junk",
		});
		const under = (name: string) => `homes/home-1/nodes/shared/${name}`;
		files = [
			{ name: under("kept"), uploadedBy: uid },
			{ name: under("stray"), uploadedBy: uid },
		];

		await leave();

		expect(removedFiles).toEqual([under("stray")]);
		expect(transactions.at(-1)).toEqual(["update homes/home-1"]);
	});
});
