import { jest } from "@jest/globals";

jest.unstable_mockModule("./firestore.js", () => ({
	db: {},
	homesCollection: "homes",
	nodesCollection: "nodes",
	apiClientsCollection: "apiClients",
	dashboardsCollection: "dashboards",
	maxBatchWrites: 500,
}));

const { planLeaveHome } = await import("./leave-home.js");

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
