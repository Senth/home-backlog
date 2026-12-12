import { act } from "@testing-library/react-native";
import { createInstance } from "i18next";
import type { ReactNode } from "react";
import { I18nextProvider } from "react-i18next";
import { Button, Provider } from "react-native-paper";
import { AppHeader } from "@/components/ui/AppHeader";
import enUS from "@/i18n/locales/en-US.json";
import { lightTheme } from "@/theme";

const { createRoot } = jest.requireActual<{
	createRoot: (container: HTMLElement) => {
		render: (element: ReactNode) => void;
		unmount: () => void;
	};
}>("react-dom/client");

type NotifyLayout = (entries: { target: HTMLElement }[]) => void;
const layoutObservers = new WeakMap<HTMLElement, NotifyLayout>();
beforeAll(() => {
	Object.defineProperty(window, "ResizeObserver", {
		configurable: true,
		value: jest.fn((callback: NotifyLayout) => ({
			observe: (target: HTMLElement) => layoutObservers.set(target, callback),
			unobserve: (target: HTMLElement) => layoutObservers.delete(target),
			disconnect: jest.fn(),
		})),
	});
});

it.each([
	{ accountWidth: 140, finalFocus: "Edit" },
	{ accountWidth: 260, finalFocus: enUS.common.moreActions },
])(
	"keeps keyboard focus on $finalFocus after late measurement at 800px with a $accountWidth px account control",
	async ({ accountWidth, finalFocus }) => {
		const viewportWidth = jest
			.spyOn(document.documentElement, "clientWidth", "get")
			.mockReturnValue(800);
		window.dispatchEvent(new Event("resize"));
		const container = document.body.appendChild(document.createElement("div"));
		const root = createRoot(container);
		const i18n = createInstance();
		await i18n.init({
			lng: "en-US",
			resources: { "en-US": { translation: enUS } },
		});
		const actions = ["Filter", "Edit", "Select cards"].map((label) => ({
			key: label,
			label,
			icon: "pencil-outline",
			onPress: jest.fn(),
		}));
		const onPress = jest.fn();
		const header = (showMoveToDone: boolean) => (
			<I18nextProvider i18n={i18n}>
				<Provider theme={lightTheme} settings={{ icon: () => null }}>
					<AppHeader
						title="Sommarstugan vid Vättern"
						leading={<Button onPress={onPress}>Homes</Button>}
						actions={actions}
						trailing={<Button onPress={onPress}>Account</Button>}
					>
						{showMoveToDone && <Button onPress={onPress}>Move to Done</Button>}
					</AppHeader>
				</Provider>
			</I18nextProvider>
		);
		const button = (label: string) =>
			container.querySelector<HTMLButtonElement>(
				`button[aria-label="${label}"]`,
			);
		const measure = (widths: Record<string, number>) =>
			act(async () => {
				for (const [testID, width] of Object.entries(widths)) {
					const target = container.querySelector<HTMLElement>(
						`[data-testid="app-header-${testID}"]`,
					);
					if (!target) throw new Error(`Missing app-header-${testID}`);
					Object.defineProperty(target, "offsetWidth", { value: width });
					layoutObservers.get(target)?.([{ target }]);
				}
				await new Promise((resolve) => setTimeout(resolve, 0));
			});

		try {
			await act(() => root.render(header(false)));
			await measure({ controls: 712, trailing: accountWidth, leading: 60 });
			const editButton = button("Edit");
			expect(editButton).not.toBeNull();
			await act(() => editButton?.focus());
			expect(document.activeElement).toBe(editButton);

			await act(() => root.render(header(true)));
			expect(document.activeElement).toBe(editButton);

			await measure({ children: 130 });
			expect(document.activeElement).toBe(
				finalFocus === "Edit" ? editButton : button(finalFocus),
			);
		} finally {
			await act(() => root.unmount());
			container.remove();
			viewportWidth.mockRestore();
		}
	},
);
