import {
	arr,
	bool,
	int,
	lit,
	method,
	obj,
	oneOf,
	opt,
	Session,
	SessionId,
	type Static,
	str,
	union,
} from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { SendPart, SendTo } from "@earendil-works/pi-roam/v1/sessions";
import { branches } from "./plugin.ts";

const entry = int({ min: 1, max: Number.MAX_SAFE_INTEGER });
const Message = obj({ parts: arr(SendPart), to: SendTo, chat: bool() });
export type Message = Static<typeof Message>;
// anchor 是保留的最后一条记录。第一条消息之前没有记录，用 0 表示。
const Edge = obj({
	base: ConversationKey,
	parent: ConversationKey,
	child: ConversationKey,
	anchor: int({ min: 0 }),
	original: entry,
	replacement: int({ min: 0 }),
	answer: bool(),
	before: str(),
	after: str(),
});
export type Edge = Static<typeof Edge>;
const Tip = obj({
	key: ConversationKey,
	state: oneOf("idle", "running", "failed", "stopped"),
	text: str(),
});
const Catalog = obj({
	edges: arr(Edge),
	hidden: arr(ConversationKey),
	root: str(),
	recent: arr(ConversationKey),
	tips: arr(Tip),
});
export type Catalog = Static<typeof Catalog>;
const cut = { target: ConversationKey, entry: int({ min: 0, max: Number.MAX_SAFE_INTEGER }) };
const Plan = obj({ ...cut, answer: bool(), tail: int({ min: 0 }), stamp: str(), permanent: bool(), preview: str() });
export type Plan = Static<typeof Plan>;
const Move = union([
	obj({ kind: lit("remove"), plan: Plan }),
	obj({ kind: lit("fork"), entry }),
	obj({ kind: lit("visit"), target: ConversationKey }),
	obj({ kind: lit("regenerate"), entry, confirmed: bool() }),
]);
export type Move = Static<typeof Move>;
// task 是最近一次未完成运行的编号，stopped 表示由用户停止。没有可继续的提问时，两个编号都为 0。
const Unfinished = obj({ entry: int({ min: 0 }), task: int({ min: 0 }), tools: bool(), stopped: bool() });
export type Unfinished = Static<typeof Unfinished>;
const Retry = oneOf("started", "branch", "running", "reconnecting", "stale", "busy", "queued", "model");
export type Retry = Static<typeof Retry>;
export const Branches = branches.remote("tree", {
	version: 3,
	params: { session: SessionId, conversation: ConversationKey },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	methods: {
		list: method(obj({ details: opt(bool()) }), Catalog),
		plan: method(obj(cut), Plan),
		finish: method(obj({ ticket: str() }), bool()),
		restore: method(obj({ target: ConversationKey }), bool()),
		original: method(obj({ entry }), Message),
		last: method(obj({}), int({ min: 0 })),
		targets: method(obj({ entries: arr(entry, { max: 64 }) }), arr(entry)),
		start: method(obj({ ticket: str() }), bool()),
		unfinished: method(obj({}), Unfinished),
		// task 为 0 表示打开编辑框时运行还没有结束。此时如果不是最近一次未完成的提问，返回 branch。
		resume: method(obj({ entry, task: int({ min: 0 }) }), Retry),
		prepare: method(
			Move,
			union([
				obj({ status: lit("ready"), target: ConversationKey, ticket: str() }),
				obj({ status: lit("permanent"), ticket: str() }),
				obj({ status: oneOf("removed", "running", "stale", "busy", "confirm") }),
			]),
		),
		unlock: method(obj({ ticket: str() })),
		fresh: method(obj({}), bool()),
	},
	ticks: {
		configure: {
			gives: [
				"list",
				"plan",
				"finish",
				"restore",
				"original",
				"last",
				"targets",
				"unfinished",
				"prepare",
				"unlock",
				"fresh",
			],
		},
		send: { gives: ["start", "resume"] },
	},
});
