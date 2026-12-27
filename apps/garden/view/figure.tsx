// A figure's shapes, drawn from checked data: known tags and attributes only (core/run.ts), colours by tone.
import { createElement, type ReactNode } from "react";
import type { Figure, Shape } from "../core/model.ts";
import css from "./garden.module.css";

const draw = (shape: Shape | string, key: number): ReactNode => {
	if (typeof shape === "string") return shape;
	const { tone, ...attrs } = shape.attrs;
	return createElement(shape.tag, { ...attrs, key, ...(tone === undefined ? {} : { "data-tone": tone }) }, ...shape.children.map(draw));
};

export function FigureView({ figure }: { readonly figure: Figure }) {
	return (
		<figure className={css.figure}>
			<div className={css.figureBox}>{draw({ ...figure.svg, attrs: { ...figure.svg.attrs, role: "img" } }, 0)}</div>
			<figcaption>{figure.title}</figcaption>
		</figure>
	);
}
