// Native macOS operator prototype. Owns only the verified embedded Cua child.
// Production selection remains disabled until native safety validation.
import AppKit
import Carbon
import Darwin
import Foundation

private enum GuardError: Error { case invalidConfiguration, controlUnavailable, childFailure }

private func now() -> Int64 { Int64(Date().timeIntervalSince1970 * 1000) }

private func privateDirectory(_ path: String) -> Bool {
    var info = stat()
    return lstat(path, &info) == 0 &&
        (info.st_mode & mode_t(S_IFMT)) == mode_t(S_IFDIR) &&
        info.st_uid == geteuid() && (info.st_mode & 0o077) == 0
}

private func privateSocket(_ path: String) -> Bool {
    var info = stat()
    return lstat(path, &info) == 0 &&
        (info.st_mode & mode_t(S_IFMT)) == mode_t(S_IFSOCK) &&
        info.st_uid == geteuid() && (info.st_mode & 0o077) == 0
}

// Keep the direct child's PID unreaped until exit is observed. A PID that we
// have not reaped cannot be reused between the exit check and a termination.
private final class OwnedDaemon {
    private(set) var pid: pid_t = 0
    private var writer: Int32 = -1
    init(executable: String, socket: String) throws {
        var fds: [Int32] = [-1, -1]
        guard pipe(&fds) == 0 else { throw GuardError.childFailure }
        var opened = true
        defer { if opened { close(fds[0]); close(fds[1]) } }
        for fd in fds {
            guard fcntl(fd, F_SETFD, FD_CLOEXEC) == 0 else { throw GuardError.childFailure }
        }
        var actions: posix_spawn_file_actions_t? = nil
        guard posix_spawn_file_actions_init(&actions) == 0 else { throw GuardError.childFailure }
        defer { posix_spawn_file_actions_destroy(&actions) }
        guard posix_spawn_file_actions_adddup2(&actions, fds[0], STDIN_FILENO) == 0,
              posix_spawn_file_actions_addclose(&actions, fds[0]) == 0,
              posix_spawn_file_actions_addclose(&actions, fds[1]) == 0,
              posix_spawn_file_actions_addopen(&actions, STDOUT_FILENO, "/dev/null", O_WRONLY, 0) == 0,
              posix_spawn_file_actions_addopen(&actions, STDERR_FILENO, "/dev/null", O_WRONLY, 0) == 0
        else { throw GuardError.childFailure }

        var env = ProcessInfo.processInfo.environment
        env.removeValue(forKey: "DEVBRIDGE_CUA_AUTHORIZATION_ID")
        env.removeValue(forKey: "DEVBRIDGE_CARD_AGENT")
        env["CUA_DRIVER_PARENT_LIVENESS_STDIN"] = "1"
        let args = [executable, "serve", "--embedded", "--socket", socket, "--no-automation-prompts"]
        var argv = args.map { strdup($0) } + [nil]
        var envp = env.sorted { $0.key < $1.key }.map { strdup($0.key + "=" + $0.value) } + [nil]
        defer { argv.forEach { free($0) }; envp.forEach { free($0) } }
        guard argv.dropLast().allSatisfy({ $0 != nil }), envp.dropLast().allSatisfy({ $0 != nil }) else {
            throw GuardError.childFailure
        }
        var child: pid_t = 0
        let result = executable.withCString { file in
            argv.withUnsafeMutableBufferPointer { a in
                envp.withUnsafeMutableBufferPointer { e in
                    posix_spawn(&child, file, &actions, nil, a.baseAddress!, e.baseAddress!)
                }
            }
        }
        guard result == 0, child > 0 else { throw GuardError.childFailure }
        pid = child
        writer = fds[1]
        close(fds[0])
        opened = false
    }

    private func closeLiveness() {
        if writer >= 0 { close(writer); writer = -1 }
    }

    func exited() throws -> Bool {
        if pid == 0 { return true }
        var status: Int32 = 0
        let result = waitpid(pid, &status, WNOHANG)
        if result == pid { pid = 0; closeLiveness(); return true }
        if result == 0 || (result < 0 && errno == EINTR) { return false }
        // Never signal an identity that has unexpectedly been reaped elsewhere.
        pid = 0
        closeLiveness()
        throw GuardError.childFailure
    }

    @discardableResult func stop(orderly: Bool) throws -> Bool {
        if try exited() { return false }
        closeLiveness()
        if orderly {
            let deadline = ProcessInfo.processInfo.systemUptime + 0.6
            while ProcessInfo.processInfo.systemUptime < deadline {
                if try exited() { return true }
                usleep(20_000)
            }
        }
        // Only the owned, unreaped direct child can be signalled.
        if kill(pid, SIGKILL) != 0 && errno != ESRCH { throw GuardError.childFailure }
        let deadline = ProcessInfo.processInfo.systemUptime + 1.0
        while ProcessInfo.processInfo.systemUptime < deadline {
            if try exited() { return true }
            usleep(20_000)
        }
        throw GuardError.childFailure
    }

    deinit { _ = try? stop(orderly: false) }
}

private struct Request: Decodable {
    let seq: Int64
    let epoch: Int
    let driverPid: Int32
    let startedAt: Int64
    let active: Bool
    let operation: String?
    let delivery: String?
    let recent: [String]?
}

private final class Card: NSPanel {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
}
private final class CardButton: NSButton {
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
}

@MainActor private final class Operator: NSObject, NSApplicationDelegate {
    let directory: URL
    let executable: String
    let socketRoot: String
    private let authorization: String
    private let panel = Card(
        contentRect: NSRect(x: 0, y: 0, width: 350, height: 192),
        styleMask: [.titled, .nonactivatingPanel],
        backing: .buffered, defer: false
    )
    private let title = NSTextField(labelWithString: "DevBridge · ComputerUse")
    private let detail = NSTextField(wrappingLabelWithString: "Starting native operator")
    private let history = NSTextField(wrappingLabelWithString: "")
    private let pause = CardButton(title: "Pause", target: nil, action: nil)
    private let stop = CardButton(title: "Stop", target: nil, action: nil)
    private var hotkey: EventHotKeyRef?
    private var handler: EventHandlerRef?
    private var timer: Timer?
    private var daemon: OwnedDaemon?
    private var mode = "running"
    private var epoch = 0
    private var seq: Int64 = -1
    private var active = false
    private var attached = false
    private var error = ""
    private var heartbeat = ProcessInfo.processInfo.systemUptime
    private var started = ProcessInfo.processInfo.systemUptime
    private var lastActivity = ProcessInfo.processInfo.systemUptime
    private var exiting = false
    private var socket: String { socketRoot + "/g" + String(epoch) + ".sock" }

    init(directory: String, executable: String, socketRoot: String) throws {
        let env = ProcessInfo.processInfo.environment
        guard privateDirectory(directory), privateDirectory(socketRoot),
              executable.hasPrefix("/"),
              env["CUA_DRIVER_EMBEDDED"] == "1",
              env["CUA_DRIVER_PERMISSION_MODE"] == "standard",
              env["CUA_DRIVER_DISABLE_SCREENCAPTURE"] == "1",
              env["CUA_DRIVER_DANGEROUSLY_BYPASS_APPROVALS"] == nil,
              let id = env["DEVBRIDGE_CUA_AUTHORIZATION_ID"],
              UUID(uuidString: id)?.uuidString.lowercased() == id
        else { throw GuardError.invalidConfiguration }
        self.directory = URL(fileURLWithPath: directory, isDirectory: true)
        self.executable = executable
        self.socketRoot = socketRoot
        self.authorization = id
        super.init()
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        do {
            try setupCard()
            try registerHotkey()
            // EOF from the extension host is a terminal stop. The input is
            // liveness only, never a command or approval channel.
            FileHandle.standardInput.readabilityHandler = { handle in
                if handle.availableData.isEmpty {
                    handle.readabilityHandler = nil
                    // Even if AppKit is wedged, process exit closes the
                    // owned daemon's parent-liveness pipe. No clean receipt.
                    DispatchQueue.global().asyncAfter(deadline: .now() + 2) { Darwin._exit(1) }
                    DispatchQueue.main.async { self.terminate(clean: false) }
                }
            }
            try startDaemon()
            let heartbeatTimer = Timer(timeInterval: 0.10, repeats: true) { [weak self] _ in
                DispatchQueue.main.async { self?.tick() }
            }
            timer = heartbeatTimer
            RunLoop.main.add(heartbeatTimer, forMode: .common)
        } catch { terminate(clean: false) }
    }

    private func setupCard() throws {
        guard let screen = NSScreen.main else { throw GuardError.controlUnavailable }
        panel.title = "DevBridge Operator"
        panel.level = .floating
        panel.isFloatingPanel = true
        panel.hidesOnDeactivate = false
        panel.isMovableByWindowBackground = true
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        // This requests native capture exclusion. Actual ScreenCaptureKit
        // behavior must be validated on the target macOS version.
        panel.sharingType = .none
        guard panel.sharingType == .none else { throw GuardError.controlUnavailable }
        let label = ProcessInfo.processInfo.environment["DEVBRIDGE_CARD_AGENT"] ?? "AI agent"
        title.stringValue = String(label.prefix(80)) + " · ComputerUse"
        title.font = NSFont.boldSystemFont(ofSize: 15)
        detail.maximumNumberOfLines = 2
        history.maximumNumberOfLines = 3
        history.font = NSFont.systemFont(ofSize: 11)
        pause.target = self
        pause.action = #selector(togglePause)
        stop.target = self
        stop.action = #selector(stopPressed)
        pause.bezelStyle = .rounded
        stop.bezelStyle = .rounded
        let buttons = NSStackView(views: [pause, stop])
        buttons.distribution = .fillEqually
        let hint = NSTextField(labelWithString: "Emergency stop: Control + Option + Esc")
        hint.font = NSFont.systemFont(ofSize: 11)
        let stack = NSStackView(views: [title, detail, history, buttons, hint])
        stack.orientation = .vertical
        stack.alignment = .leading
        stack.spacing = 8
        stack.edgeInsets = NSEdgeInsets(top: 12, left: 12, bottom: 12, right: 12)
        panel.contentView = stack
        let visible = screen.visibleFrame
        panel.setFrameOrigin(NSPoint(x: visible.maxX - 362, y: visible.maxY - 232))
        panel.orderFrontRegardless()
    }

    private func registerHotkey() throws {
        var type = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
        let result = InstallEventHandler(GetApplicationEventTarget(), { _, _, data in
            guard let data = data else { return OSStatus(eventNotHandledErr) }
            let owner = Unmanaged<Operator>.fromOpaque(data).takeUnretainedValue()
            DispatchQueue.main.async { owner.stopPressed() }
            return OSStatus(noErr)
        }, 1, &type, Unmanaged.passUnretained(self).toOpaque(), &handler)
        guard result == noErr else { throw GuardError.controlUnavailable }
        let id = EventHotKeyID(signature: OSType(0x44424355), id: 1)
        guard RegisterEventHotKey(UInt32(kVK_Escape), UInt32(controlKey | optionKey), id,
                                  GetApplicationEventTarget(), 0, &hotkey) == noErr
        else { throw GuardError.controlUnavailable }
    }

    private func startDaemon() throws {
        guard daemon == nil, hotkey != nil, panel.isVisible, panel.sharingType == .none,
              privateDirectory(socketRoot), socket.utf8.count < 100
        else { throw GuardError.controlUnavailable }
        daemon = try OwnedDaemon(executable: executable, socket: socket)
        started = ProcessInfo.processInfo.systemUptime
        lastActivity = started
        attached = false
        seq = -1
        active = false
        detail.stringValue = "Starting private Cua runtime"
    }

    private func write(_ value: Data, name: String) throws {
        try value.write(to: directory.appendingPathComponent(name), options: .atomic)
    }

    private func publish() throws {
        let screenTop = NSScreen.screens.first?.frame.maxY ?? 0
        let frame = panel.frame
        let hasDaemon = daemon != nil && privateSocket(socket)
        let values: [String: Any] = [
            "guardPid": Int(getpid()), "hwnd": panel.windowNumber,
            "driverPid": hasDaemon ? Int(daemon!.pid) : 0,
            "mode": mode, "epoch": epoch, "seq": seq,
            "visible": panel.isVisible, "hotkey": hotkey != nil,
            "affinity": panel.sharingType == .none, "at": now(), "error": error,
            "rect": [frame.minX, screenTop - frame.maxY, frame.maxX, screenTop - frame.minY]
        ]
        try write(JSONSerialization.data(withJSONObject: values), name: "ready.json")
        heartbeat = ProcessInfo.processInfo.systemUptime
    }

    private func readRequest() throws -> Request? {
        let url = directory.appendingPathComponent("request.json")
        guard FileManager.default.fileExists(atPath: url.path) else { return nil }
        let fd = open(url.path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK)
        if fd < 0 {
            if errno == ENOENT { return nil }
            throw GuardError.invalidConfiguration
        }
        let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
        defer { try? handle.close() }
        var info = stat()
        guard fstat(fd, &info) == 0,
              (info.st_mode & mode_t(S_IFMT)) == mode_t(S_IFREG),
              info.st_uid == geteuid(), info.st_size <= 16_384, info.st_size > 0
        else { throw GuardError.invalidConfiguration }
        let data = try handle.read(upToCount: 16_385) ?? Data()
        guard data.count <= 16_384 else { throw GuardError.invalidConfiguration }
        return try JSONDecoder().decode(Request.self, from: data)
    }

    private func tick() {
        if exiting { return }
        do {
            guard privateDirectory(directory.path), privateDirectory(socketRoot), hotkey != nil,
                  panel.sharingType == .none else { throw GuardError.controlUnavailable }
            let time = ProcessInfo.processInfo.systemUptime
            if mode == "running" {
                guard let owned = daemon, try !owned.exited() else { throw GuardError.childFailure }
                if !privateSocket(socket) && (attached || time - started > 20) { throw GuardError.childFailure }
                if privateSocket(socket), let request = try readRequest(), request.epoch == epoch, request.seq > seq {
                    guard request.driverPid == owned.pid, request.seq >= 0,
                          (!request.active || attached)
                    else { throw GuardError.invalidConfiguration }
                    attached = true
                    seq = request.seq
                    active = request.active
                    lastActivity = time
                    detail.stringValue = active
                        ? String((request.delivery ?? "observation").prefix(24)) + " · " + String((request.operation ?? "").prefix(80))
                        : "Ready"
                    history.stringValue = (request.recent ?? []).prefix(3).map { String($0.prefix(100)) }.joined(separator: "\n")
                    if active { panel.orderFrontRegardless() }
                    try publish()
                }
            }
            if FileManager.default.fileExists(atPath: directory.appendingPathComponent("shutdown-request").path) {
                terminate(clean: mode == "running" && attached && !active)
                return
            }
            let visible = mode != "running" || !attached || active || time - lastActivity < 15
            if visible && !panel.isVisible { panel.orderFrontRegardless(); try publish() }
            if !visible && panel.isVisible { panel.orderOut(nil); try publish() }
            if time - heartbeat >= 1 { try publish() }
        } catch {
            self.error = "Native operator safety stop"
            stopPressed()
        }
    }

    @objc private func togglePause() {
        if mode == "stopped" { return }
        if mode == "running" {
            mode = "paused"; epoch += 1; seq = -1; active = false; attached = false
            do {
                pause.title = "Resume"; detail.stringValue = "Paused · resume creates a fresh runtime"
                panel.orderFrontRegardless()
                try publish() // Invalidate the epoch before the proxy sees disconnect.
                try daemon?.stop(orderly: false); daemon = nil
                try publish()
            } catch { stopPressed() }
        } else {
            do {
                mode = "running"; epoch += 1; pause.title = "Pause"
                panel.orderFrontRegardless(); try startDaemon(); try publish()
            } catch { stopPressed() }
        }
    }

    @objc func stopPressed() {
        if mode == "stopped" { terminate(clean: false); return }
        mode = "stopped"; epoch += 1; seq = -1; active = false; attached = false
        pause.isEnabled = false
        stop.title = "Close"
        detail.stringValue = "Stopped · reauthorize locally in DevBridge"
        panel.orderFrontRegardless()
        do {
            try publish()
            try daemon?.stop(orderly: false); daemon = nil
            try publish()
        } catch { terminate(clean: false) }
    }

    private func cleanReceipt() throws {
        let root = directory.deletingLastPathComponent()
        let armed = root.appendingPathComponent("authorization-armed")
        guard try String(contentsOf: armed, encoding: .utf8) == authorization else {
            throw GuardError.invalidConfiguration
        }
        // Atomic receipt is written only after verified owned-child exit.
        let receipt = root.appendingPathComponent("authorization-clean")
        let temporary = directory.appendingPathComponent("authorization-clean.tmp")
        try Data(authorization.utf8).write(to: temporary, options: .withoutOverwriting)
        let handle = try FileHandle(forWritingTo: temporary)
        defer { try? handle.close() }
        try handle.synchronize()
        let fd = open(root.path, O_RDONLY | O_DIRECTORY)
        guard fd >= 0 else { throw GuardError.childFailure }
        defer { close(fd) }
        guard rename(temporary.path, receipt.path) == 0 else { throw GuardError.childFailure }
        do {
            guard fsync(fd) == 0 else { throw GuardError.childFailure }
            try write(Data("1".utf8), name: "shutdown-clean")
        } catch {
            try? FileManager.default.removeItem(at: receipt)
            throw error
        }
    }

    private func terminate(clean: Bool) {
        if exiting { return }
        exiting = true
        timer?.invalidate()
        FileHandle.standardInput.readabilityHandler = nil
        var success = false
        do {
            let stopped = try daemon?.stop(orderly: clean) ?? false
            daemon = nil
            if clean && stopped { try cleanReceipt(); success = true }
        } catch { success = false }
        if let hotkey = hotkey { UnregisterEventHotKey(hotkey) }
        if let handler = handler { RemoveEventHandler(handler) }
        panel.orderOut(nil)
        // EOF also closes the child's liveness pipe if the guard is killed.
        Darwin.exit(success ? 0 : 1)
    }
}

@main private struct GuardMain {
    @MainActor static func main() {
        umask(0o077)
        guard CommandLine.arguments.count == 4 else { Darwin.exit(2) }
        do {
            let app = NSApplication.shared
            app.setActivationPolicy(.accessory)
            let owner = try Operator(directory: CommandLine.arguments[1],
                                     executable: CommandLine.arguments[2],
                                     socketRoot: CommandLine.arguments[3])
            app.delegate = owner
            withExtendedLifetime(owner) { app.run() }
        } catch { Darwin.exit(1) }
    }
}
