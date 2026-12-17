import { jest } from "@jest/globals";
import { Timestamp } from "firebase-admin/firestore";

let members: Record<string, string> | undefined;
let claim: { id: string; expiresAt: Timestamp } | undefined;
let nodes: { visibility: string; participantIds: string[] }[];
const update = jest.fn(
	(
		_ref: unknown,
		data: {
			deletionClaim?: typeof claim;
			"deletionClaim.expiresAt"?: Timestamp;
		},
	) => {
		if (data.deletionClaim) claim = data.deletionClaim;
		const expiresAt = data["deletionClaim.expiresAt"];
		if (claim && expiresAt) claim = { ...claim, expiresAt };
	},
);
const leaveHome = jest.fn<() => Promise<void>>();
const { deletedOnLeave } = await import("./account-plan.js");
const readLeavePlan = jest.fn(
	async (_home: unknown, uid: string, current: Record<string, string>) => ({
		uid,
		snapshots: [],
		deleted: nodes
			.filter((node) => deletedOnLeave(node, new Set([uid]), current))
			.map((_node, index) => String(index)),
		updates: [],
	}),
);
const snapshot = () => ({
	get: (field: string) =>
		field === "members"
			? members
			: field === "deletionClaim"
				? claim
				: undefined,
});
const homeRef = {
	get: async () => snapshot(),
	collection: () => ({
		where: (_field: string, _op: string, uid: string) => ({
			get: async () => ({
				docs: nodes
					.filter((node) => node.participantIds.includes(uid))
					.map((node) => ({
						get: (field: keyof typeof node) => node[field],
					})),
			}),
		}),
	}),
};

jest.unstable_mockModule("./firestore.js", () => ({
	db: {
		collection: () => ({ doc: () => homeRef }),
		runTransaction: async (run: (transaction: unknown) => unknown) =>
			run({ get: async () => snapshot(), update }),
	},
	homesCollection: "homes",
	nodesCollection: "nodes",
	maxBatchWrites: 500,
}));
jest.unstable_mockModule("./leave-home.js", () => ({
	leaveHome,
	readLeavePlan,
}));

const { removeMember } = await import("./remove-member.js");

function call(data: unknown, caller: string | null = "admin") {
	return removeMember.run({
		data,
		auth: caller ? { uid: caller, token: {} } : undefined,
	} as Parameters<typeof removeMember.run>[0]);
}
const real = (uid: string, expectedPrivateCards = 1) => ({
	homeId: "home-1",
	uid,
	dryRun: false,
	expectedPrivateCards,
});

beforeEach(() => {
	members = { admin: "owner", anna: "member", bo: "member" };
	claim = undefined;
	nodes = [
		{ visibility: "private", participantIds: ["anna"] },
		{ visibility: "private", participantIds: ["anna", "bo"] },
		{ visibility: "private", participantIds: ["anna", "gone"] },
		{ visibility: "shared", participantIds: ["anna"] },
	];
	leaveHome.mockResolvedValue(undefined);
});

it("requires a signed-in caller", async () => {
	await expect(
		call({ homeId: "home-1", uid: "anna", dryRun: true }, null),
	).rejects.toMatchObject({ code: "unauthenticated" });
});

it.each([
	null,
	{ uid: "anna", dryRun: true },
	{ homeId: "a/b", uid: "anna", dryRun: true },
	{ homeId: "home-1", uid: "", dryRun: true },
	{ homeId: "home-1", uid: "a/b", dryRun: true },
	{ homeId: "home-1", uid: "anna" },
	{ homeId: "home-1", uid: "anna", dryRun: false },
	{ homeId: "home-1", uid: "anna", dryRun: false, expectedPrivateCards: -1 },
	{ homeId: "home-1", uid: "anna", dryRun: false, expectedPrivateCards: 1.5 },
])("rejects malformed input %j", async (data) => {
	await expect(call(data)).rejects.toMatchObject({ code: "invalid-argument" });
	expect(update).not.toHaveBeenCalled();
});

it("counts the private cards nobody else still in the home can see", async () => {
	await expect(
		call({ homeId: "home-1", uid: "anna", dryRun: true }),
	).resolves.toEqual({ privateCards: 2 });
	expect(update).not.toHaveBeenCalled();
	expect(leaveHome).not.toHaveBeenCalled();
});

it.each([
	["a non-member caller", "stranger", "anna"],
	["a member removing another", "bo", "anna"],
	["an admin naming a non-member", "admin", "gone"],
])("refuses %s", async (_case, caller, uid) => {
	await expect(
		call({ homeId: "home-1", uid, dryRun: true }, caller),
	).rejects.toMatchObject({ code: "permission-denied" });
	await expect(call(real(uid), caller)).rejects.toMatchObject({
		code: "permission-denied",
	});
	expect(update).not.toHaveBeenCalled();
	expect(leaveHome).not.toHaveBeenCalled();
});

it("lets an admin remove a member, then releases the claim", async () => {
	await expect(call(real("anna", 2))).resolves.toEqual({ privateCards: 2 });
	expect(readLeavePlan).toHaveBeenCalledWith(homeRef, "anna", members);
	expect(leaveHome).toHaveBeenCalledWith(
		homeRef,
		expect.any(String),
		await readLeavePlan.mock.results[0].value,
	);
	expect(claim?.expiresAt.toMillis()).toBe(0);
});

it("lets an admin remove another admin", async () => {
	members = { admin: "owner", other: "owner" };
	nodes = [];
	await expect(call(real("other", 0))).resolves.toEqual({ privateCards: 0 });
	expect(leaveHome).toHaveBeenCalledTimes(1);
});

it("lets a member leave on their own", async () => {
	await expect(call(real("bo", 0), "bo")).resolves.toEqual({
		privateCards: 0,
	});
	expect(leaveHome).toHaveBeenCalledWith(
		homeRef,
		expect.any(String),
		expect.objectContaining({ uid: "bo", deleted: [] }),
	);
});

it.each([{ admin: "owner", anna: "member" }, { admin: "owner" }])(
	"refuses the last admin leaving %j, dry run too",
	async (membership) => {
		members = membership;
		for (const data of [
			{ homeId: "home-1", uid: "admin", dryRun: true },
			real("admin", 0),
		])
			await expect(call(data)).rejects.toMatchObject({
				code: "failed-precondition",
				message: "last-admin",
			});
		expect(update).not.toHaveBeenCalled();
	},
);

it("writes nothing and releases the claim when the count changed", async () => {
	await expect(call(real("anna", 1))).rejects.toMatchObject({
		code: "failed-precondition",
		message: "count-changed",
		details: { privateCards: 2 },
	});
	expect(leaveHome).not.toHaveBeenCalled();
	expect(claim?.expiresAt.toMillis()).toBe(0);
});

it("refuses while another claim is active and leaves it in place", async () => {
	const active = {
		id: "other",
		expiresAt: Timestamp.fromMillis(Date.now() + 600_000),
	};
	claim = active;
	await expect(call(real("anna", 2))).rejects.toMatchObject({
		code: "failed-precondition",
		message: "blocked",
	});
	expect(leaveHome).not.toHaveBeenCalled();
	expect(claim).toBe(active);
});
