import { Button } from "@earendil-works/elanor-react";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { CheckIcon, DeleteIcon, SubdirectoryArrowRightIcon } from "@earendil-works/pi-roam/v1/web";
import type { Plan } from "./contract.ts";
import type { treeOf } from "./tree.ts";
import styles from "./web.module.css";

type Props = {
	conversation: ConversationKey;
	tree: ReturnType<typeof treeOf>;
	busy: boolean;
	visit: (key: ConversationKey) => void;
	remove: (key: ConversationKey, entry: number) => void;
	restore: (key: ConversationKey) => void;
};
export function Library({ tree, conversation, busy, visit, remove, restore }: Props) {
	return (
		<>
			<p>切换和删除对所有会话成员生效，不会撤销已执行的操作。</p>
			<div className={styles.tree}>
				{tree.rows.map(({ key, depth, index, edge }) => (
					<div key={key} className={styles.line}>
						<button
							type="button"
							disabled={busy || key === conversation}
							aria-current={key === conversation}
							data-branch-target={key}
							onClick={() => visit(key)}
							style={{ paddingInlineStart: `${Math.min(depth, 6) + 0.6}rem` }}
						>
							{depth > 0 && <SubdirectoryArrowRightIcon />}
							<span>
								{edge ? (
									<>
										<small>
											分支 {index} ·{" "}
											{edge.answer ? "重新回答" : tree.removed.has(edge.base) ? "编辑消息" : "从"}
											{(edge.answer || !tree.removed.has(edge.base)) &&
												`「${edge.before}」${edge.answer ? "" : "分出"}`}
										</small>
										{edge.after || (edge.answer ? "未生成回答" : "未发送新消息")}
									</>
								) : (
									"原始对话"
								)}
							</span>
							{key === conversation && <CheckIcon />}
						</button>
						<button
							type="button"
							aria-label={`删除${index ? `分支 ${index}` : "原始对话"}`}
							title="删除分支"
							data-branch-trash={key}
							disabled={busy}
							onClick={() => remove(key, 0)}
						>
							<DeleteIcon />
						</button>
					</div>
				))}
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
