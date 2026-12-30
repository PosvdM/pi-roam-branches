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
	admitBySessionAccess,
	type ConversationId,
	type Cursor,
	configure,
	defineDoc,
	type EntryId,
	type EntryRecord,
	LiveDoc,
	type Tx,
} from "@earendil-works/pi-roam/v1/worker";
import { SessionHarness, SessionSettings } from "@earendil-works/pi-roam/v1/worker/harness";
import { Branches, type Edge, type Message } from "./contract.ts";
import { branches } from "./plugin.ts";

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
function preview(entry: EntryRecord | undefined) {
	const text = entry && words(entry)?.text;
	return text ? Array.from(text.slice(0, 240).replace(/\s+/g, " ").trim()).slice(0, 64).join("") : "";
}
async function at(tx: Tx, key: ConversationKey, id: number) {
	const bound = id as EntryId;
	return (await tx.scanEntries({ conversationId: conversationId(key), minEntryId: bound, maxEntryId: bound }, 1))
		.items[0];
}
// 撤回后，子代理回报、定时提醒或压缩标记可能先于成员的第一条发言写入。
async function firstMessage(tx: Tx, link: Link): Promise<EntryRecord | undefined> {
	const query = {
		conversationId: conversationId(link.child),
		minEntryId: (link.anchor + 1) as EntryId,
		order: "ascending" as const,
	};
	let cursor: Cursor | undefined;
	do {
		const page = await tx.scanEntries(query, cursor ? 32 : 1, cursor);
		const found = page.items.find((e) => words(e)?.author?.kind === "person");
		if (found) return found;
		cursor = page.next;
	} while (cursor);
	return undefined;
}
async function list(tx: Tx, links: readonly Link[]) {
	const rows: Edge[] = [];
	const previews = new Map<number, string>();
	for (const link of links) {
		const { base, child, anchor, original } = link;
		let before = previews.get(original);
		if (before === undefined) {
			before = preview(await at(tx, base, original));
			previews.set(original, before);
		}
		const next = await firstMessage(tx, link);
		rows.push({ base, child, anchor, original, before, after: preview(next), replacement: next?.id ?? 0 });
	}
	return rows;
}

export default defineFacet((host) => {
	// 一个会话进程服务所有设备。创建和服务器的 setMain 分两步，用短期占位避免两次点击交错。
	let pending: { from: ConversationKey; ticket: string; until: number } | undefined;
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
			return {
				list: async (_args, ctx) => {
					const { open } = await get(ctx);
					const ledger = await open.durable.snapshot(Ledger, ctx);
					if (!ledger?.links.length) return [];
					return open.durable.commit((tx) => list(tx, ledger.links), ctx);
				},
				original: async ({ entry }, ctx) => {
					const { open, person } = await get(ctx);
					return open.durable.commit(async (tx) => original(await at(tx, conversation, entry), person), ctx);
				},
				prepare: async (move, ctx) => {
					const { open, person } = await get(ctx, true);
					if (!current()) return { status: "stale" };
					if (pending?.from === conversation && pending.until > Date.now()) return { status: "busy" };
					const ticket = uuidv7();
					pending = { from: conversation, ticket, until: Date.now() + 30000 };
					let prepared = false;
					try {
						const result = await open.durable.commit(async (tx) => {
							const record = await tx.conversation(id);
							if (!record || record.owner) return "stale" as const;
							const ledger = await tx.doc(Ledger);
							const entry = move.kind === "fork" ? await at(tx, conversation, move.entry) : undefined;
							if (move.kind === "fork") owned(entry, person);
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
							if (move.kind === "visit") {
								const key = move.target;
								if (key === conversation || (key !== ROOT_MAIN && !ledger.links.some((e) => e.child === key)))
									return "stale" as const;
								const target = await tx.conversation(conversationId(key));
								if (!target || target.owner) return "stale" as const;
								await applyChoice(target.id);
								return key;
							}
							const previous = (
								await tx.scanEntries({ conversationId: id, maxEntryId: (move.entry - 1) as EntryId }, 1)
							).items[0];
							const anchor = previous?.id ?? 0;
							// 变体前可能夹有通知。保留实际分叉点，版本仍按最初那条消息归组。
							const source = conversationKey(entry!.conversationId);
							const parent = ledger.links.find((e) => e.child === source);
							const point = parent && (await firstMessage(tx, parent))?.id === move.entry ? parent : undefined;
							const base = point?.base ?? source;
							const original = point?.original ?? move.entry;
							const options = { ownership: { kind: "ownerless" } } as const;
							const fork = previous
								? await tx.forkConversation(id, previous.id, options)
								: await tx.createConversation(options);
							const child = conversationKey(fork.id);
							await applyChoice(fork.id);
							ledger.links.push({ base, child, anchor, original });
							return child;
						}, ctx);
						if (result === "running") return { status: "running" };
						if (result === "stale") return { status: "stale" };
						if (!current() || pending?.ticket !== ticket) return { status: "stale" };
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
				fresh: async (_args, ctx) => {
					const { open } = await get(ctx);
					if (!current())
						await until(
							settings,
							(s) => !!s && (s.ended || (s.known && s.main === conversation)),
							withAbortSignal(AbortSignal.timeout(5000), ctx),
						);
					await open.ready(ctx);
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
