import { useCallback, useEffect, useRef, useState } from "react";
import { isOnline } from "@/hooks/use-online-status";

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
 * count when it moved in between, and with `permission-denied` when an earlier
 * attempt already finished — which is done, not failed.
 */
export function useCountedAction<T>({
	visible,
	count,
	run,
	onDone,
}: {
	visible: boolean;
	count: () => Promise<T>;
	run: (count: T) => Promise<void>;
	onDone: () => void;
}) {
	const [state, setState] = useState<CountedAction<T>>({ status: "counting" });
	const latest = useRef({ count, run, onDone });
	latest.current = { count, run, onDone };
	const generation = useRef(0);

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
			.catch((reason: CallableFailure) => {
				if (generation.current === mine) setState(failure(reason, "count"));
			});
	}, []);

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
			.then(() => latest.current.onDone())
			.catch((reason: CallableFailure) => {
				if (reason?.code === "functions/permission-denied") {
					latest.current.onDone();
					return;
				}
				if (generation.current !== mine) return;
				if (reason?.message === "count-changed" && reason.details)
					setState({
						status: "ready",
						count: reason.details as T,
						changed: true,
					});
				else setState(failure(reason, "run"));
			});
	};

	return { state, confirm, retry: start };
}

function failure<T>(
	reason: CallableFailure,
	step: "count" | "run",
): CountedAction<T> {
	if (!isOnline()) return { status: "offline" };
	return {
		status: "failed",
		reason:
			reason?.code === "functions/failed-precondition" && reason.message
				? reason.message
				: step,
	};
}
