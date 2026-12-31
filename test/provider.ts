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
				if (all.includes("BRANCH_TEST_COMPACT") || all.includes("You are a context summarization assistant"))
					return answer("TEST_SUMMARY");
				if (words.at(-1) === "overflow" && ++requests === 2)
					return answer("", { stopReason: "error", errorMessage: "prompt is too long" });
				if (words.at(-1) === "interrupt" && !retry) {
					retry = true;
					return answer("", { stopReason: "error", errorMessage: "Interrupted" });
				}
				if (words.at(-1) === "wait")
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
