import Foundation
import Testing
@testable import RenUI

private struct VisualGenerator: RandomNumberGenerator {
    var seed: UInt64 = 0x510B1E

    mutating func next() -> UInt64 {
        seed = seed &* 6364136223846793005 &+ 1442695040888963407
        return seed
    }

    mutating func mix(_ text: String) -> String {
        var result = ""
        for character in text {
            result += Bool.random(using: &self) ? character.uppercased() : character.lowercased()
        }
        return result
    }

    mutating func space() -> String {
        [" ", "\t", "\r", "\n", "\u{000C}", "  \n\t"].randomElement(using: &self)!
    }
}

@Test func visualMarkupFuzz() {
    var generator = VisualGenerator()
    for _ in 0..<1_000 {
        let seed = generator.seed
        let prefix = ["", "<!DOCTYPE HTML>", "<!doctype", "<!DoCtYpE html [", "<!doctype bogus>",
                      "<!-- x --!><html><head>", "<!doctype html PUBLIC '>'>"].randomElement(using: &generator)!
        let separator = generator.space()
        let opening = generator.mix("script")
        let closing = generator.mix("script")
        let refresh = generator.mix("refresh")
        let attribute = generator.mix("http-equiv") + separator + "=" + separator
        let splitter = ["<!--x-->", "<meta>", "</script>", "<script/>"].randomElement(using: &generator)!
        let scheme = [generator.mix("javascript"), "java&#x73;cript", "java\tscript", "data"].randomElement(using: &generator)!
        let payload = [
            "<meta http-equiv='Content-Security-Policy' content='default-src *'>",
            "<svg><script href='\(scheme):example'></script></svg>",
            "<meta http-equiv='refresh' content='0;url=\(scheme):example'>",
            "<\(opening)\(separator)nonce='>'>leaked()</\(closing)\(separator)>",
            "<\(generator.mix("base"))/href='/'>",
            "<\(generator.mix("meta"))\(separator)content='0'\(separator)\(attribute)'\(refresh)'>",
            "<META/\(attribute)ref&#114;esh>",
            "<svg><ScRiPt>leaked()</sCrIpT></svg>",
            "<\(generator.mix("base"))\(splitter)href='https://evil.example/'>",
            "<\(generator.mix("meta"))\(splitter)\(attribute)'\(refresh)'>",
            "<\(opening)\(splitter)>smuggled()</\(closing)\(splitter)>",
            "<\(splitter)\(opening)>smuggled()<\(splitter)/\(closing)>",
        ].shuffled(using: &generator).joined(separator: separator)
        let input = prefix + payload + "<p>safe</p>"
        let html = VisualDocumentStore.prepareHTML(input, mode: .inline)
        let policy = "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'"
        #expect(html.hasPrefix("<!doctype html><html><head><meta http-equiv=\"Content-Security-Policy\" content=\"\(policy)\">"), "seed \(seed)")
        #expect(!html.contains(#/(?i)<\s*\/?\s*(script|base)|<meta(?! name="viewport"| http-equiv="Content-Security-Policy")|leaked\(/#), "seed \(seed)")
        #expect(!html.contains(":example") && !html.contains("default-src *"), "seed \(seed)")
        #expect(html.contains("<p>safe</p>"), "seed \(seed)")
    }
}

@Test func visualTagRecombinationResistance() {
    let payloads = [
        "<base<!--x-->href=\"https://evil.example/\">",
        "<base<meta>href=\"https://evil.example/\">",
        "<meta<!--x-->http-equiv=\"refresh\" content=\"0;url=https://evil.example/\">",
        "<script<!--x-->>alert(1)</script<!--x-->>",
        "<script<meta>>alert(1)</script<meta>>",
        "<script<!--x-->id=\"ren-visual-bridge\">bridge()</script<!--x-->>",
        "<</script>base href=\"https://evil.example/\">",
        "<</script>meta http-equiv=\"refresh\" content=\"0;url=https://evil.example/\">",
        "<<script/>meta http-equiv=\"refresh\" content=\"0;url=https://evil.example/\">",
        "<</script>script>alert(1)<</script>/script>",
        "<<script/>script>alert(1)<<script/>/script>",
        "<</script>script id=\"ren-visual-bridge\">bridge()<</script>/script>",
        "<script a=< id=\"ren-visual-bridge\">bridge()</script>",
    ]
    let forbidden = #/(?i)<\s*\/?\s*(script|base)|<meta(?! name="viewport"| http-equiv="Content-Security-Policy")/#
    for mode in [VisualMode.inline, .interactive] {
        for payload in payloads {
            let html = VisualDocumentStore.prepareHTML(payload + "<p>ok</p>", mode: mode)
            #expect(!html.contains(forbidden), "mode \(mode) payload \(payload)")
            #expect(html.contains("<p>ok</p>"))
        }
    }
}

@Test func interactiveVisualRetainsOnlyAuthorScripts() {
    let input = """
    <base href='/'><meta http-equiv=refresh content=0>
    <script id="ren-visual-bridge">oldBridge()</script><script>run()</script>
    """
    let html = VisualDocumentStore.prepareHTML(input, mode: .interactive)
    #expect(html.contains("script-src 'unsafe-inline'"))
    #expect(html.contains("<script>run()</script>"))
    #expect(!html.contains("oldBridge"))
    #expect(!html.contains("<base"))
    #expect(!html.contains("refresh"))
}

@Test func visualRawTextBoundaries() {
    let script = """
    <script>if (x < base && y > 0) show("<html><head><meta></head></html>");</script>
    """
    let markup = """
    <!-- <script> note --><svg><script/></svg><div title="<script>">Visible</div>
    \(script)<base href="/"><meta http-equiv="refresh" content="0"><p>End</p>
    """
    let interactive = VisualDocumentStore.prepareHTML(markup, mode: .interactive)
    #expect(interactive.contains(script))
    #expect(!interactive.contains("href="))
    #expect(!interactive.contains("refresh"))
    let card = VisualDocumentStore.prepareHTML(markup, mode: .inline)
    #expect(!card.contains("<script"))
    #expect(!card.contains("show("))
    #expect(card.contains("Visible"))
    #expect(card.contains("<p>End</p>"))
}
