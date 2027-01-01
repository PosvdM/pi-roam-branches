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
	CloseIcon,
	type ConversationView,
	createPortal,
	ErrorLine,
	type Held,
	type LiveState,
	SheetFrame,
	useAction,
	useHeld,
	useHost,
	useMe,
	useSheet,
	useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import { type SessionAgent, useSessionAgent } from "@earendil-works/pi-roam/v1/web/sessions";
import {
	Composer,
	type ComposerButtonProps,
	type ComposerHandle,
	type ComposerSegment,
	composerPart,
} from "@earendil-works/pi-roam/v1/web/transcript";
import {
	memo,
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useReducer,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { handSpot, type Spot, useLanding } from "./anchor.ts";
import { Branches, type Catalog, type Message, type Move, type Plan, type Retry, type Unfinished } from "./contract.ts";
import { Library, Removal } from "./library.tsx";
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
	generate: NonNullable<Held<typeof Branches>["can"]["send"]>;
	answer: number;
	configure: NonNullable<SessionAgent["can"]["configure"]>;
	send: NonNullable<Feed["send"]>;
	stop: NonNullable<Feed["stop"]>;
	running: boolean;
	failure: number;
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
	const { configure: api, send: generate } = remote.held.can;
	const { send, stop } = feed.held.can;
	const view = feed.held.data.view as ConversationView | null;
	if (!api || !generate || !send || !stop || !view) return null;
	const live = view.docs["pi.live"] as LiveState | undefined;
	return (
		<Panel
			{...props}
			person={me.person}
			{...{ configure, api, generate, send, stop }}
			answer={view.entries.findLast((e) => e.kind === "pi.assistant")?.id ?? 0}
			running={!!live?.run}
			failure={live?.run ? 0 : (live?.runFailure?.taskId ?? 0)}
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

// 相邻的文字可能被编辑器合并或拆开，提及和附件按身份比较。
function signature(parts: readonly (SendPart | ComposerSegment)[], loose = false) {
	const all: unknown[] = [];
	for (const part of parts) {
		if (typeof part !== "string") all.push([part.type, part.label, part.subject]);
		else if (typeof all.at(-1) === "string") all.push(`${all.pop()}${part}`);
		else all.push(part);
	}
	return JSON.stringify(
		loose ? all.map((part) => (typeof part === "string" ? part.replace(/\s+/g, "") : part)).filter(Boolean) : all,
	);
}
const RETRY_ISSUES: Record<Exclude<Retry, "started" | "branch">, string> = {
	running: "对话正在运行，请先停止。",
	reconnecting: "正在自动重连，无需重新发送。",
	stale: "对话已有变化，请查看最新回复。",
	busy: "另一台设备正在切换分支，请稍后重试。",
	queued: "还有消息在排队，请先处理排队的消息。",
	model: "模型选择尚未生效，请确认模型后重试。",
};

// setMain 会卸载整个会话视图。只在发起操作的页面交接一次，刷新或从另一台设备打开不会触发重发。
type Delivery = { message: Message; resend: boolean };
type Transfer = (Delivery | { ticket: string; remove: boolean }) & { confirmed: Promise<boolean>; deadline: number };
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
	{ session, person, conversation, send, api, generate, insert, focus, latest }: Controls,
	report: (text: string) => void,
	refresh: () => void,
	recipient: (restored: { to: Message["to"]; latest: number }) => void,
) {
	const box = inbox(useHost());

	const { run, pending: sending } = useAction(send);
	const { run: start, pending: starting } = useAction(generate);
	const { overlap, pending: finishing } = useAction(api);
	useEffect(() => {
		const key = `${person}/${session}/${conversation}`;
		const item = box.get(key);
		if (!item) return;
		box.delete(key);
		if ("ticket" in item) {
			const params = { ticket: item.ticket };
			const complete = item.remove ? overlap : start;
			void complete(async (ctx) => {
				try {
					if ((await item.confirmed) && Date.now() <= item.deadline) {
						const done = item.remove ? await api.finish(params, ctx) : await generate.start(params, ctx);
						if (done) return;
					}
					throw new Error(item.remove ? "未能确认删除，请核对分支列表。" : "请核对当前分支、模型和消息。");
				} catch (error) {
					// 交接失败时释放本次占位，让用户能立即切回原分支。
					await api.unlock(params, ctx).catch(() => {});
					throw error;
				}
			}).then((result) => {
				if (result.kind === "failed") report(item.remove ? result.error : `重新生成未确认。${result.error}`);
				if (item.remove) refresh();
			});
			return;
		}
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
	}, [
		api,
		box,
		conversation,
		focus,
		generate,
		start,
		insert,
		latest,
		overlap,
		person,
		recipient,
		refresh,
		report,
		run,
		send,
		session,
	]);
	// 主对话已切换时，删除或重答可能还在等确认，分支按钮须等交接完成再启用。
	return sending || starting || finishing;
}

// task 记录打开编辑框时已失败或停止的运行，过期后不能改为新建分支。
type Editing = { entry: number; message: Message; task: number };
type Page =
	| { kind: "tree" }
	| { kind: "remove"; plan: Plan }
	| { kind: "visit"; target: ConversationKey; spot?: Spot | undefined }
	| { kind: "regenerate"; entry: number }
	| ({ kind: "actions" | "recall" } & Editing);
const SHEET = "branches";
const Panel = memo(function Panel(props: Controls) {
	const { session, conversation, api, generate, configure, stop, running, failure, latest, person } = props;
	const host = useHost();
	const box = inbox(host);
	const [issue, setIssue] = useState<string>();
	const [restored, setRecipient] = useState<{ to: Message["to"]; latest: number }>();
	const recipient = restored?.latest === latest ? restored.to : undefined;
	const [revision, refreshList] = useReducer((n: number) => n + 1, 0);
	const incoming = useIncoming(props, setIssue, refreshList, setRecipient);
	const place = useWorkspace(session, ["info"]);
	const info = place.kind === "ready" ? place.held.data.info : undefined;
	const parent = useWorkspace(info?.parent ?? undefined, []);
	const held = parent.kind === "ready" ? parent.held : undefined;
	const removal = useAction(held);
	const permission = held?.can.move;
	const [anchor, setAnchor] = useState<HTMLSpanElement | null>(null);
	const [editing, setEditing] = useState<Editing>();
	const dock = anchor?.closest("[data-main-foot]") ?? null;
	useLanding(`${person}/${session}/${conversation}`, dock);
	const field = Field.useActions();
	const [catalog, setCatalog] = useState<Catalog>({ edges: [], hidden: [], root: "", recent: [], tips: [] });
	const tree = useMemo(() => treeOf(catalog, conversation), [catalog, conversation]);
	const sheet = useSheet();
	const [page, setPage] = useState<Page>({ kind: "tree" });
	const read = useAction(api);
	const change = useAction(api);
	const activate = useAction(configure);
	const halt = useAction(stop);
	const resume = useAction(generate);
	const { overlap } = useAction(api);
	const busy = incoming || change.pending || read.pending || resume.pending;
	const [known, setFailed] = useState<Unfinished>();
	const failed = failure && known?.task === failure && !known.stopped ? known : undefined;
	// biome-ignore lint/correctness/useExhaustiveDependencies: 重试未启动时重新核对失败的提问。
	useEffect(() => {
		if (!failure) return;
		let ignore = false;
		void overlap((ctx) => api.unfinished({}, ctx)).then((result) => {
			if (!ignore && result.kind === "done") setFailed(result.value);
		});
		return () => {
			ignore = true;
		};
	}, [api, overlap, failure, revision]);
	const waiting = catalog.edges.find((e) => e.child === conversation && !e.replacement);
	const refresh = !!waiting && (waiting.answer ? !running && props.answer > waiting.anchor : latest > waiting.anchor);
	const expanded = sheet.isOpen(SHEET) && page.kind === "tree";
	useEffect(() => {
		window.addEventListener("focus", refreshList);
		return () => window.removeEventListener("focus", refreshList);
	}, []);
	// biome-ignore lint/correctness/useExhaustiveDependencies: 在撤回后首次发言、打开分支列表时重新读取分叉点。
	useEffect(() => {
		let ignore = false;
		void overlap((ctx) => api.list({ details: expanded }, ctx)).then((result) => {
			if (ignore) return;
			if (result.kind === "done") setCatalog(result.value);
			else setIssue(result.error);
		});
		return () => {
			ignore = true;
		};
	}, [api, overlap, refresh, expanded, revision]);
	const remove = async (target: ConversationKey, entry: number) => {
		setIssue(undefined);
		const result = await read.run((ctx) => api.plan({ target, entry }, ctx));
		if (result.kind === "failed") {
			setIssue(result.error);
			refreshList();
		}
		if (result.kind !== "done") return;
		setPage({ kind: "remove", plan: result.value });
		if (!sheet.isOpen(SHEET)) sheet.open(SHEET);
	};
	const restore = async (target: ConversationKey) => {
		setIssue(undefined);
		const result = await change.run((ctx) => api.restore({ target }, ctx));
		if (result.kind === "failed") setIssue(result.error);
		else if (result.kind !== "done" || !result.value) setIssue("列表已变化，请重新选择分支。");
		refreshList();
	};
	const open = async (entry: number, kind: "edit" | "recall" | "actions") => {
		setIssue(undefined);
		const data = await read.run(async (ctx) => {
			const id = entry || (await api.last({}, ctx));
			if (!id) return;
			const [message, last] = await Promise.all([api.original({ entry: id }, ctx), api.unfinished({}, ctx)]);
			return { entry: id, message, task: last.entry === id ? last.task : 0 };
		});
		if (data.kind === "failed") setIssue(data.error);
		if (data.kind !== "done" || !data.value) return;
		if (kind === "edit") setEditing(data.value);
		else {
			setPage({ kind, ...data.value });
			sheet.open(SHEET);
		}
	};
	const shortcut = useRef(open);
	useLayoutEffect(() => {
		shortcut.current = open;
	});
	const blocked = busy || !!editing || sheet.isOpen(SHEET);
	useEffect(() => {
		const prompt = dock?.querySelector<HTMLElement>("[data-message]");
		if (!prompt || blocked) return;
		const key = (e: KeyboardEvent) => {
			if (
				e.key !== "ArrowUp" ||
				e.defaultPrevented ||
				e.isComposing ||
				e.keyCode === 229 ||
				e.repeat ||
				e.ctrlKey ||
				e.metaKey ||
				e.altKey ||
				e.shiftKey ||
				prompt.hasAttribute("data-popup-open") ||
				field.getValue().length
			)
				return;
			e.preventDefault();
			void shortcut.current(0, "edit");
		};
		prompt.addEventListener("keydown", key);
		return () => prompt.removeEventListener("keydown", key);
	}, [dock, blocked, field]);
	const move = async (action: Move, transfer?: Delivery, spot?: Spot) => {
		setIssue(undefined);
		const result = await change.run(async (ctx) => {
			let next = await api.prepare(action, ctx);
			if (next.status === "confirm" && action.kind === "regenerate") return { entry: action.entry };
			if (next.status === "running" && running) {
				const stopped = await halt.run((c) => stop.abort(c));
				if (stopped.kind !== "done") throw new Error(stopped.kind === "busy" ? "正在停止" : stopped.error);
				next = await api.prepare(action, ctx);
			}
			if (next.status === "removed") return { removed: true } as const;
			if (next.status === "permanent") {
				const ticket = next.ticket;
				try {
					if (
						action.kind !== "remove" ||
						!action.plan.permanent ||
						!permission ||
						!info ||
						info.workspace !== session
					)
						throw new Error("不能删除此会话，请核对权限和分支。");
					const gone = await removal.run((c) => permission.removeWorkspace({ workspace: session }, c));
					if (gone.kind !== "done") throw new Error(gone.kind === "failed" ? gone.error : "正在删除会话");
					return;
				} catch (error) {
					await api.unlock({ ticket }, ctx).catch(() => {});
					throw error;
				}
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
			if (transfer || action.kind === "regenerate" || action.kind === "remove") {
				box.set(key, {
					...(transfer ?? { ticket, remove: action.kind === "remove" }),
					confirmed: promise,
					deadline: Date.now() + 15000,
				});
				// 页面离开时不在后台发送。很晚才挂载的输入框只能接收草稿。
				setTimeout(() => resolve(false), 15000);
				setTimeout(() => box.delete(key), 300000);
			}
			handSpot(host, key, spot);
			try {
				const changed = await activate.run((c) => configure.setMain({ conversation: target }, c));
				if (changed.kind !== "done") throw new Error(changed.kind === "busy" ? "正在切换分支" : changed.error);
				resolve(true);
			} catch (error) {
				// 响应丢失时，服务器可能已经切换。保留交接供新输入框取回，禁止重发。
				resolve(false);
				handSpot(host, key);
				// 切换成功后，新主对话的第一次操作自然接替占位。只在失败时主动解除。
				await api.unlock({ ticket }, ctx).catch(() => {});
				throw error;
			}
		});
		if (result.kind === "done") {
			if (result.value?.removed) {
				setPage({ kind: "tree" });
				refreshList();
			} else if (result.value) {
				setPage({ kind: "regenerate", entry: result.value.entry });
				sheet.open(SHEET);
			} else if (sheet.isOpen(SHEET)) sheet.close();
			return;
		}
		const why = result.kind === "failed" ? result.error : "正在切换分支";
		setIssue(why);
		refreshList();
		if (transfer?.resend) throw new Error(why);
	};
	// 返回 false 表示这条消息不是最近一次未完成的提问，可以按编辑处理。
	const retry = async (entry: number, task: number) => {
		setIssue(undefined);
		const result = await resume.run(async (ctx) => {
			const state = await generate.resume({ entry, task }, ctx);
			if (state !== "running" || !running) return state;
			// 只在用户按下「停止并重发」时停止。操作期间若已答完，不再转入分叉流程。
			const stopped = await halt.run((c) => stop.abort(c));
			if (stopped.kind !== "done") throw new Error(stopped.kind === "busy" ? "正在停止" : stopped.error);
			const after = await generate.resume({ entry, task }, ctx);
			return after === "branch" ? "stale" : after;
		});
		let why = "正在重试";
		if (result.kind === "done") {
			if (result.value === "started") return true;
			if (result.value === "branch") return false;
			why = RETRY_ISSUES[result.value];
		} else if (result.kind === "failed") why = `重试未确认，请查看最新回复。${result.error}`;
		setIssue(why);
		refreshList();
		throw new Error(why);
	};
	const save = async (edited: Editing, parts: readonly SendPart[], changed: boolean) => {
		if (!changed && edited.message.to === "agent" && (await retry(edited.entry, edited.task))) {
			setEditing(undefined);
			return;
		}
		await move(
			{ kind: "fork", entry: edited.entry },
			{ resend: true, message: { ...edited.message, parts: [...parts] } },
		);
	};
	const visit = (target: ConversationKey, spot?: Spot) => {
		if (running) {
			setPage({ kind: "visit", target, spot });
			sheet.open(SHEET);
			return;
		}
		void move({ kind: "visit", target }, undefined, spot);
	};
	const link = useChannel();
	useLayoutEffect(() => {
		link.set({
			busy: busy || !!editing,
			count: tree.rows.length,
			open: () => {
				setIssue(undefined);
				setPage({ kind: "tree" });
				sheet.open(SHEET);
			},
		});
		return () => link.set(undefined);
	}, [link, busy, editing, tree.rows.length, sheet]);
	const error = issue;

	const recipientHint =
		recipient === "people"
			? "原消息发给了会话成员。再次发送前，请确认聊天模式。"
			: recipient === "agent" && dock?.querySelector('[data-composer-chat-mode="on"]')
				? "原消息发给了 Pi。再次发送前，请确认聊天模式。"
				: undefined;
	const title = {
		tree: "会话分支",
		visit: "切换分支",
		recall: "撤回消息",
		actions: "消息操作",
		remove:
			page.kind === "remove" && page.plan.permanent
				? "删除整个会话？"
				: page.kind === "remove" && page.plan.entry
					? "从这里删除？"
					: "删除分支？",
		regenerate: "重新生成",
	}[page.kind];
	const cancelEdit = () => {
		if (!busy) {
			setEditing(undefined);
			setIssue(undefined);
			props.focus();
		}
	};
	const close = () => {
		if (!busy) sheet.close();
	};
	return (
		<>
			<span hidden ref={setAnchor} data-branch-editing={editing ? "" : undefined} />
			<Rows
				{...{ dock, api, tree, open, visit }}
				busy={blocked}
				remove={(entry) => void remove(conversation, entry)}
				failed={failed}
				retry={({ entry, task }) => void retry(entry, task).catch(() => {})}
				regenerate={(entry) => void move({ kind: "regenerate", entry, confirmed: false })}
				editing={
					editing && {
						entry: editing.entry,
						editor: (
							<Editor
								{...{ session, conversation, busy, running }}
								close={cancelEdit}
								message={editing.message}
								unfinished={editing.task > 0}
								save={(parts, changed) => save(editing, parts, changed)}
							/>
						),
					}
				}
			/>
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
						<SheetBody
							{...{ conversation, tree, page, visit, running, move, busy, close, remove, restore }}
							name={info?.name ?? "当前会话"}
							canDelete={!!permission}
							choose={(kind, selected) => {
								if (kind === "recall") setPage({ ...selected, kind });
								else {
									close();
									setEditing(selected);
								}
							}}
						/>
						<ErrorLine text={error} />
					</div>
				</SheetFrame>
			)}
		</>
	);
});

type SheetProps = Pick<Controls, "conversation" | "running"> & {
	name: string;
	canDelete: boolean;
	remove: (target: ConversationKey, entry: number) => void;
	restore: (target: ConversationKey) => void;
	choose: (kind: "edit" | "recall", selected: Editing) => void;
	tree: ReturnType<typeof treeOf>;
	page: Page;
	visit: (target: ConversationKey) => void;
	move: (action: Move, transfer?: Delivery, spot?: Spot) => Promise<void>;
	busy: boolean;
	close: () => void;
};
function SheetBody({
	conversation,
	choose,
	tree,
	page,
	visit,
	running,
	move,
	busy,
	close,
	name,
	canDelete,
	remove,
	restore,
}: SheetProps) {
	if (page.kind === "tree") return <Library {...{ tree, conversation, busy, visit, remove, restore }} />;
	if (page.kind === "remove")
		return <Removal {...{ name, canDelete, busy, close }} plan={page.plan} confirm={() => void move(page)} />;
	if (page.kind === "visit")
		return (
			<>
				<p>切换分支会停止当前回答，已执行的操作不会回滚。</p>
				<Confirm
					{...{ busy, close }}
					label="停止并切换"
					confirm={() => move({ kind: "visit", target: page.target }, undefined, page.spot)}
				/>
			</>
		);
	if (page.kind === "regenerate")
		return (
			<>
				<p>
					{running ? "将停止当前回答。" : ""}
					重新生成可能会再次调用工具，重复修改文件或执行外部操作。原分支和已执行的操作都会保留。
				</p>
				<Confirm
					{...{ busy, close }}
					label={running ? "停止并重新生成" : "重新生成"}
					confirm={() => move({ kind: "regenerate", entry: page.entry, confirmed: true })}
				/>
			</>
		);
	const sample = (
		<div className={styles.sample}>
			{page.message.parts.map((part) => (typeof part === "string" ? part : `@${part.label}`)).join("")}
		</div>
	);
	if (page.kind === "actions")
		return (
			<>
				{sample}
				<div className={styles.buttons}>
					<Button
						type="button"
						semantic="negative"
						hierarchy="tertiary"
						data-branch-choose="remove"
						disabled={busy}
						onClick={() => remove(conversation, page.entry)}
					>
						删除
					</Button>
					<Button
						type="button"
						hierarchy="secondary"
						disabled={busy}
						data-branch-choose="recall"
						onClick={() => choose("recall", page)}
					>
						撤回
					</Button>
					<Button type="button" disabled={busy} data-branch-choose="edit" onClick={() => choose("edit", page)}>
						编辑
					</Button>
				</div>
			</>
		);
	return (
		<>
			<p>
				{running ? "将停止当前回答。" : ""}
				原文会回到新分支的输入框，不会自动发送。原对话会保留，已执行的操作不会回滚。
			</p>
			<ChatHint message={page.message} />
			{sample}
			<Confirm
				{...{ busy, close }}
				label={running ? "停止并撤回" : "撤回"}
				confirm={() => move({ kind: "fork", entry: page.entry }, { message: page.message, resend: false })}
			/>
		</>
	);
}
function ChatHint({ message }: { message: Message }) {
	return (
		<>
			{message.to === "people" && <p>这是发给会话成员的聊天消息。</p>}
			{(message.chat || message.to === "people") && (
				<p data-branch-chat="">之前的成员聊天仍可见。新分支不会把这些聊天重新转给 Pi，请在消息中补上必要的信息。</p>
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
type FieldActions = ReturnType<typeof Field.useActions>;
function Buttons({
	busy,
	close,
	running,
	field,
}: Pick<SheetProps, "busy" | "close" | "running"> & { field: { current: FieldActions | null } }) {
	const actions = Field.useActions();
	const { empty } = Field.useStatus();
	// 子组件先于 Composer 的 ref 就绪，填入原文时即可读取编辑器里的实际内容。
	useLayoutEffect(() => {
		field.current = actions;
	}, [actions, field]);
	useLayoutEffect(() => {
		const frame = requestAnimationFrame(() => actions.focus({ at: "end" }));
		return () => cancelAnimationFrame(frame);
	}, [actions]);
	return (
		<div className={styles.buttons}>
			<Button type="button" hierarchy="secondary" disabled={busy} data-branch-cancel="" onClick={close}>
				取消
			</Button>
			<Button type="button" pending={busy} disabled={empty} data-branch-save="" onClick={() => actions.submit()}>
				{running ? "停止并重发" : "重新发送"}
			</Button>
		</div>
	);
}
function Editor({
	session,
	conversation,
	running,
	busy,
	close,
	message,
	unfinished,
	save,
}: Pick<Controls, "session" | "conversation" | "running"> & {
	busy: boolean;
	close: () => void;
	message: Message;
	unfinished: boolean;
	save: (parts: readonly SendPart[], changed: boolean) => Promise<void>;
}) {
	const editor = useRef<HTMLFieldSetElement>(null);
	useLayoutEffect(() => {
		const reveal = () => editor.current?.scrollIntoView({ block: "nearest", behavior: "instant" });
		const frame = requestAnimationFrame(reveal);
		window.addEventListener("resize", reveal);
		return () => {
			cancelAnimationFrame(frame);
			window.removeEventListener("resize", reveal);
		};
	}, []);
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
	const field = useRef<FieldActions | null>(null);
	const unchanged = useRef(new Set([signature(message.parts)]));
	const fill = useCallback(
		(handle: ComposerHandle | null) => {
			// 附件功能就绪时会换一个句柄，不能把原文再插一遍。
			if (!handle || initial.current) return;
			initial.current = handle;
			if (message.parts.length === 1 && typeof message.parts[0] === "string") handle.fill(message.parts[0]);
			else {
				handle.insert(segments(message.parts));
				// Roam 插入提及时会在两侧补空格，不能算作用户的修改。除空格外有任何缺失，都不能当作原文。
				const value = field.current?.getValue() as ComposerSegment[] | undefined;
				if (value && signature(value, true) === signature(message.parts, true))
					unchanged.current.add(signature(value));
			}
		},
		[message],
	);
	return (
		<fieldset
			className={styles.editor}
			aria-label="编辑消息"
			data-branch-page="edit"
			inert={busy}
			ref={editor}
			onKeyDown={(e) => {
				if (
					e.key !== "Escape" ||
					e.defaultPrevented ||
					e.nativeEvent.isComposing ||
					e.nativeEvent.keyCode === 229 ||
					editor.current?.querySelector("[data-popup-open]")
				)
					return;
				e.preventDefault();
				e.stopPropagation();
				close();
			}}
		>
			<Composer
				draft={draft}
				where={{ workspace: session, session, conversation }}
				ref={fill}
				slots={["suggestions", "attach"]}
				send={async (parts) => {
					if (mounted.current && !busy) await save(parts, !unchanged.current.has(signature(parts)));
				}}
				footer={<Buttons {...{ busy, close, running, field }} />}
			/>
			<p>
				{unfinished ? "内容未改时在原处继续。修改后会新建分支，" : "发送后"}
				保留原分支，不会撤销已执行的操作。
			</p>
			<ChatHint message={message} />
		</fieldset>
	);
}
export default defineFacet((_, self) => {
	composerPart(self, { slot: "controls", part: branches.id("switch"), component: Trigger });
	composerPart(self, { slot: "below", part: branches.id("controller"), component: Part });
});
