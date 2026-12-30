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
	before: str(),
	after: str(),
});
export type Edge = Static<typeof Edge>;
const Move = union([obj({ kind: lit("fork"), entry }), obj({ kind: lit("visit"), target: ConversationKey })]);
export type Move = Static<typeof Move>;
export const Branches = branches.remote("tree", {
	version: 1,
	params: { session: SessionId, conversation: ConversationKey },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	methods: {
		list: method(obj({}), arr(Edge)),
		original: method(obj({ entry }), Message),
		prepare: method(
			Move,
			union([
				obj({ status: lit("ready"), target: ConversationKey, ticket: str() }),
				obj({ status: oneOf("running", "stale", "busy") }),
			]),
		),
		unlock: method(obj({ ticket: str() })),
		fresh: method(obj({}), bool()),
	},
	ticks: { configure: { gives: ["list", "original", "prepare", "unlock", "fresh"] } },
});
