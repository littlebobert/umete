// Asks Apple's on-device model (Foundation Models) what kind of information
// each saved value is, for answers whose labels don't say: an experiment in
// naming a poorly labeled answer on the device, when it's remembered, so that
// nothing more needs to leave it. label.js builds and runs this.
//
// stdin:  {"groups": [["Hana", "Sato", "hana.sato@example.com"], …]}
//         each group is the values remembered from one form
// stdout: {"groups": [[{"value": "Hana", "kind": "givenName", "seconds": 0.4}, …], …]}

import Foundation
import FoundationModels

// "other" first: an unsure model tends to take the first.
@Generable
enum Kind: String, CaseIterable {
    case other
    case personName
    case email
    case phone
    case company
    case streetAddress
    case city
    case stateOrProvince
    case postalCode
    case country
    case date
}

@Generable
struct Labeled {
    @Guide(description: "What kind of information the value is")
    let kind: Kind
}

let instructions = """
A person saved answers from a web form so they can be filled into other forms later. \
The form didn't say what each answer was. Given one answer's value, and the other values saved from the same form, \
say what kind of information the value is. Choose "other" when the value doesn't clearly fit a kind.
"""

// Which part of a name a value is, is asked separately and as a comparison:
// alone, "Jordan" or "Sato" could be either, and the model says so badly.
@Generable
enum Which: String {
    case cannotTell
    case first
    case second
}

@Generable
struct GivenName {
    @Guide(description: "Which of the two names is the person's given name (first name), the other being their family name (surname)")
    let given: Which
}

let nameInstructions = """
Two values saved from one web form are the two parts of one person's name: a given name (first name) and a family name \
(surname), in either order. Say which of the two is the given name. An email address saved from the same form may help. \
Choose "cannotTell" unless it is clear.
"""

// The likeliest answer every time, so a rerun names things the same way.
let steady = GenerationOptions(samplingMode: .greedy)

struct Input: Decodable { let groups: [[String]] }
struct Row: Encodable { let value: String; let kind: String; let seconds: Double }
struct Output: Encodable { let groups: [[Row]] }

@main
struct LabelAnswers {
    static func main() async {
        guard case .available = SystemLanguageModel.default.availability else {
            FileHandle.standardError.write(Data("Apple's on-device model isn't available on this Mac: \(SystemLanguageModel.default.availability)\n".utf8))
            exit(2)
        }
        guard let input = try? JSONDecoder().decode(Input.self, from: FileHandle.standardInput.readDataToEndOfFile()) else {
            FileHandle.standardError.write(Data("Expected {\"groups\": [[\"value\", …], …]} on stdin.\n".utf8))
            exit(2)
        }
        var groups: [[Row]] = []
        for group in input.groups {
            var rows: [Row] = []
            for (index, value) in group.enumerated() {
                let others = group.enumerated().filter { $0.offset != index }.map { "- \($0.element)" }.joined(separator: "\n")
                let prompt = "Value: \(value)\n\nOther values saved from the same form:\n\(others.isEmpty ? "(none)" : others)"
                let start = Date()
                var kind = "error"
                // A fresh session each time: one answer's label mustn't lean on the last.
                for attempt in 0..<3 {
                    do {
                        let session = LanguageModelSession(model: SystemLanguageModel(useCase: .general), instructions: instructions)
                        kind = try await session.respond(to: prompt, generating: Labeled.self, options: steady).content.kind.rawValue
                        break
                    } catch {
                        if attempt == 2 { kind = "error: \(error)" } else { try? await Task.sleep(for: .seconds(1)) }
                    }
                }
                rows.append(Row(value: value, kind: kind, seconds: Date().timeIntervalSince(start)))
            }
            // Two names in one form are a given and a family name; one name alone
            // is a full name if it has several words, and otherwise stays unnamed.
            let names = rows.indices.filter { rows[$0].kind == "personName" }
            if ProcessInfo.processInfo.environment["LABEL_DEBUG"] != nil, names.count != 2 { FileHandle.standardError.write(Data("names found: \(names.map { rows[$0].value }) in \(group.prefix(3))\n".utf8)) }
            var parts: [Int: String] = [:]
            if names.count == 2 {
                let (first, second) = (rows[names[0]].value, rows[names[1]].value)
                let emails = rows.filter { $0.kind == "email" }.map { "- \($0.value)" }.joined(separator: "\n")
                let prompt = "First: \(first)\nSecond: \(second)\n\nEmail addresses saved from the same form:\n\(emails.isEmpty ? "(none)" : emails)"
                let session = LanguageModelSession(model: SystemLanguageModel(useCase: .general), instructions: nameInstructions)
                let which = (try? await session.respond(to: prompt, generating: GivenName.self, options: steady).content.given) ?? .cannotTell
                if ProcessInfo.processInfo.environment["LABEL_DEBUG"] != nil { FileHandle.standardError.write(Data("names: \(first) / \(second) → \(which.rawValue)\n".utf8)) }
                if which == .first { parts = [names[0]: "givenName", names[1]: "familyName"] }
                if which == .second { parts = [names[0]: "familyName", names[1]: "givenName"] }
            }
            rows = rows.enumerated().map { index, row in
                guard row.kind == "personName" else { return row }
                let words = row.value.split(whereSeparator: { $0 == " " || $0 == "\u{3000}" }).count
                let kind = parts[index] ?? (names.count == 1 && words > 1 ? "fullName" : "other")
                return Row(value: row.value, kind: kind, seconds: row.seconds)
            }
            groups.append(rows)
        }
        let encoder = JSONEncoder()
        FileHandle.standardOutput.write((try? encoder.encode(Output(groups: groups))) ?? Data())
    }
}
