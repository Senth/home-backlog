import {
	act,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react-native";
import { createContext } from "react";
import { Platform } from "react-native";
import { Provider } from "react-native-paper";
import { AttachmentsSection } from "@/components/node/AttachmentsSection";
import enUS from "@/i18n/locales/en-US.json";
import svSE from "@/i18n/locales/sv-SE.json";
import type { AttachmentUploadProgress } from "@/models/attachment";
import {
	attachmentAccept,
	homeAttachmentCeiling,
	maxAttachmentBytes,
	photoAccept,
} from "@/models/attachment";
import type { Attachment, Node } from "@/models/node";
import { newNodeData } from "@/models/node";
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

jest.mock("@/contexts/AuthContext", () => ({
	useAuth: () => ({ user: { uid: "me" } }),
}));

jest.mock("@/data/attachments", () => ({
	uploadAttachment: jest.fn(),
	readHomeAttachmentBytes: jest.fn(async () => 0),
	deleteAttachment: jest.fn(async () => undefined),
}));

import { getDownloadURL } from "firebase/storage";
import {
	deleteAttachment,
	readHomeAttachmentBytes,
	uploadAttachment,
} from "@/data/attachments";

jest.mock("@/config/firebase", () => ({ db: {}, storage: {} }));

jest.mock("firebase/storage", () => ({
	getDownloadURL: jest.fn(async () => "https://files.test/object"),
	ref: jest.fn((_storage: unknown, path: string) => ({ path })),
}));

let mockOnline = true;
let mockCoarse = false;
jest.mock("@/hooks/use-pointer", () => ({
	useCoarsePointer: () => mockCoarse,
}));
let mockDroppedFiles: (files: File[]) => void;
jest.mock("@/hooks/use-file-drop", () => ({
	useFileDrop: (_section: unknown, onFiles: (files: File[]) => void) => {
		mockDroppedFiles = onFiles;
		return "idle";
	},
}));
jest.mock("@/hooks/use-online-status", () => ({
	useOnlineStatus: () => mockOnline,
}));

const oneMb = 1024 * 1024;
const photoBytes = 3 * oneMb;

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

function aNode(attachments: Attachment[], over: Partial<Node> = {}): Node {
	return {
		...newNodeData({ title: "Badrummet", rank: "a0", participantIds: ["me"] }),
		id: "card",
		completedAt: null,
		createdAt: null,
		createdBy: "me",
		updatedAt: null,
		attachments,
		attachmentCount: attachments.length,
		...over,
	};
}

async function renderSection(node: Node) {
	return await render(
		<Provider theme={lightTheme}>
			<AttachmentsSection homeId="home" node={node} onSave={() => {}} />
		</Provider>,
	);
}

describe("AttachmentsSection", () => {
	beforeEach(() => {
		mockOnline = true;
		mockCoarse = false;
		jest.mocked(uploadAttachment).mockReset().mockResolvedValue(anAttachment());
		jest.mocked(readHomeAttachmentBytes).mockReset().mockResolvedValue(0);
	});

	it("offers a named zone and states the limits on an empty card", async () => {
		await renderSection(aNode([]));

		expect(screen.getByText("detail.attachments")).toBeOnTheScreen();
		expect(
			screen.getByRole("button", { name: "detail.attachmentsChooseFiles" }),
		).toBeOnTheScreen();
		expect(screen.queryByText("detail.attachmentsAddPhotos")).toBeNull();
		expect(screen.queryByText("detail.attachmentsAddFiles")).toBeNull();
		expect(
			screen.getByText('detail.attachmentsLimits:{"limit":"20 megabytes"}'),
		).toBeOnTheScreen();
		expect(screen.queryByText("detail.attachmentsOffline")).toBeNull();
	});

	it("offers photo and file pickers instead of a zone on coarse pointers, with limits on filled cards", async () => {
		mockCoarse = true;
		await renderSection(
			aNode([anAttachment({ contentType: "application/pdf" })]),
		);
		expect(screen.getByText("detail.attachmentsAddPhotos")).toBeOnTheScreen();
		expect(screen.getByText("detail.attachmentsAddFiles")).toBeOnTheScreen();
		expect(
			screen.queryByRole("button", { name: "detail.attachmentsChooseFiles" }),
		).toBeNull();
		expect(
			screen.getByText('detail.attachmentsLimits:{"limit":"20 megabytes"}'),
		).toBeOnTheScreen();
	});

	it("opens both coarse pickers with multiple selection and their own accepted types", async () => {
		mockCoarse = true;
		const original = Platform.OS;
		Platform.OS = "web";
		const inputs: {
			type: string;
			multiple: boolean;
			accept: string;
			click: jest.Mock;
			onchange: null;
		}[] = [];
		Object.defineProperty(globalThis, "document", {
			configurable: true,
			value: {
				createElement: jest.fn(() => {
					const input = {
						type: "",
						multiple: false,
						accept: "",
						click: jest.fn(),
						onchange: null,
					};
					inputs.push(input);
					return input;
				}),
				addEventListener: jest.fn(),
				removeEventListener: jest.fn(),
			},
		});
		const view = await renderSection(aNode([]));
		await fireEvent.press(screen.getByText("detail.attachmentsAddPhotos"));
		await fireEvent.press(screen.getByText("detail.attachmentsAddFiles"));
		expect(inputs).toMatchObject([
			{ type: "file", multiple: true, accept: photoAccept },
			{ type: "file", multiple: true, accept: attachmentAccept },
		]);
		expect(inputs.every(({ click }) => click.mock.calls.length === 1)).toBe(
			true,
		);
		await view.unmount();
		Platform.OS = original;
		Reflect.deleteProperty(globalThis, "document");
	});

	it("disables both coarse pickers offline and replaces the limits sentence", async () => {
		mockCoarse = true;
		mockOnline = false;
		await renderSection(aNode([]));
		expect(
			screen.getByRole("button", { name: "detail.attachmentsAddPhotos" }),
		).toBeDisabled();
		expect(
			screen.getByRole("button", { name: "detail.attachmentsAddFiles" }),
		).toBeDisabled();
		expect(screen.getByText("detail.attachmentsOffline")).toBeOnTheScreen();
		expect(screen.queryByText(/detail.attachmentsLimits/)).toBeNull();
	});

	it("keeps both coarse pickers enabled and shows progress while uploading", async () => {
		mockCoarse = true;
		let progress!: (value: AttachmentUploadProgress) => void;
		let finish!: (value: Attachment) => void;
		(uploadAttachment as jest.Mock).mockImplementation(
			(_home, _node, _uid, _file, onProgress) => {
				progress = onProgress;
				return new Promise((resolve) => {
					finish = resolve;
				});
			},
		);
		await renderSection(aNode([]));
		await act(async () => {
			mockDroppedFiles([pickedFile("photo.jpg")]);
		});
		expect(readHomeAttachmentBytes).toHaveBeenCalledWith("home");
		expect(
			screen.getByRole("button", { name: "detail.attachmentsAddPhotos" }),
		).toBeEnabled();
		expect(
			screen.getByRole("button", { name: "detail.attachmentsAddFiles" }),
		).toBeEnabled();
		expect(
			screen.getByText('detail.attachmentsBatchCount:{"done":0,"total":1}'),
		).toBeOnTheScreen();
		expect(screen.getByText("photo.jpg")).toBeOnTheScreen();
		await act(async () =>
			progress({
				phase: "uploading",
				bytesTransferred: oneMb,
				totalBytes: 2 * oneMb,
			}),
		);
		expect(
			screen.getByText(
				'detail.attachmentsBytesProgress:{"done":"1 MB","total":"2 MB"}',
			),
		).toBeOnTheScreen();
		await act(async () => finish(anAttachment()));
		expect(screen.queryByText("photo.jpg")).toBeNull();
		expect(
			screen.getByText('detail.attachmentsBatchCount:{"done":1,"total":1}'),
		).toBeOnTheScreen();
	});

	it("opens the file picker and reads its selection before onchange returns", async () => {
		const original = Platform.OS;
		Platform.OS = "web";
		const click = jest.fn();
		const file = pickedFile("picker.jpg");
		const input = {
			click,
			type: "",
			multiple: false,
			accept: "",
			onchange: null as (() => void) | null,
			files: [file],
		};
		const createElement = jest.fn(() => input);
		Object.defineProperty(globalThis, "document", {
			configurable: true,
			value: {
				createElement,
				addEventListener: jest.fn(),
				removeEventListener: jest.fn(),
			},
		});
		const view = await renderSection(aNode([]));
		await fireEvent.press(
			screen.getByRole("button", { name: "detail.attachmentsChooseFiles" }),
		);
		expect(createElement).toHaveBeenCalledWith("input");
		expect(click).toHaveBeenCalledTimes(1);
		expect(input).toMatchObject({
			type: "file",
			multiple: true,
			accept: attachmentAccept,
		});
		await act(async () => {
			input.onchange?.();
			expect(file.arrayBuffer).toHaveBeenCalledTimes(1);
			expect(uploadAttachment).not.toHaveBeenCalled();
		});
		expect(jest.mocked(uploadAttachment).mock.calls[0]?.[3].blob).not.toBe(
			file,
		);
		await view.unmount();
		Platform.OS = original;
		Reflect.deleteProperty(globalThis, "document");
	});

	it("pastes only into the focused pane while both attachment sections stay mounted", async () => {
		const original = Platform.OS;
		Platform.OS = "web";
		const listeners = new Set<(event: ClipboardEvent) => void>();
		Object.defineProperty(globalThis, "document", {
			configurable: true,
			value: {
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
			},
		});
		const panes = (focused: string | null) => (
			<Provider theme={lightTheme}>
				{["projects", "locations"].map((id) => (
					<mockScreenFocus.Provider key={id} value={focused === id}>
						<AttachmentsSection
							homeId="home"
							node={aNode([], { id })}
							onSave={() => {}}
						/>
					</mockScreenFocus.Provider>
				))}
			</Provider>
		);
		const file = pickedFile("photo.jpg");
		const paste = {
			clipboardData: { files: [file] },
			preventDefault: jest.fn(),
		} as unknown as ClipboardEvent;
		jest.mocked(uploadAttachment).mockResolvedValue(anAttachment());
		const view = await render(panes("projects"));
		try {
			for (const id of ["projects", "locations"]) {
				await view.rerender(panes(id));
				await act(async () => {
					for (const listener of [...listeners]) listener(paste);
					expect(file.arrayBuffer).toHaveBeenCalledTimes(1);
				});
				expect(uploadAttachment).toHaveBeenCalledTimes(1);
				expect(uploadAttachment).toHaveBeenCalledWith(
					"home",
					id,
					"me",
					expect.objectContaining({
						name: file.name,
						contentType: file.type,
						size: file.size,
						blob: expect.any(File),
					}),
					expect.any(Function),
					expect.any(Function),
					0,
				);
				jest.mocked(uploadAttachment).mockClear();
				jest.mocked(file.arrayBuffer).mockClear();
			}
			await view.rerender(panes(null));
			expect(listeners.size).toBe(0);
		} finally {
			await view.unmount();
			Platform.OS = original;
			Reflect.deleteProperty(globalThis, "document");
		}
		expect(listeners.size).toBe(0);
	});

	it("leads with the first image and grids the rest three across", async () => {
		const images = ["ett", "två", "fyra", "fem"].map((id) =>
			anAttachment({
				id,
				path: `homes/home/nodes/node/${id}`,
				name: `${id}.jpg`,
			}),
		);
		const documents = [
			anAttachment({
				id: "kalkyl",
				name: "kalkyl.pdf",
				contentType: "application/pdf",
			}),
		];
		await renderSection(aNode([...images, ...documents]));

		// Four images: the lead full width, then one row of three — a shorter
		// row keeps the tile size, never stretching. The tiles arrive when the
		// download URLs have resolved.
		await waitFor(() => {
			expect(screen.getByLabelText("ett.jpg")).toBeOnTheScreen();
		});
		expect(screen.getByLabelText("fyra.jpg")).toBeOnTheScreen();
		expect(screen.getByLabelText("fem.jpg")).toBeOnTheScreen();

		// A document is a row of its own, named and sized — not a tile.
		expect(screen.getByText("kalkyl.pdf")).toBeOnTheScreen();
		expect(screen.getByText("3 megabytes")).toBeOnTheScreen();
	});

	it("renders an undecodable JPEG as a file row without requesting image URLs", async () => {
		const attachment = anAttachment({
			id: "corrupt",
			path: "homes/home/nodes/node/corrupt",
			name: "corrupt.jpg",
			hasThumbnail: false,
		});
		await renderSection(aNode([attachment]));
		expect(screen.getByText("corrupt.jpg")).toBeOnTheScreen();
		expect(screen.getByText("3 megabytes")).toBeOnTheScreen();
		expect(screen.queryByLabelText("corrupt.jpg")).toBeNull();
		expect(getDownloadURL).not.toHaveBeenCalled();
		expect(screen.queryByLabelText("detail.attachmentsModeChange")).toBeNull();
		await fireEvent.press(screen.getByText("corrupt.jpg"));
		await waitFor(() => {
			expect(
				screen.getByLabelText("detail.attachmentsDownload"),
			).toBeOnTheScreen();
		});
		expect(screen.getByLabelText("detail.attachmentsDelete")).toBeOnTheScreen();
		expect(screen.queryByLabelText("detail.attachmentsHero")).toBeNull();
		expect(screen.queryByLabelText("corrupt.jpg")).toBeNull();
		expect(getDownloadURL).not.toHaveBeenCalled();
	});

	it("asks Storage for a missing thumbnail once, and leaves no slot for it", async () => {
		// A unique path, because `urlOf`'s cache is module-level and outlives
		// a test.
		const missingThumb = "homes/home/nodes/node/trasig.jpg_thumb.jpg";
		(getDownloadURL as jest.Mock).mockImplementation(
			async (target: { path: string }) => {
				if (target.path === missingThumb) {
					throw Object.assign(new Error("No such object"), {
						code: "storage/object-not-found",
					});
				}
				return "https://files.test/object";
			},
		);
		const images = [
			anAttachment({
				id: "ett",
				path: "homes/home/nodes/node/ett.jpg",
				name: "ett.jpg",
			}),
			anAttachment({
				id: "trasig",
				path: "homes/home/nodes/node/trasig.jpg",
				name: "trasig.jpg",
			}),
		];
		const view = await renderSection(aNode(images));

		await waitFor(() => {
			expect(screen.getByLabelText("ett.jpg")).toBeOnTheScreen();
		});
		// The drawable one grids; the one whose thumbnail has no object takes
		// no slot at all, the way the card face draws it.
		expect(screen.queryByLabelText("trasig.jpg")).toBeNull();

		const askedFor = () =>
			(getDownloadURL as jest.Mock).mock.calls.filter(
				([target]) => target.path === missingThumb,
			).length;
		expect(askedFor()).toBe(1);

		// A node write re-runs the fetch, but the shared cache keeps the
		// not-found rejection — one 404 per session, not one per write.
		await view.rerender(
			<Provider theme={lightTheme}>
				<AttachmentsSection
					homeId="home"
					node={aNode(images)}
					onSave={() => {}}
				/>
			</Provider>,
		);
		await waitFor(() => {
			expect(screen.getByLabelText("ett.jpg")).toBeOnTheScreen();
		});
		expect(askedFor()).toBe(1);

		(getDownloadURL as jest.Mock).mockImplementation(
			async () => "https://files.test/object",
		);
	});

	it("disables the way in offline, and says why", async () => {
		mockOnline = false;
		await renderSection(aNode([]));

		expect(
			screen.getByRole("button", { name: "detail.attachmentsChooseFiles" }),
		).toBeDisabled();
		expect(screen.getByText("detail.attachmentsOffline")).toBeOnTheScreen();
	});

	it("shows five rows, keeps failures, lands files, and appends picks mid-batch", async () => {
		const uploads: {
			name: string;
			progress: (value: AttachmentUploadProgress) => void;
			resolve: (value: Attachment) => void;
			reject: (reason: unknown) => void;
		}[] = [];
		(uploadAttachment as jest.Mock).mockImplementation(
			(_home, _node, _uid, file, onProgress) =>
				new Promise((resolve, reject) => {
					uploads.push({
						name: file.name,
						progress: onProgress,
						resolve,
						reject,
					});
				}),
		);
		await renderSection(aNode([]));
		await act(async () => {
			mockDroppedFiles(
				["one.jpg", "two.jpg", "three.jpg", "four.jpg", "five.jpg"].map(
					(name) => pickedFile(name),
				),
			);
		});
		await waitFor(() => expect(uploads).toHaveLength(3));
		expect(
			screen.getByText('detail.attachmentsBatchCount:{"done":0,"total":5}'),
		).toBeOnTheScreen();
		for (const name of [
			"one.jpg",
			"two.jpg",
			"three.jpg",
			"four.jpg",
			"five.jpg",
		])
			expect(screen.getByText(name)).toBeOnTheScreen();
		expect(screen.getAllByText("detail.attachmentsPreparing")).toHaveLength(3);
		expect(screen.getAllByText("detail.attachmentsWaiting")).toHaveLength(2);

		await act(async () =>
			uploads[0]?.progress({
				phase: "uploading",
				bytesTransferred: 1.2 * oneMb,
				totalBytes: 2.8 * oneMb,
			}),
		);
		expect(
			screen.getByText(
				'detail.attachmentsBytesProgress:{"done":"1.2 MB","total":"2.8 MB"}',
			),
		).toBeOnTheScreen();
		await act(async () => uploads[0]?.reject({ code: "attachment-type" }));
		await waitFor(() => expect(uploads).toHaveLength(4));
		expect(screen.getByText("one.jpg")).toBeOnTheScreen();
		expect(
			screen.getByText('detail.attachmentsWrongType:{"limit":"20 megabytes"}'),
		).toBeOnTheScreen();
		await act(async () => uploads[1]?.resolve(anAttachment()));
		await waitFor(() => expect(uploads).toHaveLength(5));
		expect(
			screen.getByText('detail.attachmentsBatchCount:{"done":1,"total":5}'),
		).toBeOnTheScreen();
		expect(screen.queryByText("two.jpg")).toBeNull();

		await act(async () => {
			mockDroppedFiles([pickedFile("six.jpg")]);
		});
		expect(
			screen.getByText('detail.attachmentsBatchCount:{"done":1,"total":6}'),
		).toBeOnTheScreen();
		expect(screen.getByText("six.jpg")).toBeOnTheScreen();

		await act(async () => uploads[2]?.resolve(anAttachment()));
		await waitFor(() => expect(uploads).toHaveLength(6));
		await act(async () => uploads[3]?.resolve(anAttachment()));
		await act(async () => uploads[4]?.resolve(anAttachment()));
		await act(async () => uploads[5]?.resolve(anAttachment()));
		expect(
			screen.getByText('detail.attachmentsBatchCount:{"done":5,"total":6}'),
		).toBeOnTheScreen();
		expect(screen.getByText("one.jpg")).toBeOnTheScreen();
		expect(screen.queryByText("six.jpg")).toBeNull();
	});

	it("keeps an unreadable file as a failed row without a preview or upload", async () => {
		const original = Platform.OS;
		Platform.OS = "web";
		const create = jest.spyOn(URL, "createObjectURL");
		const file = pickedFile("unreadable.jpg", {
			arrayBuffer: jest.fn().mockRejectedValue(new Error("NotReadableError")),
		});
		try {
			await renderSection(aNode([]));
			await act(async () => mockDroppedFiles([file]));
			expect(file.arrayBuffer).toHaveBeenCalledTimes(1);
			expect(screen.getByText("unreadable.jpg")).toBeOnTheScreen();
			expect(
				screen.getByText(
					'detail.attachmentsUnreadable:{"limit":"20 megabytes"}',
				),
			).toBeOnTheScreen();
			expect(create).not.toHaveBeenCalled();
			expect(uploadAttachment).not.toHaveBeenCalled();
		} finally {
			Platform.OS = original;
			create.mockRestore();
		}
	});

	it("reads picked bytes synchronously and uploads and previews only the copy", async () => {
		const original = Platform.OS;
		Platform.OS = "web";
		const create = jest
			.spyOn(URL, "createObjectURL")
			.mockReturnValue("blob:copy");
		jest.mocked(uploadAttachment).mockReturnValue(new Promise(() => {}));
		let finishCopy!: (bytes: ArrayBuffer) => void;
		const bytes = new Uint8Array([1, 2, 3]).buffer;
		const file = pickedFile("copy.jpg", {
			size: bytes.byteLength,
			arrayBuffer: jest.fn(
				() =>
					new Promise((resolve) => {
						finishCopy = resolve;
					}),
			),
		});
		try {
			await renderSection(aNode([]));
			await act(async () => {
				mockDroppedFiles([file]);
				expect(file.arrayBuffer).toHaveBeenCalledTimes(1);
				expect(uploadAttachment).not.toHaveBeenCalled();
				expect(readHomeAttachmentBytes).not.toHaveBeenCalled();
			});
			await act(async () => finishCopy(bytes));
			const copy = jest.mocked(uploadAttachment).mock.calls[0]?.[3].blob;
			expect(copy).toBeInstanceOf(File);
			expect(copy).not.toBe(file);
			expect(copy).toMatchObject({
				name: file.name,
				type: file.type,
				size: bytes.byteLength,
				lastModified: file.lastModified,
			});
			expect(create).toHaveBeenCalledWith(copy);
			expect(await copy?.arrayBuffer()).toEqual(bytes);
		} finally {
			Platform.OS = original;
			create.mockRestore();
		}
	});

	it("serializes overlapping picks and keeps copy completion order out of one batch", async () => {
		const resolveCopies: ((bytes: ArrayBuffer) => void)[] = [];
		const picks = ["first.jpg", "second.jpg", "third.jpg"].map((name) =>
			pickedFile(name, {
				arrayBuffer: jest.fn(
					() => new Promise((resolve) => resolveCopies.push(resolve)),
				),
			}),
		);
		await renderSection(aNode([]));
		await act(async () => {
			mockDroppedFiles(picks.slice(0, 2));
			mockDroppedFiles(picks.slice(2));
			expect(
				picks.every(
					(file) => jest.mocked(file.arrayBuffer).mock.calls.length === 1,
				),
			).toBe(true);
		});
		await act(async () => {
			resolveCopies[2]?.(new ArrayBuffer(1));
			resolveCopies[1]?.(new ArrayBuffer(1));
		});
		expect(uploadAttachment).not.toHaveBeenCalled();
		await act(async () => resolveCopies[0]?.(new ArrayBuffer(1)));
		expect(
			jest.mocked(uploadAttachment).mock.calls.map((call) => call[3].name),
		).toEqual(["first.jpg", "second.jpg", "third.jpg"]);
		expect(readHomeAttachmentBytes).toHaveBeenCalledTimes(1);
		expect(
			screen.getByText('detail.attachmentsBatchCount:{"done":3,"total":3}'),
		).toBeOnTheScreen();
	});

	it("refuses type and size before reading any picked bytes", async () => {
		const picks = [
			pickedFile("archive.zip", { type: "application/zip" }),
			pickedFile("large.jpg", { size: maxAttachmentBytes }),
		];
		await renderSection(aNode([]));
		await act(async () => mockDroppedFiles(picks));
		for (const file of picks) expect(file.arrayBuffer).not.toHaveBeenCalled();
		expect(uploadAttachment).not.toHaveBeenCalled();
		expect(
			screen.getByText('detail.attachmentsWrongType:{"limit":"20 megabytes"}'),
		).toBeOnTheScreen();
		expect(
			screen.getByText('detail.attachmentsTooLarge:{"limit":"20 megabytes"}'),
		).toBeOnTheScreen();
	});

	it("fails queued picks when reading the home quota fails instead of leaving them waiting", async () => {
		jest
			.mocked(readHomeAttachmentBytes)
			.mockRejectedValue(new Error("Quota unavailable"));
		await renderSection(aNode([]));
		await act(async () => {
			mockDroppedFiles([pickedFile("first.jpg")]);
			mockDroppedFiles([pickedFile("second.jpg")]);
		});
		expect(
			screen.getAllByText('detail.attachmentsFailed:{"limit":"20 megabytes"}'),
		).toHaveLength(2);
		expect(screen.queryByText("detail.attachmentsWaiting")).toBeNull();
		expect(uploadAttachment).not.toHaveBeenCalled();
	});

	it("shows quota refusal under its file and offers the inventory", async () => {
		jest
			.mocked(readHomeAttachmentBytes)
			.mockResolvedValue(homeAttachmentCeiling - photoBytes);
		jest
			.mocked(uploadAttachment)
			.mockRejectedValue({ code: "attachment-type" });
		await renderSection(aNode([]));
		await act(async () => {
			mockDroppedFiles(
				["fits.jpg", "over-quota.jpg"].map((name) => pickedFile(name)),
			);
		});
		expect(screen.getByText("fits.jpg")).toBeOnTheScreen();
		expect(screen.getByText("over-quota.jpg")).toBeOnTheScreen();
		expect(
			screen.getByText('detail.attachmentsQuota:{"limit":"20 megabytes"}'),
		).toBeOnTheScreen();
		expect(
			screen.getByText("detail.attachmentsInventoryOpen"),
		).toBeOnTheScreen();
	});

	it("restores a landed row when its local Firestore write is rejected later", async () => {
		let onError!: (reason: unknown) => void;
		(uploadAttachment as jest.Mock).mockImplementation(
			(_home, _node, _uid, _file, _onProgress, onLateError) => {
				onError = onLateError;
				return Promise.resolve(anAttachment());
			},
		);
		await renderSection(aNode([]));
		await act(async () => {
			mockDroppedFiles([pickedFile("late.jpg")]);
		});
		await waitFor(() =>
			expect(
				screen.getByText('detail.attachmentsBatchCount:{"done":1,"total":1}'),
			).toBeOnTheScreen(),
		);
		expect(screen.queryByText("late.jpg")).toBeNull();

		await act(async () => onError({ code: "storage/unauthorized" }));

		expect(
			screen.getByText('detail.attachmentsBatchCount:{"done":0,"total":1}'),
		).toBeOnTheScreen();
		expect(screen.getByText("late.jpg")).toBeOnTheScreen();
		expect(
			screen.getByText('detail.attachmentsRefused:{"limit":"20 megabytes"}'),
		).toBeOnTheScreen();
	});

	it("shows a prior batch rejection after a new batch starts", async () => {
		const uploads: {
			name: string;
			resolve: (value: Attachment) => void;
			onLateError: (reason: unknown) => void;
		}[] = [];
		(uploadAttachment as jest.Mock).mockImplementation(
			(_home, _node, _uid, file, _progress, onLateError) =>
				new Promise((resolve) =>
					uploads.push({
						name: file.name,
						resolve,
						onLateError,
					}),
				),
		);
		await renderSection(aNode([]));
		await act(async () => {
			mockDroppedFiles([pickedFile("batch-a.jpg")]);
		});
		await waitFor(() => expect(uploads).toHaveLength(1));
		await act(async () => uploads[0]?.resolve(anAttachment()));
		await waitFor(() =>
			expect(
				screen.getByText('detail.attachmentsBatchCount:{"done":1,"total":1}'),
			).toBeOnTheScreen(),
		);

		await act(async () => {
			mockDroppedFiles([pickedFile("batch-b.jpg")]);
		});
		await waitFor(() => expect(uploads).toHaveLength(2));
		await act(async () =>
			uploads[0]?.onLateError({ code: "storage/unauthorized" }),
		);

		expect(screen.getByText("batch-a.jpg")).toBeOnTheScreen();
		expect(screen.getByText("batch-b.jpg")).toBeOnTheScreen();
		expect(
			screen.getByText('detail.attachmentsRefused:{"limit":"20 megabytes"}'),
		).toBeOnTheScreen();
	});

	it("retains a prior batch rejection arriving while the next pick copies", async () => {
		let onError: ((reason: unknown) => void) | undefined;
		jest
			.mocked(uploadAttachment)
			.mockImplementation(
				async (_home, _node, _uid, _file, _progress, onLateError) => {
					onError = onLateError;
					return anAttachment();
				},
			);
		let finishCopy!: (bytes: ArrayBuffer) => void;
		const next = pickedFile("next.jpg", {
			arrayBuffer: jest.fn(
				() =>
					new Promise((resolve) => {
						finishCopy = resolve;
					}),
			),
		});
		await renderSection(aNode([]));
		await act(async () => mockDroppedFiles([pickedFile("old.jpg")]));
		expect(screen.queryByText("old.jpg")).toBeNull();
		await act(async () => mockDroppedFiles([next]));
		expect(uploadAttachment).toHaveBeenCalledTimes(1);
		expect(onError).toBeDefined();
		await act(async () => onError?.({ code: "storage/unauthorized" }));
		expect(screen.getByText("old.jpg")).toBeOnTheScreen();
		await act(async () => finishCopy(new ArrayBuffer(1)));
		expect(uploadAttachment).toHaveBeenCalledTimes(2);
		expect(screen.getByText("old.jpg")).toBeOnTheScreen();
		expect(
			screen.getByText('detail.attachmentsRefused:{"limit":"20 megabytes"}'),
		).toBeOnTheScreen();
		expect(
			screen.getByText('detail.attachmentsBatchCount:{"done":1,"total":2}'),
		).toBeOnTheScreen();
	});

	it("skips previews for copies completing after unmount but still uploads", async () => {
		const original = Platform.OS;
		Platform.OS = "web";
		const create = jest
			.spyOn(URL, "createObjectURL")
			.mockReturnValue("blob:unmounted-copy");
		let finishCopy!: (bytes: ArrayBuffer) => void;
		const file = pickedFile("background.jpg", {
			arrayBuffer: jest.fn(
				() =>
					new Promise((resolve) => {
						finishCopy = resolve;
					}),
			),
		});
		const view = await renderSection(aNode([]));
		try {
			await act(async () => mockDroppedFiles([file]));
			expect(create).not.toHaveBeenCalled();
			expect(uploadAttachment).not.toHaveBeenCalled();
			await view.unmount();
			await act(async () => finishCopy(new ArrayBuffer(1)));
			expect(uploadAttachment).toHaveBeenCalledTimes(1);
			expect(jest.mocked(uploadAttachment).mock.calls[0]?.[3].blob).not.toBe(
				file,
			);
			expect(create).not.toHaveBeenCalled();
		} finally {
			await view.unmount();
			Platform.OS = original;
			create.mockRestore();
		}
	});

	it("continues draining the picked node batch after the section unmounts", async () => {
		const uploads: {
			nodeId: string;
			resolve: (value: Attachment) => void;
		}[] = [];
		(uploadAttachment as jest.Mock).mockImplementation(
			(_home, nodeId, _uid, _file) =>
				new Promise((resolve) => uploads.push({ nodeId, resolve })),
		);
		const view = await renderSection(aNode([], { id: "picked-node" }));
		await act(async () => {
			mockDroppedFiles(
				["one.jpg", "two.jpg", "three.jpg", "four.jpg", "five.jpg"].map(
					(name) => pickedFile(name),
				),
			);
		});
		await waitFor(() => expect(uploads).toHaveLength(3));
		await view.unmount();

		await act(async () => uploads[0]?.resolve(anAttachment()));
		await waitFor(() => expect(uploads).toHaveLength(4));
		await act(async () => uploads[1]?.resolve(anAttachment()));
		await waitFor(() => expect(uploads).toHaveLength(5));
		expect(uploads.map(({ nodeId }) => nodeId)).toEqual(
			Array.from({ length: 5 }, () => "picked-node"),
		);
		await act(async () => {
			for (const upload of uploads.slice(2)) upload.resolve(anAttachment());
		});
	});

	it("revokes a photo preview when its row leaves", async () => {
		const original = Platform.OS;
		Platform.OS = "web";
		const create = jest
			.spyOn(URL, "createObjectURL")
			.mockReturnValue("blob:upload-preview");
		const revoke = jest
			.spyOn(URL, "revokeObjectURL")
			.mockImplementation(() => {});
		jest.mocked(uploadAttachment).mockResolvedValue(anAttachment());
		try {
			await renderSection(aNode([]));
			await act(async () => {
				mockDroppedFiles([pickedFile("preview.jpg")]);
			});
			expect(create).toHaveBeenCalledTimes(1);
			await waitFor(() =>
				expect(revoke).toHaveBeenCalledWith("blob:upload-preview"),
			);
		} finally {
			Platform.OS = original;
			create.mockRestore();
			revoke.mockRestore();
		}
	});

	it("shows both refused files with the same name without a duplicate key warning", async () => {
		const consoleError = jest
			.spyOn(console, "error")
			.mockImplementation(() => {});
		(uploadAttachment as jest.Mock).mockRejectedValue({
			code: "attachment-type",
		});
		await renderSection(aNode([]));
		await act(async () => {
			mockDroppedFiles(
				["same.jpg", "same.jpg"].map((name) =>
					pickedFile(name, { type: "application/zip" }),
				),
			);
		});
		expect(screen.getAllByText("same.jpg")).toHaveLength(2);
		expect(
			screen.getAllByText(
				'detail.attachmentsWrongType:{"limit":"20 megabytes"}',
			),
		).toHaveLength(2);
		expect(consoleError).not.toHaveBeenCalled();
		consoleError.mockRestore();
	});

	it("carries the heading and the explanation in both locales", () => {
		expect(enUS.detail.attachmentsUnreadable).toBe(
			"Couldn't read this file. Add it again.",
		);
		expect(svSE.detail.attachmentsUnreadable).toBe(
			"Kunde inte läsa filen. Lägg till den igen.",
		);
		expect(enUS.detail.attachments.length).toBeGreaterThan(0);
		expect(svSE.detail.attachments.length).toBeGreaterThan(0);
		expect(enUS.detail.attachmentsOffline.length).toBeGreaterThan(0);
		expect(svSE.detail.attachmentsOffline.length).toBeGreaterThan(0);
		for (const key of [
			"attachmentsAddPhotos",
			"attachmentsAddFiles",
			"attachmentsDrag",
			"attachmentsDropArmed",
			"attachmentsDropOver",
			"attachmentsLimits",
			"attachmentsBatchCount",
			"attachmentsBytesProgress",
			"attachmentsPreparing",
			"attachmentsWaiting",
			"attachmentsChooseFiles",
			"attachmentsUnreadable",
		] as const) {
			expect(enUS.detail[key]).toBeTruthy();
			expect(svSE.detail[key]).toBeTruthy();
		}
	});

	it("opens the viewer from a tap, with every action in its bar", async () => {
		const images = [anAttachment({ id: "bild", name: "badrum.jpg" })];
		await renderSection(aNode(images));

		await waitFor(() => {
			expect(screen.getByLabelText("badrum.jpg")).toBeOnTheScreen();
		});
		await fireEvent.press(screen.getByLabelText("badrum.jpg"));
		await act(async () => {});

		// The bar is where the actions live — the gesture menu is only the
		// shortcut, so the tap route carries all of it, plus the way out.
		expect(
			screen.getByLabelText("detail.attachmentsDownload"),
		).toBeOnTheScreen();
		expect(screen.getByLabelText("detail.attachmentsHero")).toBeOnTheScreen();
		expect(screen.getByLabelText("detail.attachmentsDelete")).toBeOnTheScreen();
		expect(screen.getByLabelText("detail.attachmentsClose")).toBeOnTheScreen();

		await fireEvent.press(screen.getByLabelText("detail.attachmentsClose"));
		expect(screen.queryByLabelText("detail.attachmentsDelete")).toBeNull();
	});

	it("offers no hero action for the image that is already the hero", async () => {
		const images = [anAttachment({ id: "bild", name: "badrum.jpg" })];
		await renderSection(aNode(images, { heroAttachmentId: "bild" }));

		await waitFor(() => {
			expect(screen.getByLabelText("badrum.jpg")).toBeOnTheScreen();
		});
		await fireEvent.press(screen.getByLabelText("badrum.jpg"));
		await act(async () => {});

		expect(screen.queryByLabelText("detail.attachmentsHero")).toBeNull();
		expect(
			screen.getByLabelText("detail.attachmentsDownload"),
		).toBeOnTheScreen();
	});

	it("asks before deleting, naming the file, then deletes", async () => {
		const entry = anAttachment({ id: "bild", name: "badrum.jpg" });
		await renderSection(aNode([entry]));

		await waitFor(() => {
			expect(screen.getByLabelText("badrum.jpg")).toBeOnTheScreen();
		});
		await fireEvent.press(screen.getByLabelText("badrum.jpg"));
		await act(async () => {});
		await fireEvent.press(screen.getByLabelText("detail.attachmentsDelete"));

		expect(
			screen.getByText('detail.attachmentsDeleteTitle:{"name":"badrum.jpg"}'),
		).toBeOnTheScreen();

		await fireEvent.press(screen.getByText("detail.attachmentsDelete"));
		expect(deleteAttachment).toHaveBeenCalledWith("home", "card", entry);
		await act(async () => {});
	});
});
