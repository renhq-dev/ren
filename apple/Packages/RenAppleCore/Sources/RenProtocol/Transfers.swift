import Foundation

extension DaemonClient {
    public func uploadFile(_ bytes: Data, fileName: String, mimeType: String,
                           modifiedAt: Date = Date()) async throws -> UploadedFile {
        try requireWrite()
        guard bytes.count <= 50 * 1024 * 1024, (1...1024).contains(fileName.utf16.count),
              (1...255).contains(mimeType.utf16.count) else { throw DaemonClientError.invalidMessage }
        struct Response: Decodable { let file: UploadedFile }
        let result: Response = try await request("file.upload.request", [
            "fileName": .string(fileName), "mimeType": .string(mimeType), "size": .number(Double(bytes.count)),
            "modifiedAt": .string(modifiedAt.ISO8601Format()),
        ], upload: bytes)
        return result.file
    }

    static func sendUpload(_ bytes: Data, fields: JSONObject, id: RequestId, socket: any DaemonSocket) async throws {
        let metadata = FileBeginMetadata(mime: try fields.decode("mimeType"), size: bytes.count,
                                         modifiedAt: try fields.decode("modifiedAt"), fileName: try fields.decode("fileName"))
        func send(_ frame: FileTransferFrame) async throws {
            try Task.checkCancellation()
            try await socket.send(.data(frame.encode()))
        }
        try await send(.begin(id, metadata))
        let chunkSize = 128 * 1024
        for start in stride(from: bytes.startIndex, to: bytes.endIndex, by: chunkSize) {
            try await send(.chunk(id, bytes[start..<min(start + chunkSize, bytes.endIndex)]))
        }
        try await send(.end(id))
    }

    public func listTerminals(cwd: String? = nil, workspaceId: WorkspaceId? = nil) async throws -> [TerminalInfo] {
        struct Response: Decodable { let terminals: [TerminalInfo] }
        var fields: JSONObject = [:]
        fields["cwd"] = cwd.map(JSONValue.string)
        fields["workspaceId"] = workspaceId?.wire
        let result: Response = try await request("list_terminals_request", fields)
        return result.terminals
    }

    public func createTerminal(cwd: String, workspaceId: WorkspaceId? = nil, name: String? = nil,
                               rows: Int = 24, cols: Int = 80) async throws -> TerminalInfo {
        struct Response: Decodable { let terminal: TerminalInfo }
        var fields: JSONObject = [
            "cwd": .string(cwd), "size": .object(["rows": .number(Double(rows)), "cols": .number(Double(cols))]),
        ]
        fields["workspaceId"] = workspaceId?.wire
        fields["name"] = name.map(JSONValue.string)
        let result: Response = try await request("create_terminal_request", fields)
        return result.terminal
    }

    public func subscribeTerminal(_ id: TerminalId, answersQueries: Bool? = nil) async throws -> TerminalSubscription {
        try await request("subscribe_terminal_request", [
            "terminalId": id.wire, "restore": .object(["mode": .string("full-snapshot")]),
            "answersQueries": .bool(!readOnly && (answersQueries ?? true)),
        ])
    }

    public func release(_ subscriptionId: SubscriptionId) async throws {
        let _: Subscription = try await request("subscription.release.request", ["subscriptionId": subscriptionId.wire])
    }

    public func sendTerminalInput(_ id: TerminalId, data: String, queryReply: Bool = false) async throws {
        try await terminalInput(id, ["type": .string(queryReply ? "query_reply" : "input"), "data": .string(data)])
    }

    public func resizeTerminal(_ id: TerminalId, rows: Int, cols: Int, intent: ResizeIntent) async throws {
        try await terminalInput(id, [
            "type": .string("resize"), "rows": .number(Double(rows)), "cols": .number(Double(cols)),
            "intent": .string(intent.rawValue),
        ])
    }

    private func terminalInput(_ id: TerminalId, _ message: JSONObject) async throws {
        try await sendMutation(["type": .string("terminal_input"), "terminalId": id.wire, "message": .object(message)])
    }

    public func killTerminal(_ id: TerminalId) async throws {
        struct Response: Decodable { let success: Bool }
        let result: Response = try await request("kill_terminal_request", ["terminalId": id.wire])
        guard result.success else { throw DaemonClientError.rpc("kill_terminal_request") }
    }
}
