import { act } from "@testing-library/react-native";
import type { ReactNode } from "react";
import { Provider } from "react-native-paper";
import { DeleteHomeDialog } from "@/components/homes/DeleteHomeDialog";
import { countHomeContents, type HomeContents } from "@/data/homes";
import type { Home } from "@/models/home";
import { lightTheme } from "@/theme";

const { createRoot } = jest.requireActual<{
	createRoot: (container: HTMLElement) => {
		render: (element: ReactNode) => void;
		unmount: () => void;
	};
}>("react-dom/client");

jest.mock("react-i18next", () => ({
	useTranslation: () => ({
		t: (key: string) => key,
		i18n: { language: "en-US" },
	}),
}));
jest.mock("@/data/homes", () => ({
	countHomeContents: jest.fn(),
	deleteHome: jest.fn(),
	hasLeft: jest.fn(),
}));

type NotifyLayout = (entries: { target: HTMLElement }[]) => void;
const layoutObservers = new Map<HTMLElement, NotifyLayout>();
const scrollIntoView = jest.fn();
beforeAll(() => {
	globalThis.requestAnimationFrame = () => 0;
	globalThis.cancelAnimationFrame = () => {};
	Element.prototype.scrollIntoView = scrollIntoView;
	window.matchMedia = (media: string) =>
		({
			media,
			matches: false,
			addEventListener: () => {},
			removeEventListener: () => {},
		}) as unknown as MediaQueryList;
	Object.defineProperty(window, "ResizeObserver", {
		configurable: true,
		value: jest.fn((callback: NotifyLayout) => ({
			observe: (target: HTMLElement) => layoutObservers.set(target, callback),
			unobserve: (target: HTMLElement) => layoutObservers.delete(target),
			disconnect: jest.fn(),
		})),
	});
});

const huset: Home = {
	id: "home",
	name: "Huset",
	members: { me: "owner", nadia: "member" },
	memberProfiles: {},
	memberEmailHashes: {},
	labels: [],
	attachmentBytes: 0,
	attachmentBytesByUid: {},
	createdAt: null,
	createdBy: "me",
};

it("keeps the focused name field in view when the counts arrive above it", async () => {
	let counted: (contents: HomeContents) => void = () => {};
	jest.mocked(countHomeContents).mockReturnValue(
		new Promise((resolve) => {
			counted = resolve;
		}),
	);
	const container = document.body.appendChild(document.createElement("div"));
	const root = createRoot(container);
	const relayout = () =>
		act(async () => {
			for (const [target, notify] of layoutObservers) notify([{ target }]);
			await new Promise((resolve) => setTimeout(resolve, 0));
		});

	try {
		await act(() =>
			root.render(
				<Provider theme={lightTheme} settings={{ icon: () => null }}>
					<DeleteHomeDialog
						visible
						onDismiss={jest.fn()}
						onDone={jest.fn()}
						home={huset}
						myUid="me"
					/>
				</Provider>,
			),
		);
		const input = document.querySelector<HTMLInputElement>(
			'input[aria-label="manageHome.deleteField"]',
		);
		if (!input) throw new Error("Missing the name field");

		await relayout();
		expect(scrollIntoView).not.toHaveBeenCalled();

		await act(() => input.focus());
		scrollIntoView.mockClear();
		await act(async () => counted({ cards: 42, places: 40, files: 12 }));
		await relayout();

		expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });
		const scrolled = scrollIntoView.mock.contexts.at(-1) as HTMLElement;
		expect(scrolled.contains(input)).toBe(true);
		expect(scrolled.querySelector("input")).toBe(input);
	} finally {
		await act(() => root.unmount());
		container.remove();
	}
});
