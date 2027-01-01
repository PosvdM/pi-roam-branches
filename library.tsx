import { Button } from "@earendil-works/elanor-react";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { CheckIcon, DeleteIcon } from "@earendil-works/pi-roam/v1/web";
import type { Plan } from "./contract.ts";
import type { Branch, treeOf } from "./tree.ts";
import styles from "./web.module.css";

type Props = {
	conversation: ConversationKey;
	tree: ReturnType<typeof treeOf>;
	busy: boolean;
	visit: (key: ConversationKey) => void;
	remove: (key: ConversationKey, entry: number) => void;
	restore: (key: ConversationKey) => void;
};
const status = { idle: "", running: "回答中", stopped: "已停止", failed: "回答中断" };
function Path({ node, depth, controls }: { node: Branch; depth: number; controls: Props }) {
	const { tree, conversation, busy, visit, remove } = controls;
	// 隐藏或恢复分支后，单线不占用额外的缩进层级。
	let item = node;
	while (!item.row && item.children.length === 1) item = item.children[0]!;
	const row = item.row;
	const tip = row && tree.tips.get(row.key);
	const title = item.text || (item === tree.start ? tip?.text : item.answer ? "未生成回答" : "未发送新消息");
	const role = item.answer ? "回答" : "消息";
	const name = row && (row.index ? `分支 ${row.index}` : "原始对话");
	return (
		<li data-branch-path={item.active ? "current" : "other"}>
			{row && (
				<div className={styles.line}>
					<button
						type="button"
						disabled={busy || row.key === conversation}
						aria-current={row.key === conversation}
						data-branch-target={row.key}
						onClick={() => visit(row.key)}
					>
						<span>
							<small>
								{name}
								{item !== tree.start && ` · ${role}`}
								{tip && status[tip.state] && ` · ${status[tip.state]}`}
							</small>
							{title && (
								<span data-branch-excerpt="" className={styles.excerpt}>
									{title}
								</span>
							)}
							{tip?.text && tip.text !== title && !!item.entry && (
								<small className={styles.tail}>{tip.text}</small>
							)}
						</span>
						{row.key === conversation && <CheckIcon />}
					</button>
					<button
						type="button"
						aria-label={`删除${name}`}
						title="删除分支"
						data-branch-trash={row.key}
						disabled={busy}
						onClick={() => remove(row.key, 0)}
					>
						<DeleteIcon />
					</button>
				</div>
			)}
			{item.children.length > 0 && (
				<>
					<div className={styles.joint} data-branch-joint={item.entry}>
						<small>
							{role} · {item.children.length} 个分支
						</small>
						<span className={styles.excerpt}>{title}</span>
					</div>
					<Paths nodes={item.children} depth={depth + 1} controls={controls} />
				</>
			)}
		</li>
	);
}
function Paths({ nodes, depth, controls }: { nodes: Branch[]; depth: number; controls: Props }) {
	return (
		<ul className={styles.paths} data-indent={depth > 0 && depth <= 4} data-compact={depth > 4}>
			{nodes.map((node) => (
				<Path key={node.target} node={node} depth={depth} controls={controls} />
			))}
		</ul>
	);
}
export function Library(controls: Props) {
	const { tree, busy, restore } = controls;
	return (
		<>
			<p>切换和删除对所有会话成员生效，不会撤销已执行的操作。</p>
			<div className={styles.tree}>
				<Paths nodes={tree.start.row ? [tree.start] : tree.start.children} depth={0} controls={controls} />
			</div>
			{tree.rows.length === 1 && !tree.deleted.length && (
				<p>编辑、撤回消息或重新生成回答后，可以在这里切回原来的对话。</p>
			)}
			{tree.deleted.length > 0 && (
				<details className={styles.bin}>
					<summary>最近删除（{tree.deleted.length}）</summary>
					<div className={styles.tree}>
						{tree.deleted.map(({ key, index, edge }) => (
							<div key={key} className={styles.line}>
								<span>
									<small>{index ? `分支 ${index}` : "原始对话"}</small>
									{edge ? edge.after || edge.before : tree.root}
								</span>
								<button type="button" disabled={busy} data-branch-restore={key} onClick={() => restore(key)}>
									恢复
								</button>
							</div>
						))}
					</div>
				</details>
			)}
		</>
	);
}

export function Removal({
	plan,
	name,
	canDelete,
	busy,
	close,
	confirm,
}: {
	plan: Plan;
	name: string;
	canDelete: boolean;
	busy: boolean;
	close: () => void;
	confirm: () => void;
}) {
	return (
		<>
			{plan.permanent ? (
				<>
					<p>
						这是「{name}」的最后一个分支。继续将永久删除整个会话，包括「最近删除」中的所有分支。此操作无法撤销。
					</p>
					{!canDelete && <p role="alert">无法删除会话。请确认你有上级工作区的移动权限。</p>}
				</>
			) : (
				<p>
					{plan.answer
						? "将删除这条回答和本分支的后续内容，保留你的问题。"
						: plan.entry
							? "将删除这条消息和本分支的后续内容。"
							: "仅删除选中的分支。"}
					其他分支不受影响，可从「最近删除」恢复。已执行的操作不会撤销。
				</p>
			)}
			{plan.preview && <div className={styles.sample}>{plan.preview}</div>}
			<div className={styles.buttons}>
				<Button type="button" hierarchy="secondary" disabled={busy} data-branch-keep="" onClick={close}>
					取消
				</Button>
				<Button
					type="button"
					semantic="negative"
					disabled={plan.permanent && !canDelete}
					pending={busy}
					data-branch-erase={plan.permanent ? "session" : "branch"}
					onClick={confirm}
				>
					{plan.permanent ? "永久删除会话" : plan.entry ? "从这里删除" : "删除分支"}
				</Button>
			</div>
		</>
	);
}
