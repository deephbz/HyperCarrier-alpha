// The icons on the brand's pixel grid, as Pi's own Home draws them. The settings can
// give any app one; an app without one shows its own icon.
import type { PixelGlyph } from "@earendil-works/pi-roam/v1/web/home";

const COLORS = { c: "coral", y: "yellow", b: "blue", s: "cyan" } as const;

/** A glyph from its rows: `c`, `y`, `b` and `s` are cells of coral, yellow, blue and cyan, anything else is empty. */
export function glyph(...rows: readonly string[]): PixelGlyph {
	const cells = rows.flatMap((row, y) =>
		[...row].flatMap((cell, x) => (cell in COLORS ? [[y, x, COLORS[cell as keyof typeof COLORS]] as const] : [])),
	);
	return { columns: Math.max(...rows.map((row) => row.length)), cells };
}

/** The top session: a speech bubble. */
export const TOP_GLYPH = glyph(
	".cccyyybb.",
	"c........b",
	"c..c.y.b.b",
	"c........b",
	".cccyyybb.",
	"..cc......",
	"..c.......",
);

export const GLYPHS: Readonly<Record<string, PixelGlyph>> = {
	"pi.coding.app": glyph("..c..yb..", ".c...y.b.", "c...y...b", ".c.y...b.", "..cy..b.."),
	// Work on a time line.
	"hc.grounds.app": glyph("cc.yy.bb.", "cc.yy.bb.", ".........", ".ss.cc.yy", ".ss.cc.yy"),
	"hc.garden.app": glyph("ss.....bb", ".sss.bbb.", "...syb...", "....y....", "..ccccc.."),
	"hc.ampi.app": glyph("ccccc....", ".........", "..yyyyy..", ".........", ".....bbbb"),
	// A column chart.
	"hc.studies.app": glyph("......s", "..y...s", "..y.b.s", "c.y.b.s", "c.y.b.s"),
};
