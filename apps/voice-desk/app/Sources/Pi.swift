import Foundation

/// The Pi's private local socket. One JSON line each way; the `voice` command is this repository's plugin.
enum Pi {
    typealias JSON = [String: Any]
    static let queue = DispatchQueue(label: "pi", attributes: .concurrent)

    static var socketPath: String {
        ProcessInfo.processInfo.environment["PI_SOCKET"]
            ?? "\(pis)/\(UserDefaults.standard.string(forKey: "pi") ?? onlyPi ?? "default")/server.sock"
    }
    private static let pis = NSHomeDirectory() + "/Library/Application Support/Pi/pis"
    /// The Pi of a Mac that has one, whatever its name.
    private static var onlyPi: String? {
        let names = (try? FileManager.default.contentsOfDirectory(atPath: pis))?.filter { !$0.hasPrefix(".") } ?? []
        return names.count == 1 ? names[0] : nil
    }

    static func call(_ args: JSON, done: @escaping (Result<JSON, Error>) -> Void) {
        queue.async {
            let result = Result { try callSync(args) }
            DispatchQueue.main.async { done(result) }
        }
    }

    static func callSync(_ args: JSON) throws -> JSON {
        let fd = socket(AF_UNIX, SOCK_STREAM, 0)
        guard fd >= 0 else { throw Fail("no socket") }
        defer { close(fd) }
        var limit = timeval(tv_sec: 40, tv_usec: 0)
        setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &limit, socklen_t(MemoryLayout<timeval>.size))
        var on: Int32 = 1
        setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &on, 4)
        var addr = sockaddr_un()
        addr.sun_family = sa_family_t(AF_UNIX)
        let path = Array(socketPath.utf8)
        guard path.count < 104 else { throw Fail("The Pi's socket path is too long") }
        withUnsafeMutableBytes(of: &addr.sun_path) { $0.copyBytes(from: path) }
        let ok = withUnsafePointer(to: &addr) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { connect(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) }
        }
        guard ok == 0 else { throw Fail("Pi is not running") }
        var out = try JSONSerialization.data(withJSONObject: ["kind": "command", "name": "voice", "args": args])
        out.append(10)
        try out.withUnsafeBytes { raw in
            var sent = 0
            while sent < raw.count {
                let n = write(fd, raw.baseAddress! + sent, raw.count - sent)
                guard n > 0 else { throw Fail("Pi closed the connection") }
                sent += n
            }
        }
        var data = Data(), chunk = [UInt8](repeating: 0, count: 65536)
        while !data.contains(10) {
            let n = read(fd, &chunk, chunk.count)
            if n <= 0 { break }
            data.append(chunk, count: n)
        }
        guard let answer = try? JSONSerialization.jsonObject(with: data) as? JSON else { throw Fail("Pi did not answer in time") }
        if answer["kind"] as? String == "unknown" { throw Fail("The Voice control plugin is off in Pi") }
        guard let value = answer["value"] as? JSON else { throw Fail("Pi failed: \(answer["error"] ?? "unknown")") }
        if let error = value["error"] as? String { throw Fail(error) }
        return value
    }
}

struct Fail: LocalizedError {
    let text: String
    init(_ text: String) { self.text = text }
    var errorDescription: String? { text }
}

func jsonText(_ value: Any) -> String {
    (try? JSONSerialization.data(withJSONObject: value, options: [.sortedKeys, .withoutEscapingSlashes])).map { String(decoding: $0, as: UTF8.self) } ?? "null"
}

/// The operations on Pi's sessions that every engine uses, and the watch on work they started.
final class Desk {
    /// Sessions whose next finished answer is announced: the newest answer already known, and their name.
    private var watched: [String: (known: Double, name: String, busySeen: Date)] = [:]
    private var timer: Timer?
    var announce: ((_ name: String, _ text: String) -> Void)?
    static let tools: [[String: Any]] = [
        tool("list_sessions", "Lists the owner's Pi sessions, newest activity first: id, name, project, status (working, idle, failed, needs-you), minutes since activity.", ["query": "Only names or projects containing these words"], []),
        tool("read_session", "Reads a session's state and its newest answers.", ["session": "Session id"], ["session"]),
        tool("send_to_session", "Sends an instruction to a session's agent. Returns at once; the finished answer is announced later by itself.", ["session": "Session id", "message": "The complete, self-contained instruction"], ["session", "message"]),
        tool("start_session", "Starts a new session with an agent of its own on a task. Returns at once; the finished answer is announced later.", ["name": "Short name", "message": "The complete, self-contained task", "project": "Project name; left out: the most recently used project"], ["name", "message"]),
        tool("stop_session", "Stops what a session's agent is doing now. Only when the owner asked for it.", ["session": "Session id"], ["session"]),
        tool("watch_session", "Announces when this session's agent finishes.", ["session": "Session id"], ["session"]),
        tool("list_projects", "Lists the projects where sessions can be started.", [:], []),
    ]

    private static func tool(_ name: String, _ about: String, _ fields: [String: String], _ required: [String]) -> [String: Any] {
        ["type": "function", "name": name, "description": about,
         "inputSchema": ["type": "object", "properties": fields.mapValues { ["type": "string", "description": $0] }, "required": required, "additionalProperties": false] as [String: Any]]
    }

    /// Runs tool `name` off the main thread; answers text for the model.
    func run(_ name: String, _ args: [String: Any], done: @escaping (String, Bool) -> Void) {
        log("tool \(name)")
        Pi.queue.async {
            let result = Result { try self.perform(name, args) }
            DispatchQueue.main.async {
                switch result {
                case .success(let value): done(jsonText(value), true)
                case .failure(let error): log("tool failed \(name)"); done("Failed: \(error.localizedDescription)", false)
                }
            }
        }
    }

    private func perform(_ name: String, _ args: [String: Any]) throws -> Any {
        func text(_ key: String) throws -> String {
            guard let value = args[key] as? String, !value.isEmpty else { throw Fail("missing \(key)") }
            return value
        }
        switch name {
        case "list_sessions":
            let words = (args["query"] as? String ?? "").lowercased().split(separator: " ")
            let rows = (try Pi.callSync(["op": "sessions"])["sessions"] as? [Pi.JSON] ?? []).filter { row in
                let where_ = "\(row["name"] ?? "") \(row["placeName"] ?? "")".lowercased()
                return words.allSatisfy { where_.contains($0) }
            }
            return rows.prefix(25).map { row -> [String: Any] in
                ["session": row["session"]!, "name": String((row["name"] as? String ?? "").prefix(90)), "project": row["placeName"] ?? "", "status": row["status"] ?? "",
                 "minutesAgo": Int((Date().timeIntervalSince1970 - (row["touchedAt"] as? Double ?? 0) / 1000) / 60)]
            }
        case "read_session":
            var value = try Pi.callSync(["op": "read", "session": try text("session")])
            value["answers"] = (value["answers"] as? [Pi.JSON] ?? []).map { ["text": String(($0["text"] as? String ?? "").prefix(5000)), "minutesAgo": Int((Date().timeIntervalSince1970 - ($0["at"] as? Double ?? 0) / 1000) / 60)] as Pi.JSON }
            return value
        case "send_to_session":
            let session = try text("session"), message = try text("message")
            let before = try Pi.callSync(["op": "read", "session": session])
            _ = try Pi.callSync(["op": "send", "session": session, "text": message, "requestId": UUID().uuidString])
            watch(session, before)
            return ["sent": true, "to": before["name"] ?? ""]
        case "start_session":
            var ask: Pi.JSON = ["op": "new", "name": try text("name"), "text": try text("message"), "requestId": UUID().uuidString]
            if let project = args["project"] as? String, !project.isEmpty {
                let places = try Pi.callSync(["op": "places"])["places"] as? [Pi.JSON] ?? []
                let named = { (p: Pi.JSON) in (p["name"] as? String ?? "").lowercased() }
                guard let place = places.first(where: { named($0) == project.lowercased() }) ?? places.first(where: { named($0).contains(project.lowercased()) })
                else { throw Fail("no project named \(project); projects: \(places.map(named).joined(separator: ", "))") }
                ask["place"] = place["place"]
            }
            let made = try Pi.callSync(ask)
            if let session = made["session"] as? String { watch(session, ["name": ask["name"]!]) }
            return made
        case "stop_session":
            let session = try text("session")
            DispatchQueue.main.async { self.watched[session] = nil }
            return try Pi.callSync(["op": "stop", "session": session])
        case "watch_session":
            let session = try text("session")
            let now = try Pi.callSync(["op": "read", "session": session])
            guard now["state"] as? String == "working" else { return ["watching": false, "why": "it is not working now"] }
            watch(session, now)
            return ["watching": true]
        case "list_projects":
            return (try Pi.callSync(["op": "places"])["places"] as? [Pi.JSON] ?? []).compactMap { $0["name"] }
        default: throw Fail("no tool \(name)")
        }
    }

    private func watch(_ session: String, _ now: Pi.JSON) {
        let known = ((now["answers"] as? [Pi.JSON])?.last?["at"] as? Double) ?? 0
        watch(session, known: known, name: now["name"] as? String ?? "")
    }

    private func watch(_ session: String, known: Double, name: String) {
        DispatchQueue.main.async {
            self.watched[session] = (known, name, Date())
            if self.timer == nil { self.timer = .scheduledTimer(withTimeInterval: 3, repeats: true) { [weak self] _ in self?.look() } }
        }
    }

    private var looking = false
    private func look() {
        guard !watched.isEmpty, announce != nil, !looking else { return }
        looking = true
        let asked = watched
        Pi.queue.async {
            var ended: [(String, String, String, Bool)] = []
            for (session, was) in asked {
                guard let now = try? Pi.callSync(["op": "read", "session": session]) else { continue }
                let state = now["state"] as? String, last = (now["answers"] as? [Pi.JSON])?.last
                if state == "working" { continue }
                if let at = last?["at"] as? Double, at > was.known { ended.append((session, was.name, last?["text"] as? String ?? "", true)) }
                else if state == "failed" { ended.append((session, was.name, "It stopped with an error and gave no answer.", true)) }
                // Idle with nothing new: the run may not have begun yet; give up quietly after two minutes.
                else if Date().timeIntervalSince(was.busySeen) > 120 { ended.append((session, was.name, "", false)) }
            }
            DispatchQueue.main.async {
                self.looking = false
                for (session, name, text, tell) in ended where self.watched[session]?.busySeen == asked[session]?.busySeen {
                    self.watched[session] = nil
                    if tell { self.announce?(name, String(text.prefix(4000))) }
                }
            }
        }
    }
}
