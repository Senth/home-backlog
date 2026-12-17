import type { ConsoleMessage, Locator, Page } from "@playwright/test";
import enUS from "@/i18n/locales/en-US.json";
import svSE from "@/i18n/locales/sv-SE.json";

/**
 * A throwaway home, created and switched into — for a claim that needs a home
 * whose contents it controls, which the seeded `Huset` never is. The same
 * trade `overview.spec.ts` already accepts: a run killed mid-test leaves the
 * home behind.
 */
export async function createThrowawayHome(
	page: Page,
	homeName: string,
): Promise<void> {
	await page.goto("/homes");
	await page.getByRole("button", { name: enUS.homes.create }).click();
	await page.getByRole("textbox").first().fill(homeName);
	await page
		.getByRole("button", { name: enUS.homes.createAction, exact: true })
		.click();
	await page.waitForURL((url) => !url.pathname.endsWith("/homes"), {
		timeout: 60_000,
	});
}

/**
 * Deletes the throwaway home.
 *
 * Nothing here has to switch the browser back to Huset: every test in a
 * `writes` spec gets its own fresh context loaded from `playwright.config.ts`'s
 * own `storageState`, the one `auth.setup.ts` saved once with Huset active — a
 * home switched inside one test's own context never carries into the next.
 */
export async function deleteThrowawayHome(
	page: Page,
	homeName: string,
): Promise<void> {
	await page.goto("/homes");
	await page.getByRole("button", { name: `Manage ${homeName}` }).click();
	await page.waitForURL(/\/homes\/[^/]+$/);
	await page.getByRole("button", { name: enUS.manageHome.delete }).click();
	const dialog = page.getByTestId("delete-home-dialog");
	await dialog.getByRole("textbox").fill(homeName);
	await dialog
		.getByRole("button", { name: enUS.manageHome.deleteConfirm, exact: true })
		.click();
	await page.waitForURL("**/homes", { timeout: 30_000 });
}

/**
 * The signed-in routes the cross-cutting specs walk.
 *
 * Expo Router's `(app)` and `(tabs)` are groups, not path segments, so
 * `app/(app)/(tabs)/projects/index.tsx` is served at `/projects`. Parameterised
 * routes are reached by clicking rather than listed here, because their ids
 * come from `.emulator-seed` and hard-coding one would break the moment the
 * fixture is regenerated.
 */
export const ROUTES = [
	{ path: "/homes", ready: { text: "Huset" } },
	{ path: "/projects", ready: { text: "Renovera badrummet" } },
	{
		path: "/locations",
		ready: {
			keys: ["locations.emptyTitle", "locations.collapseAll"],
		},
	},
	{ path: "/maintenance", ready: { key: "screen.maintenance.empty" } },
	{ path: "/automations", ready: { text: "research agent" } },
	// Appended, never inserted: `ROUTES[0]` and `ROUTES[1]` are read as `/homes`
	// and the board by the specs that need those two by name.
	{ path: "/overview", ready: { key: "overview.ongoing.title" } },
] as const;

/**
 * Console output that is expected on every load and is not a finding.
 *
 * Deliberately short, and deliberately not a list of "known warnings" —
 * `CLAUDE.md` is explicit that the console is 0 errors and 0 warnings, and that
 * the exceptions are a closed list. Everything here is `info` or `log`: Expo's
 * dev runtime announcing itself, and `utils/dev-console.ts` announcing that it
 * is filtering. Nothing at warning level or above belongs in this array; if
 * something needs to be added at that level, it belongs in
 * `utils/dev-console.ts`'s docblock first, with a reason.
 */
const EXPECTED_PREFIXES = [
	"%cDownload the React DevTools",
	'Running application "main"',
	"[dev-console] Filtering known framework warnings",
	"[upload]",
];

const EXPECTED_ERRORS = [
	{
		text: "Failed to load resource: the server responded with a status of 400 (Bad Request)",
		url: /^(?:https:\/\/identitytoolkit\.googleapis\.com|http:\/\/localhost:\d+\/identitytoolkit\.googleapis\.com)\/v1\/accounts:lookup(?:\?|$)/,
	},
];

/**
 * The viewports the suite runs at, named rather than repeated as a literal.
 *
 * `phone` is the default and the device this app is used on. `desktop` exists
 * because everything above `compactBreakpoint` — the column border, the heading
 * weight and padding, the flexed column width, the smaller card title — has no
 * other gate: a style that only appears on a wide screen is judged once by eye
 * during review and then never again.
 *
 * Named so a spec can say which width it needs, and so the next desktop change
 * has somewhere to hang its checks. `playwright.config.ts` reads the first two
 * to build the viewport axis that crosses the locale one.
 *
 * `phoneZoomed` models a 390×844 phone at about 122% browser zoom, giving
 * a 320×690 CSS viewport at `denseBreakpoint`.
 */
export const VIEWPORTS = {
	phone: { width: 390, height: 844 },
	desktop: { width: 1920, height: 1080 },
	phoneZoomed: { width: 320, height: 690 },
} as const;

/**
 * A board column's box, by the `data-testid` `BoardColumn` puts on it.
 *
 * The column is the one box on the board that no visible string identifies —
 * its heading is not rendered below `compactBreakpoint`, and above it the
 * heading is a child rather than the box itself. The format is
 * `columnTestID(status)` in `components/board/BoardColumn.tsx`, written out here
 * rather than imported: importing a component into a Node test process pulls in
 * react-native, which is a build, not a test.
 */
export function columnSelector(status: string): string {
	return `[data-testid="board-column-${status}"]`;
}

/**
 * A board card's box, by the `data-testid` `BoardCard` puts on its `Card`.
 *
 * Same story as the column: the format is `cardTestID` in
 * `components/board/BoardCard.tsx`, written out here rather than imported.
 */
export function cardSelector(): string {
	return '[data-testid="board-card"]';
}

/** A route, plus the thing that proves its data has arrived. */
export type Route = (typeof ROUTES)[number];

type ConsoleRecording = {
	/** Console errors, uncaught page exceptions, and failed requests. */
	errors: () => string[];
	/** Console warnings. */
	warnings: () => string[];
	/** Everything captured, for a failure message worth reading. */
	all: () => string[];
};

/**
 * Records the console for the lifetime of a page.
 *
 * Attach before navigating: a listener added after `goto` misses the load, and
 * the load is where the interesting noise is.
 */
export function recordConsole(page: Page): ConsoleRecording {
	const errors: string[] = [];
	const warnings: string[] = [];
	const all: string[] = [];

	const expected = (message: ConsoleMessage) =>
		((message.type() === "info" || message.type() === "log") &&
			EXPECTED_PREFIXES.some((prefix) => message.text().startsWith(prefix))) ||
		(message.type() === "error" &&
			EXPECTED_ERRORS.some(
				({ text, url }) =>
					message.text() === text && url.test(message.location().url),
			));

	page.on("console", (message: ConsoleMessage) => {
		const text = message.text();
		all.push(`[${message.type()}] ${text}`);
		if (expected(message)) return;
		if (message.type() === "error") errors.push(text);
		if (message.type() === "warning") warnings.push(text);
	});

	// An uncaught exception never reaches `console`, and it is the single most
	// serious thing this recording can catch.
	page.on("pageerror", (error) => {
		const text = `uncaught: ${error.message}`;
		all.push(text);
		errors.push(text);
	});

	return {
		errors: () => [...errors],
		warnings: () => [...warnings],
		all: () => [...all],
	};
}

/**
 * Every translation key, flattened to the dotted form `t()` is called with.
 *
 * Used to prove no raw key is on screen. Matching against the real key list
 * rather than a shape like `/\w+(\.\w+)+/` is what keeps the check free of
 * false positives — an email address and a version number both look like a key
 * to a regular expression.
 */
export function translationKeys(
	source: Record<string, unknown> = enUS as Record<string, unknown>,
	prefix = "",
): string[] {
	return Object.entries(source).flatMap(([key, value]) => {
		const path = prefix ? `${prefix}.${key}` : key;
		return typeof value === "object" && value !== null
			? translationKeys(value as Record<string, unknown>, path)
			: [path];
	});
}

/**
 * Navigates and waits for the app to settle.
 *
 * The splash holds the router until auth resolves, so "the URL changed" is not
 * the same as "the screen is up". Each route names its own ready marker.
 */
export async function gotoAndSettle(page: Page, route: Route): Promise<void> {
	await page.goto(route.path);

	// Firestore's long-lived WebChannel cannot prove the page is ready.
	// Wait for data, not networkidle or the board's transient empty state.
	await readyLocator(page, route).first().waitFor({
		state: "visible",
		timeout: 30_000,
	});

	// Icon glyphs are the last thing to arrive, and they arrive silently.
	//
	// Paper draws every icon as a character in an icon font, so until that font
	// resolves there is no glyph in the tree to measure or to judge — which is
	// how an unnamed `role="img"` on the app bar's back arrow passed the axe
	// sweep on one route and failed it on the next, in the same run, for months.
	// A sweep that races the font reports whichever half of the app happened to
	// be finished, and a gate that can pass while the thing it guards is broken
	// is worse than no gate.
	await page.evaluate(() => document.fonts.ready);

	// The measurement and assertion sweeps below judge the app's own boxes.
	// See `stripDevToast` for what this removes.
	await stripDevToast(page);

	// Assert we are still where we asked to be.
	//
	// The tab routes live under an active home and bounce to `/homes` without
	// one, silently — which made an earlier version of this suite assert `/homes`
	// five times while reporting five different routes. A redirect is a real
	// result and may be worth testing, but it must never be mistaken for the
	// route that was asked for.
	const landed = new URL(page.url()).pathname;
	if (landed !== route.path) {
		throw new Error(
			`asked for ${route.path} and landed on ${landed} — the app redirected, so any assertion after this would be about the wrong screen`,
		);
	}
}

/**
 * Removes Expo's dev-only fast-refresh toast, if it is on screen.
 *
 * `expo`'s `DevLoadingView` slides a dark `.__expo_fast_refresh` bubble in from
 * the bottom-left whenever Metro pushes a refresh, and it can still be
 * animating when a measurement runs. It is bundler chrome, not the app: its
 * fill and border are not theme colors, and a sweep that catches it reports
 * a finding about the dev server, not the household's UI. Stripped at the
 * same point the sweeps consider the page settled.
 */
export async function stripDevToast(page: Page): Promise<void> {
	// Hidden, not removed: the bubble is inside the React tree, and detaching
	// it here leaves the next commit removing a node that is no longer a child
	// of its parent — the uncaught `removeChild` this file exists to keep out
	// of the console. `display: none` takes it out of every measurement and
	// every screenshot while leaving the ownership alone.
	await page.evaluate(() => {
		const toast = document.querySelector(".__expo_fast_refresh");
		if (toast) (toast as HTMLElement).style.display = "none";
	});
}

/**
 * A locator for the route's readiness marker, in whichever locale is running.
 *
 * A marker given as `text` is data — a home name, a seeded card — and reads the
 * same in both locales. A marker given as `key` is a translated string, and
 * rather than asking which locale this project runs under, both renderings are
 * accepted with `.or()`: either one proves the data arrived, which is all this
 * is for.
 *
 * `.or()` rather than a comma-joined selector string. Playwright reads
 * `"text=A, text=B"` as a single CSS selector list, so it matches nothing and
 * every wait burns its full 30-second timeout instead of failing loudly.
 */
function readyLocator(page: Page, route: Route): Locator {
	if ("text" in route.ready) return page.getByText(route.ready.text);

	if ("keys" in route.ready) {
		// A route whose data can arrive in two shapes names both: the location
		// tree waits for either the empty state or the tree's control row, so a
		// seed with places in it and one without are both settled states.
		const [first, second] = route.ready.keys;
		return keyText(page, first).or(keyText(page, second));
	}

	return keyText(page, route.ready.key);
}

function keyText(page: Page, key: string): Locator {
	return page
		.getByText(String(translate(enUS, key)))
		.or(page.getByText(String(translate(svSE, key))));
}

function translate(source: unknown, key: string): unknown {
	return key
		.split(".")
		.reduce<unknown>(
			(value, part) =>
				typeof value === "object" && value !== null
					? (value as Record<string, unknown>)[part]
					: undefined,
			source,
		);
}

/**
 * Opens a Paper `Menu` from its anchor and clicks one of its items, retrying
 * the whole open if the item never shows up.
 *
 * Discovered by #102's phase-6 pass, the first e2e claims ever to click into
 * `CardMenu` or the app-bar menus: Paper's `Menu` has a race under a
 * Playwright-synthetic click; on some fraction of opens it
 * closes again before the item locator resolves, the same click that opened
 * it apparently read as the "close on outside click" that dismisses it.
 * A real tap, spread across a touchstart and a touchend with a person's
 * reaction time between them, is not the same event Playwright fires. Retried
 * here rather than in the component: this is the automation working around a
 * timing quirk in a dependency, not a product bug — see `CLAUDE.md` on
 * fixing pre-existing issues, which this is not one of.
 */
export async function clickMenuItem(
	page: Page,
	anchor: Locator,
	itemName: string | RegExp,
	attempts = 4,
): Promise<void> {
	// A settle window before the first attempt, not a marker-based wait, because
	// there is no on-screen marker for what it is waiting out: a click on a
	// freshly-navigated screen was seen opening the menu and having it close
	// again within the same tick, every time, for up to ~2s after the screen's
	// own readiness marker (a title, a card) was already on screen — something in
	// that screen's own listeners was still resolving a further snapshot
	// underneath it. A card made by `CardMenu` (already open before this helper
	// existed) never showed it; a card reached by a hard navigation into its own
	// board or details always did.
	//
	// The retry loop below does *not* subsume this. Removing the wait and leaving
	// the retries was tried: 12 tests failed across `details`, `invite` and
	// `offline`, and because the projects share one emulator, the half-finished
	// state they left behind failed tests that had nothing to do with menus.
	//
	// ponytail: a fixed wait standing in for a marker nobody could find. Replace
	// it the day a screen exposes one for "my listeners have stopped arriving".
	await page.waitForTimeout(2_500);

	for (let attempt = 1; attempt <= attempts; attempt++) {
		await anchor.click();
		try {
			await page
				.getByRole("menuitem", { name: itemName })
				.click({ timeout: 4_000 });
			return;
		} catch (reason) {
			if (attempt === attempts) throw reason;
		}
	}
}

export async function openBoardFilter(
	page: Page,
	strings: typeof enUS,
): Promise<Locator> {
	const header = page.getByTestId("app-header").filter({ visible: true });
	const filter = header.getByRole("button", {
		name: strings.board.filter.title,
		exact: true,
	});
	const overflow = header.getByRole("button", {
		name: strings.common.moreActions,
		exact: true,
	});
	await filter.or(overflow).first().waitFor();
	if (await filter.isVisible()) {
		await filter.click();
		return filter;
	}
	await clickMenuItem(page, overflow, strings.board.filter.title);
	return overflow;
}
