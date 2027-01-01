import assert from "node:assert/strict";
import { copyFile, cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test, { after, before } from "node:test";
import { BACKGROUND_CONTEXT as context, sessionOf, until, withTicks } from "@earendil-works/pi-roam/v1";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { AgentConversation, SessionControl, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	DESKTOP,
	ids,
	openPage,
	owner,
	PHONE,
	person,
	ROOT_CONVERSATION,
	TEST_MODEL_PROVIDER,
	testModelProvider,
	thingsStore,
} from "@earendil-works/pi-roam/v1/testing";
import { Branches } from "../contract.ts";
import pkg from "../package.json" with { type: "json" };

let dir;
let plugin;
let provider;
const companions = [];
before(async () => {
	dir = await mkdtemp(join(tmpdir(), "pi-roam-branches-"));
	plugin = join(dir, pkg.name);
	provider = join(dir, "test-provider");
	await mkdir(plugin);
	if (process.env.BRANCH_COMPANIONS) {
		for (const name of ["pi-roam-chat-width", "pi-roam-continue", "pi-roam-wakeup"]) {
			const folder = join(dir, name);
			await cp(join(process.env.BRANCH_COMPANIONS, name), folder, { recursive: true });
			companions.push(folder);
		}
	}
	for (const file of ["package.json", "README.md", "LICENSE", ...pkg.files]) {
		await cp(resolve(import.meta.dirname, "..", file), join(plugin, file));
	}
	await cp(TEST_MODEL_PROVIDER, provider, { recursive: true });
	await copyFile(join(import.meta.dirname, "provider.ts"), join(provider, "worker.ts"));
});
after(async () => {
	if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 3 });
});

const final = '[data-transcript-answer="final"]';
async function session(t, plugins = [plugin], models = provider) {
	const page = await openPage(
		{
			plugins: [...plugins, ...companions],
			shipped: [models],
			leaveOut: process.platform === "win32" ? ["ssh"] : [],
			as: owner,
			viewport: DESKTOP,
			colorScheme: "dark",
		},
		context,
	);
	t.after(() => page.close(context));
	const { server, as, browser: b } = page;
	const { pi } = await thingsStore(server.host, context);
	const id = await testModelProvider(server, { workspace: pi, by: as }, context);
	const model = { provider: id, model: ids.model("faux-1"), thinking: "off" };
	const { workspace } = await server.host.root(
		async (ctx) =>
			makeWorkspace(
				await ctx.get(Things, {}),
				SessionWorkspace,
				{
					name: "Branches",
					workspace: pi,
					input: { model },
					by: { kind: "person", person: as.person },
				},
				ctx,
			),
		context,
	);
	await page.open(`/w/${pi}/${workspace}`);
	await b.settled("[data-message]");
	const snap = async (name) => {
		if (process.env.BRANCH_SHOT) await b.screenshot(`${process.env.BRANCH_SHOT}-${name}.png`);
	};
	const log = async () => {
		console.log(await b.evaluate("document.body.innerText.slice(-1500)"), b.errors, server.errors);
		await snap("failed");
	};
	const wait = async (js) => {
		try {
			await b.wait(
				`(${js}) || !!document.querySelector('[data-branch-page] [role=alert], [data-composer-field] [role=alert]')`,
			);
			assert.ok(await b.evaluate(`Boolean(${js})`), js);
		} catch (err) {
			await log();
			throw err;
		}
	};
	const answer = async (words) =>
		wait(`Array.from(document.querySelectorAll('${final}')).at(-1)?.textContent.includes('${words}')`);
	const send = async (value, expect) => {
		await b.type("[data-main-foot] [data-message]", value);
		await b.click("[data-main-foot] [data-composer-send]");
		if (expect) await answer(expect);
	};
	const click = async (selector) => {
		try {
			await b.click(selector);
		} catch (err) {
			await log();
			throw err;
		}
	};
	const action = async (i, type) => {
		await wait(`!!document.querySelectorAll('[data-branch-${type}]')[${i}]?.matches(':enabled')`);
		await b.evaluate(`document.querySelectorAll('[data-branch-${type}]')[${i}].click()`);
	};
	const edit = async (i, old, extra, expect, enter = false) => {
		await action(i, "edit");
		await wait(`document.querySelector('[data-branch-page="edit"] [data-message]')?.textContent.includes('${old}')`);
		await b.settled("[data-branch-save]");
		await snap("editor");
		assert.equal(
			await b.evaluate(`document.querySelector('[data-branch-page="edit"] [data-message]').textContent`),
			old,
		);
		await b.evaluate(
			`{const el=document.querySelector('[data-branch-page="edit"] [data-message]');el.focus();const sel=window.getSelection();sel.selectAllChildren(el);sel.collapseToEnd()}`,
		);
		await b.call("Input.insertText", { text: extra });
		if (enter) await b.enter();
		else await click("[data-branch-save]");
		await answer(expect);
	};
	await wait(`!!document.querySelector('[data-branch-tree]')`);
	return {
		b,
		workspace,
		target: { session: sessionOf(workspace), conversation: ROOT_CONVERSATION },
		server,
		as,
		snap,
		log,
		wait,
		answer,
		send,
		click,
		action,
		edit,
	};
}

test("中间消息分叉，保留旧对话、原草稿和工具结果，刷新后切换", async (t) => {
	const { b, server, send, edit, click, answer, snap, wait } = await session(t);
	await send("alpha", "see alpha");
	await send("beta", "see alpha|beta");
	await send("omega", "see alpha|beta|omega");
	await b.type("[data-main-foot] [data-message]", "unsent");
	await snap("origin");
	await edit(1, "beta", "X", "see alpha|betaX; tools=1; saved=true; answers=2");
	await wait(`!!document.querySelector('[data-branch-prev]:enabled')`);
	await snap("branch");
	await b.reload();
	await answer("see alpha|betaX;");
	await click("[data-branch-prev]:enabled");
	await answer("see alpha|beta|omega;");
	await wait(`document.querySelector('[data-main-foot] [data-message]')?.textContent.includes('unsent')`);
	await click("[data-branch-tree]");
	await wait(`document.querySelectorAll("[data-branch-target]").length===2`);
	await b.settled("[data-branch-target]");
	await snap("tree");
	assert.deepEqual(b.errors, []);
	assert.deepEqual(server.errors, []);
});

test("手机上撤回正在回答的第一条消息，恢复到草稿并重新发送", async (t) => {
	const { b, server, send, wait, click, snap, answer } = await session(t);
	await b.size(PHONE);
	await send("wait");
	await wait(`!!document.querySelector('[data-composer-stop]')`);
	await click("[data-branch-recall]");
	await b.settled("[data-branch-confirm]");
	await snap("phone");
	await click("[data-branch-confirm]");
	await wait(
		`document.querySelector('[data-main-foot] [data-message]')?.textContent==='wait' && !document.querySelector('[data-transcript-user]')`,
	);
	await snap("recalled");
	await send("X", "see waitX; tools=0");
	await wait(`!!document.querySelector('[data-branch-prev]:enabled')`);
	await snap("phone-answer");
	await click("[data-branch-prev]");
	await wait(`!!document.querySelector('[data-branch-next]:enabled')`);
	assert.equal(await b.evaluate(`document.querySelectorAll('${final}').length`), 0);
	await click("[data-branch-next]");
	await answer("see waitX;");
	assert.deepEqual(b.errors, []);
	assert.deepEqual(server.errors, []);
});

test("第一条反复编辑，同级、嵌套和继承位置的分支都能打开", async (t) => {
	const { b, server, send, edit, click, answer, snap, wait, action } = await session(t);
	await send("first", "see first;");
	await send("second", "see first|second;");
	await edit(0, "first", "A", "see firstA; tools=0; saved=false; answers=0");
	await edit(0, "firstA", "B", "see firstAB;");
	await wait(`document.querySelector('[data-branch-actions]')?.textContent.includes('3 / 3')`);
	await send("follow", "see firstAB|follow;");
	await edit(1, "follow", "up", "see firstAB|followup;");
	await wait(`document.querySelectorAll('[data-branch-prev]').length===2`);
	await action(0, "edit");
	await click("[data-branch-cancel]");
	await wait(`!document.querySelector('[data-branch-page]')`);
	await edit(0, "firstAB", "C", "see firstABC;");
	await click("[data-branch-tree]");
	await wait(`document.querySelectorAll('[data-branch-target]').length===5`);
	await b.settled("[data-branch-target]");
	await snap("nested");
	await b.evaluate(
		`Array.from(document.querySelectorAll('[data-branch-target]')).find(el=>el.textContent.includes('followup')).click()`,
	);
	await answer("see firstAB|followup;");
	await click("[data-branch-prev]");
	await answer("see firstA;");
	await click("[data-branch-prev]");
	await answer("see first|second;");
	assert.deepEqual(b.errors, []);
	assert.deepEqual(server.errors, []);
});

test("其他成员不能修改原作者的消息，多端同时点击只分一次，服务重启后分支仍可读取", async (t) => {
	const { server, as, b, target, workspace, send, wait, click, answer } = await session(t);
	await send("one", "see one;");
	await send("two", "see one|two;");
	const viewer = await person(server, { name: "Reader", in: [workspace], role: "viewer" }, context);
	const guest = await server.client(viewer, context);
	await guest.root(async (ctx) => {
		const read = withTicks(await ctx.get(AgentConversation, target), "read");
		assert.ok(read);
		assert.equal(withTicks(await ctx.get(Branches, target), "configure"), undefined);
	}, context);
	const client = await server.client(as, context);
	const entry = await client.root(async (ctx) => {
		const read = withTicks(await ctx.get(AgentConversation, target), "read");
		const view = await until(read.view, (v) => v?.entries.length >= 4, ctx);
		return view.entries.filter((e) => e.kind === "pi.harness.input").at(-1).id;
	}, context);
	const completed = await client.root(async (ctx) => {
		const feed = withTicks(await ctx.get(AgentConversation, target), "read");
		const view = await until(feed.view, (v) => v?.entries.at(-1)?.kind === "pi.assistant", ctx);
		return view.entries.at(-1).id;
	}, context);
	const attempt = { kind: "fork", entry };
	const editor = await person(server, { name: "Editor", in: [workspace], role: "editor" }, context);
	const other = await server.client(editor, context);
	await other.root(async (ctx) => {
		const api = withTicks(await ctx.get(Branches, target), "configure");
		assert.ok(api);
		await assert.rejects(api.original({ entry }, ctx));
		await assert.rejects(api.prepare(attempt, ctx));
		assert.deepEqual(await api.targets({ entries: [completed] }, ctx), []);
		await assert.rejects(api.prepare({ kind: "regenerate", entry: completed, confirmed: true }, ctx));
		assert.deepEqual((await api.list({}, ctx)).edges, []);
	}, context);
	const second = await server.client(as, context);
	await client.root(async (ctx) => {
		const api = withTicks(await ctx.get(Branches, target), "configure");
		await second.root(async (c) => {
			const another = withTicks(await c.get(Branches, target), "configure");
			const results = await Promise.all([api.prepare(attempt, ctx), another.prepare(attempt, c)]);
			assert.deepEqual(results.map((r) => r.status).sort(), ["busy", "ready"]);
			await api.unlock({ ticket: results.find((r) => r.status === "ready").ticket }, ctx);
		}, context);
		const rows = (await api.list({}, ctx)).edges;
		assert.equal(rows.length, 1);
		assert.equal(rows[0].original, entry);
		assert.equal(rows[0].replacement, 0);
	}, context);
	await click("[data-branch-tree]");
	await wait(`document.querySelectorAll('[data-branch-target]').length===2`);
	await click("[data-branch-target]:enabled");
	await wait(
		`document.querySelectorAll('[data-branch-actions]').length===1 && !document.querySelector('[data-branch-page]')`,
	);
	await send("three", "see one|three;");
	await client.root(async (ctx) => {
		const api = withTicks(await ctx.get(Branches, target), "configure");
		assert.equal((await api.prepare(attempt, ctx)).status, "stale");
	}, context);
	await click("[data-branch-prev]:enabled");
	await answer("see one|two;");
	assert.deepEqual(b.errors, []);
	assert.deepEqual(server.errors, []);
	const restarted = await server.restart(context);
	try {
		const connection = await restarted.client(as, context);
		await connection.root(async (ctx) => {
			const api = withTicks(await ctx.get(Branches, target), "configure");
			const edges = (await api.list({}, ctx)).edges;
			assert.equal(edges.length, 1);
			assert.equal(edges[0].after, "three");
			const visit = await api.prepare({ kind: "visit", target: edges[0].child }, ctx);
			assert.equal(visit.status, "ready");
			const feed = withTicks(await ctx.get(AgentConversation, { ...target, conversation: visit.target }), "read");
			const entries = await feed.entries({ limit: 20 }, ctx);
			assert.equal(entries.items.filter((e) => ["pi.harness.input", "pi.assistant"].includes(e.kind)).length, 4);
			assert.ok(JSON.stringify(entries).includes("see one|three;"));
			assert.ok(!JSON.stringify(entries).includes("see one|two;"));
		}, context);
		assert.deepEqual(restarted.errors, []);
	} finally {
		await restarted.close(context);
	}
});

test("提及保留身份，编辑取消不改历史，换模型后进入原分支实际使用所选模型", async (t) => {
	const { server, as, b, target, send, click, answer, action, wait } = await session(t);
	const client = await server.client(as, context);
	const parts = [
		"hi ",
		{ kind: "mention", type: "pi.mentions.party", subject: { kind: "person", person: as.person }, label: "Tester" },
		" world",
	];
	await client.root(async (ctx) => {
		const sender = withTicks(await ctx.get(AgentConversation, target), "send");
		await sender.submit({ parts, whenBusy: "steer", requestId: "mentions" }, ctx);
	}, context);
	await answer("see hi @Tester world;");
	await action(0, "edit");
	await click("[data-branch-cancel]");
	await wait(`!document.querySelector('[data-branch-page]')`);
	await client.root(async (ctx) => {
		const api = withTicks(await ctx.get(Branches, target), "configure");
		assert.deepEqual((await api.list({}, ctx)).edges, []);
	}, context);
	await action(0, "edit");
	await click("[data-branch-save]");
	await wait(`!!document.querySelector('[data-branch-prev]:enabled')`);
	await answer("see hi @Tester world;");
	await client.root(async (ctx) => {
		const api = withTicks(await ctx.get(Branches, target), "configure");
		const [edge] = (await api.list({}, ctx)).edges;
		const fork = withTicks(await ctx.get(Branches, { ...target, conversation: edge.child }), "configure");
		assert.deepEqual((await fork.original({ entry: edge.replacement }, ctx)).parts, parts);
		await click("[data-providers-model-trigger]");
		await click('[data-providers-model="faux-thinking"]');
		const feed = withTicks(await ctx.get(AgentConversation, { ...target, conversation: edge.child }), "read");
		await until(feed.view, (v) => v?.docs["pi.agent"]?.model?.modelId === "faux-thinking", ctx);
	}, context);
	await click("[data-branch-prev]");
	await wait(`!!document.querySelector('[data-branch-next]:enabled')`);
	await send("back", "world|back;");
	assert.ok(
		(await b.evaluate(`Array.from(document.querySelectorAll('${final}')).at(-1).textContent`)).includes(
			"model=faux-thinking",
		),
	);
	assert.deepEqual(b.errors, []);
	assert.deepEqual(server.errors, []);
});

test("与聊天宽度、一键继续、定时发送共存", { skip: !process.env.BRANCH_COMPANIONS }, async (t) => {
	const { b, server, send, edit, click, answer, wait, snap } = await session(t);
	await b.size({ ...DESKTOP, width: 2800 });
	await wait(`!!document.querySelector('[data-wakeup-clock]')`);
	await send("interrupt");
	await wait(`!!document.querySelector('[data-branch-retry]:enabled')`);
	await snap("retry-companions");
	await click("[data-continue-run]");
	await answer("see interrupt;");
	await edit(0, "interrupt", "ed", "see interrupted;");
	await wait(`!!document.querySelector('[data-branch-prev]:enabled')`);
	await snap("wide");
	const actions = await b.box("[data-branch-actions]");
	const message = await b.box("[data-transcript-user]");
	assert.ok(actions.y >= message.y + message.height - 1);
	assert.ok(actions.width > 900);
	await click("[data-branch-prev]");
	await answer("see interrupt;");
	assert.deepEqual(b.errors, []);
	assert.deepEqual(server.errors, []);
});

test("编辑从祖先继承的中间消息，撤回后保留旧分支和独立草稿", async (t) => {
	const { b, server, send, edit, action, wait, answer, click } = await session(t);
	await send("root", "see root;");
	await send("middle", "see root|middle;");
	await send("last", "see root|middle|last;");
	await edit(2, "last", "A", "see root|middle|lastA;");
	await edit(1, "middle", "B", "see root|middleB; tools=0; saved=false; answers=1");
	await b.type("[data-main-foot] [data-message]", "private draft");
	await action(1, "recall");
	await click("[data-branch-confirm]");
	const text = `document.querySelector('[data-main-foot] [data-message]')?.textContent`;
	await wait(`${text}==='middleB'`);
	await b.reload();
	await wait(`${text}==='middleB'`);
	await wait(`document.querySelectorAll('[data-transcript-user]').length===1`);
	await click("[data-branch-tree]");
	await wait(`document.querySelectorAll('[data-branch-target]').length===4`);
	await b.evaluate(
		`Array.from(document.querySelectorAll('[data-branch-target]')).find(el=>el.querySelector('[data-branch-excerpt]')?.textContent==='middleB').click()`,
	);
	await answer("see root|middleB;");
	await wait(`${text}==='private draft'`);
	await click("[data-branch-next]");
	await wait(`${text}==='middleB'`);
	await click("[data-branch-tree]");
	await click('[data-branch-target="1"]');
	await answer("see root|middle|last;");
	assert.deepEqual(b.errors, []);
	assert.deepEqual(server.errors, []);
});

test("历史分页后能改最早一屏的消息，不携带之后的聊天内容", async (t) => {
	const { b, server, as, target, send, wait, edit, click } = await session(t);
	await send("head", "see head;");
	await send("before", "see head|before;");
	const client = await server.client(as, context);
	await client.root(async (ctx) => {
		const sender = withTicks(await ctx.get(AgentConversation, target), "send");
		for (let i = 0; i < 56; i++)
			await sender.submit(
				{ parts: [`later ${i}`], to: "people", whenBusy: "steer", requestId: `history-${i}` },
				ctx,
			);
	}, context);
	await b.reload();
	await b.settled("[data-branch-tree]");
	await wait(`!!document.querySelector('[data-branch-actions]')`);
	// 加载前一页时，Roam 会把当前行留在原处。持续向上翻到开头，不能用屏幕外的 innerText 判断是否加载。
	const scroller = await b.box("[data-transcript-scroller]");
	for (let i = 0; i < 32; i++) {
		if (
			await b.evaluate(
				`document.querySelector('[data-transcript-edge="start"]') && document.body.innerText.includes('see head;')`,
			)
		)
			break;
		if (await b.evaluate(`!!document.querySelector('[data-transcript-load-earlier]')`))
			await click("[data-transcript-load-earlier]");
		else
			await b.call("Input.dispatchMouseEvent", {
				type: "mouseWheel",
				x: Math.round(scroller.x + scroller.width / 2),
				y: Math.round(scroller.y + scroller.height / 2),
				deltaX: 0,
				deltaY: -scroller.height * 3,
			});
		await b.evaluate(`new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done(true))))`);
	}
	await wait(
		`document.querySelectorAll('[data-branch-actions]').length===58 && document.body.innerText.includes('see head;')`,
	);
	await edit(1, "before", "Z", "see head|beforeZ; tools=0; saved=false; answers=1");
	assert.equal(await b.evaluate('document.querySelectorAll("[data-transcript-user]").length'), 2);
	await click("[data-branch-prev]:enabled");
	// 切换后停在分叉处，后文在屏幕外，innerText 读不到。
	await wait(`!!document.querySelector('[data-branch-next]:enabled')&&document.body.textContent.includes('later 55')`);
	assert.deepEqual(b.errors, []);
	assert.deepEqual(server.errors, []);
});

test("手机上入口收进更多菜单后仍可打开分支树，弹出键盘时可编辑并发送", async (t) => {
	const extra = join(dir, "aaa-controls");
	await mkdir(extra);
	await writeFile(
		join(extra, "plugin.json"),
		JSON.stringify({
			name: "aaa.controls",
			version: "1.0.0",
			title: "Controls",
			description: "两个测试按钮",
			requires: ["pi.transcript"],
		}),
	);
	await writeFile(
		join(extra, "web.tsx"),
		`import {defineFacet,plugin} from "@earendil-works/pi-roam/v1";
import {composerPart} from "@earendil-works/pi-roam/v1/web/transcript";
const controls=plugin("aaa.controls");
export default defineFacet((_,self)=>{for(const id of ["first","second"])composerPart(self,{slot:"controls",part:controls.id(id),component:()=> <button type="button">+</button>});});`,
	);
	const { b, server, send, click, wait, answer, snap } = await session(t, [extra, plugin]);
	await b.size(PHONE);
	await wait(
		`!document.querySelector('[data-branch-tree]') && !!document.querySelector('[data-composer-field] [data-composer-more]')`,
	);
	await send("wait");
	await wait(`!!document.querySelector('[data-composer-stop]')`);
	await click("[data-branch-edit]");
	const field = '[data-branch-page="edit"] [data-message]';
	await b.settled(field);
	await b.evaluate(
		`{const el=document.querySelector('${field}');el.focus();window.getSelection().selectAllChildren(el);}`,
	);
	await b.call("Input.insertText", { text: "ready" });
	await b.size({ ...PHONE, height: 495 });
	await wait(`!!document.querySelector('[data-branch-page] [data-keyboard-up] [data-message]:focus')`);
	await b.settled("[data-branch-save]");

	const save = await b.box("[data-branch-save]");
	await snap("keyboard");
	assert.ok(save.height > 10 && save.y >= 0 && save.y + save.height <= 495, JSON.stringify(save));
	await click("[data-branch-save]");
	await answer("see ready;");
	await b.size(PHONE);
	await wait(`!!document.querySelector('[data-branch-prev]:enabled')`);
	await click("[data-composer-field] [data-composer-more]");
	await click("[data-composer-more-popup] [data-branch-tree]");
	await b.settled('[data-branch-page="tree"]');
	await wait(
		`!document.querySelector('[data-composer-more-popup]')&&document.querySelectorAll('[data-branch-target]').length===2`,
	);
	await snap("overflow");
	await click("[data-branch-target]:enabled");
	await wait(`!!document.querySelector('[data-branch-next]:enabled')`);
	assert.deepEqual(b.errors, []);
	assert.deepEqual(server.errors, []);
});

test("分支切换已提交但响应丢失时只恢复编辑稿，不自动重发", async (t) => {
	const dropped = join(dir, "lost-response");
	await cp(plugin, dropped, { recursive: true });
	// 仅在隔离实例的插件副本里模拟服务器完成切换后，页面收不到确认。
	const file = join(dropped, "web.tsx");
	const src = await readFile(file, "utf8");
	assert.match(src, /resolve\(true\);/);
	await writeFile(file, src.replace("resolve(true);", 'throw new Error("unavailable");'));
	const { b, server, send, action, click, wait } = await session(t, [dropped]);
	await send("original", "see original;");
	await action(0, "edit");
	await b.settled("[data-branch-save]");
	await b.evaluate(
		`{const el=document.querySelector('[data-branch-page] [data-message]');el.focus();window.getSelection().selectAllChildren(el);}`,
	);
	await b.call("Input.insertText", { text: "amended" });
	await click("[data-branch-save]");
	await b.wait(
		`document.querySelector('[data-main-foot] [data-message]')?.textContent==='amended' && document.querySelector('[data-branch-notice]')?.textContent.includes('重发未确认')`,
	);
	assert.equal(await b.evaluate('document.querySelectorAll("[data-transcript-user]").length'), 0);
	await b.reload();
	await wait(`document.querySelector('[data-main-foot] [data-message]')?.textContent==='amended'`);
	assert.equal(await b.evaluate('document.querySelectorAll("[data-transcript-user]").length'), 0);
	assert.deepEqual(b.errors, []);
	assert.deepEqual(server.errors, []);
});

test("撤回后先收到插件提醒和其他成员发言，版本箭头对成员可见，编辑权限只给作者", async (t) => {
	const { server, workspace, target, as, send, click, wait, b, answer } = await session(t);
	await send("old", "see old;");
	await click("[data-branch-recall]");
	await click("[data-branch-confirm]");
	await wait(`document.querySelector('[data-main-foot] [data-message]')?.textContent==='old'`);
	const client = await server.client(as, context);
	const child = await client.root(async (ctx) => {
		const api = withTicks(await ctx.get(Branches, target), "configure");
		return (await api.list({}, ctx)).edges[0].child;
	}, context);
	await server.host.root(async (ctx) => {
		const control = await ctx.get(SessionControl, { session: target.session });
		await control.send(
			{
				conversation: child,
				author: { kind: "plugin", plugin: "posvdm.branches", name: "Notice" },
				requestId: "notice",
				text: "notice",
			},
			ctx,
		);
	}, context);
	await answer("see notice;");
	const other = await server.client(
		await person(server, { name: "Editor", in: [workspace], role: "editor" }, context),
		context,
	);
	await other.root(async (ctx) => {
		const sender = withTicks(await ctx.get(AgentConversation, { ...target, conversation: child }), "send");
		await sender.submit({ parts: ["guest"], to: "agent", whenBusy: "steer", requestId: "other" }, ctx);
	}, context);
	await answer("see notice|guest;");
	await wait(`!!document.querySelector('[data-branch-other] [data-branch-prev]:enabled')`);
	assert.equal(await b.evaluate('document.querySelectorAll("[data-branch-edit],[data-branch-recall]").length'), 0);
	await click("[data-branch-tree]");
	await wait(`document.querySelector('[data-branch-target][aria-current="true"]')?.textContent.includes('guest')`);
	await click("[data-branch-target]:enabled");
	await answer("see old;");
	assert.deepEqual(b.errors, []);
	assert.deepEqual(server.errors, []);
});

test("聊天摘要在分叉前明确提示，撤回成员聊天后提醒核对收件人", async (t) => {
	const { b, server, target, as, send, click, wait, action, answer } = await session(t);
	const client = await server.client(as, context);
	await client.root(async (ctx) => {
		const sender = withTicks(await ctx.get(AgentConversation, target), "send");
		await sender.submit({ parts: ["port8080"], to: "people", whenBusy: "steer", requestId: "chat" }, ctx);
	}, context);
	await send("go", "chat=true");
	await action(0, "regenerate");
	await wait(`!!document.querySelector('[data-branch-answer] [data-branch-prev]:enabled')`);
	await answer("chat=true");
	await action(1, "edit");
	await wait(`!!document.querySelector('[data-branch-chat]')`);
	await click("[data-branch-save]");
	await answer("see go;");
	await answer("chat=false");
	await action(0, "recall");
	await click("[data-branch-confirm]");
	await wait(
		`document.querySelector('[data-main-foot] [data-message]')?.textContent==='port8080'&&document.querySelector('[data-branch-notice]')?.textContent.includes('会话成员')`,
	);
	assert.equal(await b.evaluate('document.querySelectorAll("[data-transcript-user]").length'), 0);
	assert.deepEqual(b.errors, []);
	assert.deepEqual(server.errors, []);
});

test("从压缩前后分别编辑，仅包含分叉位置之前的摘要", async (t) => {
	const { b, server, target, as, send, edit, answer } = await session(t);
	await send("start", "see start;");
	await send("second", "see start|second;");
	const client = await server.client(as, context);
	await client.root(async (ctx) => {
		const api = withTicks(await ctx.get(AgentConversation, target), "configure");
		await api.compact({ instructions: "BRANCH_TEST_COMPACT" }, ctx);
	}, context);
	await send("third", "summary=true");
	await edit(2, "third", "X", "thirdX;");
	await answer("summary=true");
	await edit(1, "second", "Y", "see start|secondY; tools=0; saved=false; answers=1");
	await answer("summary=false");
	assert.deepEqual(b.errors, []);
	assert.deepEqual(server.errors, []);
});

test("原分支在后台收到请求后仍能切回停止，通知不改变同一条消息的版本分组", async (t) => {
	const { server, as, target, send, b, wait, click, edit, answer } = await session(t);
	await send("initial", "see initial;");
	await click("[data-branch-recall]");
	await click("[data-branch-confirm]");
	await wait(`document.querySelector('[data-main-foot] [data-message]')?.textContent==='initial'`);
	const client = await server.client(as, context);
	const child = await client.root(async (ctx) => {
		const api = withTicks(await ctx.get(Branches, target), "configure");
		return (await api.list({}, ctx)).edges[0].child;
	}, context);
	await server.host.root(async (ctx) => {
		const control = await ctx.get(SessionControl, { session: target.session });
		const author = { kind: "plugin", plugin: "posvdm.branches", name: "Notice" };
		await control.send({ conversation: child, author, requestId: "notice", text: "notice" }, ctx);
		await control.send({ conversation: target.conversation, author, requestId: "background", text: "wait" }, ctx);
	}, context);
	await answer("see notice;");
	await send("X", "see notice|initialX;");
	await edit(0, "initialX", "Y", "see notice|initialXY;");
	await wait(`document.querySelector('[data-branch-actions]')?.textContent.includes('3 / 3')`);
	await click("[data-branch-tree]");
	await click('[data-branch-target="1"]');
	await wait(
		`!!document.querySelector('[data-composer-stop]')&&!!document.querySelector('[data-branch-next]:enabled')`,
	);
	await click("[data-branch-next]");
	await click("[data-branch-confirm]");
	await answer("see notice|initialX;");
	assert.deepEqual(b.errors, []);
	assert.deepEqual(server.errors, []);
});

test("撤回后先通过小组件发送，输入框的第一条消息自动显示版本箭头", async (t) => {
	const { server, as, target, send, b, wait, click, answer } = await session(t);
	await send("old", "see old;");
	await click("[data-branch-recall]");
	await click("[data-branch-confirm]");
	await wait(`document.querySelector('[data-main-foot] [data-message]')?.textContent==='old'`);
	await server.host.root(async (ctx) => {
		const control = await ctx.get(SessionControl, { session: target.session });
		await control.send(
			{
				author: { kind: "person", person: as.person, name: "Tester" },
				requestId: "widget",
				text: "widget",
				entry: {
					kind: "pi.html-widgets.send",
					data: { widget: crypto.randomUUID(), name: "Form", version: 1, json: "{}" },
				},
			},
			ctx,
		);
	}, context);
	await answer("see widget;");
	await b.settled("[data-transcript-drawn]");
	assert.equal(await b.evaluate(`document.querySelectorAll('[data-branch-edit]').length`), 0);
	await send("X", "see widget|oldX;");
	await b.wait(`!!document.querySelector('[data-branch-prev]:enabled')`);
	await click("[data-branch-prev]:enabled");
	await answer("see old;");
	assert.deepEqual(b.errors, []);
	assert.deepEqual(server.errors, []);
});

test("历史重答沿用原问题和当前模型，问题与回答分别编号，支持连续重答、嵌套、刷新", async (t) => {
	const { b, server, as, target, send, edit, click, answer, action, wait, snap } = await session(t);
	await send("one", "see one;");
	await edit(0, "one", "B", "see oneB;");
	await send("later", "see oneB|later;");
	const client = await server.client(as, context);
	await client.root(async (ctx) => {
		const api = withTicks(await ctx.get(Branches, target), "configure");
		const [edge] = (await api.list({}, ctx)).edges;
		await click("[data-providers-model-trigger]");
		await click('[data-providers-model="faux-thinking"]');
		const feed = withTicks(await ctx.get(AgentConversation, { ...target, conversation: edge.child }), "read");
		await until(feed.view, (v) => v?.docs["pi.agent"]?.model?.modelId === "faux-thinking", ctx);
	}, context);
	await action(0, "regenerate");
	await answer("see oneB; tools=0; saved=false; answers=0; model=faux-thinking");
	const version = (kind, n) => wait(`document.querySelector('[data-branch-${kind}]')?.textContent.includes('${n}')`);
	await version("actions", "2 / 2");
	await version("answer", "2 / 2");
	await action(0, "regenerate");
	await version("answer", "3 / 3");
	await b.reload();
	await version("actions", "2 / 2");
	await version("answer", "3 / 3");
	await snap("versions");
	assert.equal(await b.evaluate('document.querySelectorAll("[data-transcript-user]").length'), 1);
	await click("[data-branch-answer] [data-branch-prev]");
	await version("answer", "2 / 3");
	await click("[data-branch-answer] [data-branch-prev]");
	await answer("see oneB|later;");
	await click("[data-branch-actions] [data-branch-prev]");
	await answer("see one;");
	await version("actions", "1 / 2");
	assert.equal(await b.evaluate('document.querySelectorAll("[data-branch-answer] [data-branch-prev]").length'), 0);
	assert.deepEqual(b.errors, []);
	assert.deepEqual(server.errors, []);
});

test("工具轮重答须确认，取消后不分叉，重新生成不混入原工具结果", async (t) => {
	const { b, server, as, target, send, click, answer, action, wait, snap } = await session(t);
	await send("alpha", "tools=1; saved=true");
	await action(0, "regenerate");
	await wait(`!!document.querySelector('[data-branch-page="regenerate"]')`);
	await b.escape();
	await wait(`!document.querySelector('[data-branch-page]')`);
	const client = await server.client(as, context);
	await client.root(async (ctx) => {
		const api = withTicks(await ctx.get(Branches, target), "configure");
		assert.deepEqual((await api.list({}, ctx)).edges, []);
	}, context);
	await action(0, "regenerate");
	await click("[data-branch-confirm]");
	await wait(`!!document.querySelector('[data-branch-answer] [data-branch-prev]:enabled')`);
	await answer("see alpha; tools=1; saved=true; answers=1");
	await snap("tool-retry");
	assert.deepEqual(b.errors, []);
	assert.deepEqual(server.errors, []);
});

test("空输入框上箭头原地编辑，Escape 不建分支，Enter 发送，草稿不受影响", async (t) => {
	const { b, server, send, wait, click, answer } = await session(t);
	await send("start", "see start;");
	const key = async () => {
		for (const type of ["keyDown", "keyUp"])
			await b.call("Input.dispatchKeyEvent", { type, code: "ArrowUp", key: "ArrowUp", windowsVirtualKeyCode: 38 });
	};
	const field = "[data-main-foot] [data-message]";
	const editor = '[data-row-key] [data-branch-page="edit"] [data-message]';
	await click(field);
	await key();
	await wait(`document.querySelector('${editor}:focus')?.textContent==='start'`);
	await b.call("Input.insertText", { text: "XYZ" });
	await wait(`document.querySelector('${editor}')?.textContent==='startXYZ'`);
	await b.escape();
	await wait(`!document.querySelector('${editor}')`);
	await b.type(field, "draft");
	await key();
	assert.equal(await b.evaluate(`!!document.querySelector('${editor}')`), false);
	await click("[data-branch-edit]");
	await wait(`document.querySelector('${editor}:focus')?.textContent==='start'`);
	await b.call("Input.insertText", { text: "OK" });
	await b.enter();
	await answer("see startOK;");
	await wait(`document.querySelector('[data-branch-actions]')?.textContent.includes('2 / 2')`);
	await click("[data-branch-prev]");
	await answer("see start;");
	await wait(`document.querySelector('${field}')?.textContent==='draft'`);
	assert.deepEqual(b.errors, []);
	assert.deepEqual(server.errors, []);
});

test("手机长按可选编辑和撤回，普通重答不弹窗", async (t) => {
	const { b, server, as, target, send, click, wait, snap } = await session(t);
	await b.size(PHONE);
	await send("long press", "see long press;");
	const client = await server.client(as, context);
	const held = async (newMessage = false) => {
		await wait(`!!document.querySelector('[data-branch-edit]:enabled')`);
		await b.settled('[data-transcript-user="own"]');
		const r = await b.box('[data-transcript-user="own"]');
		const point = { x: r.x + r.width - 60, y: r.y + r.height / 2 };
		await b.call("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
		if (newMessage) {
			await client.root(async (ctx) => {
				const sender = withTicks(await ctx.get(AgentConversation, target), "send");
				await sender.submit({ parts: ["chat"], to: "people", whenBusy: "steer", requestId: "chat" }, ctx);
			}, context);
			await wait(`document.querySelectorAll('[data-branch-actions]').length === 2`);
		}
		await wait(`!!document.querySelector('[data-branch-choose="edit"]')`);
		assert.equal(
			await b.evaluate(
				`document.querySelector('[data-transcript-user="own"]').dispatchEvent(new MouseEvent("contextmenu",{cancelable:true,bubbles:true}))`,
			),
			false,
		);
		await b.call("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
	};
	await held(true);
	await click('[data-branch-choose="edit"]');
	await wait(`document.querySelector('[data-branch-page="edit"] [data-message]')?.textContent==='long press'`);
	await b.settled("[data-branch-cancel]");
	await snap("pressed");
	await click("[data-branch-cancel]");
	await held();
	await click('[data-branch-choose="recall"]');
	await wait(`!!document.querySelector('[data-branch-page="recall"]')`);
	await b.escape();
	await click("[data-branch-regenerate]");
	await wait(`document.querySelector('[data-branch-answer]')?.textContent.includes('2 / 2')`);
	await snap("mobile-answer");
	await click("[data-branch-answer] [data-branch-prev]");
	await wait(`document.querySelector('[data-branch-answer]')?.textContent.includes('1 / 2')`);
	assert.deepEqual(b.errors, []);
	assert.deepEqual(server.errors, []);
});

test("重答切换未确认不启动，刷新和后续提问不补发，未完成的版本只进列表", async (t) => {
	const lost = join(dir, "retry-lost");
	await cp(plugin, lost, { recursive: true });
	const file = join(lost, "web.tsx");
	const source = await readFile(file, "utf8");
	assert.match(source, /resolve\(true\);/);
	await writeFile(file, source.replace("resolve(true);", 'throw new Error("unavailable");'));
	const { b, server, send, action, wait, click, answer } = await session(t, [lost]);
	await send("old", "see old;");
	await action(0, "regenerate");
	await wait(`document.querySelector('[data-branch-notice]')?.textContent.includes('重新生成未确认')`);
	await b.reload();
	await wait(`!!document.querySelector('[data-branch-edit]')`);
	assert.equal(await b.evaluate(`document.querySelectorAll('${final}').length`), 0);
	await send("next", "see old|next; tools=0; saved=false; answers=0");
	await click("[data-branch-tree]");
	await wait(
		`document.querySelector('[data-branch-target][aria-current="true"]')?.textContent.includes('未生成回答')`,
	);
	await click('[data-branch-target="1"]');
	await answer("see old;");
	await wait(`!!document.querySelector('[data-branch-regenerate]')`);
	assert.equal(await b.evaluate('document.querySelectorAll("[data-branch-prev]").length'), 0);
	assert.deepEqual(b.errors, []);
	assert.deepEqual(server.errors, []);
});

test("重答中途自动压缩仍显示回答版本，可以再次重答", async (t) => {
	const { b, server, as, target, send, action, answer, wait } = await session(t);
	await send("earlier", "see earlier;");
	await send("overflow", "see earlier|overflow;");
	await action(1, "regenerate");
	await answer("summary=true");
	const client = await server.client(as, context);
	await client.root(async (ctx) => {
		const api = withTicks(await ctx.get(Branches, target), "configure");
		const [edge] = (await api.list({}, ctx)).edges;
		assert.ok(edge.replacement > edge.anchor, JSON.stringify(edge));
	}, context);
	await wait(`document.querySelector('[data-branch-answer] [data-branch-prev]:enabled')`);
	await action(1, "regenerate");
	await wait(`Array.from(document.querySelectorAll('[data-branch-answer]')).at(-1)?.textContent.includes('3 / 3')`);
	assert.deepEqual(b.errors, []);
	assert.deepEqual(server.errors, []);
});

const erase = '[data-branch-erase="branch"]';
const purge = '[data-branch-erase="session"]';
test("从消息删除只保留之前的对话和空草稿，最近删除能找回完整对话", async (t) => {
	const { b, server, send, click, answer, wait, snap } = await session(t);
	await send("head", "see head;");
	await send("middle", "see head|middle;");
	await send("tail", "see head|middle|tail;");
	await b.type("[data-main-foot] [data-message]", "draft");
	await b.evaluate(`document.querySelectorAll("[data-branch-actions] [data-branch-remove]")[1].click()`);
	await b.settled(erase);
	await snap("delete-message");
	await click(erase);
	await answer("see head;");
	await wait(
		`!document.querySelector('[data-branch-prev]')&&document.querySelectorAll('[data-transcript-user]').length===1`,
	);
	await send("new", "see head|new; tools=0; saved=false; answers=1");
	await b.reload();
	await answer("see head|new;");
	await click("[data-branch-tree]");
	await click("[data-branch-page] summary");
	await snap("deleted");
	await click('[data-branch-restore="1"]');
	await click('[data-branch-target="1"]');
	await answer("see head|middle|tail;");
	await wait(`document.querySelector('[data-main-foot] [data-message]')?.textContent==='draft'`);
	await click("[data-branch-next]");
	await answer("see head|new;");
	assert.deepEqual(b.errors, []);
	assert.deepEqual(server.errors, []);
});

test("删除唯一的回答保留问题，不启动重答；删除最后一个完整分支会确认并永久移除临时会话", async (t) => {
	const { b, workspace, server, send, click, wait, snap } = await session(t);
	const store = await thingsStore(server.host, context);
	await send("only", "see only;");
	await click("[data-branch-actions] [data-branch-remove]");
	await b.settled(purge);
	await snap("purge");
	await click("[data-branch-keep]");
	await wait(`!document.querySelector('[data-branch-page]')`);
	assert.ok(await store.workspace(workspace, context));
	await click("[data-branch-answer] [data-branch-remove]");
	await click(erase);
	await wait(
		`!document.querySelector('${final}')&&document.querySelector('[data-transcript-user]')?.textContent.includes('only')`,
	);
	await click("[data-branch-tree]");
	await wait(
		`document.querySelectorAll('[data-branch-target]').length===1 && document.querySelector('[data-branch-restore="1"]')`,
	);
	await click("[data-branch-trash]");
	await b.settled(purge);
	await wait(`document.querySelector('[data-branch-page="remove"]').textContent.includes('最近删除')`);
	await click(purge);
	await b.wait(`!location.pathname.includes('${workspace}')`);
	assert.equal(await store.workspace(workspace, context), undefined);
	assert.deepEqual(b.errors, []);
	assert.deepEqual(server.errors, []);
});

test("从列表移走原始分支和当前分支，保留后代及继承的版本箭头，恢复后重新编号", async (t) => {
	const { b, server, send, edit, action, click, wait, answer } = await session(t);
	await send("first", "see first;");
	await send("second", "see first|second;");
	await edit(1, "second", "X", "see first|secondX;");
	await edit(0, "first", "B", "see firstB;");
	await click("[data-branch-tree]");
	await click('[data-branch-trash="1"]');
	await click(erase);
	await wait(
		`!document.querySelector('[data-branch-trash="1"]') && document.querySelectorAll('[data-branch-target]').length===2`,
	);
	await b.escape();
	await click("[data-branch-actions] [data-branch-prev]");
	await answer("see first|secondX;");
	assert.equal(await b.evaluate(`document.querySelectorAll('[data-branch-next]').length`), 1);
	await click("[data-branch-tree]");
	await b.evaluate(
		`document.querySelector('[data-branch-target][aria-current="true"]').parentElement.querySelector('[data-branch-trash]').click()`,
	);
	await click(erase);
	await answer("see firstB;");
	await click("[data-branch-tree]");
	await wait(`document.querySelectorAll('[data-branch-restore]').length===2`);
	await click("summary");
	await click('[data-branch-restore="1"]');
	await click('[data-branch-target="1"]');
	await answer("see first|second;");
	await action(0, "next");
	await answer("see firstB;");
	assert.deepEqual(b.errors, []);
	assert.deepEqual(server.errors, []);
});

test("手机从回答删除当前版本，切回之前的回答，后续提问不丢失", async (t) => {
	const { b, server, send, click, wait, answer } = await session(t);
	await b.size(PHONE);
	await send("first", "see first;");
	await send("second", "see first|second;");
	await click("[data-branch-regenerate]");
	await wait(`document.querySelector('[data-branch-answer]')?.textContent.includes('2 / 2')`);
	await click("[data-branch-answer] [data-branch-remove]");
	await click(erase);
	await answer("see first|second;");
	await wait(`!document.querySelector('[data-branch-next]')`);
	await click("[data-branch-tree]");
	await wait(`!!document.querySelector('[data-branch-restore]')`);
	assert.deepEqual(b.errors, []);
	assert.deepEqual(server.errors, []);
});

test("删除预览过期后不能删新内容，别人不能从我的消息或回答截断，运行时不删除", async (t) => {
	const { b, server, workspace, target, as, send, wait, click, answer } = await session(t);
	await send("go", "see go;");
	await click("[data-branch-actions] [data-branch-remove]");
	await b.settled(purge);
	const client = await server.client(as, context);
	const entries = await client.root(async (ctx) => {
		const feed = await ctx.get(AgentConversation, target);
		const entries = await withTicks(feed, "read").entries({ limit: 20 }, ctx);
		await withTicks(feed, "send").submit({ parts: ["more"], whenBusy: "steer", requestId: "new-question" }, ctx);
		return entries.items;
	}, context);
	await answer("see go|more;");
	await click(purge);
	await b.wait(`document.querySelector('[data-branch-page]')?.textContent.includes('对话已有变化')`);
	await click("[data-branch-keep]");
	await wait(`!document.querySelector('[data-branch-page]')`);
	const other = await server.client(
		await person(server, { name: "Editor", in: [workspace], role: "editor" }, context),
		context,
	);
	await other.root(async (ctx) => {
		const api = withTicks(await ctx.get(Branches, target), "configure");
		for (const kind of ["pi.harness.input", "pi.assistant"])
			await assert.rejects(
				api.plan({ target: target.conversation, entry: entries.find((e) => e.kind === kind).id }, ctx),
			);
	}, context);
	await send("wait");
	await wait(`!!document.querySelector('[data-composer-stop]')`);
	await click("[data-branch-tree]");
	await click("[data-branch-trash]");
	await click(purge);
	await b.wait(`document.querySelector('[data-branch-page]')?.textContent.includes('仍在运行')`);
	await click("[data-branch-keep]");
	await click("[data-composer-stop]");
	assert.ok(await (await thingsStore(server.host, context)).workspace(workspace, context));
	assert.deepEqual(b.errors, []);
	assert.deepEqual(server.errors, []);
});

test("删除切换未确认时保留原分支，不执行删除", async (t) => {
	const lost = join(dir, "remove-lost");
	await cp(plugin, lost, { recursive: true });
	const file = join(lost, "web.tsx");
	const source = await readFile(file, "utf8");
	await writeFile(file, source.replace("resolve(true);", 'throw new Error("unavailable");'));
	const { b, send, click, wait, answer, server } = await session(t, [lost]);
	await send("old", "see old;");
	await click("[data-branch-answer] [data-branch-remove]");
	await click(erase);
	await b.wait(`document.querySelector('[data-branch-notice]')?.textContent.includes('未能确认删除')`);
	await click("[data-branch-tree]");
	await wait(`document.querySelectorAll('[data-branch-target]').length===2`);
	assert.equal(await b.evaluate(`!!document.querySelector('[data-branch-restore]')`), false);
	await click('[data-branch-target="1"]');
	await answer("see old;");
	assert.deepEqual(b.errors, []);
	assert.deepEqual(server.errors, []);
});

test("从首条消息删除时优先切到相邻版本，不切到继承了原文的较新分支", async (t) => {
	const { b, server, send, edit, answer, click, wait } = await session(t);
	await send("A", "see A;");
	await send("B", "see A|B;");
	await edit(0, "A", "2", "see A2;");
	await click("[data-branch-prev]:enabled");
	await answer("see A|B;");
	await edit(1, "B", "2", "see A|B2;");
	await click("[data-branch-prev]:enabled");
	await answer("see A|B;");
	await click("[data-branch-actions] [data-branch-remove]");
	await click(erase);
	await wait(
		`!document.querySelector('[data-branch-page]') && /see (A2|A\\|B2);/.test(Array.from(document.querySelectorAll('${final}')).at(-1)?.textContent)`,
	);
	assert.match(await b.evaluate(`document.querySelector('${final}').textContent`), /see A2;/);
	await click("[data-branch-prev]:enabled");
	await answer("see A|B2;");
	assert.deepEqual(b.errors, []);
	assert.deepEqual(server.errors, []);
});

test("另一端删除非当前分支后，点击失效的版本箭头会刷新列表", async (t) => {
	const { b, server, as, target, send, edit, answer, click, wait } = await session(t);
	await send("A", "see A;");
	await edit(0, "A", "2", "see A2;");
	await click("[data-branch-prev]:enabled");
	await answer("see A;");
	await wait(`!!document.querySelector('[data-branch-next]:enabled')`);
	const client = await server.client(as, context);
	await client.root(async (ctx) => {
		const api = withTicks(await ctx.get(Branches, target), "configure");
		const [{ child }] = (await api.list({}, ctx)).edges;
		const plan = await api.plan({ target: child, entry: 0 }, ctx);
		assert.equal((await api.prepare({ kind: "remove", plan }, ctx)).status, "removed");
	}, context);
	await click("[data-branch-next]:enabled");
	await b.wait(`document.querySelector('[data-branch-notice]')?.textContent.includes('对话已有变化')`);
	await b.wait(`!document.querySelector('[data-branch-next]')`);
	await answer("see A;");
	assert.deepEqual(b.errors, []);
	assert.deepEqual(server.errors, []);
});

test("删除交接期间旧分支收到新消息，取消删除后可以立即切回", async (t) => {
	const delayed = join(dir, "remove-delayed");
	await cp(plugin, delayed, { recursive: true });
	const file = join(delayed, "web.tsx");
	const source = await readFile(file, "utf8");
	assert.match(source, /resolve\(true\);/);
	await writeFile(file, source.replace("resolve(true);", `window.confirmSwitch = () => resolve(true);`));
	const { b, server, target, send, click, wait, answer } = await session(t, [delayed]);
	await send("initial", "see initial;");
	await click("[data-branch-answer] [data-branch-remove]");
	await click(erase);
	await wait(
		`!!window.confirmSwitch && !document.querySelector('${final}') && !!document.querySelector('[data-branch-tree]')`,
	);
	await wait(`!!document.querySelector('[data-branch-tree]:disabled')`);
	await server.host.root(async (ctx) => {
		const control = await ctx.get(SessionControl, { session: target.session });
		await control.send(
			{
				conversation: target.conversation,
				author: { kind: "plugin", plugin: "posvdm.branches", name: "Notice" },
				requestId: "background",
				text: "note",
			},
			ctx,
		);
	}, context);
	await b.evaluate(`window.confirmSwitch()`);
	await b.wait(`document.querySelector('[data-branch-notice]')?.textContent.includes('未能确认删除')`);
	await click("[data-branch-tree]");
	await click('[data-branch-target="1"]');
	await answer("see initial|note;");
	assert.deepEqual(b.errors, []);
	assert.deepEqual(server.errors, []);
});

test("切回提问时恢复上次读到的后续，列表可直达旧路径，刷新后仍记得选择", async (t) => {
	const { b, server, send, edit, action, click, wait, answer, snap } = await session(t);
	await send("topic", "see topic;");
	await send("chapter", "see topic|chapter;");
	await send("page", "see topic|chapter|page;");
	await edit(0, "topic", "B", "see topicB;");
	await action(0, "prev");
	await answer("see topic|chapter|page;");
	await edit(2, "page", "2", "see topic|chapter|page2;");
	await edit(1, "chapter", "2", "see topic|chapter2;");
	await action(1, "prev");
	await wait(`document.querySelectorAll('${final}').length === 3`);
	assert.match(
		await b.evaluate(`Array.from(document.querySelectorAll('${final}')).at(-1).textContent`),
		/see topic\|chapter\|page2;/,
	);
	await action(0, "next");
	await answer("see topicB;");
	await b.reload();
	await action(0, "prev");
	await wait(`document.querySelectorAll('${final}').length === 3`);
	assert.match(
		await b.evaluate(`Array.from(document.querySelectorAll('${final}')).at(-1).textContent`),
		/see topic\|chapter\|page2;/,
	);
	await click("[data-branch-tree]");
	await wait(`document.querySelectorAll('[data-branch-target]').length===4`);
	await b.settled("[data-branch-target]");
	await snap("path");
	assert.equal(await b.evaluate(`document.querySelectorAll('[data-branch-joint]').length`), 2);
	assert.equal(await b.evaluate(`document.querySelectorAll('[data-branch-path="current"]').length`), 3);
	await click('[data-branch-target="1"]');
	await answer("see topic|chapter|page;");
	await action(0, "next");
	await answer("see topicB;");
	await action(0, "prev");
	await answer("see topic|chapter|page;");
	assert.deepEqual(b.errors, []);
	assert.deepEqual(server.errors, []);
});

test("回答版本的箭头回到之前的提问分支；移走该分支后只进入可见路径", async (t) => {
	const { b, server, send, edit, action, click, wait, answer, snap } = await session(t);
	await send("给海岛故事写一句开场白。", "渡船先到了");
	await action(0, "regenerate");
	await answer("没有署名的信");
	await send("让守塔人回信。", "红邮筒");
	await edit(1, "让守塔人回信。", "用灯光。", "蓝灯");
	const previous = "[data-branch-answer] [data-branch-prev]:enabled";
	const next = "[data-branch-answer] [data-branch-next]:enabled";
	await click(previous);
	await answer("渡船先到了");
	await click(next);
	await answer("蓝灯");
	await click("[data-branch-tree]");
	await wait(`document.querySelector('[data-branch-target][aria-current="true"]')?.textContent.includes('蓝灯')`);
	await b.settled("[data-branch-target]");
	await snap("lighthouse");
	const active = await b.evaluate(
		`document.querySelector('[data-branch-target][aria-current="true"]').dataset.branchTarget`,
	);
	await click('[data-branch-target="1"]');
	await answer("渡船先到了");
	await click("[data-branch-tree]");
	await click(`[data-branch-trash="${active}"]`);
	await click(erase);
	await wait(`!!document.querySelector('[data-branch-restore="${active}"]')`);
	await b.escape();
	await click(next);
	await answer("红邮筒");
	assert.deepEqual(b.errors, []);
	assert.deepEqual(server.errors, []);
});

const failed = `!document.querySelector('[data-composer-stop]')&&!!document.querySelector('[data-branch-retry]:enabled')`;
async function api(server, as, target, work) {
	const client = await server.client(as, context);
	return client.root(async (ctx) => {
		const hold = await ctx.get(Branches, target);
		return work({ ...withTicks(hold, "configure"), ...withTicks(hold, "send") }, ctx);
	}, context);
}

test("失败的提问原样重发或点重试都在原处继续，已有完整回答时仍建分支", async (t) => {
	const { b, server, as, target, action, click, answer, wait, snap } = await session(t);
	const parts = [
		"flaky ",
		{ kind: "mention", type: "pi.mentions.party", subject: { kind: "person", person: as.person }, label: "Tester" },
	];
	const client = await server.client(as, context);
	await client.root(async (ctx) => {
		const sender = withTicks(await ctx.get(AgentConversation, target), "send");
		await sender.submit({ parts, whenBusy: "steer", requestId: "flaky" }, ctx);
	}, context);
	await wait(failed);
	const edges = () => api(server, as, target, async (remote, ctx) => (await remote.list({}, ctx)).edges);
	const task = () =>
		client.root(async (ctx) => {
			const feed = withTicks(await ctx.get(AgentConversation, target), "read");
			return (await until(feed.view, (v) => v && !v.docs["pi.live"]?.run, ctx)).docs["pi.live"].runFailure?.taskId;
		}, context);
	const before = await task();
	await action(0, "edit");
	await b.settled("[data-branch-save]");
	await click("[data-branch-save]");
	await b.wait(`!document.querySelector('[data-branch-page]')`);
	assert.deepEqual(await edges(), []);
	await wait(failed);
	assert.notEqual(await task(), before);
	await snap("retry");
	await click("[data-branch-retry]");
	await answer("see flaky @Tester; tools=0");
	await wait(`!document.querySelector('[data-branch-retry]')`);
	assert.equal(await b.evaluate(`document.querySelectorAll('[data-transcript-user]').length`), 1);
	assert.deepEqual(await edges(), []);
	await action(0, "edit");
	await b.settled("[data-branch-save]");
	await click("[data-branch-save]");
	await wait(`document.querySelector('[data-branch-actions]')?.textContent.includes('2 / 2')`);
	assert.equal((await edges()).length, 1);
	assert.deepEqual(b.errors, []);
	assert.deepEqual(server.errors, []);
});

test("工具执行后请求失败，重试沿用已有结果并提示，不重新执行工具", async (t) => {
	const { b, server, as, target, send, click, answer, wait, snap } = await session(t);
	await b.size(PHONE);
	await send("effect");
	await wait(failed);
	await wait(`document.querySelector('[data-branch-retry-note]')?.textContent.includes('工具')`);
	await snap("retry-tools");
	await click("[data-branch-retry]");
	await answer("see effect; tools=1; saved=true");
	const client = await server.client(as, context);
	await client.root(async (ctx) => {
		const read = withTicks(await ctx.get(AgentConversation, target), "read");
		const { items } = await read.entries({ limit: 50 }, ctx);
		const messages = items.flatMap((e) => e.model ?? []);
		assert.equal(messages.filter((m) => m.role === "user").length, 1);
		assert.equal(messages.filter((m) => m.role === "toolResult").length, 1);
		const remote = withTicks(await ctx.get(Branches, target), "configure");
		assert.deepEqual((await remote.list({}, ctx)).edges, []);
	}, context);
	assert.deepEqual(b.errors, []);
	assert.deepEqual(server.errors, []);
});

test("失败后改过正文仍建分支，新分支失败时也能原地重试", async (t) => {
	const { b, server, as, target, send, click, edit, action, answer, wait } = await session(t);
	await send("slow failure");
	await wait(failed);
	await action(0, "edit");
	await b.settled("[data-branch-save]");
	await b.evaluate(
		`{const el=document.querySelector('[data-branch-page="edit"] [data-message]');el.focus();window.getSelection().selectAllChildren(el);}`,
	);
	await b.call("Input.insertText", { text: "interrupt" });
	await click("[data-branch-save]");
	await wait(`document.querySelector('[data-transcript-user]')?.textContent.includes('interrupt')&&${failed}`);
	await click("[data-branch-retry]");
	await answer("see interrupt;");
	await wait(`document.querySelector('[data-branch-actions]')?.textContent.includes('2 / 2')`);
	await api(server, as, target, async (remote, ctx) => assert.equal((await remote.list({}, ctx)).edges.length, 1));
	await edit(0, "interrupt", "ed", "see interrupted;");
	assert.deepEqual(b.errors, []);
	assert.deepEqual(server.errors, []);
});

test("多端同时重试只启动一次，过期的编辑框不建分支，其他成员、占位和排队都会拦下重试", async (t) => {
	const { b, server, workspace, as, target, send, click, action, answer, wait } = await session(t);
	await send("flaky");
	await wait(failed);
	const { tools, stopped, ...at } = await api(server, as, target, (remote, ctx) => remote.unfinished({}, ctx));
	assert.ok(at.entry && at.task && !tools && !stopped);
	const editor = await person(server, { name: "Editor", in: [workspace], role: "editor" }, context);
	await api(server, editor, target, async (remote, ctx) => {
		assert.equal((await remote.unfinished({}, ctx)).entry, 0);
		assert.equal(await remote.resume(at, ctx), "stale");
	});
	await api(server, as, target, async (remote, ctx) => {
		const { ticket } = await remote.prepare({ kind: "fork", entry: at.entry }, ctx);
		assert.equal(await remote.resume(at, ctx), "busy");
		await remote.unlock({ ticket }, ctx);
		assert.equal(await remote.resume({ ...at, task: at.task + 1000 }, ctx), "stale");
	});
	const count = () => api(server, as, target, async (remote, ctx) => (await remote.list({}, ctx)).edges.length);
	assert.equal(await count(), 1);
	await action(0, "edit");
	await b.settled("[data-branch-save]");
	const both = await Promise.all([1, 2].map(() => api(server, as, target, (remote, ctx) => remote.resume(at, ctx))));
	assert.deepEqual(both.sort(), ["stale", "started"]);
	await b.wait(`document.querySelectorAll('[data-notice="negative"]').length>1`);
	await click("[data-branch-save]");
	await b.wait(`document.body.innerText.includes('对话已有变化')`);
	assert.equal(await count(), 1);
	await click("[data-branch-cancel]");
	await wait(failed);
	await click("[data-branch-retry]");
	await answer("see flaky;");

	await send("slow failure");
	await wait(`!!document.querySelector('[data-composer-stop]')`);
	const client = await server.client(as, context);
	await client.root(async (ctx) => {
		const sender = withTicks(await ctx.get(AgentConversation, target), "send");
		await sender.submit({ parts: ["later"], whenBusy: "followUp", requestId: "later" }, ctx);
	}, context);
	await wait(failed);
	await api(server, as, target, async (remote, ctx) => {
		const { entry, task } = await remote.unfinished({}, ctx);
		assert.equal(await remote.resume({ entry, task }, ctx), "queued");
	});
	assert.deepEqual(b.errors, []);
	assert.deepEqual(server.errors, []);
});

test("停止后不显示失败重试，原样重发在原处继续，运行中原样重发先停止再继续", async (t) => {
	const { b, server, as, target, send, click, action, answer, wait } = await session(t);
	const state = () => api(server, as, target, (remote, ctx) => remote.unfinished({}, ctx));
	const edges = () => api(server, as, target, async (remote, ctx) => (await remote.list({}, ctx)).edges);
	const resend = async () => {
		await action(0, "edit");
		await b.settled("[data-branch-save]");
		await click("[data-branch-save]");
		await wait(`!document.querySelector('[data-branch-page]')`);
	};
	await send("pause");
	await wait(`!!document.querySelector('[data-composer-stop]')&&!!document.querySelector('[data-branch-edit]')`);
	assert.equal((await state()).entry, 0);
	assert.equal(await b.evaluate(`!!document.querySelector('[data-branch-retry]')`), false);
	await resend();
	await wait(`!!document.querySelector('[data-composer-stop]')`);
	await click("[data-composer-stop]");
	await wait(`!document.querySelector('[data-composer-stop]')`);
	const last = await state();
	assert.ok(last.entry && last.stopped);
	assert.equal(await b.evaluate(`!!document.querySelector('[data-branch-retry]')`), false);
	await resend();
	await answer("see pause;");
	assert.equal(await b.evaluate(`document.querySelectorAll('[data-transcript-user]').length`), 1);
	assert.deepEqual(await edges(), []);
	assert.deepEqual(b.errors, []);
	assert.deepEqual(server.errors, []);
});

test("自动重连时原样重发不停止也不建分支，停止后可在原处继续", async (t) => {
	const reconnect = join(dir, "reconnect-provider");
	await cp(provider, reconnect, { recursive: true });
	const file = join(reconnect, "worker.ts");
	const source = await readFile(file, "utf8");
	assert.match(source, /retry: \{ enabled: false \}/);
	await writeFile(
		file,
		source.replace("retry: { enabled: false }", "retry: { enabled: true, maxRetries: 3, baseDelayMs: 60000 }"),
	);
	const { b, server, as, target, send, click, action, answer, wait } = await session(t, [plugin], reconnect);
	await send("effect");
	const client = await server.client(as, context);
	const live = () =>
		client.root(async (ctx) => {
			const feed = withTicks(await ctx.get(AgentConversation, target), "read");
			const view = await until(feed.view, (v) => !!v?.docs["pi.live"]?.generation?.retry, ctx);
			return view.docs["pi.live"].run.taskId;
		}, context);
	const task = await live();
	await action(0, "edit");
	await b.settled("[data-branch-save]");
	await click("[data-branch-save]");
	await b.wait(`document.body.innerText.includes('正在自动重连')`);
	assert.equal(await live(), task);
	await click("[data-branch-cancel]");
	assert.equal(await b.evaluate(`!!document.querySelector('[data-branch-retry]')`), false);
	await click("[data-composer-stop]");
	await wait(`!document.querySelector('[data-composer-stop]')`);
	await action(0, "edit");
	await b.settled("[data-branch-save]");
	await click("[data-branch-save]");
	await answer("see effect; tools=1; saved=true");
	await api(server, as, target, async (remote, ctx) => assert.deepEqual((await remote.list({}, ctx)).edges, []));
	assert.deepEqual(b.errors, []);
	assert.deepEqual(server.errors, []);
});

test("失败后把提及改成同样的文字也算修改，会新建分支", async (t) => {
	const { b, server, as, target, click, action, wait } = await session(t);
	const mention = {
		kind: "mention",
		type: "pi.mentions.party",
		subject: { kind: "person", person: as.person },
		label: "Tester",
	};
	const client = await server.client(as, context);
	await client.root(async (ctx) => {
		const sender = withTicks(await ctx.get(AgentConversation, target), "send");
		await sender.submit({ parts: ["flaky ", mention, " end"], whenBusy: "steer", requestId: "plain" }, ctx);
	}, context);
	await wait(failed);
	await action(0, "edit");
	await b.settled("[data-branch-save]");
	await b.evaluate(
		`{const el=document.querySelector('[data-branch-page="edit"] [data-message]');el.focus();window.getSelection().selectAllChildren(el);}`,
	);
	await b.call("Input.insertText", { text: "flaky @Tester end" });
	await click("[data-branch-save]");
	await wait(`document.querySelector('[data-branch-actions]')?.textContent.includes('2 / 2')`);
	await api(server, as, target, async (remote, ctx) => assert.equal((await remote.list({}, ctx)).edges.length, 1));
	assert.deepEqual(b.errors, []);
	assert.deepEqual(server.errors, []);
});

test("上传附件后原样重发保留原提问，删除附件才新建分支", async (t) => {
	const { b, server, as, target, click, action, wait } = await session(t);
	const field = "[data-main-foot] [data-message]";
	await b.type(field, "flaky file ");
	assert.equal(
		await b.evaluate(`(() => {
		const files = new DataTransfer();
		files.items.add(new File(["island"], "note.txt", { type: "text/plain" }));
		const field = document.querySelector('${field}');
		return !field.dispatchEvent(new DragEvent("drop", { dataTransfer: files, bubbles: true, cancelable: true }));
	})()`),
		true,
	);
	await wait(`document.querySelector('${field}')?.textContent.includes('note.txt')`);
	await click("[data-main-foot] [data-composer-send]");
	await wait(failed);
	const catalog = () => api(server, as, target, (remote, ctx) => remote.list({}, ctx));
	const current = () => api(server, as, target, (remote, ctx) => remote.unfinished({}, ctx));
	const first = await current();
	const open = async () => {
		await action(0, "edit");
		await wait(
			`document.querySelector('[data-branch-page="edit"] [data-message]')?.textContent.includes('note.txt')`,
		);
		await b.settled("[data-branch-save]");
	};
	await open();
	await click("[data-branch-save]");
	await b.wait(`!document.querySelector('[data-branch-page]')`);
	await wait(failed);
	const second = await current();
	assert.equal(first.entry, second.entry);
	assert.notEqual(first.task, second.task);
	assert.deepEqual((await catalog()).edges, []);
	await open();
	await b.evaluate(
		`{const el=document.querySelector('[data-branch-page="edit"] [data-message]');el.focus();window.getSelection().selectAllChildren(el);}`,
	);
	await b.call("Input.insertText", { text: "flaky file " });
	await click("[data-branch-save]");
	await wait(`!!document.querySelector('[data-branch-prev]:enabled')`);
	assert.equal((await catalog()).edges.length, 1);
	assert.deepEqual(b.errors, []);
	assert.deepEqual(server.errors, []);
});

// 版本切换后的停留位置。长对话两边都有上百条后文，分叉点不在 Roam 打开对话时取回的最新一页里。
const chats = async ({ server, as, target, b }, name, count, lines = 1) => {
	const conversation = await b.evaluate(`document.querySelector('[data-transcript]').dataset.transcript`);
	const client = await server.client(as, context);
	await client.root(async (ctx) => {
		const sender = withTicks(await ctx.get(AgentConversation, { ...target, conversation }), "send");
		for (let i = 0; i < count; i++) {
			const text = Array.from({ length: lines }, () => `${name} ${i};`).join("\n");
			await sender.submit({ parts: [text], to: "people", whenBusy: "steer", requestId: `${name}-${i}` }, ctx);
		}
	}, context);
	return conversation;
};
// 切换按钮相对滚动区顶边的位置、是否在可视范围内，以及滚动区离末尾的距离。
const spot = (b, kind = "actions") =>
	b.evaluate(`(()=>{
		const list=document.querySelector('[data-transcript-scroller]');
		const view=list.getBoundingClientRect();
		const box=Array.from(list.querySelectorAll('[data-branch-${kind}]')).find(el=>el.querySelector('[data-branch-prev]'))
			?.querySelector('[data-branch-prev]').getBoundingClientRect();
		return {
			conversation:list.closest('[data-transcript]').dataset.transcript,
			top:box&&Math.round(box.top-view.top),
			shown:!!box&&box.top>=view.top&&box.bottom<=view.bottom,
			end:Math.round(list.scrollHeight-list.clientHeight-list.scrollTop),
			held:'restoring' in list.dataset||'scrollWanted' in list.dataset,
			url:location.href,
			history:history.length,
		};
	})()`);
const rest = (b) =>
	b.evaluate(`new Promise(done=>{
		let last,still=0;const start=performance.now();
		const step=()=>{
			const list=document.querySelector('[data-transcript-scroller]');
			const now=list&&[list.closest('[data-transcript]').dataset.transcript,list.scrollTop,list.scrollHeight,'restoring' in list.dataset].join();
			still=now&&now===last&&!('restoring' in list.dataset)?still+1:0;last=now;
			if(still>=45||performance.now()-start>20000)done(true);else requestAnimationFrame(step);
		};
		step();
	})`);
// 末尾只保留最新的行，先像读者一样往上翻到切换按钮，再把它停在距顶边 top 像素处。
const scrollTo = async (b, selector, top) => {
	assert.ok(
		await b.evaluate(`new Promise(done=>{
			let tries=0;
			const step=()=>{
				const list=document.querySelector('[data-transcript-scroller]');
				const box=list.querySelector(${JSON.stringify(selector)})?.getBoundingClientRect();
				const gap=box&&box.top-list.getBoundingClientRect().top-${top};
				if(box&&Math.abs(gap)<1||++tries>300)return done(!!box);
				list.dispatchEvent(new WheelEvent('wheel',{deltaY:-1,bubbles:true}));
				list.scrollTop+=box?gap:-400;
				requestAnimationFrame(()=>requestAnimationFrame(step));
			};
			step();
		})`),
		selector,
	);
	await rest(b);
};
const arrow = async (page, direction, conversation) => {
	await page.wait(`!!document.querySelector('[data-branch-${direction}]:enabled')`);
	await page.b.evaluate(`document.querySelector('[data-branch-${direction}]:enabled').click()`);
	await page.b.wait(
		`document.querySelector('[data-transcript]')?.dataset.transcript===${JSON.stringify(conversation)}&&!!document.querySelector('[data-transcript-scroller]')`,
	);
	await rest(page.b);
	return spot(page.b);
};
const stays = (before, now) => {
	assert.ok(now.shown, JSON.stringify(now));
	assert.ok(Math.abs(now.top - before.top) <= 2, JSON.stringify({ before, now }));
	assert.equal(now.held, false);
	assert.equal(now.url, before.url);
	assert.equal(now.history, before.history);
};

test("长对话用版本箭头来回比较，分叉点留在原位置，后文能一直读到末尾", async (t) => {
	const page = await session(t);
	const { b, server, send, answer, wait, snap, click } = page;
	for (const word of ["a", "b", "c", "d", "e", "f"]) await send(word, `${word};`);
	await send("fork", "|fork;");
	const editable = `Array.from(document.querySelectorAll('[data-branch-actions]')).at(-1)`;
	await wait(`!!${editable}?.querySelector('[data-branch-edit]:enabled')`);
	const count = await b.evaluate(`document.querySelectorAll('[data-branch-edit]').length`);
	// 插入多行文字会移动保存按钮，用键盘提交，不依赖重排中的坐标。
	await page.edit(count - 1, "fork", `B${" long".repeat(150)}`, "|forkB long", true);
	await wait(`!!document.querySelector('[data-branch-prev]:enabled')`);
	const second = await chats(page, "right", 130);
	await wait(`document.body.textContent.includes('right 129;')`);
	await click("[data-branch-tree]");
	await click('[data-branch-target="1"]');
	await answer("|fork;");
	await wait(`!!document.querySelector('[data-branch-next]:enabled')`);
	const first = await chats(page, "left", 130);
	await wait(`document.body.textContent.includes('left 129;')`);
	// 刷新后页面不再留有两边的记录，目标对话重新取回时只有末尾一页。
	await b.reload();
	await wait(
		`document.body.textContent.includes('left 129;')&&!!document.querySelector('[data-branch-tree]:enabled')`,
	);
	await scrollTo(b, "[data-branch-next]", 260);
	const before = await spot(b);
	assert.ok(before.shown);
	await snap("anchor-before");
	for (const [direction, conversation] of [
		["next", second],
		["prev", first],
		["next", second],
	]) {
		const now = await arrow(page, direction, conversation);
		await snap(`anchor-${direction}`);
		if (process.env.BRANCH_SHOT) console.log("position", JSON.stringify({ before, now }));
		stays(before, now);
	}
	// Roam 只取回分叉点附近和末尾，中间的缺口在读者往下翻时自动补上，不用手动点。
	assert.ok(await b.evaluate(`!!document.querySelector('[data-transcript-gap]')`));
	const texts = await b.evaluate(`new Promise(done=>{
		const list=document.querySelector('[data-transcript-scroller]');
		const seen=new Set();let still=0;let tries=0;
		const step=()=>{
			for(const row of list.querySelectorAll('[data-transcript-user]'))
				for(const text of row.textContent.match(/right \\d+;/g)??[])seen.add(text);
			still=list.scrollHeight-list.clientHeight-list.scrollTop<2&&!list.querySelector('[data-transcript-gap]')?still+1:0;
			if(still>20||++tries>1500)return done([...seen]);
			list.dispatchEvent(new WheelEvent('wheel',{deltaY:1,bubbles:true}));
			list.scrollTop+=300;
			requestAnimationFrame(step);
		};
		step();
	})`);
	assert.deepEqual(texts.sort(), Array.from({ length: 130 }, (_, i) => `right ${i};`).sort());
	assert.equal((await spot(b)).end, 0);

	// 从列表选分支仍进入末尾。
	await click("[data-branch-tree]");
	await click('[data-branch-target="1"]');
	await b.wait(`document.querySelector('[data-transcript]')?.dataset.transcript===${JSON.stringify(first)}`);
	await wait(
		`document.body.textContent.includes('left 129;')&&!!document.querySelector('[data-branch-tree]:enabled')`,
	);
	await rest(b);
	assert.equal((await spot(b)).end, 0);

	// 定位尚未完成时读者已经开始滚动，不能再把他拉走。
	await scrollTo(b, "[data-branch-next]", 260);
	const taken = await b.evaluate(`new Promise(done=>{
		document.querySelector('[data-branch-next]:enabled').click();
		const row=(list)=>{
			const top=list.getBoundingClientRect().top;
			const el=Array.from(list.querySelectorAll('[data-row-key]')).find(el=>el.getBoundingClientRect().top>top+80);
			return {el,top:el.getBoundingClientRect().top};
		};
		const step=()=>{
			const list=document.querySelector('[data-transcript="${second}"] [data-transcript-scroller]');
			if(!list?.dataset.scrollWanted)return requestAnimationFrame(step);
			list.dispatchEvent(new WheelEvent('wheel',{deltaY:-1,bubbles:true}));
			list.scrollTop-=500;
			// 各行的按钮正在插入，等浏览器补偿完行高再记位置。
			setTimeout(()=>{
				const {el,top}=row(list);
				setTimeout(()=>done({
					moved:Math.round(el.getBoundingClientRect().top-top),
					held:'restoring' in list.dataset||'scrollWanted' in list.dataset,
				}),1500);
			},100);
		};
		step();
	})`);
	assert.ok(Math.abs(taken.moved) <= 2, JSON.stringify(taken));
	assert.equal(taken.held, false);
	assert.deepEqual(b.errors, []);
	assert.deepEqual(server.errors, []);
});

test("手机上比较比屏幕高的回答，停止运行后切换也留在分叉处", async (t) => {
	const page = await session(t);
	const { b, server, send, wait, click, snap } = page;
	await b.size(PHONE);
	for (const word of ["a", "b", "c"]) await send(word, `${word};`);
	// 回答转述全部成员聊天，比屏幕高，切换按钮在回答末尾。
	await chats(page, "long", 40);
	await send("ask", "long 39;");
	const retry = `Array.from(document.querySelectorAll('${final}')).at(-1)?.querySelector('[data-branch-regenerate]:enabled')`;
	await wait(`!!${retry}`);
	const first = await b.evaluate(`document.querySelector('[data-transcript]').dataset.transcript`);
	await b.evaluate(`${retry}.click()`);
	await wait(`!!document.querySelector('[data-branch-answer] [data-branch-prev]:enabled')`);
	const second = await chats(page, "after", 60);
	await wait(`document.body.textContent.includes('after 59;')`);
	// 成员聊天随下一条输入转给 Pi，先收下，模拟模型才认得出 wait。
	await send("more", "after 59;");
	await send("wait");
	await wait(`!!document.querySelector('[data-composer-stop]')`);
	await scrollTo(b, "[data-branch-answer] [data-branch-prev]", 300);
	const before = await spot(b, "answer");
	await b.evaluate(`document.querySelector('[data-branch-answer] [data-branch-prev]:enabled').click()`);
	await b.settled("[data-branch-confirm]");
	await click("[data-branch-confirm]");
	await b.wait(`document.querySelector('[data-transcript]')?.dataset.transcript===${JSON.stringify(first)}`);
	await rest(b);
	const back = await spot(b, "answer");
	await snap("anchor-phone");
	// 第一版之后没有内容，按钮可能到不了原来的高度，但必须可见。
	assert.ok(back.shown, JSON.stringify({ before, back }));
	assert.ok(
		await b.evaluate(
			`document.querySelector('[data-branch-answer] [data-branch-next]').closest('[data-row-key]').offsetHeight>innerHeight`,
		),
	);
	const again = await arrow(page, "next", second);
	const now = await spot(b, "answer");
	assert.ok(now.shown && Math.abs(now.top - back.top) <= 2, JSON.stringify({ back, again, now }));
	assert.deepEqual(b.errors, []);
	assert.deepEqual(server.errors, []);
});

test("箭头切到撤回后没有发言的版本时进入末尾，不占住滚动区", async (t) => {
	const page = await session(t);
	const { b, server, send, edit, action, click, wait, answer } = page;
	await send("one", "see one;");
	await send("two", "see one|two;");
	await action(1, "recall");
	await click("[data-branch-confirm]");
	await wait(`document.querySelector('[data-main-foot] [data-message]')?.textContent==='two'`);
	const empty = await b.evaluate(`document.querySelector('[data-transcript]').dataset.transcript`);
	await click("[data-branch-tree]");
	await click('[data-branch-target="1"]');
	await answer("see one|two;");
	await edit(1, "two", "B", "see one|twoB;");
	await click("[data-branch-prev]:enabled");
	await b.wait(`document.querySelector('[data-transcript]')?.dataset.transcript===${JSON.stringify(empty)}`);
	await answer("see one;");
	await rest(b);
	const now = await spot(b);
	assert.equal(now.end, 0);
	assert.equal(now.held, false);
	assert.deepEqual(b.errors, []);
	assert.deepEqual(server.errors, []);
});

// 运行中收到的回报先排队，继续时才写入历史。收到回报后仍可能失败或主动停止。
for (const report of ["interrupt", "pause"]) {
	test(`排队的子代理回报随重试写入，${report === "pause" ? "主动停止后原样重发" : "再次失败后点重试"}保留原问题`, async (t) => {
		const { b, server, as, target, send, click, wait, action, answer } = await session(t);
		await send("slow failure");
		await wait(`!!document.querySelector('[data-composer-stop]')`);
		await server.host.root(async (ctx) => {
			const control = await ctx.get(SessionControl, { session: target.session });
			await control.send(
				{
					conversation: target.conversation,
					author: { kind: "subagent", conversation: "123", name: "Helper", outcome: "answered" },
					whenBusy: "steer",
					requestId: "report",
					text: report,
				},
				ctx,
			);
		}, context);
		await wait(failed);
		const state = () => api(server, as, target, (remote, ctx) => remote.unfinished({}, ctx));
		const { entry, task } = await state();
		assert.ok(entry && task);
		assert.equal(await api(server, as, target, (remote, ctx) => remote.resume({ entry, task }, ctx)), "started");
		if (report === "pause") {
			await wait(`!!document.querySelector('[data-composer-stop]')`);
			await click("[data-composer-stop]");
			await wait(`!document.querySelector('[data-composer-stop]')`);
		} else await b.wait(`document.querySelectorAll('[data-notice="negative"]').length>1`);
		const interrupted = await state();
		assert.equal(interrupted.entry, entry);
		assert.notEqual(interrupted.task, task);
		if (report === "pause") {
			await action(0, "edit");
			await b.settled("[data-branch-save]");
			await click("[data-branch-save]");
		} else {
			await wait(failed);
			await click("[data-branch-retry]");
		}
		await answer(`see slow failure|${report};`);
		assert.deepEqual(await api(server, as, target, async (remote, ctx) => (await remote.list({}, ctx)).edges), []);
		assert.deepEqual(b.errors, []);
		assert.deepEqual(server.errors, []);
	});
}

test("重答中断后继续提问再编辑，两条后续都属于未生成回答的分支", async (t) => {
	const { b, server, send, action, wait, edit, click } = await session(t);
	await send("unanswered", "see unanswered;");
	await action(0, "regenerate");
	await wait(`!!document.querySelector('[data-notice="negative"]')`);
	await send("more", "see unanswered|more;");
	await edit(1, "more", "!", "see unanswered|more!;");
	await click("[data-branch-tree]");
	await wait(`document.querySelectorAll('[data-branch-target]').length===3`);
	assert.equal(
		await b.evaluate(
			`document.querySelector('[data-branch-joint="0"]')?.closest('li').querySelectorAll('[data-branch-target]').length`,
		),
		2,
	);
	assert.deepEqual(b.errors, []);
	assert.deepEqual(server.errors, []);
});
