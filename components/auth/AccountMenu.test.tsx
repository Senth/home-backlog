import {
	act,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react-native";
import { Provider } from "react-native-paper";
import { AccountMenu } from "@/components/auth/AccountMenu";
import type { QueuedUpload } from "@/models/upload-queue";
import { lightTheme } from "@/theme";

let mockIntents: unknown[] = [];
let mockUploads: Pick<QueuedUpload, "uid" | "status">[] = [];
let mockCanInstall = false;
const mockPromptInstall = jest.fn();

jest.mock("expo-router/react-navigation", () => ({ useIsFocused: () => true }));
jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn() }) }));
jest.mock("@/hooks/use-install-prompt", () => ({
	useInstallPrompt: () => ({
		canInstall: mockCanInstall,
		promptInstall: mockPromptInstall,
	}),
}));
jest.mock("react-i18next", () => ({
	useTranslation: () => ({
		t: (key: string, values?: Record<string, unknown>) => {
			if (values === undefined) return key;
			const plural =
				typeof values.count === "number"
					? values.count === 1
						? "_one"
						: "_other"
					: "";
			return `${key}${plural}:${JSON.stringify(values)}`;
		},
		i18n: { language: "en-US" },
	}),
}));
jest.mock("@/contexts/AuthContext", () => ({
	useAuth: () => ({
		user: {
			uid: "uid-me",
			displayName: "Marcus",
			email: "marcus@example.com",
			photoURL: null,
		},
		signOut: jest.fn(),
	}),
}));
jest.mock("@/contexts/OutboxContext", () => ({
	useOutbox: () => ({ intents: mockIntents }),
}));
jest.mock("@/contexts/UploadQueueContext", () => ({
	useUploadQueue: () => ({
		items: mockUploads,
	}),
}));

async function openSignOutDialog() {
	await fireEvent.press(screen.getByTestId("account-menu-trigger"));
	await fireEvent.press(screen.getByText("common.signOut"));
	return waitFor(() =>
		expect(screen.getByTestId("sign-out-dialog")).toBeTruthy(),
	);
}

async function renderAccountMenu() {
	return await render(
		<Provider theme={lightTheme}>
			<AccountMenu />
		</Provider>,
	);
}

beforeEach(() => {
	jest.useFakeTimers();
	mockIntents = [];
	mockUploads = [];
	mockCanInstall = false;
	mockPromptInstall.mockReset();
});

afterEach(async () => {
	await act(async () => {
		await jest.runOnlyPendingTimersAsync();
	});
	jest.useRealTimers();
});

it("shows sign-out question without notices when queues are empty", async () => {
	await renderAccountMenu();
	await openSignOutDialog();

	expect(screen.getByText("account.signOut.body")).toBeTruthy();
	expect(screen.queryByText(/outbox\.signOutPending/)).toBeNull();
	expect(screen.queryByText(/uploadQueue\.signOutPending/)).toBeNull();
});

it("shows the queued change count in sign-out dialog", async () => {
	mockIntents = [{}, {}];
	await renderAccountMenu();
	await openSignOutDialog();

	expect(
		screen.getByText(/outbox\.signOutPending_other:\{"count":2\}/),
	).toBeTruthy();
});

it("shows the queued photo count in the sign-out dialog", async () => {
	mockIntents = [{}];
	mockUploads = [
		{ uid: "uid-me", status: "waiting" },
		{ uid: "uid-me", status: "uploading" },
	];
	await renderAccountMenu();
	await openSignOutDialog();

	expect(
		screen.getByText(/uploadQueue\.signOutPending_other:\{"count":2\}/),
	).toBeTruthy();
});

it("shows a separate retry notice for failed photos", async () => {
	mockUploads = [
		{ uid: "uid-me", status: "waiting" },
		{ uid: "uid-me", status: "failed" },
		{ uid: "uid-me", status: "failed" },
		{ uid: "uid-other", status: "waiting" },
	];
	await renderAccountMenu();
	await openSignOutDialog();

	expect(
		screen.getByText(/uploadQueue\.signOutPending_one:\{"count":1\}/),
	).toBeOnTheScreen();
	expect(
		screen.getByText(/uploadQueue\.signOutFailed_other:\{"count":2\}/),
	).toBeOnTheScreen();
});

it("does not show install app when installation is unavailable", async () => {
	await renderAccountMenu();
	await fireEvent.press(screen.getByTestId("account-menu-trigger"));
	expect(screen.queryByText("account.install")).toBeNull();
});

it("closes the menu and prompts installation", async () => {
	mockCanInstall = true;
	await renderAccountMenu();
	await fireEvent.press(screen.getByTestId("account-menu-trigger"));
	await fireEvent.press(screen.getByText("account.install"));

	expect(mockPromptInstall).toHaveBeenCalledTimes(1);
	await waitFor(() => expect(screen.queryByText("account.install")).toBeNull());
});
