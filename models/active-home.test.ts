import { resolveActiveHomeId } from "@/models/active-home";

const none = new Set<string>();

describe("resolveActiveHomeId", () => {
	it("keeps the home you were last in", () => {
		expect(resolveActiveHomeId(["a", "b"], "b", none)).toBe("b");
	});

	it("opens the only home you have, whatever was persisted", () => {
		expect(resolveActiveHomeId(["a"], null, none)).toBe("a");
		expect(resolveActiveHomeId(["a"], "gone", none)).toBe("a");
	});

	it("asks when there are several and nothing valid persisted", () => {
		// Picking the first one is how somebody records cabin work on the house
		// board. One level up, both homes are named and the choice is theirs.
		expect(resolveActiveHomeId(["a", "b"], null, none)).toBeNull();
	});

	it("asks again once you are removed from the home you were in", () => {
		expect(resolveActiveHomeId(["a", "b"], "c", none)).toBeNull();
	});

	it("has nothing to open when you are in no home at all", () => {
		expect(resolveActiveHomeId([], "a", none)).toBeNull();
		expect(resolveActiveHomeId([], null, none)).toBeNull();
	});

	it("asks once the home you had open is gone, even with one left", () => {
		expect(resolveActiveHomeId(["b"], "a", new Set(["a", "b"]))).toBeNull();
		expect(resolveActiveHomeId(["b"], "a", new Set(["b"]))).toBe("b");
	});
});
