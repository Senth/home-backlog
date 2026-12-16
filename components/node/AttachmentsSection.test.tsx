import {
	act,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react-native";
import { getDownloadURL } from "firebase/storage";
import { createContext } from "react";
import { Platform } from "react-native";
import { Provider } from "react-native-paper";
import { AttachmentsSection } from "@/components/node/AttachmentsSection";
import type { useUploadQueue } from "@/contexts/UploadQueueContext";
import { deleteAttachment } from "@/data/attachments";
import {
	attachmentAccept,
	maxAttachmentBytes,
	photoAccept,
} from "@/models/attachment";
import type { Attachment, Node } from "@/models/node";
import { newNodeData } from "@/models/node";
import type { QueuedUpload } from "@/models/upload-queue";
import { lightTheme } from "@/theme";

const mockScreenFocus = createContext(true);
jest.mock("expo-router/react-navigation", () => ({
	...jest.requireActual("expo-router/react-navigation"),
	useIsFocused: () => require("react").useContext(mockScreenFocus),
}));

jest.mock("react-native-paper", () => ({
	...jest.requireActual("react-native-paper"),
	ProgressBar: () => null,
}));

jest.mock("react-i18next", () => ({
	Trans: ({ i18nKey }: { i18nKey: string }) => i18nKey,
	useTranslation: () => ({
		t: (key: string, values?: Record<string, unknown>) =>
			values === undefined ? key : `${key}:${JSON.stringify(values)}`,
		i18n: { language: "en-US" },
	}),
}));

const mockQueue = {
	items: [] as QueuedUpload[],
	progress: {} as ReturnType<typeof useUploadQueue>["progress"],
	enqueue: jest.fn<
		ReturnType<ReturnType<typeof useUploadQueue>["enqueue"]>,
		Parameters<ReturnType<typeof useUploadQueue>["enqueue"]>
	>(),
	retry: jest.fn(async (_id: string) => {}),
	remove: jest.fn(async (_id: string) => {}),
};
jest.mock("@/contexts/UploadQueueContext", () => ({
	useUploadQueue: () => mockQueue,
}));

jest.mock("@/data/attachments", () => ({
	deleteAttachment: jest.fn(async () => undefined),
}));
jest.mock("@/config/firebase", () => ({ db: {}, storage: {} }));
jest.mock("firebase/storage", () => ({
	getDownloadURL: jest.fn(async () => "https://files.test/object"),
	ref: jest.fn((_storage: unknown, path: string) => ({ path })),
}));

let mockOnline = true;
let mockCoarse = false;
let mockDroppedFiles: (files: File[]) => void;
jest.mock("@/hooks/use-pointer", () => ({
	useCoarsePointer: () => mockCoarse,
}));
jest.mock("@/hooks/use-file-drop", () => ({
	useFileDrop: (_section: unknown, onFiles: (files: File[]) => void) => {
		mockDroppedFiles = onFiles;
		return "idle";
	},
}));
jest.mock("@/hooks/use-online-status", () => ({
	useOnlineStatus: () => mockOnline,
}));

const photoBytes = 3 * 1024 * 1024;
const press = { nativeEvent: { clientX: 100, clientY: 100 } };

function pickedFile(name: string, over: Partial<File> = {}): File {
	return {
		name,
		type: "image/jpeg",
		size: photoBytes,
		lastModified: 123,
		arrayBuffer: jest.fn(async () => new ArrayBuffer(photoBytes)),
		...over,
	} as File;
}

function anAttachment(over: Partial<Attachment> = {}): Attachment {
	return {
		id: "att-1",
		path: "homes/home/nodes/node/att-1",
		name: "badrum.jpg",
		contentType: "image/jpeg",
		size: photoBytes,
		uploadedAt: null,
		uploadedBy: "me",
		...over,
	};
}

function queuedUpload(over: Partial<QueuedUpload> = {}): QueuedUpload {
	return {
		id: "queued",
		name: "garage.jpg",
		uid: "me",
		homeId: "home",
		nodeId: "card",
		contentType: "image/jpeg",
		size: photoBytes,
		original: new Blob(),
		thumb: new Blob(),
		status: "waiting",
		attempts: 0,
		failureKey: null,
		createdAt: 1,
		...over,
	};
}

function section(attachments: Attachment[] = [], id = "card") {
	const node: Node = {
		...newNodeData({ title: "Badrummet", rank: "a0", participantIds: ["me"] }),
		id,
		completedAt: null,
		createdAt: null,
		createdBy: "me",
		updatedAt: null,
		attachments,
		attachmentCount: attachments.length,
	};
	return <AttachmentsSection homeId="home" node={node} onSave={() => {}} />;
}

function themed(contents: React.ReactNode = section()) {
	return <Provider theme={lightTheme}>{contents}</Provider>;
}

function picker(label: string) {
	return screen.getByRole("button", { name: `detail.${label}` });
}

function useWebDocument(value: object) {
	jest.replaceProperty(Platform, "OS", "web");
	Object.defineProperty(globalThis, "document", { configurable: true, value });
}

beforeEach(() => {
	jest.clearAllMocks();
	mockOnline = true;
	mockCoarse = false;
	mockQueue.items = [];
	mockQueue.progress = {};
	mockQueue.enqueue.mockReset().mockResolvedValue([]);
});

afterEach(() => {
	jest.restoreAllMocks();
	Reflect.deleteProperty(globalThis, "document");
});

it.each([true, false])(
	"keeps the picker enabled with the right hint when online is %s",
	async (online) => {
		mockOnline = online;
		await render(themed());
		expect(picker("attachmentsChooseFiles")).toBeEnabled();
		expect(screen.getByText("detail.attachments")).toBeOnTheScreen();
		if (online) {
			expect(
				screen.getByText('detail.attachmentsLimits:{"limit":"20 megabytes"}'),
			).toBeOnTheScreen();
			expect(screen.queryByText("detail.attachmentsOffline")).toBeNull();
		} else {
			expect(screen.getByText("detail.attachmentsOffline")).toBeOnTheScreen();
			expect(screen.queryByText(/detail.attachmentsLimits/)).toBeNull();
		}
	},
);

it("opens both coarse pickers offline and copies selected bytes before the handler returns", async () => {
	mockCoarse = true;
	mockOnline = false;
	const file = pickedFile("picker.jpg");
	const createElement = jest.fn(() => ({
		click: jest.fn(),
		type: "",
		multiple: false,
		accept: "",
		onchange: null as (() => void) | null,
		files: [file],
	}));
	useWebDocument({
		createElement,
		addEventListener: jest.fn(),
		removeEventListener: jest.fn(),
	});
	const view = await render(themed());
	await fireEvent.press(picker("attachmentsAddPhotos"));
	await fireEvent.press(picker("attachmentsAddFiles"));
	expect(picker("attachmentsAddPhotos")).toBeEnabled();
	expect(picker("attachmentsAddFiles")).toBeEnabled();
	expect(
		screen.queryByRole("button", { name: "detail.attachmentsChooseFiles" }),
	).toBeNull();
	expect(screen.getByText("detail.attachmentsOffline")).toBeOnTheScreen();
	const inputs = createElement.mock.results.map(({ value }) => value);
	expect(inputs).toMatchObject([
		{ type: "file", multiple: true, accept: photoAccept },
		{ type: "file", multiple: true, accept: attachmentAccept },
	]);
	const [photo, files] = inputs;
	expect(photo?.click).toHaveBeenCalledTimes(1);
	expect(files?.click).toHaveBeenCalledTimes(1);
	await act(async () => {
		photo?.onchange?.();
		expect(file.arrayBuffer).toHaveBeenCalledTimes(1);
	});
	expect(mockQueue.enqueue).toHaveBeenCalledWith("home", "card", [
		{
			name: file.name,
			size: file.size,
			contentType: file.type,
			blob: expect.any(File),
		},
	]);
	expect(mockQueue.enqueue.mock.calls[0]?.[2][0]?.blob).not.toBe(file);
	await view.unmount();
});

it("pastes offline only into the focused pane", async () => {
	const listeners = new Set<(event: ClipboardEvent) => void>();
	useWebDocument({
		addEventListener: (
			type: string,
			listener: (event: ClipboardEvent) => void,
		) => {
			if (type === "paste") listeners.add(listener);
		},
		removeEventListener: (
			type: string,
			listener: (event: ClipboardEvent) => void,
		) => {
			if (type === "paste") listeners.delete(listener);
		},
	});
	mockOnline = false;
	const panes = (focused: string | null) =>
		themed(
			["projects", "locations"].map((id) => (
				<mockScreenFocus.Provider key={id} value={focused === id}>
					{section([], id)}
				</mockScreenFocus.Provider>
			)),
		);
	const file = pickedFile("paste.jpg");
	const paste = {
		clipboardData: { files: [file] },
		preventDefault: jest.fn(),
	} as unknown as ClipboardEvent;
	const view = await render(panes("projects"));
	for (const id of ["projects", "locations"]) {
		await view.rerender(panes(id));
		await act(async () => {
			for (const listener of listeners) listener(paste);
			expect(file.arrayBuffer).toHaveBeenCalledTimes(1);
		});
		expect(mockQueue.enqueue).toHaveBeenCalledTimes(1);
		expect(mockQueue.enqueue).toHaveBeenCalledWith(
			"home",
			id,
			expect.any(Array),
		);
		mockQueue.enqueue.mockClear();
		jest.mocked(file.arrayBuffer).mockClear();
	}
	await view.rerender(panes(null));
	expect(listeners.size).toBe(0);
	await view.unmount();
});

it("finishes overlapping offline drops in pick order after the section unmounts", async () => {
	let finishCopy!: (bytes: ArrayBuffer) => void;
	const first = pickedFile("first.jpg", {
		arrayBuffer: jest.fn(
			() =>
				new Promise((resolve) => {
					finishCopy = resolve;
				}),
		),
	});
	const second = pickedFile("second.jpg");
	mockOnline = false;
	const view = await render(themed());
	await act(async () => {
		mockDroppedFiles([first]);
		mockDroppedFiles([second]);
	});
	expect(second.arrayBuffer).toHaveBeenCalledTimes(1);
	expect(mockQueue.enqueue).not.toHaveBeenCalled();
	await view.unmount();
	await act(async () => finishCopy(new ArrayBuffer(photoBytes)));
	expect(
		mockQueue.enqueue.mock.calls.map(([, , files]) => files[0]?.name),
	).toEqual(["first.jpg", "second.jpg"]);
});

it("shows refusals without queueing invalid copies, even with repeated names", async () => {
	const invalid = pickedFile("same.jpg", { type: "application/zip" });
	const oversized = pickedFile("big.jpg", { size: maxAttachmentBytes });
	const unreadable = pickedFile("same.jpg", {
		arrayBuffer: jest.fn().mockRejectedValue(new Error("NotReadableError")),
	});
	const valid = pickedFile("valid.jpg");
	mockQueue.enqueue.mockResolvedValue([
		{ status: "rejected", reason: new Error("Cannot save") },
	]);
	await render(themed());
	await act(async () =>
		mockDroppedFiles([invalid, oversized, unreadable, valid]),
	);
	expect(invalid.arrayBuffer).not.toHaveBeenCalled();
	expect(oversized.arrayBuffer).not.toHaveBeenCalled();
	expect(mockQueue.enqueue).toHaveBeenCalledWith("home", "card", [
		expect.objectContaining({ name: valid.name }),
	]);
	expect(screen.getAllByText("same.jpg")).toHaveLength(2);
	for (const key of [
		"attachmentsWrongType",
		"attachmentsTooLarge",
		"attachmentsUnreadable",
		"attachmentsFailed",
	]) {
		expect(
			screen.getByText(`detail.${key}:{"limit":"20 megabytes"}`),
		).toBeOnTheScreen();
	}
});

it("shows a restored photo as waiting, then shows its upload progress and landed image", async () => {
	const queued = queuedUpload();
	mockOnline = false;
	mockCoarse = true;
	mockQueue.items = [
		queued,
		queuedUpload({ id: "another-card", nodeId: "other" }),
		queuedUpload({ id: "another-home", homeId: "other" }),
	];
	const view = await render(themed());
	expect(screen.getAllByText("detail.attachmentsPendingWaiting")).toHaveLength(
		1,
	);
	expect(screen.queryByLabelText("detail.attachmentsModeChange")).toBeNull();
	mockOnline = true;
	mockQueue.items = [{ ...queued, status: "uploading" }];
	mockQueue.progress = {
		[queued.id]: {
			phase: "uploading",
			bytesTransferred: photoBytes / 3,
			totalBytes: photoBytes,
		},
	};
	await view.rerender(themed());
	expect(picker("attachmentsAddPhotos")).toBeEnabled();
	expect(picker("attachmentsAddFiles")).toBeEnabled();
	expect(screen.queryByText("detail.attachmentsPendingWaiting")).toBeNull();
	expect(screen.getByText(queued.name)).toBeOnTheScreen();
	expect(
		screen.getByText(
			'detail.attachmentsBytesProgress:{"done":"1 MB","total":"3 MB"}',
		),
	).toBeOnTheScreen();
	await view.rerender(
		themed(section([anAttachment({ id: queued.id, name: queued.name })])),
	);
	await waitFor(() =>
		expect(screen.getByLabelText(queued.name)).toBeOnTheScreen(),
	);
	expect(screen.queryByText(/detail.attachmentsBytesProgress/)).toBeNull();
	expect(screen.queryByText(queued.name)).toBeNull();
});

it("only holds previews for rendered queue photos and revokes them on removal or close", async () => {
	jest.replaceProperty(Platform, "OS", "web");
	const create = jest
		.spyOn(URL, "createObjectURL")
		.mockReturnValueOnce("blob:waiting")
		.mockReturnValueOnce("blob:uploading");
	const revoke = jest
		.spyOn(URL, "revokeObjectURL")
		.mockImplementation(() => {});
	const waiting = queuedUpload();
	const uploading = queuedUpload({ id: "uploading", status: "uploading" });
	mockQueue.items = [
		waiting,
		uploading,
		queuedUpload({ id: "elsewhere", nodeId: "other" }),
	];
	const view = await render(themed());
	expect(create.mock.calls).toEqual([[waiting.thumb], [uploading.thumb]]);
	mockQueue.items = [uploading];
	await view.rerender(themed());
	expect(revoke.mock.calls).toEqual([["blob:waiting"]]);
	await view.unmount();
	expect(revoke.mock.calls).toEqual([["blob:waiting"], ["blob:uploading"]]);
});

it("opens failed file actions, shows the quota reason, and retries", async () => {
	const entry = queuedUpload({
		name: "garage.pdf",
		contentType: "application/pdf",
		status: "failed",
		failureKey: "detail.attachmentsQuota",
	});
	mockQueue.items = [entry];
	await render(themed());
	expect(screen.getByText("3 megabytes")).toBeOnTheScreen();
	expect(
		screen.getByText(/attachmentsPendingFailureReason.*attachmentsQuota/),
	).toBeOnTheScreen();
	expect(screen.getByText("detail.attachmentsInventoryOpen")).toBeOnTheScreen();
	await fireEvent.press(screen.getByText(entry.name), press);
	expect(
		screen.getAllByText(/attachmentsPendingFailureReason.*attachmentsQuota/),
	).toHaveLength(2);
	expect(screen.queryByText("detail.attachmentsDownload")).toBeNull();
	expect(screen.queryByText("detail.attachmentsHero")).toBeNull();
	await fireEvent.press(screen.getByText("detail.attachmentsRetry"));
	expect(mockQueue.retry).toHaveBeenCalledWith(entry.id);
});

it("offers only Remove for a waiting photo and waits for confirmation", async () => {
	const entry = queuedUpload();
	mockQueue.items = [entry];
	await render(themed());
	await fireEvent.press(
		screen.getByRole("button", {
			name: /garage.jpg.*attachmentsPendingWaiting/,
		}),
		press,
	);
	expect(screen.queryByText("detail.attachmentsRetry")).toBeNull();
	await fireEvent.press(screen.getByText("detail.attachmentsRemovePending"));
	expect(
		screen.getByText("detail.attachmentsRemovePendingTitle"),
	).toBeOnTheScreen();
	expect(
		screen.getByText("detail.attachmentsRemovePendingBody"),
	).toBeOnTheScreen();
	expect(mockQueue.remove).not.toHaveBeenCalled();
	await fireEvent.press(screen.getByText("detail.attachmentsRemovePending"));
	expect(mockQueue.remove).toHaveBeenCalledWith(entry.id, {
		onlyPending: true,
	});
	expect(deleteAttachment).not.toHaveBeenCalled();
});

it("draws the landed images and sizes documents", async () => {
	const images = ["ett", "två", "fyra", "fem"].map((id) =>
		anAttachment({
			id,
			path: `homes/home/nodes/node/${id}`,
			name: `${id}.jpg`,
		}),
	);
	const pdf = anAttachment({
		id: "kalkyl",
		name: "kalkyl.pdf",
		contentType: "application/pdf",
	});
	await render(themed(section([...images, pdf])));
	await waitFor(() =>
		expect(screen.getByLabelText("ett.jpg")).toBeOnTheScreen(),
	);
	expect(screen.getByLabelText("fyra.jpg")).toBeOnTheScreen();
	expect(screen.getByLabelText("fem.jpg")).toBeOnTheScreen();
	expect(screen.getByText("kalkyl.pdf")).toBeOnTheScreen();
	expect(screen.getByText("3 megabytes")).toBeOnTheScreen();
});

it("retries stored previews still loading or failed at reconnect and keeps loaded photos", async () => {
	const photos = ["hero", "loading", "loaded"].map((id) =>
		anAttachment({
			id,
			path: `homes/home/nodes/node/reconnect-${id}`,
			name: `${id}.jpg`,
		}),
	);
	const view = await render(themed(section(photos)));
	const hero = screen.getByLabelText("hero.jpg");
	const loading = screen.getByLabelText("loading.jpg");
	const loaded = screen.getByLabelText("loaded.jpg");
	await fireEvent(loaded, "load");
	mockOnline = false;
	await view.rerender(themed(section(photos)));
	await fireEvent(hero, "error");
	mockOnline = true;
	await view.rerender(themed(section(photos)));

	expect(screen.getByLabelText("loaded.jpg")).toBe(loaded);
	expect(screen.getByLabelText("loading.jpg")).not.toBe(loading);
	expect(screen.getByLabelText("hero.jpg")).not.toBe(hero);
});

it("keeps a tappable preview while its download URL is unavailable and resolves it after reconnect", async () => {
	const photo = anAttachment({
		path: "homes/home/nodes/node/interrupted-url.jpg",
		name: "interrupted-url.jpg",
	});
	jest
		.mocked(getDownloadURL)
		.mockRejectedValueOnce({ code: "storage/retry-limit-exceeded" });
	const photos = [photo];
	const view = await render(themed(section(photos)));
	expect(screen.getByLabelText(photo.name)).toBeOnTheScreen();

	mockOnline = false;
	await view.rerender(themed(section(photos)));
	mockOnline = true;
	await view.rerender(themed(section(photos)));
	expect(screen.getByLabelText(photo.name).props.source).toBeDefined();
});

it("renders an undecodable landed JPEG as a file with no hero action", async () => {
	const attachment = anAttachment({ name: "corrupt.jpg", hasThumbnail: false });
	await render(themed(section([attachment])));
	expect(screen.getByText("3 megabytes")).toBeOnTheScreen();
	expect(screen.queryByLabelText("corrupt.jpg")).toBeNull();
	expect(screen.queryByLabelText("detail.attachmentsModeChange")).toBeNull();
	await fireEvent.press(screen.getByText("corrupt.jpg"));
	await waitFor(() =>
		expect(
			screen.getByLabelText("detail.attachmentsDownload"),
		).toBeOnTheScreen(),
	);
	expect(screen.getByLabelText("detail.attachmentsDelete")).toBeOnTheScreen();
	expect(screen.queryByLabelText("detail.attachmentsHero")).toBeNull();
	expect(getDownloadURL).not.toHaveBeenCalled();
});

it("asks Storage once for a missing thumbnail and leaves no tile", async () => {
	const missingThumb = "homes/home/nodes/node/trasig.jpg_thumb.jpg";
	jest.mocked(getDownloadURL).mockImplementation(async (target) => {
		if ((target as unknown as { path: string }).path === missingThumb) {
			throw Object.assign(new Error("No such object"), {
				code: "storage/object-not-found",
			});
		}
		return "https://files.test/object";
	});
	const photos = [
		anAttachment(),
		anAttachment({
			id: "trasig",
			path: "homes/home/nodes/node/trasig.jpg",
			name: "trasig.jpg",
		}),
	];
	try {
		const view = await render(themed(section(photos)));
		await waitFor(() =>
			expect(screen.getByLabelText(photos[0]?.name ?? "")).toBeOnTheScreen(),
		);
		expect(screen.queryByLabelText("trasig.jpg")).toBeNull();
		await view.rerender(themed(section([...photos])));
		expect(
			jest
				.mocked(getDownloadURL)
				.mock.calls.filter(
					([target]) =>
						(target as unknown as { path: string }).path === missingThumb,
				),
		).toHaveLength(1);
	} finally {
		jest.mocked(getDownloadURL).mockResolvedValue("https://files.test/object");
	}
});

it("opens the viewer and confirms deletion of a landed image", async () => {
	const entry = anAttachment();
	await render(themed(section([entry])));
	await waitFor(() =>
		expect(screen.getByLabelText(entry.name)).toBeOnTheScreen(),
	);
	await fireEvent.press(screen.getByLabelText(entry.name));
	await waitFor(() =>
		expect(
			screen.getByLabelText("detail.attachmentsDownload"),
		).toBeOnTheScreen(),
	);
	expect(screen.getByLabelText("detail.attachmentsHero")).toBeOnTheScreen();
	expect(screen.getByLabelText("detail.attachmentsClose")).toBeOnTheScreen();
	await fireEvent.press(screen.getByLabelText("detail.attachmentsDelete"));
	expect(
		screen.getByText('detail.attachmentsDeleteTitle:{"name":"badrum.jpg"}'),
	).toBeOnTheScreen();
	await fireEvent.press(screen.getByText("detail.attachmentsDelete"));
	expect(deleteAttachment).toHaveBeenCalledWith("home", "card", entry);
});
