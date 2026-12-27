const cups = [["Mon", 42], ["Tue", 47], ["Wed", 45], ["Thu", 58], ["Fri", 81]];

export default (
	<Garden title="Tea stall at the harbour" now="Second week open. The rain cover is the next thing to settle.">
		<Node id="opening" title="Open the stall" state="done" from="permit letter; the first receipt">
			Permit, cart and supplier are in place. Open Monday to Friday, 7 to 11.
		</Node>
		<Node id="menu" title="The menu" state="doing">
			Four teas and one cake. Short enough to say aloud.
			<Choice id="milk" title="Which milk" pick="oat">
				<Node id="oat" title="Oat">Keeps a morning without ice.</Node>
				<Node id="dairy" title="Dairy">Cheaper, but needs a cold box.</Node>
			</Choice>
			<Node id="cake" title="Find a baker for the cake" state="waiting" waits="Mira">
				Mira brings samples. Until then the menu says "cake soon".
			</Node>
		</Node>
		<Node id="learned" title="What we know about the customers">
			<Figure title="Cups sold in the first week">
				<svg viewBox="0 0 300 120">
					{cups.map(([day, n], i) => (
						<g>
							<rect x={20 + i * 56} y={100 - n} width={34} height={n} tone={day === "Fri" ? "accent" : "muted"} />
							<text x={37 + i * 56} y={115} textAnchor="middle">{day}</text>
							<text x={37 + i * 56} y={95 - n} textAnchor="middle">{n}</text>
						</g>
					))}
				</svg>
			</Figure>
			<Claim id="ferry" title="The ferry decides the morning" standing="supported" from="tally sheet, week 1; ferry timetable">
				Two of three cups go in the ten minutes before a ferry leaves.
			</Claim>
			<Claim id="tourists" title="Tourists are the main customers" standing="overturned" from="tally sheet, week 1">
				We thought so before opening. Nine of ten buy on the way to work.
			</Claim>
			<Claim id="friday" title="Fridays stay this strong" standing="assumed">
				One Friday is not a pattern. Look again after the fourth.
			</Claim>
		</Node>
		<Node id="rain" title="Be ready for rain" state="todo" needs="menu">
			<Ask
				id="cover"
				title="What do we do when it rains?"
				options={[
					{ name: "Buy an awning", gain: "Open every day", cost: "220, and ten minutes to set up" },
					{ name: "Stay closed", gain: "Nothing to buy", cost: "About one morning a week" },
				]}
				suggest="Buy an awning"
			>
				The forecast says a wet month.
			</Ask>
		</Node>
		<Node id="winter" title="Move indoors for the winter" state="idea" needs="learned">
			The market hall rents a corner by the month.
		</Node>
	</Garden>
);
