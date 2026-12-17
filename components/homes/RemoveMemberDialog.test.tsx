import {
	act,
	fireEvent,
	render,
	screen,
	waitFor,
	within,
} from "@testing-library/react-native";
import { Provider } from "react-native-paper";
import ManageHome from "@/app/(app)/homes/[homeId]";
import { RemoveMemberDialog } from "@/components/homes/RemoveMemberDialog";
import { countPrivateCards, hasLeft, removeMember } from "@/data/homes";
import type { Home } from "@/models/home";
import { callableError } from "@/tests/support/callable-error";
import { lightTheme } from "@/theme";

jest.mock("react-i18next", () => ({
	useTranslation: () => ({
		t: (key: string, values?: { count?: number }) =>
			values?.count === undefined ? key : `${key}:${values.count}`,
		i18n: { language: "en-US" },
	}),
}));

const mockReplace = jest.fn();
jest.mock("expo-router", () => ({
	useRouter: () => ({ push: jest.fn(), replace: mockReplace }),
	useLocalSearchParams: () => ({ homeId: "home" }),
}));
jest.mock("@/data/homes", () => ({
	countPrivateCards: jest.fn(),
	removeMember: jest.fn(),
	hasLeft: jest.fn(),
	deleteHome: jest.fn(),
	renameHome: jest.fn(),
}));
let mockOnline = true;
jest.mock("@/hooks/use-online-status", () => ({
	isOnline: () => mockOnline,
	useOnlineStatus: () => mockOnline,
}));
let mockHomes: Home[] = [];
jest.mock("@/contexts/HomeContext", () => ({
	useHome: () => ({ homes: mockHomes }),
}));
jest.mock("@/contexts/AuthContext", () => ({
	useAuth: () => ({ user: { uid: "me" } }),
}));
const mockRemoveHome = jest.fn();
jest.mock("@/contexts/UploadQueueContext", () => ({
	useUploadQueue: () => ({ removeHome: mockRemoveHome }),
}));
jest.mock("@/hooks/use-home-invites", () => ({
	useHomeInvites: () => ({ invites: [] }),
}));
jest.mock("@/components/homes/AutomationsList", () => ({
	AutomationsList: () => null,
}));
jest.mock("@/components/homes/MembersList", () => ({
	MembersList: () => null,
}));

const count = jest.mocked(countPrivateCards);
const remove = jest.mocked(removeMember);
const left = jest.mocked(hasLeft);
const onDone = jest.fn();
const testID = "remove-member-dialog";

function deferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (reason: unknown) => void;
	const promise = new Promise<T>((yes, no) => {
		resolve = yes;
		reject = no;
	});
	return { promise, resolve, reject };
}

function removeDialog() {
	return (
		<Provider theme={lightTheme}>
			<RemoveMemberDialog
				visible
				onDismiss={jest.fn()}
				onDone={onDone}
				homeId="home"
				uid="nadia"
				leaving={false}
				title="Remove Nadia?"
				testID={testID}
			/>
		</Provider>
	);
}

async function openDialog() {
	await render(removeDialog());
	return within(screen.getByTestId(testID));
}

function confirmButton(dialog: ReturnType<typeof within>, name: string) {
	return dialog.getByRole("button", { name });
}

beforeEach(() => {
	mockOnline = true;
	mockRemoveHome.mockResolvedValue(undefined);
});

it("counts before it can be confirmed", async () => {
	count.mockReturnValue(new Promise(() => {}));
	const dialog = await openDialog();

	expect(count).toHaveBeenCalledWith("home", "nadia");
	expect(dialog.getByText("members.removeCounting")).toBeOnTheScreen();
	expect(dialog.getByText("members.removeBody")).toBeOnTheScreen();
	expect(confirmButton(dialog, "members.remove")).toBeDisabled();
	expect(dialog.getByRole("button", { name: "common.cancel" })).toBeEnabled();
});

it("says when there are no private cards", async () => {
	count.mockResolvedValue({ privateCards: 0 });
	const dialog = await openDialog();

	expect(
		dialog.getByText("members.removeBody members.removeCount:0"),
	).toBeOnTheScreen();
	expect(dialog.queryByText("members.removeCounting")).toBeNull();
	expect(confirmButton(dialog, "members.remove")).toBeEnabled();
});

it("passes the count it showed and blocks dismissal while working", async () => {
	count.mockResolvedValue({ privateCards: 4 });
	const run = deferred<void>();
	remove.mockReturnValue(run.promise);
	const dialog = await openDialog();

	expect(
		dialog.getByText("members.removeBody members.removeCount:4"),
	).toBeOnTheScreen();
	await fireEvent.press(confirmButton(dialog, "members.remove"));

	expect(remove).toHaveBeenCalledWith("home", "nadia", { privateCards: 4 });
	expect(dialog.getByRole("button", { name: "common.cancel" })).toBeDisabled();
	expect(confirmButton(dialog, "members.remove")).toBeDisabled();
	expect(onDone).not.toHaveBeenCalled();

	await act(async () => run.resolve());
	expect(onDone).toHaveBeenCalledTimes(1);
});

it("keeps the dialog open with the new number when the count changed", async () => {
	count.mockResolvedValue({ privateCards: 4 });
	remove.mockRejectedValueOnce(
		callableError("failed-precondition", "count-changed", { privateCards: 5 }),
	);
	const dialog = await openDialog();

	await fireEvent.press(confirmButton(dialog, "members.remove"));

	expect(
		dialog.getByText("members.removeBody members.removeCount:5"),
	).toBeOnTheScreen();
	expect(dialog.getByText("members.countChanged")).toBeOnTheScreen();
	expect(onDone).not.toHaveBeenCalled();
	expect(remove).toHaveBeenCalledTimes(1);

	remove.mockResolvedValueOnce();
	await fireEvent.press(confirmButton(dialog, "members.remove"));
	expect(remove).toHaveBeenLastCalledWith("home", "nadia", {
		privateCards: 5,
	});
	expect(onDone).toHaveBeenCalledTimes(1);
});

it("treats a refused run as done once the server shows they are gone", async () => {
	count.mockResolvedValue({ privateCards: 1 });
	remove.mockRejectedValueOnce(
		callableError("permission-denied", "Not a member"),
	);
	left.mockResolvedValueOnce("left");
	const dialog = await openDialog();

	await fireEvent.press(confirmButton(dialog, "members.remove"));

	await waitFor(() => expect(onDone).toHaveBeenCalledWith(true));
	expect(left).toHaveBeenCalledWith("home", "nadia", false);
});

it("fails a refused run while they are still a member, as for a demoted admin", async () => {
	count.mockResolvedValue({ privateCards: 1 });
	remove.mockRejectedValueOnce(
		callableError(
			"permission-denied",
			"Only an admin can remove someone else.",
		),
	);
	left.mockResolvedValueOnce("member");
	const dialog = await openDialog();

	await fireEvent.press(confirmButton(dialog, "members.remove"));

	expect(await dialog.findByText("error.saveFailed")).toBeOnTheScreen();
	expect(onDone).not.toHaveBeenCalled();
});

it("finishes when the retry's count is refused because the lost run went through", async () => {
	count.mockResolvedValueOnce({ privateCards: 1 });
	remove.mockRejectedValueOnce(callableError("unavailable", "lost"));
	const dialog = await openDialog();
	await fireEvent.press(confirmButton(dialog, "members.remove"));
	expect(await dialog.findByText("error.saveFailed")).toBeOnTheScreen();

	count.mockRejectedValueOnce(
		callableError("permission-denied", "Not a member"),
	);
	left.mockResolvedValueOnce("left");
	await fireEvent.press(confirmButton(dialog, "common.retry"));

	await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
});

it("offers to try again offline, without calling the server", async () => {
	mockOnline = false;
	count.mockResolvedValue({ privateCards: 2 });
	const dialog = await openDialog();

	expect(dialog.getByText("members.removeOffline")).toBeOnTheScreen();
	expect(count).not.toHaveBeenCalled();

	mockOnline = true;
	await fireEvent.press(confirmButton(dialog, "common.retry"));

	expect(count).toHaveBeenCalledTimes(1);
	expect(
		dialog.getByText("members.removeBody members.removeCount:2"),
	).toBeOnTheScreen();
});

it("counts again by itself when the connection comes back", async () => {
	mockOnline = false;
	count.mockResolvedValue({ privateCards: 2 });
	const dialog = await openDialog();
	expect(confirmButton(dialog, "common.retry")).toBeEnabled();

	mockOnline = true;
	await screen.rerender(removeDialog());

	expect(
		await dialog.findByText("members.removeBody members.removeCount:2"),
	).toBeOnTheScreen();
	expect(dialog.queryByText("members.removeOffline")).toBeNull();
	expect(confirmButton(dialog, "members.remove")).toBeEnabled();
});

it("goes offline instead of confirming when the connection drops", async () => {
	count.mockResolvedValue({ privateCards: 2 });
	const dialog = await openDialog();

	mockOnline = false;
	await fireEvent.press(confirmButton(dialog, "members.remove"));

	expect(remove).not.toHaveBeenCalled();
	expect(dialog.getByText("members.removeOffline")).toBeOnTheScreen();
});

it("offers to count again when counting failed", async () => {
	count.mockRejectedValueOnce(callableError("internal", "internal"));
	const dialog = await openDialog();

	expect(dialog.getByText("members.countFailed")).toBeOnTheScreen();
	count.mockResolvedValueOnce({ privateCards: 0 });
	await fireEvent.press(confirmButton(dialog, "common.retry"));

	expect(count).toHaveBeenCalledTimes(2);
	expect(confirmButton(dialog, "members.remove")).toBeEnabled();
});

it("blocks removing the last admin", async () => {
	count.mockRejectedValue(callableError("failed-precondition", "last-admin"));
	const dialog = await openDialog();

	expect(dialog.getByText("members.lastAdmin")).toBeOnTheScreen();
	expect(confirmButton(dialog, "members.remove")).toBeDisabled();
	expect(dialog.queryByRole("button", { name: "common.retry" })).toBeNull();
});

const huset: Home = {
	id: "home",
	name: "Huset",
	members: { me: "member", anna: "owner" },
	memberProfiles: {},
	memberEmailHashes: {},
	labels: [],
	attachmentBytes: 0,
	attachmentBytesByUid: {},
	createdAt: null,
	createdBy: "anna",
};

function manageHome() {
	return (
		<Provider theme={lightTheme}>
			<ManageHome />
		</Provider>
	);
}

it("leaves for the home list without a flash of no home, clearing that home's uploads", async () => {
	mockHomes = [huset];
	count.mockResolvedValue({ privateCards: 2 });
	const run = deferred<void>();
	remove.mockReturnValue(run.promise);
	await render(manageHome());

	await fireEvent.press(
		screen.getByRole("button", { name: "manageHome.leave" }),
	);
	const dialog = within(screen.getByTestId("leave-home-dialog"));
	expect(
		dialog.getByText("manageHome.leaveBody manageHome.leaveCount:2"),
	).toBeOnTheScreen();
	await fireEvent.press(
		dialog.getByRole("button", { name: "manageHome.leave" }),
	);
	expect(remove).toHaveBeenCalledWith("home", "me", { privateCards: 2 });

	mockHomes = [];
	await screen.rerender(manageHome());
	expect(screen.queryByText("homes.empty")).toBeNull();
	expect(screen.getByTestId("leave-home-dialog")).toBeOnTheScreen();
	expect(mockReplace).not.toHaveBeenCalled();

	await act(async () => run.resolve());
	expect(mockRemoveHome).toHaveBeenCalledTimes(1);
	expect(mockRemoveHome).toHaveBeenCalledWith("home");
	expect(mockReplace).toHaveBeenCalledWith("/homes");
});

it("keeps that home's uploads when leaving is refused and they are still in it", async () => {
	mockHomes = [huset];
	count.mockResolvedValue({ privateCards: 0 });
	remove.mockRejectedValueOnce(
		callableError("permission-denied", "Not a member"),
	);
	left.mockResolvedValueOnce("member");
	await render(manageHome());

	await fireEvent.press(
		screen.getByRole("button", { name: "manageHome.leave" }),
	);
	const dialog = within(screen.getByTestId("leave-home-dialog"));
	await fireEvent.press(
		dialog.getByRole("button", { name: "manageHome.leave" }),
	);

	expect(await dialog.findByText("error.saveFailed")).toBeOnTheScreen();
	expect(left).toHaveBeenCalledWith("home", "me", true);
	expect(mockRemoveHome).not.toHaveBeenCalled();
	expect(mockReplace).not.toHaveBeenCalled();
});

it("goes to the home list but keeps that home's uploads when leaving is refused and the home is unreadable", async () => {
	mockHomes = [huset];
	count.mockResolvedValue({ privateCards: 0 });
	remove.mockRejectedValueOnce(
		callableError("permission-denied", "Not a member"),
	);
	left.mockResolvedValueOnce("unreadable");
	await render(manageHome());

	await fireEvent.press(
		screen.getByRole("button", { name: "manageHome.leave" }),
	);
	const dialog = within(screen.getByTestId("leave-home-dialog"));
	await fireEvent.press(
		dialog.getByRole("button", { name: "manageHome.leave" }),
	);

	await waitFor(() => expect(mockReplace).toHaveBeenCalledWith("/homes"));
	expect(mockRemoveHome).not.toHaveBeenCalled();
});
