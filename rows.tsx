import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import {
	ChevronLeftIcon,
	ChevronRightIcon,
	createPortal,
	DeleteIcon,
	EditIcon,
	type Held,
	RefreshIcon,
	UndoIcon,
	useAction,
} from "@earendil-works/pi-roam/v1/web";
import { memo, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { columnOf, type Spot, spotOf } from "./anchor.ts";
import type { Branches, Unfinished } from "./contract.ts";
import type { treeOf } from "./tree.ts";
import styles from "./web.module.css";

type Row = { entry: number; kind: "own" | "other" | "answer"; root: HTMLElement };
// Roam 的回答用时间戳作行键，流式回答提交后才有稳定的 entry 锚点。只找主输入框同栏的行。
function useRows(dock: Element | null) {
	const [rows, setRows] = useState<Row[]>([]);
	useLayoutEffect(() => {
		const column = columnOf(dock);
		if (!column) return;
		const sync = () => {
			const scroller = column.querySelector("[data-transcript-scroller]");
			const next: Row[] = [];
			for (const row of scroller?.querySelectorAll<HTMLElement>('[data-row-key][data-scroll-anchor^="entry:"]') ??
				[]) {
				const entry = Number(row.dataset.scrollAnchor?.slice(6));
				if (!Number.isSafeInteger(entry) || entry < 1) continue;
				const user = row.querySelector<HTMLElement>('[data-transcript-user="own"],[data-transcript-user="person"]');
				if (user && !user.querySelector("[data-transcript-drawn]")) {
					next.push({ kind: user.dataset.transcriptUser === "own" ? "own" : "other", root: row, entry });
				} else {
					const actions = row.querySelector<HTMLElement>(
						'[data-transcript-answer="final"] [data-transcript-answer-foot] > div:first-child',
					);
					if (actions) next.push({ kind: "answer", root: actions, entry });
				}
			}
			setRows((old) =>
				old.length === next.length &&
				next.every(
					(item, i) => item.kind === old[i]?.kind && item.root === old[i]?.root && item.entry === old[i]?.entry,
				)
					? old
					: next,
			);
		};
		sync();
		const selector = "[data-transcript-scroller],[data-transcript-user],[data-transcript-answer-foot]";
		const relevant = (node: Node) =>
			node instanceof Element && (node.matches(selector) || node.querySelector(selector));
		const observer = new MutationObserver((records) => {
			if (
				records.some(
					(r) =>
						r.type === "attributes" ||
						Array.from(r.addedNodes).some(relevant) ||
						Array.from(r.removedNodes).some(relevant),
				)
			)
				sync();
		});
		observer.observe(column, {
			childList: true,
			subtree: true,
			attributeFilter: ["data-scroll-anchor", "data-transcript-user"],
		});
		return () => observer.disconnect();
	}, [dock]);
	return rows;
}

type Props = {
	dock: Element | null;
	api: NonNullable<Held<typeof Branches>["can"]["configure"]>;
	tree: ReturnType<typeof treeOf>;
	busy: boolean;
	open: (entry: number, kind: "edit" | "recall" | "actions") => void;
	visit: (key: ConversationKey, spot?: Spot) => void;
	regenerate: (entry: number) => void;
	failed: Unfinished | undefined;
	retry: (failed: Unfinished) => void;
	remove: (entry: number) => void;
	editing?: { entry: number; editor: ReactNode } | undefined;
};

// 历史分页可能只加载到一半，屏幕上最近的一条消息不一定是触发这次回答的问题。
function useTargets(rows: Row[], api: Props["api"]) {
	const { overlap } = useAction(api);
	const [known, setKnown] = useState(new Map<number, boolean>());
	useEffect(() => {
		const entries = rows
			.filter((r) => r.kind === "answer" && !known.has(r.entry))
			.slice(0, 64)
			.map((r) => r.entry);
		if (!entries.length) return;
		let ignore = false;
		void overlap((ctx) => api.targets({ entries }, ctx)).then((result) => {
			if (ignore || result.kind !== "done") return;
			const allowed = new Set(result.value);
			const next = new Map(known);
			for (const entry of entries) next.set(entry, allowed.has(entry));
			setKnown(next);
		});
		return () => {
			ignore = true;
		};
	}, [api, known, overlap, rows]);
	return known;
}

// 每行独立跟踪手势，长按期间其他行的增删不能中断计时。
function LongPress({ root, entry, busy, open }: Pick<Row, "root" | "entry"> & Pick<Props, "busy" | "open">) {
	const latest = useRef({ open, busy });
	useLayoutEffect(() => {
		latest.current = { open, busy };
	});
	useLayoutEffect(() => {
		let touch: PointerEvent | undefined;
		let timer: ReturnType<typeof setTimeout>;
		const clear = () => {
			clearTimeout(timer);
			touch = undefined;
		};
		const down = (event: PointerEvent) => {
			clear();
			if (
				latest.current.busy ||
				event.pointerType !== "touch" ||
				!event.isPrimary ||
				!(event.target instanceof Element) ||
				!event.target.closest('[data-transcript-user="own"]') ||
				event.target.closest("a,button,[role=button]")
			)
				return;
			touch = event;
			timer = setTimeout(() => !latest.current.busy && latest.current.open(entry, "actions"), 500);
		};
		const move = (event: PointerEvent) => {
			if (touch && Math.hypot(event.clientX - touch.clientX, event.clientY - touch.clientY) > 10) clear();
		};
		const menu = (event: Event) => {
			if (touch) event.preventDefault();
		};
		root.addEventListener("pointerdown", down);
		root.addEventListener("pointermove", move);
		root.addEventListener("pointercancel", clear);
		root.addEventListener("pointerup", clear);
		root.addEventListener("contextmenu", menu);
		return () => {
			clear();
			root.removeEventListener("pointerdown", down);
			root.removeEventListener("pointermove", move);
			root.removeEventListener("pointercancel", clear);
			root.removeEventListener("pointerup", clear);
			root.removeEventListener("contextmenu", menu);
		};
	}, [root, entry]);
	return null;
}

// 回到末尾时 Roam 会卸载很早的行。移动同一个容器，避免丢掉正在修改的正文、附件和撤销记录。
function Inline({ target, children }: { target: Element; children: ReactNode }) {
	const [container] = useState(() => document.createElement("div"));
	useLayoutEffect(() => {
		container.className = styles.inline;
		target.append(container);
		return () => container.remove();
	}, [container, target]);
	return createPortal(children, container);
}

export const Rows = memo(function Rows({
	dock,
	api,
	tree,
	busy,
	open,
	visit,
	regenerate,
	failed,
	retry: resume,
	remove,
	editing,
}: Props) {
	const rows = useRows(dock);
	const known = useTargets(rows, api);
	return (
		<>
			{rows.map(({ root, entry, kind }) => {
				const version = tree.versions.get(entry);
				const own = kind === "own";
				const answer = kind === "answer";
				const retry = answer && known.get(entry);
				if ((!own && !version && !retry) || editing?.entry === entry) return null;
				const previous = version?.group[version.index - 1];
				const next = version?.group[version.index + 1];
				return createPortal(
					<div
						className={styles.tools}
						data-branch-actions={answer ? undefined : entry}
						data-branch-answer={answer ? entry : undefined}
						data-branch-other={kind === "other" ? "" : undefined}
					>
						{own && failed?.entry === entry && (
							<>
								{failed.tools && <span data-branch-retry-note="">保留工具结果，可能再次调用工具</span>}
								<button
									type="button"
									className={styles.retry}
									title="在原处继续这次提问，不新建分支"
									disabled={busy}
									data-branch-retry=""
									onClick={() => resume(failed)}
								>
									<RefreshIcon />
									重试
								</button>
							</>
						)}
						{retry && (
							<button
								type="button"
								title="重新生成"
								aria-label="重新生成"
								disabled={busy}
								data-branch-regenerate=""
								onClick={() => regenerate(entry)}
							>
								<RefreshIcon />
							</button>
						)}
						{version && (
							<span className={styles.versions} title={answer ? "回答版本" : "消息版本"} data-branch-versions="">
								<button
									type="button"
									title="上一个版本"
									aria-label="上一个版本"
									disabled={busy || !previous}
									data-branch-prev=""
									onClick={(e) => previous && visit(previous.key, spotOf(e.currentTarget, previous.entry))}
								>
									<ChevronLeftIcon />
								</button>
								<span>
									{version.index + 1} / {version.group.length}
								</span>
								<button
									type="button"
									title="下一个版本"
									aria-label="下一个版本"
									disabled={busy || !next}
									data-branch-next=""
									onClick={(e) => next && visit(next.key, spotOf(e.currentTarget, next.entry))}
								>
									<ChevronRightIcon />
								</button>
							</span>
						)}
						{own && (
							<>
								<LongPress {...{ root, entry, busy, open }} />
								<button
									type="button"
									aria-label="编辑消息"
									title="编辑消息"
									data-branch-edit=""
									disabled={busy}
									onClick={() => open(entry, "edit")}
								>
									<EditIcon />
								</button>
								<button
									type="button"
									aria-label="撤回消息"
									title="撤回消息"
									data-branch-recall=""
									disabled={busy}
									onClick={() => open(entry, "recall")}
								>
									<UndoIcon />
								</button>
							</>
						)}
						{(own || retry) && (
							<button
								type="button"
								title="从这里删除"
								aria-label="从这里删除"
								data-branch-remove=""
								disabled={busy}
								onClick={() => remove(entry)}
							>
								<DeleteIcon />
							</button>
						)}
					</div>,
					root,
					String(entry),
				);
			})}
			{editing && dock && (
				<Inline
					key={editing.entry}
					target={rows.find((r) => r.entry === editing.entry && r.kind === "own")?.root ?? dock}
				>
					{editing.editor}
				</Inline>
			)}
		</>
	);
});
