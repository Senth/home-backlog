import { fireEvent, render, screen } from "@testing-library/react-native";
import { Dimensions } from "react-native";
import { Provider } from "react-native-paper";
import NodeBoard from "@/app/(app)/(tabs)/projects/[nodeId]/index";
import { boardHref, detailsHref } from "@/components/board/board-href";
import { PaperIcon } from "@/components/ui/PaperIcon";
import { requestProjectFinish } from "@/hooks/use-finish-param";
import type { BoardReach } from "@/models/board-filter";
import type { Node, Status } from "@/models/node";
import { lightTheme } from "@/theme";

const mockDismissTo = jest.fn();
const mockPush = jest.fn();
const mockSetParams = jest.fn();
const mockSelection = {
	selecting: false,
	start: jest.fn(),
	clear: jest.fn(),
	state: { ids: [] },
	openMove: jest.fn(),
};
let mockNode: Node | null;
let mockNodes: Node[];
let mockLoading: boolean;
let mockFailed: boolean;
let mockReach: BoardReach;
let mockDirectNodes: Node[] | undefined;
const viewportHeight = 800;
const viewportScale = 1;
const viewportFontScale = 1;

jest.mock("expo-router", () => ({
	router: {
		get dismissTo() {
			return mockDismissTo;
		},
		get push() {
			return mockPush;
		},
		get setParams() {
			return mockSetParams;
		},
	},
	useLocalSearchParams: () => ({ nodeId: "project" }),
}));
jest.mock("expo-router/react-navigation", () => ({
	useIsFocused: () => true,
}));
jest.mock("react-i18next", () => ({
	useTranslation: () => ({
		t: (key: string, values?: { column?: string }) =>
			key === "detail.moveToColumn"
				? `Move to ${values?.column}`
				: key === "status.done"
					? "Done"
					: key,
	}),
}));
jest.mock("@/components/auth/AccountMenu", () => ({
	AccountMenu: () => null,
}));
jest.mock("@/components/board/Board", () => ({
	Board: () => null,
}));
jest.mock("@/components/board/BoardFilterSheet", () => ({
	BoardFilterSheet: () => null,
}));
jest.mock("@/components/board/Breadcrumbs", () => ({
	Breadcrumbs: () => null,
}));
jest.mock("@/components/board/SelectionBar", () => ({
	SelectionBar: () => null,
}));
jest.mock("@/components/ui/BackAction", () => ({
	BackAction: () => null,
}));
jest.mock("@/components/ui/LoadingIndicator", () => ({
	LoadingIndicator: () => null,
}));
jest.mock("@/contexts/HomeContext", () => ({
	useHome: () => ({
		activeHome: { id: "home", name: "Huset", labels: [], members: {} },
	}),
}));
jest.mock("@/hooks/use-ancestors", () => ({
	useAncestors: () => ({ crumbs: [] }),
}));
jest.mock("@/hooks/use-board-filter", () => ({
	useBoardFilter: () => ({
		filter: { reach: mockReach, conditions: [] },
		loading: false,
		setFilter: jest.fn(),
	}),
}));
jest.mock("@/hooks/use-board-nodes", () => ({
	useBoardNodes: () => ({
		nodes: mockNodes,
		pool: mockNodes,
		loading: mockLoading,
		failed: mockFailed,
		retry: jest.fn(),
		direct: {
			nodes: mockDirectNodes ?? mockNodes,
			loading: mockLoading,
			failed: mockFailed,
		},
	}),
}));
jest.mock("@/hooks/use-card-selection", () => ({
	useCardSelection: () => mockSelection,
}));
jest.mock("@/hooks/use-finish-param", () => ({
	requestProjectFinish: jest.fn(),
}));
jest.mock("@/hooks/use-gone-notice", () => ({
	useGoneNotice: () => ({ showing: false, dismiss: jest.fn() }),
}));
jest.mock("@/hooks/use-locations", () => ({
	useLocations: () => ({ locations: [] }),
}));
jest.mock("@/hooks/use-node", () => ({
	useNode: () => ({ node: mockNode, gone: false }),
}));
jest.mock("@/hooks/use-participant-filter", () => ({
	useParticipantFilter: (nodes: Node[]) => ({
		nodes,
		hidden: [],
		showEveryone: false,
		setShowEveryone: jest.fn(),
	}),
}));
jest.mock("@/models/board-filter", () => ({
	filterActionVisible: () => false,
}));
jest.mock("@/models/home", () => ({
	membersOf: () => [],
}));

function node(id: string, parentId: string | null, status: Status): Node {
	return {
		id,
		parentId,
		status,
		title: id === "project" ? "Renovera badrummet" : "Step",
		columns: [],
		ancestorIds: [],
		labelIds: [],
		visibility: "shared",
	} as unknown as Node;
}

async function renderBoard(width: number) {
	Dimensions.set({
		window: {
			width,
			height: viewportHeight,
			scale: viewportScale,
			fontScale: viewportFontScale,
		},
	});
	return render(<NodeBoard />, {
		wrapper: ({ children }) => (
			<Provider theme={lightTheme} settings={{ icon: PaperIcon }}>
				{children}
			</Provider>
		),
	});
}

async function measureDesktopHeader(includeMoveToDone = true) {
	for (const [part, width] of [
		["controls", 1192],
		["leading", 60],
		["children", 130],
		["trailing", 140],
	] as const) {
		if (part === "children" && !includeMoveToDone) continue;
		await fireEvent(
			screen.getByTestId(`app-header-${part}`, { includeHiddenElements: true }),
			"layout",
			{ nativeEvent: { layout: { width } } },
		);
	}
}

beforeEach(() => {
	jest.clearAllMocks();
	mockSelection.selecting = false;
	mockNode = node("project", "parent", "execution");
	mockNodes = [node("step", "project", "done")];
	mockLoading = false;
	mockFailed = false;
	mockReach = "board";
	mockDirectNodes = undefined;
});

it("shows desktop offer and returns to the parent board", async () => {
	await renderBoard(1280);
	await measureDesktopHeader();

	expect(screen.getByText("board.allStepsDone")).toBeOnTheScreen();
	expect(
		screen.getByRole("button", { name: "Move to Done" }),
	).toBeOnTheScreen();
	await fireEvent.press(screen.getByRole("button", { name: "Move to Done" }));
	expect(requestProjectFinish).toHaveBeenCalledWith(
		"home",
		"parent",
		"project",
	);
	expect(mockDismissTo).toHaveBeenCalledWith(boardHref("parent"));
});

it("shows phone offer below the home subtitle", async () => {
	await renderBoard(390);

	expect(screen.getByText("Huset")).toBeOnTheScreen();
	expect(screen.getByText("board.allStepsDone")).toBeOnTheScreen();
	expect(
		screen.getByRole("button", { name: "Move to Done" }),
	).toBeOnTheScreen();
});

it("opens the details screen from Edit on phone while steps are loading", async () => {
	mockLoading = true;
	await renderBoard(480);

	await fireEvent.press(screen.getByRole("button", { name: "board.edit" }));
	expect(mockPush).toHaveBeenCalledWith(detailsHref("project"));
});

it.each([true, false])(
	"waits for the desktop finish offer decision before showing Edit (all steps done: %s)",
	async (allDone) => {
		mockLoading = true;
		const { rerender } = await renderBoard(1280);
		await measureDesktopHeader(false);
		const edit = () => screen.queryByRole("button", { name: "board.edit" });
		expect(edit()).toBeNull();

		mockLoading = false;
		if (!allDone) mockNodes = [node("step", "project", "next_up")];
		await rerender(<NodeBoard />);
		if (allDone) {
			expect(edit()).toBeNull();
			await measureDesktopHeader();
		}

		await fireEvent.press(screen.getByRole("button", { name: "board.edit" }));
		expect(mockSetParams).toHaveBeenCalledWith({ card: "project" });
	},
);

it("offers to finish when subtree reach hides the only completed step", async () => {
	mockReach = "subtree";
	mockDirectNodes = mockNodes;
	mockNodes = [];
	await renderBoard(1280);
	await measureDesktopHeader();

	expect(
		screen.getByRole("button", { name: "Move to Done" }),
	).toBeOnTheScreen();
	expect(
		screen.queryByRole("button", { name: "board.selectCards" }),
	).toBeNull();
});

it.each([
	["zero steps", [], "execution"],
	["unfinished step", [node("step", "project", "next_up")], "execution"],
	["project in Done", [node("step", "project", "done")], "done"],
])("hides offer with %s", async (_name, steps, status) => {
	mockNode = node("project", "parent", status as Status);
	mockNodes = steps;
	await renderBoard(1280);

	expect(screen.queryByText("board.allStepsDone")).toBeNull();
	expect(screen.queryByRole("button", { name: "Move to Done" })).toBeNull();
});

it("hides offer during selection", async () => {
	mockSelection.selecting = true;
	await renderBoard(1280);

	expect(screen.queryByText("board.allStepsDone")).toBeNull();
	expect(screen.queryByRole("button", { name: "Move to Done" })).toBeNull();
});
