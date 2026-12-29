import Foundation

public enum TerminalStreamOpcode: UInt8, CaseIterable, Sendable {
    case output = 0x01, input, resize, snapshot, restore, replayBegin, replayData, replayEnd
}

public struct TerminalReplayMetadata: Codable, Equatable, Sendable {
    public let rows: Int
    public let cols: Int
    public let retainedHistoryLines: Int
}

public struct TerminalStreamFrame: Sendable, Equatable {
    public let opcode: TerminalStreamOpcode
    public let slot: UInt8
    public let payload: Data

    public init(opcode: TerminalStreamOpcode, slot: UInt8, payload: Data = Data()) {
        self.opcode = opcode
        self.slot = slot
        self.payload = payload
    }

    public var replayMetadata: TerminalReplayMetadata? {
        guard opcode == .replayBegin,
              let metadata = try? JSONDecoder().decode(TerminalReplayMetadata.self, from: payload),
              metadata.rows > 0, metadata.cols > 0, metadata.retainedHistoryLines >= 0 else { return nil }
        return metadata
    }

    public func encode() -> Data { Data([opcode.rawValue, slot]) + payload }

    public static func decode(_ data: Data) -> Self? {
        guard data.count >= 2, let opcode = TerminalStreamOpcode(rawValue: data[data.startIndex]) else { return nil }
        return Self(opcode: opcode, slot: data[data.startIndex + 1], payload: Data(data.dropFirst(2)))
    }
}

public enum FileTransferOpcode: UInt8, Sendable {
    case fileBegin = 0x10, fileChunk, fileEnd
}

public struct FileBeginMetadata: Codable, Sendable, Equatable {
    public enum Encoding: String, Codable, Sendable { case utf8 = "utf-8", binary }

    public let mime: String
    public let size: Int
    public let encoding: Encoding
    public let modifiedAt: String
    public let revision: String?
    public let fileName: String?

    public init(mime: String, size: Int, encoding: Encoding = .binary, modifiedAt: String,
                revision: String? = nil, fileName: String? = nil) {
        self.mime = mime
        self.size = size
        self.encoding = encoding
        self.modifiedAt = modifiedAt
        self.revision = revision
        self.fileName = fileName
    }

    fileprivate var valid: Bool { !mime.isEmpty && size >= 0 }
}

public enum FileTransferFrame: Sendable, Equatable {
    case begin(RequestId, FileBeginMetadata)
    case chunk(RequestId, Data)
    case end(RequestId)

    public func encode() throws -> Data {
        let opcode: FileTransferOpcode
        let id: RequestId
        var body = Data()
        switch self {
        case .begin(let request, let metadata):
            opcode = .fileBegin
            id = request
            let bytes = try JSONEncoder().encode(metadata)
            guard metadata.valid, bytes.count <= 65535 else { throw DaemonClientError.invalidMessage }
            body.append(contentsOf: [UInt8(bytes.count >> 8), UInt8(truncatingIfNeeded: bytes.count)])
            body.append(bytes)
        case .chunk(let request, let bytes):
            opcode = .fileChunk
            id = request
            body = bytes
        case .end(let request):
            opcode = .fileEnd
            id = request
        }
        let bytes = id.rawValue.utf8
        guard (1...255).contains(bytes.count) else { throw DaemonClientError.invalidMessage }
        var data = Data([opcode.rawValue, UInt8(bytes.count)])
        data.append(contentsOf: bytes)
        data.append(body)
        return data
    }

    public static func decode(_ data: Data) -> Self? {
        guard data.count >= 2, let opcode = FileTransferOpcode(rawValue: data[data.startIndex]) else { return nil }
        let length = Int(data[data.startIndex + 1])
        guard length > 0, data.count >= 2 + length,
              let name = String(data: data.dropFirst(2).prefix(length), encoding: .utf8) else { return nil }
        let id = RequestId(name)
        let body = data.dropFirst(2 + length)
        switch opcode {
        case .fileBegin:
            guard body.count >= 2,
                  Int(body[body.startIndex]) * 256 + Int(body[body.startIndex + 1]) == body.count - 2,
                  let metadata = try? JSONDecoder().decode(FileBeginMetadata.self, from: body.dropFirst(2)),
                  metadata.valid else { return nil }
            return .begin(id, metadata)
        case .fileChunk: return .chunk(id, Data(body))
        case .fileEnd: return body.isEmpty ? .end(id) : nil
        }
    }
}
