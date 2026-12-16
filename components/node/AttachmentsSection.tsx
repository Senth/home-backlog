import { useRouter } from "expo-router";
import { useIsFocused } from "expo-router/react-navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
	type GestureResponderEvent,
	Image,
	type ImageProps,
	Platform,
	Pressable,
	useWindowDimensions,
	View,
	type ViewInstance,
} from "react-native";
import { Button, Icon, Menu, ProgressBar, Text } from "react-native-paper";
import { urlOf } from "@/components/board/CardThumbnails";
import { AttachmentDropZone } from "@/components/node/AttachmentDropZone";
import { AttachmentMenu } from "@/components/node/AttachmentMenu";
import { AttachmentModeChip } from "@/components/node/AttachmentModeChip";
import { AttachmentViewer } from "@/components/node/AttachmentViewer";
import { ConfirmDialog } from "@/components/ui/AppDialog";
import { AppMenu } from "@/components/ui/AppMenu";
import { Row } from "@/components/ui/Row";
import { useUploadQueue } from "@/contexts/UploadQueueContext";
import { deleteAttachment } from "@/data/attachments";
import type { NodeChanges } from "@/data/nodes";
import { useFileDrop } from "@/hooks/use-file-drop";
import { useOnlineStatus } from "@/hooks/use-online-status";
import { useCoarsePointer } from "@/hooks/use-pointer";
import {
	type AttachmentErrorKey,
	attachmentAccept,
	attachmentRefusal,
	formatBytes,
	formatUploadBytes,
	hasImagePreview,
	isImageType,
	maxAttachmentBytes,
	namedRefusals,
	photoAccept,
	thumbnailPathFor,
} from "@/models/attachment";
import type { Attachment, Node } from "@/models/node";
import type { QueuedUpload } from "@/models/upload-queue";
import { useAppTheme } from "@/theme";
import {
	aspectRatio,
	contentWidth,
	flexRatio,
	icon,
	opacity,
	radius,
	size,
	space,
	touchTarget,
} from "@/theme/tokens";

interface AttachmentsSectionProps {
	homeId: string;
	/** The card these belong to — its own listener is the truth of the list. */
	node: Node;
	/** The ordinary node write, so *Set as hero* is one field on the card. */
	onSave: (changes: NodeChanges) => void;
}

/** Where a long-press or right-click happened, in viewport coordinates. */
type MenuAnchor = { x: number; y: number };
type AttachmentEntry = Attachment | QueuedUpload;

/** Across on the content column; a row of fewer keeps the same tile size. */
const gridColumns = 3;
const tileStyle = { flex: flexRatio.standard, aspectRatio: aspectRatio.square };

function chunks<T>(items: readonly T[], per: number): T[][] {
	const rows: T[][] = [];
	for (let at = 0; at < items.length; at += per) {
		rows.push(items.slice(at, at + per));
	}
	return rows;
}

function fileGlyph(contentType: string): string {
	if (contentType === "application/pdf") return "file-pdf-box";
	if (contentType === "text/plain") return "text-box-outline";
	return "file-outline";
}

async function copyPickedFile(file: File) {
	const contentType = file.type;
	const code = attachmentRefusal(contentType, file.size);
	if (code !== null) return { status: "rejected", reason: { code } } as const;
	try {
		const bytes = await file.arrayBuffer();
		const blob = new File([bytes], file.name, {
			type: contentType,
			lastModified: file.lastModified,
		});
		return {
			status: "fulfilled",
			value: { name: file.name, contentType, size: blob.size, blob },
		} as const;
	} catch {
		return {
			status: "rejected",
			reason: { code: "attachment-unreadable" },
		} as const;
	}
}

function PendingStatus({
	failed,
	label,
	caption = false,
}: {
	failed: boolean;
	label: string;
	caption?: boolean;
}) {
	const { colors } = useAppTheme();
	const color = caption
		? failed
			? colors.onError
			: colors.onTileCaption
		: failed
			? colors.error
			: colors.onSurfaceVariant;
	return (
		<View
			style={[
				{ flexDirection: "row", alignItems: "center", gap: space.xs },
				caption && {
					position: "absolute",
					bottom: space.none,
					left: space.none,
					right: space.none,
					paddingHorizontal: space.xs,
					paddingVertical: space.xs,
					backgroundColor: failed ? colors.error : colors.tileCaption,
					borderBottomLeftRadius: radius.sm,
					borderBottomRightRadius: radius.sm,
				},
			]}
		>
			<Icon
				source={failed ? "alert-circle-outline" : "cloud-upload-outline"}
				size={icon.sm}
				color={color}
			/>
			<Text
				variant={caption ? "bodySmall" : "bodyMedium"}
				style={{ color, flexShrink: flexRatio.standard }}
			>
				{label}
			</Text>
		</View>
	);
}

function QueuedPreview({
	blob,
	glyph,
	style,
}: {
	blob: Blob | null;
	glyph: string;
	style: ImageProps["style"];
}) {
	const [uri, setUri] = useState<string>();
	useEffect(() => {
		setUri(undefined);
		if (
			!blob ||
			Platform.OS !== "web" ||
			typeof URL.createObjectURL !== "function"
		)
			return;
		try {
			const url = URL.createObjectURL(blob);
			setUri(url);
			return () => URL.revokeObjectURL(url);
		} catch {}
	}, [blob]);
	return uri ? (
		<Image source={{ uri }} style={style} resizeMode="cover" aria-hidden />
	) : (
		<Icon source={glyph} size={icon.md} />
	);
}

function StoredPreview({
	uri,
	name,
	online,
	style,
}: {
	uri: string | undefined;
	name: string;
	online: boolean;
	style: ImageProps["style"];
}) {
	const { colors } = useAppTheme();
	const [loaded, setLoaded] = useState(false);
	const [attempt, setAttempt] = useState(0);
	const wasOffline = useRef(!online);

	useEffect(() => {
		if (online && wasOffline.current && !loaded) {
			setAttempt((current) => current + 1);
		}
		wasOffline.current = !online;
	}, [online, loaded]);

	return (
		<View
			accessibilityLabel={uri === undefined ? name : undefined}
			style={[
				style,
				{
					borderRadius: radius.sm,
					overflow: "hidden",
					justifyContent: "center",
					alignItems: "center",
					backgroundColor: loaded ? undefined : colors.surfaceVariant,
				},
			]}
		>
			{loaded ? null : <Icon source="image-outline" size={icon.md} />}
			{uri === undefined ? null : (
				<Image
					key={attempt}
					source={{ uri }}
					style={{
						position: "absolute",
						width: "100%",
						height: "100%",
						opacity: loaded ? undefined : opacity.hidden,
					}}
					resizeMode="cover"
					accessibilityLabel={name}
					onLoad={() => setLoaded(true)}
				/>
			)}
		</View>
	);
}

export function AttachmentsSection({
	homeId,
	node,
	onSave,
}: AttachmentsSectionProps) {
	const { t, i18n } = useTranslation();
	const theme = useAppTheme();
	const router = useRouter();
	const focused = useIsFocused();
	const online = useOnlineStatus();
	const coarse = useCoarsePointer();
	const { items, enqueue, retry, remove, progress } = useUploadQueue();

	const [urls, setUrls] = useState<Partial<Record<string, string | null>>>({});
	const pickQueue = useRef(Promise.resolve());
	const pendingPicks = useRef(0);
	const nextRefusalId = useRef(0);
	const [refusals, setRefusals] = useState<
		{ id: number; name: string; key: AttachmentErrorKey }[]
	>([]);
	const [actionError, setActionError] = useState<
		"detail.attachmentsDeleteFailed" | "detail.attachmentsFailed" | null
	>(null);
	const [viewing, setViewing] = useState<Attachment | null>(null);
	const [menu, setMenu] = useState<{
		anchor: MenuAnchor;
		attachment: Attachment;
	} | null>(null);
	const [confirming, setConfirming] = useState<Attachment | null>(null);
	const [pendingAction, setPendingAction] = useState<{
		id: string;
		anchor: MenuAnchor | null;
	} | null>(null);
	const landedIds = new Set(node.attachments.map(({ id }) => id));
	const queued = items.filter(
		(entry) =>
			entry.homeId === homeId &&
			entry.nodeId === node.id &&
			!landedIds.has(entry.id),
	);
	const pending = queued
		.filter((entry) => entry.status !== "uploading")
		.sort((a, b) => a.createdAt - b.createdAt);
	const selected = pending.find((entry) => entry.id === pendingAction?.id);
	const uploading = queued.filter((entry) => entry.status === "uploading");
	const [lead, ...rest] = node.attachments.filter(hasImagePreview);
	const grid: AttachmentEntry[] = [
		...rest.filter((entry) => urls[thumbnailPathFor(entry.path)] !== null),
		...pending.filter((entry) => isImageType(entry.contentType)),
	];
	const files: AttachmentEntry[] = [
		...node.attachments.filter((entry) => !hasImagePreview(entry)),
		...pending.filter((entry) => !isImageType(entry.contentType)),
	];
	const limit = formatBytes(maxAttachmentBytes, i18n.language);
	const pendingFailure = (entry: QueuedUpload) =>
		t("detail.attachmentsPendingFailureReason", {
			reason: t(entry.failureKey ?? "detail.attachmentsFailed", { limit }),
		});

	const addFiles = useCallback(
		(list: FileList | readonly File[]) => {
			const picked = Array.from(list);
			if (picked.length === 0) return;
			setActionError(null);
			if (pendingPicks.current === 0) setRefusals([]);
			pendingPicks.current += 1;
			const copies = Promise.all(picked.map(copyPickedFile));
			pickQueue.current = pickQueue.current
				.then(async () => {
					const results = await copies;
					const accepted = results.flatMap((result) =>
						result.status === "fulfilled" ? [result.value] : [],
					);
					const enqueued =
						accepted.length === 0
							? []
							: await enqueue(homeId, node.id, accepted).catch((reason) =>
									accepted.map(() => ({ status: "rejected" as const, reason })),
								);
					const named = [
						...namedRefusals(
							picked.map((file) => file.name),
							results,
						),
						...namedRefusals(
							accepted.map((file) => file.name),
							enqueued,
						),
					];
					const rejected = named.map(({ name, key }) => ({
						id: nextRefusalId.current++,
						name,
						key,
					}));
					if (rejected.length > 0)
						setRefusals((current) => [...current, ...rejected]);
				})
				.finally(() => {
					pendingPicks.current -= 1;
				});
		},
		[enqueue, homeId, node.id],
	);

	useEffect(() => {
		if (pendingAction !== null && selected === undefined)
			setPendingAction(null);
	}, [pendingAction, selected]);

	// A download URL carries a rotating token, so it is asked for at render
	// time from the stored path (`models/node.ts` explains why none are stored)
	// through the shared `urlOf` cache — the one CardThumbnails' docblock
	// owns, which keeps a not-found rejection cached so a thumbnail whose
	// object never existed is one 404 per session, not one per node write.
	useEffect(() => {
		if (!online) return;
		const wanted: string[] = [];
		for (const entry of node.attachments) {
			if (!hasImagePreview(entry)) continue;
			wanted.push(entry.path, thumbnailPathFor(entry.path));
		}
		if (wanted.length === 0) return;

		let cancelled = false;
		const remember = (path: string, url: string | null) => {
			if (!cancelled) {
				setUrls((prev) =>
					prev[path] === url ? prev : { ...prev, [path]: url },
				);
			}
		};
		for (const path of wanted) {
			void urlOf(path).then(
				(url) => remember(path, url),
				(reason: unknown) => {
					if (
						(reason as { code?: string } | null)?.code ===
						"storage/object-not-found"
					)
						remember(path, null);
				},
			);
		}
		return () => {
			cancelled = true;
		};
	}, [node.attachments, online]);

	const openPicker = useCallback(
		(accept: string) => {
			if (Platform.OS !== "web" || typeof document === "undefined") return;
			const input = document.createElement("input");
			input.type = "file";
			input.multiple = true;
			input.accept = accept;
			input.onchange = () => {
				if (input.files !== null) addFiles(input.files);
			};
			input.click();
		},
		[addFiles],
	);

	const section = useRef<ViewInstance>(null);
	const phase = useFileDrop(section, addFiles);

	// Pasting a copied image attaches it, wherever the focus happens to be on
	// this screen. A paste that carries no files — text, mostly — is left alone.
	useEffect(() => {
		if (!focused || Platform.OS !== "web" || typeof document === "undefined")
			return;
		const paste = (event: ClipboardEvent) => {
			if (!event.clipboardData?.files.length) return;
			event.preventDefault();
			addFiles(event.clipboardData.files);
		};
		document.addEventListener("paste", paste);
		return () => document.removeEventListener("paste", paste);
	}, [addFiles, focused]);

	const { width, height } = useWindowDimensions();
	const pendingAnchor = pendingAction?.anchor && {
		...pendingAction.anchor,
		x: Math.min(width - space.sm, Math.max(space.sm, pendingAction.anchor.x)),
	};
	const anchorAt = (event: GestureResponderEvent) => {
		const at = event.nativeEvent as unknown as {
			clientX?: number;
			clientY?: number;
		};
		return { x: at.clientX || width / 2, y: at.clientY || height / 2 };
	};
	const pressProps = (entry: AttachmentEntry) =>
		"path" in entry
			? {
					onPress: () => setViewing(entry),
					onLongPress: (event: GestureResponderEvent) =>
						setMenu({ attachment: entry, anchor: anchorAt(event) }),
					...(Platform.OS === "web"
						? {
								onContextMenu: (event: MouseEvent) => {
									event.preventDefault();
									setMenu({
										attachment: entry,
										anchor: { x: event.clientX, y: event.clientY },
									});
								},
							}
						: {}),
				}
			: {
					accessibilityRole: "button" as const,
					onPress: (event: GestureResponderEvent) =>
						setPendingAction({ id: entry.id, anchor: anchorAt(event) }),
				};

	const removeLanded = async (attachment: Attachment) => {
		setConfirming(null);
		setActionError(null);
		try {
			await deleteAttachment(homeId, node.id, attachment);
		} catch {
			setActionError("detail.attachmentsDeleteFailed");
		}
	};

	return (
		<>
			<View ref={section} style={{ gap: space.md }}>
				<View
					style={{ flexDirection: "row", alignItems: "center", gap: space.sm }}
				>
					<Text
						variant="labelLarge"
						style={{
							color: theme.colors.onSurfaceVariant,
							flex: flexRatio.standard,
						}}
					>
						{t("detail.attachments")}
					</Text>
					<AttachmentModeChip node={node} onSave={onSave} />
				</View>

				{lead !== undefined && urls[lead.path] !== null ? (
					<Pressable {...pressProps(lead)}>
						<StoredPreview
							key={urls[lead.path]}
							uri={urls[lead.path] ?? undefined}
							name={lead.name}
							online={online}
							style={{
								width: "100%",
								aspectRatio: aspectRatio.attachmentHero,
							}}
						/>
					</Pressable>
				) : null}

				{grid.length > 0 ? (
					<View style={{ gap: space.sm }}>
						{chunks(grid, gridColumns).map((row) => (
							<View
								key={row[0]?.id}
								style={{ flexDirection: "row", gap: space.sm }}
							>
								{row.map((entry) => {
									const isPending = !("path" in entry);
									const uri = isPending
										? undefined
										: (urls[thumbnailPathFor(entry.path)] ?? undefined);
									const failed = isPending && entry.status === "failed";
									const label = t(
										failed
											? "detail.attachmentsPendingFailed"
											: "detail.attachmentsPendingWaiting",
									);
									const imageStyle = {
										width: "100%",
										height: "100%",
										borderRadius: radius.sm,
									} as const;
									return (
										<Pressable
											key={entry.id}
											style={[
												tileStyle,
												isPending && {
													borderRadius: radius.sm,
													backgroundColor: theme.colors.surfaceVariant,
													justifyContent: "center",
													alignItems: "center",
												},
											]}
											{...pressProps(entry)}
											accessibilityLabel={
												isPending
													? t("detail.attachmentsPendingLabel", {
															name: entry.name,
															state: label,
														})
													: undefined
											}
										>
											{isPending ? (
												<QueuedPreview
													blob={entry.thumb}
													glyph="image-outline"
													style={imageStyle}
												/>
											) : (
												<StoredPreview
													key={uri}
													uri={uri}
													name={entry.name}
													online={online}
													style={imageStyle}
												/>
											)}
											{isPending ? (
												<PendingStatus failed={failed} label={label} caption />
											) : null}
										</Pressable>
									);
								})}
								{["penultimate", "last"]
									.slice(0, gridColumns - row.length)
									.map((position) => (
										<View key={position} style={tileStyle} />
									))}
							</View>
						))}
					</View>
				) : null}

				{files.map((entry) => {
					const isPending = !("path" in entry);
					const failed = isPending && entry.status === "failed";
					return (
						<Pressable key={entry.id} {...pressProps(entry)}>
							<Row
								left={
									<Icon source={fileGlyph(entry.contentType)} size={icon.md} />
								}
								title={entry.name}
								right={
									<Text
										variant="bodyMedium"
										style={{
											color: theme.colors.onSurfaceVariant,
											alignSelf: isPending ? "flex-start" : undefined,
										}}
									>
										{formatBytes(entry.size, i18n.language)}
									</Text>
								}
							>
								{isPending ? (
									<PendingStatus
										failed={failed}
										label={
											failed
												? pendingFailure(entry)
												: t("detail.attachmentsPendingWaiting")
										}
									/>
								) : null}
							</Row>
						</Pressable>
					);
				})}

				{uploading.map((entry) => {
					const update = progress[entry.id];
					const bytes = update?.phase === "uploading" ? update : undefined;
					return (
						<Row
							key={entry.id}
							left={
								<QueuedPreview
									blob={
										isImageType(entry.contentType)
											? (entry.thumb ?? entry.original)
											: null
									}
									glyph={fileGlyph(entry.contentType)}
									style={{
										width: size.attachmentPreview,
										height: size.attachmentPreview,
										borderRadius: radius.sm,
									}}
								/>
							}
							title={entry.name}
							right={
								<Text
									variant="bodyMedium"
									style={{ color: theme.colors.onSurfaceVariant }}
								>
									{bytes === undefined
										? t("detail.attachmentsPreparing")
										: t("detail.attachmentsBytesProgress", {
												done: formatUploadBytes(
													bytes.bytesTransferred,
													i18n.language,
												),
												total: formatUploadBytes(
													bytes.totalBytes,
													i18n.language,
												),
											})}
								</Text>
							}
						>
							<ProgressBar
								indeterminate={bytes === undefined}
								progress={
									bytes !== undefined && bytes.totalBytes > 0
										? bytes.bytesTransferred / bytes.totalBytes
										: 0
								}
							/>
						</Row>
					);
				})}

				{refusals.map(({ id, name, key }) => (
					<Row key={id} title={name}>
						<Text variant="bodyMedium" style={{ color: theme.colors.error }}>
							{t(key, { limit })}
						</Text>
					</Row>
				))}

				{coarse ? (
					<View style={{ gap: space.sm }}>
						<View
							style={{ flexDirection: "row", flexWrap: "wrap", gap: space.sm }}
						>
							<Button
								mode="outlined"
								icon="image-plus-outline"
								onPress={() => openPicker(photoAccept)}
								style={{
									flex: flexRatio.standard,
									minWidth: size.attachmentButtonMin,
								}}
								contentStyle={{ minHeight: touchTarget }}
							>
								{t("detail.attachmentsAddPhotos")}
							</Button>
							<Button
								mode="outlined"
								icon="file-plus-outline"
								onPress={() => openPicker(attachmentAccept)}
								style={{
									flex: flexRatio.standard,
									minWidth: size.attachmentButtonMin,
								}}
								contentStyle={{ minHeight: touchTarget }}
							>
								{t("detail.attachmentsAddFiles")}
							</Button>
						</View>
						<Text
							variant="bodySmall"
							style={{ color: theme.colors.onSurfaceVariant }}
						>
							{online
								? t("detail.attachmentsLimits", { limit })
								: t("detail.attachmentsOffline")}
						</Text>
					</View>
				) : (
					<AttachmentDropZone
						size={
							node.attachments.length === 0 && queued.length === 0
								? "large"
								: "slim"
						}
						phase={phase}
						online={online}
						onPress={() => openPicker(attachmentAccept)}
					/>
				)}

				{actionError ? (
					<Text variant="bodyMedium" style={{ color: theme.colors.error }}>
						{t(actionError)}
					</Text>
				) : null}
				{pending.some(
					(entry) => entry.failureKey === "detail.attachmentsQuota",
				) ? (
					<Button
						mode="text"
						icon="clipboard-list-outline"
						onPress={() => router.push(`/homes/${homeId}/attachments`)}
					>
						{t("detail.attachmentsInventoryOpen")}
					</Button>
				) : null}
			</View>

			{viewing === null ? null : (
				<AttachmentViewer
					homeId={homeId}
					node={node}
					attachment={viewing}
					onDismiss={() => setViewing(null)}
					onSave={onSave}
				/>
			)}

			{menu === null ? null : (
				<AttachmentMenu
					anchor={menu.anchor}
					node={node}
					attachment={menu.attachment}
					onDismiss={() => setMenu(null)}
					onHero={() => onSave({ heroAttachmentId: menu.attachment.id })}
					onDelete={() => setConfirming(menu.attachment)}
				/>
			)}

			{selected && pendingAnchor ? (
				<AppMenu
					visible
					anchor={pendingAnchor}
					onDismiss={() => setPendingAction(null)}
					overlayAccessibilityLabel={t("common.closeMenu")}
					contentStyle={{
						maxWidth: Math.min(
							contentWidth.form,
							Math.max(pendingAnchor.x, width - pendingAnchor.x) - space.sm,
						),
					}}
				>
					{selected.status === "failed" ? (
						<>
							<Text
								variant="bodySmall"
								style={{ color: theme.colors.error, padding: space.md }}
							>
								{pendingFailure(selected)}
							</Text>
							<Menu.Item
								leadingIcon="refresh"
								title={t("detail.attachmentsRetry")}
								onPress={() => {
									setPendingAction(null);
									setActionError(null);
									void retry(selected.id).catch(() =>
										setActionError("detail.attachmentsFailed"),
									);
								}}
							/>
						</>
					) : null}
					<Menu.Item
						leadingIcon="delete-outline"
						title={t("detail.attachmentsRemovePending")}
						onPress={() => setPendingAction({ id: selected.id, anchor: null })}
					/>
				</AppMenu>
			) : null}

			{selected && pendingAction?.anchor === null ? (
				<ConfirmDialog
					visible
					onDismiss={() => setPendingAction(null)}
					onConfirm={() => {
						setPendingAction(null);
						setActionError(null);
						void remove(selected.id, { onlyPending: true }).catch(() =>
							setActionError("detail.attachmentsDeleteFailed"),
						);
					}}
					title={t("detail.attachmentsRemovePendingTitle")}
					body={t("detail.attachmentsRemovePendingBody")}
					confirmLabel={t("detail.attachmentsRemovePending")}
					destructive
					testID={`remove-pending-attachment-${selected.id}`}
				/>
			) : null}

			{confirming === null ? null : (
				<ConfirmDialog
					visible
					onDismiss={() => setConfirming(null)}
					onConfirm={() => void removeLanded(confirming)}
					title={t("detail.attachmentsDeleteTitle", { name: confirming.name })}
					body={t("detail.attachmentsDeleteBody")}
					confirmLabel={t("detail.attachmentsDelete")}
					destructive
					testID={`delete-attachment-${confirming.id}`}
				/>
			)}
		</>
	);
}
