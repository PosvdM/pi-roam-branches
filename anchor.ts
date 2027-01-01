import type { Host } from "@earendil-works/pi-roam/v1";
import { useHost } from "@earendil-works/pi-roam/v1/web";
import { useLayoutEffect } from "react";

// 点箭头时切换按钮的位置：top 是到滚动区顶边的距离，below 是到所在行底边的距离。
export type Spot = { entry: number; top: number; below: number };

const SCROLLER = "[data-transcript-scroller]";
const TAKEOVER = ["wheel", "touchstart", "pointerdown", "keydown"] as const;
const WAIT = 15000;
// 分支列表读不到时不会出现切换按钮，只按消息所在的行定位，不能一直占着滚动区。
const SETTLE = 3000;

export function columnOf(dock: Element | null) {
	return dock?.parentElement?.parentElement?.parentElement;
}

export function spotOf(button: Element, entry: number): Spot | undefined {
	const scroller = button.closest(SCROLLER);
	const row = button.closest("[data-scroll-anchor]");
	// 撤回后没有发言的版本没有对应的记录，直接进入末尾。
	if (!scroller || !row || !entry) return;
	const { top } = button.getBoundingClientRect();
	return {
		entry,
		top: top - scroller.getBoundingClientRect().top,
		below: row.getBoundingClientRect().bottom - top,
	};
}

// setMain 会重新挂载会话，位置由发起切换的页面交给目标对话的新输入框，只用一次。
// 各会话的对话编号会重复，key 须包含用户和会话。不传 spot 时清掉上一次未取走的位置。
const pending = new WeakMap<Host, { key: string; spot: Spot; deadline: number }>();
export function handSpot(host: Host, key: string, spot?: Spot) {
	if (spot) pending.set(host, { key, spot, deadline: Date.now() + WAIT });
	else pending.delete(host);
}

export function useLanding(key: string, dock: Element | null) {
	const host = useHost();
	useLayoutEffect(() => {
		const column = columnOf(dock);
		const item = pending.get(host);
		if (!column || item?.key !== key) return;
		pending.delete(host);
		if (Date.now() <= item.deadline) return land(column, item.spot);
	}, [host, key, dock]);
}

// Roam 打开对话时停在末尾，只画最新的若干行。这里借用它恢复滚动位置的标记（data-restoring 和
// data-scroll-wanted，见其 docs/page.md 的「A list keeps its reader's row」），由列表加载并画出目标行，
// 不改地址和页面历史。
function land(column: Element, spot: Spot): () => void {
	const anchor = `entry:${spot.entry}`;
	let scroller: HTMLElement | undefined;
	let section: Element | undefined;
	let gaps: (() => void) | undefined;
	let frame = 0;
	let waited = 0;
	let placed = 0;
	let still = 0;
	let last = performance.now();

	const hold = (on: boolean) => {
		if (!scroller || on === (scroller.dataset.scrollWanted === anchor)) return;
		if (on) {
			scroller.dataset.restoring = "";
			scroller.dataset.scrollWanted = anchor;
		} else {
			delete scroller.dataset.scrollWanted;
			delete scroller.dataset.restoring;
		}
	};
	const detach = () => {
		for (const type of TAKEOVER) section?.removeEventListener(type, release, { capture: true });
		hold(false);
		scroller = undefined;
		section = undefined;
	};
	function release() {
		cancelAnimationFrame(frame);
		const list = scroller;
		detach();
		if (list?.querySelector("[data-transcript-gap]")) gaps = fillGaps(list);
	}
	const attach = () => {
		const found = column.querySelector<HTMLElement>(SCROLLER);
		if (!found) return;
		scroller = found;
		section = found.closest("[data-transcript]") ?? found;
		// 读者开始滚动或点「滚动到末尾」时立即让出。
		for (const type of TAKEOVER) section.addEventListener(type, release, { capture: true, passive: true });
		hold(true);
	};
	// 切换按钮要等分支列表读到后才出现，之前先按行底估算。返回是否已找到按钮。
	const align = () => {
		const row = scroller?.querySelector(`[data-row-key][data-scroll-anchor="${anchor}"]`);
		if (!scroller || !row) return false;
		placed ||= waited;
		const box = row.querySelector("[data-branch-versions] button")?.getBoundingClientRect();
		const view = scroller.getBoundingClientRect();
		const at = (box ? box.top : row.getBoundingClientRect().bottom - spot.below) - view.top;
		// 新页面的输入区可能更高，不能把按钮留在可视范围外。
		const goal = Math.max(0, Math.min(spot.top, scroller.clientHeight - (box?.height ?? spot.below)));
		const from = scroller.scrollTop;
		if (Math.abs(at - goal) >= 1) scroller.scrollTop += at - goal;
		const moved = Math.abs(scroller.scrollTop - from) >= 1;
		// 上方的行还没画够就到了顶。恢复期间列表不会往上补行，先松开，补出后再对齐。
		const short =
			at - goal <= -1 &&
			!moved &&
			!!scroller.querySelector('[data-transcript-edge="more"],[data-transcript-edge="loading"]');
		hold(!short);
		still = moved || short ? 0 : still + 1;
		return !!box;
	};
	const step = () => {
		const now = performance.now();
		// 后台标签页不跑动画帧，回到前台后仍要有时间定位。
		waited += Math.min(now - last, 100);
		last = now;
		if (scroller && !scroller.isConnected) detach();
		if (!scroller) attach();
		const ready = align();
		if ((ready && still >= 12) || (placed && waited - placed > SETTLE) || waited > WAIT) {
			// 目标记录取不到时按没有定位处理，回到末尾。
			if (scroller && !placed) scroller.scrollTop = scroller.scrollHeight;
			release();
			return;
		}
		frame = requestAnimationFrame(step);
	};
	step();
	return () => {
		cancelAnimationFrame(frame);
		detach();
		gaps?.();
	};
}

// 目标行离末尾很远时，Roam 只取它前后的一段，中间留下要手动点的缺口。读者接近时替他点开，每次补一页。
// 加载失败的缺口没有空的 data-transcript-gap，留给读者重试。同一个缺口只点一次。
function fillGaps(scroller: HTMLElement) {
	const pressed = new WeakSet<Element>();
	const check = () => {
		const view = scroller.getBoundingClientRect();
		for (const button of scroller.querySelectorAll<HTMLButtonElement>('[data-transcript-gap=""] button:enabled')) {
			const box = button.getBoundingClientRect();
			if (pressed.has(button) || box.top > view.bottom + view.height || box.bottom < view.top - view.height)
				continue;
			pressed.add(button);
			button.click();
		}
	};
	check();
	scroller.addEventListener("scroll", check, { passive: true });
	const observer = new MutationObserver(check);
	observer.observe(scroller, { childList: true, subtree: true });
	return () => {
		scroller.removeEventListener("scroll", check);
		observer.disconnect();
	};
}
