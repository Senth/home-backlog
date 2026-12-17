import { useCallback, useEffect, useRef, useState } from "react";
import { isOnline, useOnlineStatus } from "@/hooks/use-online-status";
import { callableReason } from "@/utils/callable-reason";

export type CountedAction<T> =
	| { status: "counting" }
	| { status: "ready"; count: T; changed: boolean }
	| { status: "working"; count: T }
	| { status: "offline" }
	| { status: "failed"; reason: string };

type CallableFailure = { code?: string; message?: string; details?: unknown };

/**
 * A server action that is counted before it runs: a dry run on open, the count
 * passed back on confirm. The server refuses with `count-changed` and the new
 * count when it moved in between. `onDone(true)` follows a success response, or a
 * `permission-denied` that `finished` proves on the server went through;
 * `onDone(false)` follows one the caller can no longer read, which proves nothing.
 */
export function useCountedAction<T>({
	visible,
	count,
	run,
	finished,
	onDone,
}: {
	visible: boolean;
	count: () => Promise<T>;
	run: (count: T) => Promise<void>;
	finished: () => Promise<"left" | "member" | "unreadable">;
	onDone: (confirmed: boolean) => void;
}) {
	const [state, setState] = useState<CountedAction<T>>({ status: "counting" });
	const latest = useRef({ count, run, finished, onDone });
	latest.current = { count, run, finished, onDone };
	const generation = useRef(0);

	const refused = useCallback(
		(reason: CallableFailure, step: "count" | "run", mine: number) => {
			const fail = () => {
				if (generation.current === mine) setState(failure(reason, step));
			};
			if (reason?.code !== "functions/permission-denied") return fail();
			latest.current.finished().then((outcome) => {
				if (generation.current !== mine) return;
				if (outcome === "member") fail();
				else latest.current.onDone(outcome === "left");
			}, fail);
		},
		[],
	);

	const start = useCallback(() => {
		const mine = ++generation.current;
		if (!isOnline()) {
			setState({ status: "offline" });
			return;
		}
		setState({ status: "counting" });
		latest.current
			.count()
			.then((next) => {
				if (generation.current === mine)
					setState({ status: "ready", count: next, changed: false });
			})
			.catch((reason: CallableFailure) => refused(reason, "count", mine));
	}, [refused]);

	useEffect(() => {
		if (!visible) {
			setState({ status: "counting" });
			return;
		}
		start();
		return () => {
			generation.current++;
		};
	}, [visible, start]);

	const online = useOnlineStatus();
	const offline = state.status === "offline";
	useEffect(() => {
		if (visible && online && offline) start();
	}, [visible, online, offline, start]);

	const confirm = () => {
		if (state.status !== "ready") return;
		if (!isOnline()) {
			setState({ status: "offline" });
			return;
		}
		const mine = generation.current;
		setState({ status: "working", count: state.count });
		latest.current
			.run(state.count)
			.then(() => latest.current.onDone(true))
			.catch((reason: CallableFailure) => {
				if (
					generation.current === mine &&
					callableReason(reason) === "count-changed" &&
					reason.details
				)
					setState({
						status: "ready",
						count: reason.details as T,
						changed: true,
					});
				else refused(reason, "run", mine);
			});
	};

	return { state, confirm, retry: start };
}

function failure<T>(
	reason: CallableFailure,
	step: "count" | "run",
): CountedAction<T> {
	if (!isOnline()) return { status: "offline" };
	return { status: "failed", reason: callableReason(reason) || step };
}
