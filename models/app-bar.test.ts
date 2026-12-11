import { visibleAppBarActions } from "@/models/app-bar";

describe("visibleAppBarActions", () => {
	it.each([
		{ room: 110, count: 3, visible: 0 },
		{ room: 132, count: 3, visible: 1 },
		{ room: 180, count: 3, visible: 3 },
		{ room: 110, count: 2, visible: 0 },
		{ room: 120, count: 2, visible: 2 },
		{ room: 60, count: 1, visible: 1 },
	])("shows $visible of $count actions with $room pixels", (test) => {
		expect(visibleAppBarActions(test.room, test.count)).toBe(test.visible);
	});
});
