import Foundation

/// The voice models a call can run on, and the settings each one has: the menu shows the chosen one's only.
struct EngineChoice {
    struct Setting {
        let key: String, title: String, options: [(value: String, name: String)]
        /// The value chosen, else the first option.
        var value: String {
            let set = UserDefaults.standard.string(forKey: key)
            return options.contains { $0.value == set } ? set! : options[0].value
        }
        var name: String { options.first { $0.value == value }!.name }
    }

    let id: String, name: String, note: String, settings: [Setting]

    static let all = [
        EngineChoice(id: "live", name: "GPT Live", note: "Included in your ChatGPT plan", settings: [
            voice("voice", ["marin", "cove", "juniper", "maple", "spruce", "ember", "vale", "breeze", "arbor", "sol"]),
            Setting(key: "backing", title: "Helper Model", options: [("gpt-6.1-sol", "GPT-6.1 Sol"), ("gpt-6-luna", "GPT-6 Luna (Fastest)"), ("gpt-6.3-astra", "GPT-6.3 Astra (Strongest)")]),
        ]),
        EngineChoice(id: "gemini4", name: "Gemini 4 Live", note: "About $1.20 an hour", settings: [voice("voice.gemini4", ["Zephyr", "Puck", "Kore", "Aoede", "Charon"])]),
        EngineChoice(id: "duplex", name: "Gemini Duplex 1", note: "About $5.40 an hour", settings: [voice("voice.duplex", ["Fola", "Puck", "Kore", "Aoede", "Charon"])]),
    ]

    private static func voice(_ key: String, _ names: [String]) -> Setting { Setting(key: key, title: "Voice", options: names.map { ($0, $0.capitalized) }) }

    static var current: EngineChoice {
        let id = ProcessInfo.processInfo.environment["PIVOICE_ENGINE"] ?? UserDefaults.standard.string(forKey: "engine")
        return all.first { $0.id == id } ?? all[0]
    }

    func value(_ key: String) -> String { ProcessInfo.processInfo.environment["PIVOICE_VOICE"].flatMap { key.hasPrefix("voice") ? $0 : nil } ?? settings.first { $0.key == key }?.value ?? "" }

    func make(_ host: EngineHost, _ desk: Desk) -> Engine { id == "live" ? LiveEngine(host: host, desk: desk, choice: self) : GeminiEngine(host: host, desk: desk, choice: self) }
}
