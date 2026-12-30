import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { ChevronLeftIcon, ChevronRightIcon, createPortal, EditIcon, UndoIcon } from "@earendil-works/pi-roam/v1/web";
import { memo, useLayoutEffect, useState } from "react";
import type { treeOf } from "./tree.ts";
import styles from "./web.module.css";

type Row = { entry: number; own: boolean; root: HTMLElement };
// Roam 1.12 的已发送消息没有操作插槽。只查当前输入框同栏的消息；不匹配时不跨栏寻找。
function useRows(anchor: HTMLElement | null) {
	const [rows, setRows] = useState<Row[]>([]);
	useLayoutEffect(() => {
		const dock = anchor?.closest("[data-main-foot]");
		const column = dock?.parentElement?.parentElement?.parentElement;
		if (!column) return;
		const sync = () => {
			const scroller = column.querySelector("[data-transcript-scroller]");
			const next: Row[] = [];
			for (const root of scroller?.querySelectorAll<HTMLElement>(
				'[data-transcript-user="own"],[data-transcript-user="person"]',
			) ?? []) {
				const row = root.closest<HTMLElement>("[data-row-key]");
				const match = /^e:(\d+)$/.exec(row?.getAttribute("data-row-key") ?? "");
				if (!row || !match || root.querySelector("[data-transcript-drawn]")) continue;
				next.push({ own: root.dataset.transcriptUser === "own", root: row, entry: Number(match[1]) });
			}
			setRows((old) =>
				old.length === next.length &&
				next.every(
					(item, i) => item.own === old[i]?.own && item.root === old[i]?.root && item.entry === old[i]?.entry,
				)
					? old
					: next,
			);
		};
		sync();
		// 忽略流式文本、工具输出及插件自己挂载的按钮。历史分页和发送都会更换行。
		const selector = "[data-transcript-scroller],[data-transcript-user]";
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
			attributeFilter: ["data-row-key", "data-transcript-user"],
		});
		return () => observer.disconnect();
	}, [anchor]);
	return rows;
}

type Props = {
	anchor: HTMLElement | null;
	tree: ReturnType<typeof treeOf>;
	busy: boolean;
	open: (entry: number, kind: "edit" | "recall") => void;
	visit: (key: ConversationKey) => void;
};
export const Rows = memo(function Rows({ anchor, tree, busy, open, visit }: Props) {
	const rows = useRows(anchor);
	return rows.map(({ root, entry, own }) => {
		const version = tree.versions.get(entry);
		if (!own && !version) return null;
		const previous = version?.group[version.index - 1];
		const next = version?.group[version.index + 1];
		return createPortal(
			<div className={styles.tools} data-branch-actions={entry} data-branch-other={own ? undefined : ""}>
				{version && (
					<span className={styles.versions}>
						<button
							type="button"
							title="上一个版本"
							aria-label="上一个版本"
							disabled={busy || !previous}
							data-branch-prev=""
							onClick={() => previous && visit(previous.key)}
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
							onClick={() => next && visit(next.key)}
						>
							<ChevronRightIcon />
						</button>
					</span>
				)}
				{own && (
					<>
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
			</div>,
			root,
			String(entry),
		);
	});
});
