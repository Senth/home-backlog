import {
	type ComponentProps,
	type ReactNode,
	type RefObject,
	useCallback,
	useId,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { useTranslation } from "react-i18next";
import {
	type LayoutChangeEvent,
	Platform,
	useWindowDimensions,
	View,
	type ViewInstance,
} from "react-native";
import { Appbar, Menu, Text } from "react-native-paper";
import { AppMenu } from "@/components/ui/AppMenu";
import { useTabTrap } from "@/hooks/use-modal-focus";
import { visibleAppBarActions } from "@/models/app-bar";
import { useAppTheme } from "@/theme";
import {
	appBarActionPitch,
	appBarStackBreakpoint,
	appBarTitleMin,
	compactBreakpoint,
	flexRatio,
	opacity,
	size,
	space,
	touchTarget,
	touchTargetStyle,
} from "@/theme/tokens";

export interface AppHeaderAction {
	key: string;
	icon: ComponentProps<typeof Appbar.Action>["icon"];
	label: string;
	onPress: () => void;
	anchorRef?: RefObject<ViewInstance | null>;
}

interface AppHeaderProps {
	title: string;
	leading?: ReactNode;
	children?: ReactNode;
	actions?: readonly AppHeaderAction[];
	trailing?: ReactNode;
	subtitle?: ReactNode;
	titleVariant?: ComponentProps<typeof Text>["variant"];
	style?: ComponentProps<typeof Appbar.Header>["style"];
}

export function AppHeader({
	title,
	leading,
	children,
	actions,
	trailing,
	subtitle,
	titleVariant,
	style,
}: AppHeaderProps) {
	const { width } = useWindowDimensions();
	const theme = useAppTheme();
	const stacked = width < appBarStackBreakpoint;
	const variant = titleVariant ?? (stacked ? "headlineSmall" : "titleLarge");
	const titleContent = (
		<Text
			variant={variant}
			style={{ color: theme.colors.onSurface, flexShrink: flexRatio.standard }}
			accessible
			accessibilityRole="header"
			testID="app-header-title"
		>
			{title}
		</Text>
	);
	const headerTitle = (
		<Appbar.Content
			style={{
				minWidth:
					actions !== undefined && !stacked ? appBarTitleMin : space.none,
			}}
			title={
				subtitle === undefined ? (
					titleContent
				) : (
					<View
						style={{ flexShrink: flexRatio.standard, minWidth: space.none }}
					>
						{titleContent}
						{subtitle}
					</View>
				)
			}
		/>
	);

	return (
		<Appbar.Header
			mode={stacked ? "medium" : "small"}
			testID="app-header"
			style={[
				{
					height: "auto",
					minHeight: stacked ? size.appBarMedium : size.appBarSmall,
					flexShrink: flexRatio.none,
					paddingVertical: stacked ? space.none : space.sm,
				},
				style,
			]}
		>
			{actions === undefined ? (
				leading
			) : (
				<AppHeaderControls
					windowWidth={width}
					leading={leading}
					title={stacked ? undefined : headerTitle}
					actions={actions}
					trailing={trailing}
				>
					{children}
				</AppHeaderControls>
			)}
			{(actions === undefined || stacked) && headerTitle}
			{actions === undefined && children}
			{actions === undefined && trailing}
		</Appbar.Header>
	);
}

function measureWidth(setWidth: (width: number) => void) {
	return (event: LayoutChangeEvent) => setWidth(event.nativeEvent.layout.width);
}

function AppHeaderControls({
	windowWidth,
	leading,
	title,
	children,
	actions,
	trailing,
}: Pick<AppHeaderProps, "leading" | "children" | "trailing"> & {
	windowWidth: number;
	title?: ReactNode;
	actions: readonly AppHeaderAction[];
}) {
	const desktop = windowWidth >= compactBreakpoint;
	const hasChildren = Boolean(children);
	const [hadChildren, setHadChildren] = useState(hasChildren);
	const [rowWidth, setRowWidth] = useState<number>();
	const [leadingWidth, setLeadingWidth] = useState<number>();
	const [childrenWidth, setChildrenWidth] = useState<number>();
	const [trailingWidth, setTrailingWidth] = useState<number>();
	const [hadReadyActions, setHadReadyActions] = useState(false);
	if (hasChildren !== hadChildren) {
		setHadChildren(hasChildren);
		setChildrenWidth(undefined);
	}

	const measuringChildren =
		desktop && hasChildren && childrenWidth === undefined;
	const measuringLateChildren = measuringChildren && hadReadyActions;
	const ready =
		!desktop ||
		(rowWidth !== undefined &&
			(!leading || leadingWidth !== undefined) &&
			(!measuringChildren || measuringLateChildren) &&
			(!trailing || trailingWidth !== undefined));
	const hideChildren = !ready || measuringLateChildren;
	const hasReadyActions = desktop && ready && actions.length > 0;
	if (hasReadyActions !== hadReadyActions) setHadReadyActions(hasReadyActions);
	const roomBeforeTrailing =
		(rowWidth ?? windowWidth - 2 * space.xs) -
		(leading ? (leadingWidth ?? appBarActionPitch) : 0) -
		(title ? appBarTitleMin : 0) -
		(hasChildren ? (childrenWidth ?? 0) : 0);
	const trailingMin = touchTarget + space.xs;
	const trailingMax = Math.max(
		trailingMin,
		roomBeforeTrailing - (actions.length > 0 ? appBarActionPitch : 0),
	);
	const room =
		roomBeforeTrailing -
		(trailing ? Math.min(trailingWidth ?? trailingMin, trailingMax) : 0);
	const visible = ready ? visibleAppBarActions(room, actions.length) : 0;
	const overflowActions = ready ? actions.slice(visible) : [];
	const canTransferFocus =
		Platform.OS === "web" && typeof HTMLElement !== "undefined";
	const overflowAnchor = useRef<ViewInstance>(null);
	const detachedFocusedAction = useRef<string | null>(null);

	useLayoutEffect(() => {
		const key = detachedFocusedAction.current;
		detachedFocusedAction.current = null;
		if (
			!canTransferFocus ||
			key === null ||
			!overflowActions.some((action) => action.key === key) ||
			document.activeElement !== document.body
		) {
			return;
		}
		const anchor = overflowAnchor.current;
		if (anchor instanceof HTMLElement) {
			anchor.querySelector<HTMLElement>('[role="button"]')?.focus();
		}
	});

	return (
		<View
			testID="app-header-controls"
			onLayout={measureWidth(setRowWidth)}
			style={{
				flex: flexRatio.standard,
				flexDirection: "row",
				alignItems: "center",
				minWidth: space.none,
			}}
		>
			{leading && (
				<View
					testID="app-header-leading"
					onLayout={measureWidth(setLeadingWidth)}
				>
					{leading}
				</View>
			)}
			{title ?? <View style={{ flex: flexRatio.standard }} />}
			{children && (
				<View
					testID="app-header-children"
					onLayout={measureWidth(setChildrenWidth)}
					aria-hidden={hideChildren || undefined}
					{...(Platform.OS === "web" && hideChildren ? { inert: true } : {})}
					style={[
						{ flexDirection: "row", alignItems: "center" },
						hideChildren && {
							opacity: opacity.hidden,
							pointerEvents: "none",
						},
						measuringLateChildren && {
							position: "absolute",
							start: space.none,
						},
					]}
				>
					{children}
				</View>
			)}
			{actions.slice(0, visible).map((action) => {
				let anchor: HTMLElement | null = null;
				return (
					<View
						key={action.key}
						ref={(instance) => {
							if (action.anchorRef) action.anchorRef.current = instance;
							if (canTransferFocus) {
								if (!instance && anchor?.contains(document.activeElement)) {
									detachedFocusedAction.current = action.key;
								}
								anchor = instance instanceof HTMLElement ? instance : null;
							}
						}}
					>
						<Appbar.Action
							icon={action.icon}
							accessibilityLabel={action.label}
							onPress={action.onPress}
							style={touchTargetStyle}
						/>
					</View>
				);
			})}
			{overflowActions.length > 0 && (
				<AppHeaderOverflow
					actions={overflowActions}
					anchorRef={overflowAnchor}
				/>
			)}
			{trailing && (
				<View
					testID="app-header-trailing"
					onLayout={measureWidth(setTrailingWidth)}
					style={{
						maxWidth: trailingMax,
						flexShrink: ready ? flexRatio.none : flexRatio.standard,
					}}
				>
					{trailing}
				</View>
			)}
		</View>
	);
}

function AppHeaderOverflow({
	actions,
	anchorRef: overflowAnchor,
}: {
	actions: readonly AppHeaderAction[];
	anchorRef: RefObject<ViewInstance | null>;
}) {
	const { t } = useTranslation();
	const [open, setOpen] = useState(false);
	const dismiss = useCallback(() => setOpen(false), []);
	const menuID = useId();
	useTabTrap(open, menuID);

	return (
		<AppMenu
			visible={open}
			onDismiss={dismiss}
			overlayAccessibilityLabel={t("common.closeMenu")}
			anchorPosition="bottom"
			anchor={
				<View
					ref={(instance) => {
						overflowAnchor.current = instance;
						for (const { anchorRef } of actions) {
							if (anchorRef) anchorRef.current = instance;
						}
					}}
				>
					<Appbar.Action
						icon="dots-vertical"
						accessibilityLabel={t("common.moreActions")}
						accessibilityState={{ expanded: open }}
						onPress={() => setOpen(true)}
						style={touchTargetStyle}
					/>
				</View>
			}
		>
			<View testID={menuID}>
				{actions.map((action) => (
					<Menu.Item
						key={action.key}
						leadingIcon={action.icon}
						title={action.label}
						onPress={() => {
							dismiss();
							action.onPress();
						}}
					/>
				))}
			</View>
		</AppMenu>
	);
}
