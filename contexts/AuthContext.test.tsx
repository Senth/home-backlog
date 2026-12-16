import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { onAuthStateChanged } from "firebase/auth";
import { useEffect } from "react";
import { Platform, Text } from "react-native";
import { AuthProvider, useAuth } from "@/contexts/AuthContext";
import { resumeAccountDeletion } from "@/data/account";
import { clearDeviceData } from "@/data/device-data";

jest.mock("firebase/auth", () => ({
	onAuthStateChanged: jest.fn(() => jest.fn()),
}));
jest.mock("@/config/firebase", () => ({ auth: {} }));
jest.mock("@/auth/redirect", () => ({
	consumeRedirectResult: () => Promise.resolve(null),
}));
jest.mock("@/data/device-data", () => ({ clearDeviceData: jest.fn() }));
jest.mock("@/data/account", () => ({
	resumeAccountDeletion: jest.fn(async () => {}),
}));
jest.mock("@/utils/launch-timing", () => ({ markLaunch: jest.fn() }));
jest.mock("@/components/ui/SplashScreen", () => ({
	SplashScreen: () => null,
}));
jest.mock("react-i18next", () => ({
	useTranslation: () => ({ t: (key: string) => key }),
}));

const unsubscribe = jest.fn();
let result: Promise<void>;

function Session() {
	const { signOut } = useAuth();
	useEffect(() => unsubscribe, []);
	return (
		<Text
			onPress={() => {
				result = signOut();
			}}
		>
			Sign out
		</Text>
	);
}

it("unmounts session listeners before clearing storage and restores children after a failure", async () => {
	let fail: (reason: Error) => void = () => {};
	jest.mocked(clearDeviceData).mockImplementation(() => {
		expect(unsubscribe).toHaveBeenCalledTimes(1);
		return new Promise<void>((_resolve, reject) => {
			fail = reject;
		});
	});
	await render(
		<AuthProvider>
			<Session />
		</AuthProvider>,
	);
	await fireEvent.press(screen.getByText("Sign out"));
	expect(clearDeviceData).toHaveBeenCalledTimes(1);
	expect(screen.queryByText("Sign out")).toBeNull();
	const failure = new Error("storage unavailable");
	await act(async () => {
		fail(failure);
		await expect(result).rejects.toBe(failure);
	});
	expect(screen.getByText("Sign out")).toBeTruthy();
});

it("keeps session unmounted after web cache rejection and offers visible reload recovery", async () => {
	const os = Platform.OS;
	Object.defineProperty(Platform, "OS", { configurable: true, value: "web" });
	const reload = jest.fn();
	const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
	Object.defineProperty(globalThis, "window", {
		configurable: true,
		value: Object.assign(new EventTarget(), { location: { reload } }),
	});
	try {
		let fail: (error: Error) => void = () => {};
		jest.mocked(clearDeviceData).mockImplementationOnce(
			() =>
				new Promise<void>((_resolve, reject) => {
					fail = reject;
				}),
		);
		await render(
			<AuthProvider>
				<Session />
			</AuthProvider>,
		);
		await fireEvent.press(screen.getByText("Sign out"));
		await act(async () => {
			fail(new Error("cache failed after terminate"));
			await expect(result).rejects.toThrow("cache failed after terminate");
		});
		expect(screen.queryByText("Sign out")).toBeNull();
		expect(screen.getByText("error.signOutCleanup")).toBeTruthy();
		await fireEvent.press(screen.getByText("update.reload"));
		expect(reload).toHaveBeenCalledTimes(1);
		expect(screen.queryByText("Sign out")).toBeNull();
	} finally {
		Object.defineProperty(Platform, "OS", { configurable: true, value: os });
		if (originalWindow)
			Object.defineProperty(globalThis, "window", originalWindow);
		else Reflect.deleteProperty(globalThis, "window");
	}
});

it("resumes confirmed account cleanup on web even after Firebase drops the session", async () => {
	jest.replaceProperty(Platform, "OS", "web");
	const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
	Object.defineProperty(globalThis, "window", {
		configurable: true,
		value: new EventTarget(),
	});
	try {
		jest
			.mocked(onAuthStateChanged)
			.mockImplementationOnce((_auth, callback) => {
				if (typeof callback === "function") callback(null);
				return jest.fn();
			});
		await render(
			<AuthProvider>
				<Session />
			</AuthProvider>,
		);
		expect(resumeAccountDeletion).toHaveBeenCalledTimes(1);
	} finally {
		if (originalWindow)
			Object.defineProperty(globalThis, "window", originalWindow);
		else Reflect.deleteProperty(globalThis, "window");
		jest.restoreAllMocks();
	}
});
