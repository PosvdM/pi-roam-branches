import { Button, Composer as Field, IconButton } from "@earendil-works/elanor-react";
import {
	defineFacet,
	type Host,
	type JsonValue,
	type PersonId,
	type SessionId,
	uuidv7,
} from "@earendil-works/pi-roam/v1";
import { type ConversationKey, INPUT_ENTRY, inputAuthor } from "@earendil-works/pi-roam/v1/harness";
import { AgentConversation, ChatEntry, type SendPart } from "@earendil-works/pi-roam/v1/sessions";
import {
	CheckIcon,
	CloseIcon,
	type ConversationView,
	createPortal,
	ErrorLine,
	type Held,
	type LiveState,
	SheetFrame,
	SubdirectoryArrowRightIcon,
	useAction,
	useHeld,
	useHost,
	useMe,
	useSheet,
} from "@earendil-works/pi-roam/v1/web";
import { type SessionAgent, useSessionAgent } from "@earendil-works/pi-roam/v1/web/sessions";
import {
	Composer,
	type ComposerButtonProps,
	type ComposerHandle,
	type ComposerSegment,
	composerPart,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Branches, type Edge, type Message, type Move } from "./contract.ts";
import { branches } from "./plugin.ts";
import { Rows } from "./rows.tsx";
import { treeOf } from "./tree.ts";
import styles from "./web.module.css";

type API = NonNullable<Held<typeof Branches>["can"]["configure"]>;
type Feed = Held<typeof AgentConversation>["can"];
type Controls = {
	session: SessionId;
	conversation: ConversationKey;
	person: PersonId;
	api: API;
	configure: NonNullable<SessionAgent["can"]["configure"]>;
	send: NonNullable<Feed["send"]>;
	stop: NonNullable<Feed["stop"]>;
	running: boolean;
	latest: number;
	insert: ComposerButtonProps["insert"];
	focus: ComposerButtonProps["focus"];
};

// 窄屏可能把按钮移到「更多」弹层。弹层关闭会卸载按钮，控制器必须常驻在同一个输入框的 below 插槽。
type TriggerState = { open: () => void; busy: boolean; count: number };
function channel() {
	let value: TriggerState | undefined;
	const listeners = new Set<() => void>();
	return {
		read: () => value,
		subscribe: (notify: () => void) => {
			listeners.add(notify);
			return () => {
				listeners.delete(notify);
			};
		},
		set: (next: TriggerState | undefined) => {
			value = next;
			for (const f of listeners) f();
		},
	};
}
const channels = new WeakMap<object, ReturnType<typeof channel>>();
function useChannel() {
	const field = Field.useActions();
	let link = channels.get(field);
	if (!link) {
		link = channel();
		channels.set(field, link);
	}
	return link;
}
function Trigger() {
	const link = useChannel();
	const control = useSyncExternalStore(link.subscribe, link.read);
	if (!control) return null;
	return (
		<IconButton
			type="button"
			data-branch-tree=""
			aria-label="会话分支"
			hierarchy="tertiary"
			disabled={control.busy}
			title={`会话分支 · ${control.count}`}
			onClick={control.open}
		>
			<svg
				viewBox="0 0 24 24"
				aria-hidden="true"
				fill="none"
				stroke="currentColor"
				strokeWidth="1.8"
				strokeLinecap="round"
			>
				<circle cx="6" cy="5" r="2.5" />
				<circle cx="6" cy="19" r="2.5" />
				<circle cx="18" cy="5" r="2.5" />
				<path d="M6 7.5v9m12-9c0 6-12 2-12 9" />
			</svg>
		</IconButton>
	);
}
function Part({ where: { session, conversation }, insert, focus }: ComposerButtonProps) {
	if (!session || !conversation) return null;
	return <Main key={`${session}/${conversation}`} {...{ session, conversation, insert, focus }} />;
}
function Main(props: Pick<Controls, "session" | "conversation" | "insert" | "focus">) {
	const { session, conversation } = props;
	const agent = useSessionAgent(session, ["main"]);
	const me = useMe();
	const configure =
		agent.kind === "ready" && agent.held.data.main === conversation ? agent.held.can.configure : undefined;
	const target = configure ? { session, conversation } : undefined;
	const remote = useHeld(Branches, target, []);
	const feed = useHeld(AgentConversation, target, ["view"]);
	if (!configure || remote.kind !== "ready" || feed.kind !== "ready" || me?.kind !== "person") return null;
	const api = remote.held.can.configure;
	const { send, stop } = feed.held.can;
	const view = feed.held.data.view as ConversationView | null;
	if (!api || !send || !stop || !view) return null;
	const live = view.docs["pi.live"] as LiveState | undefined;
	return (
		<Panel
			{...props}
			person={me.person}
			{...{ configure, api, send, stop }}
			running={!!live?.run}
			latest={
				view.entries.findLast(
					(e) => ChatEntry.is(e) || (e.kind === INPUT_ENTRY && inputAuthor(e)?.kind === "person"),
				)?.id ?? 0
			}
		/>
	);
}

function segments(parts: readonly SendPart[]): ComposerSegment[] {
	return parts.map((part) =>
		typeof part === "string" ? part : { ...part, id: uuidv7(), subject: part.subject as JsonValue },
	);
}

// setMain 会卸载整个会话视图。只在发起操作的页面交接一次，刷新或从另一台设备打开不会触发重发。
type Delivery = { message: Message; resend: boolean };
type Transfer = Delivery & { confirmed: Promise<boolean>; deadline: number };
const transfers = new WeakMap<Host, Map<string, Transfer>>();
function inbox(host: Host) {
	let box = transfers.get(host);
	if (!box) {
		box = new Map();
		transfers.set(host, box);
	}
	return box;
}
function useIncoming(
	{ session, person, conversation, send, api, insert, focus, latest }: Controls,
	report: (text: string) => void,
	recipient: (restored: { to: Message["to"]; latest: number }) => void,
) {
	const box = inbox(useHost());

	const { run } = useAction(send);
	const { overlap } = useAction(api);
	useEffect(() => {
		const key = `${person}/${session}/${conversation}`;
		const item = box.get(key);
		if (!item) return;
		box.delete(key);
		const { message, resend } = item;
		const restore = (reason?: string) => {
			insert(segments(message.parts));
			focus();
			recipient({ to: message.to, latest });
			if (reason) report(reason);
		};
		void run(async (ctx) => {
			if (!resend) {
				restore();
				return;
			}
			if (!(await item.confirmed)) throw new Error("分支切换未确认");
			const result = await overlap((c) => api.fresh({}, c));
			if (result.kind === "failed") throw new Error(result.error);
			if (!result.value || Date.now() > item.deadline) throw new Error("分支切换超时或对话已有变化");
			await send.submit({ parts: message.parts, to: message.to, whenBusy: "steer", requestId: uuidv7() }, ctx);
		}).then((result) => {
			if (result.kind === "failed") restore(`重发未确认，请核对消息后再发送。${result.error}`);
		});
	}, [api, box, conversation, focus, insert, latest, overlap, person, recipient, report, run, send, session]);
}

type Page =
	| { kind: "tree" }
	| { kind: "visit"; target: ConversationKey }
	| { kind: "edit" | "recall"; entry: number; message: Message };
const SHEET = "branches";
const Panel = memo(function Panel(props: Controls) {
	const { session, conversation, api, configure, stop, running, latest, person } = props;
	const box = inbox(useHost());
	const [issue, setIssue] = useState<string>();
	const [restored, setRecipient] = useState<{ to: Message["to"]; latest: number }>();
	const recipient = restored?.latest === latest ? restored.to : undefined;
	useIncoming(props, setIssue, setRecipient);
	const [anchor, setAnchor] = useState<HTMLSpanElement | null>(null);
	const [edges, setEdges] = useState<Edge[]>([]);
	const tree = useMemo(() => treeOf(edges), [edges]);
	const sheet = useSheet();
	const [page, setPage] = useState<Page>({ kind: "tree" });
	const read = useAction(api);
	const change = useAction(api);
	const activate = useAction(configure);
	const halt = useAction(stop);
	const { overlap } = useAction(api);
	const busy = change.pending || read.pending;
	const waiting = edges.find((e) => e.child === conversation && !e.replacement);
	const refresh = !!waiting && latest > waiting.anchor;
	const expanded = sheet.isOpen(SHEET) && page.kind === "tree";
	// biome-ignore lint/correctness/useExhaustiveDependencies: 在撤回后首次发言、打开分支列表时重新读取分叉点。
	useEffect(() => {
		let ignore = false;
		void overlap((ctx) => api.list({}, ctx)).then((result) => {
			if (ignore) return;
			if (result.kind === "done") setEdges(result.value);
			else setIssue(result.error);
		});
		return () => {
			ignore = true;
		};
	}, [api, overlap, refresh, expanded]);
	const open = async (entry: number, kind: "edit" | "recall") => {
		setIssue(undefined);
		const data = await read.run((ctx) => api.original({ entry }, ctx));
		if (data.kind === "failed") setIssue(data.error);
		if (data.kind !== "done") return;
		setPage({ kind, entry, message: data.value });
		sheet.open(SHEET);
	};
	const move = async (action: Move, transfer?: Delivery) => {
		setIssue(undefined);
		const result = await change.run(async (ctx) => {
			let next = await api.prepare(action, ctx);
			if (next.status === "running" && running) {
				const stopped = await halt.run((c) => stop.abort(c));
				if (stopped.kind !== "done") throw new Error(stopped.kind === "busy" ? "正在停止" : stopped.error);
				next = await api.prepare(action, ctx);
			}
			if (next.status !== "ready")
				throw new Error(
					next.status === "busy"
						? "另一台设备正在切换分支，请稍后重试。"
						: next.status === "running"
							? "对话正在运行，请先停止。"
							: "对话已有变化，请重新选择消息。",
				);
			const { target, ticket } = next;
			const key = `${person}/${session}/${target}`;
			const { promise, resolve } = Promise.withResolvers<boolean>();
			if (transfer) {
				box.set(key, { ...transfer, confirmed: promise, deadline: Date.now() + 15000 });
				// 页面离开时不在后台发送。很晚才挂载的输入框只能接收草稿。
				setTimeout(() => resolve(false), 15000);
				setTimeout(() => box.delete(key), 300000);
			}
			try {
				const changed = await activate.run((c) => configure.setMain({ conversation: target }, c));
				if (changed.kind !== "done") throw new Error(changed.kind === "busy" ? "正在切换分支" : changed.error);
				resolve(true);
			} catch (error) {
				// 响应丢失时，服务器可能已经切换。保留交接供新输入框取回，禁止重发。
				resolve(false);
				// 切换成功后，新主对话的第一次操作自然接替占位。只在失败时主动解除。
				await api.unlock({ ticket }, ctx).catch(() => {});
				throw error;
			}
		});
		if (result.kind === "done") {
			sheet.close();
			return;
		}
		const why = result.kind === "failed" ? result.error : "正在切换分支";
		setIssue(why);
		if (transfer?.resend) throw new Error(why);
	};
	const visit = (target: ConversationKey) => {
		if (running) {
			setPage({ kind: "visit", target });
			sheet.open(SHEET);
			return;
		}
		void move({ kind: "visit", target });
	};
	const link = useChannel();
	useLayoutEffect(() => {
		link.set({
			busy,
			count: tree.rows.length,
			open: () => {
				setIssue(undefined);
				setPage({ kind: "tree" });
				sheet.open(SHEET);
			},
		});
		return () => link.set(undefined);
	}, [link, busy, tree.rows.length, sheet]);
	const error = issue;
	const dock = anchor?.closest("[data-main-foot]");
	const recipientHint =
		recipient === "people"
			? "原消息发给了会话成员。再次发送前，请确认聊天模式。"
			: recipient === "agent" && dock?.querySelector('[data-composer-chat-mode="on"]')
				? "原消息发给了 Pi。再次发送前，请确认聊天模式。"
				: undefined;
	const title =
		page.kind === "tree"
			? "会话分支"
			: page.kind === "visit"
				? "切换分支"
				: page.kind === "recall"
					? "撤回消息"
					: "编辑消息";
	const close = () => {
		if (!busy) sheet.close();
	};
	return (
		<>
			<span hidden ref={setAnchor} />
			<Rows anchor={anchor} tree={tree} busy={busy} open={open} visit={visit} />
			{(error || recipientHint) &&
				!sheet.isOpen(SHEET) &&
				dock &&
				createPortal(
					<div className={styles.warning} role={error ? "alert" : "status"} data-branch-notice="">
						<span>
							{error} {recipientHint}
						</span>
						<IconButton
							type="button"
							hierarchy="tertiary"
							aria-label="关闭"
							onClick={() => {
								setIssue(undefined);
								setRecipient(undefined);
							}}
						>
							<CloseIcon />
						</IconButton>
					</div>,
					dock,
				)}
			{sheet.isOpen(SHEET) && (
				<SheetFrame title={title} onClose={close}>
					<div className={styles.body} data-branch-page={page.kind}>
						<SheetBody {...{ session, conversation, tree, page, visit, running, move, busy, close }} />
						<ErrorLine text={error} />
					</div>
				</SheetFrame>
			)}
		</>
	);
});

type SheetProps = Pick<Controls, "session" | "conversation" | "running"> & {
	tree: ReturnType<typeof treeOf>;
	page: Page;
	visit: (target: ConversationKey) => void;
	move: (action: Move, transfer?: Delivery) => Promise<void>;
	busy: boolean;
	close: () => void;
};
function SheetBody({ session, conversation, tree, page, visit, running, move, busy, close }: SheetProps) {
	if (page.kind === "tree")
		return (
			<>
				<p>切换后，所有打开这个会话的人都会看到所选分支。已执行的操作不会回滚。</p>
				<div className={styles.tree}>
					{tree.rows.map(({ key, depth, edge }, index) => (
						<button
							key={key}
							type="button"
							disabled={busy || key === conversation}
							aria-current={key === conversation}
							data-branch-target={key}
							onClick={() => visit(key)}
							style={{ paddingInlineStart: `${Math.min(depth, 6) + 0.6}rem` }}
						>
							{edge && <SubdirectoryArrowRightIcon />}
							<span>
								{edge ? (
									<>
										<small>
											分支 {index} · 从「{edge.before}」分出
										</small>
										{edge.after || "未发送新消息"}
									</>
								) : (
									"原始对话"
								)}
							</span>
							{key === conversation && <CheckIcon />}
						</button>
					))}
				</div>
				{tree.rows.length === 1 && <p>编辑或撤回消息后，可以在这里切回原来的对话。</p>}
			</>
		);
	if (page.kind === "visit")
		return (
			<>
				<p>切换分支会停止当前回答，已执行的操作不会回滚。</p>
				<Confirm {...{ busy, close }} label="停止并切换" confirm={() => move(page)} />
			</>
		);
	const fork = (message: Message) =>
		move({ kind: "fork", entry: page.entry }, { message, resend: page.kind === "edit" });
	return (
		<>
			<p>
				{running ? "将停止当前回答。" : ""}
				{page.kind === "edit" ? "发送后从这里创建新分支。" : "原文会回到新分支的输入框，不会自动发送。"}
				原对话会保留，已执行的操作不会回滚。
			</p>
			{page.message.to === "people" && <p>这是发给会话成员的聊天消息。</p>}
			{(page.message.chat || page.message.to === "people") && (
				<p data-branch-chat="">之前的成员聊天仍可见。新分支不会把这些聊天重新转给 Pi，请在消息中补上必要的信息。</p>
			)}
			{page.kind === "recall" ? (
				<>
					<div className={styles.sample}>
						{page.message.parts.map((part) => (typeof part === "string" ? part : `@${part.label}`)).join("")}
					</div>
					<Confirm
						{...{ busy, close }}
						label={running ? "停止并撤回" : "撤回"}
						confirm={() => fork(page.message)}
					/>
				</>
			) : (
				<Editor
					{...{ session, conversation, busy, close }}
					message={page.message}
					save={(parts) => fork({ ...page.message, parts: [...parts] })}
				/>
			)}
		</>
	);
}
function Confirm({
	busy,
	close,
	label,
	confirm,
}: Pick<SheetProps, "busy" | "close"> & { label: string; confirm: () => Promise<void> }) {
	return (
		<div className={styles.buttons}>
			<Button type="button" hierarchy="secondary" disabled={busy} onClick={close}>
				取消
			</Button>
			<Button type="button" data-branch-confirm="" pending={busy} onClick={() => void confirm()}>
				{label}
			</Button>
		</div>
	);
}
function Buttons({ busy, close }: { busy: boolean; close: () => void }) {
	const actions = Field.useActions();
	const { empty } = Field.useStatus();
	return (
		<div className={styles.buttons}>
			<Button type="button" hierarchy="secondary" disabled={busy} data-branch-cancel="" onClick={close}>
				取消
			</Button>
			<Button type="button" pending={busy} disabled={empty} data-branch-save="" onClick={() => actions.submit()}>
				保存并发送
			</Button>
		</div>
	);
}
function Editor({
	session,
	conversation,
	busy,
	close,
	message,
	save,
}: Pick<Controls, "session" | "conversation"> & {
	busy: boolean;
	close: () => void;
	message: Message;
	save: (parts: readonly SendPart[]) => Promise<void>;
}) {
	const [draft] = useState(() => `posvdm.branches/${uuidv7()}`);
	const mounted = useRef(false);
	const initial = useRef<ComposerHandle | null>(null);
	useLayoutEffect(() => {
		mounted.current = true;
		return () => {
			mounted.current = false;
			queueMicrotask(() => {
				if (!mounted.current) initial.current?.fill("");
			});
		};
	}, []);
	const fill = useCallback(
		(handle: ComposerHandle | null) => {
			// 附件功能就绪时会换一个句柄，不能把原文再插一遍。
			if (!handle || initial.current) return;
			initial.current = handle;
			if (message.parts.length === 1 && typeof message.parts[0] === "string") handle.fill(message.parts[0]);
			else handle.insert(segments(message.parts));
		},
		[message],
	);
	return (
		<div className={styles.editor} inert={busy}>
			<Composer
				draft={draft}
				where={{ workspace: session, session, conversation }}
				ref={fill}
				slots={["suggestions", "attach"]}
				send={async (parts) => {
					if (mounted.current && !busy) await save(parts);
				}}
				footer={<Buttons busy={busy} close={close} />}
			/>
		</div>
	);
}
export default defineFacet((_, self) => {
	composerPart(self, { slot: "controls", part: branches.id("switch"), component: Trigger });
	composerPart(self, { slot: "below", part: branches.id("controller"), component: Part });
});
