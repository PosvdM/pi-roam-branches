// 模拟供应商把收到的历史回显到回答中，便于验证分支内容。
import { defineFacet } from "@earendil-works/pi-roam/v1";
import { fauxAssistantMessage as answer, fauxProvider, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { HarnessSettings, thingHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { ModelProviderCode } from "@earendil-works/pi-roam/v1/worker/providers";
import { FAUX_PROVIDER, FauxModelProvider } from "./contract.ts";

export default defineFacet((_host, self) => {
	thingHarness(self, FauxModelProvider);
	self.contribute(HarnessSettings, { retry: { enabled: false }, compaction: { keepRecentTokens: 1 } });
	self.contribute(ModelProviderCode, [{ kind: FauxModelProvider.name, load: async () => provider() }]);
});

function provider() {
	const faux = fauxProvider({ provider: FAUX_PROVIDER });
	let retry = false;
	let requests = 0;
	let stories = 0;
	let flaky = 0;
	let paused = 0;
	let broken = false;
	let regenerations = 0;
	return {
		...faux.provider,
		streamSimple(model, context, options) {
			const all = JSON.stringify(context.messages);
			const words = context.messages
				.filter((m) => m.role === "user")
				.map((m) =>
					typeof m.content === "string" ? m.content : m.content.filter((p) => p.type === "text").at(1)?.text,
				);
			const tools = context.messages.filter((m) => m.role === "toolResult");
			const outcome = () => {
				switch (words.at(-1)) {
					case "给海岛故事写一句开场白。":
						return answer(++stories === 1 ? "天还没亮，渡船先到了。" : "灯塔收到一封没有署名的信。");
					case "让守塔人回信。":
						return answer("他写下地址，把信塞进岸边的红邮筒。");
					case "让守塔人回信。用灯光。":
						return answer("他把灯熄了三次。海平线上亮起一盏小小的蓝灯。");
				}
				if (all.includes("BRANCH_TEST_COMPACT") || all.includes("You are a context summarization assistant"))
					return answer("TEST_SUMMARY");
				if (words.at(-1) === "overflow" && ++requests === 2)
					return answer("", { stopReason: "error", errorMessage: "prompt is too long" });
				if (words.at(-1) === "unanswered" && ++regenerations === 2)
					return answer("", { stopReason: "error", errorMessage: "Interrupted" });
				if (words.at(-1) === "interrupt" && !retry) {
					retry = true;
					return answer("", { stopReason: "error", errorMessage: "Interrupted" });
				}
				if (words.at(-1)?.startsWith("flaky") && ++flaky <= 2)
					return answer("", { stopReason: "error", errorMessage: "fetch failed" });
				if (words.at(-1) === "effect") {
					if (!tools.length)
						return answer(fauxToolCall("codemode", { code: 'return "checkpoint"' }), { stopReason: "toolUse" });
					if (!broken) {
						broken = true;
						return answer("", { stopReason: "error", errorMessage: "fetch failed" });
					}
				}
				if (words.at(-1) === "slow failure")
					return async () => {
						await new Promise((resolve) => setTimeout(resolve, 3000));
						return answer("", { stopReason: "error", errorMessage: "fetch failed" });
					};
				if (words.at(-1) === "wait" || (words.at(-1) === "pause" && ++paused <= (words.length === 1 ? 2 : 1)))
					return async () => {
						await new Promise((resolve) => {
							if (options.signal.aborted) resolve(undefined);
							else options.signal.addEventListener("abort", resolve, { once: true });
						});
						return answer("", { stopReason: "aborted" });
					};
				if (words.at(-1) === "alpha" && !tools.length)
					return answer(fauxToolCall("codemode", { code: 'return "checkpoint"' }), { stopReason: "toolUse" });
				const saved = tools.some((m) => !m.isError && JSON.stringify(m.content).includes("checkpoint"));
				return answer(
					`see ${words.join("|")}; tools=${tools.length}; saved=${saved}; answers=${context.messages.filter((m) => m.role === "assistant").length}; model=${model.id}; summary=${all.includes("TEST_SUMMARY")}; chat=${all.includes("<chat>") && all.includes("port8080")}`,
				);
			};
			faux.setResponses([outcome()]);
			return faux.provider.streamSimple(model, context, options);
		},
	};
}
