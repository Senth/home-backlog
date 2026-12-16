import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { Provider } from "react-native-paper";
import Overview from "@/app/(app)/(tabs)/overview";
import { useDashboardCardsConfig } from "@/contexts/DashboardCardsContext";
import { useOverview } from "@/hooks/use-overview";
import { seedCards } from "@/models/overview-cards";
import { lightTheme } from "@/theme";
import { motion } from "@/theme/tokens";
import { markLaunch } from "@/utils/launch-timing";

let mockWidth = 390;
const mockHeight = 900;
let mockCard: string | undefined;
jest.mock("react-native/Libraries/Utilities/useWindowDimensions", () => ({
	__esModule: true,
	default: () => ({
		width: mockWidth,
		height: mockHeight,
		scale: 1,
		fontScale: 1,
	}),
}));
jest.mock("expo-router", () => ({
	useRouter: () => ({ push: jest.fn(), setParams: jest.fn() }),
	useLocalSearchParams: () => ({ card: mockCard }),
}));
jest.mock("react-i18next", () => ({
	useTranslation: () => ({ t: (key: string) => key }),
}));
jest.mock("@/contexts/AuthContext", () => ({
	useAuth: () => ({ user: { uid: "uid-me" } }),
}));
jest.mock("@/contexts/HomeContext", () => ({
	useHome: () => ({ activeHome: { id: "home-1", name: "Huset", labels: [] } }),
}));
jest.mock("@/contexts/OutboxContext", () => ({
	useOutbox: () => ({ intents: [] }),
}));
jest.mock("@/contexts/UploadQueueContext", () => ({
	useUploadQueue: () => ({
		waitingFor: () => [],
		failedFor: () => [],
		countForUser: () => 0,
	}),
}));
jest.mock("@/contexts/DashboardCardsContext", () => ({
	useDashboardCardsConfig: jest.fn(),
}));
jest.mock("@/hooks/use-overview", () => ({ useOverview: jest.fn() }));
jest.mock("@/hooks/use-locations", () => ({
	useLocations: () => ({ locations: [] }),
}));
jest.mock("@/hooks/use-label-ancestors", () => ({
	useLabelAncestors: () => new Map(),
}));
jest.mock("@/components/auth/AccountMenu", () => ({ AccountMenu: () => null }));
jest.mock("@/components/node/DetailsPane", () => ({ DetailsPane: () => null }));
jest.mock("@/components/overview/CardActionsMenu", () => ({
	CardActionsMenu: () => null,
}));
jest.mock("@/components/ui/InstallOffer", () => ({ InstallOffer: () => null }));
jest.mock("@/data/nodes", () => ({ createNode: jest.fn() }));
jest.mock("@/data/cards", () => ({}));
jest.mock("@/utils/launch-timing", () => ({ markLaunch: jest.fn() }));

const tree = () => (
	<Provider theme={lightTheme}>
		<Overview />
	</Provider>
);

describe("Overview arrival", () => {
	let overview: ReturnType<typeof useOverview>;
	let config: ReturnType<typeof useDashboardCardsConfig>;

	beforeEach(() => {
		jest.useFakeTimers();
		mockWidth = 390;
		mockCard = undefined;
		const pending = () => ({
			nodes: [],
			loading: true,
			failed: false,
			retry: jest.fn(),
		});
		overview = { roots: pending(), pool: pending(), done: pending() };
		config = {
			cards: [],
			editorCards: [],
			scopes: {},
			hiddenSharedIds: [],
			loading: true,
			failed: false,
			retry: jest.fn(),
		};
		jest.mocked(useOverview).mockImplementation(() => overview);
		jest.mocked(useDashboardCardsConfig).mockImplementation(() => config);
	});
	afterEach(() => jest.useRealTimers());

	it.each(
		[390, 720, 1024, 1280, 1440, 1760, 2560].flatMap((width) =>
			[undefined, "card-1"].map((card) => ({ width, card })),
		),
	)(
		"opens project creation from the FAB at $width pixels with card=$card",
		async ({ width, card }) => {
			mockWidth = width;
			mockCard = card;
			await render(tree());
			expect(screen.queryByTestId("new-project-dialog")).toBeNull();
			await fireEvent.press(
				screen.getByRole("button", { name: "overview.add" }),
			);
			expect(screen.getByTestId("new-project-dialog")).toBeOnTheScreen();
		},
	);

	it.each(["config", "roots", "pool", "done"] as const)(
		"keeps the delayed indicator when only %s answers without visible content",
		async (first) => {
			await render(tree());
			await act(() => jest.advanceTimersByTime(motion.loadingDelay));
			expect(screen.getByLabelText("common.loading")).toBeOnTheScreen();
			if (first === "config") {
				config.loading = false;
				config.cards = [seedCards().recentlyDone];
			} else overview[first].loading = false;
			await screen.rerender(tree());

			expect(screen.getByLabelText("common.loading")).toBeOnTheScreen();
			expect(markLaunch).not.toHaveBeenCalledWith("content");
		},
	);

	it("waits for a section's data, then shows its empty state without waiting for other sections", async () => {
		config.loading = false;
		config.cards = [seedCards().ongoing];
		await render(tree());
		await act(() => jest.advanceTimersByTime(motion.loadingDelay));
		expect(screen.getByLabelText("common.loading")).toBeOnTheScreen();
		expect(screen.queryByText("overview.ongoing.empty")).toBeNull();
		expect(markLaunch).not.toHaveBeenCalledWith("content");

		overview.pool.loading = false;
		await screen.rerender(tree());
		expect(screen.getByLabelText("common.loading")).toBeOnTheScreen();
		expect(markLaunch).not.toHaveBeenCalledWith("content");

		overview.roots.loading = false;
		await screen.rerender(tree());
		expect(screen.queryByLabelText("common.loading")).toBeNull();
		expect(screen.getByText("overview.ongoing.empty")).toBeOnTheScreen();
		expect(markLaunch).toHaveBeenCalledWith("content");
	});

	it.each(["error", "empty"])(
		"replaces the indicator with the %s state and marks content",
		async (answer) => {
			await render(tree());
			await act(() => jest.advanceTimersByTime(motion.loadingDelay));
			if (answer === "error") config.failed = true;
			else {
				config.loading = false;
				for (const pair of Object.values(overview)) pair.loading = false;
			}
			await screen.rerender(tree());
			expect(screen.queryByLabelText("common.loading")).toBeNull();
			expect(
				screen.getByText(
					answer === "error" ? "overview.loadFailed" : "overview.empty",
				),
			).toBeOnTheScreen();
			expect(markLaunch).toHaveBeenCalledWith("content");
		},
	);
});
