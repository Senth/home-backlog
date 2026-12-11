import {
	fireEvent,
	render,
	screen,
	within,
} from "@testing-library/react-native";
import type { ComponentProps } from "react";
import { Provider } from "react-native-paper";
import { BoardMenu } from "@/components/board/BoardMenu";
import { type Node, newNodeData } from "@/models/node";
import { lightTheme } from "@/theme";

jest.mock("expo-router", () => ({
	useRouter: () => ({ push: jest.fn() }),
}));

jest.mock("react-i18next", () => ({
	useTranslation: () => ({ t: (key: string) => key }),
}));

jest.mock("@/data/nodes", () => ({ updateNode: jest.fn() }));

const node: Node = {
	...newNodeData({ title: "Project", rank: "a0" }),
	id: "project",
	completedAt: null,
	createdAt: null,
	createdBy: "member",
	updatedAt: null,
};

async function renderMenu(
	props: Partial<ComponentProps<typeof BoardMenu>> = {},
) {
	return await render(
		<Provider theme={lightTheme}>
			<BoardMenu homeId="home" node={node} {...props} />
		</Provider>,
	);
}

describe("BoardMenu", () => {
	it("offers Filter first and opens the sheet when pressed", async () => {
		const onFilter = jest.fn();
		await renderMenu({ onFilter });
		await fireEvent.press(screen.getByLabelText("board.boardActions"));
		const menu = screen.getByTestId("board-menu-project");
		expect(within(menu).getAllByRole("menuitem")[0]).toHaveTextContent(
			"board.filter.title",
		);
		await fireEvent.press(screen.getByText("board.filter.title"));
		expect(onFilter).toHaveBeenCalledTimes(1);
	});

	it("has no Filter item when no route is provided", async () => {
		await renderMenu();
		await fireEvent.press(screen.getByLabelText("board.boardActions"));
		expect(screen.queryByText("board.filter.title")).toBeNull();
		expect(screen.getByText("detail.title")).toBeOnTheScreen();
	});
});
