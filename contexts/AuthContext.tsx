import {
	GoogleAuthProvider,
	onAuthStateChanged,
	signInWithCredential,
	type User,
} from "firebase/auth";
import {
	createContext,
	type ReactNode,
	useCallback,
	useContext,
	useEffect,
	useMemo,
	useState,
} from "react";
import { useTranslation } from "react-i18next";
import { Platform, View } from "react-native";
import { Button, Text } from "react-native-paper";
import { type AuthErrorKey, mapAuthError } from "@/auth/errors";
import { consumeRedirectResult } from "@/auth/redirect";
import { SplashScreen } from "@/components/ui/SplashScreen";
import { auth } from "@/config/firebase";
import { resumeAccountDeletion } from "@/data/account";
import { clearDeviceData } from "@/data/device-data";
import { isOnline } from "@/hooks/use-online-status";
import { useAppTheme } from "@/theme";
import { space, touchTarget } from "@/theme/tokens";
import { markLaunch } from "@/utils/launch-timing";

interface AuthContextType {
	user: User | null;
	/**
	 * True until the initial session and redirect are resolved. Web restores the
	 * stored user before background validation; a revoked session notifies later.
	 */
	loading: boolean;
	/** i18n key for a failed return leg of `signInWithRedirect`, if any. */
	redirectError: AuthErrorKey | null;
	dismissRedirectError: () => void;
	/** Exchanges a Google ID token for a Firebase session (native flow). */
	signInWithGoogle: (idToken: string) => Promise<void>;
	signOut: (destination?: string, deletedUid?: string) => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

/**
 * How long the splash is allowed to wait on the redirect leg before the app
 * routes on what `onAuthStateChanged` alone has told it. Long enough that a
 * healthy return from Google is never cut short, short enough that lie-fi does
 * not strand a signed-in user on a splash.
 */
const redirectGraceMs = 5000;

export function AuthProvider({ children }: { children: ReactNode }) {
	const { t } = useTranslation();
	const theme = useAppTheme();
	const [cleanupFailed, setCleanupFailed] = useState(false);
	const [user, setUser] = useState<User | null>(null);
	const [sessionResolved, setSessionResolved] = useState(false);
	const [redirectResolved, setRedirectResolved] = useState(false);
	const [redirectError, setRedirectError] = useState<AuthErrorKey | null>(null);
	const [cleanup, setCleanup] = useState<{
		destination?: string;
		deletedUid?: string;
		resolve: () => void;
		reject: (reason: unknown) => void;
	} | null>(null);

	useEffect(() => {
		if (!cleanup) return;
		void clearDeviceData(cleanup.destination, cleanup.deletedUid).then(
			() => {
				setCleanup(null);
				cleanup.resolve();
			},
			(error) => {
				setCleanupFailed(true);
				setCleanup(null);
				cleanup.reject(error);
			},
		);
	}, [cleanup]);

	useEffect(() => {
		const browser =
			Platform.OS === "web" && typeof window !== "undefined"
				? window
				: undefined;
		const resume = () => {
			if (browser && isOnline()) void resumeAccountDeletion().catch(() => {});
		};
		const stop = onAuthStateChanged(auth, (nextUser) => {
			setUser(nextUser);
			setSessionResolved(true);
			resume();
		});
		browser?.addEventListener("online", resume);
		browser?.addEventListener("focus", resume);
		return () => {
			stop();
			browser?.removeEventListener("online", resume);
			browser?.removeEventListener("focus", resume);
		};
	}, []);

	// Coming back from Google, `onAuthStateChanged` can report "no user" before
	// the redirect credential has been exchanged. Waiting for both is what stops
	// the login screen flashing on the way in.
	//
	// But this gate holds the whole router, and on a bad connection Firebase's
	// resolver can sit on a 30-60 s network timeout — a signed-in user with a
	// session already in IndexedDB would stare at a splash. The cap gives that
	// up after `redirectGraceMs`: a credential that lands later still arrives
	// through `onAuthStateChanged`, which is the only path that can actually
	// sign anyone in.
	useEffect(() => {
		let live = true;
		const settle = () => {
			if (live) setRedirectResolved(true);
		};
		const grace = setTimeout(settle, redirectGraceMs);

		consumeRedirectResult()
			.catch((error) => {
				// Handled: the message below reaches the user through the login
				// screen's Snackbar. Warn rather than error so a working, explained
				// failure does not read as a crash in the console.
				console.warn("Google sign-in redirect failed:", error);
				if (live) setRedirectError(mapAuthError(error));
			})
			.finally(() => {
				clearTimeout(grace);
				settle();
			});

		return () => {
			live = false;
			clearTimeout(grace);
		};
	}, []);

	const dismissRedirectError = useCallback(() => setRedirectError(null), []);

	const signInWithGoogle = useCallback(async (idToken: string) => {
		await signInWithCredential(auth, GoogleAuthProvider.credential(idToken));
	}, []);

	const signOut = useCallback(
		(destination?: string, deletedUid?: string) =>
			new Promise<void>((resolve, reject) => {
				setCleanup({ resolve, reject, destination, deletedUid });
			}),
		[],
	);

	const loading = !sessionResolved || !redirectResolved;
	if (!loading) markLaunch("auth");

	const value = useMemo(
		() => ({
			user,
			loading,
			redirectError,
			dismissRedirectError,
			signInWithGoogle,
			signOut,
		}),
		[
			user,
			loading,
			redirectError,
			dismissRedirectError,
			signInWithGoogle,
			signOut,
		],
	);

	return (
		<AuthContext.Provider value={value}>
			{cleanupFailed && Platform.OS === "web" ? (
				<View
					style={{
						flex: 1,
						alignItems: "center",
						justifyContent: "center",
						gap: space.md,
						padding: space.md,
						backgroundColor: theme.colors.background,
					}}
				>
					<Text
						variant="bodyLarge"
						style={{ color: theme.colors.onSurface, textAlign: "center" }}
					>
						{t("error.signOutCleanup")}
					</Text>
					<Button
						mode="text"
						onPress={() => window.location.reload()}
						contentStyle={{ minHeight: touchTarget }}
					>
						{t("update.reload")}
					</Button>
				</View>
			) : cleanup ? (
				<SplashScreen />
			) : (
				children
			)}
		</AuthContext.Provider>
	);
}

export function useAuth() {
	const context = useContext(AuthContext);
	if (context === undefined) {
		throw new Error("useAuth must be used within an AuthProvider");
	}
	return context;
}
