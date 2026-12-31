import {
	arr,
	bool,
	int,
	lit,
	method,
	obj,
	oneOf,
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
	child: ConversationKey,
	anchor: int({ min: 0 }),
	original: entry,
	replacement: int({ min: 0 }),
	answer: bool(),
	before: str(),
	after: str(),
});
export type Edge = Static<typeof Edge>;
const Move = union([
	obj({ kind: lit("fork"), entry }),
	obj({ kind: lit("visit"), target: ConversationKey }),
	obj({ kind: lit("regenerate"), entry, confirmed: bool() }),
]);
export type Move = Static<typeof Move>;
export const Branches = branches.remote("tree", {
	version: 2,
	params: { session: SessionId, conversation: ConversationKey },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	methods: {
		list: method(obj({}), arr(Edge)),
		original: method(obj({ entry }), Message),
		last: method(obj({}), int({ min: 0 })),
		targets: method(obj({ entries: arr(entry, { max: 64 }) }), arr(entry)),
		start: method(obj({ ticket: str() }), bool()),
		prepare: method(
			Move,
			union([
				obj({ status: lit("ready"), target: ConversationKey, ticket: str() }),
				obj({ status: oneOf("running", "stale", "busy", "confirm") }),
			]),
		),
		unlock: method(obj({ ticket: str() })),
		fresh: method(obj({}), bool()),
	},
	ticks: {
		configure: { gives: ["list", "original", "last", "targets", "prepare", "unlock", "fresh"] },
		send: { gives: ["start"] },
	},
});
