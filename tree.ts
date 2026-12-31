import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { ROOT_MAIN } from "@earendil-works/pi-roam/v1/sessions";
import type { Catalog, Edge } from "./contract.ts";

export type Version = { entry: number; key: ConversationKey };
export type TreeRow = { key: ConversationKey; depth: number; index: number; edge?: Edge };

export function treeOf({ edges, hidden, root }: Catalog) {
	const removed = new Set(hidden);
	const points = new Map<number, Version[]>();
	const children = new Map<ConversationKey, TreeRow[]>();
	const origins = new Map(edges.map((e) => [e.child, e]));
	for (const [i, edge] of edges.entries()) {
		if (!edge.answer || edge.replacement) {
			let group = points.get(edge.original);
			if (!group) {
				group = [{ entry: edge.original, key: edge.base }];
				points.set(edge.original, group);
			}
			group.push({ entry: edge.replacement, key: edge.child });
		}
		const list = children.get(edge.base) ?? [];
		list.push({ key: edge.child, depth: 0, index: i + 1, edge });
		children.set(edge.base, list);
	}
	const rows: TreeRow[] = [];
	const deleted: TreeRow[] = [];
	const stack: TreeRow[] = [{ key: ROOT_MAIN, depth: 0, index: 0 }];
	while (stack.length) {
		const row = stack.pop()!;
		const gone = removed.has(row.key);
		(gone ? deleted : rows).push(row);
		const list = children.get(row.key) ?? [];
		for (let n = list.length - 1; n >= 0; n--) {
			stack.push({ ...list[n]!, depth: row.depth + (gone ? 0 : 1) });
		}
	}
	// 删除一条分支不影响子分支继承的记录。沿实际分叉路径找仍含该记录的入口，不能用版本组的 base 推断。
	function inherits(key: ConversationKey, version: Version) {
		if (!version.entry) return false;
		let edge = origins.get(key);
		while (edge && edge.anchor >= version.entry) {
			if (edge.parent === version.key) return true;
			edge = origins.get(edge.parent);
		}
		return false;
	}
	const versions = new Map<number, { group: Version[]; index: number }>();
	for (const all of points.values()) {
		const group: Version[] = [];
		for (const version of all) {
			if (!removed.has(version.key)) group.push(version);
			else {
				const inherited = rows.find((r) => inherits(r.key, version));
				if (inherited) group.push({ entry: version.entry, key: inherited.key });
			}
		}
		if (group.length > 1)
			group.forEach(({ entry }, index) => {
				if (entry) versions.set(entry, { group, index });
			});
	}
	const byKey = new Map([...rows, ...deleted].map((r) => [r.key, r]));
	return { rows, versions, root, removed, deleted: hidden.map((key) => byKey.get(key)!).reverse() };
}
