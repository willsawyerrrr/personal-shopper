import PersonalShopperKit
import SwiftUI

struct ItemsView: View {
    let session: Session
    @State private var items: [Item] = []
    @State private var error: String?
    @State private var notice: String?
    @State private var loaded = false
    @State private var adding = false
    @State private var editing: Item?

    var body: some View {
        NavigationStack {
            List {
                if let error {
                    Section {
                        Label(error, systemImage: "exclamationmark.triangle")
                            .foregroundStyle(.red)
                    }
                }
                if let notice {
                    Section {
                        Label(notice, systemImage: "cart.badge.plus")
                            .foregroundStyle(.green)
                    }
                }
                ForEach(items) { item in
                    Button { editing = item } label: {
                        VStack(alignment: .leading) {
                            Text(item.title)
                                .font(.headline)
                            if let subtitle = item.subtitle {
                                Text(subtitle)
                                    .font(.subheadline)
                                    .foregroundStyle(.secondary)
                                    .lineLimit(2)
                            }
                            Text(item.wordsText)
                                .font(.subheadline)
                                .foregroundStyle(.secondary)
                                .lineLimit(2)
                            Text(item.detail)
                                .font(.footnote)
                                .foregroundStyle(.secondary)
                        }
                    }
                    .tint(.primary)
                    .swipeActions(edge: .leading) {
                        Button("Add to Cart", systemImage: "cart.badge.plus") {
                            Task { await addToCart(item) }
                        }
                        .tint(.green)
                    }
                }
                .onDelete { offsets in
                    let removed = offsets.map { items[$0] }
                    Task { await remove(removed) }
                }
            }
            .overlay {
                if loaded, items.isEmpty, error == nil {
                    ContentUnavailableView("No items", systemImage: "cart", description: Text("Tap + or share a Woolworths product to this app."))
                }
            }
            .navigationTitle("Items")
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Link(destination: URL(string: "https://www.woolworths.com.au")!) {
                        Label("Open Woolworths", systemImage: "cart")
                    }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Add", systemImage: "plus") { adding = true }
                }
            }
            .refreshable { await load() }
            .task(id: session.signedIn) { await load() }
            .sheet(isPresented: $adding, onDismiss: { Task { await load() } }) {
                AddItemSheet(store: session.store)
            }
            .sheet(item: $editing, onDismiss: { Task { await load() } }) { item in
                EditItemSheet(item: item, store: session.store)
            }
        }
    }

    private func load() async {
        defer {
            loaded = true
            session.refresh()
        }
        guard session.signedIn else {
            items = []
            return
        }
        do {
            items = try await session.store.client().items()
            error = nil
        } catch {
            Log.error("Loading items failed", error: error)
            self.error = error.localizedDescription
        }
    }

    private func addToCart(_ item: Item) async {
        guard let word = item.words.first else { return }
        do {
            notice = try await session.store.client().addToCartDialog(item: word)
            error = nil
        } catch {
            Log.error("Adding to the cart failed", error: error)
            notice = nil
            self.error = error.localizedDescription
        }
        session.refresh()
    }

    private func remove(_ removed: [Item]) async {
        do {
            let client = try session.store.client()
            for item in removed { try await client.remove(item) }
            error = nil
        } catch {
            Log.error("Removing items failed", error: error)
            self.error = error.localizedDescription
        }
        session.refresh()
        await load()
    }
}

private struct AddItemSheet: View {
    @Environment(\.dismiss) private var dismiss
    @State private var model: AddItemModel

    init(store: SettingsStore) {
        _model = State(initialValue: AddItemModel { try store.client() })
    }

    var body: some View {
        NavigationStack {
            AddItemForm(model: model, showsURLField: true)
                .navigationTitle("Add item")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Add") { Task { await submit() } }.disabled(!model.canSubmit)
                    }
                }
        }
    }

    private func submit() async {
        await model.submit()
        if model.phase == .added { dismiss() }
    }
}
