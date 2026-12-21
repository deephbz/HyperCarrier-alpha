// Purpose: provide a small macOS window for a local or self-hosted Pi Roam server.
// Scope: server selection, local standby startup, and an optional owner-link helper.
import AppKit
import WebKit

private enum DockSettings {
	static let defaults = UserDefaults.standard
	static let primaryOriginKey = "primaryOrigin"
	static let localPiNameKey = "localPiName"
	static let signInHelperKey = "primarySignInHelper"
	static let localOrigin = URL(string: "http://127.0.0.1")!
	static let localStoreID: UUID = {
		let key = "localWebsiteDataStore"
		if let raw = defaults.string(forKey: key), let id = UUID(uuidString: raw) { return id }
		let id = UUID()
		defaults.set(id.uuidString, forKey: key)
		return id
	}()

	static func primaryOrigin() -> URL? {
		guard let raw = defaults.string(forKey: primaryOriginKey),
		      let url = URL(string: raw.trimmingCharacters(in: .whitespacesAndNewlines)),
		      let components = URLComponents(url: url, resolvingAgainstBaseURL: false),
		      components.scheme?.lowercased() == "https", components.host != nil,
		      components.user == nil, components.password == nil,
		      components.path.isEmpty || components.path == "/",
		      components.query == nil, components.fragment == nil else { return nil }
		return URL(string: "https://\(components.host!)\(components.port.map { ":\($0)" } ?? "")/")
	}

	static func isSameOrigin(_ candidate: URL, as expected: URL) -> Bool {
		candidate.scheme?.lowercased() == expected.scheme?.lowercased()
			&& candidate.host?.lowercased() == expected.host?.lowercased()
			&& (candidate.port ?? (candidate.scheme == "https" ? 443 : 80))
				== (expected.port ?? (expected.scheme == "https" ? 443 : 80))
			&& candidate.user == nil && candidate.password == nil
	}
}

private func cliURL() -> URL? {
	let home = FileManager.default.homeDirectoryForCurrentUser
	if let configured = UserDefaults.standard.string(forKey: "piRoamCLI"),
	   configured.hasPrefix("/"), FileManager.default.isExecutableFile(atPath: configured) {
		return URL(fileURLWithPath: configured)
	}
	let candidates = [
		home.appendingPathComponent(".local/bin/ampi-pi-roam"),
		home.appendingPathComponent(".local/bin/pi-roam"),
		URL(fileURLWithPath: "/opt/homebrew/bin/pi-roam"),
		URL(fileURLWithPath: "/usr/local/bin/pi-roam"),
	]
	if let found = candidates.first(where: { FileManager.default.isExecutableFile(atPath: $0.path) }) { return found }
	let process = Process()
	process.executableURL = URL(fileURLWithPath: "/usr/bin/which")
	process.arguments = ["pi-roam"]
	let output = Pipe()
	process.standardOutput = output
	process.standardError = FileHandle.nullDevice
	guard (try? process.run()) != nil else { return nil }
	let data = output.fileHandleForReading.readDataToEndOfFile()
	process.waitUntilExit()
	guard process.terminationStatus == 0,
	      let path = String(data: data, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines),
	      path.hasPrefix("/"), FileManager.default.isExecutableFile(atPath: path) else { return nil }
	return URL(fileURLWithPath: path)
}

private func localOwnerLink() -> URL? {
	guard let executable = cliURL() else { return nil }
	let process = Process()
	let output = Pipe()
	process.executableURL = executable
	let name = UserDefaults.standard.string(forKey: DockSettings.localPiNameKey)?
		.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
	process.arguments = (name.isEmpty ? [] : ["--pi", name]) + ["start"]
	process.standardInput = FileHandle.nullDevice
	process.standardOutput = output
	process.standardError = FileHandle.nullDevice
	guard (try? process.run()) != nil else { return nil }
	let data = output.fileHandleForReading.readDataToEndOfFile()
	process.waitUntilExit()
	guard process.terminationStatus == 0,
	      let text = String(data: data, encoding: .utf8) else { return nil }
	for token in text.split(whereSeparator: { $0.isWhitespace }).reversed() {
		guard let url = URL(string: String(token)),
		      url.scheme == "http", let host = url.host?.lowercased(),
		      ["127.0.0.1", "localhost", "::1", "[::1]"].contains(host),
		      url.user == nil, url.password == nil, url.query == nil,
		      let port = url.port, (1...65535).contains(port),
		      (url.path == "/_p4/sign-in/owner/" || url.path == "/_pi-roam/sign-in/owner/"),
		      url.fragment?.range(of: #"^[-_a-zA-Z0-9]{43}$"#, options: .regularExpression) != nil else { continue }
		return url
	}
	return nil
}

private func primaryOwnerLink() -> URL? {
	guard let origin = DockSettings.primaryOrigin(),
	      let helperPath = UserDefaults.standard.string(forKey: DockSettings.signInHelperKey),
	      helperPath.hasPrefix("/"), FileManager.default.isExecutableFile(atPath: helperPath) else { return nil }
	let process = Process()
	let output = Pipe()
	process.executableURL = URL(fileURLWithPath: helperPath)
	process.environment = ProcessInfo.processInfo.environment.merging(["AMPI_PRIMARY_ORIGIN": origin.absoluteString]) { _, new in new }
	process.standardInput = FileHandle.nullDevice
	process.standardOutput = output
	process.standardError = FileHandle.nullDevice
	guard (try? process.run()) != nil else { return nil }
	let data = output.fileHandleForReading.readDataToEndOfFile()
	process.waitUntilExit()
	guard process.terminationStatus == 0,
	      let raw = String(data: data, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines),
	      let url = URL(string: raw), DockSettings.isSameOrigin(url, as: origin),
	      (url.path == "/_p4/sign-in/owner/" || url.path == "/_pi-roam/sign-in/owner/"),
	      url.fragment?.range(of: #"^[-_a-zA-Z0-9]{43}$"#, options: .regularExpression) != nil else { return nil }
	return url
}

private func isPiRoam(_ url: URL, at origin: URL) -> Bool {
	DockSettings.isSameOrigin(url, as: origin) && url.user == nil && url.password == nil
}

private func reachable(_ origin: URL) async -> Bool {
	var request = URLRequest(url: origin, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 4)
	request.httpShouldHandleCookies = false
	guard let (data, response) = try? await URLSession.shared.data(for: request),
	      let http = response as? HTTPURLResponse, http.statusCode == 200,
	      response.url.map({ DockSettings.isSameOrigin($0, as: origin) }) == true else { return false }
	return data.range(of: Data("<title>Pi Roam</title>".utf8)) != nil
}

@MainActor
final class DockApp: NSObject, NSApplicationDelegate, WKNavigationDelegate {
	private var window: NSWindow!
	private var activeView: WKWebView!
	private var primaryView: WKWebView?
	private var localView: WKWebView?
	private var currentOrigin: URL?
	private var usingLocal = false
	private var actionInProgress = false
	private var probing = false
	private var failedPrimaryChecks = 0
	private var serverStatus: NSMenuItem!
	private var autoFailover = true

	func applicationDidFinishLaunching(_ notification: Notification) {
		buildMenu()
		window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1280, height: 820),
		                  styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
		                  backing: .buffered, defer: false)
		window.title = "AmPi Roam"
		window.isReleasedWhenClosed = false
		window.setFrameAutosaveName("HyperCarrierAmPiRoam")
		if window.frame.origin == .zero { window.center() }
		window.makeKeyAndOrderFront(nil)
		Task { await chooseInitialServer() }
		Timer.scheduledTimer(timeInterval: 60, target: self, selector: #selector(checkPrimary), userInfo: nil, repeats: true)
	}

	private func makeWebView(local: Bool) -> WKWebView {
		let configuration = WKWebViewConfiguration()
		if local {
			if #available(macOS 14.0, *) {
				configuration.websiteDataStore = WKWebsiteDataStore(forIdentifier: DockSettings.localStoreID)
			} else {
				configuration.websiteDataStore = .nonPersistent()
			}
		} else {
			configuration.websiteDataStore = .default()
		}
		let view = WKWebView(frame: .zero, configuration: configuration)
		view.navigationDelegate = self
		return view
	}

	private func chooseInitialServer() async {
		if let origin = DockSettings.primaryOrigin(), await reachable(origin) {
			failedPrimaryChecks = 0
			showPrimary(origin)
		} else {
			if DockSettings.primaryOrigin() != nil { failedPrimaryChecks = 1 }
			await showLocal()
		}
	}

	private func install(_ view: WKWebView, origin: URL, local: Bool) {
		activeView = view
		currentOrigin = origin
		usingLocal = local
		window.contentView = view
		window.makeFirstResponder(view)
		window.title = local ? "AmPi Roam — Local Pi" : "AmPi Roam — Primary Pi"
		NSApp.dockTile.badgeLabel = local ? "Local" : nil
		serverStatus.title = local ? "Local Pi" : "Primary · Connected"
	}

	private func showPrimary(_ origin: URL) {
		if primaryView == nil { primaryView = makeWebView(local: false) }
		guard let view = primaryView else { return }
		install(view, origin: origin, local: false)
		view.load(URLRequest(url: URL(string: "?app=hc.ampi.app", relativeTo: origin)!, cachePolicy: .reloadIgnoringLocalCacheData))
	}

	private func showLocal() async {
		guard !actionInProgress else { return }
		actionInProgress = true
		serverStatus.title = "Starting local Pi…"
		defer { actionInProgress = false }
		guard let ownerLink = await Task.detached(operation: localOwnerLink).value,
		      let origin = URL(string: "/", relativeTo: ownerLink)?.absoluteURL else {
			serverStatus.title = "Local Pi unavailable"
			showFailure("Could not start Pi Roam. Install pi-roam and try Server → Use Local Pi again.")
			return
		}
		if localView == nil { localView = makeWebView(local: true) }
		guard let view = localView else { return }
		install(view, origin: origin, local: true)
		view.load(URLRequest(url: ownerLink, cachePolicy: .reloadIgnoringLocalCacheData))
	}

	@objc private func checkPrimary() {
		guard !probing, !actionInProgress, let origin = DockSettings.primaryOrigin() else { return }
		probing = true
		Task {
			defer { probing = false }
			let ready = await reachable(origin)
			failedPrimaryChecks = ready ? 0 : failedPrimaryChecks + 1
			if usingLocal {
				serverStatus.title = ready ? "Local · Primary available" : "Local Pi"
			} else if ready {
				serverStatus.title = "Primary · Connected"
			} else if autoFailover && failedPrimaryChecks >= 2 {
				await showLocal()
			}
		}
	}

	@objc private func usePrimary() {
		guard let origin = DockSettings.primaryOrigin() else {
			showFailure("Set the primary HTTPS address in Server → Configure Primary… first.")
			return
		}
		guard !actionInProgress else { return }
		actionInProgress = true
		Task {
			defer { actionInProgress = false }
			guard await reachable(origin) else {
				showFailure("The primary Pi Roam server is unreachable. The local session remains open.")
				return
			}
			autoFailover = true
			failedPrimaryChecks = 0
			showPrimary(origin)
		}
	}

	@objc private func configurePrimary() {
		let alert = NSAlert()
		alert.messageText = "Primary Pi Roam address"
		alert.informativeText = "Enter the HTTPS origin of your primary server. Leave it blank for local-only use."
		let field = NSTextField(string: UserDefaults.standard.string(forKey: DockSettings.primaryOriginKey) ?? "")
		field.placeholderString = "https://pi.example.net/"
		field.frame = NSRect(x: 0, y: 0, width: 380, height: 26)
		alert.accessoryView = field
		alert.addButton(withTitle: "Save")
		alert.addButton(withTitle: "Cancel")
		guard alert.runModal() == .alertFirstButtonReturn else { return }
		let value = field.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
		if value.isEmpty {
			UserDefaults.standard.removeObject(forKey: DockSettings.primaryOriginKey)
			autoFailover = false
			Task { await showLocal() }
			return
		}
		guard let proposed = URL(string: value),
		      let components = URLComponents(url: proposed, resolvingAgainstBaseURL: false),
		      components.scheme?.lowercased() == "https", components.host != nil,
		      components.user == nil, components.password == nil,
		      components.path.isEmpty || components.path == "/",
		      components.query == nil, components.fragment == nil else {
			showFailure("Enter an HTTPS origin without a path, login, query or fragment.")
			return
		}
		UserDefaults.standard.set(value, forKey: DockSettings.primaryOriginKey)
		failedPrimaryChecks = 0
		Task { await chooseInitialServer() }
	}

	@objc private func signIn() {
		guard !actionInProgress else { return }
		let alert = NSAlert()
		alert.messageText = "Request a new owner sign-in link?"
		alert.informativeText = "A new link may invalidate an unused link for this server."
		alert.addButton(withTitle: "Continue")
		alert.addButton(withTitle: "Cancel")
		guard alert.runModal() == .alertFirstButtonReturn else { return }
		if !usingLocal {
			let helper = UserDefaults.standard.string(forKey: DockSettings.signInHelperKey)?
				.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
			if helper.isEmpty {
				guard let currentOrigin else { return }
				activeView.load(URLRequest(url: currentOrigin, cachePolicy: .reloadIgnoringLocalCacheData))
				return
			}
		}
		actionInProgress = true
		Task {
			defer { actionInProgress = false }
			let link: URL?
			if usingLocal {
				link = await Task.detached(operation: localOwnerLink).value
			} else {
				link = await Task.detached(operation: primaryOwnerLink).value
			}
			guard let link, isPiRoam(link, at: currentOrigin ?? link) else {
				showFailure(usingLocal
					? "Could not get a local owner link. Check pi-roam availability."
					: "No valid primary sign-in helper is configured. Set primarySignInHelper in app preferences.")
				return
			}
			activeView.load(URLRequest(url: link, cachePolicy: .reloadIgnoringLocalCacheData))
		}
	}

	@objc private func reload() {
		guard let currentOrigin else { return }
		activeView.load(URLRequest(url: URL(string: "?app=hc.ampi.app", relativeTo: currentOrigin)!, cachePolicy: .reloadIgnoringLocalCacheData))
	}

	func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
	             decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
		guard action.targetFrame?.isMainFrame != false, let url = action.request.url else {
			decisionHandler(.allow)
			return
		}
		guard webView === activeView, let origin = currentOrigin, isPiRoam(url, at: origin) else {
			decisionHandler(.cancel)
			if action.navigationType == .linkActivated, ["https", "http", "mailto"].contains(url.scheme ?? "") {
				NSWorkspace.shared.open(url)
			}
			return
		}
		if url.path == "/" && url.query == nil && webView.url?.path.contains("/sign-in/owner") == true {
			decisionHandler(.cancel)
			reload()
		} else if action.targetFrame == nil {
			decisionHandler(.cancel)
			webView.load(action.request)
		} else {
			decisionHandler(.allow)
		}
	}

	private func showFailure(_ message: String) {
		let alert = NSAlert()
		alert.messageText = message
		alert.beginSheetModal(for: window)
	}

	func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
		guard webView === activeView, (error as NSError).code != NSURLErrorCancelled else { return }
		showFailure("Could not reach this Pi Roam server. Check the connection and choose Server → Reload.")
	}

	func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
		if !flag { window.makeKeyAndOrderFront(nil) }
		return true
	}

	private func buildMenu() {
		let main = NSMenu()
		func menu(_ title: String) -> NSMenu {
			let item = NSMenuItem()
			let value = NSMenu(title: title)
			item.submenu = value
			main.addItem(item)
			return value
		}
		let appMenu = menu("AmPi Roam")
		appMenu.addItem(withTitle: "About AmPi Roam", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
		appMenu.addItem(withTitle: "Sign In…", action: #selector(signIn), keyEquivalent: "").target = self
		appMenu.addItem(.separator())
		appMenu.addItem(withTitle: "Hide AmPi Roam", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
		appMenu.addItem(withTitle: "Quit AmPi Roam", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
		let edit = menu("Edit")
		edit.addItem(withTitle: "Undo", action: Selector(("undo:")), keyEquivalent: "z")
		edit.addItem(withTitle: "Redo", action: Selector(("redo:")), keyEquivalent: "Z")
		edit.addItem(.separator())
		edit.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
		edit.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
		edit.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
		edit.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
		let servers = menu("Server")
		servers.autoenablesItems = false
		serverStatus = servers.addItem(withTitle: "Starting…", action: nil, keyEquivalent: "")
		serverStatus.isEnabled = false
		servers.addItem(.separator())
		servers.addItem(withTitle: "Use Primary", action: #selector(usePrimary), keyEquivalent: "").target = self
		servers.addItem(withTitle: "Use Local Pi", action: #selector(useLocalMenu), keyEquivalent: "").target = self
		servers.addItem(withTitle: "Configure Primary…", action: #selector(configurePrimary), keyEquivalent: "").target = self
		servers.addItem(.separator())
		servers.addItem(withTitle: "Reload", action: #selector(reload), keyEquivalent: "r").target = self
		let view = menu("View")
		view.addItem(withTitle: "Enter Full Screen", action: #selector(NSWindow.toggleFullScreen(_:)), keyEquivalent: "f").keyEquivalentModifierMask = [.command, .control]
		let windows = menu("Window")
		windows.addItem(withTitle: "Minimize", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
		windows.addItem(withTitle: "Close", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
		NSApp.mainMenu = main
		NSApp.windowsMenu = windows
	}

	@objc private func useLocalMenu() {
		autoFailover = true
		Task { await showLocal() }
	}
}

@main
private struct AmPiRoamDock {
	@MainActor
	static func main() {
		let app = NSApplication.shared
		let delegate = DockApp()
		app.delegate = delegate
		app.setActivationPolicy(.regular)
		app.run()
	}
}
