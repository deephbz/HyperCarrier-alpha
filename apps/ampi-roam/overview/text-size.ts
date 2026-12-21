// Purpose: the root font size in CSS px, for the few sizes AmPi computes in code (the Timeline's lane height in its
// scroll anchoring, the Arc timeline's label fitting). Pi Roam's text size (Cmd/Ctrl + and −) writes the root element's
// `style` (upstream `plugins/chrome/text-size.tsx`); one MutationObserver on that attribute reads the computed size once
// per change, shared by every reader, never per frame. CSS sizes AmPi in rem and needs none of this.
import { useSyncExternalStore } from "react";

/** The browser's default root font size, before anything reads it. */
const FALLBACK = 16;

let size = FALLBACK;
let observer: MutationObserver | undefined;
const listeners = new Set<() => void>();

function read(): number {
	const px = parseFloat(getComputedStyle(document.documentElement).fontSize);
	return Number.isFinite(px) && px > 0 ? px : FALLBACK;
}

function subscribe(listener: () => void): () => void {
	listeners.add(listener);
	if (!observer) {
		size = read();
		observer = new MutationObserver(() => {
			const next = read();
			if (next === size) return;
			size = next;
			for (const each of listeners) each();
		});
		observer.observe(document.documentElement, { attributes: true, attributeFilter: ["style"] });
	}
	return () => {
		listeners.delete(listener);
		if (listeners.size || !observer) return;
		observer.disconnect();
		observer = undefined;
	};
}

/** The root font size in px (16 at Pi Roam's 100 %); a change of the page's text size renders the reader again. */
export function useRootFontSize(): number {
	return useSyncExternalStore(subscribe, () => (observer ? size : read()), () => FALLBACK);
}
