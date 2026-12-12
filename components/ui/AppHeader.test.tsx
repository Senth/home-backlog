import { fireEvent, render, screen } from "@testing-library/react-native";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { Dimensions } from "react-native";
import { Appbar, Button, Provider } from "react-native-paper";
import { AppHeader } from "@/components/ui/AppHeader";
import { BackAction } from "@/components/ui/BackAction";
import enUS from "@/i18n/locales/en-US.json";
import { lightTheme } from "@/theme";

const viewportHeight = 844;
const moreActions = enUS.common.moreActions;

async function renderActions(
	width: number,
	withMoveToDone = false,
	showActions = true,
) {
	Dimensions.set({
		window: { width, height: viewportHeight, scale: 1, fontScale: 1 },
	});
	const filter = jest.fn();
	const edit = jest.fn();
	const selectCards = jest.fn();
	const i18n = createInstance();
	await i18n.init({
		lng: "en-US",
		resources: { "en-US": { translation: enUS } },
	});
	const actions = [
		{ key: "filter", icon: "filter-variant", label: "Filter", onPress: filter },
		{ key: "edit", icon: "pencil-outline", label: "Edit", onPress: edit },
		{
			key: "selectCards",
			icon: "checkbox-multiple-marked-outline",
			label: "Select cards",
			onPress: selectCards,
		},
	];
	const header = (withMoveToDone: boolean, showActions: boolean) => (
		<I18nextProvider i18n={i18n}>
			<Provider theme={lightTheme}>
				<AppHeader
					title="Sommarstugan vid Vättern"
					leading={
						<BackAction accessibilityLabel="Homes" onPress={jest.fn()} />
					}
					actions={showActions ? actions : []}
					trailing={<Button onPress={jest.fn()}>Account</Button>}
				>
					{withMoveToDone && <Button onPress={jest.fn()}>Move to Done</Button>}
				</AppHeader>
			</Provider>
		</I18nextProvider>
	);
	const rendered = await render(header(withMoveToDone, showActions));
	return {
		filter,
		edit,
		selectCards,
		setMoveToDone: (show: boolean) => rendered.rerender(header(show, true)),
	};
}

async function measure(
	element: ReturnType<typeof screen.getByTestId>,
	width: number,
) {
	await fireEvent(element, "layout", { nativeEvent: { layout: { width } } });
}

function availableActions() {
	return ["Filter", "Edit", "Select cards", moreActions].filter((name) =>
		screen.queryByRole("button", { name }),
	);
}

describe("AppHeader", () => {
	it.each([195, 360, 390, 1280])(
		"names the home and keeps navigation and actions usable at %ipx",
		async (width) => {
			Dimensions.set({
				window: { width, height: viewportHeight, scale: 1, fontScale: 1 },
			});
			const onBack = jest.fn();
			const onAction = jest.fn();
			await render(
				<Provider theme={lightTheme}>
					<AppHeader
						title="Sommarstugan vid Vättern"
						leading={<BackAction accessibilityLabel="Homes" onPress={onBack} />}
					>
						<Appbar.Action
							icon="tune"
							accessibilityLabel="Settings"
							onPress={onAction}
						/>
					</AppHeader>
				</Provider>,
			);

			const title = screen.getByRole("header", {
				name: "Sommarstugan vid Vättern",
			});
			expect(title).toBeOnTheScreen();
			expect(title.props.numberOfLines).toBeUndefined();
			await fireEvent.press(screen.getByRole("button", { name: "Homes" }));
			await fireEvent.press(screen.getByRole("button", { name: "Settings" }));
			expect(onBack).toHaveBeenCalledTimes(1);
			expect(onAction).toHaveBeenCalledTimes(1);
		},
	);

	it("runs Filter from More actions at 390px", async () => {
		const { filter } = await renderActions(390);

		expect(screen.queryByRole("button", { name: "Filter" })).toBeNull();
		await fireEvent.press(screen.getByRole("button", { name: moreActions }));
		await fireEvent.press(screen.getByRole("menuitem", { name: "Filter" }));
		expect(filter).toHaveBeenCalledTimes(1);
	});

	it("runs Filter directly and Select cards from More actions at 412px", async () => {
		const { filter, selectCards } = await renderActions(412);

		await fireEvent.press(screen.getByRole("button", { name: "Filter" }));
		expect(filter).toHaveBeenCalledTimes(1);
		expect(screen.queryByRole("button", { name: "Select cards" })).toBeNull();
		await fireEvent.press(screen.getByRole("button", { name: moreActions }));
		await fireEvent.press(
			screen.getByRole("menuitem", { name: "Select cards" }),
		);
		expect(selectCards).toHaveBeenCalledTimes(1);
	});

	it.each([320, 480])(
		"runs all three actions directly at %ipx",
		async (width) => {
			const { filter, edit, selectCards } = await renderActions(width);

			expect(screen.queryByRole("button", { name: moreActions })).toBeNull();
			await fireEvent.press(screen.getByRole("button", { name: "Filter" }));
			await fireEvent.press(screen.getByRole("button", { name: "Edit" }));
			await fireEvent.press(
				screen.getByRole("button", { name: "Select cards" }),
			);
			expect(filter).toHaveBeenCalledTimes(1);
			expect(edit).toHaveBeenCalledTimes(1);
			expect(selectCards).toHaveBeenCalledTimes(1);
		},
	);

	it.each([
		{ windowWidth: 720, row: 632, expected: ["Filter", moreActions] },
		{
			windowWidth: 800,
			row: 712,
			expected: ["Filter", "Edit", "Select cards"],
		},
	])(
		"waits for fixed controls at $windowWidth px",
		async ({ windowWidth, row, expected }) => {
			await renderActions(windowWidth, true);
			expect(availableActions()).toEqual([]);

			await measure(screen.getByTestId("app-header-controls"), row);
			await measure(screen.getByTestId("app-header-trailing"), 140);
			await measure(screen.getByTestId("app-header-leading"), 60);
			expect(availableActions()).toEqual([]);

			await measure(screen.getByTestId("app-header-children"), 130);
			expect(availableActions()).toEqual(expected);
		},
	);

	it("keeps actions reachable beside a long account name and Move to Done", async () => {
		const { filter } = await renderActions(720, true);
		await measure(screen.getByTestId("app-header-controls"), 632);
		await measure(screen.getByTestId("app-header-trailing"), 260);
		await measure(screen.getByTestId("app-header-leading"), 60);
		await measure(screen.getByTestId("app-header-children"), 130);
		expect(availableActions()).toEqual([moreActions]);

		await measure(screen.getByTestId("app-header-trailing"), 222);
		expect(availableActions()).toEqual([moreActions]);
		await fireEvent.press(screen.getByRole("button", { name: moreActions }));
		await fireEvent.press(screen.getByRole("menuitem", { name: "Filter" }));
		expect(filter).toHaveBeenCalledTimes(1);
	});

	it("measures Move to Done before revealing the first actions", async () => {
		const { setMoveToDone } = await renderActions(720, false, false);
		await measure(screen.getByTestId("app-header-controls"), 632);
		await measure(screen.getByTestId("app-header-trailing"), 140);
		await measure(screen.getByTestId("app-header-leading"), 60);

		await setMoveToDone(true);
		expect(availableActions()).toEqual([]);
		await measure(screen.getByTestId("app-header-children"), 130);
		expect(availableActions()).toEqual(["Filter", moreActions]);
	});

	it("waits for Move to Done each time it mounts after the actions", async () => {
		const { selectCards, setMoveToDone } = await renderActions(720);
		await measure(screen.getByTestId("app-header-controls"), 632);
		await measure(screen.getByTestId("app-header-trailing"), 140);
		await measure(screen.getByTestId("app-header-leading"), 60);
		await fireEvent.press(screen.getByRole("button", { name: "Select cards" }));

		for (const width of [130, 170]) {
			await setMoveToDone(true);
			expect(availableActions()).toEqual(["Filter", "Edit", "Select cards"]);
			expect(screen.queryByRole("button", { name: "Move to Done" })).toBeNull();
			await measure(
				screen.getByTestId("app-header-children", {
					includeHiddenElements: true,
				}),
				width,
			);
			await fireEvent.press(screen.getByRole("button", { name: moreActions }));
			await fireEvent.press(
				screen.getByRole("menuitem", { name: "Select cards" }),
			);
			await setMoveToDone(false);
		}
		expect(selectCards).toHaveBeenCalledTimes(3);
	});

	it("keeps the same Edit button through a late Move to Done measurement", async () => {
		const { edit, setMoveToDone } = await renderActions(800);
		await measure(screen.getByTestId("app-header-controls"), 712);
		await measure(screen.getByTestId("app-header-trailing"), 140);
		await measure(screen.getByTestId("app-header-leading"), 60);
		const editButton = screen.getByRole("button", { name: "Edit" });

		await setMoveToDone(true);
		expect(screen.getByRole("button", { name: "Edit" })).toBe(editButton);
		await measure(
			screen.getByTestId("app-header-children", {
				includeHiddenElements: true,
			}),
			130,
		);
		expect(screen.getByRole("button", { name: "Edit" })).toBe(editButton);
		await fireEvent.press(editButton);
		expect(edit).toHaveBeenCalledTimes(1);
	});
});
