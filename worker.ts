import {
	type Context,
	defineFacet,
	forbidden,
	type PersonId,
	until,
	uuidv7,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import {
	type ConversationKey,
	conversationId,
	conversationKey,
	INPUT_ENTRY,
	inputAuthor,
	inputChat,
	inputMentions,
	saidParts,
} from "@earendil-works/pi-roam/v1/harness";
import { ChatEntry, ROOT_MAIN, type SendPart } from "@earendil-works/pi-roam/v1/sessions";
import {
	AgentDoc,
	admitBySessionAccess,
	type ConversationId,
	type Cursor,
	configure,
	defineDoc,
	type EntryId,
	type EntryRecord,
	InboxDoc,
	LiveDoc,
	type Tx,
} from "@earendil-works/pi-roam/v1/worker";
import { SessionHarness, SessionSettings } from "@earendil-works/pi-roam/v1/worker/harness";
import { Branches, type Catalog, type Edge, type Message, type Plan, type Unfinished } from "./contract.ts";
import { branches } from "./plugin.ts";
import { treeOf } from "./tree.ts";

type Link = { base: ConversationKey; child: ConversationKey; anchor: number; original: number };
// 和分叉在一个 Durable 事务内保存。这里只记关系，不另外保存消息或提及的文件内容。
const Ledger = defineDoc<{ links: Link[] }>({
	kind: branches.id("links"),
	version: 1,
	scope: "session",
	initial: () => ({ links: [] }),
	checkpointWhen: (_v, _ops, info) => info.deltasSinceBase >= 31,
});

function words(entry: EntryRecord) {
	if (ChatEntry.is(entry))
		return { text: entry.data.said, mentions: entry.data.mentions, author: entry.data.author, to: "people" as const };
	const user = entry.model?.[0];
	const content = user?.role === "user" ? user.content : undefined;
	if (entry.kind !== INPUT_ENTRY || !Array.isArray(content)) return;
	const part = saidParts(content, entry)[0];
	if (part?.type !== "text") return;
	return { text: part.text, mentions: inputMentions(entry), author: inputAuthor(entry), to: "agent" as const };
}
function owned(entry: EntryRecord | undefined, person: PersonId) {
	const message = entry && words(entry);
	if (!message || message.author?.kind !== "person" || message.author.person !== person)
		throw forbidden("只能编辑自己发送的消息");
	return message;
}
function original(entry: EntryRecord | undefined, person: PersonId): Message {
	const { text, mentions, to } = owned(entry, person);
	const parts: SendPart[] = [];
	let cursor = 0;
	for (const { type, subject, label, at, end } of mentions) {
		if (at < cursor || text.slice(at, end) !== `@${label}`) continue;
		if (at > cursor) parts.push(text.slice(cursor, at));
		parts.push({ kind: "mention", label, type, subject });
		cursor = end;
	}
	if (cursor < text.length) parts.push(text.slice(cursor));
	return { parts, to, chat: inputChat(entry) !== undefined };
}
function answered(entry: EntryRecord) {
	const msg = entry.model?.[0];
	if (
		entry.kind !== "pi.assistant" ||
		msg?.role !== "assistant" ||
		msg.stopReason === "aborted" ||
		msg.stopReason === "error"
	)
		return false;
	return (
		!msg.content.some((part) => part.type === "toolCall") &&
		msg.content.some((part) => part.type === "text" && part.text.trim())
	);
}
function preview(entry: EntryRecord | undefined) {
	const msg = entry?.model?.[0];
	const block = msg?.role === "assistant" && msg.content.find((part) => part.type === "text" && part.text.trim());
	const text = block && block.type === "text" ? block.text : entry && words(entry)?.text;
	if (!text) return "";
	const start = text.slice(0, 240).trim();
	const plain = msg?.role === "assistant" ? start.replace(/^#{1,6}\s+/, "").replace(/\*\*|`/g, "") : start;
	return Array.from(plain.replace(/\s+/g, " ")).slice(0, 64).join("");
}
async function at(tx: Tx, key: ConversationKey, id: number) {
	const bound = id as EntryId;
	return (await tx.scanEntries({ conversationId: conversationId(key), minEntryId: bound, maxEntryId: bound }, 1))
		.items[0];
}
async function* history(tx: Tx, id: ConversationId, from?: number, forward = false) {
	const query = forward
		? { conversationId: id, minEntryId: from as EntryId, order: "ascending" as const }
		: { conversationId: id, ...(from === undefined ? {} : { maxEntryId: from as EntryId }) };
	let cursor: Cursor | undefined;
	do {
		const page = await tx.scanEntries(query, cursor ? 32 : 4, cursor);
		// 压缩摘要在模型上下文里也用 user 角色，但不代表有人发了新消息。
		for (const entry of page.items) if (entry.kind !== "pi.compaction") yield entry;
		cursor = page.next;
	} while (cursor);
}
// 重新生成会截断后文，不能越过任何输入。原地继续（不传 answer）会保留代理回报和插件通知，
// 可以越过这些输入找原问题，但遇到另一条成员消息、未知输入、完整回答或重置仍须停下。
async function question(tx: Tx, id: ConversationId, answer: number | undefined, person: PersonId) {
	let tools = false;
	let first = answer !== undefined;
	for await (const entry of history(tx, id, answer)) {
		if (first) {
			if (entry.id !== answer || !answered(entry)) return;
			first = false;
			continue;
		}
		const msg = entry.model?.[0];
		if (msg?.role === "user") {
			const author = inputAuthor(entry);
			if (answer === undefined && author && author.kind !== "person") continue;
			if (entry.kind === INPUT_ENTRY && author?.kind === "person" && author.person === person)
				return { input: entry, tools };
			return;
		}
		if (answered(entry) || entry.kind === "pi.reset") return;
		if (msg?.role === "toolResult" || (msg?.role === "assistant" && msg.content.some((p) => p.type === "toolCall")))
			tools = true;
	}
}
// 重置和没有可回答的内容不能继续。主动停止可以继续，但不算失败。
const RESUMABLE: ReadonlySet<string> = new Set([
	"aborted",
	"model_error",
	"no_model",
	"faulted",
	"orphaned",
	"interrupted",
	"restart_limit",
	"turn_limit",
]);
async function unfinished(tx: Tx, id: ConversationId, person: PersonId): Promise<Unfinished | undefined> {
	// 自动重连期间 run 仍在，不能再启动一次。
	const { run, runFailure } = await tx.doc(LiveDoc, id);
	if (run || !runFailure || !RESUMABLE.has(runFailure.reason)) return;
	const found = await question(tx, id, undefined, person);
	return (
		found && {
			entry: found.input.id,
			task: runFailure.taskId,
			tools: found.tools,
			stopped: runFailure.reason === "aborted",
		}
	);
}
// 撤回后可能先有通知。重答如果没有完成，绝不能把下一条问题的回答认成这个版本。
async function replacement(tx: Tx, link: Link, answer: boolean): Promise<EntryRecord | undefined> {
	for await (const entry of history(tx, conversationId(link.child), link.anchor + 1, true)) {
		if (!answer) {
			if (words(entry)?.author?.kind === "person") return entry;
		} else {
			if (entry.model?.[0]?.role === "user" || entry.kind === "pi.reset") return;
			if (answered(entry)) return entry;
		}
	}
}
// 只保存访问顺序，不需要给旧分支补写记录。离开已确认的主对话时才记录它，不预先选中切换目标。
const Recent = defineDoc<{ keys: ConversationKey[] }>({
	kind: branches.id("recent"),
	version: 1,
	scope: "session",
	initial: () => ({ keys: [] }),
	checkpointWhen: (_v, _ops, info) => info.deltasSinceBase >= 31,
});
async function remember(tx: Tx, key: ConversationKey) {
	const recent = await tx.doc(Recent);
	if (recent.keys[0] !== key) recent.keys = [key, ...recent.keys.filter((k) => k !== key)];
}

// 打开列表时才读末尾摘要。限制读取范围，不把工具参数、中断的半截回答或错误原文当作消息。
async function tip(tx: Tx, key: ConversationKey): Promise<Catalog["tips"][number]> {
	const id = conversationId(key);
	const { run, runFailure } = await tx.doc(LiveDoc, id);
	const reason = runFailure?.reason;
	const state = run
		? "running"
		: reason === "aborted"
			? "stopped"
			: reason && reason !== "reset" && reason !== "nothing_to_answer"
				? "failed"
				: "idle";
	const { items } = await tx.scanEntries({ conversationId: id }, 6);
	const last = items.find((entry) => words(entry)?.author?.kind === "person" || answered(entry));
	return { key, state, text: preview(last) };
}
async function list(tx: Tx, details = false): Promise<Catalog> {
	const { links } = await tx.doc(Ledger);
	const hidden = [...(await tx.doc(Trash)).hidden];
	const rows: Edge[] = [];
	const previews = new Map<number, { before: string; answer: boolean }>();
	for (const link of links) {
		const { base, child, anchor, original } = link;
		let info = previews.get(original);
		if (!info) {
			const initial = await at(tx, base, original);
			const answer = initial?.kind === "pi.assistant";
			info = { before: preview(initial), answer };
			previews.set(original, info);
		}
		const next = await replacement(tx, link, info.answer);
		const actual = (await tx.conversation(conversationId(child)))?.parent;
		rows.push({
			base,
			child,
			anchor,
			original,
			...info,
			after: preview(next),
			replacement: next?.id ?? 0,
			parent: actual ? conversationKey(actual.conversationId) : base,
		});
	}
	const first = links.length ? (await history(tx, conversationId(ROOT_MAIN), 1, true).next()).value : undefined;
	const recent = [...(await tx.doc(Recent)).keys];
	const tips: Catalog["tips"] = [];
	if (details) {
		for (const key of available(links, await tx.doc(Trash))) tips.push(await tip(tx, key));
	}
	return { edges: rows, hidden, root: preview(first || undefined), recent, tips };
}

// 回收站只保存分支编号。既有的 links 文档和所有对话记录保持不变。
type Bin = { hidden: ConversationKey[]; revision: number };
const Trash = defineDoc<Bin>({
	kind: branches.id("trash"),
	version: 1,
	scope: "session",
	initial: () => ({ hidden: [], revision: 0 }),
	checkpointWhen: (_v, _ops, info) => info.deltasSinceBase >= 31,
});
function available(links: readonly Link[], bin: Bin) {
	const removed = new Set(bin.hidden);
	return [ROOT_MAIN, ...links.map((l) => l.child)].filter((key) => !removed.has(key));
}
async function idle(tx: Tx, key: ConversationKey) {
	const id = conversationId(key);
	return !(await tx.doc(LiveDoc, id)).run && !(await tx.doc(InboxDoc, id)).items.length;
}
async function deletion(tx: Tx, active: ConversationKey, person: PersonId, cut: Pick<Plan, "target" | "entry">) {
	const { target, entry } = cut;
	const id = conversationId(target);
	const links = (await tx.doc(Ledger)).links;
	const bin = await tx.doc(Trash);
	const keys = available(links, bin);
	if (!keys.includes(active) || !keys.includes(target) || (entry && target !== active))
		throw forbidden("分支已变化，请重新选择。");
	const tail = (await tx.latestEntryId(id)) ?? 0;
	const item = entry ? await at(tx, target, entry) : undefined;
	const answer = item?.kind === "pi.assistant";
	let previous: EntryRecord | undefined;
	if (entry) {
		if (answer) {
			previous = (await question(tx, id, entry, person))?.input;
			if (!previous) throw forbidden("只能从 Pi 对自己消息的回答处删除。");
		} else {
			owned(item, person);
			previous = (await tx.scanEntries({ conversationId: id, maxEntryId: (entry - 1) as EntryId }, 1)).items[0];
		}
	}
	const permanent = !previous && keys.length === 1;
	const link = links.find((l) => l.child === target);
	const first = entry
		? item
		: link
			? await replacement(tx, link, (await at(tx, link.base, link.original))?.kind === "pi.assistant")
			: (await history(tx, id, 1, true).next()).value;
	const plan: Plan = {
		answer,
		target,
		entry,
		permanent,
		tail,
		preview: preview(first || (tail ? await at(tx, target, tail) : undefined)),
		stamp: `${links.length}:${bin.revision}`,
	};
	return { plan, keys, previous, answer, item };
}
function hide(bin: Bin, key: ConversationKey) {
	bin.hidden.push(key);
	bin.revision++;
}

export default defineFacet((host) => {
	// 一个会话进程服务所有设备。创建和服务器的 setMain 分两步，用短期占位避免两次点击交错。
	let pending:
		| {
				from: ConversationKey;
				ticket: string;
				until: number;
				remove?: { target: ConversationKey; person: PersonId; tail: number };
				retry?: { target: ConversationKey; person: PersonId };
		  }
		| undefined;
	host.serve(
		Branches,
		({ conversation }, principal, _admitted, self) => {
			const harness = self.registry(SessionHarness);
			const settings = self.registry(SessionSettings);
			const id = conversationId(conversation);
			const get = async (ctx: Context, writing = false) => {
				if (principal?.kind !== "person" || !Number.isSafeInteger(id)) throw forbidden("无权操作此会话");
				const open = (await until(harness, (v) => v !== undefined, ctx))!;
				if (writing) await open.ready(ctx);
				if (open.closing) throw forbidden("会话已关闭");
				return { open, person: principal.person };
			};
			const current = () => {
				const state = settings.value;
				return state?.known && !state.ended && state.main === conversation ? state : undefined;
			};
			// 选模型后设置和 Durable 会先后更新。两者一致才启动，避免发往旧模型。
			const modelReady = async (tx: Tx, state: NonNullable<ReturnType<typeof current>>) => {
				const agent = await tx.doc(AgentDoc, id);
				const choice = state.conversations.get(conversation)?.model ?? state.model;
				return (
					!!agent.model &&
					(!choice ||
						(agent.model.provider === choice.provider &&
							agent.model.modelId === choice.model &&
							(agent.thinkingLevel ?? "off") === choice.thinking))
				);
			};
			// 本对话正在切走、等待删除或等待重答时，其他操作不能插入。
			const reserved = () =>
				!!pending &&
				pending.until > Date.now() &&
				(pending.from === conversation ||
					pending.remove?.target === conversation ||
					pending.retry?.target === conversation);
			const waitForMain = async (ctx: Context) => {
				if (!current())
					await until(
						settings,
						(s) => !!s && (s.ended || (s.known && s.main === conversation)),
						withAbortSignal(AbortSignal.timeout(5000), ctx),
					);
			};
			return {
				last: async (_args, ctx) => {
					const { open, person } = await get(ctx);
					return open.durable.commit(async (tx) => {
						for await (const entry of history(tx, id)) {
							const author = words(entry)?.author;
							if (author?.kind === "person" && author.person === person) return entry.id;
						}
						return 0;
					}, ctx);
				},
				targets: async ({ entries }, ctx) => {
					const { open, person } = await get(ctx);
					return open.durable.commit(async (tx) => {
						const result: number[] = [];
						for (const answer of entries) if (await question(tx, id, answer, person)) result.push(answer);
						return result;
					}, ctx);
				},
				list: async ({ details }, ctx) => {
					const { open } = await get(ctx);
					return open.durable.commit((tx) => list(tx, details), ctx);
				},
				plan: async (cut, ctx) => {
					const { open, person } = await get(ctx);
					if (!current()) throw forbidden("当前分支已变化。");
					return open.durable.commit(async (tx) => (await deletion(tx, conversation, person, cut)).plan, ctx);
				},
				restore: async ({ target }, ctx) => {
					const { open } = await get(ctx, true);
					return open.durable.commit(async (tx) => {
						const bin = await tx.doc(Trash);
						const pos = bin.hidden.indexOf(target);
						if (!current() || pos < 0 || (pending && pending.until > Date.now() && pending.from === conversation))
							return false;
						bin.hidden.splice(pos, 1);
						bin.revision++;
						return true;
					}, ctx);
				},
				// 先确认切到了保留的分支，再移走旧分支。切换失败或旧分支已收到新消息，都保留原记录。
				finish: async ({ ticket }, ctx) => {
					const { open, person } = await get(ctx, true);
					const lease = pending;
					if (
						!lease ||
						lease.ticket !== ticket ||
						lease.remove?.target !== conversation ||
						lease.remove.person !== person
					)
						return false;
					const { from, remove } = lease;
					await waitForMain(ctx);
					return open.durable.commit(async (tx) => {
						const bin = await tx.doc(Trash);
						if (
							!(await idle(tx, from)) ||
							((await tx.latestEntryId(conversationId(from))) ?? 0) !== remove.tail ||
							bin.hidden.includes(from) ||
							bin.hidden.includes(conversation) ||
							from === conversation ||
							!current() ||
							lease !== pending ||
							lease.until <= Date.now()
						)
							return false;
						hide(bin, from);
						pending = undefined;
						return true;
					}, ctx);
				},
				original: async ({ entry }, ctx) => {
					const { open, person } = await get(ctx);
					return open.durable.commit(async (tx) => original(await at(tx, conversation, entry), person), ctx);
				},
				prepare: async (move, ctx) => {
					const { open, person } = await get(ctx, true);
					if (!current()) return { status: "stale" };
					if (reserved()) return { status: "busy" };
					const ticket = uuidv7();
					pending = { from: conversation, ticket, until: Date.now() + 30000 };
					let prepared = false;
					try {
						const result = await open.durable.commit(async (tx) => {
							const record = await tx.conversation(id);
							if (!record || record.owner) return "stale" as const;
							const ledger = await tx.doc(Ledger);
							const bin = await tx.doc(Trash);
							const cut =
								move.kind === "remove" ? await deletion(tx, conversation, person, move.plan) : undefined;
							if (cut && move.kind === "remove") {
								const { plan } = cut;
								if (
									plan.stamp !== move.plan.stamp ||
									plan.tail !== move.plan.tail ||
									plan.permanent !== move.plan.permanent ||
									!current() ||
									pending?.ticket !== ticket
								)
									return "stale" as const;
								if (!(await idle(tx, plan.target)))
									throw forbidden("该分支仍在运行或有消息排队，请先停止或等它完成。");
								if (plan.target !== conversation) {
									hide(bin, plan.target);
									return "removed" as const;
								}
								if (plan.permanent) {
									for (const deleted of bin.hidden) {
										if (!(await idle(tx, deleted)))
											throw forbidden("最近删除中仍有分支在运行或排队。请先恢复该分支并停止任务。");
									}
									return "permanent" as const;
								}
							}
							const entry =
								move.kind === "visit"
									? undefined
									: move.kind === "remove"
										? cut?.item
										: await at(tx, conversation, move.entry);
							if (move.kind === "fork") owned(entry, person);
							const retry = move.kind === "regenerate" ? await question(tx, id, move.entry, person) : undefined;
							if (move.kind === "regenerate") {
								if (!retry) throw forbidden("只能重新生成 Pi 对自己消息的回答");
								if (!move.confirmed && (retry.tools || (await tx.doc(LiveDoc, id)).run))
									return "confirm" as const;
							}
							if ((await tx.doc(LiveDoc, id)).run) return "running" as const;
							const state = current();
							if (!state || pending?.ticket !== ticket || open.closing) return "stale" as const;
							// Roam 在分支离开主对话后移除它的设置行，但 Durable 仍持有模型。
							// 与输入框同步，避免界面显示新选择、请求却发往原来的供应商。
							const applyChoice = async (target: ConversationId) => {
								const choice = state.conversations.get(conversation)?.model ?? state.model;
								await configure(tx, target, {
									model: choice ? { provider: choice.provider, modelId: choice.model } : null,
									thinkingLevel: choice?.thinking ?? null,
								});
							};
							let visit = move.kind === "visit" ? move.target : undefined;
							if (cut?.plan.entry) {
								const version = treeOf(await list(tx)).versions.get(cut.plan.entry);
								if (version)
									visit = (version.group[version.index - 1] ?? version.group[version.index + 1])?.key;
							}
							if (cut && !visit && !cut.previous) visit = cut.keys.findLast((k) => k !== conversation);
							if (visit) {
								if (
									visit === conversation ||
									bin.hidden.includes(visit) ||
									(visit !== ROOT_MAIN && !ledger.links.some((e) => e.child === visit))
								)
									return "stale" as const;
								const target = await tx.conversation(conversationId(visit));
								if (!target || target.owner) return "stale" as const;
								await applyChoice(target.id);
								await remember(tx, conversation);
								return visit;
							}
							if (!entry) return "stale" as const;
							// 重答保留原问题本身及当时的提及快照、聊天摘要，编辑则从问题之前分叉。
							const previous =
								cut?.previous ??
								retry?.input ??
								(await tx.scanEntries({ conversationId: id, maxEntryId: (entry.id - 1) as EntryId }, 1))
									.items[0];
							const anchor = previous?.id ?? 0;
							// 变体前可能夹有通知。保留实际分叉点，版本仍按最初那条消息归组。
							const source = conversationKey(entry.conversationId);
							const isAnswer = !!retry || !!cut?.answer;
							const parent = ledger.links.find((e) => e.child === source);
							const parentIsAnswer =
								parent && (await at(tx, parent.base, parent.original))?.kind === "pi.assistant";
							const point =
								parent &&
								parentIsAnswer === isAnswer &&
								(await replacement(tx, parent, isAnswer))?.id === entry.id
									? parent
									: undefined;
							const base = point?.base ?? source;
							const original = point?.original ?? entry.id;
							const options = { ownership: { kind: "ownerless" } } as const;
							const fork = previous
								? await tx.forkConversation(id, previous.id, options)
								: await tx.createConversation(options);
							const child = conversationKey(fork.id);
							await applyChoice(fork.id);
							ledger.links.push({ base, child, anchor, original });
							await remember(tx, conversation);
							return child;
						}, ctx);
						if (result === "removed") return { status: "removed" };
						if (result === "confirm") return { status: "confirm" };
						if (result === "running") return { status: "running" };
						if (result === "stale") return { status: "stale" };
						if (!current() || pending?.ticket !== ticket) return { status: "stale" };
						if (result === "permanent") {
							prepared = true;
							return { status: "permanent", ticket };
						}
						if (move.kind === "remove") pending.remove = { target: result, person, tail: move.plan.tail };
						if (move.kind === "regenerate") pending.retry = { target: result, person };
						prepared = true;
						return { status: "ready", target: result, ticket };
					} finally {
						if (!prepared && pending?.ticket === ticket) pending = undefined;
					}
				},
				unlock: async ({ ticket }) => {
					if (pending?.ticket === ticket) pending = undefined;
					return null;
				},
				// 只有持有 Send 权限的原作者可在已确认切换的空分支启动一次。切换失败、过期或页面刷新时不补发。
				start: async ({ ticket }, ctx) => {
					const { open, person } = await get(ctx, true);
					const valid = () =>
						pending?.ticket === ticket &&
						pending.until > Date.now() &&
						pending.retry?.target === conversation &&
						pending.retry.person === person;
					if (!valid()) return false;
					await waitForMain(ctx);
					const chat = await open.durable.conversation(id, ctx);
					if (!chat) return false;
					return chat.commit(async (tx) => {
						const link = (await tx.doc(Ledger)).links.find((e) => e.child === conversation);
						if (
							!link ||
							(await tx.latestEntryId(id)) !== link.anchor ||
							(await tx.doc(LiveDoc, id)).run ||
							(await tx.doc(InboxDoc, id)).items.length
						)
							return false;
						const state = current();
						if (!state || state.conversations.get(conversation)?.archived || !(await modelReady(tx, state)))
							return false;
						if (current() !== state || !valid() || open.closing) return false;
						pending = undefined;
						await chat.admit(tx, { type: "continue", requestId: `posvdm.branches/${ticket}` });
						return true;
					}, ctx);
				},
				unfinished: async (_args, ctx) => {
					const { open, person } = await get(ctx);
					return open.durable.commit(
						async (tx) =>
							(current() && (await unfinished(tx, id, person))) || {
								entry: 0,
								task: 0,
								tools: false,
								stopped: false,
							},
						ctx,
					);
				},
				// 在同一事务里核对未完成的运行并继续，不追加用户消息。已提交的工具结果留在上下文中。
				resume: async ({ entry, task }, ctx) => {
					const { open, person } = await get(ctx, true);
					const chat = await open.durable.conversation(id, ctx);
					if (!chat) return "stale";
					return chat.commit(async (tx) => {
						const { run, generation } = await tx.doc(LiveDoc, id);
						if (!current() || open.closing) return "stale";
						if (run) {
							if (task) return "stale";
							if ((await question(tx, id, undefined, person))?.input.id !== entry) return "branch";
							if (reserved()) return "busy";
							return generation?.retry || (generation?.attempt ?? 1) > 1 ? "reconnecting" : "running";
						}
						const target = await unfinished(tx, id, person);
						if (target?.entry !== entry) return task ? "stale" : "branch";
						if (task && target.task !== task) return "stale";
						// continue 会一并取出排队的输入。仅允许代理回报和插件通知，不夹带成员提问或重置。
						for (const item of (await tx.doc(InboxDoc, id)).items) {
							if (item.mode === "write") return "queued";
							const author = inputAuthor(item.entry);
							if (!author || author.kind === "person") return "queued";
						}
						const state = current();
						if (!state || state.conversations.get(conversation)?.archived) return "stale";
						if (!(await modelReady(tx, state))) return "model";
						if (current() !== state || open.closing) return "stale";
						if (reserved()) return "busy";
						await chat.admit(tx, { type: "continue", requestId: `posvdm.branches/retry/${target.task}` });
						return "started";
					}, ctx);
				},
				fresh: async (_args, ctx) => {
					const { open } = await get(ctx, true);
					await waitForMain(ctx);
					return open.durable.commit(async (tx) => {
						const link = (await tx.doc(Ledger)).links.find((e) => e.child === conversation);
						return !!link && ((await tx.latestEntryId(id)) ?? 0) === link.anchor && !!current();
					}, ctx);
				},
			};
		},
		{ admit: admitBySessionAccess(Branches) },
	);
});
