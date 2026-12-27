import AppKit
import AVFoundation
import Carbon.HIToolbox
import WebKit

let logFile: FileHandle? = {
    let path = ProcessInfo.processInfo.environment["PIVOICE_LOG"] ?? NSHomeDirectory() + "/Library/Logs/PiVoice.log"
    // A long log is set aside, not deleted: the Voice Desk app counts usage from all of them.
    if ((try? FileManager.default.attributesOfItem(atPath: path)[.size] as? Int) ?? 0) ?? 0 > 5_000_000 {
        try? FileManager.default.moveItem(atPath: path, toPath: path.replacingOccurrences(of: ".log", with: "-\(Int(Date().timeIntervalSince1970)).log"))
    }
    let file = open(path, O_WRONLY | O_CREAT | O_APPEND, 0o600)
    let handle = file < 0 ? nil : FileHandle(fileDescriptor: file)
    return handle
}()
func log(_ text: String) { try? logFile?.write(contentsOf: Data("\(Date().ISO8601Format()) \(text)\n".utf8)) }

/// Takes clicks without taking the keyboard from the app in front.
final class Panel: NSPanel { override var canBecomeKey: Bool { true } }

final class App: NSObject, NSApplicationDelegate, NSMenuDelegate, WKScriptMessageHandler, WKUIDelegate, WKNavigationDelegate, EngineHost {
    private let desk = Desk()
    private var item: NSStatusItem!, panel: Panel!, web: WKWebView!, engine: Engine?
    private var muted = false, pageReady = false, waitingJS: [String] = [], activity: NSObjectProtocol?, state = "off", caption = "", began = Date()
    let testWav = ProcessInfo.processInfo.environment["PIVOICE_WAV"].flatMap { FileManager.default.contents(atPath: $0)?.base64EncodedString() }
    private var defaults: UserDefaults { .standard }

    func applicationDidFinishLaunching(_: Notification) {
        log("app started")
        item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength); item.isVisible = testWav == nil
        let menu = NSMenu(); menu.delegate = self; item.menu = menu
        icon()
        makePanel()
        hotKey(UInt32(kVK_ANSI_V), 1); hotKey(UInt32(kVK_ANSI_M), 2)
        var spec = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
        InstallEventHandler(GetApplicationEventTarget(), { _, event, _ in
            var id = EventHotKeyID()
            GetEventParameter(event, EventParamName(kEventParamDirectObject), EventParamType(typeEventHotKeyID), nil, MemoryLayout<EventHotKeyID>.size, nil, &id)
            DispatchQueue.main.async { if id.id == 1 { app.toggle() } else { app.toggleMute() } }
            return noErr
        }, 1, &spec, nil, nil)
        NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.didWakeNotification, object: nil, queue: .main) { [weak self] _ in
            DispatchQueue.main.asyncAfter(deadline: .now() + 2) { self?.engine?.wake() }
        }
        if CommandLine.arguments.contains("--start") { toggle() }
    }

    func applicationWillTerminate(_: Notification) { engine?.stop() }
    // Opening the app again starts a call: the way in when the menu bar is full.
    func applicationShouldHandleReopen(_: NSApplication, hasVisibleWindows _: Bool) -> Bool { if engine == nil { toggle() }; return false }

    private func hotKey(_ key: UInt32, _ id: UInt32) {
        var ref: EventHotKeyRef?
        let status = RegisterEventHotKey(key, UInt32(controlKey | optionKey), EventHotKeyID(signature: 0x5056_4F43, id: id), GetApplicationEventTarget(), 0, &ref)
        if status != noErr { log("hot key \(id) refused: \(status)") }
    }

    // MARK: the call

    @objc func toggle() {
        if let engine {
            engine.stop(); self.engine = nil; state = "off"; panel.orderOut(nil); icon(); log("call ended")
            if let activity { ProcessInfo.processInfo.endActivity(activity) }; activity = nil
            return
        }
        // Keeps timers and audio alive while other apps are in front; the Mac may still sleep when left alone.
        activity = ProcessInfo.processInfo.beginActivity(options: [.userInitiatedAllowingIdleSystemSleep, .latencyCritical], reason: "Voice call")
        muted = false; js("ui.mute(false)")
        place(); if testWav != nil { panel.alphaValue = 0; panel.ignoresMouseEvents = true }
        panel.orderFrontRegardless()
        begin()
        Pi.call(["op": "places"]) { [weak self] result in
            if case .failure(let error) = result { self?.engineLine("tool", "Pi: \(error.localizedDescription)"); log("pi: \(error.localizedDescription)") }
        }
        icon()
    }

    /// Starts the chosen model on an empty conversation, in the panel too: a model knows only what was said since here.
    private func begin(_ note: String? = nil) {
        let choice = EngineChoice.current, made = choice.make(self, desk)
        began = Date(); log("call started: \(choice.id)")
        js("ui.clear()"); if let note { engineLine("tool", note) }
        engine = made
        if testWav == nil {
            AVCaptureDevice.requestAccess(for: .audio) { ok in DispatchQueue.main.async {
                guard self.engine === made else { return }
                if ok { made.start() } else { self.engineState("error", "Allow the microphone in System Settings › Privacy") }
            } }
        } else { made.start() }
    }

    /// Goes on with the call on a new conversation. Sessions at work go on, and are still announced.
    @objc func renew() { restart("New conversation") }
    private func restart(_ note: String) {
        guard let old = engine else { return }
        old.stop()
        engineState("connecting", note)
        // The old one says goodbye before the page's sound is opened again.
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.8) { if self.engine === old { self.begin(note); if self.muted { self.engine?.mute(true) } } }
    }

    @objc func toggleMute() {
        guard let engine else { return }
        muted.toggle(); engine.mute(muted); js("ui.mute(\(muted))"); icon()
    }

    func engineState(_ state: String, _ caption: String?) {
        if let caption { self.caption = caption }
        if self.state != state { log("state \(state) \(caption ?? "")") }
        self.state = state
        js("ui.state(\(jsonText([state]))[0]\(caption.map { ",\(jsonText([$0]))[0]" } ?? ""))"); icon()
    }
    func engineLine(_ who: String, _ text: String) {
        if ProcessInfo.processInfo.environment["PIVOICE_TRACE"] != nil { log("\(who): \(text)") }
        js("ui.line(\(jsonText([who]))[0],\(jsonText([text]))[0])")
    }
    func js(_ code: String) {
        guard pageReady else { waitingJS.append(code); return }
        web.evaluateJavaScript("\(code);0") { _, error in if let error { log("page: \(error)") } }
    }

    private func icon() {
        let name = engine == nil ? "waveform" : muted ? "mic.slash.fill" : state == "error" ? "exclamationmark.triangle.fill" : "waveform.circle.fill"
        item.button?.image = NSImage(systemSymbolName: name, accessibilityDescription: "Pi Voice \(engine == nil ? "off" : state)")
    }

    // MARK: the panel

    private func makePanel() {
        let config = WKWebViewConfiguration()
        config.mediaTypesRequiringUserActionForPlayback = []
        if testWav != nil {
            // Tests speak from a file and never open the microphone; WebKit hides a page's addresses until it captures.
            typealias Set = @convention(c) (AnyObject, Selector, Bool) -> Void
            let sel = NSSelectorFromString("_setICECandidateFilteringEnabled:")
            if config.preferences.responds(to: sel) { unsafeBitCast(config.preferences.method(for: sel), to: Set.self)(config.preferences, sel, false) } else { log("test: no ICE switch") }
        }
        config.userContentController.add(self, name: "host")
        web = WKWebView(frame: .init(x: 0, y: 0, width: 372, height: 60), configuration: config)
        web.uiDelegate = self; web.navigationDelegate = self
        if testWav != nil {
            // Tests are silent, from out here: the page a test runs is the one a call runs.
            typealias Mute = @convention(c) (AnyObject, Selector, UInt) -> Void
            let sel = NSSelectorFromString("_setPageMuted:")
            if web.responds(to: sel) { unsafeBitCast(web.method(for: sel), to: Mute.self)(web, sel, 1) } else { log("test: no mute switch") }
        }
        web.setValue(false, forKey: "drawsBackground")
        web.autoresizingMask = [.width, .height]
        panel = Panel(contentRect: web.frame, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        panel.level = .floating; panel.isFloatingPanel = true; panel.hidesOnDeactivate = false; panel.becomesKeyOnlyIfNeeded = true
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary]
        panel.isOpaque = false; panel.backgroundColor = .clear; panel.hasShadow = true; panel.isMovableByWindowBackground = true
        panel.title = "Pi Voice"
        let content = NSView(frame: web.frame); content.addSubview(web)
        // The page takes every click, so the orb's side of the bar is the handle to move the panel by.
        let handle = Handle(frame: .init(x: 0, y: 2, width: 170, height: 58)); handle.autoresizingMask = [.minYMargin]
        content.addSubview(handle)
        panel.contentView = content
        load()
    }
    private func load() {
        pageReady = false
        guard let url = Bundle.main.url(forResource: "index", withExtension: "html"), let html = try? String(contentsOf: url, encoding: .utf8) else { return log("no page") }
        // A secure origin of its own: the page may use the microphone.
        web.loadHTMLString(html, baseURL: URL(string: "https://pi-voice.localhost/"))
    }
    private func place() {
        guard panel.frame.origin == .zero || !NSScreen.screens.contains(where: { $0.visibleFrame.intersects(panel.frame) }), let area = NSScreen.main?.visibleFrame else { return }
        panel.setFrameOrigin(.init(x: area.maxX - panel.frame.width - 16, y: area.maxY - panel.frame.height - 12))
    }
    private func expand(_ on: Bool) {
        var frame = panel.frame; let height: CGFloat = on ? 380 : 60
        frame.origin.y += frame.height - height; frame.size.height = height
        panel.setFrame(frame, display: true, animate: true)
    }

    func userContentController(_: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String: Any], let kind = body["k"] as? String else { return }
        switch kind {
        case "ready": pageReady = true; let all = waitingJS; waitingJS = []; all.forEach(js)
        case "mute": toggleMute()
        case "new": renew()
        case "end": if engine != nil { toggle() }
        case "expand": expand(body["on"] as? Bool ?? false)
        case "log": log("page \(body["m"] ?? "")")
        default: engine?.page(kind, body)
        }
    }
    func webView(_: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin, initiatedByFrame _: WKFrameInfo, type: WKMediaCaptureType, decisionHandler: @escaping (WKPermissionDecision) -> Void) {
        decisionHandler(type == .microphone && origin.host == "pi-voice.localhost" ? .grant : .deny)
    }
    func webViewWebContentProcessDidTerminate(_: WKWebView) { log("page process ended"); load(); engine?.wake() }

    // MARK: the menu

    /// The call, then the voice model, then the settings that model has: nothing that does not apply now.
    func menuNeedsUpdate(_ menu: NSMenu) {
        menu.removeAllItems()
        let choice = EngineChoice.current
        if engine != nil { menu.addItem(.sectionHeader(title: status(choice))) }
        menu.addItem(entry(engine == nil ? "Start Call" : "End Call", #selector(toggle), "v", [.control, .option]))
        if engine != nil {
            menu.addItem(entry(muted ? "Unmute" : "Mute", #selector(toggleMute), "m", [.control, .option]))
            menu.addItem(entry("New Conversation", #selector(renew)))
        }
        menu.addItem(.sectionHeader(title: "Voice Model"))
        for one in EngineChoice.all { menu.addItem(option(one.name, "engine", one.id, on: one.id == choice.id, note: one.note)) }
        menu.addItem(.separator())
        for setting in choice.settings {
            let inner = NSMenu(), parent = entry("\(setting.title): \(setting.name)", nil)
            for (value, name) in setting.options { inner.addItem(option(name, setting.key, value, on: value == setting.value)) }
            parent.submenu = inner; menu.addItem(parent)
        }
        menu.addItem(.separator())
        menu.addItem(entry("Show Log", #selector(openLog)))
        menu.addItem(entry("Quit Pi Voice", #selector(quit), "q", .command))
    }

    private func status(_ choice: EngineChoice) -> String {
        if state == "error" { return caption }
        let minutes = Int(Date().timeIntervalSince(began) / 60)
        let doing = muted ? "Muted" : ["connecting": "Connecting", "speaking": "Speaking", "working": "Working in Pi"][state] ?? "Listening"
        return "\(choice.name) · \(doing)\(minutes > 0 ? " · \(minutes) min" : "")"
    }

    private func entry(_ title: String, _ action: Selector?, _ key: String = "", _ keys: NSEvent.ModifierFlags = []) -> NSMenuItem {
        let item = NSMenuItem(title: title, action: action, keyEquivalent: key)
        item.target = self; item.keyEquivalentModifierMask = keys
        return item
    }

    private func option(_ title: String, _ key: String, _ value: String, on: Bool, note: String? = nil) -> NSMenuItem {
        let item = entry(title, #selector(choose))
        item.representedObject = [key, value]; item.state = on ? .on : .off; item.subtitle = note
        return item
    }

    /// Takes the choice; a call goes on with it at once. Choosing what is already chosen changes nothing.
    @objc private func choose(_ sender: NSMenuItem) {
        guard sender.state == .off, let pair = sender.representedObject as? [String] else { return }
        defaults.set(pair[1], forKey: pair[0])
        restart("Switched to \(pair[0] == "engine" ? EngineChoice.current.name : sender.title)")
    }
    @objc private func openLog() { NSWorkspace.shared.open(URL(fileURLWithPath: NSHomeDirectory() + "/Library/Logs/PiVoice.log")) }
    @objc private func quit() { NSApp.terminate(nil) }
}

final class Handle: NSView {
    override func mouseDown(with event: NSEvent) { window?.performDrag(with: event) }
    override func acceptsFirstMouse(for _: NSEvent?) -> Bool { true }
}

signal(SIGPIPE, SIG_IGN)
let app = App()
NSApplication.shared.setActivationPolicy(.accessory)
NSApplication.shared.delegate = app
NSApplication.shared.run()
