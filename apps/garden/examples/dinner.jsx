const dish = (n) => `Dish ${n}`;

export default (
	<Garden title="Dinner, three dishes" now="Prep">
		<Node id="prep" title="Prep everything" state="doing">
			Cut the belly in 3 cm cubes. Scale the fish. Wash the greens.
		</Node>
		<Node id="belly" title={`${dish(1)}: braised pork belly`} state="todo" needs="prep">
			Brown it, then braise until soft.
		</Node>
		<Node id="fish" title={`${dish(2)}: steamed fish`} state="todo" needs="belly">
			8 minutes on high heat, once the stove is free.
		</Node>
		<Node id="greens" title={`${dish(3)}: garlic greens`} state="todo">
			2 minutes, last. Can go beside the fish.
		</Node>
		<Node id="serve" title="Serve" state="todo" needs="belly, fish, greens" />
	</Garden>
);
