/**
 * The framework warnings this app cannot fix, silenced in development only.
 *
 * One warning fires without any code in this repository causing it: an
 * `Animated` config with `useNativeDriver: true` on the web, where
 * `react-native-paper` hands `react-native-web` a config the web cannot honor.
 * `react-native-web` used to warn about three more — a `pointerEvents` prop, a
 * `shadow*` style and a rendered `TouchableWithoutFeedback` — but 0.21.4
 * removed all three deprecation warnings at the source, so their entries went
 * with them; the ones below are the remainder.
 *
 * It is pinned to the current versions in the sense that matters —
 * `react-native-web` is at its latest release and `react-native-paper`'s latest
 * still passes it, so there is no bump that clears it and no change here that
 * avoids it short of not using Paper.
 *
 * They matter because the review gate treats the console as a
 * gate. A console that is never quiet teaches the next reviewer, human or agent,
 * to read past it — which is exactly how a real error gets waved through. The
 * gate is 0 errors and 0 warnings. Chrome's `net::ERR_INTERNET_DISCONNECTED`
 * is unreachable from JavaScript. Firestore's Listen transport warning and
 * unavailable-backend error are suppressed only when the browser is offline.
 *
 * The obvious danger of a filter is that it hides a real warning that happens to
 * match, so the matching is deliberately narrow:
 *
 * - **`console.warn`** for the framework warnings; one **`console.error`**
 *   exception for Firestore, installed after Expo's LogBox.
 * - **Specific messages**, including the Firestore source and error code.
 * - **Development only.** `__DEV__` is false in an `expo export` bundle, so a
 *   production build never patches `console` at all.
 *
 * The match stops short of each message's trailing advice ("run `bundle exec pod
 * install`", "Use `boxShadow`") on purpose: that tail is the part a framework
 * release rewords, and a filter that fails *open* — noise returns, somebody
 * re-triages it — is the right failure. A filter that fails closed goes on
 * swallowing whatever the message became.
 */

import { Platform } from "react-native";
import { isOnline } from "@/hooks/use-online-status";

type KnownWarning = {
	/** Stable name for the summary line and the tests. */
	id: string;
	prefix: string;
	exact?: true;
	/** Why it cannot be fixed here rather than filtered. */
	why: string;
	/**
	 * Filtered on the web only, because off the web the same words are a real
	 * diagnostic rather than a deprecation.
	 */
	webOnly?: true;
};

export const KNOWN_FRAMEWORK_WARNINGS: readonly KnownWarning[] = [
	{
		id: "useNativeDriver",
		prefix:
			"Animated: `useNativeDriver` is not supported because the native animated module is missing",
		why: "There is no native animated module on the web. Permanent, not pending.",
		// Web only, and the distinction matters. This message is `react-native`'s
		// own `NativeAnimatedHelper`, not a `react-native-web` deprecation, and on
		// iOS or Android it means the native module is *genuinely* missing — its
		// own advice is to run `pod install`. Filtering it there would pre-install
		// a blind spot in the one line that explains a broken autolink, on the
		// native builds this project has not done yet.
		webOnly: true,
	},
	{
		id: "reducedMotion",
		prefix:
			"[Reanimated] Reduced motion setting is enabled on this device. This warning is visible only in the development mode. Some animations will be disabled by default. You can override the behavior for individual animations, see https://docs.swmansion.com/react-native-reanimated/docs/guides/troubleshooting#reduced-motion-setting-is-enabled-on-this-device.",
		exact: true,
		why: "Reanimated reports a user preference at import time, before its logger can be configured.",
	},
];

/**
 * The warnings filtered on this platform.
 *
 * Takes the platform rather than reading it, so the native behavior is
 * reachable from a test running under jest-expo's web-ish environment.
 */
export function activeWarnings(
	platform: string = Platform.OS,
): readonly KnownWarning[] {
	return KNOWN_FRAMEWORK_WARNINGS.filter(
		(known) => !known.webOnly || platform === "web",
	);
}

/**
 * Whether a `console.warn` call is one of the known framework warnings.
 *
 * Exported for the tests, and because the predicate is the whole risk: it is
 * the only thing standing between "three lines of known noise" and "a warning
 * this app needed to see".
 */
export function isKnownFrameworkWarning(
	args: readonly unknown[],
	warnings: readonly KnownWarning[] = activeWarnings(),
): boolean {
	const [first] = args;
	if (typeof first !== "string") return false;
	return warnings.some((known) =>
		known.exact
			? args.length === 1 && first === known.prefix
			: first.startsWith(known.prefix),
	);
}

/**
 * A console whose `warn` this module has already replaced.
 *
 * Fast Refresh re-runs module scope, and a second install would wrap the first
 * wrapper — harmless in behavior, but it makes `restore` a lie and the stack a
 * ladder. The marker rides on the function so it survives a module reload,
 * which a module-scoped boolean would not.
 */
const PATCHED = Symbol.for("home-backlog.dev-console.patched");

type PatchedLog = Console["warn"] & { [PATCHED]?: true };

const firestoreSource =
	/^\[\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z\] {2}@firebase\/firestore:$/;
const webChannel = /^Firestore \(\d+\.\d+\.\d+\): WebChannelConnection$/;
const offlineListenWarning =
	/^RPC 'Listen' stream 0x[\da-f]+ transport errored\. Name:$/;
const offlineBackendError =
	/^Firestore \(\d+\.\d+\.\d+\): Could not reach Cloud Firestore backend\. Connection failed 1 times\. Most recent error: FirebaseError: \[code=unavailable\]: The operation could not be completed\nThis typically indicates that your device does not have a healthy Internet connection at the moment\. The client will operate in offline mode until it is able to successfully connect to the backend\.$/;

function isOfflineFirestoreMessage(
	source: unknown,
	message: unknown,
	pattern: RegExp,
): boolean {
	return (
		typeof source === "string" &&
		typeof message === "string" &&
		firestoreSource.test(source) &&
		pattern.test(message) &&
		!isOnline()
	);
}

export function installOfflineFirestoreErrorFilter(
	target: Console = console,
): () => void {
	if (!__DEV__ || Platform.OS !== "web") return () => {};
	const original = target.error as PatchedLog;
	if (original[PATCHED]) return () => {};

	const filtered: PatchedLog = (...args: unknown[]) => {
		if (
			args.length === 2 &&
			isOfflineFirestoreMessage(args[0], args[1], offlineBackendError)
		)
			return;
		original.apply(target, args);
	};
	filtered[PATCHED] = true;
	target.error = filtered;
	return () => {
		target.error = original;
	};
}

/**
 * Replace `console.warn` so the known framework warnings do not reach it.
 *
 * The first one that is actually suppressed logs a single line naming the
 * filter, so the console says that it is filtered rather than simply being
 * quiet — a reviewer who finds three warnings missing should be able to find out
 * why from the console itself. That line goes out at *info* level on purpose:
 * the review gate counts errors and warnings, and a filter that leaves a warning
 * behind has only traded one for three.
 *
 * `warnings` defaults to what this platform filters; the tests pass it
 * explicitly so they do not depend on the `Platform.OS` the runner reports.
 *
 * Returns a function that puts the original `console.warn` back. Nothing in the
 * app calls it; the tests do.
 */
export function installDevConsoleFilter(
	target: Console = console,
	warnings: readonly KnownWarning[] = activeWarnings(),
): () => void {
	if (!__DEV__) return () => {};

	const original = target.warn as PatchedLog;
	if (original[PATCHED]) return () => {};

	let announced = false;

	const filtered: PatchedLog = (...args: unknown[]) => {
		if (
			args.length === 6 &&
			typeof args[2] === "string" &&
			offlineListenWarning.test(args[2]) &&
			args[3] === undefined &&
			args[4] === "Message:" &&
			args[5] === undefined &&
			isOfflineFirestoreMessage(args[0], args[1], webChannel)
		)
			return;
		if (isKnownFrameworkWarning(args, warnings)) {
			if (!announced) {
				announced = true;
				const ids = warnings.map((known) => known.id).join(", ");
				const line = `[dev-console] Filtering known framework warnings (${ids}). See utils/dev-console.ts.`;
				// `info` where there is one, so the announcement does not itself
				// count against the console gate. A console without `info` is not
				// worth losing the line over.
				if (typeof target.info === "function") target.info(line);
				else original.call(target, line);
			}
			return;
		}
		original.apply(target, args);
	};
	filtered[PATCHED] = true;

	target.warn = filtered;
	return () => {
		target.warn = original;
	};
}

/**
 * Installed on import, not from a function call somewhere in `app/`.
 *
 * A module's imports are all evaluated before the first statement of its body,
 * so a call anywhere in `app/` runs *after* the router, its dependencies and
 * whatever they touch — and framework warnings fire in there, before the
 * root layout is ever reached. `index.ts` imports this module and then
 * `expo-router/entry`, which is the only ordering that catches it, and this is
 * why `package.json`'s `main` is a file in this repository.
 *
 * `installDevConsoleFilter` is a no-op unless `__DEV__`, so a production bundle
 * evaluates this line and changes nothing.
 *
 * Exported because the tests need the real `console` back: importing this module
 * is what patches it, and a test file that then warns for real would be filtered
 * by the thing it is testing.
 */
export const restoreGlobalConsole = installDevConsoleFilter();
