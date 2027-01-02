// Captures system audio (Core Audio tap) and the built-in microphone as separate tracks.
//
// stdout: frames of [type: UInt8][length: UInt32 LE][payload]
//   's' system audio, 'm' mic audio: 16 kHz mono Int16 LE PCM
//   'j' JSON event
// Requires macOS 14.2+; the app must check before launching it.
// Exits when stdin closes, so it never outlives the app.
// SIGUSR1 halts the system track, to test stall recovery.
import AVFoundation
import CoreAudio
import Foundation

let outputQueue = DispatchQueue(label: "output")
let controlQueue = DispatchQueue(label: "control")

func send(_ type: Character, _ payload: Data) {
    outputQueue.async {
        var frame = Data([type.asciiValue!])
        var length = UInt32(payload.count).littleEndian
        withUnsafeBytes(of: &length) { frame.append(contentsOf: $0) }
        frame.append(payload)
        do { try FileHandle.standardOutput.write(contentsOf: frame) } catch { exit(0) }
    }
}

func event(_ name: String, _ fields: [String: Any] = [:]) {
    var body = fields
    body["event"] = name
    if let data = try? JSONSerialization.data(withJSONObject: body) { send("j", data) }
}

struct AudioError: LocalizedError {
    let step: String
    let status: OSStatus
    var errorDescription: String? { "\(step) failed (\(status))" }
}

func check(_ status: OSStatus, _ step: String) throws {
    if status != noErr { throw AudioError(step: step, status: status) }
}

func address(_ selector: AudioObjectPropertySelector) -> AudioObjectPropertyAddress {
    AudioObjectPropertyAddress(mSelector: selector, mScope: kAudioObjectPropertyScopeGlobal,
                               mElement: kAudioObjectPropertyElementMain)
}

let targetFormat = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16_000,
                                 channels: 1, interleaved: true)!

/// Runs `work` on controlQueue once things settle: Bluetooth fires several changes in a row.
final class Debouncer {
    private var pending: DispatchWorkItem?
    func schedule(_ work: @escaping () -> Void) {
        pending?.cancel()
        let item = DispatchWorkItem(block: work)
        pending = item
        controlQueue.asyncAfter(deadline: .now() + 0.5, execute: item)
    }
}

func watch(_ object: AudioObjectID, _ selector: AudioObjectPropertySelector, _ change: @escaping () -> Void) {
    var property = address(selector)
    let status = AudioObjectAddPropertyListenerBlock(object, &property, controlQueue) { _, _ in change() }
    if status != noErr { event("warning", ["message": "cannot watch audio changes (\(status))"]) }
}

final class SystemCapture {
    /// Called when the tap's format changes, e.g. a headset switching to call mode.
    var onFormatChange: () -> Void = {}
    private var tap = AudioObjectID(kAudioObjectUnknown)
    private var device = AudioObjectID(kAudioObjectUnknown)
    private var proc: AudioDeviceIOProcID?
    private let ioQueue = DispatchQueue(label: "system-io", qos: .userInitiated)
    private var lastAudio = DispatchTime.now() // ioQueue only

    /// The tap delivers silence when nothing plays, so a gap means it died. Headsets
    /// switching to call mode cause this without any change notification.
    var isStalled: Bool {
        proc != nil && ioQueue.sync { DispatchTime.now() > lastAudio + 0.3 }
    }

    func start() throws {
        do { try open() } catch { stop(); throw error }
    }

    private func format() throws -> AudioStreamBasicDescription {
        var property = address(kAudioTapPropertyFormat)
        var stream = AudioStreamBasicDescription()
        var size = UInt32(MemoryLayout.size(ofValue: stream))
        try check(AudioObjectGetPropertyData(tap, &property, 0, nil, &size, &stream), "read tap format")
        return stream
    }

    private func sampleRate() -> Double? { (try? format())?.mSampleRate }

    private func open() throws {
        let description = CATapDescription(monoGlobalTapButExcludeProcesses: [])
        description.uuid = UUID()
        description.isPrivate = true
        description.muteBehavior = .unmuted
        try check(AudioHardwareCreateProcessTap(description, &tap), "create tap")

        var stream = try format()
        guard let source = AVAudioFormat(streamDescription: &stream),
              let converter = AVAudioConverter(from: source, to: targetFormat) else {
            throw AudioError(step: "create converter", status: -1)
        }

        let aggregate: [String: Any] = [
            kAudioAggregateDeviceNameKey: "Meeting Helper Capture",
            kAudioAggregateDeviceUIDKey: "com.meetinghelper.capture." + UUID().uuidString,
            kAudioAggregateDeviceIsPrivateKey: true,
            kAudioAggregateDeviceTapAutoStartKey: true,
            kAudioAggregateDeviceTapListKey: [[
                kAudioSubTapUIDKey: description.uuid.uuidString,
                kAudioSubTapDriftCompensationKey: true,
            ]],
        ]
        try check(AudioHardwareCreateAggregateDevice(aggregate as CFDictionary, &device), "create device")

        try check(AudioDeviceCreateIOProcIDWithBlock(&proc, device, ioQueue) { [weak self] _, input, _, _, _ in
            self?.lastAudio = .now()
            guard let buffer = AVAudioPCMBuffer(pcmFormat: source, bufferListNoCopy: input, deallocator: nil),
                  buffer.frameLength > 0 else { return }
            let capacity = AVAudioFrameCount(Double(buffer.frameLength) * 16_000 / source.sampleRate) + 64
            guard let out = AVAudioPCMBuffer(pcmFormat: targetFormat, frameCapacity: capacity) else { return }
            var consumed = false
            var error: NSError?
            converter.convert(to: out, error: &error) { _, status in
                if consumed { status.pointee = .noDataNow; return nil }
                consumed = true
                status.pointee = .haveData
                return buffer
            }
            if error == nil, out.frameLength > 0, let samples = out.int16ChannelData?[0] {
                send("s", Data(bytes: samples, count: Int(out.frameLength) * 2))
            }
        }, "create io proc")
        try check(AudioDeviceStart(device, proc), "start device")
        ioQueue.sync { lastAudio = .now() + 1.5 } // the first buffer can take a while
        let rate = source.sampleRate
        let current = tap
        watch(tap, kAudioTapPropertyFormat) { [weak self] in
            guard let self, self.tap == current, self.sampleRate() != rate else { return }
            self.onFormatChange()
        }
        event("system-started", ["sampleRate": rate])
    }

    /// Testing only: silently stops delivery, as a headset mode switch can.
    func simulateStall() {
        if let proc { AudioDeviceStop(device, proc) }
    }

    func stop() {
        if let proc {
            AudioDeviceStop(device, proc)
            AudioDeviceDestroyIOProcID(device, proc)
        }
        if device != kAudioObjectUnknown { AudioHardwareDestroyAggregateDevice(device) }
        if tap != kAudioObjectUnknown { AudioHardwareDestroyProcessTap(tap) }
        proc = nil
        device = AudioObjectID(kAudioObjectUnknown)
        tap = AudioObjectID(kAudioObjectUnknown)
    }
}

/// Always the built-in mic: opening a Bluetooth headset's mic drops its sound to call quality.
/// Macs without a built-in mic use the macOS default.
func findMicrophone() -> AVCaptureDevice? {
    AVCaptureDevice.DiscoverySession(deviceTypes: [.microphone, .external], mediaType: .audio,
                                     position: .unspecified).devices.first { UInt32(bitPattern: $0.transportType) == kAudioDeviceTransportTypeBuiltIn }
        ?? AVCaptureDevice.default(for: .audio)
}

final class MicCapture: NSObject, AVCaptureAudioDataOutputSampleBufferDelegate {
    private var session: AVCaptureSession?
    private var currentUID: String?
    private let queue = DispatchQueue(label: "mic-io", qos: .userInitiated)

    /// No-op if already running on the right mic.
    func start() throws {
        let device = findMicrophone()
        if let session, session.isRunning, device?.uniqueID == currentUID { return }
        stop()
        guard let device else { throw AudioError(step: "find microphone", status: -1) }
        let session = AVCaptureSession()
        let input = try AVCaptureDeviceInput(device: device)
        let output = AVCaptureAudioDataOutput()
        output.audioSettings = [
            AVFormatIDKey: kAudioFormatLinearPCM, AVSampleRateKey: 16_000, AVNumberOfChannelsKey: 1,
            AVLinearPCMBitDepthKey: 16, AVLinearPCMIsFloatKey: false,
            AVLinearPCMIsBigEndianKey: false, AVLinearPCMIsNonInterleaved: false,
        ]
        output.setSampleBufferDelegate(self, queue: queue)
        guard session.canAddInput(input), session.canAddOutput(output) else {
            throw AudioError(step: "configure microphone", status: -1)
        }
        session.addInput(input)
        session.addOutput(output)
        session.startRunning()
        self.session = session
        currentUID = device.uniqueID
        event("mic-started", ["name": device.localizedName, "uid": device.uniqueID])
    }

    func stop() { session?.stopRunning(); session = nil; currentUID = nil }

    func captureOutput(_ output: AVCaptureOutput, didOutput sample: CMSampleBuffer,
                       from connection: AVCaptureConnection) {
        guard let block = CMSampleBufferGetDataBuffer(sample) else { return }
        var data = Data(count: CMBlockBufferGetDataLength(block))
        let count = data.count
        let status = data.withUnsafeMutableBytes {
            CMBlockBufferCopyDataBytes(block, atOffset: 0, dataLength: count, destination: $0.baseAddress!)
        }
        if status == noErr { send("m", data) }
    }
}

signal(SIGPIPE, SIG_IGN)

let system = SystemCapture()
let mic = MicCapture()
let systemChange = Debouncer()
let micChange = Debouncer()

func startSystem() {
    do { try system.start() } catch {
        event("error", ["source": "system", "message": error.localizedDescription])
    }
}

func startMic() {
    do { try mic.start() } catch {
        event("error", ["source": "mic", "message": error.localizedDescription])
    }
}

func restartSystem() {
    systemChange.schedule {
        event("output-changed")
        system.stop()
        startSystem()
    }
}

let hardware = AudioObjectID(kAudioObjectSystemObject)
system.onFormatChange = restartSystem
watch(hardware, kAudioHardwarePropertyDefaultOutputDevice, restartSystem)

// Rebuilds only the system track, so the mic keeps recording.
let stallTimer = DispatchSource.makeTimerSource(queue: controlQueue)
stallTimer.schedule(deadline: .now() + 0.5, repeating: 0.1)
stallTimer.setEventHandler {
    guard system.isStalled else { return }
    event("system-stalled")
    system.stop()
    startSystem()
}
stallTimer.resume()

func followMicChanges() {
    for selector in [kAudioHardwarePropertyDefaultInputDevice, kAudioHardwarePropertyDevices] {
        watch(hardware, selector) { micChange.schedule(startMic) }
    }
}

event("mic-permission", ["status": AVCaptureDevice.authorizationStatus(for: .audio).rawValue])
// One prompt at a time: microphone first, then system audio.
AVCaptureDevice.requestAccess(for: .audio) { granted in
    controlQueue.async {
        if granted { startMic(); followMicChanges() } else {
            event("error", ["source": "mic", "message": "permission denied"])
        }
        startSystem()
        event("ready")
    }
}

Thread.detachNewThread {
    while !FileHandle.standardInput.availableData.isEmpty {}
    controlQueue.sync { system.stop(); mic.stop() }
    exit(0)
}

signal(SIGUSR1, SIG_IGN)
let stallSignal = DispatchSource.makeSignalSource(signal: SIGUSR1, queue: controlQueue)
stallSignal.setEventHandler { system.simulateStall() }
stallSignal.resume()

RunLoop.main.run()
