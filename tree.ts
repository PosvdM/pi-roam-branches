import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { ROOT_MAIN } from "@earendil-works/pi-roam/v1/sessions";
import type { Catalog, Edge } from "./contract.ts";

export type Version = { entry: number; key: ConversationKey };
type TreeRow = { key: ConversationKey; index: number; edge?: Edge };
export type Branch = {
	entry: number;
	position: number;
	text: string;
	answer: boolean;
	children: Branch[];
	active: boolean;
	row?: TreeRow;
	target?: ConversationKey;
};

function branch(entry: number, text: string, answer: boolean, anchor = 0): Branch {
	// 重答未输出时，后续提问的修改版本可能与它共用同一锚点。
	return { entry, position: entry || (answer ? anchor : anchor + 1), text, answer, children: [], active: false };
}

export function treeOf({ edges, hidden, root, recent, tips }: Catalog, current?: ConversationKey) {
	const removed = new Set(hidden);
	const rows: TreeRow[] = [{ key: ROOT_MAIN, index: 0 }];
	const points = new Map<number, Branch[]>();
	const own = new Map<ConversationKey, Branch[]>();
	function add(key: ConversationKey, item: Branch) {
		const items = own.get(key) ?? [];
		items.push(item);
		own.set(key, items);
		return item;
	}
	for (const [i, edge] of edges.entries()) {
		let group = points.get(edge.original);
		if (!group) {
			group = [add(edge.base, branch(edge.original, edge.before, edge.answer))];
			points.set(edge.original, group);
		}
		group.push(add(edge.child, branch(edge.replacement, edge.after, edge.answer, edge.anchor)));
		rows.push({ key: edge.child, index: i + 1, edge });
	}

	// 每条对话只接上实际继承的前缀。版本组的 base 可能隔着多次编辑，不能用它代替分叉来源。
	const start = branch(0, root, false);
	const tails = new Map<ConversationKey, Branch>();
	const parents = new Map<Branch, Branch>();
	for (const row of rows) {
		const { key, edge } = row;
		let node = (edge && tails.get(edge.parent)) ?? start;
		while (edge && node !== start && node.position > edge.anchor) node = parents.get(node)!;
		// 一个对话可以有多个分叉点。由后向前编辑时，记录顺序仍以消息在对话中的位置为准。
		for (const next of own.get(key)?.sort((a, b) => a.position - b.position) ?? []) {
			parents.set(next, node);
			node.children.push(next);
			node = next;
		}
		if (!removed.has(key)) node.row = row;
		tails.set(key, node);
	}

	// 从最近访问的末端向前标记。第一次经过某个版本的对话，就是切回它时要打开的完整路径。
	for (const key of [...(current ? [current] : []), ...recent, ...tails.keys()]) {
		if (removed.has(key)) continue;
		let node = tails.get(key);
		while (node && !node.target) {
			node.active = key === current;
			node.target = key;
			node = parents.get(node);
		}
	}
	for (const node of [start, ...parents.keys()]) node.children = node.children.filter((child) => child.target);
	const versions = new Map<number, { group: Version[]; index: number }>();
	for (const options of points.values()) {
		const group: Version[] = [];
		for (const { entry, answer, target } of options) {
			if (target && (entry || !answer)) group.push({ entry, key: target });
		}
		if (group.length > 1)
			group.forEach(({ entry }, index) => {
				if (entry) versions.set(entry, { group, index });
			});
	}
	const byKey = new Map(rows.map((r) => [r.key, r]));
	return {
		rows: rows.filter((r) => !removed.has(r.key)),
		versions,
		root,
		start,
		tips: new Map(tips.map((tip) => [tip.key, tip])),
		deleted: hidden.map((key) => byKey.get(key)!).reverse(),
	};
}
