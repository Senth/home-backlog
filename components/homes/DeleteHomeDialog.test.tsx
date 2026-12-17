import {
	act,
	fireEvent,
	render,
	screen,
	waitFor,
	within,
} from "@testing-library/react-native";
import { Provider } from "react-native-paper";
import { DangerZone } from "@/components/homes/DangerZone";
import { DeleteHomeDialog } from "@/components/homes/DeleteHomeDialog";
import {
	countHomeContents,
	deleteHome,
	type HomeContents,
	hasLeft,
} from "@/data/homes";
import type { Home } from "@/models/home";
import { callableError } from "@/tests/support/callable-error";
import { lightTheme } from "@/theme";

jest.mock("react-i18next", () => ({
	useTranslation: () => ({
		t: (key: string, values?: Record<string, unknown>) =>
			values ? `${key}:${Object.values(values).join("|")}` : key,
		i18n: { language: "en-US" },
	}),
}));

const mockReplace = jest.fn();
jest.mock("expo-router", () => ({
	useRouter: () => ({ replace: mockReplace }),
}));
jest.mock("@/data/homes", () => ({
	countHomeContents: jest.fn(),
	deleteHome: jest.fn(),
	hasLeft: jest.fn(),
	countPrivateCards: jest.fn(),
	removeMember: jest.fn(),
}));
let mockOnline = true;
jest.mock("@/hooks/use-online-status", () => ({
	isOnline: () => mockOnline,
	useOnlineStatus: () => mockOnline,
}));
const mockRemoveHome = jest.fn();
jest.mock("@/contexts/UploadQueueContext", () => ({
	useUploadQueue: () => ({ removeHome: mockRemoveHome }),
}));

const count = jest.mocked(countHomeContents);
const remove = jest.mocked(deleteHome);
const left = jest.mocked(hasLeft);
const testID = "delete-home-dialog";

const huset: Home = {
	id: "home",
	name: "Huset",
	members: { me: "owner", nadia: "member", ingrid: "owner" },
	memberProfiles: {
		me: { displayName: "Marcus", photoURL: null },
		nadia: { displayName: "Nadia", photoURL: null },
		ingrid: { displayName: "Ingrid", photoURL: null },
	},
	memberEmailHashes: {},
	labels: [],
	attachmentBytes: 0,
	attachmentBytesByUid: {},
	createdAt: null,
	createdBy: "me",
};
const alone: Home = { ...huset, members: { me: "owner" } };

function deleteDialog(home: Home) {
	return (
		<Provider theme={lightTheme}>
			<DeleteHomeDialog
				visible
				onDismiss={jest.fn()}
				onDone={jest.fn()}
				home={home}
				myUid="me"
			/>
		</Provider>
	);
}

async function openDialog(home: Home, contents: HomeContents) {
	count.mockResolvedValue(contents);
	await render(deleteDialog(home));
	return within(screen.getByTestId(testID));
}

function deleteButton(dialog: ReturnType<typeof within>) {
	return dialog.getByRole("button", { name: "manageHome.deleteConfirm" });
}

function typeName(dialog: ReturnType<typeof within>, name: string) {
	return fireEvent.changeText(
		dialog.getByLabelText("manageHome.deleteField:Huset"),
		name,
	);
}

beforeEach(() => {
	mockOnline = true;
	mockRemoveHome.mockResolvedValue(undefined);
});

it("lists who loses access first, then what goes, for an admin with others", async () => {
	const dialog = await openDialog(huset, { cards: 42, places: 40, files: 12 });

	expect(count).toHaveBeenCalledWith("home");
	const lines = dialog
		.getAllByText(/^manageHome\.delete(People|Cards|Places|Files):/)
		.map((line) => line.props.children);
	expect(lines).toEqual([
		"manageHome.deletePeople:2|Ingrid and Nadia",
		"manageHome.deleteCards:42",
		"manageHome.deletePlaces:40",
		"manageHome.deleteFiles:12",
	]);
	expect(dialog.getByText("manageHome.deleteUndo")).toBeOnTheScreen();
});

it("leaves out the people row when the admin is alone", async () => {
	const dialog = await openDialog(alone, { cards: 1, places: 2, files: 3 });

	expect(dialog.queryByText(/^manageHome\.deletePeople/)).toBeNull();
	expect(dialog.getByText("manageHome.deleteCards:1")).toBeOnTheScreen();
});

it("lists nothing for an empty home, and still asks for the name", async () => {
	const dialog = await openDialog(alone, { cards: 0, places: 0, files: 0 });

	expect(
		dialog.queryByText(/^manageHome\.delete(People|Cards|Places|Files)/),
	).toBeNull();
	expect(deleteButton(dialog)).toBeDisabled();
	await typeName(dialog, "Huset");
	expect(deleteButton(dialog)).toBeEnabled();
});

it("stays disabled while counting, even with the name typed", async () => {
	count.mockReturnValue(new Promise(() => {}));
	await render(
		<Provider theme={lightTheme}>
			<DeleteHomeDialog
				visible
				onDismiss={jest.fn()}
				onDone={jest.fn()}
				home={huset}
				myUid="me"
			/>
		</Provider>,
	);
	const dialog = within(screen.getByTestId(testID));

	expect(dialog.getByText("manageHome.deleteCounting")).toBeOnTheScreen();
	await typeName(dialog, "Huset");
	expect(deleteButton(dialog)).toBeDisabled();
});

it("refuses a wrong name", async () => {
	const dialog = await openDialog(huset, { cards: 1, places: 0, files: 0 });

	await typeName(dialog, "Stugan");
	expect(deleteButton(dialog)).toBeDisabled();
	await fireEvent.press(deleteButton(dialog));
	expect(remove).not.toHaveBeenCalled();
});

it("deletes on a matching name typed with other capitals and spaces", async () => {
	remove.mockResolvedValueOnce();
	const onDone = jest.fn();
	count.mockResolvedValue({ cards: 1, places: 0, files: 0 });
	await render(
		<Provider theme={lightTheme}>
			<DeleteHomeDialog
				visible
				onDismiss={jest.fn()}
				onDone={onDone}
				home={huset}
				myUid="me"
			/>
		</Provider>,
	);
	const dialog = within(screen.getByTestId(testID));

	await typeName(dialog, " hUSET ");
	await fireEvent.press(deleteButton(dialog));

	expect(remove).toHaveBeenCalledWith("home", " hUSET ", {
		cards: 1,
		places: 0,
		files: 0,
	});
	expect(onDone).toHaveBeenCalledWith(true);
});

it("keeps the dialog open when the delete fails, and tries again", async () => {
	remove.mockRejectedValueOnce(callableError("internal", "internal"));
	const dialog = await openDialog(huset, { cards: 1, places: 0, files: 0 });

	await typeName(dialog, "Huset");
	await fireEvent.press(deleteButton(dialog));

	expect(dialog.getByText("error.saveFailed")).toBeOnTheScreen();
	await fireEvent.press(dialog.getByRole("button", { name: "common.retry" }));
	expect(count).toHaveBeenCalledTimes(2);
	expect(deleteButton(dialog)).toBeEnabled();
});

it("keeps the dialog open with the new numbers when they changed, and deletes on confirming those", async () => {
	remove.mockRejectedValueOnce(
		callableError("failed-precondition", "count-changed", {
			cards: 2,
			places: 1,
			files: 0,
		}),
	);
	const dialog = await openDialog(alone, { cards: 1, places: 0, files: 0 });

	await typeName(dialog, "Huset");
	await fireEvent.press(deleteButton(dialog));

	expect(dialog.getByText("members.countChanged")).toBeOnTheScreen();
	expect(dialog.getByText("manageHome.deleteCards:2")).toBeOnTheScreen();
	expect(dialog.getByText("manageHome.deletePlaces:1")).toBeOnTheScreen();
	remove.mockResolvedValueOnce();
	await fireEvent.press(deleteButton(dialog));
	expect(remove).toHaveBeenLastCalledWith("home", "Huset", {
		cards: 2,
		places: 1,
		files: 0,
	});
});

it("fails a refused delete while the home is still there for this admin", async () => {
	remove.mockRejectedValueOnce(
		callableError("permission-denied", "Only an admin can delete a home."),
	);
	left.mockResolvedValueOnce("member");
	const onDone = jest.fn();
	count.mockResolvedValue({ cards: 1, places: 0, files: 0 });
	await render(
		<Provider theme={lightTheme}>
			<DeleteHomeDialog
				visible
				onDismiss={jest.fn()}
				onDone={onDone}
				home={huset}
				myUid="me"
			/>
		</Provider>,
	);
	const dialog = within(screen.getByTestId(testID));

	await typeName(dialog, "Huset");
	await fireEvent.press(deleteButton(dialog));

	expect(await dialog.findByText("error.saveFailed")).toBeOnTheScreen();
	expect(left).toHaveBeenCalledWith("home", "me", true);
	expect(onDone).not.toHaveBeenCalled();

	remove.mockRejectedValueOnce(
		callableError("permission-denied", "Only an admin can delete a home."),
	);
	left.mockResolvedValueOnce("unreadable");
	await fireEvent.press(dialog.getByRole("button", { name: "common.retry" }));
	await fireEvent.press(deleteButton(dialog));
	await waitFor(() => expect(onDone).toHaveBeenCalledWith(false));
});

it("says it needs a connection when offline", async () => {
	mockOnline = false;
	const dialog = await openDialog(huset, { cards: 1, places: 0, files: 0 });

	expect(dialog.getByText("manageHome.deleteOffline")).toBeOnTheScreen();
	expect(count).not.toHaveBeenCalled();
});

it("drops the offline message and counts when the connection comes back", async () => {
	mockOnline = false;
	const dialog = await openDialog(alone, { cards: 3, places: 0, files: 0 });
	expect(dialog.getByRole("button", { name: "common.retry" })).toBeEnabled();

	mockOnline = true;
	await screen.rerender(deleteDialog(alone));

	expect(await dialog.findByText("manageHome.deleteCards:3")).toBeOnTheScreen();
	expect(dialog.queryByText("manageHome.deleteOffline")).toBeNull();
	expect(dialog.queryByRole("button", { name: "common.retry" })).toBeNull();
	expect(deleteButton(dialog)).toBeDisabled();
});

function dangerZone(home: Home) {
	return (
		<Provider theme={lightTheme}>
			<DangerZone home={home} myUid="me" onLeaving={jest.fn()} />
		</Provider>
	);
}

it("hides the Delete button from a member", async () => {
	await render(
		dangerZone({ ...huset, members: { me: "member", ingrid: "owner" } }),
	);

	expect(
		screen.queryByRole("button", { name: "manageHome.delete" }),
	).toBeNull();
});

it("clears this home's uploads and goes to the home list after deleting", async () => {
	count.mockResolvedValue({ cards: 0, places: 0, files: 0 });
	remove.mockResolvedValueOnce();
	await render(dangerZone(huset));

	await fireEvent.press(
		screen.getByRole("button", { name: "manageHome.delete" }),
	);
	const dialog = within(screen.getByTestId(testID));
	await typeName(dialog, "Huset");
	await act(async () => fireEvent.press(deleteButton(dialog)));

	expect(remove).toHaveBeenCalledWith("home", "Huset", {
		cards: 0,
		places: 0,
		files: 0,
	});
	expect(mockRemoveHome).toHaveBeenCalledWith("home");
	expect(mockReplace).toHaveBeenCalledWith("/homes");
});

it("goes to the home list but keeps this home's uploads when a refused delete leaves it unreadable", async () => {
	count.mockResolvedValue({ cards: 0, places: 0, files: 0 });
	remove.mockRejectedValueOnce(
		callableError("permission-denied", "Only an admin can delete a home."),
	);
	left.mockResolvedValueOnce("unreadable");
	await render(dangerZone(huset));

	await fireEvent.press(
		screen.getByRole("button", { name: "manageHome.delete" }),
	);
	const dialog = within(screen.getByTestId(testID));
	await typeName(dialog, "Huset");
	await fireEvent.press(deleteButton(dialog));

	await waitFor(() => expect(mockReplace).toHaveBeenCalledWith("/homes"));
	expect(mockRemoveHome).not.toHaveBeenCalled();
});
