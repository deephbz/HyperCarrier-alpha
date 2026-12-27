type Plugin = (parser: typeof Parser) => typeof Parser;
export declare class Parser {
	static extend(...plugins: Plugin[]): typeof Parser;
	static parse(source: string, options: { ecmaVersion: "latest"; sourceType: "module"; locations: true }): unknown;
}
export declare function jsx(): Plugin;
