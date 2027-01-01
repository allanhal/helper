// Listens while people talk, on the Neural Engine:
// - words as they are spoken (NVIDIA Nemotron 3.5 Streaming); Whisper still writes the final text
// - whether a phrase holds speech at all (Silero), because Whisper invents words from music and noise
// - who is speaking on the Mac's audio (NVIDIA Nemotron 3 Diarization)
//
// Usage: live-text <models folder>. The models (about 800 MB) are downloaded there once.
// stdin:  [kind u8][id u32 LE][length u32 LE][Int16 mono 16 kHz]
//         kind 0-2: newest sound of a phrase on that track; a new id starts over
//         kind 16-18: the same, and the phrase is complete
//         kind 32: the Mac's audio without gaps, for telling speakers apart; a new id is a new recording
// stdout: one JSON object per line:
//         {"event": "loading" | "no-speakers" | "ready" | "error"}
//         {"track", "id", "text", "ms"}, plus {"done": true, "speech": seconds} for a complete phrase
//         {"recording", "until": ms, "turns": [[start ms, end ms, speaker], ...]}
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
    let kind: UInt8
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
let (macAudio, macInput) = AsyncStream.makeStream(of: Piece.self)
Thread.detachNewThread {
    while let header = readExactly(9) {
        let bytes = [UInt8](header)
        func u32(_ at: Int) -> UInt32 { (0..<4).reduce(0) { $0 | UInt32(bytes[at + $1]) << (8 * UInt32($1)) } }
        let length = Int(u32(5))
        guard length <= 4 << 20, let body = length == 0 ? Data() : readExactly(length) else { break }
        let samples = body.withUnsafeBytes { raw in
            (0..<raw.count / 2).map { Float(Int16(littleEndian: raw.loadUnaligned(fromByteOffset: $0 * 2, as: Int16.self))) / 32768 }
        }
        let piece = Piece(kind: bytes[0], id: u32(1), samples: samples)
        if piece.kind == 32 { macInput.yield(piece) } else { input.yield(piece) }
    }
    exit(0)
}

/// Counts how much of a phrase is speech.
struct SpeechMeter {
    let detector: VadManager
    var state: VadStreamState
    var pending: [Float] = []
    var seconds = 0.0

    init(_ detector: VadManager) async {
        self.detector = detector
        state = await detector.makeStreamState()
    }

    mutating func add(_ samples: [Float], last: Bool) async throws {
        pending += samples
        let size = VadManager.chunkSize
        if last, pending.count % size != 0 { pending += [Float](repeating: 0, count: size - pending.count % size) }
        while pending.count >= size {
            let result = try await detector.processStreamingChunk(Array(pending.prefix(size)), state: state)
            state = result.state
            if result.probability >= 0.5 { seconds += Double(size) / 16000 }
            pending.removeFirst(size)
        }
    }
}

final class Track {
    let manager: StreamingNemotronMultilingualAsrManager
    /// The same model half a step behind, so new words show twice as often
    let offbeat: StreamingNemotronMultilingualAsrManager
    var speech: SpeechMeter
    var id: UInt32?
    var text = ""
    init(
        _ manager: StreamingNemotronMultilingualAsrManager, _ offbeat: StreamingNemotronMultilingualAsrManager,
        _ speech: SpeechMeter
    ) {
        self.manager = manager
        self.offbeat = offbeat
        self.speech = speech
    }
}

/// Follows who is speaking. Results trail the sound by about a second.
func followSpeakers(_ models: Nemotron3Models) {
    let diarizer = Nemotron3Diarizer(config: .fast, models: models)
    var recording: UInt32?
    var frames = 0
    Task.detached {
        for await piece in macAudio {
            if recording != piece.id {
                diarizer.reset()
                recording = piece.id
                frames = 0
            }
            diarizer.appendAudio(piece.samples)
            for chunk in (try? diarizer.processBufferedAudio()) ?? [] {
                var turns: [[Int]] = []
                for f in 0..<chunk.frameCount {
                    let row = chunk.probabilities[f * chunk.numSpeakers..<(f + 1) * chunk.numSpeakers]
                    guard let top = row.max(), top > 0.5, let index = row.firstIndex(of: top) else { continue }
                    let speaker = index - row.startIndex, at = (frames + f) * 10
                    if let last = turns.last, last[2] == speaker, last[1] == at {
                        turns[turns.count - 1][1] = at + 10
                    } else {
                        turns.append([at, at + 10, speaker])
                    }
                }
                frames += chunk.frameCount
                send(["recording": Int(piece.id), "until": frames * 10, "turns": turns])
            }
        }
    }
}

do {
    guard CommandLine.arguments.count > 1 else { throw CocoaError(.fileNoSuchFile) }
    let folder = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    send(["event": "loading"])
    var started = Date()
    let shared = try await StreamingNemotronMultilingualAsrManager.downloadAndPreloadShared(
        languageCode: "pt-BR", chunkMs: chunkMs, to: folder,
        progressHandler: { send(["event": "loading", "done": $0.fractionCompleted * 0.75]) })
    let detector = try await VadManager(modelDirectory: folder)
    // Words still work without this one, for example when the download is refused
    var speakers: Nemotron3Models?
    for attempt in 0..<3 where speakers == nil {
        do {
            if attempt > 0 { try await Task.sleep(nanoseconds: 5_000_000_000) }
            speakers = try await Nemotron3Models.loadFromHuggingFace(
                config: .fast, cacheDirectory: folder, computeUnits: .cpuAndNeuralEngine,
                progressHandler: { send(["event": "loading", "done": 0.75 + $0.fractionCompleted * 0.25]) })
        } catch {
            if attempt == 2 { send(["event": "no-speakers", "message": error.localizedDescription]) }
        }
    }
    var tracks: [UInt8: Track] = [:]

    func track(_ key: UInt8) async throws -> Track {
        if let known = tracks[key] { return known }
        let manager = StreamingNemotronMultilingualAsrManager()
        let offbeat = StreamingNemotronMultilingualAsrManager()
        for each in [manager, offbeat] {
            try await each.loadFromShared(shared)
            await each.setLanguage("auto")
        }
        let new = Track(manager, offbeat, await SpeechMeter(detector))
        tracks[key] = new
        return new
    }

    // The first run is slow while the Neural Engine warms up
    let warm = try await track(0)
    _ = try await warm.manager.process(samples: [Float](repeating: 0, count: chunkMs * 16 * 2))
    tracks[0] = nil
    send(["event": "ready", "ms": Int(Date().timeIntervalSince(started) * 1000)])

    if let speakers { followSpeakers(speakers) } else { Task.detached { for await _ in macAudio {} } }
    for await piece in pieces {
        let key = piece.kind & 15, last = piece.kind & 16 != 0
        let current = try await track(key)
        if current.id != piece.id {
            for each in [current.manager, current.offbeat] {
                await each.reset()
                await each.setLanguage("auto")
            }
            _ = try await current.offbeat.process(samples: [Float](repeating: 0, count: chunkMs * 16 / 2))
            current.speech = await SpeechMeter(detector)
            current.id = piece.id
            current.text = ""
        }
        started = Date()
        try await current.speech.add(piece.samples, last: last)
        _ = try await current.manager.process(samples: piece.samples)
        var text = current.text
        if last {
            // Finishing also writes the last words, which are still waiting for a full step
            text = try await current.manager.finish().trimmingCharacters(in: .whitespacesAndNewlines)
        } else {
            _ = try await current.offbeat.process(samples: piece.samples)
            // Whichever has heard more; words never disappear while someone talks
            for each in [current.manager, current.offbeat] {
                let heard = await each.getPartialTranscript().trimmingCharacters(in: .whitespacesAndNewlines)
                if heard.count > text.count { text = heard }
            }
        }
        guard last || text != current.text else { continue }
        current.text = text
        var message: [String: Any] = [
            "track": Int(key), "id": Int(piece.id), "text": text, "ms": Int(Date().timeIntervalSince(started) * 1000),
        ]
        if last {
            message["done"] = true
            message["speech"] = current.speech.seconds
            current.id = nil
        }
        send(message)
    }
} catch {
    send(["event": "error", "message": String(describing: type(of: error)) + ": " + error.localizedDescription])
    exit(1)
}
