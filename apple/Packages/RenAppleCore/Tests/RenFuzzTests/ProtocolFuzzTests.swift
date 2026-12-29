import Foundation
import RenProtocol
import Testing

private struct Xorshift64: RandomNumberGenerator {
    var state: UInt64

    mutating func next() -> UInt64 {
        state ^= state << 13
        state ^= state >> 7
        state ^= state << 17
        return state
    }

    mutating func below(_ upper: Int) -> Int { Int(next() % UInt64(upper)) }

    mutating func bytes(_ count: Int) -> Data {
        Data((0..<count).map { _ in UInt8(truncatingIfNeeded: next()) })
    }
}

@Test func terminalFrameFuzz() {
    for seed in 1...750 {
        var random = Xorshift64(state: UInt64(seed))
        var received: [UInt8: Data] = [:]
        var expected: [UInt8: Data] = [:]
        var open: Set<UInt8> = []
        let count = random.below(80)
        let prefix = random.below(8)
        let bytes = random.bytes(prefix + count).dropFirst(prefix)
        let decoded = TerminalStreamFrame.decode(bytes)
        let valid = count >= 2 && (1...8).contains(bytes.first ?? 0)
        #expect((decoded != nil) == valid, "seed \(seed)")
        if let decoded { #expect(decoded.encode() == bytes, "seed \(seed)") }
        var nextOpcode: [UInt8: UInt8] = [1: 6, 2: 6]
        while !nextOpcode.isEmpty {
            let slots = nextOpcode.keys.sorted()
            let slot = slots[random.below(slots.count)]
            guard let opcode = nextOpcode[slot] else { break }
            let payload = opcode == 7 ? random.bytes(random.below(40)) : Data()
            let wire = Data([opcode, slot]) + payload
            if opcode == 7 { expected[slot, default: Data()].append(payload) }
            if opcode == 8 {
                nextOpcode[slot] = nil
            } else {
                nextOpcode[slot] = opcode == 7 && random.below(3) == 0 ? 8 : 7
            }
            guard let frame = TerminalStreamFrame.decode(wire), frame.encode() == wire else {
                Issue.record("seed \(seed) failed frame \(opcode) on \(slot)")
                return
            }
            switch frame.opcode {
            case .replayBegin: open.insert(frame.slot)
            case .replayData:
                #expect(open.contains(frame.slot), "seed \(seed)")
                received[frame.slot, default: Data()].append(frame.payload)
            case .replayEnd: open.remove(frame.slot)
            default: Issue.record("seed \(seed) misclassified opcode \(opcode)")
            }
        }
        #expect(open.isEmpty && received == expected, "seed \(seed)")
    }
}

@Test func timelineReducerFuzz() {
    for seed in 1...550 {
        var random = Xorshift64(state: UInt64(seed))
        var reducer = TimelineReducer(agentId: AgentId("a"))
        do {
            for epoch in 1...2 {
                reducer.replace(epoch: String(epoch))
                let anchor = random.below(5) + 2
                let count = random.below(8) + 2
                var operations = Array(1...(anchor + count))
                operations.append(contentsOf: [anchor, anchor + 1])
                operations.shuffle(using: &random)
                let decoder = JSONDecoder()
                var processed: Set<Int> = []
                for seq in operations {
                    processed.insert(seq)
                    if seq <= anchor {
                        let direction = seq == anchor ? "tail" : "before"
                        let page = """
                        {"agentId":"a","epoch":"\(epoch)","direction":"\(direction)","gap":false,"reset":false,
                        "staleCursor":false,"hasNewer":false,"hasOlder":true,"window":{"minSeq":1,"maxSeq":\(anchor),"nextSeq":\(anchor+1)},
                        "startCursor":{"seq":\(seq),"epoch":"\(epoch)"},"endCursor":{"seq":\(seq),"epoch":"\(epoch)"},
                        "entries":[{"seqStart":\(seq),"seqEnd":\(seq),"provider":"p","timestamp":"t",
                        "item":{"type":"reasoning","text":"\(seq)."}}]}
                        """
                        reducer.apply(try decoder.decode(TimelinePage.self, from: Data(page.utf8)))
                    } else {
                        let stream = """
                        {"agentId":"a","epoch":"\(epoch)","timestamp":"t","seqStart":\(anchor),"seq":\(seq),
                        "event":{"type":"timeline","provider":"p","item":{"type":"reasoning","text":"\(seq)."}}}
                        """
                        reducer.apply(try decoder.decode(AgentStream.self, from: Data(stream.utf8)))
                    }
                    let ids = reducer.entries.map(\.id)
                    let starts = reducer.entries.map(\.seqStart)
                    let ordered = zip(starts, starts.dropFirst()).allSatisfy(<)
                    guard ordered, Set(ids).count == ids.count, starts == processed.filter({ $0 <= anchor }).sorted() else {
                        Issue.record("seed \(seed), epoch \(epoch), sequence \(operations), at \(seq), got \(starts)")
                        return
                    }
                }
                let expected = (anchor...(anchor + count)).map { "\($0)." }.joined()
                #expect(reducer.entries.last?.item.text == expected, "seed \(seed), epoch \(epoch), sequence \(operations)")
                #expect(!reducer.hasGap, "seed \(seed), epoch \(epoch), sequence \(operations)")
            }
        } catch {
            Issue.record("seed \(seed) failed with \(error)")
        }
    }
}
