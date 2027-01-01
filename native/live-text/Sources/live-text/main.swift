// Turns speech into text while it is being spoken, with NVIDIA Nemotron 3.5 Streaming on the
// Neural Engine. Whisper still writes the final text; this only shows words early.
//
// Usage: live-text <models folder>. The model (about 600 MB) is downloaded there once.
// stdin:  [track u8][phrase id u32 LE][length u32 LE][Int16 mono 16 kHz]. A new id starts over.
// stdout: one JSON object per line: {"event": ...} or {"track", "id", "text", "ms"}
// Exits when stdin closes.
import FluidAudio
import Foundation

let chunkMs = 560

func send(_ body: [String: Any]) {
    guard var line = try? JSONSerialization.data(withJSONObject: body) else { return }
    line.append(0x0A)
    FileHandle.standardOutput.write(line)
}

struct Piece: Sendable {
    let track: UInt8
    let id: UInt32
    let samples: [Float]
}

func readExactly(_ count: Int) -> Data? {
    var data = Data()
    while data.count < count {
        guard let more = try? FileHandle.standardInput.read(upToCount: count - data.count), !more.isEmpty else { return nil }
        data.append(more)
    }
    return data
}

let (pieces, input) = AsyncStream.makeStream(of: Piece.self)
Thread.detachNewThread {
    while let header = readExactly(9) {
        let bytes = [UInt8](header)
        func u32(_ at: Int) -> UInt32 { (0..<4).reduce(0) { $0 | UInt32(bytes[at + $1]) << (8 * UInt32($1)) } }
        let length = Int(u32(5))
        guard length <= 4 << 20, let body = length == 0 ? Data() : readExactly(length) else { break }
        let samples = body.withUnsafeBytes { raw in
            (0..<raw.count / 2).map { Float(Int16(littleEndian: raw.loadUnaligned(fromByteOffset: $0 * 2, as: Int16.self))) / 32768 }
        }
        input.yield(Piece(track: bytes[0], id: u32(1), samples: samples))
    }
    exit(0)
}

final class Track {
    let manager: StreamingNemotronMultilingualAsrManager
    var id: UInt32?
    var text = ""
    init(_ manager: StreamingNemotronMultilingualAsrManager) { self.manager = manager }
}

do {
    guard CommandLine.arguments.count > 1 else { throw CocoaError(.fileNoSuchFile) }
    let folder = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    send(["event": "loading"])
    var started = Date()
    let shared = try await StreamingNemotronMultilingualAsrManager.downloadAndPreloadShared(
        languageCode: "pt-BR", chunkMs: chunkMs, to: folder)
    var tracks: [UInt8: Track] = [:]

    func track(_ key: UInt8) async throws -> Track {
        if let known = tracks[key] { return known }
        let manager = StreamingNemotronMultilingualAsrManager()
        try await manager.loadFromShared(shared)
        await manager.setLanguage("auto")
        let new = Track(manager)
        tracks[key] = new
        return new
    }

    // The first run is slow while the Neural Engine warms up
    let warm = try await track(0)
    _ = try await warm.manager.process(samples: [Float](repeating: 0, count: chunkMs * 16 * 2))
    tracks[0] = nil
    send(["event": "ready", "ms": Int(Date().timeIntervalSince(started) * 1000)])

    for await piece in pieces {
        let current = try await track(piece.track)
        if current.id != piece.id {
            await current.manager.reset()
            await current.manager.setLanguage("auto")
            current.id = piece.id
            current.text = ""
        }
        started = Date()
        _ = try await current.manager.process(samples: piece.samples)
        let text = await current.manager.getPartialTranscript().trimmingCharacters(in: .whitespacesAndNewlines)
        if text != current.text {
            current.text = text
            send([
                "track": Int(piece.track), "id": Int(piece.id), "text": text,
                "ms": Int(Date().timeIntervalSince(started) * 1000),
            ])
        }
    }
} catch {
    send(["event": "error", "message": String(describing: type(of: error)) + ": " + error.localizedDescription])
    exit(1)
}
