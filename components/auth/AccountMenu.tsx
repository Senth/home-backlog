import { useRouter } from "expo-router";
import { useIsFocused } from "expo-router/react-navigation";
import type { User } from "firebase/auth";
import { type Ref, useCallback, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useWindowDimensions, View, type ViewInstance } from "react-native";
import {
	Divider,
	Menu,
	Portal,
	Snackbar,
	Text,
	TouchableRipple,
} from "react-native-paper";
import { displayLabel } from "@/auth/display-name";
import { type AuthErrorKey, mapAuthError } from "@/auth/errors";
import { ConfirmDialog } from "@/components/ui/AppDialog";
import { AppMenu } from "@/components/ui/AppMenu";
import { PersonAvatar } from "@/components/ui/PersonAvatar";
import { useAuth } from "@/contexts/AuthContext";
import { useOutbox } from "@/contexts/OutboxContext";
import { useUploadQueue } from "@/contexts/UploadQueueContext";
import { useInstallPrompt } from "@/hooks/use-install-prompt";
import { useTabTrap } from "@/hooks/use-modal-focus";
import { useAppTheme } from "@/theme";
import {
	compactBreakpoint,
	flexRatio,
	radius,
	size,
	space,
	touchTarget,
} from "@/theme/tokens";

const signOutDialogTestID = "sign-out-dialog";

/** Kept for the browser reviewers to hook onto. Focus is *not* restored by
 *  this ID — three tab screens stay mounted at once, so it is not unique; the
 *  dialog gets a ref to this instance instead. */
const triggerTestID = "account-menu-trigger";

/** The signed-in user's avatar. Same photo-over-initials behavior the members
 *  list uses, which is why it lives in one place. */
function AccountAvatar({
	user,
	px,
	fallbackIcon,
}: {
	user: User;
	px: number;
	fallbackIcon?: string;
}) {
	return (
		<PersonAvatar
			name={displayLabel(user)}
			photoURL={user.photoURL}
			px={px}
			fallbackIcon={fallbackIcon}
		/>
	);
}

/**
 * Who you are signed in as, and the only way out.
 *
 * It sits in the app bar of every tab screen, so it is in the same place
 * wherever the user is. It is built as an *account* menu with room for more
 * rows rather than a sign-out drawer, because "Switch home" (#21) lands here.
 *
 * Sign out is two deliberate steps — the menu, then a confirmation dialog. For
 * the developer sign-out is trivially reversible; for someone whose phone has
 * remembered their Google password for years it is total loss of access until a
 * family member visits. Google sign-in is the only method (`docs/PROJECT.md`),
 * so the mitigation has to be making sign-out hard to hit by accident.
 */
export function AccountMenu() {
	const { t } = useTranslation();
	const theme = useAppTheme();
	const { user, signOut } = useAuth();
	const { intents } = useOutbox();
	const { items } = useUploadQueue();
	const { canInstall, promptInstall } = useInstallPrompt();
	const router = useRouter();
	const { width } = useWindowDimensions();
	const isFocused = useIsFocused();
	const [menuOpen, setMenuOpen] = useState(false);
	// Stable so Paper keeps its Escape handler: it attaches that to `document`
	// once, inside `show()`, and tears it down from an effect whose dependency
	// chain ends at `onDismiss`. A fresh closure each render means any re-render
	// while the menu is open leaves it with no way out but the mouse. Same
	// reasoning, and the same fix, as `components/board/CardMenu.tsx`.
	const closeMenu = useCallback(() => setMenuOpen(false), []);
	const [confirmOpen, setConfirmOpen] = useState(false);
	const [error, setError] = useState<AuthErrorKey | null>(null);
	const triggerRef = useRef<ViewInstance | null>(null);

	const closeConfirm = useCallback(() => setConfirmOpen(false), []);

	// The wrapper below is the trap's surface. Closed menus mount no portal
	// content, so `account-menu` is unique while it matters: only the open
	// menu's wrapper is in the DOM at all.
	useTabTrap(menuOpen, "account-menu");

	if (!user) return null;

	// The name beside the avatar is redundancy at no cost: signing in with the
	// wrong Google account otherwise looks exactly like a working app with an
	// empty board. A phone app bar has no room for it, which is why the
	// empty-state footnote carries the address there instead.
	const showName = width >= compactBreakpoint;
	const name = displayLabel(user);

	const handleSignOut = () => {
		setConfirmOpen(false);
		signOut().catch((reason) => {
			// Silence here would close the dialog, leave the user signed in, and
			// say nothing — on the one action this whole feature exists to make
			// deliberate.
			console.error("Sign-out failed:", reason);
			setError(mapAuthError(reason));
		});
	};
	const ownUploads = items.filter(({ uid }) => uid === user.uid);
	const failedUploadCount = ownUploads.filter(
		({ status }) => status === "failed",
	).length;
	const queuedUploadCount = ownUploads.length - failedUploadCount;
	const signOutBody = [
		t("account.signOut.body"),
		...(intents.length
			? [t("outbox.signOutPending", { count: intents.length })]
			: []),
		...(queuedUploadCount
			? [
					t("uploadQueue.signOutPending", {
						count: queuedUploadCount,
					}),
				]
			: []),
		...(failedUploadCount
			? [t("uploadQueue.signOutFailed", { count: failedUploadCount })]
			: []),
	].join("\n");

	return (
		<>
			<AppMenu
				visible={menuOpen}
				onDismiss={closeMenu}
				overlayAccessibilityLabel={t("common.closeMenu")}
				anchorPosition="bottom"
				// Otherwise the menu keeps its natural width and slides off the left
				// edge at high zoom, clipping the avatar and the sign-out icon.
				contentStyle={{ maxWidth: width - space.md * 2 }}
				anchor={
					<TouchableRipple
						ref={triggerRef as Ref<typeof View>}
						accessibilityRole="button"
						accessibilityLabel={t("account.labelFor", { name })}
						testID={triggerTestID}
						onPress={() => setMenuOpen(true)}
						borderless
						// Every visited tab stays mounted, so the app bars of the screens
						// you are *not* looking at are still in the DOM. They are
						// `aria-hidden`, but without this they keep their place in the
						// tab order: two invisible "Account" buttons between the board
						// and the tab bar, one of which opens a menu anchored to a
						// screen that is not on top.
						//
						// `tabIndex`, not `focusable`: React Native Web's `Pressable`
						// always writes a `tabIndex` of its own, and `createDOMProps`
						// only consults `focusable` when no `tabIndex` was given.
						tabIndex={isFocused ? 0 : -1}
						style={{
							justifyContent: "center",
							minWidth: touchTarget,
							minHeight: touchTarget,
							paddingHorizontal: space.sm,
							borderRadius: radius.full,
							// Room for the focus ring, which would otherwise be drawn
							// flush against the edge of the window and read as sliced.
							marginRight: space.xs,
						}}
					>
						<View
							style={{
								flexDirection: "row",
								alignItems: "center",
								justifyContent: "center",
								gap: space.sm,
							}}
						>
							<AccountAvatar
								user={user}
								px={size.avatarSm}
								fallbackIcon={showName ? "account" : undefined}
							/>
							{showName ? (
								<Text
									variant="labelLarge"
									numberOfLines={1}
									style={{ flexShrink: flexRatio.standard }}
								>
									{name}
								</Text>
							) : null}
						</View>
					</TouchableRipple>
				}
			>
				<View testID="account-menu">
					<View
						style={{
							flexDirection: "row",
							alignItems: "center",
							gap: space.md,
							paddingHorizontal: space.md,
							paddingVertical: space.sm,
						}}
					>
						<AccountAvatar user={user} px={size.avatarMd} />
						<View style={{ flexShrink: 1 }}>
							<Text variant="titleMedium">{name}</Text>
							<Text
								variant="bodySmall"
								// The email is the one string whose job is to be recognised
								// at a glance.
								numberOfLines={1}
								style={{ color: theme.colors.onSurfaceVariant }}
							>
								{user.email}
							</Text>
						</View>
					</View>

					{/* The row this menu was left room for. Automations belong here
					    rather than on a home, because a key is *the person*: one
					    credential reaches every home its owner is a member of, and gains
					    a new one the moment they join it. */}
					<Menu.Item
						leadingIcon="robot-outline"
						title={t("account.automations")}
						onPress={() => {
							setMenuOpen(false);
							router.push("/automations");
						}}
					/>

					{canInstall ? (
						<Menu.Item
							leadingIcon="cellphone-arrow-down"
							title={t("account.install")}
							onPress={() => {
								setMenuOpen(false);
								void promptInstall();
							}}
						/>
					) : null}

					{/* Between a routine row and the one that cannot be undone. */}
					<Divider />

					<Menu.Item
						leadingIcon="logout"
						title={t("common.signOut")}
						onPress={() => {
							setMenuOpen(false);
							setConfirmOpen(true);
						}}
					/>
					<Menu.Item
						leadingIcon="account-remove-outline"
						title={t("account.deleteAccount")}
						onPress={() => {
							setMenuOpen(false);
							router.replace("/account/delete");
						}}
					/>
				</View>
			</AppMenu>

			{/* `ConfirmDialog`, not a Paper `Dialog` of its own. This screen had
			    its own copy of the width clamp, the wrapping action row and the
			    destructive-button colors — and being a copy is how it kept
			    Paper's untranslated "Close modal" on its scrim after every other
			    dialog in the app had stopped saying it. */}
			<ConfirmDialog
				visible={confirmOpen}
				onDismiss={closeConfirm}
				onConfirm={handleSignOut}
				title={t("account.signOut.title")}
				body={signOutBody}
				confirmLabel={t("common.signOut")}
				destructive
				testID={signOutDialogTestID}
				returnFocusTo={triggerRef}
			/>

			<Portal>
				<Snackbar visible={error !== null} onDismiss={() => setError(null)}>
					{error ? t(error) : ""}
				</Snackbar>
			</Portal>
		</>
	);
}
