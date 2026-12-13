import Combine
import SwiftUI

/// The iOS app: Umete's settings in standard controls, a tab bar of grouped forms
/// that follow the system text size. It reads and writes the same stores as the
/// Safari extension; the Mac app has its own AppKit settings.
struct SettingsView: View {
    @StateObject private var model = SettingsModel()

    var body: some View {
        TabView {
            GeneralTab()
                .tabItem { Label("General", systemImage: "gearshape") }
            AIMatchingTab()
                .tabItem { Label("AI Matching", systemImage: "sparkles") }
            SavedDataTab()
                .tabItem { Label("Saved Data", systemImage: "tray.full") }
            PrivacyTab()
                .tabItem { Label("Privacy", systemImage: "hand.raised") }
        }
        .environmentObject(model)
        .task { await model.load() }
        .onReceive(NotificationCenter.default.publisher(for: CloudSync.didApplyRemoteChanges)) { _ in
            Task { await model.load() }
        }
        .onReceive(NotificationCenter.default.publisher(for: CloudSync.didFinishSync)) { _ in
            Task { await model.load() }
        }
        .fullScreenCover(isPresented: $model.needsOnboarding) {
            OnboardingView().environmentObject(model)
        }
        .alert(model.alert?.title ?? "", isPresented: $model.showsAlert, presenting: model.alert) { _ in
            Button("OK", role: .cancel) {}
        } message: { alert in
            Text(alert.message)
        }
    }
}

// MARK: - Model

struct SavedAnswer: Identifiable {
    let id: String
    let label: String
    let value: String
    /// The value as typed when it is plain text, which the app can edit; yes-or-no
    /// answers are shown but edited on the Mac.
    let text: String?
    let type: String
    /// The parts of an address, contact, or passport, which each have their own sheet.
    let parts: [String: Any]?
    /// A phone number's calling code, as digits, kept apart from the number.
    let countryCode: String?
}

/// A passport being added or edited; a nil answerID means a new one.
struct PassportEdit: Identifiable {
    let answerID: String?
    let label: String
    let passport: [String: Any]
    var id: String { answerID ?? "new-passport" }
}

/// An address being added or edited; a nil answerID means a new one.
struct AddressEdit: Identifiable {
    let answerID: String?
    let label: String
    let address: [String: Any]
    var id: String { answerID ?? "new-address" }
}

/// A doctor or emergency contact being added or edited; a nil answerID means a new one.
struct ContactEdit: Identifiable {
    let answerID: String?
    let label: String
    let contact: [String: Any]
    var id: String { answerID ?? "new-contact" }
}

/// An answer being added or edited in the sheet; a nil answerID means a new one.
struct AnswerEdit: Identifiable {
    let answerID: String?
    let label: String
    let value: String
    var type = ""
    /// A phone's calling code, as digits; nil leaves the saved one as it is.
    var countryCode: String? = nil
    var id: String { answerID ?? "new" }
}

/// The types a plain text answer can have; addresses, contacts, and passports
/// have their own sheets.
private let textAnswerTypes = [
    ("", String(localized: "Default", comment: "Answer type: plain text with no special format")),
    ("date", String(localized: "Date", comment: "Answer type")),
    ("gender", String(localized: "Gender", comment: "Answer type")),
    ("phone", String(localized: "Phone", comment: "Answer type: phone number"))
]

enum AIProvider: String, CaseIterable, Identifiable {
    case umete, openai, anthropic
    case openAIDecisions = "openai-decisions"

    var id: String { rawValue }

    var name: String {
        switch self {
        case .umete: return String(localized: "Umete (free)", comment: "AI provider: Umete's free matching service")
        case .openai: return "OpenAI"
        case .anthropic: return "Anthropic"
        case .openAIDecisions: return "OpenAI"
        }
    }

    /// The Provider menu's entries; OpenAI's two APIs are modes under one entry.
    static let menuChoices: [AIProvider] = [.umete, .openai, .anthropic]
    var menuChoice: AIProvider { self == .openAIDecisions ? .openai : self }
    var modeName: String {
        self == .openAIDecisions
            ? "Decisions API"
            : String(localized: "GPT-6.1 Sol (medium, fast)", comment: "OpenAI mode: model name (keep as is), medium reasoning effort, fast service tier")
    }

    var defaultModel: String {
        switch self {
        case .umete: return ""
        case .openai: return SafariWebExtensionHandlerProviders.iOSOpenAIModel
        case .anthropic: return "claude-opus-5"
        case .openAIDecisions: return "gpt-6-luna"
        }
    }

    var needsKey: Bool { SafariWebExtensionHandlerProviders.requiresKey(rawValue) }
}

@MainActor
final class SettingsModel: ObservableObject {
    struct Alert {
        let title: String
        let message: String
    }

    @Published var provider: AIProvider = .umete
    @Published var modelName = ""
    @Published var apiKeyDraft = ""
    @Published private(set) var hasKey = false
    @Published private(set) var answers: [SavedAnswer] = []
    @Published var syncEnabled = CloudSync.isEnabled
    @Published private(set) var syncStatus = String(localized: "Checking iCloud…")
    @Published private(set) var isSyncing = false
    @Published var needsOnboarding = false
    @Published private(set) var debugLoggingEnabled = AIDebugLogStore.isEnabled
    @Published private(set) var hidesSensitiveDebugInfo = AIDebugLogStore.hidesSensitiveInfo
    @Published var showsAlert = false
    private(set) var alert: Alert?

    func load() async {
        let settings = SettingsStore.load()
        provider = AIProvider(rawValue: settings?.provider ?? "") ?? .umete
        // Only Anthropic's model can be typed; OpenAI's follows its mode.
        modelName = provider == .anthropic && settings?.model.isEmpty == false ? settings!.model : provider.defaultModel
        hasKey = !(settings?.apiKey.isEmpty ?? true)
        needsOnboarding = !OnboardingStore.isComplete
        answers = ((try? AnswerStore.load()) ?? []).enumerated().map { index, answer in
            SavedAnswer(
                id: answer["answerID"] as? String ?? "answer-\(index)",
                label: Self.label(of: answer, index: index),
                value: Self.valueText(of: answer, label: Self.label(of: answer, index: index)),
                text: answer["value"] as? String,
                type: answer["answerType"] as? String ?? "",
                parts: AnswerStore.aggregateTypes.contains(answer["answerType"] as? String ?? "") ? answer["value"] as? [String: Any] : nil,
                countryCode: answer["countryCode"] as? String
            )
        }
        syncEnabled = CloudSync.isEnabled
        debugLoggingEnabled = AIDebugLogStore.isEnabled
        hidesSensitiveDebugInfo = AIDebugLogStore.hidesSensitiveInfo
        syncStatus = await CloudSync.shared.statusDescription()
    }

    func chooseProvider(_ newValue: AIProvider) {
        if modelName.isEmpty || AIProvider.allCases.contains(where: { $0.defaultModel == modelName }) {
            modelName = newValue.defaultModel
        }
        provider = newValue
        // The free service needs nothing else, so it applies at once, like a setting
        // in Settings; providers with a key wait for Save.
        if !newValue.needsKey && !needsOnboarding {
            Task { await saveSettings(quietly: true) }
        }
    }

    /// Saves the provider, model, and (when typed) a new key. Returns whether it saved.
    @discardableResult
    func saveSettings(completingOnboarding: Bool = false, quietly: Bool = false) async -> Bool {
        let model = provider == .anthropic ? modelName.trimmingCharacters(in: .whitespacesAndNewlines) : provider.defaultModel
        let typedKey = apiKeyDraft.trimmingCharacters(in: .whitespacesAndNewlines)
        let key = typedKey.isEmpty ? SettingsStore.load()?.apiKey ?? "" : typedKey
        guard !provider.needsKey || (!model.isEmpty && !key.isEmpty) else {
            show(String(localized: "Missing Details"), provider == .anthropic
                ? String(localized: "Enter a model and an API key for \(provider.name), or choose Umete (free).")
                : String(localized: "Enter an API key for \(provider.name), or choose Umete (free)."))
            return false
        }
        do {
            // The free service ignores the model; any saved key is kept for switching back.
            try SettingsStore.save(AISettings(provider: provider.rawValue, model: provider.needsKey ? model : "", apiKey: key))
            if completingOnboarding { OnboardingStore.isComplete = true }
            ServiceAttestation.refreshInBackground()
            apiKeyDraft = ""
            await load()
            if !completingOnboarding && !quietly {
                show(String(localized: "Saved", comment: "Alert title after AI settings are saved"), String(localized: "Your AI settings are stored securely in Apple Keychain."))
            }
            return true
        } catch {
            show(String(localized: "Couldn’t Save"), error.localizedDescription)
            return false
        }
    }

    func deleteKey() async {
        SettingsStore.delete()
        await load()
        show(String(localized: "Key Deleted"), String(localized: "The saved API key was deleted."))
    }

    /// Adds a text answer, or changes one's label and value. Returns a message when
    /// it could not be saved, for the sheet to show.
    func save(_ edit: AnswerEdit) async -> String? {
        let label = edit.label.trimmingCharacters(in: .whitespacesAndNewlines)
        let value = edit.value.trimmingCharacters(in: .whitespacesAndNewlines)
        // A phone's calling code alone is an answer: some forms ask for just that.
        guard !label.isEmpty, !value.isEmpty || !(edit.countryCode ?? "").isEmpty else {
            return String(localized: "Enter both a label and a value.")
        }
        do {
            if let id = edit.answerID {
                try AnswerStore.update(id: id, userLabel: label, value: value, answerType: edit.type, countryCode: edit.countryCode)
            } else {
                try AnswerStore.add(userLabel: label, value: value, answerType: edit.type, countryCode: edit.countryCode)
            }
        } catch {
            return error.localizedDescription
        }
        await load()
        return nil
    }

    /// Adds or changes a passport. Returns a message when it could not be saved.
    func savePassport(answerID: String?, label: String, passport: [String: Any]) async -> String? {
        await saving {
            if let answerID {
                try AnswerStore.updatePassport(id: answerID, userLabel: label, value: passport)
            } else {
                try AnswerStore.addPassport(userLabel: label, value: passport)
            }
        }
    }

    /// Adds or changes an address. Returns a message when it could not be saved.
    func saveAddress(answerID: String?, label: String, address: [String: Any]) async -> String? {
        await saving {
            if let answerID {
                try AnswerStore.updateAddress(id: answerID, userLabel: label, value: address)
            } else {
                try AnswerStore.addAddress(userLabel: label, value: address)
            }
        }
    }

    /// Adds or changes a doctor or emergency contact. Returns a message when it
    /// could not be saved.
    func saveContact(answerID: String?, label: String, contact: [String: Any]) async -> String? {
        await saving {
            if let answerID {
                try AnswerStore.updateContact(id: answerID, userLabel: label, value: contact)
            } else {
                try AnswerStore.addContact(userLabel: label, value: contact)
            }
        }
    }

    private func saving(_ change: () throws -> Void) async -> String? {
        do {
            try change()
        } catch {
            return error.localizedDescription
        }
        await load()
        return nil
    }

    func delete(at offsets: IndexSet) async {
        do {
            for index in offsets { try AnswerStore.delete(id: answers[index].id) }
        } catch {
            show(String(localized: "Couldn’t Delete"), String(localized: "Umete could not delete that answer."))
        }
        await load()
    }

    func delete(id: String) async -> String? {
        await saving { try AnswerStore.delete(id: id) }
    }

    func clearAnswers() async {
        do {
            try AnswerStore.clear()
            show(String(localized: "Answers Deleted"), CloudSync.isEnabled
                ? String(localized: "All saved answers were deleted from this device and will be removed from your other devices. Your AI settings were kept.")
                : String(localized: "All saved answers were deleted. Your AI settings were kept."))
        } catch {
            show(String(localized: "Couldn’t Delete"), String(localized: "Umete could not delete all saved answers."))
        }
        await load()
    }

    func setSyncEnabled(_ enabled: Bool) async {
        CloudSync.isEnabled = enabled
        syncEnabled = enabled
        // Shares the free service's token with the Mac now that it may.
        if enabled { ServiceAttestation.refreshInBackground() }
        if enabled { await syncNow() } else { await load() }
    }

    /// Turning logging off deletes what it saved, as on the Mac.
    func setDebugLogging(_ enabled: Bool) {
        AIDebugLogStore.isEnabled = enabled
        debugLoggingEnabled = enabled
        guard !enabled else { return }
        do {
            try AIDebugLogStore.clear()
        } catch {
            show(String(localized: "Couldn’t Delete"), String(localized: "Logging disabled, but saved logs could not be deleted: \(error.localizedDescription)", comment: "The placeholder is an error message"))
        }
    }

    func setHidesSensitiveDebugInfo(_ hides: Bool) {
        AIDebugLogStore.hidesSensitiveInfo = hides
        hidesSensitiveDebugInfo = hides
    }

    func syncNow() async {
        isSyncing = true
        syncStatus = String(localized: "Syncing…")
        do {
            _ = try await CloudSync.shared.sync(reason: .manual)
        } catch {
            // The status below explains what went wrong, such as no iCloud account.
        }
        isSyncing = false
        await load()
    }

    private func show(_ title: String, _ message: String) {
        alert = Alert(title: title, message: message)
        showsAlert = true
    }

    private static func label(of answer: [String: Any], index: Int) -> String {
        for key in ["userLabel", "accessibleName", "label", "placeholder", "name", "autocomplete"] {
            if let text = answer[key] as? String, !text.isEmpty { return text }
        }
        return String(localized: "Saved answer \(index + 1)", comment: "Fallback label for a saved answer with no label; the number is its position in the list")
    }

    private static func valueText(of answer: [String: Any], label: String) -> String {
        switch answer["value"] {
        case let flag as Bool:
            return flag
                ? String(localized: "Yes", comment: "Value of a saved yes-or-no answer")
                : String(localized: "No", comment: "Value of a saved yes-or-no answer")
        case let parts as [String: Any] where answer["answerType"] as? String == "passport":
            return AnswerStore.passportSummary(parts)
        case let parts as [String: Any]:
            let isAddress = answer["answerType"] as? String == "address"
            let keys = isAddress
                ? ["addressLine1", "addressLine2", "locality", "administrativeArea", "postalCode", "countryName"]
                : ["name", "role", "phone"]
            // A contact's label is usually its name already; don't say it twice.
            return keys.compactMap { parts[$0] as? String }
                .filter { !$0.isEmpty && !(!isAddress && $0 == label) }
                .joined(separator: isAddress ? ", " : " · ")
        case let text as String where answer["answerType"] as? String == "date":
            guard let date = AnswerDate.parse(text) else { return text }
            return AnswerDate.display(date)
        case let text as String where answer["answerType"] as? String == "phone":
            let digits = (answer["countryCode"] as? String ?? "").filter(\.isNumber)
            guard !digits.isEmpty, CallingCodes.split(text) == nil else { return text }
            return text.isEmpty ? "+\(digits)" : "+\(digits) \(text)"
        case let text as String where answer["answerType"] as? String == "gender":
            return AnswerGender.choice(for: text).map(AnswerGender.title) ?? text
        case let text as String:
            return text
        case let number as NSNumber:
            return number.stringValue
        default:
            return ""
        }
    }
}

// MARK: - Shared pieces

/// The app's icon, sized with the text so it grows with larger text sizes.
struct AppIconImage: View {
    @ScaledMetric private var size: CGFloat
    init(size: CGFloat) { _size = ScaledMetric(wrappedValue: size, relativeTo: .title) }

    var body: some View {
        Image("LargeIcon")
            .resizable()
            .frame(width: size, height: size)
            .clipShape(RoundedRectangle(cornerRadius: size * 0.225, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: size * 0.225, style: .continuous).stroke(Color.primary.opacity(0.08)))
            .accessibilityHidden(true)
    }
}

/// The provider, model, and key fields, shared by onboarding and the AI tab.
struct ProviderFields: View {
    @EnvironmentObject private var model: SettingsModel

    var body: some View {
        Picker("Provider", selection: Binding(get: { model.provider.menuChoice }, set: { choice in
            if choice != model.provider.menuChoice { model.chooseProvider(choice) }
        })) {
            ForEach(AIProvider.menuChoices) { Text($0.name).tag($0) }
        }
        if model.provider.menuChoice == .openai {
            Picker("Mode", selection: Binding(get: { model.provider }, set: { model.chooseProvider($0) })) {
                ForEach([AIProvider.openai, .openAIDecisions]) { Text($0.modeName).tag($0) }
            }
        }
        if model.provider == .anthropic {
            TextField("Model", text: $model.modelName)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
        }
        if model.provider.needsKey {
            SecureField(model.hasKey ? String(localized: "API key (saved)") : String(localized: "API key"), text: $model.apiKeyDraft)
                .textContentType(.password)
        }
    }
}

// MARK: - Tabs

struct GeneralTab: View {
    @EnvironmentObject private var model: SettingsModel
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        NavigationView {
            Form {
                Section {
                    // The icon beside the name, or above it at accessibility text sizes.
                    if typeSize.isAccessibilitySize {
                        VStack(alignment: .leading, spacing: 8) { AppIconImage(size: 60); identity }
                            .padding(.vertical, 4)
                    } else {
                        HStack(spacing: 14) { AppIconImage(size: 60); identity }
                            .padding(.vertical, 4)
                    }
                }
                Section {
                    Text("Turn on Umete in Settings → Apps → Safari → Extensions, then open it from Safari’s page menu on a form.")
                } header: {
                    Text("Safari Extension")
                }
                Section {
                    Toggle("Sync with iCloud", isOn: Binding(get: { model.syncEnabled }, set: { enabled in
                        Task { await model.setSyncEnabled(enabled) }
                    }))
                    Button {
                        Task { await model.syncNow() }
                    } label: {
                        HStack {
                            Text("Sync Now")
                            if model.isSyncing { Spacer(); ProgressView() }
                        }
                    }
                    .disabled(!model.syncEnabled || model.isSyncing)
                } header: {
                    Text("iCloud")
                } footer: {
                    Text("\(model.syncStatus) Answers are encrypted on your devices with a key in your iCloud Keychain, so Apple can’t read them.")
                }
                Section {
                    Text("Umete matches fields on your device first. AI matching is used only for fields it can’t match itself.")
                } header: {
                    Text("How Umete Fills Forms")
                }
                Section {
                    Link("Get Umete for Mac", destination: URL(string: "https://umete.jp")!)
                } footer: {
                    Text("Saved answers sync with your Mac through iCloud; AI settings stay on each device.")
                }
            }
            .navigationTitle("General")
        }
        .navigationViewStyle(.stack)
    }

    private var identity: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text("Umete").font(.title2.weight(.semibold))
            Text("Fills in web forms in Safari, with answers you’ve saved.")
                .font(.subheadline)
                .foregroundColor(.secondary)
        }
    }
}

struct AIMatchingTab: View {
    @EnvironmentObject private var model: SettingsModel
    @State private var confirmsKeyDeletion = false

    var body: some View {
        NavigationView {
            Form {
                Section {
                    ProviderFields()
                } footer: {
                    Text(model.provider.needsKey
                        ? (model.provider == .openai
                            ? String(localized: "Your key is stored in Apple Keychain on this device. It isn’t synced. Fast mode costs twice OpenAI’s standard rate.")
                            : String(localized: "Your key is stored in Apple Keychain on this device. It isn’t synced."))
                        : String(localized: "Free, with a daily limit. No key needed."))
                }
                if model.provider.needsKey {
                    Section {
                        Button("Save") { Task { await model.saveSettings() } }
                    }
                }
                if model.hasKey {
                    Section {
                        Button("Delete Saved Key", role: .destructive) { confirmsKeyDeletion = true }
                    }
                }
                Section {
                    Toggle("Enable logging for bug reports", isOn: Binding(
                        get: { model.debugLoggingEnabled }, set: { model.setDebugLogging($0) }))
                    if model.debugLoggingEnabled {
                        Toggle("Hide potentially sensitive info in AI debug logs", isOn: Binding(
                            get: { model.hidesSensitiveDebugInfo }, set: { model.setHidesSensitiveDebugInfo($0) }))
                        NavigationLink(destination: DebugLogView()) { Text("AI Debug Log") }
                    }
                } footer: {
                    if model.debugLoggingEnabled {
                        Text("Your logs are never sent automatically. Open Debug Logs… in the Safari extension to review or email them.")
                    }
                }
            }
            .navigationTitle("AI Matching")
            .confirmationDialog("Delete the saved API key?", isPresented: $confirmsKeyDeletion, titleVisibility: .visible) {
                Button("Delete Key", role: .destructive) { Task { await model.deleteKey() } }
            }
        }
        .navigationViewStyle(.stack)
    }
}

struct SavedDataTab: View {
    @EnvironmentObject private var model: SettingsModel
    @State private var confirmsClear = false
    @State private var editing: AnswerEdit?
    @State private var editingPassport: PassportEdit?
    @State private var editingAddress: AddressEdit?
    @State private var editingContact: ContactEdit?

    var body: some View {
        NavigationView {
            List {
                Section {
                    if model.answers.isEmpty {
                        Text("Use Remember my answers on a completed form in Safari, or tap + to add an answer here.")
                            .foregroundColor(.secondary)
                    }
                    ForEach(model.answers) { answer in
                        if let parts = answer.parts {
                            Button {
                                edit(answer, parts: parts)
                            } label: {
                                AnswerRow(answer: answer)
                            }
                            .accessibilityHint(editHint(answer.type))
                        } else if let text = answer.text {
                            Button {
                                editing = AnswerEdit(answerID: answer.id, label: answer.label, value: text, type: answer.type, countryCode: answer.countryCode)
                            } label: {
                                AnswerRow(answer: answer)
                            }
                            .accessibilityHint("Edits this answer")
                        } else {
                            AnswerRow(answer: answer)
                        }
                    }
                    .onDelete { offsets in Task { await model.delete(at: offsets) } }
                } footer: {
                    if !model.answers.isEmpty {
                        Text("\(model.answers.count) saved answers, encrypted. Tap an answer to edit or delete it.")
                    }
                }
                if !model.answers.isEmpty {
                    Section {
                        Button("Clear All Answers…", role: .destructive) { confirmsClear = true }
                    } footer: {
                        Text("Deletes every saved answer and keeps your AI settings.")
                    }
                }
            }
            .navigationTitle("Saved Data")
            .toolbar {
                Menu {
                    Section {
                        Button { addText() } label: { Label("Text", systemImage: "text.alignleft") }
                        Button { addText(type: "date") } label: { Label("Date", systemImage: "calendar") }
                        Button { addText(type: "phone") } label: { Label("Phone", systemImage: "phone") }
                        Button { addText(type: "gender") } label: { Label("Gender", systemImage: "person") }
                    }
                    Section {
                        Button {
                            editingAddress = AddressEdit(answerID: nil, label: "", address: [:])
                        } label: {
                            Label("Address", systemImage: "house")
                        }
                        Button {
                            editingPassport = PassportEdit(answerID: nil, label: "", passport: [:])
                        } label: {
                            Label("Passport", systemImage: "person.text.rectangle")
                        }
                    }
                    Section {
                        Button {
                            editingContact = ContactEdit(answerID: nil, label: "", contact: ["category": "doctor"])
                        } label: {
                            Label("Doctor", systemImage: "stethoscope")
                        }
                        Button {
                            editingContact = ContactEdit(answerID: nil, label: "", contact: ["category": "emergencyContact"])
                        } label: {
                            Label("Emergency Contact", systemImage: "staroflife")
                        }
                    }
                } label: {
                    Label("Add Answer", systemImage: "plus")
                }
            }
            .sheet(item: $editing) { edit in
                AnswerEditorSheet(edit: edit).environmentObject(model)
            }
            .sheet(item: $editingPassport) { edit in
                PassportEditorSheet(edit: edit).environmentObject(model)
            }
            .sheet(item: $editingAddress) { edit in
                AddressEditorSheet(edit: edit).environmentObject(model)
            }
            .sheet(item: $editingContact) { edit in
                ContactEditorSheet(edit: edit).environmentObject(model)
            }
            .refreshable { await model.load() }
            .confirmationDialog(
                model.syncEnabled
                    ? String(localized: "Delete every saved answer on all your devices?")
                    : String(localized: "Delete every saved answer on this device?"),
                isPresented: $confirmsClear,
                titleVisibility: .visible
            ) {
                Button("Delete All Answers", role: .destructive) { Task { await model.clearAnswers() } }
            } message: {
                Text("Your AI settings and API key are kept. This can’t be undone.")
            }
        }
        .navigationViewStyle(.stack)
    }

    private func addText(type: String = "") {
        editing = AnswerEdit(answerID: nil, label: "", value: "", type: type)
    }

    private func edit(_ answer: SavedAnswer, parts: [String: Any]) {
        switch answer.type {
        case "address": editingAddress = AddressEdit(answerID: answer.id, label: answer.label, address: parts)
        case "contact": editingContact = ContactEdit(answerID: answer.id, label: answer.label, contact: parts)
        default: editingPassport = PassportEdit(answerID: answer.id, label: answer.label, passport: parts)
        }
    }

    private func editHint(_ type: String) -> LocalizedStringKey {
        switch type {
        case "address": return "Edits this address"
        case "contact": return "Edits this contact"
        default: return "Edits this passport"
        }
    }
}

/// The AI matching log the Safari extension writes while logging for bug reports is
/// on: what the Mac's View Log… window shows.
struct DebugLogView: View {
    @Environment(\.dismiss) private var dismiss
    @State private var log = ""

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                Text(AIDebugLogStore.hidesSensitiveInfo
                    ? String(localized: "Sensitive field details are hidden. Saved answer values and API keys are never logged.")
                    : String(localized: "This log may contain field labels and other potentially sensitive form details, but never saved answer values or API keys."))
                    .font(.footnote)
                    .foregroundColor(.secondary)
                Text(log.isEmpty ? Self.emptyMessage : log)
                    .font(.system(.footnote, design: .monospaced))
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
                if !log.isEmpty {
                    Button("Delete Log", role: .destructive) {
                        try? AIDebugLogStore.clear()
                        dismiss()
                    }
                    .padding(.top, 8)
                }
            }
            .padding()
        }
        .navigationTitle("AI Debug Log")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            Button("Copy") { UIPasteboard.general.string = log }
                .disabled(log.isEmpty)
        }
        .onAppear { log = AIDebugLogStore.read() }
    }

    private static var emptyMessage: String {
        if let error = AIDebugLogStore.lastError {
            return String(localized: "Umete attempted to write the AI debug log, but it failed:\n\n\(error)", comment: "The placeholder is an error message")
        }
        if let attempt = AIDebugLogStore.lastAttempt {
            return String(localized: "Umete attempted to write the AI debug log at \(attempt.formatted()), but no entries could be read.", comment: "The placeholder is a date and time")
        }
        return String(localized: "No AI debug request has reached the native extension yet.")
    }
}

/// A saved answer's label over its value, as the list shows it.
struct AnswerRow: View {
    let answer: SavedAnswer

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(answer.label).font(.subheadline).foregroundColor(.secondary)
            Text(answer.value).foregroundColor(.primary)
        }
        .padding(.vertical, 2)
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }
}

/// The button at the end of each editor sheet that deletes the saved answer it edits.
struct DeleteAnswerSection: View {
    @EnvironmentObject private var model: SettingsModel
    let answerID: String
    @Binding var problem: String?
    let onDelete: () -> Void
    @State private var confirms = false

    var body: some View {
        Section {
            Button("Delete Answer", role: .destructive) { confirms = true }
                .confirmationDialog(
                    model.syncEnabled
                        ? String(localized: "Delete this answer on all your devices?")
                        : String(localized: "Delete this answer on this device?"),
                    isPresented: $confirms,
                    titleVisibility: .visible
                ) {
                    Button("Delete Answer", role: .destructive) {
                        Task {
                            problem = await model.delete(id: answerID)
                            if problem == nil { onDelete() }
                        }
                    }
                } message: {
                    Text("This can’t be undone.")
                }
        }
    }
}

/// Adds or edits a text answer. The value is a text view, so a list, like
/// medications, can go on several lines.
struct AnswerEditorSheet: View {
    @EnvironmentObject private var model: SettingsModel
    @Environment(\.dismiss) private var dismiss
    private let answerID: String?
    @State private var label: String
    @State private var value: String
    @State private var type: String
    @State private var problem: String?
    @State private var isSaving = false
    /// A phone answer's country (a region code, or "+digits" for a calling code
    /// no region is listed for) and its number without the code.
    @State private var phoneRegion: String
    @State private var phoneNumber: String
    @State private var phoneReadable: Bool
    private let savedCountryCode: String?
    private let regions = AnswerStore.regionChoices()

    init(edit: AnswerEdit) {
        answerID = edit.answerID
        _label = State(initialValue: edit.label)
        _value = State(initialValue: edit.value)
        _type = State(initialValue: edit.type)
        savedCountryCode = edit.countryCode
        let phone = Self.phoneParts(value: edit.value, countryCode: edit.countryCode)
        _phoneRegion = State(initialValue: phone?.region ?? "")
        _phoneNumber = State(initialValue: phone?.number ?? "")
        _phoneReadable = State(initialValue: phone != nil)
    }

    /// A phone answer's country and number, read from its saved calling code or
    /// a leading "+81"; nil when the text can't be split that way, such as a
    /// list on several lines or a code no region uses.
    private static func phoneParts(value: String, countryCode: String?) -> (region: String, number: String)? {
        let text = value.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.contains(where: \.isNewline) else { return nil }
        let stored = (countryCode ?? "").filter(\.isNumber)
        if !stored.isEmpty {
            var number = text
            if let split = CallingCodes.split(text), split.digits == stored { number = split.number }
            return (CallingCodes.region(forDigits: stored) ?? "+" + stored, number)
        }
        if let split = CallingCodes.split(text), let region = CallingCodes.region(forDigits: split.digits) {
            return (region, split.number)
        }
        guard !text.hasPrefix("+") else { return nil }
        let current = (Locale.current.regionCode ?? "").uppercased()
        return (CallingCodes.digits(forRegion: current).isEmpty ? "US" : current, text)
    }

    /// The countries to pick a calling code from, by name.
    private var phoneChoices: [(tag: String, title: String)] {
        var choices = regions.compactMap { region -> (tag: String, title: String)? in
            let digits = CallingCodes.digits(forRegion: region.code)
            return digits.isEmpty ? nil : (region.code, "\(region.name) +\(digits)")
        }
        if phoneRegion.hasPrefix("+") { choices.insert((phoneRegion, phoneRegion), at: 0) }
        return choices
    }

    private var phoneDigits: String {
        phoneRegion.hasPrefix("+") ? String(phoneRegion.dropFirst()) : CallingCodes.digits(forRegion: phoneRegion)
    }

    /// A phone answer picks its country, unless its saved text can't be split
    /// into a code and a number: then it stays editable as text.
    private var usesPhonePicker: Bool {
        type == "phone" && phoneReadable
    }

    private var valueHint: String {
        switch type {
        case "date": return String(localized: "Year, month, and day, like 1990-04-12.")
        case "gender": return String(localized: "As you’d answer on a form, like Female.")
        case "phone": return String(localized: "With the country code, like +81 90-1234-5678.")
        default: return String(localized: "For a list, put each item on its own line.")
        }
    }

    /// A date answer gets a date picker, unless its saved text can't be read as a
    /// date: then it stays editable as text so nothing is lost.
    private var usesDatePicker: Bool {
        type == "date" && (value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || AnswerDate.parse(value) != nil)
    }

    private var pickedDate: Binding<Date> {
        Binding(
            get: { AnswerDate.parse(value) ?? AnswerDate.today },
            set: { value = AnswerDate.string($0) }
        )
    }

    /// A gender answer picks from the values Fill knows how to match, unless its
    /// saved text is something else: then it stays editable as text.
    private var usesGenderPicker: Bool {
        type == "gender" && (value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || AnswerGender.choice(for: value) != nil)
    }

    private var pickedGender: Binding<String> {
        Binding(
            get: { AnswerGender.choice(for: value) ?? "" },
            set: { value = $0 }
        )
    }

    private var canSave: Bool {
        !label.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            && (usesDatePicker || usesPhonePicker || !value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
    }

    var body: some View {
        NavigationView {
            Form {
                Section {
                    TextField("Label", text: $label)
                } header: {
                    Text("Label")
                } footer: {
                    Text("What a form calls it, like Medications or Passport number.")
                }
                Section {
                    Picker("Type", selection: $type) {
                        ForEach(textAnswerTypes, id: \.0) { Text($0.1).tag($0.0) }
                    }
                }
                if usesDatePicker {
                    Section {
                        DatePicker("Date", selection: pickedDate, displayedComponents: .date)
                            .datePickerStyle(.wheel)
                            .labelsHidden()
                            .frame(maxWidth: .infinity)
                            .environment(\.timeZone, TimeZone(identifier: "UTC")!)
                    } header: {
                        Text("Value")
                    }
                } else if usesPhonePicker {
                    Section {
                        Picker("Country code", selection: $phoneRegion) {
                            ForEach(phoneChoices, id: \.tag) { Text($0.title).tag($0.tag) }
                        }
                        TextField("Local number", text: $phoneNumber)
                            .keyboardType(.phonePad)
                            .textContentType(.telephoneNumber)
                    } header: {
                        Text("Value")
                    }
                } else if usesGenderPicker {
                    Section {
                        Picker("Gender", selection: pickedGender) {
                            ForEach(AnswerGender.choices, id: \.self) { Text(AnswerGender.title($0)).tag($0) }
                        }
                        .pickerStyle(.inline)
                        .labelsHidden()
                    } header: {
                        Text("Value")
                    }
                } else {
                    Section {
                        TextEditor(text: $value)
                            .frame(minHeight: 140)
                    } header: {
                        Text("Value")
                    } footer: {
                        Text(valueHint)
                    }
                }
                if let problem {
                    Section { Text(problem).foregroundColor(.red) }
                }
                if let answerID {
                    DeleteAnswerSection(answerID: answerID, problem: $problem) { dismiss() }
                }
            }
            .onChange(of: type) { [type] newType in
                // Carry the number across: into the picker when the answer
                // becomes a phone, and back into text with its code when not.
                if newType == "phone" {
                    let phone = Self.phoneParts(value: value, countryCode: nil)
                    phoneReadable = phone != nil
                    if let phone {
                        phoneRegion = phone.region
                        phoneNumber = phone.number
                    }
                } else if type == "phone" && phoneReadable {
                    let number = phoneNumber.trimmingCharacters(in: .whitespacesAndNewlines)
                    value = number.isEmpty ? "+\(phoneDigits)" : "+\(phoneDigits) \(number)"
                }
            }
            .navigationTitle(answerID == nil ? String(localized: "New Answer") : String(localized: "Edit Answer"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") { Task { await save() } }
                        .disabled(!canSave || isSaving)
                }
            }
        }
        .navigationViewStyle(.stack)
    }

    private func save() async {
        isSaving = true
        // An untouched picker still shows a date; save that one.
        if usesPhonePicker {
            problem = await model.save(AnswerEdit(answerID: answerID, label: label, value: phoneNumber, type: type, countryCode: phoneDigits))
        } else {
            let saved = usesDatePicker ? AnswerDate.string(pickedDate.wrappedValue) : value
            // A phone typed as text with its code in it drops a separate saved code.
            let countryCode = type == "phone" && savedCountryCode != nil && CallingCodes.split(saved) != nil ? "" : nil
            problem = await model.save(AnswerEdit(answerID: answerID, label: label, value: saved, type: type, countryCode: countryCode))
        }
        isSaving = false
        if problem == nil { dismiss() }
    }
}

/// Adds or edits a passport: its number, countries, and dates, which Fill puts
/// in a form's passport fields one by one.
struct PassportEditorSheet: View {
    @EnvironmentObject private var model: SettingsModel
    @Environment(\.dismiss) private var dismiss
    private let answerID: String?
    @State private var label: String
    @State private var number: String
    @State private var issuingCountry: String
    @State private var nationality: String
    @State private var issueDate: Date?
    @State private var expirationDate: Date?
    @State private var problem: String?
    @State private var isSaving = false
    private let regions = AnswerStore.regionChoices()

    init(edit: PassportEdit) {
        answerID = edit.answerID
        let passport = edit.passport
        let region = edit.answerID == nil ? (Locale.current.regionCode ?? "") : ""
        _label = State(initialValue: edit.label)
        _number = State(initialValue: passport["number"] as? String ?? "")
        _issuingCountry = State(initialValue: passport["issuingCountryCode"] as? String ?? region)
        _nationality = State(initialValue: passport["nationalityCode"] as? String ?? region)
        _issueDate = State(initialValue: AnswerStore.passportDate(passport["issueDate"] as? String))
        _expirationDate = State(initialValue: AnswerStore.passportDate(passport["expirationDate"] as? String))
    }

    private var canSave: Bool {
        !number.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    var body: some View {
        NavigationView {
            Form {
                Section {
                    TextField("Passport", text: $label)
                } header: {
                    Text("Label")
                } footer: {
                    Text("Name a second passport after its country or holder.")
                }
                Section {
                    TextField("Passport number", text: $number)
                        .textInputAutocapitalization(.characters)
                        .autocorrectionDisabled()
                    countryPicker("Issuing country", selection: $issuingCountry)
                    countryPicker("Nationality", selection: $nationality)
                }
                Section {
                    OptionalDateRow(title: String(localized: "Issue date"), date: $issueDate)
                    OptionalDateRow(title: String(localized: "Expiration date"), date: $expirationDate)
                } footer: {
                    Text("A date of birth is never filled into these.")
                }
                if let problem {
                    Section { Text(problem).foregroundColor(.red) }
                }
                if let answerID {
                    DeleteAnswerSection(answerID: answerID, problem: $problem) { dismiss() }
                }
            }
            .navigationTitle(answerID == nil ? String(localized: "New Passport") : String(localized: "Edit Passport"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") { Task { await save() } }
                        .disabled(!canSave || isSaving)
                }
            }
        }
        .navigationViewStyle(.stack)
    }

    private func countryPicker(_ title: LocalizedStringKey, selection: Binding<String>) -> some View {
        Picker(title, selection: selection) {
            Text("None", comment: "No country chosen for a passport").tag("")
            ForEach(regions, id: \.code) { Text($0.name).tag($0.code) }
        }
    }

    private func save() async {
        isSaving = true
        var passport: [String: Any] = ["version": 1, "number": number]
        for (key, code) in [("issuingCountry", issuingCountry), ("nationality", nationality)] where !code.isEmpty {
            passport["\(key)Code"] = code
            passport["\(key)Name"] = regions.first { $0.code == code }?.name ?? code
        }
        if let issueDate { passport["issueDate"] = AnswerStore.passportDateString(issueDate) }
        if let expirationDate { passport["expirationDate"] = AnswerStore.passportDateString(expirationDate) }
        problem = await model.savePassport(answerID: answerID, label: label, passport: passport)
        isSaving = false
        if problem == nil { dismiss() }
    }
}

/// Adds or edits an address, which Fill splits across a form's street, city,
/// state, and postal code fields.
struct AddressEditorSheet: View {
    @EnvironmentObject private var model: SettingsModel
    @Environment(\.dismiss) private var dismiss
    private let answerID: String?
    @State private var label: String
    @State private var countryCode: String
    @State private var line1: String
    @State private var line2: String
    @State private var locality: String
    @State private var area: String
    @State private var postalCode: String
    @State private var problem: String?
    @State private var isSaving = false
    private let regions = AnswerStore.regionChoices()

    init(edit: AddressEdit) {
        answerID = edit.answerID
        let address = edit.address
        _label = State(initialValue: edit.label)
        _countryCode = State(initialValue: (address["countryCode"] as? String ?? Locale.current.regionCode ?? "US").uppercased())
        _line1 = State(initialValue: address["addressLine1"] as? String ?? "")
        _line2 = State(initialValue: address["addressLine2"] as? String ?? "")
        _locality = State(initialValue: address["locality"] as? String ?? "")
        _area = State(initialValue: address["administrativeArea"] as? String ?? "")
        _postalCode = State(initialValue: address["postalCode"] as? String ?? "")
    }

    private var canSave: Bool {
        !label.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            && !line1.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    var body: some View {
        NavigationView {
            Form {
                Section {
                    TextField("Home address", text: $label)
                } header: {
                    Text("Label")
                }
                Section {
                    Picker("Country / region", selection: $countryCode) {
                        ForEach(regions, id: \.code) { Text($0.name).tag($0.code) }
                    }
                    TextField("Street address", text: $line1)
                        .textContentType(.streetAddressLine1)
                    TextField("Apartment, suite, building, etc.", text: $line2)
                        .textContentType(.streetAddressLine2)
                    TextField("City or locality", text: $locality)
                        .textContentType(.addressCity)
                    TextField(AddressLabels.area(countryCode: countryCode), text: $area)
                        .textContentType(.addressState)
                    TextField(AddressLabels.postalCode(countryCode: countryCode), text: $postalCode)
                        .textContentType(.postalCode)
                        .autocorrectionDisabled()
                }
                if let problem {
                    Section { Text(problem).foregroundColor(.red) }
                }
                if let answerID {
                    DeleteAnswerSection(answerID: answerID, problem: $problem) { dismiss() }
                }
            }
            .navigationTitle(answerID == nil ? String(localized: "New Address") : String(localized: "Edit Address"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") { Task { await save() } }
                        .disabled(!canSave || isSaving)
                }
            }
        }
        .navigationViewStyle(.stack)
    }

    private func save() async {
        isSaving = true
        var address: [String: Any] = [
            "version": 1,
            "countryCode": countryCode,
            "countryName": regions.first { $0.code == countryCode }?.name ?? countryCode,
            "addressLine1": line1
        ]
        for (key, value) in [("addressLine2", line2), ("locality", locality), ("administrativeArea", area), ("postalCode", postalCode)] {
            let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty { address[key] = trimmed }
        }
        problem = await model.saveAddress(answerID: answerID, label: label, address: address)
        isSaving = false
        if problem == nil { dismiss() }
    }
}

/// Adds or edits a doctor or an emergency contact. Its label can be left empty
/// and then shows the contact's name.
struct ContactEditorSheet: View {
    @EnvironmentObject private var model: SettingsModel
    @Environment(\.dismiss) private var dismiss
    private let answerID: String?
    @State private var category: String
    @State private var label: String
    @State private var name: String
    @State private var role: String
    @State private var phone: String
    @State private var fax: String
    @State private var email: String
    @State private var organization: String
    @State private var address: String
    @State private var problem: String?
    @State private var isSaving = false

    init(edit: ContactEdit) {
        answerID = edit.answerID
        let contact = edit.contact
        _category = State(initialValue: contact["category"] as? String ?? "doctor")
        _label = State(initialValue: edit.label == contact["name"] as? String ? "" : edit.label)
        _name = State(initialValue: contact["name"] as? String ?? "")
        _role = State(initialValue: contact["role"] as? String ?? "")
        _phone = State(initialValue: contact["phone"] as? String ?? "")
        _fax = State(initialValue: contact["fax"] as? String ?? "")
        _email = State(initialValue: contact["email"] as? String ?? "")
        _organization = State(initialValue: contact["organization"] as? String ?? "")
        _address = State(initialValue: contact["address"] as? String ?? "")
    }

    private var isDoctor: Bool { category == "doctor" }

    private var title: String {
        switch (answerID == nil, isDoctor) {
        case (true, true): return String(localized: "New Doctor")
        case (false, true): return String(localized: "Edit Doctor")
        case (true, false): return String(localized: "New Emergency Contact")
        case (false, false): return String(localized: "Edit Emergency Contact")
        }
    }

    private var canSave: Bool {
        !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    var body: some View {
        NavigationView {
            Form {
                Section {
                    Picker("Kind", selection: $category) {
                        ForEach(Array(zip(AnswerStore.contactCategories, ContactSuggestions.categoryTitles)), id: \.0) { code, title in
                            Text(title).tag(code)
                        }
                    }
                }
                Section {
                    TextField(isDoctor
                        ? String(localized: "Dr. Anita Patel", comment: "Example doctor's name; use a typical name for the locale")
                        : String(localized: "Full name"), text: $name)
                        .textContentType(.name)
                    HStack {
                        TextField(isDoctor
                            ? String(localized: "Specialty", comment: "Doctor's medical specialty")
                            : String(localized: "Relationship", comment: "How an emergency contact is related to the user"), text: $role)
                        Menu {
                            ForEach(isDoctor ? ContactSuggestions.doctorRoles : ContactSuggestions.emergencyRoles, id: \.self) { suggestion in
                                Button(suggestion) { role = suggestion }
                            }
                        } label: {
                            Image(systemName: "chevron.up.chevron.down")
                        }
                        .accessibilityLabel(Text("Suggestions", comment: "Menu of suggested specialties or relationships for a saved contact"))
                    }
                    TextField("Phone number", text: $phone)
                        .keyboardType(.phonePad)
                        .textContentType(.telephoneNumber)
                    TextField("Fax number", text: $fax)
                        .keyboardType(.phonePad)
                    TextField("Email address", text: $email)
                        .keyboardType(.emailAddress)
                        .textContentType(.emailAddress)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                    TextField(isDoctor
                        ? String(localized: "Practice or clinic", comment: "Where a doctor works")
                        : String(localized: "Employer", comment: "Where an emergency contact works"), text: $organization)
                        .textContentType(.organizationName)
                    TextField("Street, city, state, postal code", text: $address)
                        .textContentType(.fullStreetAddress)
                }
                Section {
                    TextField(isDoctor
                        ? String(localized: "Defaults to the doctor's name")
                        : String(localized: "Defaults to the contact's name"), text: $label)
                } header: {
                    Text("Label")
                }
                if let problem {
                    Section { Text(problem).foregroundColor(.red) }
                }
                if let answerID {
                    DeleteAnswerSection(answerID: answerID, problem: $problem) { dismiss() }
                }
            }
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") { Task { await save() } }
                        .disabled(!canSave || isSaving)
                }
            }
        }
        .navigationViewStyle(.stack)
    }

    private func save() async {
        isSaving = true
        var contact: [String: Any] = ["version": 1, "category": category, "name": name]
        for (key, value) in [("role", role), ("phone", phone), ("fax", fax), ("email", email), ("organization", organization), ("address", address)] {
            let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty { contact[key] = trimmed }
        }
        problem = await model.saveContact(answerID: answerID, label: label, contact: contact)
        isSaving = false
        if problem == nil { dismiss() }
    }
}

/// Reads and writes a date answer's value. New values are saved as yyyy-MM-dd;
/// older ones may be in the Mac's medium style, like Apr 12, 1990, or numeric
/// with other separators, all of which the Safari extension reads too.
/// The gender values a Gender answer can pick from. They're saved in English,
/// the words Fill matches against a form's choices (in any language it reads),
/// and shown in the user's language.
enum AnswerGender {
    static let choices = ["Female", "Male", "Non-binary", "Undisclosed"]

    static func title(_ choice: String) -> String {
        switch choice {
        case "Female": return String(localized: "Female", comment: "Gender answer")
        case "Male": return String(localized: "Male", comment: "Gender answer")
        case "Non-binary": return String(localized: "Non-binary", comment: "Gender answer")
        case "Undisclosed": return String(localized: "Prefer not to say", comment: "Gender answer")
        default: return choice
        }
    }

    /// Which choice saved text means, read the way Fill reads it, or nil when
    /// it's none of them.
    static func choice(for text: String) -> String? {
        let words = text.lowercased()
            .components(separatedBy: CharacterSet.alphanumerics.inverted)
            .filter { !$0.isEmpty }
        let joined = words.joined(separator: " ")
        let set = Set(words)
        if set.contains("female") || set.contains("woman") || joined == "f" { return "Female" }
        if set.contains("male") || set.contains("man") || joined == "m" { return "Male" }
        if joined == "nonbinary" || joined == "non binary" || joined == "x" || set.contains("unspecified") { return "Non-binary" }
        let undisclosed = #"(^| )(undisclosed|(prefer|rather|wish) not|(do not|don t) wish|declined? to|not (to )?(disclosed?|say|answer))( |$)"#
        if joined == "u" || joined.range(of: undisclosed, options: .regularExpression) != nil { return "Undisclosed" }
        return nil
    }
}

enum AnswerDate {
    static var today: Date { AnswerStore.passportDate(AnswerStore.passportDateString(Date()))! }

    static func string(_ date: Date) -> String { AnswerStore.passportDateString(date) }

    static func parse(_ text: String) -> Date? {
        let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return nil }
        if let numbers = numericParts(text) { return date(year: numbers.year, month: numbers.month, day: numbers.day) }
        let medium = DateFormatter()
        medium.dateStyle = .medium
        medium.timeStyle = .none
        guard let local = medium.date(from: text) else { return nil }
        let parts = Calendar.current.dateComponents([.year, .month, .day], from: local)
        return date(year: parts.year, month: parts.month, day: parts.day)
    }

    static func display(_ date: Date) -> String {
        let formatter = DateFormatter()
        formatter.dateStyle = .long
        formatter.timeStyle = .none
        formatter.timeZone = TimeZone(identifier: "UTC")
        return formatter.string(from: date)
    }

    /// 1990-04-12, 1990/4/12, 1990. 4. 12., or 4/12/1990.
    private static func numericParts(_ text: String) -> (year: Int, month: Int, day: Int)? {
        let numbers = text.split(whereSeparator: { !$0.isNumber }).compactMap { Int($0) }
        guard numbers.count == 3, text.first?.isNumber == true else { return nil }
        if String(numbers[0]).count == 4 { return (numbers[0], numbers[1], numbers[2]) }
        if String(numbers[2]).count == 4 { return (numbers[2], numbers[0], numbers[1]) }
        return nil
    }

    private static func date(year: Int?, month: Int?, day: Int?) -> Date? {
        guard let year, let month, let day, (1...12).contains(month), (1...31).contains(day) else { return nil }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "UTC")!
        let components = DateComponents(year: year, month: month, day: day)
        guard let date = calendar.date(from: components),
              calendar.component(.day, from: date) == day else { return nil }
        return date
    }
}

/// A date that may be left out: a button to add it, then a date picker that
/// can be cleared.
struct OptionalDateRow: View {
    let title: String
    @Binding var date: Date?

    var body: some View {
        if let current = date {
            HStack {
                DatePicker(title, selection: Binding(get: { current }, set: { date = $0 }), displayedComponents: .date)
                    .environment(\.timeZone, TimeZone(identifier: "UTC")!)
                Button {
                    date = nil
                } label: {
                    Image(systemName: "xmark.circle.fill").foregroundColor(.secondary)
                }
                .buttonStyle(.borderless)
                .accessibilityLabel(Text("Remove \(title)", comment: "Clears a passport date; the placeholder is its name, like Issue date"))
            }
        } else {
            Button {
                date = AnswerStore.passportDate(AnswerStore.passportDateString(Date()))
            } label: {
                Label(title, systemImage: "plus.circle")
            }
        }
    }
}

struct PrivacyTab: View {
    private let points: [(String, String, String)] = [
        ("lock", String(localized: "Answers are encrypted"), String(localized: "Saved answers are encrypted with AES-GCM in Umete’s app storage. The key is kept in Apple Keychain, and in your iCloud Keychain when sync is on.")),
        ("icloud", String(localized: "iCloud sync stays private"), String(localized: "With Sync with iCloud on, each answer is encrypted on this device before it goes to your private iCloud database, so Apple can’t read it. You can turn sync off on the General tab.")),
        ("sparkles", String(localized: "Answer values are never sent to AI"), String(localized: "For fields Umete can’t match itself, it sends only descriptions such as labels, field types, headings, and menu options, plus the labels of your saved answers. Saved values, values in the form, addresses, and contacts’ names stay on your device.")),
        ("eye.slash", String(localized: "Sensitive fields are skipped"), String(localized: "Umete does not save passwords, payment fields, hidden values, or fields identified as security secrets.")),
        ("chart.bar.xaxis", String(localized: "No analytics"), String(localized: "Umete has no account and collects no analytics.")),
    ]

    var body: some View {
        NavigationView {
            List {
                Section {
                    ForEach(points, id: \.1) { icon, title, detail in
                        Label {
                            VStack(alignment: .leading, spacing: 4) {
                                Text(title).font(.headline)
                                Text(detail).font(.subheadline).foregroundColor(.secondary)
                            }
                            .padding(.vertical, 4)
                        } icon: {
                            Image(systemName: icon).foregroundColor(.accentColor)
                        }
                        .accessibilityElement(children: .combine)
                    }
                }
                Section {
                    Link("Privacy Policy", destination: URL(string: "https://umete.jp/privacy")!)
                }
            }
            .navigationTitle("Privacy")
        }
        .navigationViewStyle(.stack)
    }
}

// MARK: - Onboarding

struct OnboardingView: View {
    @EnvironmentObject private var model: SettingsModel

    var body: some View {
        NavigationView {
            Form {
                Section {
                    VStack(spacing: 12) {
                        AppIconImage(size: 88)
                        Text("Welcome to Umete").font(.title.weight(.bold)).multilineTextAlignment(.center)
                        Text("Umete remembers answers you choose and fills similar web forms in Safari. It matches on your device first and uses AI only when needed.")
                            .multilineTextAlignment(.center)
                            .foregroundColor(.secondary)
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 8)
                    .listRowBackground(Color.clear)
                }
                Section {
                    ProviderFields()
                } header: {
                    Text("AI Matching")
                } footer: {
                    Text("Umete (free) works without a key, with a daily limit. Keys you add are stored in Apple Keychain. Saved answer values are never sent for AI matching.")
                }
                Section {
                    Button {
                        Task { await model.saveSettings(completingOnboarding: true) }
                    } label: {
                        Text("Continue").font(.headline).frame(maxWidth: .infinity)
                    }
                }
            }
            .navigationBarHidden(true)
        }
        .navigationViewStyle(.stack)
        .interactiveDismissDisabled()
    }
}
