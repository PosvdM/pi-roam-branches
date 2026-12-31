import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { ROOT_MAIN } from "@earendil-works/pi-roam/v1/sessions";
import type { Edge } from "./contract.ts";

export type Version = { entry: number; key: ConversationKey };
export type TreeRow = { key: ConversationKey; depth: number; edge?: Edge };

// 一条消息可能由多个后代分支继承。用消息编号识别当前版本，不能用当前分支编号。
export function treeOf(edges: readonly Edge[]) {
	const points = new Map<number, Version[]>();
	const children = new Map<ConversationKey, Edge[]>();
	for (const edge of edges) {
		// 未启动或中断的重答仍可从列表打开，但不把它算成一份回答。
		if (!edge.answer || edge.replacement) {
			let group = points.get(edge.original);
			if (!group) {
				group = [{ entry: edge.original, key: edge.base }];
				points.set(edge.original, group);
			}
			group.push({ entry: edge.replacement, key: edge.child });
		}
		const list = children.get(edge.base) ?? [];
		list.push(edge);
		children.set(edge.base, list);
	}
	const versions = new Map<number, { group: Version[]; index: number }>();
	for (const group of points.values())
		group.forEach(({ entry }, index) => {
			if (entry) versions.set(entry, { group, index });
		});
	const rows: TreeRow[] = [];
	const stack: TreeRow[] = [{ key: ROOT_MAIN, depth: 0 }];
	while (stack.length) {
		const row = stack.pop()!;
		rows.push(row);
		const list = children.get(row.key) ?? [];
		for (let n = list.length - 1; n >= 0; n--) {
			const edge = list[n]!;
			stack.push({ key: edge.child, depth: row.depth + 1, edge });
		}
	}
	return { rows, versions };
}
