import { renderRouter, screen, testRouter } from "expo-router/testing-library";
import type { ReactNode } from "react";
import { Text } from "react-native";
import AccountLayout from "@/app/(account)/_layout";
import AppLayout from "@/app/(app)/_layout";
import { useOutbox } from "@/contexts/OutboxContext";

jest.mock("@/contexts/AuthContext", () => ({
	useAuth: () => ({ user: { uid: "marcus" } }),
}));
jest.mock("@/contexts/OutboxContext", () => {
	const { createContext, createElement, useContext } =
		require("react") as typeof import("react");
	const Outbox = createContext(false);
	return {
		OutboxProvider: ({ children }: { children: ReactNode }) =>
			createElement(Outbox.Provider, { value: true }, children),
		useOutbox: () => {
			if (!useContext(Outbox))
				throw new Error("useOutbox must be used within an OutboxProvider");
		},
	};
});
jest.mock("@/contexts/UploadQueueContext", () => ({
	UploadQueueProvider: ({ children }: { children: ReactNode }) => children,
}));
jest.mock("@/contexts/DashboardCardsContext", () => ({
	DashboardCardsProvider: ({ children }: { children: ReactNode }) => children,
}));
jest.mock("@/utils/launch-timing", () => ({ markLaunch: jest.fn() }));

function Board() {
	useOutbox();
	return <Text>Board</Text>;
}

it("opens account deletion from a stack of board screens without rendering them outside the outbox", async () => {
	await renderRouter(
		{
			"(app)/_layout": AppLayout,
			"(app)/overview": Board,
			"(app)/homes": Board,
			"(account)/_layout": AccountLayout,
			"(account)/account/delete": () => <Text>Delete account</Text>,
		},
		{ initialUrl: "/overview" },
	);
	await testRouter.push("/homes");
	await testRouter.replace("/account/delete");

	expect(screen.getByText("Delete account")).toBeTruthy();
	expect(screen.queryByText("Board")).toBeNull();
});
