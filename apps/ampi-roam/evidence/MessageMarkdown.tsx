// Long messages can dominate a page turn. Parse the ones at the reading line (plus a short overscan)
// before the rest. The article, its actions and the quote's source stay mounted even before formatting.
import { Markdown } from "@earendil-works/elanor-markdown/react";
import { PureComponent, createRef, startTransition } from "react";

type Props = { text: string; scrollerOf: (node: Element) => HTMLElement };
type Snapshot = { scroller: HTMLElement; anchor?: Element; top?: number } | null;

export class MessageMarkdown extends PureComponent<Props, { ready: boolean }, Snapshot> {
	override state = { ready: this.props.text.length < 512 || typeof IntersectionObserver === "undefined" };
	private readonly placeholder = createRef<HTMLDivElement>();
	private observer?: IntersectionObserver;

	override componentDidMount() {
		const node = this.placeholder.current;
		if (!node) return;
		// In a document without layout there is no viewport to intersect. Never leave its text blank.
		if (!node.ownerDocument.documentElement.getClientRects().length) {
			this.setState({ ready: true });
			return;
		}
		this.observer = new IntersectionObserver((entries) => {
			if (!entries.some((entry) => entry.isIntersecting)) return;
			this.observer?.disconnect();
			startTransition(() => this.setState({ ready: true }));
		}, { root: this.props.scrollerOf(node), rootMargin: "240px" });
		this.observer.observe(node);
	}

	override componentWillUnmount() {
		this.observer?.disconnect();
	}

	// Measure immediately before React replaces the estimate, not in the observer: scrolling and
	// multiple rows may intervene. Restore by residual offset so native scroll anchoring never doubles it.
	override getSnapshotBeforeUpdate(): Snapshot {
		const node = this.placeholder.current;
		if (!node) return null;
		const scroller = this.props.scrollerOf(node);
		if (scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= 1) return { scroller };
		const line = scroller.getBoundingClientRect().top + 12;
		if (node.getBoundingClientRect().bottom > line) return null;
		let anchor = node.closest("article")?.nextElementSibling;
		while (anchor && anchor.getBoundingClientRect().bottom <= line) anchor = anchor.nextElementSibling;
		return anchor ? { scroller, anchor, top: anchor.getBoundingClientRect().top } : null;
	}

	override componentDidUpdate(_: Props, _previous: { ready: boolean }, snapshot?: Snapshot) {
		if (!snapshot) return;
		const { anchor, top, scroller } = snapshot;
		if (!anchor) scroller.scrollTop = scroller.scrollHeight;
		else if (anchor.isConnected && top !== undefined) scroller.scrollTop += anchor.getBoundingClientRect().top - top;
	}

	override render() {
		if (this.state.ready) return <Markdown text={this.props.text} />;
		const lines = Math.min(30, Math.ceil(this.props.text.length / 55));
		return <div ref={this.placeholder} aria-busy="true" style={{ height: `${lines * 1.25}rem` }} />;
	}
}
